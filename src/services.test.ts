/**
 * Tests Services partenaires — base de démo requise (… + add-demo-services.ts + add-demo-services-v2.ts).
 * Les écritures portent sur Coop Autre, nettoyée après.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import { prisma } from "./db.js";
import { exiger } from "./testGarde.js";
import { commission } from "./routes/services.js";

const app = createApp();
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
async function login(username: string, password: string) {
  const agent = request.agent(app);
  expect((await agent.post("/api/auth/login").send({ username, password })).status).toBe(200);
  return agent;
}
type Agent = Awaited<ReturnType<typeof login>>;
let admin: Agent, demo: Agent, autre: Agent, jovena: Agent, assureur: Agent, gare: Agent, att: Agent;
let autreId: string;
let parts: Record<string, { id: string; piecesAdhesion: { nom: string; obligatoire: boolean }[] }>;
let ops: Record<string, string>;
let cibles: Record<string, { id: string; libelle: string }[]>;
let assuranceAvant: { vehiculeId: string; dateValidite: Date } | null = null;

async function cleanup() {
  const vehs = await prisma.vehicule.findMany({ where: { cooperativeId: autreId }, select: { id: true } });
  await prisma.documentVersion.deleteMany({ where: { vehiculeId: { in: vehs.map((v) => v.id) }, commentaire: { startsWith: "Délivré via la demande" } } });
  await prisma.vehiculeEvent.deleteMany({ where: { vehiculeId: { in: vehs.map((v) => v.id) }, message: { contains: "(demande SRV-" } } });
  if (assuranceAvant) await prisma.documentVehicule.update({ where: { vehiculeId_type: { vehiculeId: assuranceAvant.vehiculeId, type: "ASSURANCE" } }, data: { dateValidite: assuranceAvant.dateValidite, fichierUrl: null } });
  await prisma.demandeService.deleteMany({ where: { cooperativeId: exiger(autreId, "autreId") } });
  await prisma.adhesionService.deleteMany({ where: { cooperativeId: exiger(autreId, "autreId") } });
  await prisma.partenaire.deleteMany({ where: { code: { startsWith: "ZZTEST" } } });
}

beforeAll(async () => {
  admin = await login("admin", "admin1234");
  demo = await login("coop.demo", "demo1234");
  autre = await login("coop.autre", "autre1234");
  jovena = await login("jovena", "jovena1234");
  assureur = await login("assureur", "assur1234");
  gare = await login("gare.grv", "gare1234");
  att = await login("att", "att1234");
  autreId = (await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Autre" } })).id;
  await cleanup();
  const list = (await admin.get("/api/services/partenaires")).body as { id: string; code: string; piecesAdhesion: { nom: string; obligatoire: boolean }[]; operations: { id: string; code: string }[] }[];
  parts = Object.fromEntries(list.map((p) => [p.code, p]));
  ops = Object.fromEntries(list.flatMap((p) => p.operations.map((o) => [`${p.code}/${o.code}`, o.id])));
  cibles = (await autre.get("/api/services/cibles")).body;
});
afterAll(cleanup);

/** Parcours complet : dossier → pièces obligatoires → signature → validation par CPP. */
async function adherer(code: string) {
  const a = (await autre.post("/api/services/adhesions").send({ partenaireId: parts[code].id })).body;
  for (const p of parts[code].piecesAdhesion.filter((x) => x.obligatoire)) {
    expect((await autre.post(`/api/services/adhesions/${a.id}/pieces`).field("nom", p.nom).attach("fichier", PDF, { filename: "p.pdf", contentType: "application/pdf" })).status).toBe(201);
  }
  const s = await autre.post(`/api/services/adhesions/${a.id}/signature`).send({ canal: "SMS", destinataire: "+261 34 00 111 22", accepte: true });
  expect((await autre.post(`/api/services/adhesions/${a.id}/signer`).send({ code: s.body.codeDemo })).status).toBe(200);
  expect((await admin.put(`/api/services/adhesions/${a.id}/decision`).send({ decision: "VALIDER" })).status).toBe(200);
  return a.id as string;
}

