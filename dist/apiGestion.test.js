/**
 * Tests : gestion des API (super admin) et API publique des tiers — isolation entre tiers et coopératives,
 * limites d'usage (IP, minute, quota, modes de paiement), journal, synthèse, coût et factures.
 * Base de démo requise. Écritures nettoyées.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import { prisma } from "./db.js";
const app = createApp();
async function login(username, password) {
    const agent = request.agent(app);
    expect((await agent.post("/api/auth/login").send({ username, password })).status).toBe(200);
    return agent;
}
const P = "zzapi";
let admin, demo, gare, aro;
let demoId, autreId;
const resas = [];
async function departLibre(cooperativeId) {
    const deps = await prisma.planningDeparture.findMany({
        where: { cooperativeId, statut: { in: ["PREVU", "AFFECTE"] }, date: { gte: new Date(Date.now() + 2 * 86400000) }, ligne: { destination: { name: "Fianarantsoa" } } },
        include: { _count: { select: { places: true } } },
        orderBy: { date: "asc" },
    });
    return deps.find((d) => d._count.places === 0);
}
const pub = (cle, path) => request(app).get(`/api/public/v1${path}`).set("X-API-Key", cle);
beforeAll(async () => {
    admin = await login("admin", "admin1234");
    demo = await login("coop.demo", "demo1234");
    gare = await login("gare.grv", "gare1234");
    aro = await login("aro", "aro1234");
    demoId = (await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } })).id;
    autreId = (await prisma.cooperative.findFirstOrThrow({ where: { users: { some: { username: "coop.autre" } } } })).id;
});
afterAll(async () => {
    await prisma.reservation.deleteMany({ where: { id: { in: resas } } });
    const ids = (await prisma.apiClient.findMany({ where: { nom: { startsWith: P } }, select: { id: true } })).map((c) => c.id);
    await prisma.factureApi.deleteMany({ where: { clientId: { in: ids } } });
    await prisma.apiClient.deleteMany({ where: { id: { in: ids } } });
});
describe("gestion des API réservée au super admin", () => {
    it("coopérative, gare et partenaire refusés", async () => {
        for (const a of [demo, gare, aro]) {
            expect((await a.get("/api/admin/api-clients")).status).toBe(403);
            expect((await a.get("/api/admin/api/synthese")).status).toBe(403);
            expect((await a.get("/api/admin/api/journal")).status).toBe(403);
            expect((await a.get("/api/admin/api/facturation")).status).toBe(403);
            expect((await a.get("/api/admin/api/factures")).status).toBe(403);
            expect((await a.post("/api/admin/api-clients").send({ nom: `${P} pirate` })).status).toBe(403);
        }
        expect((await request(app).get("/api/admin/api/synthese")).status).toBe(401);
    });
});
describe("API publique des tiers", () => {
    let a, b;
    it("création des tiers : clé affichée une fois, fiche et tarification", async () => {
        const r = await admin.post("/api/admin/api-clients").send({ nom: `${P} site A`, type: "SITE_WEB", contactEmail: "contact@site-a.test", siteUrl: "https://site-a.test", cooperativeIds: [demoId], prixReservation: 500, commissionPct: 2, forfaitMensuel: 10000, appelsInclus: 1000, prixMilleAppels: 200 });
        expect(r.status).toBe(201);
        expect(r.body.cle).toMatch(/^cpp_[a-f0-9]{8}_/);
        expect(r.body).not.toHaveProperty("cleHash");
        a = { id: r.body.id, cle: r.body.cle };
        const r2 = await admin.post("/api/admin/api-clients").send({ nom: `${P} agence B`, type: "AGENCE_VOYAGE", cooperativeIds: [autreId] });
        b = { id: r2.body.id, cle: r2.body.cle };
        expect((await admin.post("/api/admin/api-clients").send({ nom: `${P} site A` })).status).toBe(409);
        expect((await admin.post("/api/admin/api-clients").send({ nom: `${P} x`, contactEmail: "pas-un-email" })).status).toBe(400);
        const liste = (await admin.get("/api/admin/api-clients")).body;
        expect(liste.some((c) => c.id === a.id)).toBe(true);
        expect(liste.every((c) => c.cleHash === undefined)).toBe(true);
    });
    it("référentiel : tiers, villes et trajets limités aux coopératives autorisées", async () => {
        const moi = (await pub(a.cle, "/moi")).body;
        expect(moi.cooperatives.map((c) => c.name)).toEqual(["Coop Démo Taxi-Brousse"]);
        const villes = (await pub(a.cle, "/villes")).body;
        expect(villes.map((v) => v.code)).toContain("TNR");
        const t = (await pub(a.cle, "/trajets?depart=TNR")).body;
        expect(t.trajets.length).toBeGreaterThan(0);
        expect(t.trajets.every((x) => x.cooperatives.every((c) => c.name === "Coop Démo Taxi-Brousse"))).toBe(true);
        expect((await pub(a.cle, "/trajets")).status).toBe(400);
    });
    it("réservation, paiement par le tiers ; un autre tiers ne voit rien", async () => {
        const dep = await departLibre(demoId);
        // l'agence B (Coop Autre seulement) ne peut pas consulter un départ de la Coop Démo
        expect((await pub(b.cle, `/departs/${dep.id}/plan`)).status).toBe(404);
        const r = await request(app)
            .post("/api/public/v1/reservations")
            .set("X-API-Key", a.cle)
            .send({ departureId: dep.id, client: { nom: "Client Site A", telephone: "+261 34 00 000 81" }, passagers: [{ siege: 3, nom: "Client Site A" }], modeReglement: "PAIEMENT_DIFFERE" });
        expect(r.status).toBe(201);
        resas.push((await prisma.reservation.findUniqueOrThrow({ where: { numero: r.body.numero } })).id);
        const liste = (await pub(a.cle, "/reservations")).body;
        expect(liste.items.map((x) => x.numero)).toContain(r.body.numero);
        expect((await pub(b.cle, "/reservations")).body.total).toBe(0);
        expect((await pub(b.cle, `/reservations/${r.body.numero}`)).status).toBe(404);
        expect((await request(app).post(`/api/public/v1/reservations/${r.body.numero}/paiement`).set("X-API-Key", b.cle).send({ reference: "MVOLA-1" })).status).toBe(404);
        expect((await request(app).post(`/api/public/v1/reservations/${r.body.numero}/paiement`).set("X-API-Key", a.cle).send({})).status).toBe(400);
        const p = await request(app).post(`/api/public/v1/reservations/${r.body.numero}/paiement`).set("X-API-Key", a.cle).send({ reference: "MVOLA-ZZ1" });
        expect(p.body.paiement.etat).toBe("PAYE");
    });
    it("modes de paiement, adresses IP, limite par minute et quota journalier", async () => {
        const base = { nom: `${P} site A`, cooperativeIds: [demoId], prixReservation: 500, commissionPct: 2, forfaitMensuel: 10000, appelsInclus: 1000, prixMilleAppels: 200 };
        await admin.put(`/api/admin/api-clients/${a.id}`).send({ ...base, modesPaiement: ["MOBILE_MONEY"] });
        const dep = await departLibre(demoId);
        const refus = await request(app).post("/api/public/v1/reservations").set("X-API-Key", a.cle).send({ departureId: dep.id, client: { nom: "Client", telephone: "+261 34 00 000 82" }, passagers: [{ siege: 4, nom: "Client" }], modeReglement: "ESPECES" });
        expect(refus.status).toBe(400);
        expect(refus.body.error).toMatch(/non autorisé/);
        expect((await pub(a.cle, `/departs/${dep.id}/plan`)).body.modesPaiement.every((m) => m === "MOBILE_MONEY")).toBe(true);
        await admin.put(`/api/admin/api-clients/${a.id}`).send({ ...base, ipAutorisees: ["203.0.113.9"] });
        expect((await pub(a.cle, "/moi")).status).toBe(403);
        await admin.put(`/api/admin/api-clients/${a.id}`).send({ ...base, limiteMinute: 2 });
        const codes = [];
        for (let i = 0; i < 4; i++)
            codes.push((await pub(a.cle, "/moi")).status);
        expect(codes).toContain(429);
        await admin.put(`/api/admin/api-clients/${b.id}`).send({ nom: `${P} agence B`, cooperativeIds: [autreId], quotaJour: 1 });
        expect((await pub(b.cle, "/villes")).status).toBe(429); // quota déjà consommé par les appels précédents
        await admin.put(`/api/admin/api-clients/${a.id}`).send(base);
    });
    it("suspension avec motif, réactivation, nouvelle clé", async () => {
        expect((await admin.post(`/api/admin/api-clients/${a.id}/suspendre`).send({})).status).toBe(400);
        await admin.post(`/api/admin/api-clients/${a.id}/suspendre`).send({ motif: "Facture impayée" });
        const s = await pub(a.cle, "/moi");
        expect(s.status).toBe(403);
        expect(s.body.error).toMatch(/Facture impayée/);
        await admin.post(`/api/admin/api-clients/${a.id}/reactiver`);
        expect((await pub(a.cle, "/moi")).status).toBe(200);
        const n = await admin.post(`/api/admin/api-clients/${a.id}/regenerer`);
        expect((await pub(a.cle, "/moi")).status).toBe(401);
        a.cle = n.body.cle;
        expect((await pub(a.cle, "/moi")).status).toBe(200);
    });
    it("journal, synthèse et coût potentiel", async () => {
        await new Promise((r) => setTimeout(r, 300)); // journal écrit en fin de réponse
        const j = (await admin.get(`/api/admin/api/journal?clientId=${a.id}&taille=200`)).body;
        expect(j.total).toBeGreaterThan(5);
        expect(j.items.some((x) => x.statut === 429)).toBe(true);
        expect(j.items.some((x) => x.route === "/reservations/:numero/paiement")).toBe(true);
        expect((await admin.get(`/api/admin/api/journal?clientId=${a.id}&resultat=erreur`)).body.items.every((x) => x.statut >= 400)).toBe(true);
        const s = (await admin.get(`/api/admin/api/synthese?clientId=${a.id}`)).body;
        expect(s.totaux.reservations).toBe(1);
        expect(s.totaux.appels).toBe(j.total);
        const ca = s.totaux.ca;
        // forfait 10 000 + 1 réservation × 500 + 2 % des ventes ; appels sous l'inclus
        expect(s.parTiers[0].cout).toBe(10000 + 500 + Math.round(ca * 0.02));
        const f = (await admin.get("/api/admin/api/facturation")).body;
        const l = f.lignes.find((x) => x.client.id === a.id);
        expect(l.total).toBe(10000 + 500 + Math.round(ca * 0.02));
        expect(l.projection).toBeGreaterThanOrEqual(l.total);
    });
    it("factures : mois terminé seulement, paiement avec référence, suppression du tiers refusée", async () => {
        const mois = new Date().toISOString().slice(0, 7);
        expect((await admin.post("/api/admin/api/factures").send({ clientId: a.id, mois })).status).toBe(409);
        // mois précédent : appels journalisés à cette date (au-delà de l'inclus)
        const d = new Date();
        const prec = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 10));
        const moisPrec = prec.toISOString().slice(0, 7);
        await prisma.apiAppel.createMany({ data: Array.from({ length: 1500 }, () => ({ clientId: a.id, date: prec, methode: "GET", route: "/disponibilites", statut: 200, dureeMs: 12 })) });
        const fa = await admin.post("/api/admin/api/factures").send({ clientId: a.id, mois: moisPrec });
        expect(fa.status).toBe(201);
        expect(fa.body.montant).toBe(10000 + 100); // forfait + 500 appels au-delà de 1 000 à 200 Ar les 1 000
        expect((await admin.post("/api/admin/api/factures").send({ clientId: a.id, mois: moisPrec })).status).toBe(409);
        expect((await admin.put(`/api/admin/api/factures/${fa.body.id}`).send({ statut: "PAYEE" })).status).toBe(400);
        expect((await admin.put(`/api/admin/api/factures/${fa.body.id}`).send({ statut: "PAYEE", reference: "VIR-ZZ1" })).body.statut).toBe("PAYEE");
        const liste = (await admin.get(`/api/admin/api/factures?clientId=${a.id}`)).body;
        expect(liste.resume.PAYEE.montant).toBe(10100);
        expect((await admin.delete(`/api/admin/api-clients/${a.id}`)).status).toBe(409);
        const csv = await admin.get(`/api/admin/api/rapport.csv?mois=${moisPrec}`);
        expect(csv.headers["content-type"]).toMatch(/text\/csv/);
        expect(csv.text).toContain(`${P} site A`);
        // un tiers sans activité se supprime
        const c = await admin.post("/api/admin/api-clients").send({ nom: `${P} vide` });
        expect((await admin.delete(`/api/admin/api-clients/${c.body.id}`)).status).toBe(204);
    });
});
