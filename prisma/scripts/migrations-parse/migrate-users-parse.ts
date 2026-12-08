/** Synchronise les rattachements des comptes Parse depuis Prisma (exécution unique). */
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

async function main() {
  const users = await prisma.user.findMany({ include: { cooperative: true, organisation: true, partenaire: true } });
  for (const user of users) {
    const where = encodeURIComponent(JSON.stringify({ username: user.username }));
    const lookup = await fetch(`${baseUrl}/users?where=${where}&limit=2`, { headers });
    const found = await lookup.json().catch(() => ({})) as { results?: Array<{ objectId: string }> };
    const parseUser = found.results?.[0];
    if (!lookup.ok || !parseUser) { console.warn(`Utilisateur Parse absent : ${user.username}`); continue; }
    const data = {
      role: user.role, displayName: user.displayName ?? user.username, fullName: user.displayName ?? user.username,
      actif: user.actif, mustChangePassword: user.mustChangePassword,
      cooperativeId: user.cooperativeId, cooperativeName: user.cooperative?.name ?? null,
      organisationId: user.organisationId, organisationNom: user.organisation?.nom ?? null, organisationType: user.organisation?.type ?? null,
      partenaireId: user.partenaireId, partenaireNom: user.partenaire?.nom ?? null,
    };
    const response = await fetch(`${baseUrl}/users/${parseUser.objectId}`, { method: "PUT", headers, body: JSON.stringify(data) });
    if (!response.ok) throw new Error(`Mise à jour Parse impossible pour ${user.username} (${response.status}).`);
    console.log(`Compte synchronisé : ${user.username}`);
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