/** Inscrit un bénéficiaire comme membre du service (souscription validée). */
async function inscrire(code: string, cible: "VEHICULE" | "CHAUFFEUR" | "COOPERATIVE", refId: string) {
  const adh = await prisma.adhesionService.findUniqueOrThrow({ where: { cooperativeId_partenaireId: { cooperativeId: autreId, partenaireId: parts[code].id } } });
  const op = await prisma.operationService.findFirstOrThrow({ where: { partenaireId: parts[code].id, type: "SOUSCRIPTION", cible } });
  await prisma.membreService.create({ data: { adhesionId: adh.id, operationId: op.id, cible, refId, libelle: "Membre test" } });
}

describe("paramétrage (super admin)", () => {
  it("seul le super admin crée un partenaire ; catégories de services", async () => {
    expect((await demo.post("/api/services/partenaires").send({ code: "ZZTEST_X", nom: "X", categorie: "AUTRE", conditionsGenerales: "x".repeat(30) })).status).toBe(403);
    expect((await admin.post("/api/services/partenaires").send({ code: "ZZTEST_Y", nom: "Y", categorie: "RELAIS", conditionsGenerales: "x".repeat(30) })).status).toBe(400); // ancienne catégorie
    const p = await admin.post("/api/services/partenaires").send({ code: "ZZTEST_P", nom: "Banque test", categorie: "BANQUE", conditionsGenerales: "Conditions générales de test suffisamment longues.", piecesAdhesion: [{ nom: "Statuts", obligatoire: true }] });
    expect(p.status).toBe(201);
    const base = { code: "OP", libelle: "Opération test", type: "SOUSCRIPTION", cible: "VEHICULE", prix: 10000 };
    // déclaration obligatoire : périodique ; déclaration ponctuelle (sinistre, décès…) : acceptée
    expect((await admin.post(`/api/services/partenaires/${p.body.id}/operations`).send({ ...base, type: "DECLARATION", obligatoire: true })).status).toBe(400);
    expect((await admin.post(`/api/services/partenaires/${p.body.id}/operations`).send({ ...base, comCppMode: "MONTANT_FIXE", comCpp: 20000 })).status).toBe(400);
    const permis = (await prisma.typeDocument.findUniqueOrThrow({ where: { code: "PERMIS_CONDUIRE" } })).id;
    expect((await admin.post(`/api/services/partenaires/${p.body.id}/operations`).send({ ...base, typeDocumentId: permis })).status).toBe(400); // document chauffeur sur une opération véhicule
    expect((await admin.post(`/api/services/partenaires/${p.body.id}/operations`).send(base)).status).toBe(201);
  });

  it("calcule les commissions en pourcentage ou montant fixe", () => {
    expect(commission("POURCENTAGE", 3, 450000)).toBe(13500);
    expect(commission("MONTANT_FIXE", 1000, 180000)).toBe(1000);
  });
});

