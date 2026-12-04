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
if (!appId || !restKey || !host) throw new Error("Configuration PARSE_* incomplète.");
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL est obligatoire.");
const baseUrl = `${host.replace(/\/$/, "")}/parse`;
const headers = { "X-Parse-Application-Id": appId, "X-Parse-REST-API-Key": restKey, ...(masterKey ? { "X-Parse-Master-Key": masterKey } : {}) };
const prisma = new PrismaClient();
const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const aliases: Record<string, string[]> = { id: ["objectId", "id"], name: ["name", "nom", "libelle"], phone: ["phone", "telephone", "tel"], email: ["email", "mail"], address: ["address", "adresse"], logoUrl: ["logoUrl", "logo"] };

async function parseJson(url: string) {
  const r = await fetch(url, { headers });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Parse ${r.status}: ${(b as { error?: string }).error ?? "erreur inconnue"}`);
  return b as Record<string, unknown>;
}

try {
  const schema = await parseJson(`${baseUrl}/schemas/CppCooperative`);
  const objects = await parseJson(`${baseUrl}/classes/CppCooperative?limit=1000`);
  const parseFields = Object.keys((schema.fields ?? {}) as Record<string, unknown>).sort();
  const parseRows = (objects.results ?? []) as Record<string, unknown>[];
  const prismaColumns = await prisma.$queryRawUnsafe<Array<{ column_name: string; data_type: string; is_nullable: string }>>(`SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'Cooperative' ORDER BY ordinal_position`);
  const prismaFields = prismaColumns.map((c) => c.column_name);
  const equivalent = (p: string, q: string) => normalize(p) === normalize(q) || (aliases[p] ?? []).some((a) => normalize(a) === normalize(q));
  const comparison = [
    ...prismaFields.map((p) => { const match = parseFields.find((q) => equivalent(p, q)); return { source: "Prisma", prisma: p, parse: match ?? "", statut: match ? "Correspondance possible" : "Absent de Parse" }; }),
    ...parseFields.filter((q) => !prismaFields.some((p) => equivalent(p, q))).map((q) => ({ source: "Parse", prisma: "", parse: q, statut: "Absent de Prisma" })),
  ];
  const wb = new ExcelJS.Workbook(); wb.creator = "CPP-Transport"; wb.created = new Date();
  const style = (sheet: ExcelJS.Worksheet, columns: string[]) => { sheet.columns = columns.map((header) => ({ header, key: header, width: Math.max(18, Math.min(42, header.length + 5)) })); sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } }; sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F4E78" } }; sheet.views = [{ state: "frozen", ySplit: 1 }]; sheet.autoFilter = { from: "A1", to: `${String.fromCharCode(64 + columns.length)}1` }; };
  const summary = wb.addWorksheet("Résumé"); style(summary, ["Élément", "Valeur"]); summary.addRows([["Classe Parse", "CppCooperative"], ["Table Prisma", "Cooperative"], ["Colonnes Prisma", prismaFields.length], ["Champs Parse", parseFields.length], ["Lignes Parse", parseRows.length], ["Champs absents de Parse", comparison.filter((x) => x.statut === "Absent de Parse").length], ["Champs absents de Prisma", comparison.filter((x) => x.statut === "Absent de Prisma").length], ["Contrôle", "Lecture seule"]]);
  const c = wb.addWorksheet("Comparaison colonnes"); style(c, ["Source", "Colonne Prisma", "Champ Parse", "Statut"]); comparison.forEach((x) => c.addRow(x));
  const p = wb.addWorksheet("Colonnes Prisma"); style(p, ["Colonne", "Type PostgreSQL", "Nullable"]); prismaColumns.forEach((x) => p.addRow({ "Colonne": x.column_name, "Type PostgreSQL": x.data_type, "Nullable": x.is_nullable }));
  const ps = wb.addWorksheet("Champs Parse"); style(ps, ["Champ Parse"]); parseFields.forEach((x) => ps.addRow({ "Champ Parse": x }));
  const data = wb.addWorksheet("Exemples Parse"); style(data, ["objectId", "Nom", "Champs présents"]); parseRows.slice(0, 100).forEach((row) => data.addRow({ objectId: String(row.objectId ?? ""), Nom: String(row.name ?? row.nom ?? row.fullName ?? ""), "Champs présents": Object.keys(row).sort().join(", ") }));
  for (const row of c.getRows(2, c.rowCount) ?? []) { if (row.getCell(4).value !== "Correspondance possible") row.getCell(4).font = { bold: true, color: { argb: "FF9C0006" } }; }
  const output = path.resolve(process.cwd(), "docs/cooperative-prisma-parse-comparaison.xlsx"); await mkdir(path.dirname(output), { recursive: true }); await wb.xlsx.writeFile(output); console.log(`Fichier Excel créé : ${output}`);
} finally { await prisma.$disconnect(); }
