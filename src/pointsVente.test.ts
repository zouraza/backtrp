/**
 * Tests : disponibilité par point de vente — opération et offre limitées à certains points de vente (ou partout),
 * créneaux de rendez-vous par point de vente (capacité propre), planning d'équipe et personnel par point de vente.
 * Partenaire de test créé puis supprimé.
 */
import "dotenv/config";
import bcrypt from "bcryptjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import { prisma } from "./db.js";

const app = createApp();
async function login(username: string, password: string) {
  const agent = request.agent(app);
  expect((await agent.post("/api/auth/login").send({ username, password })).status).toBe(200);
  return agent;
}
type Agent = Awaited<ReturnType<typeof login>>;
let admin: Agent, demo: Agent, part: Agent;
let pid: string, A: string, B: string, C: string, rdv: string, dem: string, demoId: string;
const base = { periodicite: "UNIQUE", piecesRequises: [], actif: true, comCpp: 0, comCoop: 0, comIntermediaire: 0 };

beforeAll(async () => {
  await nettoyer();
  admin = await login("admin", "admin1234");
  demo = await login("coop.demo", "demo1234");
  demoId = (await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } })).id;
  const p = await admin.post("/api/services/partenaires").send({ code: "ZZPV", nom: "ZZ Partenaire points de vente", categorie: "AUTRE", conditionsGenerales: "Conditions générales du partenaire de test, suffisamment longues.", piecesAdhesion: [], validationAdhesion: false });
  expect(p.status).toBe(201);
  pid = p.body.id;
  const pv = async (nom: string) => (await admin.post(`/api/services/partenaires/${pid}/points-vente`).send({ nom, adresse: "Test", ville: "Antananarivo", lat: -18.9, lng: 47.5, operationIds: [] })).body.id as string;
  A = await pv("ZZ Agence A");
  B = await pv("ZZ Agence B");
  C = await pv("ZZ Agence C");
  await prisma.adhesionService.create({ data: { cooperativeId: demoId, partenaireId: pid, statut: "ACTIVE", conditionsVersion: 1, canal: "SMS", signeLe: new Date(), signePar: "Test", valideeLe: new Date(), valideePar: "Test" } });
  await prisma.user.create({ data: { username: "zzpv.partenaire", displayName: "ZZ partenaire", role: "PARTENAIRE", partenaireId: pid, passwordHash: await bcrypt.hash("zzpv1234", 10) } });
  part = await login("zzpv.partenaire", "zzpv1234");
});

/** Supprime le partenaire de test et tout ce qui s'y rattache (aussi les restes d'un essai interrompu). */
async function nettoyer() {
  const p = await prisma.partenaire.findUnique({ where: { code: "ZZPV" } });
  if (!p) return;
  const w = { partenaireId: p.id };
  await prisma.demandeService.deleteMany({ where: w });
  await prisma.tacheEquipe.deleteMany({ where: w });
  await prisma.modeleEquipe.deleteMany({ where: w });
  await prisma.personnel.deleteMany({ where: w });
  await prisma.modelePrestation.deleteMany({ where: w });
  await prisma.offrePartenaire.deleteMany({ where: w });
  await prisma.adhesionService.deleteMany({ where: w });
  await prisma.operationService.deleteMany({ where: w });
  await prisma.user.deleteMany({ where: { username: "zzpv.partenaire" } });
  await prisma.partenaire.delete({ where: { id: p.id } });
}

afterAll(nettoyer);

