import path from "node:path";
import dotenv from "dotenv";

for (const candidate of [path.resolve(process.cwd(), "server/.env"), path.resolve(process.cwd(), ".env"), path.resolve(process.cwd(), "../.env")]) dotenv.config({ path: candidate });

const appId = process.env.PARSE_APP_ID;
const restKey = process.env.PARSE_API_KEY_REST;
const masterKey = process.env.PARSE_MASTER_KEY;
const host = process.env.PARSE_QA === "yes" ? process.env.PARSE_URL_QA : process.env.PARSE_PROD_URL;
if (!appId || !restKey || !masterKey || !host) throw new Error("Configuration Parse incomplète.");

const username = process.argv.find((arg) => arg.startsWith("--username="))?.slice("--username=".length);
const cooperativeId = process.argv.find((arg) => arg.startsWith("--cooperativeId="))?.slice("--cooperativeId=".length);
if (!username || !cooperativeId) throw new Error("Usage: npx tsx link-user-cooperative-parse.ts --username=... --cooperativeId=...");

const baseUrl = `${host.replace(/\/$/, "")}/parse`;
const headers = { "Content-Type": "application/json", "X-Parse-Application-Id": appId, "X-Parse-REST-API-Key": restKey, "X-Parse-Master-Key": masterKey };
const query = (className: string, where: Record<string, unknown>) => `${baseUrl}/${className}?where=${encodeURIComponent(JSON.stringify(where))}&limit=2`;

const coopResponse = await fetch(query("classes/CppCooperative", { objectId: cooperativeId }), { headers });
const coopBody = await coopResponse.json().catch(() => ({})) as { results?: Array<{ objectId: string; name?: string }>; error?: string };
if (!coopResponse.ok || !coopBody.results?.[0]) throw new Error(`CppCooperative introuvable pour objectId=${cooperativeId}.`);

const userResponse = await fetch(query("users", { username }), { headers });
const userBody = await userResponse.json().catch(() => ({})) as { results?: Array<{ objectId: string; username?: string; cooperativeId?: string }>; error?: string };
if (!userResponse.ok || !userBody.results?.[0]) throw new Error(`Utilisateur Parse introuvable : ${username}.`);
if (userBody.results.length > 1) throw new Error(`Plusieurs utilisateurs Parse portent le username ${username}.`);

const user = userBody.results[0];
const pointerWhere = { user: { __type: "Pointer", className: "_User", objectId: user.objectId }, cooperative: { __type: "Pointer", className: "CppCooperative", objectId: cooperativeId } };
const relationResponse = await fetch(query("classes/CppUserCooperative", pointerWhere), { headers });
const relationBody = await relationResponse.json().catch(() => ({})) as { results?: Array<{ objectId: string }>; error?: string };
if (!relationResponse.ok) throw new Error(`Lecture CppUserCooperative impossible : ${relationBody.error ?? relationResponse.statusText}`);
if (!relationBody.results?.length) {
  const createResponse = await fetch(`${baseUrl}/classes/CppUserCooperative`, { method: "POST", headers, body: JSON.stringify(pointerWhere) });
  const createBody = await createResponse.json().catch(() => ({})) as { error?: string };
  if (!createResponse.ok) throw new Error(`Rattachement impossible : ${createBody.error ?? createResponse.statusText}`);
}

console.log(`Utilisateur ${user.username ?? username} rattaché à ${coopBody.results[0].name ?? cooperativeId} (${cooperativeId}) via CppUserCooperative.`);
