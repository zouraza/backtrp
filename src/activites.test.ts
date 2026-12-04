/**
 * Tests : activités de la coopérative activées par souscription auprès de la gare (autorisation d'exploitation
 * obligatoire), filtres par activité, partenaires par activité, onglet Activités de Ma coopérative V2. Base de démo + add-demo-grv-services.ts.
 * Écritures nettoyées (activités de la Coop Démo rétablies).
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
let admin: Agent, demo: Agent, autre: Agent, gare: Agent;
let demoId: string;
let activitesAvant: string[] = [];
const demandes: string[] = [];

beforeAll(async () => {
  admin = await login("admin", "admin1234");
  demo = await login("coop.demo", "demo1234");
  autre = await login("coop.autre", "autre1234");
  gare = await login("gare.grv", "gare1234");
  const c = await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } });
  demoId = c.id;
  activitesAvant = c.typesLignes;
  // point de départ connu : taxi-brousse seulement
  await prisma.cooperative.update({ where: { id: demoId }, data: { typesLignes: ["TAXI_BROUSSE"] } });
});

afterAll(async () => {
  await prisma.membreService.deleteMany({ where: { refId: exiger(demoId, "demoId"), operation: { activiteActivee: { not: null } } } });
  await prisma.demandeService.deleteMany({ where: { id: { in: demandes } } });
  await prisma.cooperative.update({ where: { id: demoId }, data: { typesLignes: activitesAvant as never } });
});

describe("activités de la coopérative", () => {
  it("filtres : seules les activités activées pour la coopérative, toutes pour le super admin", async () => {
    expect((await demo.get("/api/activites")).body.actives.map((a: { code: string }) => a.code)).toEqual(["TAXI_BROUSSE"]);
    expect((await admin.get("/api/activites")).body.actives).toHaveLength(5);
  });

  it("la coopérative ne modifie pas elle-même ses activités ; le super admin oui", async () => {
    const r = await demo.put("/api/coop-v2/profil").send({ typesLignes: ["TAXI_BROUSSE", "TAXI_BE"] });
    expect(r.status).toBe(403);
    expect(r.body.error).toMatch(/gare/);
    expect((await demo.put("/api/coop-v2/profil").send({ typesLignes: ["TAXI_BROUSSE"] })).status).toBe(200); // inchangées : accepté
  });

  it("activités de la coopérative : entité de rattachement, services, état des activités", async () => {
    const g = (await demo.get("/api/activites/cooperative")).body;
    expect(g.organisations.map((o: { nom: string }) => o.nom)).toContain("Gare routière d'Amoronankona");
    expect(g.services.map((s: { nom: string }) => s.nom)).toContain("Gare d'Amoronankona — services aux coopératives");
    const tb = g.activites.find((a: { code: string }) => a.code === "TAXI_BROUSSE");
    const be = g.activites.find((a: { code: string }) => a.code === "TAXI_BE");
    expect(tb.active).toBe(true);
    expect(be).toMatchObject({ active: false, entite: { nom: "Gare routière d'Amoronankona" } });
    expect(be.operation.id).toBeTruthy();
    expect(g.activites.map((a: { code: string }) => a.code)).toContain("NAVETTE");
    expect((await admin.get("/api/activites/cooperative")).status).toBe(400); // super admin : coopérative à préciser
    expect((await admin.get(`/api/activites/cooperative?cooperativeId=${demoId}`)).body.activites.find((a: { code: string }) => a.code === "TAXI_BROUSSE").active).toBe(true);
    expect((await gare.get("/api/activites/cooperative")).status).toBe(403);
  });

  it("activation par souscription : autorisation d'exploitation obligatoire, activité ajoutée à la validation", async () => {
    const be = (await demo.get("/api/activites/cooperative")).body.activites.find((a: { code: string }) => a.code === "TAXI_BE");
    const tb = (await demo.get("/api/activites/cooperative")).body.activites.find((a: { code: string }) => a.code === "TAXI_BROUSSE");
    expect((await demo.post("/api/services/demandes").send({ operationId: tb.operation.id, refId: exiger(demoId, "demoId") })).status).toBe(409); // déjà active
    const d = await demo.post("/api/services/demandes").send({ operationId: be.operation.id, refId: exiger(demoId, "demoId") });
    expect(d.status).toBe(201);
    demandes.push(d.body.id);
    expect((await demo.get("/api/activites/cooperative")).body.activites.find((a: { code: string }) => a.code === "TAXI_BE").demande.numero).toBe(d.body.numero);
    expect((await autre.get(`/api/services/demandes/${d.body.id}`)).status).toBe(404);
    // validation refusée sans l'autorisation d'exploitation
    const refus = await gare.put(`/api/services/demandes/${d.body.id}/traitement`).field("statut", "VALIDEE");
    expect(refus.status).toBe(409);
    expect(refus.body.error).toMatch(/Autorisation d'exploitation/);
    const piece = await prisma.pieceOperation.findFirstOrThrow({ where: { operationId: be.operation.id, obligatoire: true } });
    expect((await demo.post(`/api/services/demandes/${d.body.id}/pieces/${piece.id}`).attach("fichier", Buffer.from("%PDF-1.4\n%test\n"), { filename: "autorisation.pdf", contentType: "application/pdf" })).status).toBe(201);
    const v = await gare.put(`/api/services/demandes/${d.body.id}/traitement`).field("statut", "VALIDEE");
    expect(v.status).toBe(200);
    expect(JSON.stringify(v.body.etapes)).toContain("activité Taxi-be activée");
    expect((await prisma.cooperative.findUniqueOrThrow({ where: { id: demoId } })).typesLignes).toEqual(["TAXI_BROUSSE", "TAXI_BE"]);
    expect((await demo.get("/api/activites")).body.actives.map((a: { code: string }) => a.code)).toEqual(["TAXI_BROUSSE", "TAXI_BE"]);
    // les autres demandes de la gare (porte-badge…) ne demandent pas de souscription préalable
    const pb = await prisma.operationService.findFirstOrThrow({ where: { code: "TABLETTE" } }); // « Box à la gare » est devenu la location d'un local (formulaire dédié)
    const box = await demo.post("/api/services/demandes").send({ operationId: pb.id, refId: exiger(demoId, "demoId") });
    if (box.status === 201) demandes.push(box.body.id);
    else expect(box.body.error).toMatch(/identique est déjà en cours/); // demande déjà ouverte dans la démo : pas de souscription exigée
  });
});

describe("partenaires et filtres par activité", () => {
  it("un partenaire réservé au taxi-brousse n'est proposé qu'aux coopératives de cette activité", async () => {
    const aro = await prisma.partenaire.findUniqueOrThrow({ where: { code: "ARO" } });
    expect(aro.typesActivite).toEqual(["TAXI_BROUSSE"]);
    expect(((await demo.get("/api/services/partenaires")).body as { code: string }[]).map((p) => p.code)).toContain("ARO");
    const autreActivites = (await prisma.cooperative.findFirstOrThrow({ where: { users: { some: { username: "coop.autre" } } } })).typesLignes;
    if (!autreActivites.includes("TAXI_BROUSSE")) expect(((await autre.get("/api/services/partenaires")).body as { code: string }[]).map((p) => p.code)).not.toContain("ARO");
  });

  it("véhicules, arrêts et planning filtrés par activité", async () => {
    const v = (await demo.get("/api/v2/vehicules?activite=TAXI_BROUSSE&pageSize=100")).body;
    expect(v.items.length).toBeGreaterThan(0);
    expect(v.items.every((x: { typeActivite: string }) => x.typeActivite === "TAXI_BROUSSE")).toBe(true);
    expect((await demo.get("/api/v2/vehicules?activite=NAVETTE")).body.total).toBe(0);
    const a = (await demo.get("/api/reseau/arrets?activite=TAXI_BROUSSE")).body as { typesLignes: string[] }[];
    expect(a.length).toBeGreaterThan(0);
    expect(a.every((x) => x.typesLignes.includes("TAXI_BROUSSE"))).toBe(true);
    const mois = new Date().toISOString().slice(0, 7);
    const tous = (await demo.get(`/api/planning/month?month=${mois}`)).body.totals.departs;
    expect((await demo.get(`/api/planning/month?month=${mois}&activite=TAXI_BROUSSE`)).body.totals.departs).toBeLessThanOrEqual(tous);
    expect((await demo.get(`/api/planning/month?month=${mois}&activite=NAVETTE`)).body.totals.departs).toBe(0);
  });
});
