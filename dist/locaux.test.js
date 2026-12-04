/**
 * Tests : locaux des gares — types et loyers, demande de location (coopérative), acceptation avec attribution
 * d'un local (point de vente créé pour l'occupant), refus motivé, résiliation, isolation entre coopératives
 * et entre gares, gare gérée (types hérités), réseau CPP (super admin) et point de vente hébergé.
 * Gare et partenaire de test créés puis supprimés (filtrés par nom et code « ZZ »).
 */
import "dotenv/config";
import bcrypt from "bcryptjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import { prisma } from "./db.js";
import { exiger } from "./testGarde.js";
import { unlink } from "node:fs/promises";
import path from "node:path";
import { UPLOAD_DIR } from "./uploads.js";
const app = createApp();
async function login(username, password) {
    const agent = request.agent(app);
    expect((await agent.post("/api/auth/login").send({ username, password })).status).toBe(200);
    return agent;
}
const GARE = "ZZ Gare de test des locaux";
let admin, demo, autre, grv, att, zz;
let gareId, boxType, boutType, demoId;
beforeAll(async () => {
    await nettoyer();
    admin = await login("admin", "admin1234");
    demo = await login("coop.demo", "demo1234");
    autre = await login("coop.autre", "autre1234");
    grv = await login("gare.grv", "gare1234");
    att = await login("att", "att1234");
    demoId = (await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } })).id;
    const g = await prisma.organisation.create({ data: { nom: GARE, type: "GARE", niveaux: ["Niveau 1", "Niveau 2"] } });
    gareId = g.id;
    await prisma.user.create({ data: { username: "zzloc.gare", displayName: "ZZ gare", role: "ORGANISATION", organisationId: g.id, passwordHash: await bcrypt.hash("zzloc1234", 10) } });
    zz = await login("zzloc.gare", "zzloc1234");
    const t1 = await zz.post("/api/locaux/types").send({ gareId, code: "BOX", libelle: "Box coopérative", loyerMensuel: 25000 });
    expect(t1.status).toBe(201);
    boxType = t1.body.id;
    boutType = (await zz.post("/api/locaux/types").send({ gareId, code: "BOUTIQUE", libelle: "Boutique", loyerMensuel: 1000000 })).body.id;
    const s = await zz.post("/api/locaux/serie").send({ gareId, typeLocalId: boxType, prefixe: "ZB", nombre: 3, zone: "Aile A", niveau: "Niveau 1" });
    expect(s.status).toBe(201);
    expect(s.body).toMatchObject({ crees: 3, premier: "ZB-01", dernier: "ZB-03" });
});
/** Supprime la gare et le partenaire de test (aussi les restes d'un essai interrompu). */
async function nettoyer() {
    const gares = await prisma.organisation.findMany({ where: { OR: [{ nom: GARE }, { maisonMere: { nom: GARE } }] }, select: { id: true } });
    const ids = gares.map((g) => exiger(g.id, "gare de test"));
    const part = await prisma.partenaire.findUnique({ where: { code: "ZZLOC" } });
    if (ids.length) {
        const fichiers = await prisma.pieceLocation.findMany({ where: { location: { gareId: { in: ids } } }, select: { fichier: true } });
        await Promise.all(fichiers.map((f) => unlink(path.join(UPLOAD_DIR, f.fichier)).catch(() => undefined)));
        await prisma.locationLocal.deleteMany({ where: { gareId: { in: ids } } });
        await prisma.pointVente.deleteMany({ where: { gareId: { in: ids } } });
        await prisma.local.deleteMany({ where: { organisationId: { in: ids } } });
        await prisma.typeLocal.deleteMany({ where: { organisationId: { in: ids } } });
        await prisma.user.deleteMany({ where: { organisationId: { in: ids } } });
        await prisma.organisation.deleteMany({ where: { id: { in: ids }, maisonMereId: { not: null } } });
        await prisma.organisation.deleteMany({ where: { id: { in: ids } } });
    }
    if (part) {
        const pid = exiger(part.id, "partenaire de test");
        await prisma.pointVente.updateMany({ where: { partenaireId: pid }, data: { hoteId: null } });
        await prisma.pointVente.deleteMany({ where: { partenaireId: pid } });
        await prisma.partenaire.delete({ where: { id: pid } });
    }
}
afterAll(async () => {
    await nettoyer();
    await prisma.$disconnect();
});
const libre = async (numero) => (await prisma.local.findUniqueOrThrow({ where: { organisationId_numero: { organisationId: gareId, numero } } }));
describe("Locaux des gares : demandes et locations", () => {
    let locId;
    it("la coopérative voit l'offre de la gare et demande un box", async () => {
        const offre = await demo.get("/api/locaux/offre");
        const g = offre.body.find((x) => x.id === gareId);
        expect(g.types.find((t) => t.id === boxType)).toMatchObject({ loyerMensuel: 25000, libres: 3 });
        const r = await demo.post("/api/locaux/demandes").send({ gareId, typeLocalId: boxType, localId: (await libre("ZB-02")).id, activite: "Billetterie" });
        expect(r.status).toBe(201);
        expect(r.body).toMatchObject({ statut: "DEMANDEE", occupantNom: "Coop Démo Taxi-Brousse" });
        locId = r.body.id;
        expect((await libre("ZB-02")).statut).toBe("RESERVE");
        expect((await demo.post("/api/locaux/demandes").send({ gareId, typeLocalId: boxType })).status).toBe(409); // déjà en attente
    });
    it("isolation : une autre coopérative ni une autre gare ne voient la demande", async () => {
        expect((await demo.get("/api/locaux/mes-locations")).body.some((l) => l.id === locId)).toBe(true);
        expect((await autre.get("/api/locaux/mes-locations")).body.some((l) => l.id === locId)).toBe(false);
        expect((await autre.post(`/api/locaux/demandes/${locId}/annuler`)).status).toBe(404);
        expect((await autre.post(`/api/locaux/locations/${locId}/accepter`).send({ localId: (await libre("ZB-02")).id, dateDebut: "2026-12-01" })).status).toBe(404);
        expect((await grv.post(`/api/locaux/locations/${locId}/accepter`).send({ localId: (await libre("ZB-02")).id, dateDebut: "2026-12-01" })).status).toBe(404);
        expect((await grv.get(`/api/locaux?gareId=${gareId}`)).status).toBe(404);
        expect((await demo.get(`/api/locaux?gareId=${gareId}`)).status).toBe(404);
        expect((await att.get("/api/locaux/gares")).status).toBe(403);
    });
    it("la gare accepte : local attribué, loyer fixé, point de vente créé pour la coopérative", async () => {
        expect((await zz.post(`/api/locaux/locations/${locId}/refuser`).send({ motif: "" })).status).toBe(400);
        const box = await libre("ZB-02");
        const r = await zz.post(`/api/locaux/locations/${locId}/accepter`).send({ localId: box.id, dateDebut: "2026-12-01" });
        expect(r.status).toBe(200);
        expect(r.body).toMatchObject({ statut: "ACCEPTEE", loyerMensuel: 25000, local: { numero: "ZB-02" } });
        expect((await libre("ZB-02")).statut).toBe("OCCUPE");
        const pv = await prisma.pointVente.findUniqueOrThrow({ where: { localId: box.id } });
        expect(pv).toMatchObject({ cooperativeId: demoId, lieu: "LOCAL", gareId, actif: true });
        expect((await demo.get("/api/locaux/mes-points-vente")).body.some((p) => p.id === pv.id)).toBe(true);
        expect((await autre.get("/api/locaux/mes-points-vente")).body.some((p) => p.id === pv.id)).toBe(false);
        // un local occupé ne peut pas être attribué à nouveau
        expect((await zz.post(`/api/locaux/${box.id}/attribuer`).send({ occupantType: "EXTERIEUR", occupantNom: "ZZ Snack", dateDebut: "2026-12-01" })).status).toBe(409);
    });
    it("refus motivé d'une autre demande, visible par le demandeur", async () => {
        const d = await autre.post("/api/locaux/demandes").send({ gareId, typeLocalId: boutType });
        expect(d.status).toBe(201);
        const r = await zz.post(`/api/locaux/locations/${d.body.id}/refuser`).send({ motif: "Aucune boutique disponible" });
        expect(r.body).toMatchObject({ statut: "REFUSEE", motifRefus: "Aucune boutique disponible" });
        expect((await autre.get("/api/locaux/mes-locations")).body.find((l) => l.id === d.body.id).motifRefus).toBe("Aucune boutique disponible");
    });
    it("attribution directe à une entité extérieure, puis rattachement à un compte et résiliation", async () => {
        const box = await libre("ZB-03");
        const a = await zz.post(`/api/locaux/${box.id}/attribuer`).send({ occupantType: "EXTERIEUR", occupantNom: "ZZ Snack de la gare", dateDebut: "2026-12-01" });
        expect(a.status).toBe(201);
        expect(a.body.pointVente).toBeNull();
        const r = await zz.post(`/api/locaux/locations/${a.body.id}/rattacher`).send({ occupantType: "COOPERATIVE", occupantId: demoId });
        expect(r.body).toMatchObject({ cooperative: { id: demoId } });
        expect(r.body.pointVente).not.toBeNull();
        const fin = await zz.post(`/api/locaux/locations/${a.body.id}/resilier`).send({ motif: "Fin du bail" });
        expect(fin.body.statut).toBe("RESILIEE");
        expect((await libre("ZB-03")).statut).toBe("LIBRE");
        expect((await prisma.pointVente.findUniqueOrThrow({ where: { id: r.body.pointVente.id } })).actif).toBe(false);
    });
    it("la demande de location ne passe pas par la demande de service générique", async () => {
        const op = await prisma.operationService.findFirst({ where: { locationLocal: true } });
        if (!op)
            return; // services de la gare non installés
        const r = await demo.post("/api/services/demandes").send({ operationId: op.id, cible: "COOPERATIVE", refId: demoId });
        expect(r.status).toBe(409);
    });
});
describe("Délais de location et pièces jointes", () => {
    let locId, pieceId;
    it("la demande porte la durée et l'identité du locataire ; le contrat signé se dépose en pièce jointe", async () => {
        const r = await demo.post("/api/locaux/demandes").send({ gareId, typeLocalId: boutType, dureeMois: 12, nomCommercial: "ZZ Boutique", nif: "123", stat: "456", rcs: "789" });
        expect(r.status).toBe(201);
        expect(r.body).toMatchObject({ dureeMois: 12, nomCommercial: "ZZ Boutique" });
        locId = r.body.id;
        const p = await demo.post(`/api/locaux/locations/${locId}/pieces`).field({ type: "CIN" }).attach("fichier", Buffer.from("%PDF-1.4 cin"), { filename: "cin.pdf", contentType: "application/pdf" });
        expect(p.status).toBe(201);
        pieceId = p.body.id;
        expect((await autre.post(`/api/locaux/locations/${locId}/pieces`).field({ type: "CIN" }).attach("fichier", Buffer.from("%PDF-1.4 x"), { filename: "x.pdf", contentType: "application/pdf" })).status).toBe(404);
        expect((await autre.get(`/api/locaux/pieces/${pieceId}/fichier`)).status).toBe(404);
        expect((await grv.get(`/api/locaux/pieces/${pieceId}/fichier`)).status).toBe(404);
        expect((await zz.get(`/api/locaux/pieces/${pieceId}/fichier`)).status).toBe(200);
        expect((await demo.get(`/api/locaux/pieces/${pieceId}/fichier`)).status).toBe(200);
    });
    it("acceptation : fin calculée d'après la durée ; contrat signé suivi ; modification du contrat par la gare", async () => {
        await zz.post("/api/locaux/serie").send({ gareId, typeLocalId: boutType, prefixe: "ZBT", nombre: 1 });
        const local = await libre("ZBT-01");
        const r = await zz.post(`/api/locaux/locations/${locId}/accepter`).send({ localId: local.id, dateDebut: "2026-10-01", referenceContrat: "ZZ/COM/001" });
        expect(r.status).toBe(200);
        expect(r.body.dateFin.slice(0, 10)).toBe("2027-09-30");
        expect(r.body.referenceContrat).toBe("ZZ/COM/001");
        expect((await zz.get(`/api/locaux/locations?gareId=${gareId}&contrat=manquant`)).body.lignes.some((l) => l.id === locId)).toBe(true);
        const c = await zz.post(`/api/locaux/locations/${locId}/pieces`).field({ type: "CONTRAT_SIGNE" }).attach("fichier", Buffer.from("%PDF-1.4 contrat"), { filename: "contrat.pdf", contentType: "application/pdf" });
        expect(c.status).toBe(201);
        expect((await zz.get(`/api/locaux/locations?gareId=${gareId}&contrat=manquant`)).body.lignes.some((l) => l.id === locId)).toBe(false);
        expect((await demo.delete(`/api/locaux/pieces/${pieceId}`)).status).toBe(409); // location en cours : seule la gare retire
        const u = await zz.put(`/api/locaux/locations/${locId}`).send({ dureeMois: 24, preavisMois: 3 });
        expect(u.body.dateFin.slice(0, 10)).toBe("2028-09-30");
        expect((await demo.put(`/api/locaux/locations/${locId}`).send({ dureeMois: 1 })).status).toBe(404);
        expect((await zz.get(`/api/locaux/locations?gareId=${gareId}&echeance=1`)).body.lignes.some((l) => l.id === locId)).toBe(false);
    });
});
describe("Gares gérées et réseau CPP", () => {
    it("une gare ajoute une gare gérée qui reprend ses types de locaux", async () => {
        const arrets = await zz.get("/api/locaux/arrets-gares");
        expect(arrets.status).toBe(200);
        if (!arrets.body.length)
            return; // aucune gare routière libre dans le référentiel
        const g = await zz.post("/api/locaux/gares").send({ arretId: arrets.body[0].id, nom: `${GARE} — province` });
        expect(g.status).toBe(201);
        const types = await zz.get(`/api/locaux/types?gareId=${g.body.id}`);
        expect(types.body.map((t) => t.code).sort()).toEqual(["BOUTIQUE", "BOX"]);
        expect(types.body[0].herite).toBe(true);
        expect((await zz.get("/api/locaux/gares")).body.map((x) => x.id)).toContain(g.body.id);
        expect((await grv.get(`/api/locaux/types?gareId=${g.body.id}`)).status).toBe(404);
    });
    it("le super admin définit le réseau CPP ; un point de vente peut y être hébergé", async () => {
        const p = await admin.post("/api/services/partenaires").send({ code: "ZZLOC", nom: "ZZ Partenaire réseau", categorie: "AUTRE", conditionsGenerales: "Conditions générales du partenaire de test, suffisamment longues.", piecesAdhesion: [], validationAdhesion: false });
        expect(p.status).toBe(201);
        const hote = await admin.post(`/api/services/partenaires/${p.body.id}/points-vente`).send({ nom: "ZZ Relais Analakely", adresse: "Rue de test", ville: "Antananarivo", lat: -18.91, lng: 47.52, operationIds: [] });
        expect(hote.status).toBe(201);
        expect((await demo.put(`/api/locaux/reseau-cpp/${hote.body.id}`).send({ reseauCpp: true })).status).toBe(403);
        expect((await admin.put(`/api/locaux/reseau-cpp/${hote.body.id}`).send({ reseauCpp: true })).body.reseauCpp).toBe(true);
        expect((await demo.get("/api/locaux/lieux")).body.reseau.some((r) => r.id === hote.body.id)).toBe(true);
        const heberge = await admin.post(`/api/services/partenaires/${p.body.id}/points-vente`).send({ nom: "ZZ Guichet hébergé", lieu: "RESEAU_CPP", hoteId: hote.body.id, lat: 0, lng: 0, operationIds: [] });
        expect(heberge.status).toBe(201);
        expect(heberge.body).toMatchObject({ lieu: "RESEAU_CPP", hoteId: hote.body.id, adresse: "Rue de test", ville: "Antananarivo", lat: -18.91 });
        const enGare = await admin.post(`/api/services/partenaires/${p.body.id}/points-vente`).send({ nom: "ZZ Guichet en gare", lieu: "GARE", gareId, lat: 1, lng: 1, operationIds: [] });
        expect(enGare.body).toMatchObject({ lieu: "GARE", gareId });
    });
});
