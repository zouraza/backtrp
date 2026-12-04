/**
 * Locaux de la gare d'Amoronankona (idempotent) — passe par l'API :
 *  - la gare présente ses services comme un partenaire (GRV_SERVICES relié à la gare), rangés par rubrique ;
 *  - types de locaux et loyers mensuels : box des coopératives 25 000 Ar, boutique 1 000 000 Ar,
 *    restaurant 1 500 000 Ar, vitrine 250 000 Ar, stand d'exposition 1 000 000 Ar ;
 *  - 3 niveaux ; 115 box du plan CPP-PAY (prisma/data/plan-box-amoronankona.json : axes RN2, RN7 NAT, RN7 REG),
 *    22 boutiques, 4 restaurants, 10 vitrines, 4 stands (niveau à préciser par la gare) ;
 *  - chaque box du plan est attribué à la coopérative prévue (devient son point de vente) ; une coopérative
 *    introuvable reste au nom du plan, à rattacher depuis Locaux et locations ;
 *  - l'opération « Box à la gare » devient la demande de location d'un local ;
 *  - réseau CPP : les relais CPP Relais assurent le dépôt des demandes et la remise des cartes de la gare.
 * À lancer après add-demo-grv-services.ts : npx tsx prisma/scripts/add-demo-locaux-gare.ts
 */
import "dotenv/config";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import request from "supertest";
import { createApp } from "../../src/app.js";
import { prisma } from "../../src/db.js";

