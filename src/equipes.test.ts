/**
 * Tests : disponibilités (types, blocages), planning d'équipe (modèles, affectations contrôlées, vues),
 * isolation coopérative / partenaire / organisation, rendez-vous de prestation et inscription dans l'agenda.
 * Base de démo requise (… + add-demo-equipes.ts). Écritures nettoyées.
 */
import "dotenv/config";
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
let admin: Agent, demo: Agent, autre: Agent, cct: Agent, gare: Agent, jovena: Agent;
let coopId: string;
const P = "ZZTEST";
const JOUR = "2027-02-10"; // mercredi
const ids = { modeles: [] as string[], taches: [] as string[], agenda: [] as string[], demandes: [] as string[], types: [] as string[] };

beforeAll(async () => {
  admin = await login("admin", "admin1234");
  demo = await login("coop.demo", "demo1234");
  autre = await login("coop.autre", "autre1234");
  cct = await login("cct.ambohimanambola", "cct1234");
  gare = await login("gare.grv", "gare1234");
  jovena = await login("jovena", "jovena1234");
  coopId = (await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } })).id;
});

afterAll(async () => {
  await prisma.membreAgenda.deleteMany({ where: { OR: [{ id: { in: ids.agenda } }, { demandeId: { in: ids.demandes } }, { titre: { startsWith: P } }] } });
  await prisma.demandeService.deleteMany({ where: { id: { in: ids.demandes } } });
  await prisma.tacheEquipe.deleteMany({ where: { OR: [{ id: { in: ids.taches } }, { modeleId: { in: ids.modeles } }] } });
  await prisma.modeleEquipe.deleteMany({ where: { id: { in: ids.modeles } } });
  await prisma.typeIndisponibilite.deleteMany({ where: { id: { in: ids.types } } });
});

describe("disponibilités", () => {
  it("types : communs + propres à chaque entité ; cible contrôlée", async () => {
    const t = await demo.post("/api/indisponibilites/types").send({ code: `${P}_T`, libelle: "Test", cible: "PERSONNE" });
    expect(t.status).toBe(201);
    ids.types.push(t.body.id);
    expect((await demo.post("/api/indisponibilites/types").send({ code: "CONGE", libelle: "Doublon", cible: "PERSONNE" })).status).toBe(409);
    expect((await demo.get("/api/indisponibilites/types")).body.some((x: { code: string }) => x.code === `${P}_T`)).toBe(true);
    expect((await autre.get("/api/indisponibilites/types")).body.some((x: { code: string }) => x.code === `${P}_T`)).toBe(false);
    const fourriere = (await demo.get("/api/indisponibilites/types")).body.find((x: { code: string }) => x.code === "FOURRIERE");
    const ch = await prisma.chauffeur.findFirstOrThrow({ where: { cooperativeId: coopId } });
    expect((await demo.post("/api/indisponibilites").send({ titulaireType: "CHAUFFEUR", titulaireId: ch.id, typeIndispoId: fourriere.id, titre: `${P} x`, debut: `${JOUR}T08:00:00+03:00`, fin: `${JOUR}T10:00:00+03:00` })).status).toBe(400);
    const vAutre = await prisma.vehicule.findFirstOrThrow({ where: { cooperative: { name: "Coop Autre" } } });
    expect((await demo.post("/api/indisponibilites").send({ titulaireType: "VEHICULE", titulaireId: vAutre.id, titre: `${P} x`, debut: `${JOUR}T08:00:00+03:00`, fin: `${JOUR}T10:00:00+03:00` })).status).toBe(404);
  });

  it("un véhicule indisponible ne peut pas être affecté à un départ", async () => {
    const dep = await prisma.planningDeparture.findFirstOrThrow({ where: { cooperativeId: coopId, statut: "PREVU", date: { gte: new Date(Date.now() + 86400000) } }, orderBy: { date: "asc" } });
    const v = await prisma.vehicule.findFirstOrThrow({ where: { cooperativeId: coopId, numero: "1016 TBA" } });
    const j = dep.date.toISOString().slice(0, 10);
    const a = await demo.post("/api/indisponibilites").send({ titulaireType: "VEHICULE", titulaireId: v.id, titre: `${P} entretien`, debut: `${j}T00:00:00+03:00`, fin: `${j}T23:00:00+03:00` });
    expect(a.status).toBe(201);
    ids.agenda.push(a.body.id);
    const r = await demo.put(`/api/planning/departures/${dep.id}`).send({ vehiculeId: v.id });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/indisponible/);
    const dispo = (await demo.get(`/api/planning/available?date=${j}`)).body.vehicules.find((x: { id: string }) => x.id === v.id);
    expect(dispo).toMatchObject({ disponible: false });
  });
});

