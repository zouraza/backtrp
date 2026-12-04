/**
 * Tests : gestion du matériel — gestion réservée au super admin, périmètre de chaque profil (coopérative,
 * partenaire, organisation), commande d'un partenaire, commande créée par une demande de service de la
 * coopérative, livraison par numéro de série, mouvements et stock. Base de démo + add-demo-grv-services.ts.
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
let admin: Agent, demo: Agent, autre: Agent, aro: Agent, jovena: Agent, gare: Agent;
let demoId: string, aroPv: string, jovenaPv: string | null, tpe: string, rouleau: string, opTablette: { id: string; articleMaterielId: string | null };
const demandes: string[] = [];

beforeAll(async () => {
  admin = await login("admin", "admin1234");
  demo = await login("coop.demo", "demo1234");
  autre = await login("coop.autre", "autre1234");
  aro = await login("aro", "aro1234");
  jovena = await login("jovena", "jovena1234");
  gare = await login("gare.grv", "gare1234");
  demoId = (await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } })).id;
  aroPv = (await prisma.pointVente.findFirstOrThrow({ where: { partenaire: { code: "ARO" } } })).id;
  jovenaPv = (await prisma.pointVente.findFirst({ where: { partenaire: { code: "JOVENA" } } }))?.id ?? null;
  opTablette = await prisma.operationService.findFirstOrThrow({ where: { code: "TABLETTE", partenaire: { code: "GRV_SERVICES" } }, select: { id: true, articleMaterielId: true } });
});

afterAll(async () => {
  await prisma.operationService.update({ where: { id: opTablette.id }, data: { articleMaterielId: opTablette.articleMaterielId } });
  const arts = (await prisma.articleMateriel.findMany({ where: { reference: { startsWith: "ZZ" } }, select: { id: true } })).map((a) => a.id);
  await prisma.mouvementMateriel.deleteMany({ where: { articleId: { in: arts } } });
  await prisma.commandeMateriel.deleteMany({ where: { lignes: { some: { articleId: { in: arts } } } } });
  await prisma.materiel.deleteMany({ where: { articleId: { in: arts } } });
  await prisma.articleMateriel.deleteMany({ where: { id: { in: arts } } });
  await prisma.demandeService.deleteMany({ where: { id: { in: demandes } } });
});

describe("gestion du matériel réservée au super admin", () => {
  it("catalogue et entrées en stock", async () => {
    const a = await admin.post("/api/materiel/articles").send({ reference: "zz-tpe", libelle: "TPE de test", categorie: "TPE", prixVente: 300000, prixAchat: 200000, seuilAlerte: 1 });
    expect(a.status).toBe(201);
    tpe = a.body.id;
    rouleau = (await admin.post("/api/materiel/articles").send({ reference: "ZZ-ROUL", libelle: "Rouleau de test", categorie: "ACCESSOIRE", suiviSerie: false, prixVente: 2000 })).body.id;
    expect((await admin.post("/api/materiel/articles").send({ reference: "ZZ-TPE", libelle: "Doublon", categorie: "TPE" })).status).toBe(409);
    expect((await admin.post("/api/materiel/entrees").send({ articleId: tpe, numerosSerie: ["zzsn-001", "zzsn-002", "zzsn-003"], reference: "BL-ZZ1" })).body.recus).toBe(3);
    expect((await admin.post("/api/materiel/entrees").send({ articleId: tpe, numerosSerie: ["ZZSN-003"] })).status).toBe(409);
    expect((await admin.post("/api/materiel/entrees").send({ articleId: rouleau, quantite: 10 })).body.recus).toBe(10);
    const cat = (await admin.get("/api/materiel/articles")).body.find((x: { id: string }) => x.id === tpe);
    expect(cat).toMatchObject({ disponible: 3, alerte: false });
  });

  it("les autres profils ne gèrent pas le stock", async () => {
    for (const a of [demo, aro, gare]) {
      expect((await a.post("/api/materiel/entrees").send({ articleId: tpe, numerosSerie: ["ZZSN-PIRATE"] })).status).toBe(403);
      expect((await a.get("/api/materiel/tableau-de-bord")).status).toBe(403);
      expect((await a.get("/api/materiel/mouvements")).status).toBe(403);
      expect((await a.post("/api/materiel/articles").send({ reference: "ZZ-X", libelle: "X", categorie: "TPE" })).status).toBe(403);
    }
    // catalogue en lecture, sans prix d'achat
    const vue = (await aro.get("/api/materiel/articles")).body.find((x: { id: string }) => x.id === tpe);
    expect(vue).not.toHaveProperty("prixAchat");
  });
});

describe("commandes et parc", () => {
  let cmd: string;
  it("un partenaire commande pour ses points de vente seulement ; la coopérative passe par sa gare", async () => {
    if (jovenaPv) expect((await aro.post("/api/materiel/commandes").send({ destination: { emplacement: "POINT_VENTE_PARTENAIRE", pointVenteId: jovenaPv }, lignes: [{ articleId: tpe, quantite: 1 }] })).status).toBe(400);
    expect((await demo.post("/api/materiel/commandes").send({ destination: { emplacement: "POINT_VENTE_COOP", cooperativeId: demoId }, lignes: [{ articleId: tpe, quantite: 1 }] })).status).toBe(403);
    const c = await aro.post("/api/materiel/commandes").send({ destination: { emplacement: "POINT_VENTE_PARTENAIRE", pointVenteId: aroPv }, lignes: [{ articleId: tpe, quantite: 2 }, { articleId: rouleau, quantite: 4 }] });
    expect(c.status).toBe(201);
    expect(c.body).toMatchObject({ demandeur: "PARTENAIRE", statut: "DEMANDEE", montant: 2 * 300000 + 4 * 2000 });
    cmd = c.body.id;
    expect((await demo.get(`/api/materiel/commandes/${cmd}`)).status).toBe(404);
    expect((await jovena.get(`/api/materiel/commandes/${cmd}`)).status).toBe(404);
    expect((await aro.get("/api/materiel/commandes")).body.items.some((x: { id: string }) => x.id === cmd)).toBe(true);
  });

  it("validation puis livraison par numéro de série : matériel installé chez le partenaire", async () => {
    const c = (await admin.get(`/api/materiel/commandes/${cmd}`)).body;
    expect((await admin.post(`/api/materiel/commandes/${cmd}/livrer`).send({ lignes: [{ ligneId: c.lignes[0].id, materielIds: [] }] })).status).toBe(409); // non validée
    expect((await admin.put(`/api/materiel/commandes/${cmd}/statut`).send({ statut: "VALIDEE" })).status).toBe(200);
    const unites = (await admin.get(`/api/materiel/parc?articleId=${tpe}&statut=EN_STOCK`)).body.items as { id: string }[];
    const lt = c.lignes.find((l: { articleId: string }) => l.articleId === tpe);
    const lr = c.lignes.find((l: { articleId: string }) => l.articleId === rouleau);
    expect((await admin.post(`/api/materiel/commandes/${cmd}/livrer`).send({ lignes: [{ ligneId: lr.id, quantite: 40 }] })).status).toBe(400);
    const l1 = await admin.post(`/api/materiel/commandes/${cmd}/livrer`).send({ lignes: [{ ligneId: lt.id, materielIds: [unites[0].id] }], reference: "BL-ZZ2" });
    expect(l1.body.statut).toBe("VALIDEE"); // livraison partielle
    const l2 = await admin.post(`/api/materiel/commandes/${cmd}/livrer`).send({ lignes: [{ ligneId: lt.id, materielIds: [unites[1].id] }, { ligneId: lr.id, quantite: 4 }] });
    expect(l2.body.statut).toBe("LIVREE");
    const parcAro = (await aro.get("/api/materiel/parc")).body.items as { numeroSerie: string; statut: string; propriete: string }[];
    expect(parcAro.filter((m) => m.numeroSerie.startsWith("ZZSN")).every((m) => m.statut === "INSTALLE" && m.propriete === "PARTENAIRE")).toBe(true);
    expect(parcAro.filter((m) => m.numeroSerie.startsWith("ZZSN"))).toHaveLength(2);
    expect((await demo.get("/api/materiel/parc?q=ZZSN")).body.total).toBe(0);
    expect((await jovena.get("/api/materiel/parc?q=ZZSN")).body.total).toBe(0);
    const art = (await admin.get("/api/materiel/articles")).body.find((x: { id: string }) => x.id === tpe);
    expect(art).toMatchObject({ disponible: 1, alerte: true }); // seuil 1 atteint
    expect((await admin.get("/api/materiel/articles")).body.find((x: { id: string }) => x.id === rouleau).disponible).toBe(6);
  });

  it("demande de service de la coopérative : commande créée, validée avec la demande, livrée au point de vente", async () => {
    await prisma.operationService.update({ where: { id: opTablette.id }, data: { articleMaterielId: tpe } });
    const d = await demo.post("/api/services/demandes").send({ operationId: opTablette.id, refId: demoId });
    expect(d.status).toBe(201);
    demandes.push(d.body.id);
    const c = await prisma.commandeMateriel.findUniqueOrThrow({ where: { demandeServiceId: d.body.id }, include: { lignes: true } });
    expect(c).toMatchObject({ demandeur: "COOPERATIVE", cooperativeId: demoId, statut: "DEMANDEE", emplacement: "POINT_VENTE_COOP" });
    expect((await demo.get(`/api/materiel/commandes/${c.id}`)).status).toBe(200);
    expect((await autre.get(`/api/materiel/commandes/${c.id}`)).status).toBe(404);
    expect((await demo.post(`/api/materiel/commandes/${c.id}/annuler`)).status).toBe(403);
    expect((await gare.put(`/api/services/demandes/${d.body.id}/traitement`).field("statut", "VALIDEE")).status).toBe(200);
    expect((await prisma.commandeMateriel.findUniqueOrThrow({ where: { id: c.id } })).statut).toBe("VALIDEE");
    const u = (await admin.get(`/api/materiel/parc?articleId=${tpe}&statut=EN_STOCK`)).body.items[0];
    expect((await admin.post(`/api/materiel/commandes/${c.id}/livrer`).send({ lignes: [{ ligneId: c.lignes[0].id, materielIds: [u.id] }] })).body.statut).toBe("LIVREE");
    const parc = (await demo.get("/api/materiel/parc?q=ZZSN")).body.items;
    expect(parc).toHaveLength(1);
    expect(parc[0]).toMatchObject({ emplacement: "POINT_VENTE_COOP", propriete: "COOPERATIVE" });
    expect((await autre.get("/api/materiel/parc?q=ZZSN")).body.total).toBe(0);
    expect(JSON.stringify((await demo.get(`/api/services/demandes/${d.body.id}`)).body.etapes)).toContain("Matériel livré");
  });

  it("mouvements d'une unité et sortie de consommables", async () => {
    const m = (await admin.get("/api/materiel/parc?q=ZZSN&emplacement=POINT_VENTE_COOP")).body.items[0];
    expect((await admin.post(`/api/materiel/parc/${m.id}/mouvements`).send({ type: "REBUT" })).status).toBe(400);
    expect((await admin.post(`/api/materiel/parc/${m.id}/mouvements`).send({ type: "REPARATION", motif: "Écran fissuré" })).body.statut).toBe("EN_REPARATION");
    const r = await admin.post(`/api/materiel/parc/${m.id}/mouvements`).send({ type: "RETOUR" });
    expect(r.body).toMatchObject({ statut: "EN_STOCK", emplacement: "STOCK", cooperativeId: null });
    expect((await demo.get("/api/materiel/parc?q=ZZSN")).body.total).toBe(0);
    const h = (await admin.get(`/api/materiel/parc/${m.id}`)).body.mouvements.map((x: { type: string }) => x.type);
    expect(h).toEqual(expect.arrayContaining(["ENTREE", "INSTALLATION", "REPARATION", "RETOUR"]));
    expect((await admin.post("/api/materiel/sorties").send({ articleId: rouleau, quantite: 99, motif: "Usage interne" })).status).toBe(409);
    expect((await admin.post("/api/materiel/sorties").send({ articleId: rouleau, quantite: 2, motif: "Usage interne" })).status).toBe(201);
    const tb = (await admin.get("/api/materiel/tableau-de-bord")).body;
    expect(tb.parc.EN_STOCK).toBeGreaterThanOrEqual(1);
  });
});
