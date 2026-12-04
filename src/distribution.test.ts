/**
 * Tests : distribution des offres ARO via la gare d'Amoronankona —
 * offre réservée aux coopératives de la gare, commissions déduites / ajoutées, intermédiaire désigné (G2TP),
 * modes de paiement et livraison, relevé mensuel de commissions, assurance voyageur publiée puis vendue avec le billet.
 * Base de démo requise (… + add-demo-aro.ts). Écritures nettoyées.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import { prisma } from "./db.js";
import { exiger } from "./testGarde.js";

const app = createApp();
async function login(username: string, password: string) {
  const agent = request.agent(app);
  expect((await agent.post("/api/auth/login").send({ username, password })).status).toBe(200);
  return agent;
}
type Agent = Awaited<ReturnType<typeof login>>;
let admin: Agent, demo: Agent, autre: Agent, aro: Agent, gare: Agent, g2tp: Agent, jovena: Agent;
let coopId: string, aroId: string, gareId: string, g2tpId: string, vehiculeId: string, agenceId: string;
const ops: Record<string, string> = {};
const nettoyage = { demandes: [] as string[], membres: [] as string[], operations: [] as string[], reservations: [] as string[], options: [] as string[] };
const mois = new Date().toISOString().slice(0, 7);
// État de démo préservé : assurance voyageur déjà publiée pour la Coop Démo
let optAvant: Awaited<ReturnType<typeof prisma.optionVoyage.findUnique>> = null;
let membresAvant: string[] = [];
let autoGare = "";

beforeAll(async () => {
  admin = await login("admin", "admin1234");
  demo = await login("coop.demo", "demo1234");
  autre = await login("coop.autre", "autre1234");
  aro = await login("aro", "aro1234");
  gare = await login("gare.grv", "gare1234");
  g2tp = await login("g2tp", "g2tp1234");
  jovena = await login("jovena", "jovena1234");
  coopId = (await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } })).id;
  aroId = (await prisma.partenaire.findUniqueOrThrow({ where: { code: "ARO" } })).id;
  gareId = (await prisma.organisation.findUniqueOrThrow({ where: { nom: "Gare routière d'Amoronankona" } })).id;
  g2tpId = (await prisma.organisation.findUniqueOrThrow({ where: { nom: "G2TP — bureau d'Ankadidramamy" } })).id;
  for (const o of await prisma.operationService.findMany({ where: { partenaireId: aroId } })) ops[o.code] = o.id;
  agenceId = (await prisma.pointVente.findFirstOrThrow({ where: { partenaireId: aroId, nom: "ARO Analakely" } })).id;
  // véhicule sans assurance ARO en cours
  const pris = (await prisma.membreService.findMany({ where: { adhesion: { partenaireId: aroId }, cible: "VEHICULE" }, select: { refId: true } })).map((m) => m.refId);
  membresAvant = (await prisma.membreService.findMany({ where: { adhesion: { partenaireId: aroId }, cible: "COOPERATIVE", refId: coopId, actif: true } })).map((m) => m.id);
  await prisma.membreService.updateMany({ where: { id: { in: membresAvant } }, data: { actif: false } });
  optAvant = await prisma.optionVoyage.findUnique({ where: { cooperativeId_code: { cooperativeId: coopId, code: "ASSUR-VOY-ARO" } } });
  if (optAvant) await prisma.optionVoyage.delete({ where: { id: optAvant.id } });
  vehiculeId = (await prisma.vehicule.findFirstOrThrow({ where: { cooperativeId: coopId, id: { notIn: pris } }, orderBy: { numero: "desc" } })).id;
});

afterAll(async () => {
  await prisma.reglementCommission.deleteMany({ where: { partenaireId: exiger(aroId, "aroId"), mois } });
  await prisma.reservation.deleteMany({ where: { id: { in: nettoyage.reservations } } });
  await prisma.optionVoyage.deleteMany({ where: { id: { in: nettoyage.options } } });
  await prisma.demandeService.deleteMany({ where: { id: { in: nettoyage.demandes } } });
  await prisma.membreService.deleteMany({ where: { id: { notIn: membresAvant }, OR: [{ id: { in: nettoyage.membres } }, { adhesion: { partenaireId: aroId }, refId: { in: [vehiculeId, coopId] } }] } });
  await prisma.membreService.updateMany({ where: { id: { in: membresAvant } }, data: { actif: true } });
  if (optAvant) {
    const { id: _id, ...data } = optAvant;
    await prisma.optionVoyage.upsert({ where: { cooperativeId_code: { cooperativeId: coopId, code: "ASSUR-VOY-ARO" } }, create: { ...data, repartition: data.repartition ?? undefined }, update: { ...data, repartition: data.repartition ?? undefined } });
  }
  await prisma.operationService.deleteMany({ where: { id: { in: nettoyage.operations } } });
});

describe("offre spéciale gare (accord de distribution)", () => {
  it("visible et demandable par les seules coopératives de la gare", async () => {
    const vue = (await demo.get("/api/services/partenaires")).body.find((p: { code: string }) => p.code === "ARO");
    expect(vue.operations.some((o: { code: string }) => o.code === "AUTO-GARE-3M")).toBe(true);
    const vueAutre = (await autre.get("/api/services/partenaires")).body.find((p: { code: string }) => p.code === "ARO");
    expect(vueAutre.operations.some((o: { code: string }) => o.code === "AUTO-GARE-3M")).toBe(false);
    const v = await prisma.vehicule.findFirstOrThrow({ where: { cooperative: { name: "Coop Autre" } } });
    expect((await autre.post("/api/services/demandes").send({ operationId: ops["AUTO-GARE-3M"], refId: v.id, modePaiement: "POINT_VENTE", pointVenteId: agenceId })).status).toBe(404);
  });

  it("souscription préalable de la coopérative, validée par G2TP", async () => {
    const avant = await demo.post("/api/services/demandes").send({ operationId: ops["AUTO-GARE-3M"], refId: vehiculeId, modePaiement: "POINT_VENTE", pointVenteId: agenceId });
    expect(avant.status).toBe(409);
    expect(avant.body.error).toMatch(/souscrire/);
    const s = await demo.post("/api/services/demandes").send({ operationId: ops["DISTRIB-ARO"], refId: coopId });
    expect(s.status).toBe(201);
    nettoyage.demandes.push(s.body.id);
    expect((await g2tp.put(`/api/services/demandes/${s.body.id}/traitement`).field("statut", "VALIDEE")).status).toBe(200);
    // une seconde souscription coopérative (assurance voyageur) reste possible
    expect(await prisma.membreService.count({ where: { operationId: ops["DISTRIB-ARO"], refId: coopId, actif: true } })).toBe(1);
  });

  it("offres détaillées reliées aux opérations (onglet Offres)", async () => {
    const vue = (await demo.get("/api/services/partenaires")).body.find((p: { code: string }) => p.code === "ARO");
    const auto = vue.offres.find((o: { titre: string }) => o.titre.startsWith("Assurance auto"));
    expect(auto.operationIds).toEqual(expect.arrayContaining([ops["AUTO-GARE-3M"], ops["RENOUV-3M"], ops["SINISTRE-AUTO"]]));
    const vueAutre = (await autre.get("/api/services/partenaires")).body.find((p: { code: string }) => p.code === "ARO");
    expect(vueAutre.offres.flatMap((o: { operationIds: string[] }) => o.operationIds)).toEqual([]); // offres réservées à la gare
  });

  it("commissions déduites du prix ARO ; paiement uniquement en agence ; gare intermédiaire", async () => {
    expect((await demo.post("/api/services/demandes").send({ operationId: ops["AUTO-GARE-3M"], refId: vehiculeId, modePaiement: "EN_LIGNE" })).status).toBe(400);
    const r = await demo.post("/api/services/demandes").send({ operationId: ops["AUTO-GARE-3M"], refId: vehiculeId, modePaiement: "POINT_VENTE", pointVenteId: agenceId });
    expect(r.status).toBe(201);
    nettoyage.demandes.push(r.body.id);
    autoGare = r.body.id;
    expect(r.body).toMatchObject({ montant: 90000, comCpp: 5000, comCoop: 5000, comIntermediaire: 5000, intermediaireId: gareId, netPartenaire: 75000 });
    // la gare voit la demande ; G2TP, intermédiaire agréé, la voit et peut la traiter ; une autre organisation non
    expect((await gare.get(`/api/services/demandes/${r.body.id}`)).status).toBe(200);
    const vue = await g2tp.get(`/api/services/demandes/${r.body.id}`);
    expect(vue.status).toBe(200);
    expect(vue.body.peutTraiter).toBe(true);
    expect((await gare.get(`/api/services/demandes/${r.body.id}`)).body.peutTraiter).toBe(false);
    const cpctrv = await login("cpctrv", "cpctrv1234");
    expect((await cpctrv.get(`/api/services/demandes/${r.body.id}`)).status).toBe(404);
    expect((await g2tp.put(`/api/services/demandes/${r.body.id}/traitement`).field("statut", "EN_COURS")).status).toBe(200);
    expect((await gare.put(`/api/services/demandes/${r.body.id}/traitement`).field("statut", "REJETEE").field("motif", "x")).status).toBe(404);
  });
});

describe("renouvellement : G2TP intermédiaire, caisse du bureau, livraison", () => {
  it("10 % G2TP, 5 % CPP, 1 000 Ar coopérative ; livraison obligatoire", async () => {
    const adh = await prisma.adhesionService.findUniqueOrThrow({ where: { cooperativeId_partenaireId: { cooperativeId: coopId, partenaireId: aroId } } });
    const m = await prisma.membreService.create({ data: { adhesionId: adh.id, operationId: ops["AUTO-GARE-3M"], cible: "VEHICULE", refId: vehiculeId, libelle: "test" } });
    nettoyage.membres.push(m.id);
    const body = { operationId: ops["RENOUV-3M"], refId: vehiculeId, modePaiement: "CAISSE_GARE", caisseId: g2tpId };
    expect((await demo.post("/api/services/demandes").send(body)).status).toBe(400); // lieu de livraison manquant
    const r = await demo.post("/api/services/demandes").send({ ...body, livraisonLieu: "GARE", livraisonId: gareId });
    expect(r.status).toBe(201);
    nettoyage.demandes.push(r.body.id);
    expect(r.body).toMatchObject({ montant: 90000, comCpp: 4500, comCoop: 1000, comIntermediaire: 9000, intermediaireId: g2tpId, netPartenaire: 75500, caisseId: g2tpId, livraisonLieu: "GARE", livraisonOrganisationId: gareId });
    // G2TP (caisse et intermédiaire) voit et encaisse la demande
    expect((await g2tp.put(`/api/services/demandes/${r.body.id}/paiement`).send({ etape: "PAYE", reference: "REC-ZZTEST" })).status).toBe(200);
  });

  it("commissions ajoutées : la coopérative paie prix + commissions, le partenaire reçoit son prix", async () => {
    const o = await admin.post(`/api/services/partenaires/${aroId}/operations`).send({
      code: "ZZTEST-AJOUT", libelle: "Test commissions ajoutées", type: "DEMANDE", typeDemande: "Test", cible: "VEHICULE", prix: 1000, modeCalcul: "AJOUTEES",
      comCppMode: "MONTANT_FIXE", comCpp: 600, comCoopMode: "MONTANT_FIXE", comCoop: 200, comIntermediaireMode: "MONTANT_FIXE", comIntermediaire: 200, modesPaiement: ["EN_LIGNE"],
    });
    expect(o.status).toBe(201);
    nettoyage.operations.push(o.body.id);
    const r = await demo.post("/api/services/demandes").send({ operationId: o.body.id, refId: vehiculeId, modePaiement: "EN_LIGNE" });
    expect(r.status).toBe(201);
    nettoyage.demandes.push(r.body.id);
    expect(r.body).toMatchObject({ montant: 2000, netPartenaire: 1000, comCpp: 600, comCoop: 200, comIntermediaire: 200 });
  });
});

describe("relevé mensuel de commissions (via l'intermédiaire agréé G2TP)", () => {
  it("payé en agence : ARO verse toutes les commissions à G2TP, qui rémunère la coopérative et paie CPP", async () => {
    const d = autoGare;
    expect((await aro.put(`/api/services/demandes/${d}/paiement`).send({ etape: "PAYE", reference: "AGENCE-ZZTEST" })).status).toBe(200);
    const vue = await g2tp.get(`/api/services/releves?mois=${mois}`);
    expect(vue.status).toBe(200);
    const trouve = (deb: string, cre: string) => vue.body.lignes.find((l: { debiteur: string; creancier: string }) => l.debiteur === deb && l.creancier === cre);
    const M = `ORGANISATION:${g2tpId}`;
    const ligne = trouve(`PARTENAIRE:${aroId}`, M);
    expect(ligne.montant).toBeGreaterThanOrEqual(15000); // 5 000 coop + 5 000 gare + 5 000 CPP
    expect(ligne.sens).toBe("A_RECEVOIR");
    expect(trouve(M, `COOPERATIVE:${coopId}`).montant).toBeGreaterThanOrEqual(5000);
    expect(trouve(M, "CPP").montant).toBeGreaterThanOrEqual(5000);
    // la gare appartient à G2TP : pas de ligne séparée pour sa prime
    expect(vue.body.lignes.some((l: { creancier: string }) => l.creancier === `ORGANISATION:${gareId}`)).toBe(false);
    // la coopérative voit sa rémunération due par G2TP
    const vueCoop = await demo.get(`/api/services/releves?mois=${mois}`);
    expect(vueCoop.body.lignes.some((l: { debiteur: string; sens: string }) => l.debiteur === M && l.sens === "A_RECEVOIR")).toBe(true);
    // G2TP a encaissé le renouvellement : il doit le net à ARO
    const vueG2tp = await g2tp.get(`/api/services/releves?mois=${mois}`);
    expect(vueG2tp.body.lignes.some((l: { debiteur: string; creancier: string; montant: number }) => l.debiteur === `ORGANISATION:${g2tpId}` && l.creancier === `PARTENAIRE:${aroId}` && l.montant >= 75500)).toBe(true);
    const vueAutre = await autre.get(`/api/services/releves?mois=${mois}`);
    expect(vueAutre.body.lignes.length).toBe(0);
    // seul le créancier confirme la réception
    const cle = { partenaireId: aroId, mois, debiteur: `PARTENAIRE:${aroId}`, creancier: M };
    expect((await aro.post("/api/services/releves/regler").send(cle)).status).toBe(403);
    const ok = await g2tp.post("/api/services/releves/regler").send({ ...cle, reference: "VIR-ZZTEST" });
    expect(ok.status).toBe(200);
    expect(ok.body.montant).toBe(ligne.montant);
  });
});

describe("points de vente : filtre par ville", () => {
  it("villes avec leur nombre, filtre et recherche côté serveur ; autre partenaire refusé", async () => {
    const villes = await demo.get(`/api/services/partenaires/${aroId}/points-vente/villes`);
    expect(villes.status).toBe(200);
    const tana = villes.body.find((v: { ville: string }) => v.ville === "Antananarivo");
    expect(tana.nombre).toBe(6);
    const f = await demo.get(`/api/services/partenaires/${aroId}/points-vente?ville=Antananarivo`);
    expect(f.body).toHaveLength(6);
    expect(f.body.every((p: { ville: string }) => p.ville === "Antananarivo")).toBe(true);
    const r = await demo.get(`/api/services/partenaires/${aroId}/points-vente?q=Colbert`);
    expect(r.body.map((p: { nom: string }) => p.nom)).toEqual(["ARO Antsiranana"]);
    expect((await jovena.get(`/api/services/partenaires/${aroId}/points-vente/villes`)).status).toBe(404);
  });
});

describe("notes internes (répartition des commissions)", () => {
  it("visibles du seul super admin, jamais dans les textes des coopératives", async () => {
    const aroAdmin = (await admin.get("/api/services/partenaires")).body.find((p: { code: string }) => p.code === "ARO");
    expect(aroAdmin.operations.some((o: { noteInterne: string | null }) => !!o.noteInterne)).toBe(true);
    for (const agent of [demo, aro]) {
      const vue = (await agent.get("/api/services/partenaires")).body.find((p: { code: string }) => p.code === "ARO");
      expect(vue.operations.every((o: { noteInterne?: string }) => o.noteInterne === undefined)).toBe(true);
      expect(vue.offres.every((o: { noteInterne?: string }) => o.noteInterne === undefined)).toBe(true);
      // aucune répartition des commissions dans les textes affichés
      const textes = JSON.stringify([vue.operations.map((o: { conditionsCommerciales: string | null }) => o.conditionsCommerciales), vue.offres.map((o: { description: string; conditions: string | null }) => [o.description, o.conditions])]);
      expect(textes).not.toMatch(/600 Ar CPP|Répartition|5 % CPP/);
    }
    // le partenaire ne peut pas écrire de note interne sur son offre
    const offre = (await prisma.offrePartenaire.findFirstOrThrow({ where: { partenaireId: aroId } }));
    await aro.put(`/api/services/offres/${offre.id}`).send({ titre: offre.titre, description: offre.description, conditions: offre.conditions, actif: true, noteInterne: "ZZTEST" });
    const apres = await prisma.offrePartenaire.findUniqueOrThrow({ where: { id: offre.id }, include: { operations: true } });
    expect(apres.noteInterne).not.toBe("ZZTEST");
    expect(apres.operations.length).toBeGreaterThan(0); // liens conservés quand operationIds est absent
  });
});

describe("déclarations ponctuelles", () => {
  it("sinistre véhicule avec le formulaire d'ARO ; plusieurs événements possibles", async () => {
    const piece = await prisma.pieceOperation.findFirstOrThrow({ where: { operationId: ops["SINISTRE-AUTO"], type: "FORMULAIRE" } });
    const base = { operationId: ops["SINISTRE-AUTO"], refId: vehiculeId };
    expect((await demo.post("/api/services/demandes").send(base)).status).toBe(400); // formulaire obligatoire
    // conducteur : chauffeur de la coopérative (champ « élément de la base »)
    const conducteur = await prisma.chauffeur.findFirstOrThrow({ where: { cooperativeId: coopId } });
    const valeurs = { immatriculation: "TEST", dateSinistre: "2026-11-20", lieu: "RN7 PK 120", nature: "Accident de circulation", conducteur: conducteur.nom, conducteur__id: conducteur.id, circonstances: "Choc arrière." };
    const a = await demo.post("/api/services/demandes").send({ ...base, formulaires: [{ pieceId: piece.id, valeurs }] });
    expect(a.status).toBe(201);
    nettoyage.demandes.push(a.body.id);
    expect(a.body.periode).toBeNull();
    const b = await demo.post("/api/services/demandes").send({ ...base, formulaires: [{ pieceId: piece.id, valeurs: { ...valeurs, nature: "Bris de glace" } }] });
    expect(b.status).toBe(201);
    nettoyage.demandes.push(b.body.id);
    // décès d'un voyageur : réservé aux coopératives ayant activé l'assurance voyageur
    expect((await demo.post("/api/services/demandes").send({ operationId: ops["DECES-VOYAGEUR"], refId: coopId })).status).toBe(409);
  });
});

describe("rémunération de la coopérative : par l'assureur ou par G2TP", () => {
  it("au choix de l'accord, la ligne du relevé change de débiteur", async () => {
    const accord = await prisma.accordDistribution.findFirstOrThrow({ where: { partenaireId: aroId, mandataireId: g2tpId } });
    const C = `COOPERATIVE:${coopId}`;
    // demandes de service seulement : la répartition d'une assurance voyageur est figée au moment de la vente
    const debiteurs = async () => (await demo.get(`/api/services/releves?mois=${mois}`)).body.lignes.filter((l: { creancier: string; partenaireId: string; details: { motif: string }[] }) => l.creancier === C && l.partenaireId === aroId && l.details.some((x) => !x.motif.startsWith("Assurance voyageur"))).map((l: { debiteur: string }) => l.debiteur);
    expect(await debiteurs()).toContain(`ORGANISATION:${g2tpId}`);
    await prisma.accordDistribution.update({ where: { id: accord.id }, data: { commissionCoopPar: "PARTENAIRE" } });
    try {
      const d = await debiteurs();
      expect(d).toContain(`PARTENAIRE:${aroId}`);
      expect(d).not.toContain(`ORGANISATION:${g2tpId}`);
    } finally {
      await prisma.accordDistribution.update({ where: { id: accord.id }, data: { commissionCoopPar: accord.commissionCoopPar } });
    }
  });
});

describe("assurance voyageur", () => {
  it("activation → validation par ARO → publiée dans les options de voyage ; vendue par passager", async () => {
    const a = await demo.post("/api/services/demandes").send({ operationId: ops["ASSUR-VOYAGEUR"], refId: coopId });
    expect(a.status).toBe(201);
    nettoyage.demandes.push(a.body.id);
    expect((await jovena.put(`/api/services/demandes/${a.body.id}/traitement`).field("statut", "VALIDEE")).status).toBe(404);
    expect((await aro.put(`/api/services/demandes/${a.body.id}/traitement`).field("statut", "VALIDEE")).status).toBe(200);
    const opt = await prisma.optionVoyage.findUniqueOrThrow({ where: { cooperativeId_code: { cooperativeId: coopId, code: "ASSUR-VOY-ARO" } } });
    nettoyage.options.push(opt.id);
    expect(opt).toMatchObject({ type: "ASSURANCE", prix: 2000, actif: true });

    const deps = await prisma.planningDeparture.findMany({ where: { cooperativeId: coopId, statut: { in: ["PREVU", "AFFECTE"] }, date: { gte: new Date(Date.now() + 3 * 86400000) }, ligne: { destination: { name: "Fianarantsoa" } } }, include: { _count: { select: { places: true } } }, orderBy: { date: "desc" } });
    const dep = deps.find((x) => x._count.places === 0)!;
    const res = await demo.post("/api/reservations").send({
      departureId: dep.id, client: { nom: "Client Assuré", telephone: "+261 34 00 000 77" },
      passagers: [{ siege: 1, nom: "RAKOTO", prenom: "Jean", cin: "101 111 222 333" }, { siege: 2, nom: "RABE", prenom: "Marie" }],
      options: [{ optionId: opt.id, quantite: 1 }], modeReglement: "ESPECES",
    });
    expect(res.status).toBe(201);
    nettoyage.reservations.push(res.body.id);
    expect(res.body.montantOptions).toBe(4000); // 2 passagers × 2 000 Ar
    const ligne = await prisma.reservationOption.findFirstOrThrow({ where: { reservationId: res.body.id } });
    expect(ligne.repartition).toMatchObject({ partenaireId: aroId, mandataireId: g2tpId, partenaire: 2000, cooperative: 400, gare: 400, organisationId: gareId, cpp: 1200 });
    // la coopérative remet l'encaissement à G2TP, qui paie ARO, CPP et la rémunère
    const rel = (await g2tp.get(`/api/services/releves?mois=${mois}`)).body.lignes;
    expect(rel.some((l: { debiteur: string; creancier: string; details: { motif: string }[] }) => l.debiteur === `COOPERATIVE:${coopId}` && l.creancier === `ORGANISATION:${g2tpId}` && l.details.some((x) => x.motif.startsWith("Assurance voyageur")))).toBe(true);

    const jour = dep.date.toISOString().slice(0, 10);
    const b = await aro.get(`/api/services/bordereau-assures?date=${jour}`);
    expect(b.status).toBe(200);
    expect(b.body.departs.flatMap((d: { assures: { nom: string }[] }) => d.assures.map((x) => x.nom))).toEqual(expect.arrayContaining(["RAKOTO", "RABE"]));
    expect((await jovena.get(`/api/services/bordereau-assures?date=${jour}`)).body.total).toBe(0);
    expect((await g2tp.get(`/api/services/bordereau-assures?date=${jour}`)).body.total).toBeGreaterThanOrEqual(2);
    expect((await gare.get(`/api/services/bordereau-assures?date=${jour}`)).status).toBe(403);
    expect((await demo.get(`/api/services/bordereau-assures?date=${jour}`)).status).toBe(403);
  });
});
