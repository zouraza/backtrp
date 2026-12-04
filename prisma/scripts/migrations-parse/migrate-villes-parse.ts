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

async function parseJson(url: string, init?: RequestInit) {
  const response = await fetch(url, init);
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new Error(`Parse ${response.status}: ${String(body.error ?? response.statusText)}`);
  return body;
}

try {
  const schema = { className: "CppVille", fields: { prismaId: { type: "String" }, name: { type: "String" }, code: { type: "String" }, lat: { type: "Number" }, lng: { type: "Number" }, region: { type: "String" }, actif: { type: "Boolean" } } };
  const check = await fetch(`${baseUrl}/schemas/CppVille`, { headers });
  const existing = await check.json().catch(() => ({})) as { fields?: Record<string, unknown>; error?: string };
  const missing = check.status === 404 || (check.status === 400 && (existing.error ?? "").toLowerCase().includes("does not exist"));
  if (missing) await parseJson(`${baseUrl}/schemas`, { method: "POST", headers, body: JSON.stringify(schema) });
  else if (check.ok) await parseJson(`${baseUrl}/schemas/CppVille`, { method: "PUT", headers, body: JSON.stringify({ ...schema, fields: { ...(existing.fields ?? {}), ...schema.fields } }) });
  else throw new Error(`Lecture du schéma CppVille impossible (${check.status}).`);

  const villes = await prisma.city.findMany({ orderBy: { name: "asc" } });
  let creees = 0, misesAJour = 0;
  for (const ville of villes) {
    const where = encodeURIComponent(JSON.stringify({ prismaId: ville.id }));
    const found = await parseJson(`${baseUrl}/classes/CppVille?where=${where}&limit=1`, { headers }) as { results?: Array<{ objectId: string }> };
    const data = { prismaId: ville.id, name: ville.name, code: ville.code, lat: ville.lat, lng: ville.lng, region: ville.region, actif: ville.actif };
    if (found.results?.[0]?.objectId) {
      await parseJson(`${baseUrl}/classes/CppVille/${found.results[0].objectId}`, { method: "PUT", headers, body: JSON.stringify(data) });
      misesAJour++;
    } else {
      await parseJson(`${baseUrl}/classes/CppVille`, { method: "POST", headers, body: JSON.stringify(data) });
      creees++;
    }
  }
  console.log(JSON.stringify({ totalPrisma: villes.length, creees, misesAJour, classe: "CppVille" }));
} finally {
  await prisma.$disconnect();
}
