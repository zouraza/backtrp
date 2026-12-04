import path from "node:path";
import dotenv from "dotenv";
import { PrismaClient } from "@prisma/client";

for (const candidate of [path.resolve(process.cwd(), "server/.env"), path.resolve(process.cwd(), ".env"), path.resolve(process.cwd(), "../.env")]) dotenv.config({ path: candidate });
const appId = process.env.PARSE_APP_ID, restKey = process.env.PARSE_API_KEY_REST, masterKey = process.env.PARSE_MASTER_KEY;
const host = process.env.PARSE_QA === "yes" ? process.env.PARSE_URL_QA : process.env.PARSE_PROD_URL;
if (!appId || !restKey || !host || !masterKey) throw new Error("Configuration Parse incomplète.");
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL est obligatoire pour lire les colonnes Prisma.");

const baseUrl = `${host.replace(/\/$/, "")}/parse`;
const headers = { "Content-Type": "application/json", "X-Parse-Application-Id": appId, "X-Parse-REST-API-Key": restKey, "X-Parse-Master-Key": masterKey };
const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
const parseType = (dataType: string, udtName: string) => {
  if (dataType === "boolean") return "Boolean";
  if (["smallint", "integer", "bigint", "numeric", "real", "double precision"].includes(dataType)) return "Number";
  if (["date", "timestamp without time zone", "timestamp with time zone"].includes(dataType)) return "Date";
  if (dataType === "jsonb" || dataType === "json") return "Object";
  if (dataType === "ARRAY" || udtName.startsWith("_")) return "Array";
  return "String";
};
const migrations = [
  ["CppCooperative", "Cooperative"],
  ["Rattachement", "Rattachement"],
  ["Organisation", "Organisation"],
  ["AccordDistribution", "AccordDistribution"],
  ["Partenaire", "Partenaire"],
  ["AdhesionService", "AdhesionService"],
  ["OperationService", "OperationService"],
  ["DemandeService", "DemandeService"],
] as const;

const prisma = new PrismaClient();
try {
  const summary: Array<{ parseClass: string; prismaTable: string; added: string[]; duplicatesIgnored: string[]; action: string }> = [];
  for (const [parseClass, prismaTable] of migrations) {
    const schemaResponse = await fetch(`${baseUrl}/schemas/${parseClass}`, { headers });
    const schema = await schemaResponse.json().catch(() => ({})) as { fields?: Record<string, { type?: string }>; error?: string };
    const columns = await prisma.$queryRawUnsafe<Array<{ column_name: string; data_type: string; udt_name: string }>>(`SELECT column_name, data_type, udt_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = '${prismaTable}' ORDER BY ordinal_position`);
    if (!columns.length) throw new Error(`La table Prisma ${prismaTable} est introuvable.`);
    const fields: Record<string, { type: string }> = { ...(schema.fields ?? {}) };
    const seen = new Set(Object.keys(fields).map(normalize));
    const added: string[] = [], duplicatesIgnored: string[] = [];
    for (const column of columns) {
      if (["id", "createdAt", "updatedAt"].includes(column.column_name)) { duplicatesIgnored.push(column.column_name); continue; }
      if (seen.has(normalize(column.column_name))) { duplicatesIgnored.push(column.column_name); continue; }
      fields[column.column_name] = { type: parseType(column.data_type, column.udt_name) };
      seen.add(normalize(column.column_name));
      added.push(column.column_name);
    }
    const payload = { className: parseClass, fields };
    const missing = schemaResponse.status === 404 || (schemaResponse.status === 400 && (schema.error ?? "").toLowerCase().includes("does not exist"));
    if (missing) {
      const response = await fetch(`${baseUrl}/schemas`, { method: "POST", headers, body: JSON.stringify(payload) });
      const body = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(`Création Parse ${parseClass} ${response.status}: ${body.error ?? "erreur inconnue"}`);
      summary.push({ parseClass, prismaTable, added, duplicatesIgnored, action: "créée" });
    } else if (schemaResponse.ok && added.length) {
      const response = await fetch(`${baseUrl}/schemas/${parseClass}`, { method: "PUT", headers, body: JSON.stringify(payload) });
      const body = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(`Mise à jour Parse ${parseClass} ${response.status}: ${body.error ?? "erreur inconnue"}`);
      summary.push({ parseClass, prismaTable, added, duplicatesIgnored, action: "mise à jour" });
    } else if (schemaResponse.ok) {
      summary.push({ parseClass, prismaTable, added: [], duplicatesIgnored, action: "déjà alignée" });
    } else {
      throw new Error(`Lecture Parse ${parseClass} ${schemaResponse.status}: ${schema.error ?? "erreur inconnue"}`);
    }
  }
  console.log(JSON.stringify(summary, null, 2));
} finally {
  await prisma.$disconnect();
}