describe("adhésion guidée", () => {
  it("pièces obligatoires avant signature, code, puis validation par le partenaire", async () => {
    const a = (await autre.post("/api/services/adhesions").send({ partenaireId: parts.JOVENA.id })).body;
    expect(a.statut).toBe("BROUILLON");
    // pièce non demandée par le partenaire
    expect((await autre.post(`/api/services/adhesions/${a.id}/pieces`).field("nom", "Pièce inconnue").attach("fichier", PDF, { filename: "x.pdf", contentType: "application/pdf" })).status).toBe(400);
    const sig = { canal: "SMS", destinataire: "+261 34 00 111 22", accepte: true };
    const manq = await autre.post(`/api/services/adhesions/${a.id}/signature`).send(sig);
    expect(manq.status).toBe(400);
    expect(manq.body.error).toMatch(/Pièces à fournir/);
    for (const p of parts.JOVENA.piecesAdhesion) await autre.post(`/api/services/adhesions/${a.id}/pieces`).field("nom", p.nom).attach("fichier", PDF, { filename: "p.pdf", contentType: "application/pdf" });
    expect((await autre.post(`/api/services/adhesions/${a.id}/signature`).send({ ...sig, accepte: false })).status).toBe(400);
    const s = await autre.post(`/api/services/adhesions/${a.id}/signature`).send(sig);
    expect(s.body).toMatchObject({ envoiSimule: true, codeDemo: expect.stringMatching(/^\d{6}$/) });
    const faux = s.body.codeDemo === "000000" ? "111111" : "000000";
    expect((await autre.post(`/api/services/adhesions/${a.id}/signer`).send({ code: faux })).body.error).toMatch(/4 essai/);
    expect((await autre.post(`/api/services/adhesions/${a.id}/signer`).send({ code: s.body.codeDemo })).body.statut).toBe("EN_ATTENTE_VALIDATION");
    // pas de demande tant que le partenaire n'a pas validé
    expect((await autre.post("/api/services/demandes").send({ operationId: ops["JOVENA/RECHARGE"], refId: cibles.VEHICULE[0].id, montant: 1000, modePaiement: "EN_LIGNE" })).status).toBe(409);
    // un autre partenaire ne peut pas valider ; Jovena oui
    expect((await assureur.put(`/api/services/adhesions/${a.id}/decision`).send({ decision: "VALIDER" })).status).toBe(404);
    expect((await jovena.put(`/api/services/adhesions/${a.id}/decision`).send({ decision: "REJETER" })).status).toBe(400); // motif obligatoire
    expect((await jovena.put(`/api/services/adhesions/${a.id}/decision`).send({ decision: "VALIDER" })).body.statut).toBe("ACTIVE");
    const vue = (await jovena.get("/api/services/adhesions")).body as { cooperative: { name: string }; pieces: unknown[]; destinataire: string }[];
    const mienne = vue.find((x) => x.cooperative.name === "Coop Autre")!;
    expect(mienne.pieces).toHaveLength(2);
    expect(mienne.destinataire).not.toContain("111");
  });

  it("le partenaire ne voit que ses adhésions et ses demandes", async () => {
    const adh = (await jovena.get("/api/services/adhesions")).body as { partenaire: { code: string } }[];
    expect(adh.every((x) => x.partenaire.code === "JOVENA")).toBe(true);
    const dem = (await jovena.get("/api/services/demandes")).body as { partenaire: { code: string } }[];
    expect(dem.length).toBeGreaterThan(0);
    expect(dem.every((x) => x.partenaire.code === "JOVENA")).toBe(true);
    expect((await jovena.get("/api/vehicules")).status).toBe(403);
  });
});