const app = createApp();
const ICI = path.dirname(fileURLToPath(import.meta.url));
function ok(r: request.Response, what: string) {
  if (r.status >= 300) throw new Error(`${what} : ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

const TYPES = [
  { code: "BOX", libelle: "Box coopérative", loyerMensuel: 25_000, couleur: "#0f7a3a", ordre: 1, description: "Guichet de vente des billets d'une coopérative." },
  { code: "BOUTIQUE", libelle: "Boutique", loyerMensuel: 1_000_000, couleur: "#2563eb", ordre: 2, description: "Commerce (partenaires officiels ou entités extérieures)." },
  { code: "RESTAURANT", libelle: "Restaurant", loyerMensuel: 1_500_000, couleur: "#d97706", ordre: 3, description: "Restauration des voyageurs." },
  { code: "VITRINE", libelle: "Vitrine", loyerMensuel: 250_000, couleur: "#7c3aed", ordre: 4, description: "Vitrine d'exposition ou de vente." },
  { code: "STAND", libelle: "Stand d'exposition", loyerMensuel: 1_000_000, couleur: "#db2777", ordre: 5, description: "Stand d'exposition (lancement, promotion)." },
];
const SERIES = [["BOUTIQUE", "BOUT", 22], ["RESTAURANT", "RESTO", 4], ["VITRINE", "VITR", 10], ["STAND", "STAND", 4]] as const;
const ZONES: Record<string, string> = { RN2: "RN2", "RN7 NAT": "RN7N", "RN7 REG": "RN7R" };
// noms du plan → noms des coopératives de la plateforme (« nom proche » relevé par l'analyse)
const ALIAS: Record<string, string> = { TRANSWEL: "TRANS WELL", "SONATRA RN7": "SONATRA", "COTRAMADY 200": "COTRAMADY" };
const RUBRIQUES: [RegExp, string][] = [
  [/^(EPASS-|PERTE-|PORTE-BADGE)/, "Cartes CPP EPASS"],
  [/^ACTIVATION-/, "Activités"],
  [/^(TABLETTE|ACHAT-|INSTALLATION-)/, "Équipements"],
  [/^BOX-GARE$/, "Locaux"],
];

interface BoxPlan { axe: string; box: number; cooperative: string; destination: string | null; statut: string; remarque: string | null }

async function main() {
  const admin = request.agent(app);
  ok(await admin.post("/api/auth/login").send({ username: "admin", password: "admin1234" }), "connexion admin");
  const gare = await prisma.organisation.findUniqueOrThrow({ where: { nom: "Gare routière d'Amoronankona" } });

  // 1. La gare présente ses services comme un partenaire, par rubrique ; le box devient une location de local
  const grv = await prisma.partenaire.findUniqueOrThrow({ where: { code: "GRV_SERVICES" } });
  if (grv.organisationId !== gare.id) await prisma.partenaire.update({ where: { id: grv.id }, data: { organisationId: gare.id } });
  for (const op of await prisma.operationService.findMany({ where: { partenaireId: grv.id } })) {
    const rubrique = RUBRIQUES.find(([re]) => re.test(op.code))?.[1] ?? null;
    const box = op.code === "BOX-GARE";
    await prisma.operationService.update({
      where: { id: op.id },
      data: {
        rubrique,
        ...(box ? { locationLocal: true, libelle: "Location d'un local à la gare (box, boutique, restaurant, vitrine, stand)", conditionsCommerciales: "Box coopérative 25 000 Ar/mois, boutique 1 000 000 Ar/mois, restaurant 1 500 000 Ar/mois, vitrine 250 000 Ar/mois, stand d'exposition 1 000 000 Ar/mois. La gare accepte ou refuse la demande ; un local attribué devient votre point de vente." } : {}),
      },
    });
  }
  if (gare.niveaux.length === 0) await prisma.organisation.update({ where: { id: gare.id }, data: { niveaux: ["Niveau 1", "Niveau 2", "Niveau 3"] } });

  // 2. Types de locaux et loyers
  const types = new Map<string, string>();
  for (const t of TYPES) {
    const ex = await prisma.typeLocal.findUnique({ where: { organisationId_code: { organisationId: gare.id, code: t.code } } });
    types.set(t.code, ex?.id ?? ok(await admin.post("/api/locaux/types").send({ ...t, gareId: gare.id }), `type ${t.code}`).id);
  }

  // 3. Box du plan CPP-PAY
  const plan = JSON.parse(readFileSync(path.join(ICI, "../data/plan-box-amoronankona.json"), "utf8")) as { box: BoxPlan[] };
  const coops = await prisma.cooperative.findMany({ select: { id: true, name: true } });
  const trouver = (nom: string) => {
    const n = (ALIAS[nom] ?? nom).trim().toUpperCase();
    return coops.find((c) => c.name.toUpperCase() === n) ?? null;
  };
  let crees = 0, attribues = 0;
  const aRattacher: string[] = [];
  for (const b of plan.box) {
    const numero = `${ZONES[b.axe] ?? b.axe}-${String(b.box).padStart(2, "0")}`;
    let local = await prisma.local.findUnique({ where: { organisationId_numero: { organisationId: gare.id, numero } } });
    if (!local) {
      local = ok(await admin.post("/api/locaux").send({ gareId: gare.id, typeLocalId: types.get("BOX"), numero, zone: b.axe, note: `Plan CPP-PAY : ${b.statut}${b.destination ? ` · ${b.destination}` : ""}${b.remarque ? ` · ${b.remarque}` : ""}` }), `box ${numero}`);
      crees++;
    }
    if (b.cooperative.startsWith("(box libre)")) continue;
    if (await prisma.locationLocal.count({ where: { localId: local!.id, statut: "ACCEPTEE" } })) continue;
    // « KOFIAM (suite) » : même coopérative ; « CTPP + SANTATRA » : la première trouvée, les autres en note
    const noms = b.cooperative.replace(/\s*\(suite\)\s*$/i, "").split("+").map((x) => x.trim());
    const coop = noms.map(trouver).find(Boolean) ?? null;
    const r = ok(await admin.post(`/api/locaux/${local!.id}/attribuer`).send({
      occupantType: coop ? "COOPERATIVE" : "EXTERIEUR", occupantId: coop?.id, occupantNom: coop ? undefined : b.cooperative,
      activite: `Billetterie${b.destination ? ` — ${b.destination}` : ""}`, dateDebut: "2026-11-01",
    }), `attribution ${numero}`);
    await prisma.locationLocal.update({ where: { id: r.id }, data: { source: "Plan des box CPP-PAY", ...(noms.length > 1 ? { activite: `Billetterie partagée : ${b.cooperative}` } : {}) } });
    attribues++;
    if (!coop) aRattacher.push(`${numero} ${b.cooperative}`);
  }

  // 4. Boutiques, restaurants, vitrines, stands (niveau à préciser)
  for (const [code, prefixe, nombre] of SERIES) {
    if (await prisma.local.count({ where: { organisationId: gare.id, typeLocalId: types.get(code) } })) continue;
    ok(await admin.post("/api/locaux/serie").send({ gareId: gare.id, typeLocalId: types.get(code), prefixe, nombre }), `série ${code}`);
    crees += nombre;
  }

  // 5. Réseau CPP : relais CPP Relais (dépôt des demandes, remise des cartes de la gare)
  const relais = await prisma.pointVente.findMany({ where: { partenaire: { code: "CPP_RELAIS" }, reseauCpp: false } });
  for (const pv of relais) ok(await admin.put(`/api/locaux/reseau-cpp/${pv.id}`).send({ reseauCpp: true, reseauServices: "Dépôt des demandes de la gare, remise des cartes CPP EPASS et des documents" }), `réseau ${pv.nom}`);

  console.log(`Locaux créés : ${crees} ; box attribués : ${attribues} ; points du réseau CPP ajoutés : ${relais.length}.`);
  if (aRattacher.length) console.log(`Coopératives du plan absentes de la plateforme (à rattacher) : ${aRattacher.join(" ; ")}`);
}

main().then(() => prisma.$disconnect()).catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
