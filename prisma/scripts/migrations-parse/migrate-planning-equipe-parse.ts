/** Aligne et synchronise les donnees du planning d'equipe vers Parse. */
import path from "node:path";
import dotenv from "dotenv";
import { PrismaClient } from "@prisma/client";

for (const candidate of [path.resolve(process.cwd(), "server/.env"), path.resolve(process.cwd(), ".env"), path.resolve(process.cwd(), "../.env")]) dotenv.config({ path: candidate });
const appId = process.env.PARSE_APP_ID, restKey = process.env.PARSE_API_KEY_REST, masterKey = process.env.PARSE_MASTER_KEY;
const host = process.env.PARSE_QA === "yes" ? process.env.PARSE_URL_QA : process.env.PARSE_PROD_URL;
if (!appId || !restKey || !masterKey || !host) throw new Error("Configuration Parse incomplete.");
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL est obligatoire.");
const baseUrl = `${host.replace(/\/$/, "")}/parse`;
const headers = { "Content-Type": "application/json", "X-Parse-REST-API-Key": restKey, "X-Parse-Application-Id": appId, "X-Parse-Master-Key": masterKey };
const prisma = new PrismaClient();
type Row = Record<string, unknown>;
const classes = ["TypeIndisponibilite", "Personnel", "ModeleEquipe", "TacheEquipe", "AffectationEquipe", "MembreAgenda"] as const;

function parseType(type: string) {
  if (type === "boolean") return "Boolean";
  if (["integer", "bigint", "numeric", "real", "double precision"].includes(type)) return "Number";
  if (["date", "timestamp without time zone", "timestamp with time zone"].includes(type)) return "Date";
  if (type === "jsonb" || type === "json") return "Object";
  if (type.endsWith("[]")) return "Array";
  return "String";
}
function parseValue(value: unknown): unknown {
  if (value instanceof Date) return { __type: "Date", iso: value.toISOString() };
  if (Array.isArray(value)) return value.map(parseValue);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, parseValue(item)]));
  return value;
}
async function json(response: Response) { return await response.json().catch(() => ({})) as { error?: string; results?: Array<{ objectId: string }>; objectId?: string; fields?: Record<string, { type?: string }> }; }

async function alignSchema(className: string) {
  const existingResponse = await fetch(`${baseUrl}/schemas/${className}`, { headers });
  const existing = await json(existingResponse);
  const columns = await prisma.$queryRawUnsafe<Array<{ column_name: string; data_type: string }>>(`SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = '${className}' ORDER BY ordinal_position`);
  if (!columns.length) throw new Error(`Table Prisma ${className} introuvable.`);
  const fields: Record<string, { type: string }> = { prismaId: { type: "String" }, createdAtPrisma: { type: "Date" }, ...(existing.fields ?? {}) };
  const normalized = new Set(Object.keys(fields).map((x) => x.toLowerCase().replace(/[^a-z0-9]/g, "")));
  for (const column of columns) {
    if (["id", "createdAt", "updatedAt"].includes(column.column_name)) continue;
    const key = column.column_name.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!normalized.has(key)) { fields[column.column_name] = { type: parseType(column.data_type) }; normalized.add(key); }
  }
  // Parse interdit de changer le type d'un champ existant. Les anciennes versions
  // avaient créé ces champs JSON comme Object ; on ajoute donc des champs tableaux.
  if (className === "ModeleEquipe") for (const key of ["membres", "creneaux", "besoins"]) {
    if (existing.fields?.[key]?.type !== "Array") fields[`${key}Array`] = { type: "Array" };
  }
  const missing = existingResponse.status === 404 || (existingResponse.status === 400 && (existing.error ?? "").toLowerCase().includes("does not exist"));
  const response = await fetch(`${baseUrl}/schemas${missing ? "" : `/${className}`}`, { method: missing ? "POST" : "PUT", headers, body: JSON.stringify({ className, fields }) });
  const body = await json(response);
  if (!response.ok) throw new Error(`Schema Parse ${className} impossible (${response.status}) : ${body.error ?? "erreur inconnue"}`);
}

async function save(className: string, row: Row) {
  const prismaId = String(row.id);
  const where = encodeURIComponent(JSON.stringify({ prismaId }));
  const lookup = await fetch(`${baseUrl}/classes/${className}?where=${where}&limit=1`, { headers });
  const found = await json(lookup);
  if (!lookup.ok) throw new Error(`Lecture Parse ${className} impossible (${lookup.status}) : ${found.error ?? "erreur inconnue"}`);
  const data = Object.fromEntries(Object.entries(row).filter(([key]) => !["id", "createdAt", "updatedAt"].includes(key)));
  if (className === "ModeleEquipe") for (const key of ["membres", "creneaux", "besoins"]) {
    if (Array.isArray(data[key])) data[`${key}Array`] = data[key];
    delete data[key];
  }
  data.prismaId = prismaId;
  if (row.createdAt instanceof Date) data.createdAtPrisma = row.createdAt;
  const current = found.results?.[0];
  const response = await fetch(`${baseUrl}/classes/${className}${current ? `/${current.objectId}` : ""}`, { method: current ? "PUT" : "POST", headers, body: JSON.stringify(parseValue(data)) });
  const body = await json(response);
  if (!response.ok) throw new Error(`Ecriture Parse ${className} impossible (${response.status}) : ${body.error ?? "erreur inconnue"}`);
}

async function main() {
  for (const className of classes) await alignSchema(className);
  const datasets: Array<[typeof classes[number], Row[]]> = [
    ["TypeIndisponibilite", (await prisma.typeIndisponibilite.findMany()) as unknown as Row[]],
    ["Personnel", (await prisma.personnel.findMany()) as unknown as Row[]],
    ["ModeleEquipe", (await prisma.modeleEquipe.findMany()) as unknown as Row[]],
    ["TacheEquipe", (await prisma.tacheEquipe.findMany()) as unknown as Row[]],
    ["AffectationEquipe", (await prisma.affectationEquipe.findMany()) as unknown as Row[]],
    ["MembreAgenda", (await prisma.membreAgenda.findMany()) as unknown as Row[]],
  ];
  for (const [className, rows] of datasets) for (const row of rows) await save(className, row);
  console.log(JSON.stringify(Object.fromEntries(datasets.map(([name, rows]) => [name, rows.length])), null, 2));
}
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
