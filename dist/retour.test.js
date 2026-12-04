/**
 * Tests : lignes exploitées en aller seulement, activation du retour par la coopérative,
 * demande d'ouverture du retour à la gare (espace Mes services) et décision de la gare. Isolation.
 * Base de démo requise (… + import du référentiel d'Amoronankona). Écritures nettoyées.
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
let demo, autre, gare, cpctrv;
let tnr, wfi, amo, gareArret, fnrArret, gareId;
const lignes = [];
beforeAll(async () => {
    demo = await login("coop.demo", "demo1234");
    autre = await login("coop.autre", "autre1234");
    gare = await login("gare.grv", "gare1234");
    cpctrv = await login("cpctrv", "cpctrv1234");
    tnr = (await prisma.city.findUniqueOrThrow({ where: { code: "TNR" } })).id;
    wfi = (await prisma.city.findUniqueOrThrow({ where: { code: "WFI" } })).id;
    amo = (await prisma.city.findUniqueOrThrow({ where: { code: "AMO" } })).id;
    gareArret = (await prisma.arret.findFirstOrThrow({ where: { code: "TNR-AMO" } })).id;
    fnrArret = (await prisma.arret.findFirstOrThrow({ where: { code: "WFI-G1" } })).id;
    gareId = (await prisma.organisation.findUniqueOrThrow({ where: { nom: "Gare routière d'Amoronankona" } })).id;
});
afterAll(async () => {
    await prisma.ligneReseau.deleteMany({ where: { id: { in: lignes } } });
});
const ligne = (code, retourActif) => ({
    code, nom: `Test ${code}`, type: "TAXI_BROUSSE", villeDepartId: tnr, villeArriveeId: wfi, retourActif,
    zones: [{ nom: "Tana", tarifStandard: 0, tarifMin: 0, tarifMax: 0 }, { nom: "Fianar", tarifStandard: 30000, tarifMin: 25000, tarifMax: 40000 }],
    aller: [{ arretId: gareArret, distanceKm: 0, zoneNom: "Tana" }, { arretId: fnrArret, distanceKm: 410, zoneNom: "Fianar" }],
    retour: [],
});
describe("ligne en aller seulement", () => {
    it("créée sans retour ; un retour actif exige ses arrêts", async () => {
        expect((await demo.post("/api/reseau/lignes").send(ligne("ZZT-R1", true))).status).toBe(400);
        const r = await demo.post("/api/reseau/lignes").send(ligne("ZZT-R1", false));
        expect(r.status).toBe(201);
        lignes.push(r.body.id);
        expect(r.body.retourActif).toBe(false);
        expect(r.body.retour).toEqual([]);
    });
    it("la coopérative active elle-même le retour : arrêts inversés, distances recalculées", async () => {
        const id = lignes[0];
        expect((await autre.post(`/api/reseau/lignes/${id}/retour`)).status).toBe(404);
        const r = await demo.post(`/api/reseau/lignes/${id}/retour`);
        expect(r.status).toBe(200);
        expect(r.body.retourActif).toBe(true);
        expect(r.body.retour.map((a) => [a.arretId, a.distanceKm])).toEqual([[fnrArret, 0], [gareArret, 410]]);
        expect(await prisma.tarifMatrice.count({ where: { ligneId: id } })).toBe(0); // pas de matrice créée par ce test
        expect((await demo.post(`/api/reseau/lignes/${id}/retour`)).status).toBe(409);
    });
});
describe("demande d'ouverture du retour à la gare", () => {
    it("envoyée à la gare de rattachement, visible d'elle seule, acceptée = retour activé", async () => {
        const c = await demo.post("/api/reseau/lignes").send({ ...ligne("ZZT-R2", false), villeArriveeId: wfi });
        lignes.push(c.body.id);
        const id = c.body.id;
        const d = await demo.post(`/api/reseau/lignes/${id}/demande-retour`).send({ message: "Retour Fianarantsoa → Tana le lendemain" });
        expect(d.status).toBe(201);
        expect(d.body.organisation.id).toBe(gareId);
        expect((await demo.post(`/api/reseau/lignes/${id}/demande-retour`).send({})).status).toBe(409); // déjà en attente
        // visibilité
        expect((await gare.get("/api/reseau/demandes-retour")).body.some((x) => x.id === d.body.id)).toBe(true);
        expect((await cpctrv.get("/api/reseau/demandes-retour")).body.some((x) => x.id === d.body.id)).toBe(false);
        expect((await autre.get("/api/reseau/demandes-retour")).body.some((x) => x.id === d.body.id)).toBe(false);
        // décision : seule la gare destinataire ; refus motivé
        expect((await cpctrv.put(`/api/reseau/demandes-retour/${d.body.id}`).send({ decision: "ACCEPTEE" })).status).toBe(404);
        expect((await demo.put(`/api/reseau/demandes-retour/${d.body.id}`).send({ decision: "ACCEPTEE" })).status).toBe(403);
        expect((await gare.put(`/api/reseau/demandes-retour/${d.body.id}`).send({ decision: "REFUSEE" })).status).toBe(400);
        const ok = await gare.put(`/api/reseau/demandes-retour/${d.body.id}`).send({ decision: "ACCEPTEE", reponse: "Créneau retour validé" });
        expect(ok.status).toBe(200);
        expect(ok.body.statut).toBe("ACCEPTEE");
        const l = await demo.get(`/api/reseau/lignes/${id}`);
        expect(l.body.retourActif).toBe(true);
        expect(l.body.retour).toHaveLength(2);
        expect((await gare.put(`/api/reseau/demandes-retour/${d.body.id}`).send({ decision: "REFUSEE", reponse: "x" })).status).toBe(409);
    });
    it("matrice tarifaire reprise en sens inverse à l'activation", async () => {
        // ligne importée du référentiel : aller seulement avec sa matrice
        const imp = await prisma.ligneReseau.findFirstOrThrow({ where: { retourActif: false, villeArriveeId: amo, cooperative: { codeReferentiel: { not: null } } }, include: { matrice: true } });
        const avant = imp.matrice.length;
        const { activerRetour } = await import("./routes/reseau.js");
        try {
            await prisma.$transaction((tx) => activerRetour(tx, imp.id));
            const m = await prisma.tarifMatrice.findMany({ where: { ligneId: imp.id } });
            expect(m).toHaveLength(avant * 2);
            const aller = m.find((x) => x.zoneDepartId === imp.matrice[0].zoneDepartId);
            const retour = m.find((x) => x.zoneDepartId === imp.matrice[0].zoneArriveeId);
            expect(retour.prixStandard).toBe(aller.prixStandard);
        }
        finally {
            // remise de la ligne importée dans son état d'origine (aller seulement)
            await prisma.tarifMatrice.deleteMany({ where: { ligneId: imp.id, id: { notIn: imp.matrice.map((x) => x.id) } } });
            await prisma.ligneArret.deleteMany({ where: { ligneId: imp.id, sens: "RETOUR" } });
            await prisma.ligneReseau.update({ where: { id: imp.id }, data: { retourActif: false } });
        }
    });
});
