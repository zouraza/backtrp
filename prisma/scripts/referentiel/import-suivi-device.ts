/**
 * Exploitation de la gare d'Amoronankona — import du fichier de suivi de l'équipe logistique (idempotent) :
 * « SUIVI DEVICE AMORONAKONA.xlsx » extrait dans data/suivi-device-amoronankona.json (prénoms des agents :
 * dossier exclu de Git).
 *  1. Coopératives du plan des box et du fichier absentes de la plateforme : créées (rattachées à la gare, compte
 *     « coop.<code> », mot de passe temporaire dans data/comptes-cooperatives-ajoutees.csv), et leurs box rattachés ;
 *  2. compte de l'équipe logistique « logistique.grv » (organisation de la gare ; mot de passe dans
 *     data/comptes-exploitation.csv) ;
 *  3. équipements : tablettes de billetterie (gammes TB, Tab, TPro), achetées en juin 2026, références normalisées ;
 *  4. mises à disposition reconstituées à partir des sorties et retours (box et coopérative contrôlés) ;
 *  5. incidents : non-retours du fichier d'anomalies et casses signalées en commentaire ; objectifs par défaut ;
 *  6. guichetiers des coopératives (membres de bureau) : un par coopérative et prénom revenant au moins 3 fois
 *     (orthographes isolées laissées en texte), reliés à leurs mises à disposition ;
 *  7. équipe logistique de la gare (agents du fichier) : personnel « Logistique », carte CPP EPASS et compte
 *     utilisateur de la gare « log.<prénom> » (mots de passe temporaires dans data/comptes-exploitation-agents.csv).
 *
 * npx tsx prisma/scripts/referentiel/import-suivi-device.ts
 */
import "dotenv/config";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";
import request from "supertest";
import type { CategorieEquipement, Prisma } from "@prisma/client";
import { createApp } from "../../../src/app.js";
import { prisma } from "../../../src/db.js";
import { motDePasseTemporaire } from "../../../src/routes/organisations.js";
import { INDICATEURS } from "../../../src/routes/exploitation.js";
import { emettrePersonnel } from "../../../src/routes/membres.js";

