import path from "node:path";
import dotenv from "dotenv";
import { PrismaClient } from "@prisma/client";

for (const candidate of [path.resolve(process.cwd(), "server/.env"), path.resolve(process.cwd(), ".env"), path.resolve(process.cwd(), "../.env")]) dotenv.config({ path: candidate });

const appId = process.env.PARSE_APP_ID;
const restKey = process.env.PARSE_API_KEY_REST;
const masterKey = process.env.PARSE_MASTER_KEY;
const host = process.env.PARSE_QA === "yes" ? process.env.PARSE_URL_QA : process.env.PARSE_PROD_URL;
if (!appId || !restKey || !masterKey || !host) throw new Error("Configuration Parse incomplète.");

const baseUrl = `${host.replace(/\/$/, "")}/parse`;
const headers = { "Content-Type": "application/json", "X-Parse-Application-Id": appId, "X-Parse-REST-API-Key": restKey, "X-Parse-Master-Key": masterKey };
const prisma = new PrismaClient();

async function parseJson<T>(response: Response) {
  return await response.json().catch(() => ({})) as T & { error?: string };
}

try {
  const formulaires = await prisma.formulairePartenaire.findMany();
  let created = 0;
  let updated = 0;
  for (const f of formulaires) {
    const where = encodeURIComponent(JSON.stringify({ prismaId: f.id }));
    const search = await fetch(`${baseUrl}/classes/FormulairePartenaire?where=${where}&limit=1`, { headers });
    const existing = await parseJson<{ results?: Array<{ objectId: string }> }>(search);
    const data = {
      prismaId: f.id,
      partenaireId: f.partenaireId,
      code: f.code,
      titre: f.titre,
      description: f.description,
      champs: f.champs,
      actif: f.actif,
      createdAtPrisma: { __type: "Date", iso: f.createdAt.toISOString() },
    };
    const objectId = existing.results?.[0]?.objectId;
    const response = await fetch(objectId ? `${baseUrl}/classes/FormulairePartenaire/${objectId}` : `${baseUrl}/classes/FormulairePartenaire`, {
      method: objectId ? "PUT" : "POST",
      headers,
      body: JSON.stringify(data),
    });
    const body = await parseJson(response);
    if (!response.ok) throw new Error(`Formulaire ${f.id}: ${response.status} ${body.error ?? "erreur Parse"}`);
    if (objectId) updated++; else created++;
  }
  console.log(JSON.stringify({ total: formulaires.length, created, updated }, null, 2));
} finally {
  await prisma.$disconnect();
}