describe("planning d'équipe", () => {
  it("modèle appliqué au mois, sans doublon ; personnes hors modèle refusées", async () => {
    const pers = (await demo.get("/api/equipe/personnes")).body as { type: string; id: string; fonction: string }[];
    const guich = pers.filter((p) => p.fonction === "Guichetier");
    const m = await demo.post("/api/equipe/modeles").send({ nom: `${P} Guichet`, couleur: "#123456", membres: guich.map((p) => ({ type: p.type, id: p.id })), creneaux: [{ jours: ["MER"], debut: "05:00", fin: "12:00", tache: `${P} Vente`, effectif: 2 }] });
    expect(m.status).toBe(201);
    ids.modeles.push(m.body.id);
    expect((await autre.post("/api/equipe/modeles").send({ nom: "x", membres: [{ type: guich[0].type, id: guich[0].id }], creneaux: [{ jours: ["LUN"], debut: "05:00", fin: "06:00", tache: "x", effectif: 1 }] })).status).toBe(400);
    const a1 = (await demo.post(`/api/equipe/modeles/${m.body.id}/appliquer`).send({ mois: "2027-02" })).body;
    expect(a1.creees).toBe(4); // 4 mercredis en février 2027
    expect((await demo.post(`/api/equipe/modeles/${m.body.id}/appliquer`).send({ mois: "2027-02" })).body.creees).toBe(0);
    const t = (await demo.get(`/api/equipe/taches?du=${JOUR}&au=${JOUR}`)).body.find((x: { libelle: string }) => x.libelle === `${P} Vente`);
    const horsModele = pers.find((p) => p.fonction === "Bagagiste")!;
    expect((await demo.post(`/api/equipe/taches/${t.id}/affectations`).send({ titulaireType: horsModele.type, titulaireId: horsModele.id })).status).toBe(409);
    expect((await demo.post(`/api/equipe/taches/${t.id}/affectations`).send({ titulaireType: guich[0].type, titulaireId: guich[0].id })).status).toBe(201);
    expect((await autre.get(`/api/equipe/taches/${t.id}/disponibilites`)).status).toBe(404);
  });

  it("indisponibilité et chevauchement bloquent l'affectation ; vues du mois", async () => {
    const pers = (await demo.get("/api/equipe/personnes")).body as { type: string; id: string; fonction: string; nom: string }[];
    const g2 = pers.filter((p) => p.fonction === "Guichetier")[1];
    const conge = await demo.post("/api/indisponibilites").send({ titulaireType: g2.type, titulaireId: g2.id, titre: `${P} congé`, debut: `${JOUR}T00:00:00+03:00`, fin: `${JOUR}T23:00:00+03:00` });
    ids.agenda.push(conge.body.id);
    const t = (await demo.get(`/api/equipe/taches?du=${JOUR}&au=${JOUR}`)).body.find((x: { libelle: string }) => x.libelle === `${P} Vente`);
    const r = await demo.post(`/api/equipe/taches/${t.id}/affectations`).send({ titulaireType: g2.type, titulaireId: g2.id });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/Indisponible/);
    const dispo = (await demo.get(`/api/equipe/taches/${t.id}/disponibilites`)).body.find((p: { id: string }) => p.id === g2.id);
    expect(dispo.motif).toMatch(/Indisponible/);
    // chevauchement : une autre tâche sur la même plage
    const t2 = await demo.post("/api/equipe/taches").send({ date: JOUR, debut: "09:00", fin: "10:00", libelle: `${P} Réunion`, effectif: 1 });
    ids.taches.push(t2.body.id);
    const g1 = pers.filter((p) => p.fonction === "Guichetier")[0];
    expect((await demo.post(`/api/equipe/taches/${t2.body.id}/affectations`).send({ titulaireType: g1.type, titulaireId: g1.id })).status).toBe(409);
    const mois = (await demo.get("/api/equipe/mois?mois=2027-02")).body;
    expect(mois.jours[9]).toMatchObject({ prevus: 3, affectes: 1 });
    const pm = (await demo.get("/api/equipe/personnes-mois?mois=2027-02")).body;
    expect(pm.personnes.find((p: { id: string }) => p.id === g2.id).jours[9].indispos.length).toBe(1);
    expect(pm.equipes.find((e: { nom: string }) => e.nom === `${P} Guichet`).prevus[9]).toBe(2);
  });

  it("partenaire et organisation : leur personnel et leur planning, isolés", async () => {
    const pCct = (await cct.get("/api/equipe/personnes")).body as { type: string; id: string }[];
    expect(pCct.length).toBeGreaterThan(0);
    expect(pCct.every((p) => p.type === "PERSONNEL")).toBe(true);
    const pGare = (await gare.get("/api/equipe/personnes")).body as { id: string }[];
    expect(pGare.some((p) => pCct.some((q) => q.id === p.id))).toBe(false);
    expect((await cct.get("/api/equipe/modeles")).body.length).toBeGreaterThan(0);
    expect((await jovena.get("/api/equipe/modeles")).body).toHaveLength(0);
    expect((await demo.get("/api/equipe/personnel")).status).toBe(400);
  });
});

