/**
 * Tests : champs de formulaire liés à la base (personne, véhicule… de la coopérative) et pièces liées au dossier
 * de l'objet (dernière version du document, visible du partenaire sans nouvelle demande). Isolation entre coopératives.
 * Base de démo + add-demo-services-v2.ts + add-demo-grv-services.ts. Écritures nettoyées.
 */
import "dotenv/config";
import { writeFileSync, unlinkSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import { prisma } from "./db.js";
import { UPLOAD_DIR } from "./uploads.js";

const app = createApp();
async function login(username: string, password: string) {
  const agent = request.agent(app);
  expect((await agent.post("/api/auth/login").send({ username, password })).status).toBe(200);
  return agent;
}
type Agent = Awaited<ReturnType<typeof login>>;
let admin: Agent, demo: Agent, autre: Agent, gare: Agent;
let demoId: string, vehiculeId: string, chauffeurDemo: string, chauffeurAutre: string, opId: string, formulaireId: string, pieceDoc: string, pieceForm: string;
const fichiers: string[] = [];
const versions: string[] = [];
let demandeId = "";

function fichierTest(contenu: string) {
  const nom = `${Date.now()}-${randomBytes(12).toString("hex")}.pdf`;
  writeFileSync(path.join(UPLOAD_DIR, nom), contenu);
  fichiers.push(nom);
  return nom;
}

beforeAll(async () => {
  admin = await login("admin", "admin1234");
  demo = await login("coop.demo", "demo1234");
  autre = await login("coop.autre", "autre1234");
  gare = await login("gare.grv", "gare1234");
  demoId = (await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } })).id;
  vehiculeId = (await prisma.vehicule.findFirstOrThrow({ where: { cooperativeId: demoId }, orderBy: { numero: "desc" } })).id;
  chauffeurDemo = (await prisma.chauffeur.findFirstOrThrow({ where: { cooperativeId: demoId } })).id;
  chauffeurAutre = (await prisma.chauffeur.findFirstOrThrow({ where: { cooperative: { name: "Coop Autre" } } })).id;
  const grv = await prisma.partenaire.findUniqueOrThrow({ where: { code: "GRV_SERVICES" } });
  const accord = await prisma.accordDistribution.findFirstOrThrow({ where: { partenaireId: grv.id } });
  const carteGrise = await prisma.typeDocument.findUniqueOrThrow({ where: { code: "CARTE_GRISE" } });
  // Formulaire avec un champ « élément de la base » (chauffeur de la coopérative)
  const f = await admin.post(`/api/services/partenaires/${grv.id}/formulaires`).send({ code: "ZZ-AFFECT", titre: "Affectation de test", champs: [{ cle: "chauffeur", libelle: "Chauffeur affecté", type: "REFERENCE", reference: "CHAUFFEUR", obligatoire: true }] });
  expect(f.status).toBe(201);
  formulaireId = f.body.id;
  const op = await admin.post(`/api/services/partenaires/${grv.id}/operations`).send({ code: "ZZ-DOSSIER", libelle: "Opération de test (dossier)", type: "DEMANDE", typeDemande: "Test", cible: "VEHICULE", gratuit: true, prix: 0, periodicite: "UNIQUE", piecesRequises: [], modesPaiement: ["EN_LIGNE"], actif: true, accordId: accord.id, comCpp: 0, comCoop: 0, comIntermediaire: 0 });
  expect(op.status).toBe(201);
  opId = op.body.id;
  const pcs = await admin.put(`/api/services/operations/${opId}/pieces`).send({ pieces: [
    { libelle: "Carte grise", type: "DOCUMENT", typeDocumentId: carteGrise.id, obligatoire: true },
    { libelle: "Affectation", type: "FORMULAIRE", formulaireId, obligatoire: true },
  ] });
  expect(pcs.status).toBe(200);
  pieceDoc = pcs.body.find((p: { type: string }) => p.type === "DOCUMENT").id;
  pieceForm = pcs.body.find((p: { type: string }) => p.type === "FORMULAIRE").id;
  // Carte grise du véhicule : nouvelle version avec fichier
  const max = (await prisma.documentVersion.findFirst({ where: { vehiculeId, type: "CARTE_GRISE" }, orderBy: { version: "desc" } }))?.version ?? 0;
  versions.push((await prisma.documentVersion.create({ data: { vehiculeId, type: "CARTE_GRISE", version: max + 1, numero: "ZZ-CG-1", fichier: fichierTest("%PDF-1.4 version A") } })).id);
});

