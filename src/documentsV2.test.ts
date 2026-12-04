/**
 * Tests : Gestion des documents V2 — conformité par profil, documents propres, isolation.
 * Base de démo requise (… + add-demo-documents-v2.ts). Écritures nettoyées.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import { prisma } from "./db.js";
import { etatDocument } from "./routes/documentsV2.js";

const app = createApp();
async function login(username: string, password: string) {
  const agent = request.agent(app);
  expect((await agent.post("/api/auth/login").send({ username, password })).status).toBe(200);
  return agent;
}
type Agent = Awaited<ReturnType<typeof login>>;
let admin: Agent, demo: Agent, autre: Agent, jovena: Agent, cct: Agent, gare: Agent;
let coopId: string, autreId: string, gareId: string;
const crees: string[] = [];
const PDF = Buffer.from("%PDF-1.4\n%%EOF\n");

beforeAll(async () => {
  admin = await login("admin", "admin1234");
  demo = await login("coop.demo", "demo1234");
  autre = await login("coop.autre", "autre1234");
  jovena = await login("jovena", "jovena1234");
  cct = await login("cct.ambohimanambola", "cct1234");
  gare = await login("gare.grv", "gare1234");
  coopId = (await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } })).id;
  autreId = (await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Autre" } })).id;
  gareId = (await prisma.organisation.findUniqueOrThrow({ where: { nom: "Gare routière d'Amoronankona" } })).id;
});

afterAll(async () => {
  await prisma.documentEntite.deleteMany({ where: { id: { in: crees } } });
});

describe("état d'un document", () => {
  it("manquant, expiré, expire bientôt, valide, sans date", () => {
    const now = new Date("2027-01-01T00:00:00Z");
    expect(etatDocument(null, false, 30, now).etat).toBe("MANQUANT");
    expect(etatDocument(new Date("2026-12-31T00:00:00Z"), true, 30, now).etat).toBe("EXPIRE");
    expect(etatDocument(new Date("2027-01-20T00:00:00Z"), true, 30, now).etat).toBe("EXPIRE_BIENTOT");
    expect(etatDocument(new Date("2027-03-01T00:00:00Z"), true, 30, now).etat).toBe("OK");
    expect(etatDocument(null, true, 30, now).etat).toBe("OK");
  });
});

describe("conformité par profil", () => {
  it("coopérative : uniquement ses véhicules, personnes et elle-même", async () => {
    const r = await demo.get("/api/documents-v2/conformite?taille=100");
    expect(r.status).toBe(200);
    expect(r.body.profil).toBe("COOPERATIVE");
    expect(r.body.items.every((i: { cooperative: { id: string } }) => i.cooperative.id === coopId)).toBe(true);
    // ?cooperativeId ignoré hors admin
    const x = await demo.get(`/api/documents-v2/conformite?cooperativeId=${autreId}&taille=100`);
    expect(x.body.items.every((i: { cooperative: { id: string } }) => i.cooperative.id === coopId)).toBe(true);
    const alertes = await demo.get("/api/documents-v2/conformite?etat=ALERTES&taille=100");
    expect(alertes.body.items.every((i: { etat: string }) => i.etat !== "OK")).toBe(true);
    const ech = await demo.get("/api/documents-v2/conformite?jours=90&taille=100");
    expect(ech.body.items.every((i: { jours: number | null }) => i.jours !== null && i.jours <= 90)).toBe(true);
  });

  it("gare : papiers exigés au départ des seules coopératives rattachées, sans fichiers", async () => {
    const rattachees = (await prisma.rattachement.findMany({ where: { organisationId: gareId } })).map((r) => r.cooperativeId);
    const r = await gare.get("/api/documents-v2/conformite?taille=100");
    expect(r.status).toBe(200);
    expect(r.body.profil).toBe("GARE");
    expect(r.body.items.every((i: { cooperative: { id: string }; titulaireType: string; type: { exigeAuDepart: boolean }; fichier: string | null }) => rattachees.includes(i.cooperative.id) && i.titulaireType === "VEHICULE" && i.type.exigeAuDepart && i.fichier === null)).toBe(true);
  });

  it("partenaire : documents qu'il délivre, chez ses adhérents uniquement", async () => {
    const r = await cct.get("/api/documents-v2/conformite?taille=100");
    expect(r.status).toBe(200);
    expect(r.body.profil).toBe("PARTENAIRE");
    const cctId = (await prisma.partenaire.findUniqueOrThrow({ where: { code: "CCT_AMBOHIMANAMBOLA" } })).id;
    const adherentes = (await prisma.adhesionService.findMany({ where: { partenaireId: cctId, statut: "ACTIVE" } })).map((a) => a.cooperativeId);
    expect(r.body.items.every((i: { cooperative: { id: string }; type: { code: string } }) => adherentes.includes(i.cooperative.id) && i.type.code === "VISITE_TECHNIQUE")).toBe(true);
  });

  it("admin : synthèse globale et vue d'une coopérative", async () => {
    expect((await demo.get("/api/documents-v2/synthese")).status).toBe(403);
    const s = await admin.get("/api/documents-v2/synthese");
    expect(s.status).toBe(200);
    expect(s.body.cooperatives.length).toBeGreaterThan(0);
    expect(s.body.entites.some((e: { type: string }) => e.type === "ORGANISATION")).toBe(true);
    expect((await admin.get("/api/documents-v2/conformite")).status).toBe(400);
    expect((await admin.get(`/api/documents-v2/conformite?cooperativeId=${autreId}`)).body.profil).toBe("COOPERATIVE");
  });
});

describe("documents propres", () => {
  it("types applicables selon le type d'organisation et la catégorie du partenaire", async () => {
    const g = await gare.get("/api/documents-v2/mes-documents");
    expect(g.status).toBe(200);
    const codes = g.body.attendus.map((a: { type: { code: string } }) => a.type.code);
    expect(codes).toContain("AUTORISATION_EXPLOITATION_GARE");
    expect(codes).not.toContain("STATUTS_COLLECTIF");
    const j = await jovena.get("/api/documents-v2/mes-documents");
    const cj = j.body.attendus.map((a: { type: { code: string } }) => a.type.code);
    expect(cj).toContain("NIF_STAT_PARTENAIRE");
    expect(cj).not.toContain("AGREMENT_ASSUREUR"); // réservé aux assureurs
  });

  it("dépôt d'une version, accès au fichier réservé au titulaire", async () => {
    const t = await prisma.typeDocument.findUniqueOrThrow({ where: { code: "STATUTS_COOPERATIVE" } });
    expect((await demo.post("/api/documents-v2/mes-documents").field("typeDocumentId", t.id)).status).toBe(400); // fichier manquant
    const gareType = await prisma.typeDocument.findUniqueOrThrow({ where: { code: "AUTORISATION_EXPLOITATION_GARE" } });
    expect((await demo.post("/api/documents-v2/mes-documents").field("typeDocumentId", gareType.id).attach("fichier", PDF, { filename: "x.pdf", contentType: "application/pdf" })).status).toBe(400);
    const r = await demo.post("/api/documents-v2/mes-documents").field("typeDocumentId", t.id).field("numero", "ZZTEST").attach("fichier", PDF, { filename: "statuts.pdf", contentType: "application/pdf" });
    expect(r.status).toBe(201);
    crees.push(r.body.id);
    expect(r.body.titulaireId).toBe(coopId);
    expect((await demo.get(`/api/documents-v2/fichiers/${r.body.fichier}`)).status).toBe(200);
    expect((await autre.get(`/api/documents-v2/fichiers/${r.body.fichier}`)).status).toBe(404);
    expect((await gare.get(`/api/documents-v2/fichiers/${r.body.fichier}`)).status).toBe(404);
    expect((await admin.get(`/api/documents-v2/fichiers/${r.body.fichier}`)).status).toBe(200);
    // l'autre coopérative ne voit pas ce document
    const a = await autre.get("/api/documents-v2/mes-documents");
    expect(JSON.stringify(a.body)).not.toContain("ZZTEST");
  });
});