describe("rendez-vous de prestation", () => {
  it("créneaux du modèle ; créneau obligatoire et capacité respectée", async () => {
    const op = await prisma.operationService.findFirstOrThrow({ where: { code: "RDV-CONTRE", partenaire: { code: "CCT_AMBOHIMANAMBOLA" } } });
    const slots = (await demo.get(`/api/services/operations/${op.id}/creneaux?du=2027-02-01&au=2027-02-28`)).body as { debut: string; libres: number; capacite: number }[];
    expect(slots.length).toBe(32); // mardis et jeudis de février 2027 × 4 heures
    const v = await prisma.vehicule.findFirstOrThrow({ where: { cooperativeId: coopId, numero: "1017 TBA" } });
    expect((await demo.post("/api/services/demandes").send({ operationId: op.id, refId: v.id })).status).toBe(400);
    expect((await demo.post("/api/services/demandes").send({ operationId: op.id, refId: v.id, creneau: "2027-02-03T14:00:00+03:00" })).status).toBe(400); // mercredi : non proposé
    const d = await demo.post("/api/services/demandes").send({ operationId: op.id, refId: v.id, creneau: slots[0].debut });
    expect(d.status).toBe(201);
    ids.demandes.push(d.body.id);
    const v2 = await prisma.vehicule.findFirstOrThrow({ where: { cooperativeId: coopId, numero: "1018 TBA" } });
    expect((await demo.post("/api/services/demandes").send({ operationId: op.id, refId: v2.id, creneau: slots[0].debut })).status).toBe(409); // capacité 1
    const apres = (await demo.get(`/api/services/operations/${op.id}/creneaux?du=2027-02-01&au=2027-02-28`)).body;
    expect(apres[0].libres).toBe(0);
  });

  it("validation : rendez-vous inscrit pour le véhicule et son chauffeur titulaire ; planning de prestation", async () => {
    const d = await prisma.demandeService.findUniqueOrThrow({ where: { id: ids.demandes[0] } });
    expect((await jovena.put(`/api/services/demandes/${d.id}/traitement`).field("statut", "VALIDEE")).status).toBe(404);
    const r = await cct.put(`/api/services/demandes/${d.id}/traitement`).field("statut", "VALIDEE").field("rdvLieu", "Piste 2");
    expect(r.status).toBe(200);
    const ag = await prisma.membreAgenda.findMany({ where: { demandeId: d.id } });
    const titulaires = await prisma.vehiculeEquipe.count({ where: { vehiculeId: d.refId, role: "TITULAIRE" } });
    expect(ag.length).toBe(1 + titulaires);
    expect(ag.every((a) => a.type === "RENDEZ_VOUS" && a.lieu === "Piste 2" && a.debut.getTime() === d.creneauDemande!.getTime())).toBe(true);
    const pid = d.partenaireId;
    const pp = (await cct.get(`/api/services/partenaires/${pid}/planning-prestation?mois=2027-02`)).body;
    expect(pp.rendezvous.some((x: { id: string; confirme: boolean }) => x.id === d.id && x.confirme)).toBe(true);
    expect((await jovena.get(`/api/services/partenaires/${pid}/planning-prestation`)).status).toBe(404);
    expect((await demo.get(`/api/services/partenaires/${pid}/planning-prestation`)).status).toBe(403);
    expect((await admin.get(`/api/services/partenaires/${pid}/modeles-prestation`)).body.length).toBeGreaterThan(0);
  });
});