afterAll(async () => {
  if (demandeId) await prisma.demandeService.deleteMany({ where: { id: demandeId } });
  if (opId) await prisma.operationService.deleteMany({ where: { id: opId } });
  if (formulaireId) await prisma.formulairePartenaire.deleteMany({ where: { id: formulaireId } });
  await prisma.documentVersion.deleteMany({ where: { id: { in: versions } } });
  for (const f of fichiers) try { unlinkSync(path.join(UPLOAD_DIR, f)); } catch { /* déjà supprimé */ }
});

describe("champs liés à la base", () => {
  it("la coopérative voit ses propres éléments (chauffeurs, véhicules, organisations)", async () => {
    const ch = (await demo.get("/api/services/references?type=CHAUFFEUR")).body as { id: string }[];
    expect(ch.some((c) => c.id === chauffeurDemo)).toBe(true);
    expect(ch.some((c) => c.id === chauffeurAutre)).toBe(false);
    expect(((await demo.get("/api/services/references?type=ORGANISATION")).body as { libelle: string }[]).map((o) => o.libelle)).toContain("Gare routière d'Amoronankona");
    expect((await gare.get("/api/services/references?type=CHAUFFEUR")).status).toBe(403);
    expect((await admin.post(`/api/services/partenaires/${(await prisma.formulairePartenaire.findUniqueOrThrow({ where: { id: formulaireId } })).partenaireId}/formulaires`).send({ code: "ZZ-KO", titre: "Sans élément", champs: [{ cle: "x", libelle: "Élément", type: "REFERENCE" }] })).status).toBe(400);
  });
});

describe("pièce liée au dossier de l'objet", () => {
  it("document du dossier proposé ; élément d'une autre coopérative refusé ; demande créée", async () => {
    const dossier = (await demo.get(`/api/services/operations/${opId}/dossier?refId=${vehiculeId}`)).body;
    expect(dossier[pieceDoc]).toMatchObject({ numero: "ZZ-CG-1", disponible: true });
    const refus = await demo.post("/api/services/demandes").send({ operationId: opId, refId: vehiculeId, formulaires: [{ pieceId: pieceForm, valeurs: { chauffeur: "x", chauffeur__id: chauffeurAutre } }] });
    expect(refus.status).toBe(400);
    const d = await demo.post("/api/services/demandes").send({ operationId: opId, refId: vehiculeId, formulaires: [{ pieceId: pieceForm, valeurs: { chauffeur: "nom saisi à la main", chauffeur__id: chauffeurDemo } }] });
    expect(d.status).toBe(201);
    demandeId = d.body.id;
    const rep = await prisma.demandePiece.findFirstOrThrow({ where: { demandeId, pieceId: pieceForm } });
    const ch = await prisma.chauffeur.findUniqueOrThrow({ where: { id: chauffeurDemo } });
    expect((rep.valeurs as Record<string, string>).chauffeur).toBe([ch.nom, ch.prenom].filter(Boolean).join(" ")); // libellé recalculé
    expect((rep.valeurs as Record<string, string>).chauffeur__id).toBe(chauffeurDemo);
  });

  it("lien au dossier : le partenaire voit toujours la dernière version, sans nouvelle demande", async () => {
    expect((await demo.post(`/api/services/demandes/${demandeId}/pieces/${pieceDoc}/dossier`)).status).toBe(201);
    const v1 = (await gare.get(`/api/services/demandes/${demandeId}`)).body.pieces.find((l: { piece: { id: string } }) => l.piece.id === pieceDoc);
    expect(v1.complete).toBe(true);
    expect(v1.fournie.document.numero).toBe("ZZ-CG-1");
    const url = v1.fournie.document.url as string;
    expect(String((await gare.get(url)).body)).toContain("version A");
    // la coopérative met à jour la carte grise dans le dossier du véhicule
    const max = (await prisma.documentVersion.findFirst({ where: { vehiculeId, type: "CARTE_GRISE" }, orderBy: { version: "desc" } }))!.version;
    versions.push((await prisma.documentVersion.create({ data: { vehiculeId, type: "CARTE_GRISE", version: max + 1, numero: "ZZ-CG-2", fichier: fichierTest("%PDF-1.4 version B") } })).id);
    const v2 = (await gare.get(`/api/services/demandes/${demandeId}`)).body.pieces.find((l: { piece: { id: string } }) => l.piece.id === pieceDoc);
    expect(v2.fournie.document.numero).toBe("ZZ-CG-2");
    expect(String((await gare.get(url)).body)).toContain("version B");
    expect((await demo.get(url)).status).toBe(200);
    expect((await autre.get(url)).status).toBe(404);
    expect(await prisma.demandeService.count({ where: { operationId: opId } })).toBe(1);
  });
});
