/**
 * Démo « Organisations » (idempotent) — passe par l'API pour appliquer les règles.
 * Comptes de démonstration (fictifs) :
 *   gare.grv / gare1234   (gestionnaire de la Gare routière d'Amoronankona — GRV)
 *   cpctrv / cpctrv1234   (collectif des présidents — CPCTRV)
 *   att / att1234         (régulateur — ATT)
 */
import "dotenv/config";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../../src/app.js";
import { prisma } from "../../src/db.js";

const app = createApp();
async function login(username: string, password: string) {
  const agent = request.agent(app);
  const r = await agent.post("/api/auth/login").send({ username, password });
  if (r.status !== 200) throw new Error(`Connexion ${username} impossible`);
  return agent;
}
function ok(r: request.Response, what: string) {
  if (r.status >= 300) throw new Error(`${what} : ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

async function main() {
  const admin = await login("admin", "admin1234");
  const demo = await login("coop.demo", "demo1234");
  const coopDemo = await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } });
  const coopAutre = await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Autre" } });
  const tnr = await prisma.city.findUniqueOrThrow({ where: { code: "TNR" } });

  // Gare physique
  const gare = await prisma.arret.upsert({
    where: { cityId_nom: { cityId: tnr.id, nom: "Gare routière d'Amoronankona" } },
    create: { cityId: tnr.id, nom: "Gare routière d'Amoronankona", code: "GRV", type: "GARE_ROUTIERE", lat: -18.8805, lng: 47.503, adresse: "Amoronankona, Antananarivo" },
    update: {},
  });

  // Commissions CPP par canal (taux communiqués le 20/11/2026)
  ok(
    await admin.put(`/api/coop-v2/commissions?cooperativeId=${coopDemo.id}`).send({
      commissions: [
        { type: "COOPERATIVE", mode: "POURCENTAGE", valeur: 5 },
        { type: "GUICHET", mode: "POURCENTAGE", valeur: 5 },
        { type: "REVENDEUR_GARE", mode: "POURCENTAGE", valeur: 5 },
        { type: "EN_LIGNE", mode: "POURCENTAGE", valeur: 4 },
        { type: "RESEAU_CPP", mode: "POURCENTAGE", valeur: 4 },
      ],
    }),
    "commissions CPP",
  );

  // Organisations
  const defs = [
    { nom: "Gare routière d'Amoronankona", sigle: "GRV", type: "GARE", arretId: gare.id, description: "Gestionnaire de la gare : départs, guichets et services de la gare.", commission: { libelle: "Commission de la gare", mode: "POURCENTAGE", valeur: 1.3 }, user: ["gare.grv", "gare1234"] },
    { nom: "Collectif des présidents de coopératives", sigle: "CPCTRV", type: "COLLECTIF", description: "Organisation des collectifs des présidents de coopératives.", commission: { libelle: "Cotisation du collectif", mode: "POURCENTAGE", valeur: 0.4 }, user: ["cpctrv", "cpctrv1234"] },
    { nom: "Agence de Transport Terrestre", sigle: "ATT", type: "REGULATEUR", description: "Régulateur du transport terrestre (vue de contrôle).", commission: null, user: ["att", "att1234"] },
  ] as const;
  const ids: Record<string, string> = {};
  for (const d of defs) {
    let org = await prisma.organisation.findUnique({ where: { nom: d.nom } });
    if (!org) org = ok(await admin.post("/api/organisations").send({ nom: d.nom, sigle: d.sigle, type: d.type, description: d.description, arretId: "arretId" in d ? d.arretId : null }), `organisation ${d.sigle}`);
    ids[d.sigle] = org!.id;
    if (!(await prisma.user.findUnique({ where: { username: d.user[0] } }))) {
      await prisma.user.create({ data: { username: d.user[0], displayName: d.nom, role: "ORGANISATION", organisationId: org!.id, passwordHash: await bcrypt.hash(d.user[1], 10) } });
    }
  }

  // Rattachements (avant les commissions d'organisation : elles s'appliquent aux coopératives rattachées)
  ok(await admin.put(`/api/cooperatives/${coopDemo.id}/rattachements`).send({ organisationIds: [ids.GRV, ids.CPCTRV, ids.ATT] }), "rattachements démo");
  ok(await admin.put(`/api/cooperatives/${coopAutre.id}/rattachements`).send({ organisationIds: [ids.ATT] }), "rattachements autre");
  for (const d of defs) if (d.commission) ok(await admin.put(`/api/organisations/${ids[d.sigle]}/commissions`).send({ commission: d.commission }), `commission ${d.sigle}`);

  // Ligne TB-TNR-FNR : départ depuis la gare d'Amoronankona, puis republication
  const lignes = ok(await demo.get("/api/reseau/lignes"), "lignes") as Record<string, unknown>[];
  const tb = lignes.find((l) => l.code === "TB-TNR-FNR") as { id: string; aller: { arretId: string; distanceKm: number | null; tempsMinutes: number | null; zoneNom: string | null }[]; retour: typeof tb.aller; zones: Record<string, unknown>[]; villeDepart: { id: string }; villeArrivee: { id: string }; [k: string]: unknown };
  if (tb.aller[0].arretId !== gare.id) {
    const p = (l: typeof tb.aller) => l.map(({ arretId, distanceKm, tempsMinutes, zoneNom }) => ({ arretId, distanceKm, tempsMinutes, zoneNom }));
    const aller = p(tb.aller);
    aller[0] = { ...aller[0], arretId: gare.id };
    ok(
      await demo.put(`/api/reseau/lignes/${tb.id}`).send({
        ...tb,
        villeDepartId: tb.villeDepart.id,
        villeArriveeId: tb.villeArrivee.id,
        zones: tb.zones.map(({ id, nom, couleur, tarifStandard, tarifMin, tarifMax }) => ({ id, nom, couleur, tarifStandard, tarifMin, tarifMax })),
        aller,
        retour: p(tb.retour),
      }),
      "départ GRV",
    );
    ok(await demo.post(`/api/reseau/lignes/${tb.id}/publier`).send({}), "republication");
  }

  // Modèles de versement : commissions déduites avant versement
  const cles = (ok(await demo.get("/api/coop-v2/commissions/consolidees"), "consolidées") as { cle: string }[]).map((c) => c.cle);
  const versements = ok(await demo.get("/api/coop-v2/versements"), "versements") as { id: string; nom: string; [k: string]: unknown }[];
  const regle: Record<string, string[]> = {
    "Propriétaires — MVola hebdomadaire": cles, // toutes les commissions sont prélevées avant de payer le propriétaire
    "Chauffeurs — espèces par départ": cles.filter((c) => ["CANAL:GUICHET", "CANAL:REVENDEUR_GARE", `ORG:${ids.GRV}`].includes(c)),
  };
  for (const v of versements) {
    if (!regle[v.nom]) continue;
    const { id, createdAt: _c, cooperativeId: _co, ...rest } = v as Record<string, unknown>;
    ok(await demo.put(`/api/coop-v2/versements/${id}`).send({ ...rest, deductions: regle[v.nom] }), `versement ${v.nom}`);
  }
  console.log("Organisations de démo prêtes : GRV (1,3 %), CPCTRV (0,4 %), ATT.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
