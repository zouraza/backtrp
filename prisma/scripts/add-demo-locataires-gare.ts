/**
 * Locataires des boutiques, restaurants, stand, toilettes et parkings de la gare d'Amoronankona (idempotent) —
 * d'après « 01_DEVIS BOX COMMERCIAUX.xlsx » (feuille locataires), extrait sans coordonnées bancaires dans
 * prisma/scripts/referentiel/data/locataires-gare-amoronankona.json (données personnelles : hors Git).
 *  - chaque local est attribué au locataire (entité extérieure, ou partenaire / organisation de la plateforme) ;
 *  - loyer de la location = tarif du fichier ; début = date de facturation ; code client, référence du contrat,
 *    nom commercial, NIF, STAT, RCS et adresse repris ; durée et contrat signé : à compléter par la gare ;
 *  - types ajoutés : toilettes (gestion) et parking (gestion) ; la ligne « commission » n'est pas un local.
 * À lancer après add-demo-locaux-gare.ts : npx tsx prisma/scripts/add-demo-locataires-gare.ts
 */
import "dotenv/config";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import request from "supertest";
import { createApp } from "../../src/app.js";
import { prisma } from "../../src/db.js";

const app = createApp();
const ICI = path.dirname(fileURLToPath(import.meta.url));
const FICHIER = path.join(ICI, "referentiel/data/locataires-gare-amoronankona.json");
function ok(r: request.Response, what: string) {
  if (r.status >= 300) throw new Error(`${what} : ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

interface Locataire { codeClient: string; local: string; locataire: string | null; nomCommercial: string | null; referenceContrat: string | null; nif: string | null; stat: string | null; rcs: string | null; adresse: string | null; debutFacturation: string | null; libelle: string | null; tarif: number }

/** BOUTIQUE_003 → BOUT-03, RESTO_001 → RESTO-01, STD_001 → STAND-01, TOI_001 → TOI-01, PK_001 → PK-01. */
const PREFIXES: Record<string, [string, string]> = { BOUTIQUE: ["BOUT", "BOUTIQUE"], RESTO: ["RESTO", "RESTAURANT"], STD: ["STAND", "STAND"], TOI: ["TOI", "TOILETTES"], PK: ["PK", "PARKING"] };
// locataires qui sont des comptes de la plateforme
const COMPTES: Record<string, { type: "PARTENAIRE" | "ORGANISATION"; code?: string; nom?: string }> = {
  "CUA 2": { type: "PARTENAIRE", code: "CUA" },
  "CPCTR NUIT": { type: "ORGANISATION", nom: "Collectif des présidents de coopératives" },
};

async function main() {
  if (!existsSync(FICHIER)) {
    console.log(`Fichier absent (${FICHIER}) : extrayez d'abord la feuille « locataires » du devis.`);
    return;
  }
  const { locataires } = JSON.parse(readFileSync(FICHIER, "utf8")) as { locataires: Locataire[] };
  const admin = request.agent(app);
  ok(await admin.post("/api/auth/login").send({ username: "admin", password: "admin1234" }), "connexion admin");
  const gare = await prisma.organisation.findUniqueOrThrow({ where: { nom: "Gare routière d'Amoronankona" } });

  // Types de locaux complémentaires
  for (const t of [
    { code: "TOILETTES", libelle: "Toilettes (gestion)", loyerMensuel: 1_500_000, couleur: "#0d9488", ordre: 6, description: "Gestion des toilettes de la gare (redevance mensuelle)." },
    { code: "PARKING", libelle: "Parking (gestion)", loyerMensuel: 200_000, couleur: "#475569", ordre: 7, description: "Gestion du parking (jour ou nuit)." },
  ]) {
    if (!(await prisma.typeLocal.findUnique({ where: { organisationId_code: { organisationId: gare.id, code: t.code } } }))) ok(await admin.post("/api/locaux/types").send({ ...t, gareId: gare.id }), `type ${t.code}`);
  }
  const types = new Map((await prisma.typeLocal.findMany({ where: { organisationId: gare.id } })).map((t) => [t.code, t.id]));

  const rapport = { attribues: 0, dejaFaits: 0, ignores: [] as string[], loyerZero: [] as string[], conflits: [] as string[] };
  for (const l of locataires) {
    const m = /^([A-Z]+)_(\d+)$/.exec(l.local);
    if (!m || !PREFIXES[m[1]] || !l.locataire) { rapport.ignores.push(`${l.codeClient} ${l.local}`); continue; }
    const [prefixe, codeType] = PREFIXES[m[1]];
    const numero = `${prefixe}-${String(Number(m[2])).padStart(2, "0")}`;
    let local = await prisma.local.findUnique({ where: { organisationId_numero: { organisationId: gare.id, numero } } });
    if (!local) local = ok(await admin.post("/api/locaux").send({ gareId: gare.id, typeLocalId: types.get(codeType), numero }), `local ${numero}`);
    const enCours = await prisma.locationLocal.findFirst({ where: { localId: local!.id, statut: "ACCEPTEE" } });
    if (enCours) {
      if (enCours.codeClient === l.codeClient) rapport.dejaFaits++;
      else rapport.conflits.push(`${numero} déjà loué à ${enCours.occupantNom}`);
      continue;
    }
    const compte = COMPTES[l.locataire.trim()];
    let occupant: { occupantType: string; occupantId?: string; occupantNom?: string } = { occupantType: "EXTERIEUR", occupantNom: l.locataire.trim() };
    if (compte?.type === "PARTENAIRE") { const p = await prisma.partenaire.findUnique({ where: { code: compte.code! } }); if (p) occupant = { occupantType: "PARTENAIRE", occupantId: p.id }; }
    if (compte?.type === "ORGANISATION") { const o = await prisma.organisation.findUnique({ where: { nom: compte.nom! } }); if (o) occupant = { occupantType: "ORGANISATION", occupantId: o.id }; }
    const r = ok(await admin.post(`/api/locaux/${local!.id}/attribuer`).send({
      ...occupant,
      activite: l.libelle ? l.libelle.replace(/\s+/g, " ").replace("Loyer LOYER MENSUEL", "Loyer mensuel").replace("Gestion MESNUEL", "Gestion mensuelle").replace("Gestion JOURNALIER", "Gestion journalière") : null,
      dateDebut: l.debutFacturation ?? "2026-10-01", loyerMensuel: l.tarif ?? 0,
      codeClient: l.codeClient, referenceContrat: l.referenceContrat, nomCommercial: l.nomCommercial, nif: l.nif, stat: l.stat, rcs: l.rcs, occupantAdresse: l.adresse,
    }), `attribution ${numero}`);
    if (compte) await prisma.locationLocal.update({ where: { id: r.id }, data: { occupantNom: l.locataire.trim() } });
    await prisma.locationLocal.update({ where: { id: r.id }, data: { source: "Devis box commerciaux (locataires)" } });
    rapport.attribues++;
    if (!l.tarif) rapport.loyerZero.push(`${numero} ${l.locataire.trim()}`);
  }
  console.log(`Locations créées : ${rapport.attribues} ; déjà à jour : ${rapport.dejaFaits}.`);
  if (rapport.ignores.length) console.log(`Lignes ignorées (pas un local) : ${rapport.ignores.join(", ")}`);
  if (rapport.loyerZero.length) console.log(`Loyer à 0 Ar dans le fichier : ${rapport.loyerZero.join(" ; ")}`);
  if (rapport.conflits.length) console.log(`Conflits : ${rapport.conflits.join(" ; ")}`);
}

main().then(() => prisma.$disconnect()).catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