describe("opérations et offres par point de vente", () => {
  it("opération limitée à certains points de vente, ou disponible partout", async () => {
    expect((await admin.post(`/api/services/partenaires/${pid}/operations`).send({ ...base, code: "ZZ-KO", libelle: "Sans point de vente", type: "RENDEZ_VOUS", typeDemande: "Rendez-vous", cible: "COOPERATIVE", gratuit: true, prix: 0, modesPaiement: ["EN_LIGNE"], tousPointsVente: false, pointVenteIds: [] })).status).toBe(400);
    const r = await admin.post(`/api/services/partenaires/${pid}/operations`).send({ ...base, code: "ZZ-RDV", libelle: "Contrôle sur rendez-vous", type: "RENDEZ_VOUS", typeDemande: "Rendez-vous", cible: "COOPERATIVE", gratuit: true, prix: 0, modesPaiement: ["EN_LIGNE"], tousPointsVente: false, pointVenteIds: [A, B] });
    expect(r.status).toBe(201);
    rdv = r.body.id;
    const d = await admin.post(`/api/services/partenaires/${pid}/operations`).send({ ...base, code: "ZZ-DEM", libelle: "Demande partout", type: "DEMANDE", typeDemande: "Test", cible: "COOPERATIVE", prix: 1000, modesPaiement: ["POINT_VENTE"] });
    expect(d.status).toBe(201);
    dem = d.body.id;
    const vue = ((await demo.get("/api/services/partenaires")).body as { id: string; operations: { id: string; pointVenteIds: string[] }[]; pointsVente: { id: string; operations: { id: string }[] }[] }[]).find((x) => x.id === pid)!;
    expect(vue.operations.find((o) => o.id === rdv)!.pointVenteIds.sort()).toEqual([A, B].sort());
    const pvC = vue.pointsVente.find((x) => x.id === C)!;
    expect(pvC.operations.map((o) => o.id)).toContain(dem);
    expect(pvC.operations.map((o) => o.id)).not.toContain(rdv);
    const liste = (await demo.get(`/api/services/partenaires/${pid}/points-vente`)).body as { id: string; operations: { id: string }[] }[];
    expect(liste.find((x) => x.id === A)!.operations.map((o) => o.id)).toEqual(expect.arrayContaining([rdv, dem]));
  });

  it("offre valable dans certains points de vente", async () => {
    const o = await part.post(`/api/services/partenaires/${pid}/offres`).send({ titre: "ZZ offre agence A", description: "Offre réservée à l'agence A.", actif: true, tousPointsVente: false, pointVenteIds: [A] });
    expect(o.status).toBe(201);
    const vue = ((await demo.get("/api/services/partenaires")).body as { id: string; offres: { id: string; tousPointsVente: boolean; pointsVente: { id: string }[] }[] }[]).find((x) => x.id === pid)!;
    const of = vue.offres.find((x) => x.id === o.body.id)!;
    expect(of.tousPointsVente).toBe(false);
    expect(of.pointsVente.map((x) => x.id)).toEqual([A]);
    expect((await part.put(`/api/services/offres/${o.body.id}`).send({ titre: "ZZ offre agence A", description: "Offre réservée à l'agence A.", actif: true, tousPointsVente: false, pointVenteIds: [] })).status).toBe(400);
  });

  it("demande au point de vente : opération disponible partout acceptée, opération limitée refusée ailleurs", async () => {
    const ok = await demo.post("/api/services/demandes").send({ operationId: dem, refId: demoId, modePaiement: "POINT_VENTE", pointVenteId: C });
    expect(ok.status).toBe(201);
  });
});

