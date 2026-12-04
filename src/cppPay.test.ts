/**
 * Tests Coopérative V2 + matrice + CPP PAY — base de démo requise
 * (seed + scripts add-demo-reseau.ts et add-demo-cpp-pay.ts). Remet en état ce qu'il modifie.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import { prisma } from "./db.js";
import { exiger } from "./testGarde.js";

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
let autreId: string;
type Ligne = { id: string; code: string; zones: { id: string; nom: string }[]; matrice: unknown[]; venteEnLigne: boolean };
let lignes: Ligne[];
const ligne = (code: string) => lignes.find((l) => l.code === code)!;

async function cleanup() {
  await prisma.modeleVersement.deleteMany({ where: { nom: { startsWith: P } } });
  await prisma.categorieVente.deleteMany({ where: { nom: { startsWith: P } } });
  await prisma.commission.deleteMany({ where: { cooperativeId: exiger(autreId, "autreId") } });
}

beforeAll(async () => {
  admin = await login("admin", "admin1234");
  demo = await login("coop.demo", "demo1234");
  autre = await login("coop.autre", "autre1234");
  autreId = (await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Autre" } })).id;
  await cleanup();
  lignes = (await demo.get("/api/reseau/lignes")).body;
});
afterAll(cleanup);

describe("profil coopérative V2", () => {
  it("renvoie le profil de sa coopérative, avec types de lignes et état de la vente en ligne", async () => {
    const p = (await demo.get("/api/coop-v2/profil")).body;
    expect(p).toMatchObject({ name: "Coop Démo Taxi-Brousse", typesLignes: expect.arrayContaining(["TAXI_BROUSSE", "TAXI_BE"]) });
    expect(p.stats.lignesParType.TAXI_BROUSSE).toBeGreaterThanOrEqual(1);
    expect(p.venteEnLigne).toMatchObject({ active: true, aJour: true });
    expect(p).not.toHaveProperty("idAdelya");
    expect((await autre.get("/api/coop-v2/profil")).body.name).toBe("Coop Autre");
  });

  it("l'admin doit préciser la coopérative", async () => {
    expect((await admin.get("/api/coop-v2/profil")).status).toBe(400);
    expect((await admin.get(`/api/coop-v2/profil?cooperativeId=${autreId}`)).body.name).toBe("Coop Autre");
  });
});

describe("modèles de versement", () => {
  it("contrôle opérateur et jour, un seul modèle par défaut par bénéficiaire", async () => {
    const base = { nom: `${P} A`, beneficiaire: "PROPRIETAIRE", mode: "MOBILE_MONEY", frequence: "HEBDOMADAIRE", jour: 2 };
    expect((await autre.post("/api/coop-v2/versements").send(base)).status).toBe(400); // opérateur manquant
    expect((await autre.post("/api/coop-v2/versements").send({ ...base, operateur: "MVola", jour: 9 })).status).toBe(400);
    expect((await autre.post("/api/coop-v2/versements").send({ ...base, operateur: "MVola", parDefaut: true })).status).toBe(201);
    expect((await autre.post("/api/coop-v2/versements").send({ ...base, nom: `${P} B`, operateur: "Orange Money", parDefaut: true })).status).toBe(201);
    const list = (await autre.get("/api/coop-v2/versements")).body as { nom: string; parDefaut: boolean }[];
    expect(list.filter((v) => v.parDefaut).map((v) => v.nom)).toEqual([`${P} B`]);
    expect((await demo.get("/api/coop-v2/versements")).body.some((v: { nom: string }) => v.nom.startsWith(P))).toBe(false);
  });
});

describe("commissions (super admin)", () => {
  it("seul l'admin définit les commissions", async () => {
    expect((await demo.put("/api/coop-v2/commissions").send({ commissions: [] })).status).toBe(403);
  });

  it("refuse plus de 100 % cumulés sur un canal", async () => {
    const res = await admin.put(`/api/coop-v2/commissions?cooperativeId=${autreId}`).send({
      commissions: [
        { type: "GUICHET", mode: "POURCENTAGE", valeur: 60 },
        { type: "COOPERATIVE", mode: "POURCENTAGE", valeur: 50 },
      ],
    });
    expect(res.status).toBe(400);
  });

  it("enregistre avec canal par défaut et auteur", async () => {
    const res = await admin.put(`/api/coop-v2/commissions?cooperativeId=${autreId}`).send({ commissions: [{ type: "EN_LIGNE", mode: "POURCENTAGE", valeur: 4 }, { type: "REVENDEUR_GARE", mode: "MONTANT_FIXE", valeur: 500 }] });
    expect(res.status).toBe(200);
    expect(res.body.find((c: { type: string }) => c.type === "REVENDEUR_GARE")).toMatchObject({ canal: "GARE", modifiePar: "Administrateur CPP" });
    expect((await autre.get("/api/coop-v2/commissions")).body).toHaveLength(2);
  });
});

describe("vente en ligne de la coopérative", () => {
  it("exige l'acceptation de la version en vigueur des conditions", async () => {
    const cond = (await autre.get("/api/coop-v2/conditions")).body;
    expect((await autre.post("/api/coop-v2/vente-en-ligne").send({ activer: true, accepte: false, version: cond.version })).status).toBe(400);
    expect((await autre.post("/api/coop-v2/vente-en-ligne").send({ activer: true, accepte: true, version: cond.version + 9 })).status).toBe(400);
  });

  it("seul l'admin publie une nouvelle version des conditions", async () => {
    expect((await demo.post("/api/coop-v2/conditions").send({ titre: "x", contenu: "x".repeat(30) })).status).toBe(403);
  });
});

describe("matrice tarifaire", () => {
  it("contient les paires de zones de la ligne", () => {
    expect(ligne("TB-TNR-FNR").matrice.length).toBe(20);
  });

  it("refuse enfant > standard ou standard > haute saison", async () => {
    const l = ligne("TBE-119");
    const res = await demo.put(`/api/reseau/lignes/${l.id}/matrice`).send({ cellules: [{ zoneDepartId: l.zones[0].id, zoneArriveeId: l.zones[0].id, prixEnfant: 700, prixStandard: 600, prixHauteSaison: 800 }] });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/prix enfant/);
  });

  it("refuse une zone d'une autre ligne et la ligne d'une autre coopérative", async () => {
    const l = ligne("TBE-119");
    const other = ligne("BUS-ZI").zones[0].id;
    expect((await demo.put(`/api/reseau/lignes/${l.id}/matrice`).send({ cellules: [{ zoneDepartId: other, zoneArriveeId: other, prixEnfant: 1, prixStandard: 2, prixHauteSaison: 3 }] })).status).toBe(400);
    expect((await autre.put(`/api/reseau/lignes/${l.id}/matrice`).send({ cellules: [] })).status).toBe(404);
  });
});

describe("vente en ligne par ligne et publication CPP PAY", () => {
  it("refuse l'activation d'une ligne sans matrice", async () => {
    const res = await demo.post(`/api/reseau/lignes/${ligne("BUS-ZI").id}/vente-en-ligne`).send({ active: true });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/matrice/);
  });

  it("publie un produit par case avec code et gare de départ", async () => {
    const res = await demo.post(`/api/reseau/lignes/${ligne("TB-TNR-FNR").id}/publier`).send({});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ publies: 20, ignores: [] });
    const p = await prisma.payProduit.findFirstOrThrow({ where: { code: "TB-TNR-FNR-15" }, include: { gareDepart: true } });
    expect(p).toMatchObject({ statut: "PUBLIE", libelle: "Gare routière d'Amoronankona → Gare routière de Fianarantsoa", prixStandard: 45000 });
    expect(p.prixEnfant).toBeLessThanOrEqual(p.prixStandard);
    const retour = await prisma.payProduit.findFirstOrThrow({ where: { code: "TB-TNR-FNR-51" }, include: { gareDepart: true } });
    expect(retour.gareDepart.nom).toBe("Gare routière de Fianarantsoa");
  });

  it("désactiver la vente en ligne retire les produits ; réactiver et republier les remet", async () => {
    const id = ligne("TBE-119").id;
    expect((await demo.post(`/api/reseau/lignes/${id}/vente-en-ligne`).send({ active: false })).status).toBe(200);
    expect(await prisma.payProduit.count({ where: { ligneId: id, statut: "PUBLIE" } })).toBe(0);
    expect((await demo.post(`/api/reseau/lignes/${id}/publier`).send({})).status).toBe(409);
    expect((await demo.post(`/api/reseau/lignes/${id}/vente-en-ligne`).send({ active: true })).status).toBe(200);
    expect((await demo.post(`/api/reseau/lignes/${id}/publier`).send({})).body.publies).toBe(1);
  });
});

describe("catégories de vente et catalogue", () => {
  it("catégories : écriture admin, dates cohérentes", async () => {
    expect((await demo.post("/api/pay/categories").send({ nom: `${P} X`, typePrix: "ENFANT" })).status).toBe(403);
    expect((await admin.post("/api/pay/categories").send({ nom: `${P} Y`, typePrix: "ENFANT", dateDebut: "2027-02-01", dateFin: "2027-01-01" })).status).toBe(400);
  });

  it("catalogue regroupé par gare de départ, prix selon les catégories visibles à la date", async () => {
    const y = new Date().getFullYear();
    const hors = (await demo.get(`/api/pay/catalogue?date=${y}-11-20`)).body;
    const anosibe = hors.catalogues.find((c: { nom: string }) => c.nom.startsWith("Gare routière d'Amoronankona"));
    expect(anosibe.lignes[0].variantes).toHaveLength(4); // Z0 → Z1..Z4
    expect(hors.categories.find((c: { nom: string }) => c.nom.startsWith("Haute saison — fêtes")).visible).toBe(false);
    const fetes = (await demo.get(`/api/pay/catalogue?date=${y}-12-24`)).body;
    const v = fetes.catalogues.find((c: { nom: string }) => c.nom.startsWith("Gare routière d'Amoronankona")).lignes[0].variantes[0];
    expect(v.prixAffiches.map((x: { typePrix: string }) => x.typePrix)).toContain("HAUTE_SAISON");
    expect((await autre.get("/api/pay/catalogue")).body.totaux.produits).toBe(0);
    expect((await admin.get("/api/pay/catalogue")).body.totaux.produits).toBeGreaterThanOrEqual(21);
  });
});

describe("mise à jour partielle du profil", () => {
  it("ne vide pas les champs absents de la requête", async () => {
    const avant = (await autre.get("/api/coop-v2/profil")).body;
    expect((await autre.put("/api/coop-v2/profil").send({ sigle: "CA" })).status).toBe(200);
    const apres = (await autre.get("/api/coop-v2/profil")).body;
    expect(apres).toMatchObject({ sigle: "CA", address: avant.address, phone: avant.phone });
    await autre.put("/api/coop-v2/profil").send({ sigle: avant.sigle ?? "" });
  });
});
