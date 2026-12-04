/**
 * Tests du planning — base de démo requise (npm run db:seed).
 * Travaille sur une semaine située ~5 semaines dans le futur (papiers de démo encore valides) et la nettoie avant/après.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import { prisma } from "./db.js";
import { assuranceExpiree1003 } from "./testFixtures.js";

// L'assurance du 1003 TBA est forcée expirée pendant ces tests (indépendant de l'état de la démo)
let restaurerAssurance: (() => Promise<void>) | undefined;
beforeAll(async () => {
  restaurerAssurance = await assuranceExpiree1003();
});
afterAll(async () => {
  await restaurerAssurance?.();
});


const app = createApp();
// Lundi situé entre 35 et 41 jours dans le futur
const base = new Date();
base.setUTCHours(0, 0, 0, 0);
base.setUTCDate(base.getUTCDate() + 35 + ((8 - base.getUTCDay()) % 7));
const iso = (offset: number) => new Date(base.getTime() + offset * 86400000).toISOString().slice(0, 10);
const MON = iso(0);
const SUN = iso(6);
const MONTH = MON.slice(0, 7);
const FROM = new Date(`${MON}T00:00:00Z`);
const TO = new Date(`${SUN}T00:00:00Z`);

async function login(username: string, password: string) {
  const agent = request.agent(app);
  expect((await agent.post("/api/auth/login").send({ username, password })).status).toBe(200);
  return agent;
}

type Agent = Awaited<ReturnType<typeof login>>;
let demo: Agent;
let autre: Agent;

async function cleanup() {
  await prisma.planningDeparture.deleteMany({ where: { date: { gte: FROM, lte: TO } } });
}

beforeAll(async () => {
  await cleanup();
  demo = await login("coop.demo", "demo1234");
  autre = await login("coop.autre", "autre1234");
});
afterAll(cleanup);

describe("modèles d'itinéraire", () => {
  it("liste uniquement les modèles de la coopérative", async () => {
    expect((await demo.get("/api/planning/templates")).body).toHaveLength(4);
    expect((await autre.get("/api/planning/templates")).body).toHaveLength(0);
  });

  it("refuse un quota week-end sans samedi ni dimanche", async () => {
    const ligne = (await autre.get("/api/lignes")).body[0];
    const res = await autre.post("/api/planning/templates").send({ ligneId: ligne.id, quotaSemaine: 1, quotaWeekend: 2, jours: ["LUN", "MAR"] });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/samedi ou dimanche/);
  });

  it("refuse un doublon (coopérative, ligne)", async () => {
    const t = (await demo.get("/api/planning/templates")).body[0];
    const res = await demo.post("/api/planning/templates").send({ ligneId: t.ligneId, quotaSemaine: 1, jours: ["LUN"] });
    expect(res.status).toBe(409);
  });

  it("refuse la ligne d'une autre coopérative", async () => {
    const ligneDemo = (await demo.get("/api/lignes")).body[5];
    const res = await autre.post("/api/planning/templates").send({ ligneId: ligneDemo.id, quotaSemaine: 1, jours: ["LUN"] });
    expect(res.status).toBe(400);
  });
});

describe("génération", () => {
  it("aperçu sans création, puis confirmation, puis doublons détectés", async () => {
    const templates = (await demo.get("/api/planning/templates")).body as { id: string; quotaSemaine: number; quotaWeekend: number; jours: string[] }[];
    // Modèle 7j/7 : 3 en semaine, 2 le week-end. Semaine lun→dim : 5×3 + 2×2 = 19
    const t = templates.find((x) => x.quotaSemaine === 3)!;
    const body = { templateIds: [t.id], dateDebut: MON, dateFin: SUN };

    const preview = await demo.post("/api/planning/generate").send(body);
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ aCreer: 19, dejaPlanifies: 0, confirme: false });
    expect(await prisma.planningDeparture.count({ where: { date: { gte: FROM, lte: TO } } })).toBe(0);

    const done = await demo.post("/api/planning/generate").send({ ...body, confirm: true });
    expect(done.status).toBe(201);
    expect(done.body.crees).toBe(19);

    const again = await demo.post("/api/planning/generate").send(body);
    expect(again.body).toMatchObject({ aCreer: 0, dejaPlanifies: 19 });
  });

  it("respecte les jours du modèle", async () => {
    const templates = (await demo.get("/api/planning/templates")).body as { id: string; jours: string[] }[];
    const t = templates.find((x) => x.jours.length === 3)!; // LUN MER VEN, 2 départs
    const res = await demo.post("/api/planning/generate").send({ templateIds: [t.id], dateDebut: MON, dateFin: SUN });
    expect(res.body.aCreer).toBe(6);
  });

  it("refuse le modèle d'une autre coopérative", async () => {
    const t = (await demo.get("/api/planning/templates")).body[0];
    const res = await autre.post("/api/planning/generate").send({ templateIds: [t.id], dateDebut: MON, dateFin: iso(1) });
    expect(res.status).toBe(404);
  });
});

describe("calendrier et affectations", () => {
  it("agrège le mois (la semaine peut chevaucher deux mois)", async () => {
    const res = await demo.get(`/api/planning/month?month=${MONTH}`);
    expect(res.body.totals.departs).toBeGreaterThanOrEqual(3);
    expect(res.body.days[MON]).toMatchObject({ prevus: 3, affectes: 0 });
    expect((await autre.get(`/api/planning/month?month=${MONTH}`)).body.totals.departs).toBe(0);
  });

  it("affecte un véhicule et un chauffeur, puis bloque le double emploi", async () => {
    const [d1, d2] = (await demo.get(`/api/planning/day?date=${MON}`)).body;
    const avail = (await demo.get(`/api/planning/available?date=${MON}`)).body;
    const v = avail.vehicules.find((x: { disponible: boolean }) => x.disponible);
    const c = avail.chauffeurs[0];

    const ok = await demo.put(`/api/planning/departures/${d1.id}`).send({ vehiculeId: v.id, chauffeurId: c.id });
    expect(ok.status).toBe(200);
    expect(ok.body.statut).toBe("AFFECTE");

    expect((await demo.put(`/api/planning/departures/${d2.id}`).send({ vehiculeId: v.id })).status).toBe(409);
    expect((await demo.put(`/api/planning/departures/${d2.id}`).send({ chauffeurId: c.id })).status).toBe(409);
  });

  it("refuse un véhicule hors service ou aux papiers expirés", async () => {
    const [, d2] = (await demo.get(`/api/planning/day?date=${MON}`)).body;
    const avail = (await demo.get(`/api/planning/available?date=${MON}`)).body;
    const hs = avail.vehicules.find((x: { statut: string }) => x.statut === "HORS_SERVICE");
    expect(hs.disponible).toBe(false);
    const res = await demo.put(`/api/planning/departures/${d2.id}`).send({ vehiculeId: hs.id });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/Hors service/);
    const expired = avail.vehicules.find((x: { numero: string }) => x.numero === "1003 TBA"); // assurance expirée
    expect(expired.disponible).toBe(false);
    expect(expired.motif).toMatch(/assurance/);
  });

  it("une coopérative ne peut pas modifier le départ d'une autre", async () => {
    const [d1] = (await demo.get(`/api/planning/day?date=${MON}`)).body;
    expect((await autre.put(`/api/planning/departures/${d1.id}`).send({ heure: "08:00" })).status).toBe(404);
  });
});
