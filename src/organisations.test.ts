/**
 * Tests Organisations (gare, collectif, régulateur), création de coopérative, commissions consolidées
 * et versements avec déductions — base de démo requise (… + add-demo-organisations.ts). Nettoie ce qu'il crée.
 */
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
let admin: Agent, demo: Agent, autre: Agent, gare: Agent, att: Agent;
let org: Record<string, string>;
let demoId: string, autreId: string;

async function cleanup() {
  const coops = await prisma.cooperative.findMany({ where: { name: { startsWith: P } }, select: { id: true } });
  const ids = coops.map((c) => c.id);
  await prisma.rattachement.deleteMany({ where: { cooperativeId: { in: ids } } });
  await prisma.commissionOrganisation.deleteMany({ where: { OR: [{ cooperativeId: { in: ids } }, { libelle: { startsWith: P } }] } });
  await prisma.user.deleteMany({ where: { OR: [{ cooperativeId: { in: ids } }, { username: { startsWith: "zztest" } }] } });
  await prisma.cooperative.deleteMany({ where: { id: { in: ids } } });
  await prisma.organisation.deleteMany({ where: { nom: { startsWith: P } } });
  await prisma.modeleVersement.deleteMany({ where: { nom: { startsWith: P } } });
}

beforeAll(async () => {
  await cleanup();
  admin = await login("admin", "admin1234");
  demo = await login("coop.demo", "demo1234");
  autre = await login("coop.autre", "autre1234");
  gare = await login("gare.grv", "gare1234");
  att = await login("att", "att1234");
  org = Object.fromEntries((await prisma.organisation.findMany()).map((o) => [o.sigle ?? o.nom, o.id]));
  demoId = (await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } })).id;
  autreId = (await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Autre" } })).id;
});
afterAll(cleanup);

describe("organisations", () => {
  it("seul le super admin crée une organisation ; une gare doit être reliée à une gare routière", async () => {
    expect((await demo.post("/api/organisations").send({ nom: `${P} Org`, type: "COLLECTIF" })).status).toBe(403);
    expect((await admin.post("/api/organisations").send({ nom: `${P} Gare`, type: "GARE" })).status).toBe(400);
    expect((await admin.post("/api/organisations").send({ nom: `${P} Collectif`, type: "COLLECTIF" })).status).toBe(201);
  });

  it("l'utilisateur d'une organisation ne voit que la sienne et ses coopératives rattachées", async () => {
    const me = (await gare.get("/api/auth/me")).body.user;
    expect(me).toMatchObject({ role: "ORGANISATION", organisationNom: "Gare routière d'Amoronankona", organisationType: "GARE" });
    const vue = (await gare.get(`/api/organisations/${org.GRV}`)).body;
    // coopératives rattachées à la gare (Coop Démo et celles du référentiel d'Amoronankona), jamais la Coop Autre
    const noms = vue.cooperatives.map((c: { name: string }) => c.name);
    expect(noms).toContain("Coop Démo Taxi-Brousse");
    expect(noms).not.toContain("Coop Autre");
    expect(vue.users).toBeUndefined();
    expect((await gare.get(`/api/organisations/${org.CPCTRV}`)).status).toBe(404);
    expect((await gare.get(`/api/organisations/${org.GRV}/cooperatives/${autreId}`)).status).toBe(404);
    const fiche = (await att.get(`/api/organisations/${org.ATT}/cooperatives/${autreId}`)).body;
    expect(fiche.name).toBe("Coop Autre");
  });

  it("un compte d'organisation n'accède pas aux données internes des coopératives", async () => {
    expect((await gare.get("/api/vehicules")).status).toBe(403);
    expect((await gare.get("/api/coop-v2/profil")).status).toBe(403);
  });

  it("le catalogue d'une gare ne montre que les départs de sa gare", async () => {
    const cat = (await gare.get("/api/pay/catalogue")).body;
    expect(cat.catalogues.map((c: { nom: string }) => c.nom)).toEqual(["Gare routière d'Amoronankona"]);
    expect((await att.get("/api/pay/catalogue")).body.totaux.produits).toBe(21); // ATT : régulateur des deux coopératives, toutes gares
  });
});

