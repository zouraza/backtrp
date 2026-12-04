/** Tests Réseau — base de démo requise (seed + prisma/scripts/add-demo-reseau.ts). Nettoie ce qu'il crée. */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import { prisma } from "./db.js";

const app = createApp();
const P = "ZZTEST";

async function login(username: string, password: string) {
  const agent = request.agent(app);
  expect((await agent.post("/api/auth/login").send({ username, password })).status).toBe(200);
  return agent;
}
type Agent = Awaited<ReturnType<typeof login>>;
let admin: Agent;
let demo: Agent;
let autre: Agent;
let city: Record<string, string>;
let arret: Record<string, string>;

async function cleanup() {
  await prisma.ligneReseau.deleteMany({ where: { code: { startsWith: P } } });
  await prisma.arret.deleteMany({ where: { nom: { startsWith: P } } });
  await prisma.city.deleteMany({ where: { name: { startsWith: P } } });
}

beforeAll(async () => {
  await cleanup();
  admin = await login("admin", "admin1234");
  demo = await login("coop.demo", "demo1234");
  autre = await login("coop.autre", "autre1234");
  city = Object.fromEntries(((await demo.get("/api/reseau/villes")).body as { code: string; id: string }[]).map((c) => [c.code, c.id]));
  arret = Object.fromEntries(((await demo.get("/api/reseau/arrets")).body as { nom: string; id: string }[]).map((a) => [a.nom, a.id]));
});
afterAll(cleanup);

describe("villes", () => {
  it("lecture pour tous, écriture réservée à l'admin", async () => {
    expect((await autre.get("/api/reseau/villes")).status).toBe(200);
    expect((await demo.post("/api/reseau/villes").send({ name: `${P} Ville`, code: "ZZA" })).status).toBe(403);
    expect((await admin.post("/api/reseau/villes").send({ name: `${P} Ville`, code: "ZZA", lat: -19, lng: 47 })).status).toBe(201);
  });

  it("code ville sur 3 lettres et GPS valides", async () => {
    expect((await admin.post("/api/reseau/villes").send({ name: `${P} B`, code: "ZZ12" })).status).toBe(400);
    expect((await admin.post("/api/reseau/villes").send({ name: `${P} C`, code: "ZZC", lat: 120, lng: 47 })).status).toBe(400);
  });

  it("refuse de supprimer une ville utilisée", async () => {
    expect((await admin.delete(`/api/reseau/villes/${city.TNR}`)).status).toBe(409);
  });
});

describe("arrêts", () => {
  it("une coopérative crée ses arrêts ; ils restent invisibles aux autres", async () => {
    const res = await demo.post("/api/reseau/arrets").send({ cityId: city.TNR, nom: `${P} Arrêt privé`, lat: -18.9, lng: 47.52 });
    expect(res.status).toBe(201);
    const mine = (await demo.get("/api/reseau/arrets")).body.find((a: { nom: string }) => a.nom === `${P} Arrêt privé`);
    expect(mine).toMatchObject({ commun: false, modifiable: true });
    expect((await autre.get("/api/reseau/arrets")).body.find((a: { nom: string }) => a.nom === `${P} Arrêt privé`)).toBeUndefined();
    expect((await autre.put(`/api/reseau/arrets/${res.body.id}`).send({ cityId: city.TNR, nom: "x", lat: 0, lng: 0 })).status).toBe(404);
  });

  it("un arrêt commun n'est modifiable que par l'admin", async () => {
    const id = arret["Analakely"];
    const res = await demo.put(`/api/reseau/arrets/${id}`).send({ cityId: city.TNR, nom: "Analakely", lat: -18.9, lng: 47.5 });
    expect(res.status).toBe(403);
  });

  it("refuse de supprimer un arrêt desservi", async () => {
    expect((await admin.delete(`/api/reseau/arrets/${arret["Analakely"]}`)).status).toBe(409);
  });

  it("GPS obligatoire", async () => {
    expect((await demo.post("/api/reseau/arrets").send({ cityId: city.TNR, nom: `${P} Sans GPS` })).status).toBe(400);
  });
});

