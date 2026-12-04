import path from "node:path";
import dotenv from "dotenv";

for (const candidate of [path.resolve(process.cwd(), "server/.env"), path.resolve(process.cwd(), ".env"), path.resolve(process.cwd(), "../.env")]) dotenv.config({ path: candidate });

const appId = process.env.PARSE_APP_ID;
const restKey = process.env.PARSE_API_KEY_REST;
const masterKey = process.env.PARSE_MASTER_KEY;
const host = process.env.PARSE_QA === "yes" ? process.env.PARSE_URL_QA : process.env.PARSE_PROD_URL;
if (!appId || !restKey || !masterKey || !host) throw new Error("Configuration Parse incomplète.");

const base = `${host.replace(/\/$/, "")}/parse`;
const headers = { "Content-Type": "application/json", "X-Parse-Application-Id": appId, "X-Parse-REST-API-Key": restKey, "X-Parse-Master-Key": masterKey };
type Row = { objectId: string; prismaId?: string; villeDepartId?: string; villeArriveeId?: string };
const get = async <T>(url: string) => {
  const r = await fetch(url, { headers });
  const b = await r.json().catch(() => ({})) as T & { error?: string };
  if (!r.ok) throw new Error(`Parse ${r.status}: ${b.error ?? r.statusText}`);
  return b;
};
const put = async (id: string, data: Record<string, unknown>) => {
  const r = await fetch(`${base}/classes/CppLigneTaxibrousse/${id}`, { method: "PUT", headers, body: JSON.stringify(data) });
  const b = await r.json().catch(() => ({})) as { error?: string };
  if (!r.ok) throw new Error(`Mise à jour ligne ${id} impossible : ${b.error ?? r.statusText}`);
};

const villes = await get<{ results: Array<{ objectId: string; prismaId?: string }> }>(`${base}/classes/CppVille?limit=1000`);
const index = new Map<string, string>();
for (const v of villes.results ?? []) { index.set(v.objectId, v.objectId); if (v.prismaId) index.set(v.prismaId, v.objectId); }
const lignes = await get<{ results: Row[] }>(`${base}/classes/CppLigneTaxibrousse?limit=1000`);
let updated = 0;
for (const ligne of lignes.results ?? []) {
  const villeDepart = ligne.villeDepartId ? index.get(ligne.villeDepartId) : undefined;
  const villeArrivee = ligne.villeArriveeId ? index.get(ligne.villeArriveeId) : undefined;
  if (!villeDepart && !villeArrivee) continue;
  await put(ligne.objectId, {
    ...(villeDepart ? { villeDepart: { __type: "Pointer", className: "CppVille", objectId: villeDepart } } : {}),
    ...(villeArrivee ? { villeArrivee: { __type: "Pointer", className: "CppVille", objectId: villeArrivee } } : {}),
  });
  updated++;
}
console.log(JSON.stringify({ classe: "CppLigneTaxibrousse", classeVille: "CppVille", lignesAnalysees: lignes.results?.length ?? 0, lignesMisesAJour: updated }));