describe("commissions des organisations", () => {
  it("la coopérative voit toutes les commissions : gare, collectif et CPP", async () => {
    const list = (await demo.get("/api/coop-v2/commissions/consolidees")).body as { cle: string; source: string; valeur: number; organisation: { sigle: string } | null }[];
    expect(list.find((c) => c.organisation?.sigle === "GRV")).toMatchObject({ source: "ORGANISATION", valeur: 1.3 });
    expect(list.find((c) => c.organisation?.sigle === "CPCTRV")?.valeur).toBe(0.4);
    expect(list.filter((c) => c.source === "CPP")).toHaveLength(5);
    expect(list.some((c) => c.organisation?.sigle === "ATT")).toBe(false); // l'ATT n'a pas fixé de commission
  });

  it("le super admin fixe une commission système spécifique à une coopérative rattachée, pas aux autres", async () => {
    expect((await gare.put(`/api/organisations/${org.GRV}/commissions`).send({ cooperativeId: demoId, commission: { libelle: `${P} x`, mode: "POURCENTAGE", valeur: 2 } })).status).toBe(403); // commissions système : admin CPP uniquement
    expect((await admin.put(`/api/organisations/${org.GRV}/commissions`).send({ cooperativeId: autreId, commission: { libelle: `${P} x`, mode: "POURCENTAGE", valeur: 2 } })).status).toBe(400);
    expect((await admin.put(`/api/organisations/${org.GRV}/commissions`).send({ cooperativeId: demoId, commission: { libelle: `${P} Spécifique`, mode: "POURCENTAGE", valeur: 1.5 } })).status).toBe(200);
    const grv = (await demo.get("/api/coop-v2/commissions/consolidees")).body.find((c: { organisation: { sigle: string } | null }) => c.organisation?.sigle === "GRV");
    expect(grv).toMatchObject({ valeur: 1.5, specifique: true });
    // retour à la valeur par défaut
    expect((await admin.put(`/api/organisations/${org.GRV}/commissions`).send({ cooperativeId: demoId, commission: null })).status).toBe(200);
    expect((await demo.get("/api/coop-v2/commissions/consolidees")).body.find((c: { organisation: { sigle: string } | null }) => c.organisation?.sigle === "GRV").valeur).toBe(1.3);
  });

  it("une organisation ne peut pas modifier la commission d'une autre", async () => {
    expect((await gare.put(`/api/organisations/${org.CPCTRV}/commissions`).send({ commission: null })).status).toBe(403);
    expect((await demo.put(`/api/organisations/${org.GRV}/commissions`).send({ commission: null })).status).toBe(403);
  });

  it("plafond de 100 % toutes sources confondues", async () => {
    const res = await admin.put(`/api/organisations/${org.GRV}/commissions`).send({ commission: { libelle: `${P} Trop`, mode: "POURCENTAGE", valeur: 95 } });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/100 %/);
  });
});

describe("création de coopérative par le super admin", () => {
  it("crée la coopérative, son compte (mot de passe temporaire) et ses rattachements", async () => {
    expect((await demo.post("/api/cooperatives").send({ name: `${P} Coop`, username: "zztest.coop" })).status).toBe(403);
    const res = await admin.post("/api/cooperatives").send({ name: `${P} Coop`, username: "zztest.coop", typesLignes: ["TAXI_BE"], organisationIds: [org.GRV, org.ATT] });
    expect(res.status).toBe(201);
    expect(res.body.motDePasseTemporaire).toMatch(/^[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/);
    const nouvelle = await login("zztest.coop", res.body.motDePasseTemporaire);
    const me = (await nouvelle.get("/api/auth/me")).body.user;
    expect(me).toMatchObject({ role: "COOPERATIVE", mustChangePassword: true });
    const list = (await nouvelle.get("/api/coop-v2/commissions/consolidees")).body as { organisation: { sigle: string } | null }[];
    expect(list.map((c) => c.organisation?.sigle)).toEqual(["GRV"]); // commission par défaut de la gare appliquée d'office
    expect((await gare.get(`/api/organisations/${org.GRV}`)).body.cooperatives.some((c: { name: string }) => c.name === `${P} Coop`)).toBe(true);
  });
});

describe("modèles de versement avec déductions", () => {
  it("refuse une déduction inconnue et simule le net versé", async () => {
    const base = { nom: `${P} Versement`, beneficiaire: "PROPRIETAIRE", mode: "ESPECES", frequence: "JOURNALIER" };
    expect((await demo.post("/api/coop-v2/versements").send({ ...base, deductions: ["ORG:inconnue"] })).status).toBe(400);
    const cles = ["CANAL:COOPERATIVE", `ORG:${org.GRV}`, `ORG:${org.CPCTRV}`];
    const v = await demo.post("/api/coop-v2/versements").send({ ...base, deductions: cles });
    expect(v.status).toBe(201);
    const s = (await demo.post(`/api/coop-v2/versements/${v.body.id}/simulation`).send({ recette: 100000, canal: "GARE" })).body;
    // 5 % coopérative + 1,3 % gare + 0,4 % collectif = 6 700 Ar déduits
    expect(s).toMatchObject({ beneficiaire: "PROPRIETAIRE", totalDeduit: 6700, net: 93300 });
    expect(s.lignes.filter((l: { deduite: boolean }) => !l.deduite).length).toBe(2); // guichet, revendeur non déduits ; réseau CPP : réservations du réseau seulement
    expect((await autre.post(`/api/coop-v2/versements/${v.body.id}/simulation`).send({ recette: 1 })).status).toBe(404);
  });
});
