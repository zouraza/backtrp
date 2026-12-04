import path from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import dotenv from "dotenv";
import { PrismaClient } from "@prisma/client";

// Fonctionne depuis la racine (`npm exec --workspace server ...`) ou depuis `server`.
for (const candidate of [
  path.resolve(process.cwd(), "server/.env"),
  path.resolve(process.cwd(), ".env"),
  path.resolve(process.cwd(), "../.env"),
]) dotenv.config({ path: candidate });

const appId = process.env.PARSE_APP_ID;
const restKey = process.env.PARSE_API_KEY_REST;
const masterKey = process.env.PARSE_MASTER_KEY;
const host = process.env.PARSE_QA === "yes" ? process.env.PARSE_URL_QA : process.env.PARSE_PROD_URL;
if (!appId || !restKey || !host) throw new Error("Configuration PARSE_* incomplète.");
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL est obligatoire pour comparer Prisma.");

const baseUrl = `${host.replace(/\/$/, "")}/parse`;
const headers = {
  "X-Parse-Application-Id": appId,
  "X-Parse-REST-API-Key": restKey,
  ...(masterKey ? { "X-Parse-Master-Key": masterKey } : {}),
};

type ParseUser = {
  objectId: string;
  username?: string;
  fullName?: string;
  displayName?: string;
  role?: string | { __type?: string; className?: string; objectId?: string };
  cooperativeId?: string;
};

const prisma = new PrismaClient();
try {
  const response = await fetch(`${baseUrl}/users?limit=1000&keys=objectId,username,fullName,displayName,role,cooperativeId`, { headers });
  const body = await response.json() as { results?: ParseUser[]; error?: string };
  if (!response.ok) throw new Error(`Parse ${response.status}: ${body.error ?? "erreur inconnue"}`);

  const [prismaUsers, cooperatives] = await Promise.all([
    prisma.user.findMany({ select: { id: true, username: true, displayName: true, role: true, cooperativeId: true, cooperative: { select: { name: true } } } }),
    prisma.cooperative.findMany({ select: { id: true, name: true } }),
  ]);
  const byUsername = new Map(prismaUsers.map((u) => [u.username.toLowerCase(), u]));
  const coopIds = new Set(cooperatives.map((c) => c.id));
  const rows = (body.results ?? []).map((p) => {
    const role = typeof p.role === "string" ? p.role.trim().toUpperCase() : p.role ? "POINTEUR_PARSE_ROLE" : null;
    const local = p.username ? byUsername.get(p.username.toLowerCase()) : undefined;
    const issues: string[] = [];
    if (!p.username) issues.push("username manquant");
    if (!role) issues.push("role manquant");
    if (role === "COOPERATIVE" && !p.cooperativeId) issues.push("cooperativeId manquant dans Parse");
    if (p.cooperativeId && !coopIds.has(p.cooperativeId)) issues.push("cooperativeId absent de Prisma");
    if (!local) issues.push("utilisateur absent de Prisma par username");
    else {
      if (local.role !== role && role !== "POINTEUR_PARSE_ROLE") issues.push(`role différent (Parse=${role}, Prisma=${local.role})`);
      if ((local.cooperativeId ?? null) !== (p.cooperativeId ?? null)) issues.push("cooperativeId différent");
    }
    return { parse: { objectId: p.objectId, username: p.username ?? null, fullName: p.fullName ?? p.displayName ?? null, role, cooperativeId: p.cooperativeId ?? null }, prisma: local ?? null, issues };
  });
  const report = { generatedAt: new Date().toISOString(), parseBaseUrl: baseUrl, totals: { parseUsers: rows.length, prismaUsers: prismaUsers.length, issues: rows.filter((r) => r.issues.length).length }, rows };
  const output = path.resolve(process.cwd(), "../docs/parse-prisma-audit.json");
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log(`Audit écrit dans ${output}`);
  console.log(JSON.stringify(report.totals));
} finally {
  await prisma.$disconnect();
}