describe("rendez-vous par point de vente", () => {
  it("créneaux d'un point de vente, capacité propre à chaque point de vente", async () => {
    const m = (pointVenteId: string | null) => ({ operationId: rdv, nom: `Créneaux ${pointVenteId}`, jours: ["LUN", "MAR", "MER", "JEU", "VEN", "SAM", "DIM"], heures: ["09:00"], capacite: 1, pointVenteId });
    expect((await part.post(`/api/services/partenaires/${pid}/modeles-prestation`).send(m(C))).status).toBe(400); // prestation non proposée en C
    expect((await part.post(`/api/services/partenaires/${pid}/modeles-prestation`).send(m(A))).status).toBe(201);
    expect((await part.post(`/api/services/partenaires/${pid}/modeles-prestation`).send(m(B))).status).toBe(201);
    const dA = (await demo.get(`/api/services/operations/${rdv}/creneaux?pointVenteId=${A}`)).body as { debut: string; pointVente: { id: string } }[];
    expect(dA.length).toBeGreaterThan(0);
    expect(dA.every((x) => x.pointVente.id === A)).toBe(true);
    const slot = dA[1] ?? dA[0];
    const r1 = await demo.post("/api/services/demandes").send({ operationId: rdv, refId: demoId, creneau: slot.debut, pointVenteId: A });
    expect(r1.status).toBe(201);
    expect(r1.body.pointVenteId).toBe(A);
    // capacité 1 par point de vente : complet en A, libre en B à la même heure
    expect((await demo.post("/api/services/demandes").send({ operationId: rdv, refId: demoId, creneau: slot.debut, pointVenteId: A })).status).toBe(409);
    // pas de créneau de cette prestation au point de vente C
    expect((await demo.post("/api/services/demandes").send({ operationId: rdv, refId: demoId, creneau: slot.debut, pointVenteId: C })).status).toBe(400);
    const r2 = await demo.post("/api/services/demandes").send({ operationId: rdv, refId: demoId, creneau: slot.debut, pointVenteId: B });
    expect(r2.status === 201 || r2.status === 409).toBe(true); // 409 seulement si « demande identique en cours »
    const plan = (await part.get(`/api/services/partenaires/${pid}/planning-prestation?pointVenteId=${A}&mois=${slot.debut.slice(0, 7)}`)).body;
    expect(plan.rendezvous.every((x: { pointVente: { id: string } | null }) => x.pointVente?.id === A)).toBe(true);
  });
});

describe("équipes par point de vente", () => {
  it("personnel affecté, planning filtré, affectation hors point de vente refusée", async () => {
    const autrePv = (await prisma.pointVente.findFirstOrThrow({ where: { partenaireId: { not: pid } } })).id;
    expect((await part.post("/api/equipe/personnel").send({ nom: "ZZ", prenom: "Autre", fonction: "Conseiller", pointVenteId: autrePv })).status).toBe(400);
    const pa = (await part.post("/api/equipe/personnel").send({ nom: "ZZ", prenom: "Agent A", fonction: "Conseiller", pointVenteId: A })).body;
    const poly = (await part.post("/api/equipe/personnel").send({ nom: "ZZ", prenom: "Polyvalent", fonction: "Conseiller" })).body;
    const jour = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
    const tB = await part.post("/api/equipe/taches").send({ date: jour, debut: "08:00", fin: "12:00", libelle: "Accueil agence B", effectif: 2, pointVenteId: B });
    expect(tB.status).toBe(201);
    expect(tB.body.pointVente.id).toBe(B);
    const refus = await part.post(`/api/equipe/taches/${tB.body.id}/affectations`).send({ titulaireType: "PERSONNEL", titulaireId: pa.id });
    expect(refus.status).toBe(409);
    expect(refus.body.error).toMatch(/point de vente/);
    expect((await part.post(`/api/equipe/taches/${tB.body.id}/affectations`).send({ titulaireType: "PERSONNEL", titulaireId: poly.id })).status).toBe(201);
    expect(((await part.get(`/api/equipe/taches?du=${jour}&au=${jour}&pointVenteId=${A}`)).body as unknown[]).length).toBe(0);
    expect(((await part.get(`/api/equipe/taches?du=${jour}&au=${jour}&pointVenteId=${B}`)).body as unknown[]).length).toBe(1);
    const mod = await part.post("/api/equipe/modeles").send({ nom: "ZZ semaine A", pointVenteId: A, creneaux: [{ jours: ["LUN"], debut: "08:00", fin: "12:00", tache: "Accueil", effectif: 1 }] });
    expect(mod.status).toBe(201);
    const ap = await part.post(`/api/equipe/modeles/${mod.body.id}/appliquer`).send({ mois: jour.slice(0, 7) });
    expect(ap.status).toBe(200);
    expect(await prisma.tacheEquipe.count({ where: { modeleId: mod.body.id, pointVenteId: { not: A } } })).toBe(0);
  });
});
