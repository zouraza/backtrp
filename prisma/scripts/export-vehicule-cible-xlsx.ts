import path from "node:path";
import { mkdir } from "node:fs/promises";
import dotenv from "dotenv";
import ExcelJS from "exceljs";
import { PrismaClient } from "@prisma/client";

for (const candidate of [path.resolve(process.cwd(), "server/.env"), path.resolve(process.cwd(), ".env"), path.resolve(process.cwd(), "../.env")]) dotenv.config({ path: candidate });
const appId = process.env.PARSE_APP_ID, restKey = process.env.PARSE_API_KEY_REST, masterKey = process.env.PARSE_MASTER_KEY;
const host = process.env.PARSE_QA === "yes" ? process.env.PARSE_URL_QA : process.env.PARSE_PROD_URL;
if (!appId || !restKey || !host || !masterKey) throw new Error("Configuration PARSE_* incomplète.");
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL est obligatoire.");
const baseUrl = `${host.replace(/\/$/, "")}/parse`;
const headers = { "Content-Type": "application/json", "X-Parse-Application-Id": appId, "X-Parse-REST-API-Key": restKey, "X-Parse-Master-Key": masterKey };
const normalize = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, "");
const parseType = (t: string) => t === "boolean" ? "Boolean" : ["integer", "bigint", "numeric", "real", "double precision"].includes(t) ? "Number" : ["date", "timestamp without time zone", "timestamp with time zone"].includes(t) ? "Date" : t === "jsonb" || t === "json" ? "Object" : t.endsWith("[]") ? "Array" : "String";

const prisma = new PrismaClient();
try {
  const schemaResponse = await fetch(`${baseUrl}/schemas/CppTransportVehicule`, { headers });
  const schema = await schemaResponse.json().catch(() => ({})) as { fields?: Record<string, { type?: string }>; error?: string };
  if (!schemaResponse.ok) throw new Error(`Parse ${schemaResponse.status}: ${schema.error ?? "classe introuvable"}`);
  const columns = await prisma.$queryRawUnsafe<Array<{ column_name: string; data_type: string }>>(`SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'Vehicule' ORDER BY ordinal_position`);
  const existing = schema.fields ?? {};
  const fields: Record<string, { type: string }> = { ...existing };
  const existingKeys = new Set(Object.keys(fields).map(normalize));
  const added: string[] = [], duplicates: string[] = [];
  for (const column of columns) {
    if (["id", "createdAt", "updatedAt"].includes(column.column_name)) { duplicates.push(column.column_name); continue; }
    if (existingKeys.has(normalize(column.column_name))) { duplicates.push(column.column_name); continue; }
    fields[column.column_name] = { type: parseType(column.data_type) }; existingKeys.add(normalize(column.column_name)); added.push(column.column_name);
  }
  const wb = new ExcelJS.Workbook(); wb.creator = "CPP-Transport";
  const style = (sheet: ExcelJS.Worksheet, headersList: string[]) => { sheet.columns = headersList.map((h) => ({ header: h, key: h, width: 26 })); sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } }; sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F4E78" } }; sheet.views = [{ state: "frozen", ySplit: 1 }]; sheet.autoFilter = { from: "A1", to: `${String.fromCharCode(64 + headersList.length)}1` }; };
  const summary = wb.addWorksheet("Résumé"); style(summary, ["Élément", "Valeur"]); summary.addRows([["Classe Parse", "CppTransportVehicule"], ["Table Prisma", "Vehicule"], ["Colonnes Prisma", columns.length], ["Champs Parse existants", Object.keys(existing).length], ["Champs à ajouter", added.length], ["Doublons ignorés", duplicates.length], ["ID", "Vehicule.id → objectId Parse"], ["Dates", "createdAt / updatedAt natifs Parse"]]);
  const target = wb.addWorksheet("Cible Vehicule"); style(target, ["Champ cible", "Type Parse", "Colonne Prisma", "Source", "Action"]);
  target.addRow({ "Champ cible": "objectId", "Type Parse": "String (natif Parse)", "Colonne Prisma": "id", "Source": "Prisma Vehicule", "Action": "Champ natif Parse" });
  target.addRow({ "Champ cible": "createdAt", "Type Parse": "Date (natif Parse)", "Colonne Prisma": "createdAt", "Source": "Prisma Vehicule", "Action": "Champ natif Parse" });
  target.addRow({ "Champ cible": "updatedAt", "Type Parse": "Date (natif Parse)", "Colonne Prisma": "updatedAt", "Source": "Prisma Vehicule", "Action": "Champ natif Parse" });
  for (const [field, definition] of Object.entries(fields)) target.addRow({ "Champ cible": field, "Type Parse": definition.type ?? "String", "Colonne Prisma": columns.some((c) => c.column_name === field) ? field : "", "Source": columns.some((c) => c.column_name === field) ? "Prisma Vehicule" : "Parse existant", "Action": added.includes(field) ? "À ajouter" : "Conserver" });
  const duplicateSheet = wb.addWorksheet("Doublons"); style(duplicateSheet, ["Colonne Prisma", "Action"]); duplicates.forEach((d) => duplicateSheet.addRow({ "Colonne Prisma": d, "Action": d === "id" ? "Mapper vers objectId" : "Champ natif/existant conservé" }));
  const output = path.resolve(process.cwd(), "docs/cible-CppTransportVehicule-Vehicule.xlsx"); await mkdir(path.dirname(output), { recursive: true }); await wb.xlsx.writeFile(output); console.log(`Fichier cible créé : ${output}`);
} finally { await prisma.$disconnect(); }
