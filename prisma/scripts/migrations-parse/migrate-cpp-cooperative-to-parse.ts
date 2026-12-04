import path from "node:path";
import dotenv from "dotenv";
import { mkdir } from "node:fs/promises";
import ExcelJS from "exceljs";
import { PrismaClient } from "@prisma/client";

for (const candidate of [path.resolve(process.cwd(), "server/.env"), path.resolve(process.cwd(), ".env"), path.resolve(process.cwd(), "../.env")]) dotenv.config({ path: candidate });

const CLASS_NAME = "CppCooperative";
const apply = process.argv.includes("--apply");
const appId = process.env.PARSE_APP_ID;
const restKey = process.env.PARSE_API_KEY_REST;
const masterKey = process.env.PARSE_MASTER_KEY;
const host = process.env.PARSE_QA === "yes" ? process.env.PARSE_URL_QA : process.env.PARSE_PROD_URL;
if (!appId || !restKey || !host || !masterKey) throw new Error("PARSE_APP_ID, PARSE_API_KEY_REST, PARSE_MASTER_KEY et PARSE_URL_* sont obligatoires.");
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL est obligatoire.");

const baseUrl = `${host.replace(/\/$/, "")}/parse`;
const headers = { "Content-Type": "application/json", "X-Parse-Application-Id": appId, "X-Parse-REST-API-Key": restKey, "X-Parse-Master-Key": masterKey };
const norm = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
const parseType = (type: string) => {
  if (type === "boolean") return "Boolean";
  if (["integer", "bigint", "numeric", "real", "double precision"].includes(type)) return "Number";
  if (["date", "timestamp without time zone", "timestamp with time zone"].includes(type)) return "Date";
  if (type === "jsonb" || type === "json") return "Object";
  if (type.endsWith("[]")) return "Array";
  return "String";
};

const prisma = new PrismaClient();
try {
  const existingResponse = await fetch(`${baseUrl}/schemas/${CLASS_NAME}`, { headers });
  const existingBody = await existingResponse.json().catch(() => ({})) as { fields?: Record<string, { type?: string }>; error?: string };
  if (!existingResponse.ok) throw new Error(`Lecture Parse ${existingResponse.status}: ${existingBody.error ?? "erreur inconnue"}`);
  const columns = await prisma.$queryRawUnsafe<Array<{ column_name: string; data_type: string }>>(`SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'Cooperative' ORDER BY ordinal_position`);
  const fields: Record<string, { type: string }> = { ...(existingBody.fields ?? {}) };
  const seen = new Set(Object.keys(fields).map(norm));
  const added: string[] = [];
  const duplicates: string[] = [];
  const reserved = new Set(["id", "createdAt", "updatedAt"]);
  for (const column of columns) {
    // Ces colonnes sont natives à Parse et ne doivent pas être ajoutées comme doublons.
    if (reserved.has(column.column_name)) { duplicates.push(column.column_name); continue; }
    const candidate = column.column_name;
    const key = norm(candidate);
    if (seen.has(key)) { duplicates.push(column.column_name); continue; }
    fields[candidate] = { type: parseType(column.data_type) };
    seen.add(key); added.push(candidate);
  }
  const payload = { className: CLASS_NAME, fields };
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "CPP-Transport";
  const target = workbook.addWorksheet("Cible CppCooperative");
  target.columns = ["Champ cible", "Type Parse", "Colonne Prisma", "Source", "Action"].map((header) => ({ header, key: header, width: 24 }));
  target.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  target.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F4E78" } };
  const prismaNames = new Set(columns.map((c) => c.column_name));
  target.addRow({ "Champ cible": "objectId", "Type Parse": "String (natif Parse)", "Colonne Prisma": "id", "Source": "Prisma Cooperative", "Action": "Utiliser le champ natif Parse" });
  target.addRow({ "Champ cible": "createdAt", "Type Parse": "Date (natif Parse)", "Colonne Prisma": "createdAt", "Source": "Prisma Cooperative", "Action": "Conserver le champ natif Parse" });
  target.addRow({ "Champ cible": "updatedAt", "Type Parse": "Date (natif Parse)", "Colonne Prisma": "updatedAt", "Source": "Prisma Cooperative", "Action": "Conserver le champ natif Parse" });
  for (const [field, definition] of Object.entries(fields)) {
    const prismaColumn = prismaNames.has(field) ? field : "";
    const duplicate = duplicates.includes(prismaColumn);
    target.addRow({ "Champ cible": field, "Type Parse": definition.type, "Colonne Prisma": prismaColumn, "Source": prismaColumn ? "Prisma Cooperative" : "Parse existant", "Action": duplicate ? "Doublon conservé sous le champ Parse existant" : added.includes(field) ? "À ajouter" : "Conserver" });
  }
  target.views = [{ state: "frozen", ySplit: 1 }];
  target.autoFilter = { from: "A1", to: "E1" };
  const duplicatesSheet = workbook.addWorksheet("Doublons");
  duplicatesSheet.columns = [{ header: "Colonne Prisma", key: "colonne", width: 28 }, { header: "Action", key: "action", width: 52 }];
  duplicatesSheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  duplicatesSheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF9C0006" } };
  duplicates.forEach((column) => duplicatesSheet.addRow({ colonne: column, action: "Non recréée : champ Parse existant conservé" }));
  const summary = workbook.addWorksheet("Résumé");
  summary.columns = [{ header: "Élément", key: "element", width: 36 }, { header: "Valeur", key: "value", width: 20 }];
  summary.addRows([["Classe cible", CLASS_NAME], ["Colonnes Prisma", columns.length], ["Champs Parse existants", Object.keys(existingBody.fields ?? {}).length], ["Champs à ajouter", added.length], ["Doublons ignorés", duplicates.length], ["Migration appliquée", apply ? "Oui" : "Non — aperçu"]]);
  summary.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  summary.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F4E78" } };
  const xlsxPath = path.resolve(process.cwd(), "docs/cible-CppCooperative-v2.xlsx");
  await mkdir(path.dirname(xlsxPath), { recursive: true });
  await workbook.xlsx.writeFile(xlsxPath);
  console.log(`Fichier cible Excel créé : ${xlsxPath}`);
  console.log(JSON.stringify({ className: CLASS_NAME, apply, prismaColumns: columns.length, existingParseFields: Object.keys(existingBody.fields ?? {}).length, fieldsToAdd: added, duplicatesIgnored: duplicates }, null, 2));
  if (apply) {
    const response = await fetch(`${baseUrl}/schemas/${CLASS_NAME}`, { method: "PUT", headers, body: JSON.stringify(payload) });
    const body = await response.json().catch(() => ({})) as { error?: string };
    if (!response.ok) throw new Error(`Écriture Parse ${response.status}: ${body.error ?? "erreur inconnue"}`);
    console.log(`Migration appliquée à Parse : ${CLASS_NAME}`);
  } else {
    console.log("Mode aperçu : aucune modification Parse. Relancer avec --apply pour appliquer la migration.");
  }
} finally { await prisma.$disconnect(); }
