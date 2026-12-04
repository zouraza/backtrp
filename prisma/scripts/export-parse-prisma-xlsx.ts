import path from "node:path";
import { mkdir, readdir, readFile } from "node:fs/promises";
import dotenv from "dotenv";
import ExcelJS from "exceljs";
import { PrismaClient } from "@prisma/client";

for (const candidate of [path.resolve(process.cwd(), "server/.env"), path.resolve(process.cwd(), ".env"), path.resolve(process.cwd(), "../.env")]) {
  dotenv.config({ path: candidate });
}

const appId = process.env.PARSE_APP_ID;
const restKey = process.env.PARSE_API_KEY_REST;
const masterKey = process.env.PARSE_MASTER_KEY;
const host = process.env.PARSE_QA === "yes" ? process.env.PARSE_URL_QA : process.env.PARSE_PROD_URL;
if (!appId || !restKey || !host) throw new Error("Configuration PARSE_* incomplète.");
if (!process.env.PARSE_URL_QA) throw new Error("PARSE_URL_QA est obligatoire.");

const baseUrl = `${host.replace(/\/$/, "")}/parse`;
const headers = { "X-Parse-Application-Id": appId, "X-Parse-REST-API-Key": restKey, ...(masterKey ? { "X-Parse-Master-Key": masterKey } : {}) };
type ParseUser = { objectId: string; username?: string; fullName?: string; displayName?: string; role?: unknown; cooperativeId?: string };
type LocalUser = { id: string; username: string; displayName: string | null; role: string; cooperativeId: string | null; cooperative: { name: string } | null };

