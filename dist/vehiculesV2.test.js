/**
 * Tests Véhicules V2 — base de démo requise (seed + prisma/scripts/add-demo-vehicules-v2.ts).
 * Les écritures se font sur le véhicule « 1005 TBB » (Coop Autre), remis en état après les tests.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import { prisma } from "./db.js";
import { assuranceExpiree1003 } from "./testFixtures.js";
// L'assurance du 1003 TBA est forcée expirée pendant ces tests (indépendant de l'état de la démo)
let restaurerAssurance;
beforeAll(async () => {
    restaurerAssurance = await assuranceExpiree1003();
});
afterAll(async () => {
    await restaurerAssurance?.();
});
const app = createApp();
const NUMERO = "1005 TBB";
// PNG 1×1 valide
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
async function login(username, password) {
    const agent = request.agent(app);
    expect((await agent.post("/api/auth/login").send({ username, password })).status).toBe(200);
    return agent;
}
let demo;
let autre;
let vid;
let licenceAvant;
async function cleanup() {
    const v = await prisma.vehicule.findUniqueOrThrow({ where: { numero: NUMERO } });
    const photos = await prisma.vehiculePhoto.findMany({ where: { vehiculeId: v.id } });
    const { unlink } = await import("node:fs/promises");
    const { UPLOAD_DIR } = await import("./uploads.js");
    const pathMod = await import("node:path");
    const docs = await prisma.documentVersion.findMany({ where: { vehiculeId: v.id, fichier: { not: null } } });
    for (const f of [...photos.map((p) => p.fichier), ...docs.map((d) => d.fichier)])
        await unlink(pathMod.join(UPLOAD_DIR, f)).catch(() => undefined);
    await prisma.$transaction([
        prisma.vehiculePhoto.deleteMany({ where: { vehiculeId: v.id } }),
        prisma.vehiculeEquipe.deleteMany({ where: { vehiculeId: v.id } }),
        prisma.vehiculeRecensement.deleteMany({ where: { vehiculeId: v.id } }),
        prisma.documentVersion.deleteMany({ where: { vehiculeId: v.id } }),
        prisma.vehiculeEvent.deleteMany({ where: { vehiculeId: v.id } }),
        prisma.vehicule.update({ where: { id: v.id }, data: { statut: "DISPONIBLE", marque: null, kilometrage: null } }),
    ]);
    if (licenceAvant)
        await prisma.documentVehicule.update({ where: { vehiculeId_type: { vehiculeId: v.id, type: "LICENCE" } }, data: { dateValidite: licenceAvant.dateValidite } });
}
beforeAll(async () => {
    demo = await login("coop.demo", "demo1234");
    autre = await login("coop.autre", "autre1234");
    const v = await prisma.vehicule.findUniqueOrThrow({ where: { numero: NUMERO }, include: { documents: true } });
    vid = v.id;
    licenceAvant = v.documents.find((d) => d.type === "LICENCE") ?? null;
    await cleanup();
});
afterAll(cleanup);
describe("liste et synthèse", () => {
    it("renvoie le résumé et la synthèse de la coopérative", async () => {
        const res = await demo.get("/api/v2/vehicules?pageSize=50");
        expect(res.status).toBe(200);
        expect(res.body.total).toBe(20);
        expect(res.body.synthese.total).toBe(20);
        expect(res.body.synthese.parStatut.HORS_SERVICE).toBe(1);
        const v1 = res.body.items.find((v) => v.numero === "1001 TBA");
        expect(v1).toMatchObject({ marque: expect.any(String), titulaire: expect.any(String) });
        expect(v1).not.toHaveProperty("imei");
    });
    it("filtre les papiers à régulariser", async () => {
        const res = await demo.get("/api/v2/vehicules?papiers=KO");
        expect(res.body.items.map((v) => v.numero)).toContain("1003 TBA");
        expect(res.body.items.every((v) => !v.papiersOk)).toBe(true);
    });
    it("isolation : la fiche d'une autre coopérative est introuvable", async () => {
        expect((await demo.get(`/api/v2/vehicules/${vid}`)).status).toBe(404);
        expect((await demo.get(`/api/v2/vehicules/${vid}/documents`)).status).toBe(404);
        expect((await demo.post(`/api/v2/vehicules/${vid}/recensements`).send({ date: "2026-01-01", etatGeneral: "BON" })).status).toBe(404);
        expect((await autre.get("/api/v2/vehicules")).body.total).toBe(5);
    });
});
describe("fiche : statut, caractéristiques, journal", () => {
    it("change le statut et l'inscrit au journal", async () => {
        expect((await autre.put(`/api/v2/vehicules/${vid}`).send({ statut: "MAINTENANCE", motif: "Vidange", marque: "Toyota", kilometrage: 250000 })).status).toBe(200);
        const fiche = (await autre.get(`/api/v2/vehicules/${vid}`)).body;
        expect(fiche).toMatchObject({ statut: "MAINTENANCE", caracteristiques: { marque: "Toyota", kilometrage: 250000 } });
        const events = (await autre.get(`/api/v2/vehicules/${vid}/events`)).body;
        expect(events.map((e) => e.message)).toContain("Statut : Disponible → Maintenance (Vidange)");
    });
});
describe("équipe", () => {
    it("un seul titulaire par véhicule, et un chauffeur titulaire d'un seul véhicule", async () => {
        const chauffeurs = (await autre.get("/api/chauffeurs")).body.items;
        expect((await autre.post(`/api/v2/vehicules/${vid}/equipe`).send({ role: "TITULAIRE", chauffeurId: chauffeurs[0].id })).status).toBe(201);
        expect((await autre.post(`/api/v2/vehicules/${vid}/equipe`).send({ role: "TITULAIRE", chauffeurId: chauffeurs[1].id })).status).toBe(409);
        const autreVeh = (await autre.get("/api/v2/vehicules?search=1004")).body.items[0];
        const res = await autre.post(`/api/v2/vehicules/${autreVeh.id}/equipe`).send({ role: "TITULAIRE", chauffeurId: chauffeurs[0].id });
        expect(res.status).toBe(409);
        expect(res.body.error).toMatch(/déjà titulaire/);
    });
    it("refuse le chauffeur d'une autre coopérative", async () => {
        const chDemo = (await demo.get("/api/chauffeurs")).body.items[0];
        expect((await autre.post(`/api/v2/vehicules/${vid}/equipe`).send({ role: "SUPPLEANT", chauffeurId: chDemo.id })).status).toBe(400);
    });
});
describe("documents versionnés", () => {
    it("incrémente la version et met à jour le papier en cours (V1 / planning)", async () => {
        const r1 = await autre.post(`/api/v2/vehicules/${vid}/documents`).field("type", "LICENCE").field("origine", "ATT").field("dateValidite", "2030-12-31").field("numero", "LIC-1");
        expect(r1.status).toBe(201);
        const r2 = await autre
            .post(`/api/v2/vehicules/${vid}/documents`)
            .field("type", "LICENCE")
            .field("origine", "ATT")
            .field("dateDebut", "2031-01-01")
            .field("dateValidite", "2031-12-31")
            .attach("fichier", PNG, { filename: "licence.png", contentType: "image/png" });
        expect(r2.status).toBe(201);
        expect(r2.body.version).toBe(r1.body.version + 1);
        const docs = (await autre.get(`/api/v2/vehicules/${vid}/documents`)).body;
        const licence = docs.find((d) => d.type === "LICENCE");
        expect(licence.courante.version).toBe(r2.body.version);
        expect(licence.versions).toHaveLength(2);
        const v1 = (await autre.get(`/api/vehicules/${vid}`)).body;
        expect(v1.papiers.find((p) => p.type === "LICENCE").dateValidite.slice(0, 10)).toBe("2031-12-31");
        // fichier : accessible par la coopérative, pas par une autre
        expect((await autre.get(`/api/v2/files/${r2.body.fichier}`)).status).toBe(200);
        expect((await demo.get(`/api/v2/files/${r2.body.fichier}`)).status).toBe(404);
    });
    it("refuse une fin de validité avant le début, et un document sans fin de validité", async () => {
        expect((await autre.post(`/api/v2/vehicules/${vid}/documents`).field("type", "ASSURANCE").field("dateDebut", "2031-01-01").field("dateValidite", "2030-01-01")).status).toBe(400);
        expect((await autre.post(`/api/v2/vehicules/${vid}/documents`).field("type", "ASSURANCE")).status).toBe(400);
    });
});
describe("photos et recensements", () => {
    it("envoie une photo (principale par défaut), refuse un PDF comme photo", async () => {
        const ok = await autre.post(`/api/v2/vehicules/${vid}/photos`).field("type", "AVANT").attach("fichier", PNG, { filename: "avant.png", contentType: "image/png" });
        expect(ok.status).toBe(201);
        expect(ok.body.principale).toBe(true);
        const pdf = await autre.post(`/api/v2/vehicules/${vid}/photos`).field("type", "AUTRE").attach("fichier", Buffer.from("%PDF-1.4"), { filename: "x.pdf", contentType: "application/pdf" });
        expect(pdf.status).toBe(400);
        const txt = await autre.post(`/api/v2/vehicules/${vid}/photos`).field("type", "AUTRE").attach("fichier", Buffer.from("hello"), { filename: "x.txt", contentType: "text/plain" });
        expect(txt.status).toBe(400);
    });
    it("refuse un recensement dans le futur et met à jour le kilométrage", async () => {
        expect((await autre.post(`/api/v2/vehicules/${vid}/recensements`).send({ date: "2099-01-01", etatGeneral: "BON" })).status).toBe(400);
        const r = await autre.post(`/api/v2/vehicules/${vid}/recensements`).send({ date: "2026-11-01", etatGeneral: "MOYEN", kilometrage: 260000, controles: [{ point: "Pneus", ok: false }] });
        expect(r.status).toBe(201);
        expect((await autre.get(`/api/v2/vehicules/${vid}`)).body.caracteristiques.kilometrage).toBe(260000);
    });
});
describe("planning et statistiques", () => {
    it("historique et statistiques d'un véhicule avec activité", async () => {
        const v = (await demo.get("/api/v2/vehicules?search=1001")).body.items[0];
        const hist = (await demo.get(`/api/v2/vehicules/${v.id}/departures?periode=passe`)).body;
        expect(hist.total).toBeGreaterThan(10);
        const stats = (await demo.get(`/api/v2/vehicules/${v.id}/stats?months=6`)).body;
        expect(stats.parMois).toHaveLength(6);
        expect(stats.totaux.departs).toBe(stats.parMois.reduce((s, m) => s + m.departs, 0));
        expect(stats.totaux.placesOffertes).toBe(stats.totaux.departs * 18);
    });
});
