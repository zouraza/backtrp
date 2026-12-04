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
const prisma = new PrismaClient();
try {
  const schemaResponse = await fetch(`${baseUrl}/schemas/DocumentVehicule`, { headers });
  const schema = await schemaResponse.json().catch(() => ({})) as { fields?: Record<string, { type?: string }>; error?: string };
  const columns = await prisma.$queryRawUnsafe<Array<{ column_name: string; data_type: string }>>(`SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'DocumentVehicule' ORDER BY ordinal_position`);
  if (!columns.length) throw new Error("La table Prisma DocumentVehicule est introuvable ou vide.");
  const fields: Record<string, { type: string }> = { ...(schema.fields ?? {}) };
  const seen = new Set(Object.keys(fields).map((x) => x.toLowerCase()));
  const added: string[] = [];
  for (const column of columns) {
    if (["id", "createdAt", "updatedAt"].includes(column.column_name)) continue;
    if (seen.has(column.column_name.toLowerCase())) continue;
    fields[column.column_name] = { type: parseType(column.data_type) }; seen.add(column.column_name.toLowerCase()); added.push(column.column_name);
  }
  const payload = { className: "DocumentVehicule", fields };
  const classMissing = schemaResponse.status === 404 || (schemaResponse.status === 400 && (schema.error ?? "").toLowerCase().includes("does not exist"));
  if (classMissing) {
    const created = await fetch(`${baseUrl}/schemas`, { method: "POST", headers, body: JSON.stringify(payload) });
    const body = await created.json().catch(() => ({})) as { error?: string };
    if (!created.ok) throw new Error(`Création Parse ${created.status}: ${body.error ?? "erreur inconnue"}`);
    console.log("Classe Parse DocumentVehicule créée.");
  } else if (schemaResponse.ok && added.length) {
    const updated = await fetch(`${baseUrl}/schemas/DocumentVehicule`, { method: "PUT", headers, body: JSON.stringify(payload) });
    const body = await updated.json().catch(() => ({})) as { error?: string };
    if (!updated.ok) throw new Error(`Mise à jour Parse ${updated.status}: ${body.error ?? "erreur inconnue"}`);
    console.log(`Classe Parse DocumentVehicule déjà présente : ${added.length} champ(s) ajouté(s).`);
  } else if (schemaResponse.ok) {
    console.log("Classe Parse DocumentVehicule déjà présente et alignée.");
  } else throw new Error(`Lecture Parse ${schemaResponse.status}: ${schema.error ?? "erreur inconnue"}`);
  console.log(JSON.stringify({ prismaColumns: columns.map((c) => c.column_name), parseFields: Object.keys(fields), added, uniquePrisma: ["vehiculeId", "type"] }, null, 2));
} finally { await prisma.$disconnect(); }