const prisma = new PrismaClient();
try {
  const response = await fetch(`${baseUrl}/users?limit=1000&keys=objectId,username,fullName,displayName,role,cooperativeId`, { headers });
  const parseBody = await response.json() as { results?: ParseUser[]; error?: string };
  if (!response.ok) throw new Error(`Parse ${response.status}: ${parseBody.error ?? "erreur inconnue"}`);
  const parseUsers = parseBody.results ?? [];
  const [localUsers, cooperatives] = await Promise.all([
    prisma.user.findMany({ select: { id: true, username: true, displayName: true, role: true, cooperativeId: true, cooperative: { select: { name: true } } } }),
    prisma.cooperative.findMany({ select: { id: true, name: true } }),
  ]) as [LocalUser[], { id: string; name: string }[]];
  const localByUsername = new Map(localUsers.map((u) => [u.username.toLowerCase(), u]));
  const parseByUsername = new Map(parseUsers.filter((u) => u.username).map((u) => [u.username!.toLowerCase(), u]));
  const coopIds = new Set(cooperatives.map((c) => c.id));
  const migrationsRoot = path.resolve(process.cwd(), "server/prisma/migrations");
  const migrationDirs = (await readdir(migrationsRoot, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  const roleOf = (u: ParseUser) => typeof u.role === "string" ? u.role.trim().toUpperCase() : u.role ? "POINTEUR_PARSE_ROLE" : "";
  const comparison = parseUsers.map((p) => {
    const local = p.username ? localByUsername.get(p.username.toLowerCase()) : undefined;
    const role = roleOf(p);
    const issues: string[] = [];
    if (!p.username) issues.push("username Parse manquant");
    if (!role) issues.push("role Parse manquant");
    if (role === "COOPERATIVE" && !p.cooperativeId) issues.push("cooperativeId Parse manquant");
    if (p.cooperativeId && !coopIds.has(p.cooperativeId)) issues.push("cooperativeId absent de Prisma");
    if (!local) issues.push("absent de Prisma");
    else {
      if (local.role !== role && role !== "POINTEUR_PARSE_ROLE") issues.push(`role différent: Parse=${role}, Prisma=${local.role}`);
      if ((local.cooperativeId ?? "") !== (p.cooperativeId ?? "")) issues.push("cooperativeId différent");
    }
    return { parse: p, local, role, issues };
  });
  const missingParse = localUsers.filter((u) => !parseByUsername.has(u.username.toLowerCase()));
  const wb = new ExcelJS.Workbook();
  wb.creator = "CPP-Transport";
  wb.created = new Date();
  const header = (sheet: ExcelJS.Worksheet, columns: string[]) => {
    sheet.columns = columns.map((header) => ({ header, key: header, width: Math.max(16, Math.min(42, header.length + 4)) }));
    sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F4E78" } };
    sheet.autoFilter = { from: "A1", to: `${String.fromCharCode(64 + columns.length)}1` };
    sheet.views = [{ state: "frozen", ySplit: 1 }];
  };
  const summary = wb.addWorksheet("Résumé");
  summary.columns = [{ header: "Indicateur", key: "k", width: 34 }, { header: "Valeur", key: "v", width: 18 }];
  summary.addRows([
    ["Date du contrôle", new Date().toISOString()], ["URL Parse", baseUrl], ["Comptes Parse", parseUsers.length], ["Utilisateurs Prisma", localUsers.length], ["Avec anomalie", comparison.filter((x) => x.issues.length).length], ["Présents seulement dans Prisma", missingParse.length], ["Lecture seule", "Oui"],
  ]);
  summary.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } }; summary.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F4E78" } };
  const compare = wb.addWorksheet("Comparaison");
  header(compare, ["Username", "Parse objectId", "Nom Parse", "Rôle Parse", "CooperativeId Parse", "Nom Prisma", "Rôle Prisma", "CooperativeId Prisma", "Coopérative Prisma", "Statut", "Anomalies"]);
  for (const x of comparison) compare.addRow({ "Username": x.parse.username ?? "", "Parse objectId": x.parse.objectId, "Nom Parse": x.parse.fullName ?? x.parse.displayName ?? "", "Rôle Parse": x.role, "CooperativeId Parse": x.parse.cooperativeId ?? "", "Nom Prisma": x.local?.displayName ?? "", "Rôle Prisma": x.local?.role ?? "", "CooperativeId Prisma": x.local?.cooperativeId ?? "", "Coopérative Prisma": x.local?.cooperative?.name ?? "", "Statut": x.issues.length ? "À CORRIGER" : "Aligné", "Anomalies": x.issues.join(" | ") });
  const onlyPrisma = wb.addWorksheet("Seulement Prisma");
  header(onlyPrisma, ["Username", "ID Prisma", "Nom", "Rôle", "CooperativeId", "Coopérative"]);
  for (const u of missingParse) onlyPrisma.addRow({ "Username": u.username, "ID Prisma": u.id, "Nom": u.displayName ?? "", "Rôle": u.role, "CooperativeId": u.cooperativeId ?? "", "Coopérative": u.cooperative?.name ?? "" });
  const onlyParse = wb.addWorksheet("Anomalies Parse");
  header(onlyParse, ["Username", "ObjectId Parse", "Nom", "Rôle", "CooperativeId", "Anomalies"]);
  for (const x of comparison.filter((x) => x.issues.length)) onlyParse.addRow({ "Username": x.parse.username ?? "", "ObjectId Parse": x.parse.objectId, "Nom": x.parse.fullName ?? x.parse.displayName ?? "", "Rôle": x.role, "CooperativeId": x.parse.cooperativeId ?? "", "Anomalies": x.issues.join(" | ") });
  const coopSheet = wb.addWorksheet("Coopératives Prisma");
  header(coopSheet, ["ID Prisma", "Nom"]);
  for (const c of cooperatives) coopSheet.addRow({ "ID Prisma": c.id, "Nom": c.name });
  const migrationSheet = wb.addWorksheet("Migrations Prisma");
  header(migrationSheet, ["Migration", "Table ou opération SQL", "Référence"]);
  for (const migration of migrationDirs) {
    const sql = await readFile(path.join(migrationsRoot, migration, "migration.sql"), "utf8");
    const tables = [...sql.matchAll(/CREATE TABLE "([^"]+)"/g)].map((m) => m[1]);
    const alters = [...sql.matchAll(/ALTER TABLE "([^"]+)"/g)].map((m) => m[1]);
    const refs = [...new Set([...tables, ...alters])];
    if (refs.length === 0) migrationSheet.addRow({ "Migration": migration, "Table ou opération SQL": "(enum/index/contrainte)", "Référence": `server/prisma/migrations/${migration}/migration.sql` });
    else for (const table of refs) migrationSheet.addRow({ "Migration": migration, "Table ou opération SQL": table, "Référence": `server/prisma/migrations/${migration}/migration.sql` });
  }
  const referenceSheet = wb.addWorksheet("Référence Parse");
  header(referenceSheet, ["Parse classe/champ", "Usage", "Référence Prisma/migration", "Action"]);
  referenceSheet.addRows([
    { "Parse classe/champ": "_User.username", "Usage": "Identifiant de connexion", "Référence Prisma/migration": "User.username", "Action": "Comparer" },
    { "Parse classe/champ": "_User.fullName", "Usage": "Nom affiché", "Référence Prisma/migration": "User.displayName", "Action": "Comparer" },
    { "Parse classe/champ": "_User.role", "Usage": "Profil CPP-Transport", "Référence Prisma/migration": "User.role / enum Role", "Action": "Comparer" },
    { "Parse classe/champ": "_User.cooperativeId", "Usage": "Périmètre des données", "Référence Prisma/migration": "User.cooperativeId → Cooperative.id", "Action": "Comparer" },
    { "Parse classe/champ": "Données métier Parse", "Usage": "Aucune synchronisation automatique", "Référence Prisma/migration": "Tables définies dans server/prisma/migrations", "Action": "Ne pas créer de doublon" },
  ]);
  for (const sheet of [compare, onlyPrisma, onlyParse, coopSheet]) {
    sheet.eachRow((row, n) => { if (n > 1 && row.getCell(10).value === "À CORRIGER") row.getCell(10).font = { color: { argb: "FF9C0006" }, bold: true }; });
  }
  const output = path.resolve(process.cwd(), "docs/parse-prisma-comparaison.xlsx");
  await mkdir(path.dirname(output), { recursive: true });
  await wb.xlsx.writeFile(output);
  console.log(`Fichier Excel créé : ${output}`);
} finally { await prisma.$disconnect(); }
