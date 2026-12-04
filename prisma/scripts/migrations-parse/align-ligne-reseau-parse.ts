import path from "node:path";
import dotenv from "dotenv";
import { PrismaClient } from "@prisma/client";

for (const candidate of [path.resolve(process.cwd(), "server/.env"), path.resolve(process.cwd(), ".env"), path.resolve(process.cwd(), "../.env")]) dotenv.config({ path: candidate });
const appId = process.env.PARSE_APP_ID, restKey = process.env.PARSE_API_KEY_REST, masterKey = process.env.PARSE_MASTER_KEY;
const host = process.env.PARSE_QA === "yes" ? process.env.PARSE_URL_QA : process.env.PARSE_PROD_URL;
if (!appId || !restKey || !host || !masterKey) throw new Error("Configuration Parse incomplète.");
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL est obligatoire.");
const baseUrl = `${host.replace(/\/$/, "")}/parse`;
const headers = { "Content-Type": "application/json", "X-Parse-Application-Id": appId, "X-Parse-REST-API-Key": restKey, "X-Parse-Master-Key": masterKey };
const parseType = (t: string) => t === "boolean" ? "Boolean" : ["integer", "bigint", "numeric", "real", "double precision"].includes(t) ? "Number" : ["date", "timestamp without time zone", "timestamp with time zone"].includes(t) ? "Date" : t === "jsonb" || t === "json" ? "Object" : t.endsWith("[]") ? "Array" : "String";
const normalize = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, "");
const prisma = new PrismaClient();
const CLASS_NAME = "CppLigneTaxibrousse";

try {
  const schemaResponse = await fetch(`${baseUrl}/schemas/${CLASS_NAME}`, { headers });
  const schema = await schemaResponse.json().catch(() => ({})) as { fields?: Record<string, { type?: string }>; error?: string };
  const columns = await prisma.$queryRawUnsafe<Array<{ column_name: string; data_type: string }>>(`SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'LigneReseau' ORDER BY ordinal_position`);
  if (!columns.length) throw new Error("La table Prisma LigneReseau est introuvable.");
  const fields: Record<string, { type: string }> = { ...(schema.fields ?? {}) };
  const seen = new Set(Object.keys(fields).map(normalize));
  const added: string[] = [], duplicates: string[] = [];
  for (const column of columns) {
    if (["id", "createdAt", "updatedAt"].includes(column.column_name)) { duplicates.push(column.column_name); continue; }
    if (seen.has(normalize(column.column_name))) { duplicates.push(column.column_name); continue; }
    fields[column.column_name] = { type: parseType(column.data_type) };
    seen.add(normalize(column.column_name));
    added.push(column.column_name);
  }
  // Champs composés utilisés par le formulaire réseau et stockés dans Parse.
  for (const field of ["zones", "aller", "retour"] as const) {
    if (!seen.has(normalize(field))) {
      fields[field] = { type: "Array" };
      seen.add(normalize(field));
      added.push(field);
    }
  }
  for (const field of ["villeDepart", "villeArrivee"] as const) {
    if (!seen.has(normalize(field))) {
      fields[field] = { type: "Pointer", targetClass: "CppVille" };
      seen.add(normalize(field));
      added.push(field);
    }
  }
  const payload = { className: CLASS_NAME, fields };
  const missing = schemaResponse.status === 404 || (schemaResponse.status === 400 && (schema.error ?? "").toLowerCase().includes("does not exist"));
  if (missing) {
    const response = await fetch(`${baseUrl}/schemas`, { method: "POST", headers, body: JSON.stringify(payload) });
    const body = await response.json().catch(() => ({})) as { error?: string };
    if (!response.ok) throw new Error(`Création Parse ${response.status}: ${body.error ?? "erreur inconnue"}`);
    console.log(`Classe Parse ${CLASS_NAME} créée.`);
  } else if (schemaResponse.ok && added.length) {
    const response = await fetch(`${baseUrl}/schemas/${CLASS_NAME}`, { method: "PUT", headers, body: JSON.stringify(payload) });
    const body = await response.json().catch(() => ({})) as { error?: string };
    if (!response.ok) throw new Error(`Mise à jour Parse ${response.status}: ${body.error ?? "erreur inconnue"}`);
    console.log(`Classe Parse ${CLASS_NAME} mise à jour : ${added.length} colonne(s) ajoutée(s).`);
  } else if (schemaResponse.ok) console.log(`Classe Parse ${CLASS_NAME} déjà alignée.`);
  else throw new Error(`Lecture Parse ${schemaResponse.status}: ${schema.error ?? "erreur inconnue"}`);
  console.log(JSON.stringify({ prismaColumns: columns.map((c) => c.column_name), parseFields: Object.keys(fields), added, duplicatesIgnored: duplicates }, null, 2));
} finally { await prisma.$disconnect(); }
