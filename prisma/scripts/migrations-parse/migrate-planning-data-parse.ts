/** Copie les données de planning et d'équipes vers Parse, de façon idempotente. */
import path from "node:path";
import dotenv from "dotenv";
import { PrismaClient } from "@prisma/client";

for (const candidate of [path.resolve(process.cwd(), "server/.env"), path.resolve(process.cwd(), ".env"), path.resolve(process.cwd(), "../.env")]) dotenv.config({ path: candidate });

const appId = process.env.PARSE_APP_ID;
const restKey = process.env.PARSE_API_KEY_REST;
const masterKey = process.env.PARSE_MASTER_KEY;
const host = process.env.PARSE_QA === "yes" ? process.env.PARSE_URL_QA : process.env.PARSE_PROD_URL;
if (!appId || !restKey || !masterKey || !host) throw new Error("Configuration Parse incomplète.");
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL est obligatoire pour la migration.");

const base = `${host.replace(/\/$/, "")}/parse`;
const headers = { "Content-Type": "application/json", "X-Parse-Application-Id": appId, "X-Parse-REST-API-Key": restKey, "X-Parse-Master-Key": masterKey };
const prisma = new PrismaClient();
type Row = Record<string, unknown> & { id: string; createdAt?: Date; updatedAt?: Date };

function value(v: unknown): unknown {
  if (v instanceof Date) return { __type: "Date", iso: v.toISOString() };
  if (typeof v === "bigint") return Number(v);
  if (v && typeof v === "object" && typeof (v as { toNumber?: unknown }).toNumber === "function") return Number((v as { toNumber: () => number }).toNumber());
  if (Array.isArray(v)) return v.map(value);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, value(x)]));
  return v;
}

async function json(response: Response) { return await response.json().catch(() => ({})) as { error?: string; results?: Array<{ objectId: string }>; objectId?: string; fields?: Record<string, unknown> }; }

async function save(className: string, row: Row) {
  const prismaId = String(row.id);
  const where = encodeURIComponent(JSON.stringify({ prismaId }));
  const lookup = await fetch(`${base}/classes/${className}?where=${where}&limit=1`, { headers });
  const found = await json(lookup);
  if (!lookup.ok) throw new Error(`Lecture Parse ${className} impossible (${lookup.status}) : ${found.error ?? "erreur inconnue"}`);
  const data = Object.fromEntries(Object.entries(row).filter(([k]) => !["id", "createdAt", "updatedAt"].includes(k)));
  data.prismaId = prismaId;
  if (row.createdAt) data.createdAtPrisma = row.createdAt;
  const current = found.results?.[0];
  const response = await fetch(`${base}/classes/${className}${current ? `/${current.objectId}` : ""}`, {
    method: current ? "PUT" : "POST", headers, body: JSON.stringify(value(data)),
  });
  const body = await json(response);
  if (!response.ok) throw new Error(`Écriture Parse ${className} impossible (${response.status}) : ${body.error ?? "erreur inconnue"}`);
  return current?.objectId ?? body.objectId;
}

async function main() {
  const planning = await prisma.planningDeparture.findMany() as unknown as Row[];
  const equipes = await prisma.vehiculeEquipe.findMany() as unknown as Row[];
  for (const row of planning) await save("PlanningDeparture", row);
  for (const row of equipes) await save("VehiculeEquipe", row);
  console.log(JSON.stringify({ PlanningDeparture: planning.length, VehiculeEquipe: equipes.length }));
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
