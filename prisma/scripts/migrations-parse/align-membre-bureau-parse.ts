import path from "node:path";
import dotenv from "dotenv";

for (const candidate of [path.resolve(process.cwd(), "server/.env"), path.resolve(process.cwd(), ".env"), path.resolve(process.cwd(), "../.env")]) dotenv.config({ path: candidate });

const appId = process.env.PARSE_APP_ID;
const restKey = process.env.PARSE_API_KEY_REST;
const masterKey = process.env.PARSE_MASTER_KEY;
const host = process.env.PARSE_QA === "yes" ? process.env.PARSE_URL_QA : process.env.PARSE_PROD_URL;
if (!appId || !restKey || !masterKey || !host) throw new Error("Configuration Parse incomplète.");

const baseUrl = `${host.replace(/\/$/, "")}/parse`;
const headers = { "Content-Type": "application/json", "X-Parse-Application-Id": appId, "X-Parse-REST-API-Key": restKey, "X-Parse-Master-Key": masterKey };
const fields = {
  cooperativeId: { type: "String" }, nom: { type: "String" }, prenom: { type: "String" }, fonction: { type: "String" },
  telephone: { type: "String" }, email: { type: "String" }, cin: { type: "String" }, adresse: { type: "String" },
  photo: { type: "String" }, lieuTravailId: { type: "String" }, dateEntree: { type: "Date" }, actif: { type: "Boolean" },
  paiementMode: { type: "String" }, paiementOperateur: { type: "String" }, paiementNumero: { type: "String" }, paiementTitulaire: { type: "String" },
};

const read = await fetch(`${baseUrl}/schemas/CppMembreBureau`, { headers });
const existing = await read.json().catch(() => ({})) as { fields?: Record<string, unknown>; error?: string };
const payload = { className: "CppMembreBureau", fields: { ...(existing.fields ?? {}), ...fields } };
const missing = read.status === 404 || (read.status === 400 && (existing.error ?? "").toLowerCase().includes("does not exist"));
const response = await fetch(missing ? `${baseUrl}/schemas` : `${baseUrl}/schemas/CppMembreBureau`, { method: missing ? "POST" : "PUT", headers, body: JSON.stringify(payload) });
const body = await response.json().catch(() => ({})) as { error?: string };
if (!response.ok) throw new Error(`Parse ${response.status}: ${body.error ?? "erreur inconnue"}`);
console.log(missing ? "Classe Parse CppMembreBureau créée." : "Classe Parse CppMembreBureau alignée.");