const app = createApp();
const ICI = path.dirname(fileURLToPath(import.meta.url));
const FICHIER = path.join(ICI, "data/suivi-device-amoronankona.json");
const SOURCE = "Suivi device (fichier logistique)";
function ok(r: request.Response, what: string) {
  if (r.status >= 300) throw new Error(`${what} : ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

interface Mouvement { t: string; agentLog: string | null; nature: string; coop: string | null; axe: string | null; type: string | null; agent: string | null; ref: string | null; commentaire: string | null; box: string | null }
interface Anomalie { id: string; date: string | null; ref: string; coop: string | null; anomalie: string | null; agent: string | null; responsable: string | null; resoluLe: string | null; statut: string | null; details: string | null }

/** Coopératives à créer (plan des box et fichier) ; le box du plan est rattaché à la première. */
const A_CREER = ["ANJARA TRANS", "COTRAFIA", "COTRASUD", "CRISTAL", "TANJONA", "FIAKROLAC", "FIFIMA", "FIFIVA", "FITAMI", "KOFIA", "KOFILAC", "KOFIANDRY", "KOPIVA", "MITSINJO", "MADARAPIDE", "SOA TRANS", "STAT", "TRANS ALPHA PLUS", "TRANS BOUHIER", "TRANS FANIRY", "ZIZAH TRANS"];
const ALIAS: Record<string, string> = { TRANSWELL: "TRANS WELL", TRANSWEL: "TRANS WELL", "SONATRA RN7": "SONATRA", "COTRAMADY 200": "COTRAMADY" };
const norme = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim().toUpperCase();

/** Référence d'appareil normalisée : TB-00O9 → TB-0009, TB20 → TB-0020, TPRO-19 → TPro-0019, Tab-0014. */
function reference(brut: string | null) {
  if (!brut) return null;
  const m = /^(TB|TAB|TPRO)[-_ ]*([0-9O]+)$/i.exec(brut.trim());
  if (!m) return null;
  const n = Number(m[2].toUpperCase().replace(/O/g, "0"));
  if (!n) return null;
  const p = m[1].toUpperCase();
  return `${p === "TB" ? "TB" : p === "TAB" ? "Tab" : "TPro"}-${String(n).padStart(4, "0")}`;
}
// TB, Tab et TPro sont toutes des tablettes de billetterie (gammes différentes), achetées en juin 2026
const CATEGORIE: Record<string, [CategorieEquipement, string]> = { TB: ["TABLETTE", "Tablette de billetterie TB"], Tab: ["TABLETTE", "Tablette de billetterie Tab"], TPro: ["TABLETTE", "Tablette de billetterie TPro"] };
const DATE_ACHAT = new Date("2026-06-01T12:00:00Z"); // midi : même jour quel que soit le fuseau d'affichage

/** Numéro de box du fichier → local du plan (RN2-07, RN7N-12, RN7R-03). */
function numeroBox(axe: string | null, type: string | null, box: string | null) {
  if (!box) return null;
  const b = box.toUpperCase().replace(/O/g, "0");
  const m = /^0\.(\d+)$/.exec(b) ?? /(\d+)/.exec(b);
  if (!m) return null;
  const n = Number(m[1]);
  if (!n || n > 99) return null;
  const zone = axe === "2" ? "RN2" : axe === "7" ? (type === "REG" ? "RN7R" : "RN7N") : null;
  return zone ? `${zone}-${String(n).padStart(2, "0")}` : null;
}
const local3 = (t: string) => new Date(`${t.slice(0, 19)}+03:00`); // heures du fichier : Madagascar (UTC+3)

async function main() {
  if (!existsSync(FICHIER)) {
    console.log(`Fichier absent (${FICHIER}) : extrayez d'abord le fichier de suivi.`);
    return;
  }
  const data = JSON.parse(readFileSync(FICHIER, "utf8")) as { mouvements: Mouvement[]; devices: { ref: string }[]; anomalies: Anomalie[] };
  const admin = request.agent(app);
  ok(await admin.post("/api/auth/login").send({ username: "admin", password: "admin1234" }), "connexion admin");
  const gare = await prisma.organisation.findUniqueOrThrow({ where: { nom: "Gare routière d'Amoronankona" } });

  /* 1. Coopératives absentes : création, compte, box rattachés */
  const comptes: string[] = ["Coopérative;Identifiant;Mot de passe temporaire"];
  let coopsCreees = 0;
  for (const nom of A_CREER) {
    if (await prisma.cooperative.findUnique({ where: { name: nom } })) continue;
    let username = `coop.${nom.toLowerCase().replace(/[^a-z0-9]/g, "")}`.slice(0, 40);
    if (await prisma.user.findUnique({ where: { username } })) username = `${username}.grv`;
    const r = ok(await admin.post("/api/cooperatives").send({ name: nom, username, typesLignes: ["TAXI_BROUSSE"], organisationIds: [gare.id] }), `coopérative ${nom}`);
    await prisma.cooperative.update({ where: { id: r.id }, data: { codeReferentiel: `C-${nom.replace(/[^A-Z0-9]/g, "")}` } }).catch(() => undefined);
    comptes.push([nom, username, r.motDePasseTemporaire].map((v) => `"${v}"`).join(";"));
    coopsCreees++;
  }
  if (coopsCreees) writeFileSync(path.join(ICI, "data/comptes-cooperatives-ajoutees.csv"), "﻿" + comptes.join("\r\n") + "\r\n", "utf8");
  const coops = await prisma.cooperative.findMany({ select: { id: true, name: true } });
  const parNom = new Map(coops.map((c) => [norme(c.name), c]));
  const trouverCoop = (brut: string | null) => {
    if (!brut) return null;
    const n = norme(brut);
    for (const part of [n, ...n.split("+").map((x) => x.trim())]) {
      const c = parNom.get(ALIAS[part] ?? part);
      if (c) return c;
    }
    return null;
  };
  // box du plan restés au nom du fichier : rattachés à la coopérative créée
  let boxRattaches = 0;
  for (const l of await prisma.locationLocal.findMany({ where: { gareId: gare.id, statut: "ACCEPTEE", cooperativeId: null, partenaireId: null, organisationId: null, source: "Plan des box CPP-PAY" } })) {
    const c = trouverCoop(l.occupantNom);
    if (!c) continue;
    ok(await admin.post(`/api/locaux/locations/${l.id}/rattacher`).send({ occupantType: "COOPERATIVE", occupantId: c.id }), `rattachement ${l.occupantNom}`);
    boxRattaches++;
  }

  /* 2. Compte de l'équipe logistique */
  if (!(await prisma.user.findUnique({ where: { username: "logistique.grv" } }))) {
    const mdp = motDePasseTemporaire();
    await prisma.user.create({ data: { username: "logistique.grv", displayName: "Équipe logistique — Gare d'Amoronankona", role: "ORGANISATION", organisationId: gare.id, passwordHash: await bcrypt.hash(mdp, 10), mustChangePassword: true } });
    writeFileSync(path.join(ICI, "data/comptes-exploitation.csv"), `﻿Compte;Identifiant;Mot de passe temporaire\r\n"Équipe logistique";"logistique.grv";"${mdp}"\r\n`, "utf8");
    console.log("Compte logistique.grv créé (mot de passe temporaire dans data/comptes-exploitation.csv).");
  }

  /* 3. Équipements */
  const refs = new Set<string>();
  for (const d of data.devices) { const r = reference(d.ref); if (r) refs.add(r); }
  for (const m of data.mouvements) { const r = reference(m.ref); if (r) refs.add(r); }
  const equipements = new Map<string, string>();
  for (const ref of [...refs].sort()) {
    const [categorie, libelle] = CATEGORIE[ref.split("-")[0]];
    const modele = ref.split("-")[0];
    const e = await prisma.equipementGare.upsert({
      where: { organisationId_reference: { organisationId: gare.id, reference: ref } },
      create: { organisationId: gare.id, reference: ref, categorie, libelle, modele, dateAchat: DATE_ACHAT, emplacement: "Bureau logistique" },
      update: { categorie, libelle, modele, dateAchat: DATE_ACHAT }, // classement corrigé : toutes des tablettes
    });
    equipements.set(ref, e.id);
  }

  /* 4. Mises à disposition : sorties et retours appariés par appareil */
  const locaux = new Map((await prisma.local.findMany({ where: { organisationId: gare.id }, select: { id: true, numero: true } })).map((l) => [l.numero, l.id]));
  const parAppareil = new Map<string, Mouvement[]>();
  let ignores = 0;
  for (const m of data.mouvements) {
    const r = reference(m.ref);
    if (!r) { ignores++; continue; }
    parAppareil.set(r, [...(parAppareil.get(r) ?? []), m]);
  }
  const lignes: Prisma.MiseADispositionCreateManyInput[] = [];
  let retoursSansSortie = 0, sansRetourEnregistre = 0;
  const cle = (ref: string, t: string) => `${ref}|${t.slice(0, 19)}`;
  for (const [ref, mvts] of parAppareil) {
    mvts.sort((a, b) => a.t.localeCompare(b.t));
    let ouverte: Prisma.MiseADispositionCreateManyInput | null = null;
    for (const m of mvts) {
      const sortie = m.nature.includes("SORTIE"), retour = m.nature.includes("RETOUR");
      if (sortie) {
        if (ouverte) { // nouvelle sortie sans retour enregistré : la précédente est close sans heure de retour
          ouverte.statut = "TERMINEE";
          ouverte.commentaire = [ouverte.commentaire, "Retour non enregistré (appareil ressorti ensuite)"].filter(Boolean).join(" · ");
          lignes.push(ouverte);
          sansRetourEnregistre++;
        }
        const c = trouverCoop(m.coop);
        const box = numeroBox(m.axe, m.type, m.box);
        ouverte = {
          organisationId: gare.id, equipementId: equipements.get(ref)!, cooperativeId: c?.id ?? null, beneficiaireNom: c?.name ?? (m.coop ? norme(m.coop) : "Non renseigné"),
          localId: box ? locaux.get(box) ?? null : null, boxLibelle: box ?? (m.box ? `${m.box} (axe ${m.axe ?? "?"} ${m.type ?? ""})`.trim() : null),
          agentBeneficiaire: m.agent, agentSortie: m.agentLog, sortieLe: local3(m.t), statut: "EN_COURS", commentaire: m.commentaire, source: SOURCE, cleImport: cle(ref, m.t),
        };
      }
      if (retour) {
        if (!ouverte) { retoursSansSortie++; continue; }
        ouverte.retourLe = local3(m.t);
        ouverte.agentRetour = m.agentLog;
        ouverte.etatRetour = "BON";
        ouverte.statut = "TERMINEE";
        if (m.commentaire && m.commentaire !== ouverte.commentaire) ouverte.commentaire = [ouverte.commentaire, m.commentaire].filter(Boolean).join(" · ");
        lignes.push(ouverte);
        ouverte = null;
      }
    }
    if (ouverte) lignes.push(ouverte);
  }
  let creees = 0;
  for (let i = 0; i < lignes.length; i += 1000) creees += (await prisma.miseADisposition.createMany({ data: lignes.slice(i, i + 1000), skipDuplicates: true })).count;

  /* 5. Incidents */
  const CASSE = /vaky|cass|destruction|protection d.écran|support arri/i;
  let incidents = 0;
  for (const l of lignes.filter((x) => x.commentaire && CASSE.test(x.commentaire))) {
    const mise = await prisma.miseADisposition.findUnique({ where: { organisationId_cleImport: { organisationId: gare.id, cleImport: l.cleImport! } } });
    if (!mise) continue;
    const ensuite = await prisma.miseADisposition.count({ where: { equipementId: mise.equipementId, sortieLe: { gt: mise.sortieLe } } });
    const r = await prisma.incidentEquipement.createMany({
      data: [{ organisationId: gare.id, equipementId: mise.equipementId, miseId: mise.id, cooperativeId: mise.cooperativeId, type: "CASSE", date: mise.retourLe ?? mise.sortieLe, description: l.commentaire, agentNom: l.agentRetour ?? l.agentSortie, resolu: ensuite > 0, resoluLe: ensuite > 0 ? mise.retourLe ?? mise.sortieLe : null, resolution: ensuite > 0 ? "Appareil remis en circulation ensuite (fichier de suivi)" : null, cleImport: `CASSE|${l.cleImport}` }],
      skipDuplicates: true,
    });
    incidents += r.count;
  }
  for (const a of data.anomalies) {
    const ref = reference(a.ref);
    if (!ref || !equipements.has(ref) || !a.date) continue;
    const jour = new Date(`${a.date.slice(0, 10)}T00:00:00+03:00`);
    const mise = await prisma.miseADisposition.findFirst({ where: { equipementId: equipements.get(ref), sortieLe: { gte: jour, lt: new Date(jour.getTime() + 86400000) } } });
    const r = await prisma.incidentEquipement.createMany({
      data: [{ organisationId: gare.id, equipementId: equipements.get(ref)!, miseId: mise?.id ?? null, cooperativeId: mise?.cooperativeId ?? trouverCoop(a.coop)?.id ?? null, type: "NON_RETOURNE", date: jour, description: a.details, agentNom: a.agent, responsable: a.responsable, resolu: /r[ée]solu/i.test(a.statut ?? ""), resoluLe: a.resoluLe ? local3(a.resoluLe) : null, resolution: a.details, cleImport: `ANOMALIE|${a.id}` }],
      skipDuplicates: true,
    });
    incidents += r.count;
  }

  // statut des équipements d'après les mises à disposition en cours
  const sortis = new Set((await prisma.miseADisposition.findMany({ where: { organisationId: gare.id, statut: { not: "TERMINEE" } }, select: { equipementId: true } })).map((m) => m.equipementId));
  for (const id of equipements.values()) {
    const e = await prisma.equipementGare.findUniqueOrThrow({ where: { id } });
    if (sortis.has(id) && e.statut === "DISPONIBLE") await prisma.equipementGare.update({ where: { id }, data: { statut: "PRETE" } });
    if (!sortis.has(id) && e.statut === "PRETE") await prisma.equipementGare.update({ where: { id }, data: { statut: "DISPONIBLE" } });
  }
  for (const [code, d] of Object.entries(INDICATEURS)) {
    await prisma.objectifExploitation.upsert({ where: { organisationId_indicateur: { organisationId: gare.id, indicateur: code } }, create: { organisationId: gare.id, indicateur: code, libelle: d.libelle, cible: d.defaut }, update: {} });
  }

  /* 6. Guichetiers des coopératives */
  const prenom = (s: string | null) => (s ?? "").normalize("NFC").replace(/\s+/g, " ").trim().toUpperCase();
  const valide = (s: string) => /^[A-ZÀ-Ü][A-ZÀ-Ü' .-]{1,39}$/.test(s);
  const paires = new Map<string, { cooperativeId: string; nom: string; n: number }>();
  for (const l of lignes) {
    const nom = prenom(l.agentBeneficiaire ?? null);
    if (!l.cooperativeId || !valide(nom)) continue;
    const k = `${l.cooperativeId}|${nom}`;
    paires.set(k, { cooperativeId: l.cooperativeId, nom, n: (paires.get(k)?.n ?? 0) + 1 });
  }
  let guichetiers = 0, relies = 0;
  for (const p of [...paires.values()].filter((x) => x.n >= 3)) {
    let m = await prisma.membreBureau.findFirst({ where: { cooperativeId: p.cooperativeId, fonction: "GUICHETIER", nom: p.nom, prenom: null } });
    if (!m) {
      m = await prisma.membreBureau.create({ data: { cooperativeId: p.cooperativeId, fonction: "GUICHETIER", nom: p.nom, lieuTravailId: gare.arretId } });
      guichetiers++;
    }
    const r = await prisma.miseADisposition.updateMany({ where: { organisationId: gare.id, cooperativeId: p.cooperativeId, guichetierId: null, agentBeneficiaire: { equals: p.nom, mode: "insensitive" } }, data: { guichetierId: m.id } });
    relies += r.count;
  }

  /* 7. Équipe logistique : personnel de la gare, carte, compte utilisateur */
  const agents = new Map<string, number>();
  for (const m of data.mouvements) for (const a of (m.agentLog ?? "").split(",").map(prenom).filter(valide)) agents.set(a, (agents.get(a) ?? 0) + 1);
  const comptesAgents: string[] = ["Agent;Identifiant;Mot de passe temporaire"];
  let agentsCrees = 0;
  for (const [nom] of [...agents.entries()].filter(([, n]) => n >= 10).sort()) {
    let p = await prisma.personnel.findFirst({ where: { organisationId: gare.id, equipe: "Logistique", nom } });
    if (!p) {
      p = await prisma.personnel.create({ data: { organisationId: gare.id, nom, fonction: "Agent logistique", equipe: "Logistique", typeContrat: null, note: "Agent du fichier de suivi des tablettes" } });
      agentsCrees++;
    }
    if (!(await prisma.carteEpass.findFirst({ where: { titulaireType: "PERSONNEL", titulaireId: p.id, statut: { in: ["ACTIVE", "SUSPENDUE"] } } }))) await emettrePersonnel(p.id);
    const username = `log.${nom.toLowerCase().normalize("NFD").replace(/[^a-z0-9]/g, "")}`;
    if (!(await prisma.user.findUnique({ where: { username } }))) {
      const mdp = motDePasseTemporaire();
      await prisma.user.create({ data: { username, displayName: `${nom} — logistique`, role: "ORGANISATION", organisationId: gare.id, passwordHash: await bcrypt.hash(mdp, 10), mustChangePassword: true } });
      comptesAgents.push([nom, username, mdp].map((v) => `"${v}"`).join(";"));
    }
  }
  if (comptesAgents.length > 1) writeFileSync(path.join(ICI, "data/comptes-exploitation-agents.csv"), "\uFEFF" + comptesAgents.join("\r\n") + "\r\n", "utf8");
  // l'équipe réelle remplace les fiches fictives de démonstration dans le modèle d'équipe « Logistique »
  const equipeReelle = await prisma.personnel.findMany({ where: { organisationId: gare.id, equipe: "Logistique", note: "Agent du fichier de suivi des tablettes" }, select: { id: true } });
  if (equipeReelle.length) {
    await prisma.personnel.updateMany({ where: { organisationId: gare.id, equipe: "Logistique", id: { notIn: equipeReelle.map((x) => x.id) }, actif: true }, data: { actif: false, note: "Fiche de démonstration remplacée par l'équipe réelle" } });
    await prisma.modeleEquipe.updateMany({ where: { organisationId: gare.id, nom: "Logistique" }, data: { membres: equipeReelle.map((x) => ({ type: "PERSONNEL", id: x.id })), description: `Équipe logistique : ${equipeReelle.length} agents. Gare ouverte de 4 h à 20 h.` } });
  }
  console.log(`Guichetiers créés : ${guichetiers} (${relies} sorties reliées) ; agents logistique créés : ${agentsCrees}, comptes créés : ${comptesAgents.length - 1}${comptesAgents.length > 1 ? " (data/comptes-exploitation-agents.csv)" : ""}.`);

  const sansCoop = new Set(lignes.filter((l) => !l.cooperativeId).map((l) => l.beneficiaireNom));
  const sansBox = lignes.filter((l) => !l.localId).length;
  console.log(`Coopératives créées : ${coopsCreees}${coopsCreees ? " (comptes dans data/comptes-cooperatives-ajoutees.csv)" : ""} ; box rattachés : ${boxRattaches}.`);
  console.log(`Équipements : ${equipements.size} ; mises à disposition : ${lignes.length} (${creees} nouvelles), ${sansRetourEnregistre} sans retour enregistré, ${retoursSansSortie} retours sans sortie, ${ignores} lignes sans appareil.`);
  console.log(`Incidents créés : ${incidents} ; sorties sans box reconnu : ${sansBox} ; bénéficiaires non rattachés : ${[...sansCoop].join(", ") || "aucun"}.`);
}

main().then(() => prisma.$disconnect()).catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
