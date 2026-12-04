/**
 * Tests : services de la gare d'Amoronankona — commande de carte CPP EPASS (20 000 Ar) traitée par la gare,
 * émission à la validation, déclaration de perte qui désactive la carte ; annuaire des coopératives par activité.
 * Base de démo + add-demo-grv-services.ts requis. Écritures nettoyées.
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
let admin, demo, autre, gare, cpctrv;
let coopId, gareId, vehiculeId;
const demandes = [];
beforeAll(async () => {
    admin = await login("admin", "admin1234");
    demo = await login("coop.demo", "demo1234");
    autre = await login("coop.autre", "autre1234");
    gare = await login("gare.grv", "gare1234");
    cpctrv = await login("cpctrv", "cpctrv1234");
    coopId = (await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } })).id;
    gareId = (await prisma.organisation.findUniqueOrThrow({ where: { nom: "Gare routière d'Amoronankona" } })).id;
    const dotes = (await prisma.carteEpass.findMany({ where: { cooperativeId: coopId, titulaireType: "VEHICULE", statut: { in: ["ACTIVE", "SUSPENDUE"] } }, select: { titulaireId: true } })).map((c) => c.titulaireId);
    vehiculeId = (await prisma.vehicule.findFirstOrThrow({ where: { cooperativeId: coopId, id: { notIn: dotes } } })).id;
});
afterAll(async () => {
    await prisma.carteEpass.deleteMany({ where: { titulaireId: exiger(vehiculeId, "vehiculeId"), emiseLe: { gte: new Date(Date.now() - 3600000) } } });
    await prisma.demandeService.deleteMany({ where: { id: { in: demandes } } });
});
describe("carte CPP EPASS via les services de la gare", () => {
    it("service proposé aux coopératives de la gare ; émission directe interdite à la coopérative", async () => {
        const s = (await demo.get("/api/epass/service?titulaireType=VEHICULE")).body;
        expect(s.emission).toMatchObject({ prix: 20000, adhesionActive: true, gare: { id: gareId } });
        expect(s.perte).not.toBeNull();
        expect((await autre.get("/api/epass/service?titulaireType=VEHICULE")).body.emission).toBeNull(); // non rattachée à la gare
        expect((await demo.post("/api/epass").send({ titulaireType: "VEHICULE", titulaireId: vehiculeId })).status).toBe(403);
    });
    it("commande payée en caisse, validée par la gare : carte émise ; une seule carte par titulaire", async () => {
        const op = (await demo.get("/api/epass/service?titulaireType=VEHICULE")).body.emission.operationId;
        const d = await demo.post("/api/services/demandes").send({ operationId: op, refId: vehiculeId, modePaiement: "CAISSE_GARE", caisseId: gareId });
        expect(d.status).toBe(201);
        demandes.push(d.body.id);
        expect(d.body.montant).toBe(20000);
        expect((await demo.get(`/api/epass/service?titulaireType=VEHICULE&titulaireId=${vehiculeId}`)).body.enCours).toMatchObject({ numero: d.body.numero });
        expect((await demo.post("/api/services/demandes").send({ operationId: op, refId: vehiculeId, modePaiement: "CAISSE_GARE", caisseId: gareId })).status).toBe(409);
        // une autre organisation ne voit pas la commande
        expect((await cpctrv.get(`/api/services/demandes/${d.body.id}`)).status).toBe(404);
        expect((await gare.put(`/api/services/demandes/${d.body.id}/traitement`).field("statut", "VALIDEE")).status).toBe(409); // non payée
        expect((await gare.put(`/api/services/demandes/${d.body.id}/paiement`).send({ etape: "PAYE", reference: "CAISSE-ZZTEST" })).status).toBe(200);
        const v = await gare.put(`/api/services/demandes/${d.body.id}/traitement`).field("statut", "VALIDEE");
        expect(v.status).toBe(200);
        const carte = await prisma.carteEpass.findFirstOrThrow({ where: { titulaireId: vehiculeId, statut: "ACTIVE" } });
        expect(carte.cooperativeId).toBe(coopId);
        const apres = (await demo.get(`/api/services/demandes/${d.body.id}`)).body;
        expect(JSON.stringify(apres.etapes)).toContain(carte.numero);
        const again = await demo.post("/api/services/demandes").send({ operationId: op, refId: vehiculeId, modePaiement: "CAISSE_GARE", caisseId: gareId });
        expect(again.status).toBe(409);
        expect(again.body.error).toMatch(/déjà une carte/);
    });
    it("déclaration de perte : carte désactivée tout de suite", async () => {
        const op = (await demo.get("/api/epass/service?titulaireType=VEHICULE")).body.perte.operationId;
        const p = await demo.post("/api/services/demandes").send({ operationId: op, refId: vehiculeId });
        expect(p.status).toBe(201);
        demandes.push(p.body.id);
        expect(await prisma.carteEpass.count({ where: { titulaireId: vehiculeId, statut: { in: ["ACTIVE", "SUSPENDUE"] } } })).toBe(0);
        expect((await demo.post("/api/services/demandes").send({ operationId: op, refId: vehiculeId })).status).toBe(409); // plus de carte en service
    });
});
describe("annuaire des coopératives (Ma coopérative V2, super admin)", () => {
    it("filtre par activité, recherche et pagination côté serveur", async () => {
        expect((await demo.get("/api/coop-v2/annuaire")).status).toBe(403);
        const r = (await admin.get("/api/coop-v2/annuaire?activite=TAXI_BROUSSE&taille=12")).body;
        expect(r.total).toBe(r.parActivite.TAXI_BROUSSE);
        expect(r.items).toHaveLength(12);
        expect(r.items.every((c) => c.typesLignes.includes("TAXI_BROUSSE"))).toBe(true);
        const k = (await admin.get("/api/coop-v2/annuaire?q=kofiam")).body;
        expect(k.items.map((c) => c.name)).toEqual(["KOFIAM"]);
    });
});
