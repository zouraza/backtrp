/**
 * Tests : fiche du personnel (partenaires, organisations) — isolation entre employeurs et avec les coopératives,
 * pièces jointes, carte CPP EPASS émise par l'employeur, badgeage et contrôle chez un partenaire,
 * besoins par heure des modèles d'équipe. Données de test « ZZTEST », supprimées à la fin.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import { prisma } from "./db.js";
import { exiger } from "./testGarde.js";
const app = createApp();
async function login(username, password) {
    const agent = request.agent(app);
    expect((await agent.post("/api/auth/login").send({ username, password })).status).toBe(200);
    return agent;
}
let gare, colis, demo;
let pid, carteId, numero;
async function nettoyer() {
    const ids = (await prisma.personnel.findMany({ where: { nom: "ZZTEST" }, select: { id: true } })).map((p) => exiger(p.id, "personnel de test"));
    if (ids.length) {
        await prisma.carteEpass.deleteMany({ where: { titulaireType: "PERSONNEL", titulaireId: { in: ids } } }); // passages en cascade
        await prisma.membreDocument.deleteMany({ where: { titulaireType: "PERSONNEL", titulaireId: { in: ids } } });
        await prisma.membreAgenda.deleteMany({ where: { titulaireType: "PERSONNEL", titulaireId: { in: ids } } });
        await prisma.personnel.deleteMany({ where: { id: { in: ids } } });
    }
    await prisma.modeleEquipe.deleteMany({ where: { nom: "ZZ modèle horaire" } });
}
beforeAll(async () => {
    await nettoyer();
    gare = await login("gare.grv", "gare1234");
    colis = await login("colis", "colis1234");
    demo = await login("coop.demo", "demo1234");
});
afterAll(async () => {
    await nettoyer();
    await prisma.$disconnect();
});
describe("Fiche du personnel", () => {
    it("la gare crée une fiche salarié ; les autres employeurs et les coopératives n'y ont pas accès", async () => {
        const r = await gare.post("/api/membres/personnel").send({ nom: "zztest", prenom: "Agent", fonction: "Caissier", equipe: "Caisse", matricule: "ZZ-001", typeContrat: "CDI", dateEntree: "2024-03-01", contactUrgence: "Parent 034 00 000 00" });
        expect(r.status).toBe(201);
        expect(r.body).toMatchObject({ nom: "ZZTEST", equipe: "Caisse", typeContrat: "CDI" });
        pid = r.body.id;
        const fiche = await gare.get(`/api/membres/personnel/${pid}`);
        expect(fiche.body).toMatchObject({ titulaire: "PERSONNEL", matricule: "ZZ-001", rattachement: { employeur: "Gare routière d'Amoronankona" } });
        expect((await gare.get("/api/membres/personnel?fonction=Caisse")).body.some((p) => p.id === pid)).toBe(true);
        expect((await colis.get(`/api/membres/personnel/${pid}`)).status).toBe(404);
        expect((await colis.get("/api/membres/personnel")).body.some((p) => p.id === pid)).toBe(false);
        expect((await demo.get(`/api/membres/personnel/${pid}`)).status).toBe(403);
        expect((await demo.post("/api/membres/personnel").send({ nom: "ZZTEST", fonction: "Caissier" })).status).toBe(403);
        expect((await colis.put(`/api/membres/personnel/${pid}`).send({ fonction: "Autre" })).status).toBe(404);
    });
    it("pièce jointe : déposée par l'employeur, visible par lui seul", async () => {
        const type = await prisma.typeDocument.findFirst({ where: { cible: "PERSONNEL" } });
        const r = await gare.post(`/api/membres/personnel/${pid}/documents`).field(type ? { typeDocumentId: type.id } : { libelle: "CIN" }).attach("fichier", Buffer.from("%PDF-1.4 test"), { filename: "cin.pdf", contentType: "application/pdf" });
        expect(r.status).toBe(201);
        expect((await gare.get(`/api/membres/personnel/${pid}/documents`)).status).toBe(200);
        expect((await gare.get(`/api/membres-fichiers/${r.body.fichier}`)).status).toBe(200);
        expect((await colis.get(`/api/membres-fichiers/${r.body.fichier}`)).status).toBe(404);
        expect((await demo.get(`/api/membres-fichiers/${r.body.fichier}`)).status).toBe(404);
    });
    it("carte CPP EPASS émise par l'employeur, refusée aux autres", async () => {
        expect((await colis.post("/api/epass").send({ titulaireType: "PERSONNEL", titulaireId: pid })).status).toBe(404);
        expect((await demo.post("/api/epass").send({ titulaireType: "PERSONNEL", titulaireId: pid })).status).toBe(403);
        const c = await gare.post("/api/epass").send({ titulaireType: "PERSONNEL", titulaireId: pid });
        expect(c.status).toBe(201);
        expect(c.body).toMatchObject({ titulaireType: "PERSONNEL", statut: "ACTIVE", cooperativeId: null });
        carteId = c.body.id;
        numero = c.body.numero;
        expect((await gare.post("/api/epass").send({ titulaireType: "PERSONNEL", titulaireId: pid })).status).toBe(409);
        expect((await gare.get("/api/epass?titulaireType=PERSONNEL")).body.some((x) => x.id === carteId)).toBe(true);
        expect((await colis.put(`/api/epass/${carteId}`).send({ action: "SUSPENDRE" })).status).toBe(404);
    });
    it("badgeage à la gare, présentation chez un partenaire, refus d'une carte suspendue", async () => {
        const v = await colis.get(`/api/epass/verifier?numero=${numero}`);
        expect(v.body).toMatchObject({ valide: true, titulaireType: "PERSONNEL", entite: "Gare routière d'Amoronankona" });
        expect((await gare.post("/api/epass/badger").send({ numero, sens: "ENTREE" })).status).toBe(201);
        const ctl = await colis.post("/api/epass/badger").send({ numero, sens: "CONTROLE" });
        expect(ctl.status).toBe(201);
        expect(ctl.body.lieuNom).toContain("COLIS");
        expect((await demo.post("/api/epass/badger").send({ numero })).status).toBe(403);
        const pas = await gare.get(`/api/epass/passages?titulaireId=${pid}`);
        expect(pas.body.total).toBe(2);
        expect((await demo.get(`/api/epass/passages?titulaireId=${pid}`)).status).toBe(404);
        expect((await colis.get(`/api/epass/passages?titulaireId=${pid}`)).status).toBe(404); // passages du titulaire : employeur seulement
        expect((await colis.get("/api/epass/passages")).body.lignes.some((p) => p.titulaireId === pid)).toBe(true); // passages chez lui
        expect((await gare.put(`/api/epass/${carteId}`).send({ action: "SUSPENDRE" })).status).toBe(200);
        expect((await gare.post("/api/epass/badger").send({ numero, sens: "SORTIE" })).status).toBe(409);
    });
});
describe("Modèles d'équipe : besoin par heure", () => {
    it("enregistre le besoin par heure (heures à zéro retirées, triées)", async () => {
        const r = await gare.post("/api/equipe/modeles").send({
            nom: "ZZ modèle horaire", creneaux: [{ jours: ["LUN"], debut: "04:00", fin: "12:00", tache: "Matin", effectif: 2 }],
            besoins: [{ heure: 8, effectif: 3 }, { heure: 7, effectif: 4 }, { heure: 9, effectif: 0 }],
        });
        expect(r.status).toBe(201);
        expect(r.body.besoins).toEqual([{ heure: 7, effectif: 4 }, { heure: 8, effectif: 3 }]);
        expect((await gare.post("/api/equipe/modeles").send({ nom: "ZZ modèle horaire", creneaux: [{ jours: ["LUN"], debut: "04:00", fin: "12:00", tache: "Matin", effectif: 2 }], besoins: [{ heure: 25, effectif: 1 }] })).status).toBe(400);
    });
});
