/**
 * Tests membres (propriétaires, chauffeurs/receveurs, bureau), cartes CPP EPASS, points de vente,
 * commandes à la quantité — base de démo requise (… + add-demo-membres-colis.ts). Écritures sur Coop Autre, nettoyées.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import { prisma } from "./db.js";
import { exiger } from "./testGarde.js";
import { numeroEpass } from "./routes/membres.js";
const app = createApp();
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
async function login(username, password) {
    const agent = request.agent(app);
    expect((await agent.post("/api/auth/login").send({ username, password })).status).toBe(200);
    return agent;
}
let admin, demo, autre, jovena;
let autreId;
const P = "ZZTEST";
async function cleanup() {
    await prisma.demandeService.deleteMany({ where: { cooperativeId: exiger(autreId, "autreId") } });
    await prisma.adhesionService.deleteMany({ where: { cooperativeId: exiger(autreId, "autreId") } });
    await prisma.carteEpass.deleteMany({ where: { cooperativeId: exiger(autreId, "autreId") } });
    await prisma.membreDocument.deleteMany({ where: { cooperativeId: exiger(autreId, "autreId") } });
    await prisma.membreBureau.deleteMany({ where: { cooperativeId: exiger(autreId, "autreId") } });
    await prisma.pointVente.deleteMany({ where: { nom: { startsWith: P } } });
}
beforeAll(async () => {
    admin = await login("admin", "admin1234");
    demo = await login("coop.demo", "demo1234");
    autre = await login("coop.autre", "autre1234");
    jovena = await login("jovena", "jovena1234");
    autreId = (await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Autre" } })).id;
    await cleanup();
});
afterAll(cleanup);
describe("membres", () => {
    it("listes par type avec carte EPASS et alertes de documents ; isolation", async () => {
        const bureau = (await demo.get("/api/membres/bureau")).body;
        expect(bureau).toHaveLength(6);
        expect(bureau.every((m) => m.epass?.numero.startsWith("EP-"))).toBe(true);
        expect(bureau.find((m) => m.fonction === "BAGAGISTE")?.lieu).toBe("Gare routière d'Amoronankona");
        const chauffeurs = (await demo.get("/api/membres/chauffeurs?fonction=RECEVEUR")).body;
        expect(chauffeurs).toHaveLength(2);
        expect((await autre.get("/api/membres/bureau")).body).toHaveLength(0);
        const unId = (await prisma.membreBureau.findFirstOrThrow({ where: { cooperative: { name: "Coop Démo Taxi-Brousse" } } })).id;
        expect((await autre.get(`/api/membres/bureau/${unId}`)).status).toBe(404);
        expect((await autre.get("/api/membres/inconnu")).status).toBe(404);
    });
    it("crée et modifie un membre de bureau ; fiche avec lieu de travail", async () => {
        const lieu = await prisma.arret.findFirstOrThrow({ where: { nom: "Analakely" } });
        expect((await autre.post("/api/membres/bureau").send({ nom: "x", fonction: "CHEF" })).status).toBe(400);
        const m = await autre.post("/api/membres/bureau").send({ nom: "Rabe", prenom: "Hery", fonction: "GUICHETIER", lieuTravailId: lieu.id, dateEntree: "2020-01-01" });
        expect(m.status).toBe(201);
        expect(m.body.nom).toBe("RABE");
        expect((await autre.put(`/api/membres/bureau/${m.body.id}`).send({ fonction: "BAGAGISTE" })).body.fonction).toBe("BAGAGISTE");
        const fiche = (await autre.get(`/api/membres/bureau/${m.body.id}`)).body;
        expect(fiche.rattachement.lieu.nom).toBe("Analakely");
        expect((await autre.get(`/api/membres/bureau/${m.body.id}/planning`)).body.applicable).toBe(false);
    });
    it("documents : type de la bonne cible, date de validité exigée si le type en a une, versions", async () => {
        const m = (await autre.get("/api/membres/bureau")).body[0];
        const permis = (await prisma.typeDocument.findUniqueOrThrow({ where: { code: "PERMIS_CONDUIRE" } })).id;
        const contrat = (await prisma.typeDocument.findUniqueOrThrow({ where: { code: "CONTRAT_TRAVAIL" } })).id;
        expect((await autre.post(`/api/membres/bureau/${m.id}/documents`).field("typeDocumentId", permis)).status).toBe(400);
        const v1 = await autre.post(`/api/membres/bureau/${m.id}/documents`).field("typeDocumentId", contrat).attach("fichier", PDF, { filename: "c.pdf", contentType: "application/pdf" });
        const v2 = await autre.post(`/api/membres/bureau/${m.id}/documents`).field("typeDocumentId", contrat);
        expect([v1.body.version, v2.body.version]).toEqual([1, 2]);
        const docs = (await autre.get(`/api/membres/bureau/${m.id}/documents`)).body;
        expect(docs.attendus.find((a) => a.type.code === "CONTRAT_TRAVAIL").versions).toHaveLength(2);
        expect((await autre.get(`/api/membres-fichiers/${v1.body.fichier}`)).status).toBe(200);
        expect((await demo.get(`/api/membres-fichiers/${v1.body.fichier}`)).status).toBe(404);
        const chauffeur = (await autre.get("/api/membres/chauffeurs")).body[0];
        const certif = (await prisma.typeDocument.findUniqueOrThrow({ where: { code: "CERTIFICAT_MEDICAL" } })).id;
        expect((await autre.post(`/api/membres/chauffeurs/${chauffeur.id}/documents`).field("typeDocumentId", certif)).status).toBe(400); // validité 12 mois : date exigée
    });
    it("statistiques et planning d'un chauffeur actif", async () => {
        const c = (await demo.get("/api/membres/chauffeurs")).body.find((x) => x.indicateur > 0);
        const stats = (await demo.get(`/api/membres/chauffeurs/${c.id}/stats`)).body;
        expect(stats.applicable).toBe(true);
        expect(stats.totaux.departs).toBe(stats.mois.reduce((s, m) => s + m.departs, 0));
        expect((await demo.get(`/api/membres/chauffeurs/${c.id}/planning?periode=passe`)).body.items.length).toBeGreaterThan(0);
    });
});
describe("carte CPP EPASS", () => {
    it("numéro au format EP-XXXX-XXXX-C avec chiffre de contrôle", () => {
        const n = numeroEpass();
        expect(n).toMatch(/^EP-\d{4}-\d{4}-\d$/);
        const d = n.replace(/\D/g, "").split("").map(Number);
        const sum = d.reverse().reduce((s, x, i) => s + (i % 2 ? (x * 2 > 9 ? x * 2 - 9 : x * 2) : x), 0);
        expect(sum % 10).toBe(0);
    });
    it("une carte par titulaire ; suspendre, réactiver, perdue puis remplacée", async () => {
        const veh = (await autre.get("/api/vehicules")).body.items[0];
        // émission directe réservée au super admin (la coopérative commande la carte via les services de sa gare)
        expect((await autre.post("/api/epass").send({ titulaireType: "VEHICULE", titulaireId: veh.id })).status).toBe(403);
        const c = await admin.post("/api/epass").send({ titulaireType: "VEHICULE", titulaireId: veh.id, cooperativeId: autreId });
        expect(c.status).toBe(201);
        expect((await admin.post("/api/epass").send({ titulaireType: "VEHICULE", titulaireId: veh.id, cooperativeId: autreId })).status).toBe(409);
        const vehDemo = (await demo.get("/api/vehicules")).body.items[0];
        expect((await admin.post("/api/epass").send({ titulaireType: "VEHICULE", titulaireId: vehDemo.id, cooperativeId: autreId })).status).toBe(404);
        expect((await autre.put(`/api/epass/${c.body.id}`).send({ action: "SUSPENDRE", motif: "Contrôle" })).body.statut).toBe("SUSPENDUE");
        expect((await autre.put(`/api/epass/${c.body.id}`).send({ action: "REACTIVER" })).body.statut).toBe("ACTIVE");
        expect((await autre.put(`/api/epass/${c.body.id}`).send({ action: "DECLARER_PERDUE" })).body.statut).toBe("PERDUE");
        const n = await autre.put(`/api/epass/${c.body.id}`).send({ action: "REMPLACER" });
        expect(n.status).toBe(201);
        expect(n.body.numero).not.toBe(c.body.numero);
        expect((await demo.put(`/api/epass/${n.body.id}`).send({ action: "SUSPENDRE" })).status).toBe(404);
    });
    it("doter tous les chauffeurs d'un coup", async () => {
        // dotation en masse : super admin uniquement
        expect((await autre.post("/api/epass/emettre-tous").send({ titulaireType: "CHAUFFEUR" })).status).toBe(403);
        const r = (await admin.post("/api/epass/emettre-tous").send({ titulaireType: "CHAUFFEUR", cooperativeId: autreId })).body;
        expect(r.emises).toBe(3);
        expect((await admin.post("/api/epass/emettre-tous").send({ titulaireType: "CHAUFFEUR", cooperativeId: autreId })).body).toMatchObject({ emises: 0, dejaDotes: 3 });
    });
});
describe("points de vente et services", () => {
    it("le partenaire gère ses points de vente, pas ceux des autres ; TPE ⇒ boutique CPP PAY", async () => {
        const parts = (await admin.get("/api/services/partenaires")).body;
        const J = parts.find((p) => p.code === "JOVENA").id;
        const A = parts.find((p) => p.code === "ASSURANCE").id;
        const base = { nom: `${P} Station`, lat: -18.9, lng: 47.5 };
        expect((await jovena.post(`/api/services/partenaires/${A}/points-vente`).send(base)).status).toBe(404);
        expect((await jovena.post(`/api/services/partenaires/${J}/points-vente`).send({ ...base, tpeCppPay: true })).status).toBe(400);
        expect((await jovena.post(`/api/services/partenaires/${J}/points-vente`).send({ ...base, tpeCppPay: true, boutiqueCppPay: "TEST", groupeAdelya: "JOVENA" })).status).toBe(201);
        const opAssur = (await prisma.operationService.findFirstOrThrow({ where: { partenaireId: A } })).id;
        expect((await jovena.post(`/api/services/partenaires/${J}/points-vente`).send({ ...base, nom: `${P} X`, operationIds: [opAssur] })).status).toBe(400);
    });
    it("point de vente : opération traitée et carte CPP EPASS exigée ; commande à la quantité", async () => {
        // adhésion Jovena de Coop Autre (parcours complet)
        const J = (await prisma.partenaire.findUniqueOrThrow({ where: { code: "JOVENA" } }));
        const a = (await autre.post("/api/services/adhesions").send({ partenaireId: J.id })).body;
        for (const p of J.piecesAdhesion)
            await autre.post(`/api/services/adhesions/${a.id}/pieces`).field("nom", p.nom).attach("fichier", PDF, { filename: "p.pdf", contentType: "application/pdf" });
        const s = await autre.post(`/api/services/adhesions/${a.id}/signature`).send({ canal: "SMS", destinataire: "+261 34 00 111 22", accepte: true });
        await autre.post(`/api/services/adhesions/${a.id}/signer`).send({ code: s.body.codeDemo });
        await jovena.put(`/api/services/adhesions/${a.id}/decision`).send({ decision: "VALIDER" });
        const station = await prisma.pointVente.findFirstOrThrow({ where: { nom: "Station Jovena — Ambohimanarina" } });
        const carte = await prisma.operationService.findFirstOrThrow({ where: { partenaireId: J.id, code: "CARTE" } });
        const vehs = (await autre.get("/api/vehicules")).body.items;
        const sansCarte = vehs.find(async () => true); // le 1er véhicule a reçu une carte au test précédent ; on prend un autre
        const v = vehs[1] ?? sansCarte;
        const body = { operationId: carte.id, refId: v.id, piecesFournies: ["Carte grise", "CIN du propriétaire"], modePaiement: "POINT_VENTE", pointVenteId: station.id };
        const refus = await autre.post("/api/services/demandes").send(body);
        expect(refus.status).toBe(409);
        expect(refus.body.error).toMatch(/CPP EPASS/);
        await admin.post("/api/epass").send({ titulaireType: "VEHICULE", titulaireId: v.id, cooperativeId: autreId });
        const okDemande = await autre.post("/api/services/demandes").send(body);
        expect(okDemande.status).toBe(201);
        expect(okDemande.body.pointVenteId).toBe(station.id);
        // paiement au TPE du point de vente par le partenaire
        const p = await jovena.put(`/api/services/demandes/${okDemande.body.id}/paiement`).send({ etape: "PAYE", reference: "TPE-0201-778" });
        expect(p.body.etapes.at(-1).libelle).toBe("Paiement reçu au point de vente Station Jovena — Ambohimanarina (réf. TPE-0201-778)");
        expect((await jovena.get(`/api/services/points-vente/${station.id}/demandes`)).body.some((d) => d.id === okDemande.body.id)).toBe(true);
        // point de vente qui ne traite pas l'opération
        const assurPv = await prisma.pointVente.findFirstOrThrow({ where: { nom: "Agence assurance — Analakely" } });
        expect((await autre.post("/api/services/demandes").send({ ...body, refId: vehs[2].id, pointVenteId: assurPv.id })).status).toBe(400);
    });
    it("COLIS : rouleaux commandés à la quantité (20 000 Ar l'unité) ; tarifs à l'usage publiés", async () => {
        const relais = (await demo.get("/api/services/partenaires")).body.find((p) => p.code === "CPP_RELAIS");
        expect(relais.categorie).toBe("COLIS");
        expect(relais.siteExterne).toBe("https://relais.cpp-system.com");
        const op = relais.operations.find((o) => o.code === "TRANSPORT");
        expect(op).toMatchObject({ tarifUsage: 15, tarifUsageMode: "POURCENTAGE", sensUsage: "COUT" });
        expect(relais.operations.find((o) => o.code === "POINT-RETRAIT")).toMatchObject({ tarifUsage: 500, sensUsage: "REVENU" });
        const cmd = await prisma.demandeService.findFirstOrThrow({ where: { operation: { code: "ROULEAUX" } } });
        expect(cmd).toMatchObject({ quantite: 5, montant: 100000 });
        const rouleaux = relais.operations.find((o) => o.code === "ROULEAUX");
        expect((await demo.post("/api/services/demandes").send({ operationId: rouleaux.id, refId: cmd.cooperativeId, modePaiement: "EN_LIGNE" })).status).toBe(400); // quantité manquante
    });
});
