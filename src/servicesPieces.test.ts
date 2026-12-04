/**
 * Tests : pièces paramétrées par opération, formulaires (pré-remplissage, obligatoires, récupération),
 * blocage de la validation sans pièces, accès aux fichiers, cagnotte cashback.
 * Base de démo requise (… + add-demo-jovena.ts). Écritures nettoyées.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import { prisma } from "./db.js";

const app = createApp();
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
async function login(username: string, password: string) {
  const agent = request.agent(app);
  expect((await agent.post("/api/auth/login").send({ username, password })).status).toBe(200);
  return agent;
}
type Agent = Awaited<ReturnType<typeof login>>;
let admin: Agent, demo: Agent, autre: Agent, jovena: Agent, assureur: Agent;
let J: string, opId: string, vehId: string;
const creees: string[] = [];
const mouvements: string[] = [];

beforeAll(async () => {
  admin = await login("admin", "admin1234");
  demo = await login("coop.demo", "demo1234");
  autre = await login("coop.autre", "autre1234");
  jovena = await login("jovena", "jovena1234");
  assureur = await login("assureur", "assur1234");
  J = (await prisma.partenaire.findUniqueOrThrow({ where: { code: "JOVENA" } })).id;
  opId = (await prisma.operationService.findFirstOrThrow({ where: { partenaireId: J, code: "CARTE-ENERGY" } })).id;
  vehId = (await prisma.vehicule.findFirstOrThrow({ where: { numero: "1005 TBA" } })).id;
});

afterAll(async () => {
  const ms = await prisma.membreService.findMany({ where: { operationId: opId, refId: vehId }, select: { id: true } });
  await prisma.cagnotteMouvement.deleteMany({ where: { OR: [{ id: { in: mouvements } }, { membreServiceId: { in: ms.map((m) => m.id) } }] } });
  await prisma.membreService.deleteMany({ where: { id: { in: ms.map((m) => m.id) } } });
  await prisma.demandeService.deleteMany({ where: { id: { in: creees } } });
});

describe("pièces paramétrées et formulaires", () => {
  it("le partenaire paramètre les pièces de ses opérations, pas celles des autres", async () => {
    const pieces = (await jovena.get(`/api/services/operations/${opId}/pieces`)).body;
    expect(pieces.map((p: { type: string }) => p.type)).toEqual(expect.arrayContaining(["DOCUMENT", "MODELE", "FORMULAIRE"]));
    expect(pieces.find((p: { type: string }) => p.type === "MODELE").modeleFichier).toBeTruthy();
    expect((await assureur.put(`/api/services/operations/${opId}/pieces`).send({ pieces: [] })).status).toBe(404);
    expect((await demo.put(`/api/services/operations/${opId}/pieces`).send({ pieces: [] })).status).toBe(403);
    expect((await jovena.put(`/api/services/operations/${opId}/pieces`).send({ pieces: [{ libelle: "Formulaire", type: "FORMULAIRE" }] })).status).toBe(400);
    expect((await jovena.post(`/api/services/partenaires/${J}/formulaires`).send({ code: "X", titre: "Mauvais", champs: [{ cle: "a", libelle: "Choix", type: "CHOIX" }] })).status).toBe(400);
  });

  it("modèle à télécharger accessible ; pré-remplissage depuis la coopérative et le véhicule", async () => {
    const modele = (await demo.get(`/api/services/operations/${opId}/pieces`)).body.find((p: { type: string }) => p.type === "MODELE");
    const f = await demo.get(`/api/services/fichiers/${modele.modeleFichier}`);
    expect(f.status).toBe(200);
    const pre = (await demo.get(`/api/services/operations/${opId}/preremplissage?refId=${vehId}`)).body;
    expect(pre["vehicule.immatriculation"]).toBe("1005 TBA");
    expect(pre["cooperative.nom"]).toBe("Coop Démo Taxi-Brousse");
    expect((await autre.get(`/api/services/operations/${opId}/preremplissage?refId=${vehId}`)).body["vehicule.immatriculation"]).toBeUndefined();
  });

  it("formulaire obligatoire exigé à la demande ; validation bloquée tant que les pièces manquent", async () => {
    const pieces = (await demo.get(`/api/services/operations/${opId}/pieces`)).body as { id: string; type: string; obligatoire: boolean; signatureRequise: boolean; formulaire: { titre: string; champs: { cle: string; type: string; obligatoire: boolean; options?: string[] }[] } | null }[];
    expect((await demo.post("/api/services/demandes").send({ operationId: opId, refId: vehId })).status).toBe(400);
    const remplir = (incomplet = false) =>
      pieces.filter((p) => p.type === "FORMULAIRE" && p.obligatoire).map((p) => ({
        pieceId: p.id,
        valeurs: Object.fromEntries(p.formulaire!.champs.map((c, i) => [c.cle, incomplet && i === 0 ? "" : c.type === "CHOIX" ? c.options![0] : c.type === "NOMBRE" ? 10 : c.type === "DATE" ? "2026-11-21" : c.type === "CASE" ? true : "Valeur test"])),
      }));
    const bad = await demo.post("/api/services/demandes").send({ operationId: opId, refId: vehId, formulaires: remplir(true) });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/obligatoire/);
    const d = await demo.post("/api/services/demandes").send({ operationId: opId, refId: vehId, formulaires: remplir() });
    expect(d.status).toBe(201);
    creees.push(d.body.id);
    const det = (await demo.get(`/api/services/demandes/${d.body.id}`)).body;
    expect(det.piecesManquantes.length).toBeGreaterThan(0);
    const v = await jovena.put(`/api/services/demandes/${d.body.id}/traitement`).field("statut", "VALIDEE");
    expect(v.status).toBe(409);
    expect(v.body.error).toMatch(/Pièces obligatoires manquantes/);
    // la coopérative joint ses fichiers ; une autre coopérative ne le peut pas
    expect((await autre.post(`/api/services/demandes/${d.body.id}/pieces/${pieces[0].id}`).attach("fichier", PDF, { filename: "x.pdf", contentType: "application/pdf" })).status).toBe(404);
    let dernier = "";
    for (const p of pieces.filter((x) => x.obligatoire && (x.type !== "FORMULAIRE" || x.signatureRequise))) {
      const r = await demo.post(`/api/services/demandes/${d.body.id}/pieces/${p.id}`).attach("fichier", PDF, { filename: "p.pdf", contentType: "application/pdf" });
      expect(r.status).toBe(201);
      dernier = r.body.fichier;
    }
    expect((await jovena.get(`/api/services/fichiers/${dernier}`)).status).toBe(200);
    expect((await autre.get(`/api/services/fichiers/${dernier}`)).status).toBe(404);
    expect((await demo.get(`/api/services/demandes/${d.body.id}`)).body.piecesManquantes).toEqual([]);
    expect((await jovena.put(`/api/services/demandes/${d.body.id}/traitement`).field("statut", "VALIDEE")).status).toBe(200);
    // réponses récupérables par le partenaire (gestion documentaire)
    const recus = (await jovena.get(`/api/services/partenaires/${J}/formulaires-recus`)).body as { demande: { id: string }; valeurs: Record<string, unknown> }[];
    expect(recus.some((r) => r.demande.id === d.body.id)).toBe(true);
    expect((await demo.get(`/api/services/partenaires/${J}/formulaires-recus`)).status).toBe(403);
    expect((await assureur.get(`/api/services/partenaires/${J}/formulaires-recus`)).status).toBe(404);
  });
});

describe("cagnotte cashback", () => {
  it("achat en offre : 15 % crédités ; utilisation limitée au solde ; chaque coopérative ne voit que ses cartes", async () => {
    const carte = await prisma.membreService.findFirstOrThrow({ where: { operationId: opId, refId: vehId, actif: true } });
    const offre = await prisma.offrePartenaire.findFirstOrThrow({ where: { partenaireId: J, produits: { has: "LUBRIFIANT" } } });
    const a = await jovena.post(`/api/services/partenaires/${J}/cagnotte/achats`).send({ membreServiceId: carte.id, offreId: offre.id, produit: "LUBRIFIANT", montantAchat: 40000 });
    expect(a.status).toBe(201);
    expect(a.body.montant).toBe(6000);
    mouvements.push(a.body.id);
    expect((await jovena.post(`/api/services/partenaires/${J}/cagnotte/achats`).send({ membreServiceId: carte.id, offreId: offre.id, produit: "LAVE_GLACE", montantAchat: 1000 })).status).toBe(400);
    expect((await jovena.post(`/api/services/partenaires/${J}/cagnotte/utilisations`).send({ membreServiceId: carte.id, montant: 7000 })).status).toBe(409);
    const u = await jovena.post(`/api/services/partenaires/${J}/cagnotte/utilisations`).send({ membreServiceId: carte.id, montant: 2500 });
    expect(u.status).toBe(201);
    mouvements.push(u.body.id);
    const vue = (await demo.get(`/api/services/partenaires/${J}/cagnotte`)).body.find((c: { id: string }) => c.id === carte.id);
    expect(vue.solde).toBe(3500);
    expect((await autre.get(`/api/services/partenaires/${J}/cagnotte`)).body.some((c: { id: string }) => c.id === carte.id)).toBe(false);
    expect((await demo.post(`/api/services/partenaires/${J}/cagnotte/achats`).send({ membreServiceId: carte.id, offreId: offre.id, montantAchat: 1 })).status).toBe(403);
  });

  it("logo du partenaire visible de tous", async () => {
    const p = await prisma.partenaire.findUniqueOrThrow({ where: { code: "JOVENA" } });
    expect(p.logo).toBeTruthy();
    expect((await autre.get(`/api/services/fichiers/${p.logo}`)).status).toBe(200);
    expect((await admin.get(`/api/services/fichiers/${p.logo}`)).headers["content-type"]).toMatch(/image\/png/);
  });
});
