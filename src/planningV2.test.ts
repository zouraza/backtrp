/**
 * Tests Planning V2 — base de démo requise.
 * Applique les modèles sur un mois lointain (2031-03) et nettoie avant/après.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import { prisma } from "./db.js";

const app = createApp();
const MONTH = "2031-03"; // 1er mars 2031 = samedi ; 31 jours : 5 sam, 5 dim, 5 lun, 4 mar…ven
const FROM = new Date("2031-03-01T00:00:00Z");
const TO = new Date("2031-03-31T00:00:00Z");
const TEST_NOM = "Test V2 (automatique)";

async function login(username: string, password: string) {
  const agent = request.agent(app);
  expect((await agent.post("/api/auth/login").send({ username, password })).status).toBe(200);
  return agent;
}
type Agent = Awaited<ReturnType<typeof login>>;
let demo: Agent;
let autre: Agent;
let lignes: { id: string; destination: { code: string } }[];
let models: { id: string; name: string; flotte: { total: number; enEtat: number } }[];

async function cleanup() {
  await prisma.planningDeparture.deleteMany({ where: { date: { gte: FROM, lte: TO } } });
  await prisma.planningModel.deleteMany({ where: { nom: TEST_NOM } });
}

const vide = { LUN: [], MAR: [], MER: [], JEU: [], VEN: [], SAM: [], DIM: [] };

beforeAll(async () => {
  await cleanup();
  demo = await login("coop.demo", "demo1234");
  autre = await login("coop.autre", "autre1234");
  lignes = (await demo.get("/api/lignes")).body;
  models = (await demo.get("/api/v2/vehicle-models")).body;
});
afterAll(cleanup);

const sprinter = () => models.find((m) => m.name.startsWith("Sprinter"))!;
const hiace = () => models.find((m) => m.name.startsWith("Hiace"))!;
const ligne = (code: string) => lignes.find((l) => l.destination.code === code)!.id;

describe("modèles de véhicule V2", () => {
  it("renvoie schéma des sièges et flotte de la coopérative", async () => {
    const s = sprinter();
    expect(s).toMatchObject({ capacite: 18, rangees: 5, placesParRangee: [3, 4, 4, 4, 3] });
    // Coop Démo : Sprinter = véhicules dont l'index n'est pas multiple de 3 → 14 ; dont 1 HS (n°7) → 13 en état
    expect(s.flotte).toEqual({ total: 14, enEtat: 13 });
    const autres = (await autre.get("/api/v2/vehicle-models")).body.find((m: { name: string }) => m.name.startsWith("Sprinter"));
    expect(autres.flotte.total).toBe(4);
  });
});

describe("création et validation", () => {
  it("refuse une destination sans départ", async () => {
    const res = await demo.post("/api/v2/planning-models").send({ nom: TEST_NOM, routes: [{ ligneId: ligne("ATJ"), vehicleModelId: sprinter().id, grille: vide }] });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/au moins un départ/);
  });

  it("refuse une heure en double le même jour", async () => {
    const res = await demo.post("/api/v2/planning-models").send({ nom: TEST_NOM, routes: [{ ligneId: ligne("ATJ"), vehicleModelId: sprinter().id, grille: { ...vide, LUN: ["06:00", "06:00"] } }] });
    expect(res.status).toBe(400);
  });

  it("refuse deux fois la même destination", async () => {
    const r = { ligneId: ligne("ATJ"), vehicleModelId: sprinter().id, grille: { ...vide, LUN: ["06:00"] } };
    expect((await demo.post("/api/v2/planning-models").send({ nom: TEST_NOM, routes: [r, r] })).status).toBe(400);
  });

  it("refuse la ligne d'une autre coopérative", async () => {
    const res = await autre.post("/api/v2/planning-models").send({ nom: TEST_NOM, routes: [{ ligneId: ligne("MOQ"), vehicleModelId: sprinter().id, grille: { ...vide, LUN: ["06:00"] } }] });
    expect(res.status).toBe(400);
  });

  it("crée un modèle multi-destinations, multi-départs", async () => {
    const res = await demo.post("/api/v2/planning-models").send({
      nom: TEST_NOM,
      routes: [
        { ligneId: ligne("ATJ"), vehicleModelId: sprinter().id, grille: { ...vide, LUN: ["14:00", "06:00"], SAM: ["08:00"] } },
        { ligneId: ligne("TMM"), vehicleModelId: hiace().id, grille: { ...vide, MER: ["17:00"] } },
      ],
    });
    expect(res.status).toBe(201);
    expect(res.body.departsParSemaine).toBe(4);
    expect(res.body.placesParSemaine).toBe(3 * 18 + 14);
    const atb = res.body.routes.find((r: { ligne: { destination: { code: string } } }) => r.ligne.destination.code === "ATJ");
    expect(atb.grille.LUN).toEqual(["06:00", "14:00"]); // triées
  });

  it("isolation : l'autre coopérative ne voit pas le modèle", async () => {
    const list = (await autre.get("/api/v2/planning-models")).body as { nom: string; id: string }[];
    expect(list.find((m) => m.nom === TEST_NOM)).toBeUndefined();
    const mine = (await demo.get("/api/v2/planning-models")).body.find((m: { nom: string }) => m.nom === TEST_NOM);
    expect((await autre.get(`/api/v2/planning-models/${mine.id}`)).status).toBe(404);
    expect((await autre.post(`/api/v2/planning-models/${mine.id}/apply`).send({ month: MONTH })).status).toBe(404);
  });
});

describe("application à un mois", () => {
  it("aperçu, confirmation, puis doublons ignorés", async () => {
    const m = (await demo.get("/api/v2/planning-models")).body.find((x: { nom: string }) => x.nom === TEST_NOM);
    // Mars 2031 : 5 lundis ×2 + 5 samedis ×1 (ATB) + 4 mercredis ×1 (TMM) = 19
    const preview = await demo.post(`/api/v2/planning-models/${m.id}/apply`).send({ month: MONTH });
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ aCreer: 19, dejaPlanifies: 0, confirme: false, placesOffertes: 15 * 18 + 4 * 14 });
    expect(await prisma.planningDeparture.count({ where: { date: { gte: FROM, lte: TO } } })).toBe(0);

    const done = await demo.post(`/api/v2/planning-models/${m.id}/apply`).send({ month: MONTH, confirm: true });
    expect(done.status).toBe(201);
    expect(done.body.crees).toBe(19);

    const lundi = (await demo.get("/api/planning/day?date=2031-03-03")).body as { heure: string; planningModelId?: string }[];
    expect(lundi.map((d) => d.heure).sort()).toEqual(["06:00", "14:00"]);

    const again = await demo.post(`/api/v2/planning-models/${m.id}/apply`).send({ month: MONTH });
    expect(again.body).toMatchObject({ aCreer: 0, dejaPlanifies: 19 });
  });

  it("alerte quand le besoin dépasse la flotte du modèle de véhicule", async () => {
    const heures = Array.from({ length: 6 }, (_, i) => `0${i + 4}:00`.slice(-5)); // 6 départs Hiace le lundi
    const res = await demo.put(`/api/v2/planning-models/${(await demo.get("/api/v2/planning-models")).body.find((x: { nom: string }) => x.nom === TEST_NOM).id}`).send({
      nom: TEST_NOM,
      routes: [{ ligneId: ligne("WVK"), vehicleModelId: hiace().id, grille: { ...vide, LUN: heures } }],
    });
    expect(res.status).toBe(200);
    const preview = await demo.post(`/api/v2/planning-models/${res.body.id}/apply`).send({ month: MONTH });
    // Hiace en état dans la Coop Démo : 6 véhicules dont 1 en maintenance (n°12) → 5 < 6
    expect(preview.body.alertes.length).toBe(5);
    expect(preview.body.alertes[0]).toMatchObject({ besoin: 6, enEtat: 5 });
  });

  it("refuse d'appliquer un modèle inactif", async () => {
    const m = (await demo.get("/api/v2/planning-models")).body.find((x: { nom: string }) => x.nom === TEST_NOM);
    await demo.put(`/api/v2/planning-models/${m.id}`).send({ nom: TEST_NOM, actif: false, routes: [{ ligneId: ligne("WVK"), vehicleModelId: hiace().id, grille: { ...vide, LUN: ["06:00"] } }] });
    expect((await demo.post(`/api/v2/planning-models/${m.id}/apply`).send({ month: MONTH })).status).toBe(409);
  });
});
