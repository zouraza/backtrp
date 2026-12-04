import path from "node:path";
import { mkdir } from "node:fs/promises";
import dotenv from "dotenv";
import ExcelJS from "exceljs";
import { PrismaClient } from "@prisma/client";

for (const candidate of [path.resolve(process.cwd(), "server/.env"), path.resolve(process.cwd(), ".env"), path.resolve(process.cwd(), "../.env")]) dotenv.config({ path: candidate });
const appId = process.env.PARSE_APP_ID;
const restKey = process.env.PARSE_API_KEY_REST;
const masterKey = process.env.PARSE_MASTER_KEY;
const host = process.env.PARSE_QA === "yes" ? process.env.PARSE_URL_QA : process.env.PARSE_PROD_URL;
if (!appId || !restKey || !host || !masterKey) throw new Error("Configuration PARSE_* incomplète.");
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL est obligatoire.");
const baseUrl = `${host.replace(/\/$/, "")}/parse`;
const headers = { "Content-Type": "application/json", "X-Parse-Application-Id": appId, "X-Parse-REST-API-Key": restKey, "X-Parse-Master-Key": masterKey };
const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
const parseType = (type: string) => type === "boolean" ? "Boolean" : ["integer", "bigint", "numeric", "real", "double precision"].includes(type) ? "Number" : ["date", "timestamp without time zone", "timestamp with time zone"].includes(type) ? "Date" : type === "jsonb" || type === "json" ? "Object" : type.endsWith("[]") ? "Array" : "String";
const targets = [{ parse: "CppLigneTaxibrousse", prisma: "LigneReseau" }];

const prisma = new PrismaClient();
try {
  const workbook = new ExcelJS.Workbook(); workbook.creator = "CPP-Transport";
  const summary = workbook.addWorksheet("Résumé"); summary.columns = [{ header: "Classe Parse", key: "parse", width: 30 }, { header: "Table Prisma", key: "prisma", width: 24 }, { header: "Colonnes Prisma", key: "columns", width: 18 }, { header: "Champs Parse", key: "fields", width: 16 }, { header: "À ajouter", key: "add", width: 14 }, { header: "Doublons", key: "duplicates", width: 14 }];
  const style = (sheet: ExcelJS.Worksheet, columns: string[]) => { sheet.columns = columns.map((header) => ({ header, key: header, width: 25 })); sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } }; sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F4E78" } }; sheet.views = [{ state: "frozen", ySplit: 1 }]; sheet.autoFilter = { from: "A1", to: `${String.fromCharCode(64 + columns.length)}1` }; };
  const seenTargets = new Set<string>();
  for (const target of targets) {
    if (seenTargets.has(`${target.parse}|${target.prisma}`)) continue;
    seenTargets.add(`${target.parse}|${target.prisma}`);
    const schemaResponse = await fetch(`${baseUrl}/schemas/${target.parse}`, { headers });
    const schemaBody = await schemaResponse.json().catch(() => ({})) as { fields?: Record<string, { type?: string }>; error?: string };
    if (!schemaResponse.ok) throw new Error(`Lecture Parse ${target.parse} ${schemaResponse.status}: ${schemaBody.error ?? "classe introuvable"}`);
    const columns = await prisma.$queryRawUnsafe<Array<{ column_name: string; data_type: string }>>(`SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = '${target.prisma}' ORDER BY ordinal_position`);
    const existing = schemaBody.fields ?? {};
    const fields: Record<string, { type: string }> = { ...existing };
    const existingKeys = new Set(Object.keys(fields).map(normalize));
    const added: string[] = []; const duplicates: string[] = [];
    for (const col of columns) {
      if (["id", "createdAt", "updatedAt"].includes(col.column_name)) { duplicates.push(col.column_name); continue; }
      if (existingKeys.has(normalize(col.column_name))) { duplicates.push(col.column_name); continue; }
      fields[col.column_name] = { type: parseType(col.data_type) }; existingKeys.add(normalize(col.column_name)); added.push(col.column_name);
    }
    const safeName = target.parse.replace(/[^A-Za-z0-9]/g, "_");
    const sheet = workbook.addWorksheet(safeName.slice(0, 31)); style(sheet, ["Champ cible", "Type Parse", "Colonne Prisma", "Source", "Action"]);
    sheet.addRow({ "Champ cible": "objectId", "Type Parse": "String (natif Parse)", "Colonne Prisma": "id", "Source": "Prisma", "Action": "Champ natif Parse" });
    sheet.addRow({ "Champ cible": "createdAt", "Type Parse": "Date (natif Parse)", "Colonne Prisma": "createdAt", "Source": "Prisma", "Action": "Champ natif Parse" });
    sheet.addRow({ "Champ cible": "updatedAt", "Type Parse": "Date (natif Parse)", "Colonne Prisma": "updatedAt", "Source": "Prisma", "Action": "Champ natif Parse" });
    for (const [field, definition] of Object.entries(fields)) sheet.addRow({ "Champ cible": field, "Type Parse": definition.type ?? "String", "Colonne Prisma": columns.some((c) => c.column_name === field) ? field : "", "Source": columns.some((c) => c.column_name === field) ? "Prisma" : "Parse existant", "Action": added.includes(field) ? "À ajouter" : "Conserver" });
    const duplicateSheet = workbook.addWorksheet(`${safeName.slice(0, 24)} doublons`); style(duplicateSheet, ["Colonne Prisma", "Action"]); duplicates.forEach((d) => duplicateSheet.addRow({ "Colonne Prisma": d, "Action": d === "id" ? "Mapper vers objectId" : "Champ natif/existant conservé" }));
    summary.addRow({ parse: target.parse, prisma: target.prisma, columns: columns.length, fields: Object.keys(existing).length, add: added.length, duplicates: duplicates.length });
  }
  summary.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } }; summary.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F4E78" } };
  const output = path.resolve(process.cwd(), "docs/cibles-CppLigneTaxibrousse-LigneReseau.xlsx"); await mkdir(path.dirname(output), { recursive: true }); await workbook.xlsx.writeFile(output); console.log(`Fichier cible créé : ${output}`);
} finally { await prisma.$disconnect(); }
