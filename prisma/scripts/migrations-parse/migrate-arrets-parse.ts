import path from "node:path";
import dotenv from "dotenv";
import { PrismaClient } from "@prisma/client";

for (const candidate of [path.resolve(process.cwd(), "server/.env"), path.resolve(process.cwd(), ".env"), path.resolve(process.cwd(), "../.env")]) dotenv.config({ path: candidate });
const appId = process.env.PARSE_APP_ID, restKey = process.env.PARSE_API_KEY_REST, masterKey = process.env.PARSE_MASTER_KEY;
const host = process.env.PARSE_QA === "yes" ? process.env.PARSE_URL_QA : process.env.PARSE_PROD_URL;
if (!appId || !restKey || !masterKey || !host) throw new Error("Configuration Parse incomplète.");
const baseUrl = `${host.replace(/\/$/, "")}/parse`;
const headers = { "Content-Type": "application/json", "X-Parse-Application-Id": appId, "X-Parse-REST-API-Key": restKey, "X-Parse-Master-Key": masterKey };
const prisma = new PrismaClient();

async function json(url: string, init?: RequestInit) {
  const response = await fetch(url, init);
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new Error(`Parse ${response.status}: ${String(body.error ?? response.statusText)}`);
  return body;
}

try {
  const schema = { className: "CppBusArret", fields: { prismaId: { type: "String" }, cityId: { type: "String" }, cityName: { type: "String" }, nom: { type: "String" }, code: { type: "String" }, type: { type: "String" }, typesLignes: { type: "String" }, lat: { type: "Number" }, lng: { type: "Number" }, adresse: { type: "String" }, actif: { type: "Boolean" }, cooperativeId: { type: "String" } } };
  const check = await fetch(`${baseUrl}/schemas/CppBusArret`, { headers });
  const existing = await check.json().catch(() => ({})) as { fields?: Record<string, unknown>; error?: string };
  const missing = check.status === 404 || (check.status === 400 && (existing.error ?? "").toLowerCase().includes("does not exist"));
  if (missing) await json(`${baseUrl}/schemas`, { method: "POST", headers, body: JSON.stringify(schema) });
  else if (check.ok) {
    const fields = { ...(existing.fields ?? {}) } as Record<string, unknown>;
    for (const [name, definition] of Object.entries(schema.fields)) if (!fields[name]) fields[name] = definition;
    await json(`${baseUrl}/schemas/CppBusArret`, { method: "PUT", headers, body: JSON.stringify({ className: schema.className, fields }) });
  }
  else throw new Error(`Lecture du schéma CppBusArret impossible (${check.status}).`);

  const arrets = await prisma.arret.findMany({ include: { city: { select: { name: true } } }, orderBy: [{ nom: "asc" }] });
  let creees = 0, misesAJour = 0;
  for (const arret of arrets) {
    const where = encodeURIComponent(JSON.stringify({ prismaId: arret.id }));
    const found = await json(`${baseUrl}/classes/CppBusArret?where=${where}&limit=1`, { headers }) as { results?: Array<{ objectId: string }> };
    const data = { prismaId: arret.id, cityId: arret.cityId, cityName: arret.city.name, nom: arret.nom, code: arret.code, type: arret.type, typesLignes: JSON.stringify(arret.typesLignes), lat: arret.lat, lng: arret.lng, adresse: arret.adresse, actif: arret.actif, cooperativeId: arret.cooperativeId };
    if (found.results?.[0]?.objectId) { await json(`${baseUrl}/classes/CppBusArret/${found.results[0].objectId}`, { method: "PUT", headers, body: JSON.stringify(data) }); misesAJour++; }
    else { await json(`${baseUrl}/classes/CppBusArret`, { method: "POST", headers, body: JSON.stringify(data) }); creees++; }
  }
  console.log(JSON.stringify({ totalPrisma: arrets.length, creees, misesAJour, classe: "CppBusArret" }));
} finally { await prisma.$disconnect(); }