describe("lignes", () => {
  const base = () => ({
    code: `${P}-1`,
    nom: `${P} Ligne test`,
    type: "TAXI_BROUSSE",
    villeDepartId: city.TNR,
    villeArriveeId: city.ATJ,
    zones: [{ nom: "Z1", tarifStandard: 20000, tarifMin: 18000, tarifMax: 25000 }],
    aller: [{ arretId: arret["Gare routière d'Anosibe (Fasan'ny Karana)"], distanceKm: 0 }, { arretId: arret["Gare d'Ambatolampy"], distanceKm: 68, zoneNom: "Z1" }, { arretId: arret["Gare du Nord d'Antsirabe"], distanceKm: 170, zoneNom: "Z1" }],
    retour: [{ arretId: arret["Gare du Sud d'Antsirabe"] }, { arretId: arret["Gare routière d'Ambodivona"], zoneNom: "Z1" }],
  });

  it("liste les lignes de la coopérative uniquement", async () => {
    const lignes = (await demo.get("/api/reseau/lignes")).body as { code: string; aller: unknown[]; retour: unknown[] }[];
    expect(lignes.map((l) => l.code)).toEqual(expect.arrayContaining(["TB-TNR-FNR", "TBE-119", "BUS-ZI"]));
    const tb = lignes.find((l) => l.code === "TB-TNR-FNR")!;
    expect(tb.aller).toHaveLength(6);
    expect(tb.retour).toHaveLength(5);
    expect((await autre.get("/api/reseau/lignes")).body).toHaveLength(0);
  });

  it("crée une ligne avec aller et retour différents", async () => {
    const res = await demo.post("/api/reseau/lignes").send(base());
    expect(res.status).toBe(201);
    expect(res.body.aller.map((a: { arret: { nom: string } }) => a.arret.nom)).toContain("Gare d'Ambatolampy");
    expect(res.body.retour).toHaveLength(2);
    expect(res.body.zones[0]).toMatchObject({ nom: "Z1", tarifStandard: 20000 });
    expect((await autre.get(`/api/reseau/lignes/${res.body.id}`)).status).toBe(404);
    expect((await autre.delete(`/api/reseau/lignes/${res.body.id}`)).status).toBe(404);
  });

  it("refuse un code en double dans la coopérative", async () => {
    expect((await demo.post("/api/reseau/lignes").send(base())).status).toBe(409);
  });

  it("contrôle les extrémités : premier arrêt aller dans la ville de départ", async () => {
    const l = { ...base(), code: `${P}-2`, aller: [...base().aller].reverse().map((a) => ({ ...a, distanceKm: null })) };
    const res = await demo.post("/api/reseau/lignes").send(l);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/premier arrêt/);
  });

  it("contrôle les tarifs : minimum ≤ standard ≤ maximum", async () => {
    const res = await demo.post("/api/reseau/lignes").send({ ...base(), code: `${P}-3`, zones: [{ nom: "Z1", tarifStandard: 30000, tarifMin: 18000, tarifMax: 25000 }] });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/minimum/);
  });

  it("refuse moins de 2 arrêts, une zone inconnue, des distances décroissantes, un type AUTRE sans libellé", async () => {
    expect((await demo.post("/api/reseau/lignes").send({ ...base(), code: `${P}-4`, retour: [base().retour[0]] })).status).toBe(400);
    const zoneInconnue = { ...base(), code: `${P}-5`, retour: [base().retour[0], { ...base().retour[1], zoneNom: "Z9" }] };
    expect((await demo.post("/api/reseau/lignes").send(zoneInconnue)).status).toBe(400);
    const dist = { ...base(), code: `${P}-6`, aller: base().aller.map((a, i) => ({ ...a, distanceKm: [0, 100, 50][i] })) };
    expect((await demo.post("/api/reseau/lignes").send(dist)).status).toBe(400);
    expect((await demo.post("/api/reseau/lignes").send({ ...base(), code: `${P}-7`, type: "AUTRE" })).status).toBe(400);
  });

  it("n'accepte pas l'arrêt privé d'une autre coopérative", async () => {
    const prive = await autre.post("/api/reseau/arrets").send({ cityId: city.TNR, nom: `${P} Arrêt autre`, lat: -18.9, lng: 47.52 });
    const l = { ...base(), code: `${P}-8`, retour: [base().retour[0], { arretId: prive.body.id }] };
    expect((await demo.post("/api/reseau/lignes").send(l)).status).toBe(400);
  });
});