describe("demandes, paiement et traitement", () => {
  it("mode de paiement obligatoire pour une opération payante ; caisse de gare", async () => {
    const veh = cibles.VEHICULE[0];
    const base = { operationId: ops["JOVENA/CARTE"], refId: veh.id, piecesFournies: ["Carte grise", "CIN du propriétaire"] };
    expect((await autre.post("/api/services/demandes").send(base)).status).toBe(400);
    expect((await autre.post("/api/services/demandes").send({ ...base, modePaiement: "CAISSE_GARE" })).status).toBe(400); // gare manquante
    const grv = cibles.caisses.find((c) => c.libelle.includes("GRV"))!;
    const d = await autre.post("/api/services/demandes").send({ ...base, modePaiement: "CAISSE_GARE", caisseId: grv.id });
    expect(d.status).toBe(201);
    expect(d.body).toMatchObject({ montant: 10000, comCpp: 200, comCoop: 300, comIntermediaire: 0, netPartenaire: 9500, modePaiement: "CAISSE_GARE" });
    // seule la gare choisie encaisse ; un régulateur n'y a pas accès ; le reversement est réservé à CPP
    expect((await att.put(`/api/services/demandes/${d.body.id}/paiement`).send({ etape: "PAYE", reference: "X" })).status).toBe(404);
    expect((await gare.put(`/api/services/demandes/${d.body.id}/paiement`).send({ etape: "PAYE" })).body.error).toMatch(/reçu de caisse/);
    const p = await gare.put(`/api/services/demandes/${d.body.id}/paiement`).send({ etape: "PAYE", reference: "CAISSE-1" });
    expect(p.body.etapes.at(-1).libelle).toBe("Paiement reçu en caisse GRV (réf. CAISSE-1)");
    expect((await jovena.put(`/api/services/demandes/${d.body.id}/traitement`).field("statut", "VALIDEE").field("confirmation", "Carte émise, n° 7788.")).status).toBe(200);
    expect((await jovena.put(`/api/services/demandes/${d.body.id}/paiement`).send({ etape: "REVERSE" })).status).toBe(403);
    expect((await admin.put(`/api/services/demandes/${d.body.id}/paiement`).send({ etape: "REVERSE" })).body.paiementStatut).toBe("REVERSE");
    const detail = (await autre.get(`/api/services/demandes/${d.body.id}`)).body;
    expect(detail.messages.map((m: { texte: string }) => m.texte)).toContain("Carte émise, n° 7788.");
  });

  it("échanges : la coopérative ne voit pas les notes internes ni leurs pièces jointes", async () => {
    const recharge = { operationId: ops["JOVENA/RECHARGE"], refId: cibles.VEHICULE[1].id, montant: 50000, modePaiement: "EN_LIGNE" };
    const refus = await autre.post("/api/services/demandes").send(recharge);
    expect(refus.status).toBe(409); // pas de demande pour un véhicule non inscrit au service
    expect(refus.body.error).toMatch(/n'est pas inscrit/);
    await inscrire("JOVENA", "VEHICULE", cibles.VEHICULE[1].id);
    const d = await autre.post("/api/services/demandes").send(recharge);
    expect(d.status).toBe(201);
    const msg = await autre.post(`/api/services/demandes/${d.body.id}/messages`).field("texte", "Merci de recharger avant vendredi.").attach("fichiers", PDF, { filename: "bon.pdf", contentType: "application/pdf" });
    expect(msg.status).toBe(201);
    expect((await autre.post(`/api/services/demandes/${d.body.id}/messages`).field("texte", "x").field("interne", "true")).status).toBe(403);
    const note = await jovena.post(`/api/services/demandes/${d.body.id}/messages`).field("texte", "Client à surveiller.").field("interne", "true").attach("fichiers", PDF, { filename: "note.pdf", contentType: "application/pdf" });
    const vueCoop = (await autre.get(`/api/services/demandes/${d.body.id}`)).body.messages as { texte: string }[];
    expect(vueCoop.map((m) => m.texte)).toEqual(["Merci de recharger avant vendredi."]);
    expect((await jovena.get(`/api/services/demandes/${d.body.id}`)).body.messages).toHaveLength(2);
    expect((await jovena.get(`/api/services/fichiers/${msg.body.fichiers[0].fichier}`)).status).toBe(200);
    expect((await autre.get(`/api/services/fichiers/${note.body.fichiers[0].fichier}`)).status).toBe(404);
    expect((await demo.get(`/api/services/fichiers/${msg.body.fichiers[0].fichier}`)).status).toBe(404);
    expect((await assureur.get(`/api/services/demandes/${d.body.id}`)).status).toBe(404);
  });

  it("renouvellement d'assurance : le document délivré remplace la version en vigueur du véhicule", async () => {
    await adherer("ASSURANCE");
    const veh = cibles.VEHICULE[2];
    const avant = await prisma.documentVehicule.findUniqueOrThrow({ where: { vehiculeId_type: { vehiculeId: veh.id, type: "ASSURANCE" } } });
    assuranceAvant = { vehiculeId: veh.id, dateValidite: avant.dateValidite };
    await inscrire("ASSURANCE", "VEHICULE", veh.id);
    const d = await autre.post("/api/services/demandes").send({ operationId: ops["ASSURANCE/RENOUVELLEMENT"], refId: veh.id, piecesFournies: ["Carte grise", "Visite technique"], modePaiement: "EN_LIGNE" });
    expect(d.status).toBe(201);
    await admin.put(`/api/services/demandes/${d.body.id}/paiement`).send({ etape: "PAYE", reference: "CPPPAY-T1" });
    const sansDoc = await assureur.put(`/api/services/demandes/${d.body.id}/traitement`).field("statut", "VALIDEE");
    expect(sansDoc.status).toBe(400);
    expect(sansDoc.body.error).toMatch(/Attestation d'assurance/);
    const ok = await assureur
      .put(`/api/services/demandes/${d.body.id}/traitement`)
      .field("statut", "VALIDEE")
      .field("confirmation", "Attestation 2027 émise.")
      .field("docNumero", "RC-2027-0042")
      .field("docDateDebut", "2027-01-01")
      .field("docDateValidite", "2027-12-31")
      .attach("document", PDF, { filename: "attestation.pdf", contentType: "application/pdf" })
      .attach("justificatifs", PDF, { filename: "quittance.pdf", contentType: "application/pdf" });
    expect(ok.status).toBe(200);
    const apres = await prisma.documentVehicule.findUniqueOrThrow({ where: { vehiculeId_type: { vehiculeId: veh.id, type: "ASSURANCE" } } });
    expect(apres.dateValidite.toISOString().slice(0, 10)).toBe("2027-12-31");
    expect(apres.numero).toBe("RC-2027-0042");
    const detail = (await autre.get(`/api/services/demandes/${d.body.id}`)).body;
    expect(detail.document).toMatchObject({ type: "ASSURANCE", numero: "RC-2027-0042" });
    expect(detail.messages.at(-1).fichiers).toHaveLength(1);
  });
});

describe("documents et suivi", () => {
  it("types de documents avec les partenaires qui les délivrent", async () => {
    const types = (await autre.get("/api/services/types-documents")).body as { code: string; operations: { partenaire: { nom: string } }[] }[];
    const sortie = types.find((t) => t.code === "AUTORISATION_SORTIE")!;
    expect(sortie.operations.map((o) => o.partenaire.nom).sort()).toEqual(["ATT — Agence de Transport Terrestre", "CUA — Commune urbaine d'Antananarivo"]);
    expect(types.find((t) => t.code === "LICENCE_TRANSPORT")!.operations[0].partenaire.nom).toMatch(/ATT/);
    expect((await autre.post("/api/services/types-documents").send({ code: "X", libelle: "X", cible: "VEHICULE" })).status).toBe(403);
  });

  it("documents de la flotte : uniquement les véhicules de la coopérative", async () => {
    const flotte = (await autre.get("/api/services/documents/flotte")).body as { numero: string }[];
    expect(flotte).toHaveLength(5);
    expect(flotte.every((v) => v.numero.endsWith("TBB"))).toBe(true);
  });

  it("déclarations obligatoires attendues, doublon de période refusé", async () => {
    await adherer("CNAPS");
    const periode = new Date().toISOString().slice(0, 7);
    const att0 = (await autre.get(`/api/services/declarations/attendues?periode=${periode}`)).body;
    const base = { operationId: ops["CNAPS/COTISATIONS"], refId: autreId, montant: 90000, modePaiement: "EN_LIGNE" };
    expect((await autre.post("/api/services/demandes").send(base)).status).toBe(400);
    expect((await autre.post("/api/services/demandes").send({ ...base, periode })).body).toMatchObject({ comCpp: 1000, periode });
    expect((await autre.post("/api/services/demandes").send({ ...base, periode })).status).toBe(409);
    expect((await autre.get(`/api/services/declarations/attendues?periode=${periode}`)).body.manquantes).toBe(att0.manquantes - 1);
  });

  it("rapport cohérent (admin) et limité à son service (partenaire)", async () => {
    const r = (await admin.get("/api/services/rapport")).body;
    expect(r.total.montant).toBe(r.total.comCpp + r.total.comCoop + r.total.comIntermediaire + r.total.netPartenaire);
    const rp = (await jovena.get("/api/services/rapport")).body;
    expect(rp.parPartenaire.map((p: { nom: string }) => p.nom)).toEqual(["Jovena — carburant"]);
    expect((await demo.get("/api/services/rapport")).status).toBe(403);
  });
});
