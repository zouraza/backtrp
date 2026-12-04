/** Tests d'intégration — nécessitent la base de démo (npm run db:seed). */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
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
async function login(username, password) {
    const agent = request.agent(app);
    const res = await agent.post("/api/auth/login").send({ username, password });
    expect(res.status).toBe(200);
    return agent;
}
describe("authentification", () => {
    it("refuse un mauvais mot de passe", async () => {
        const res = await request(app).post("/api/auth/login").send({ username: "coop.demo", password: "faux" });
        expect(res.status).toBe(401);
    });
    it("/me renvoie 401 sans session", async () => {
        expect((await request(app).get("/api/auth/me")).status).toBe(401);
    });
    it("/me renvoie l'utilisateur connecté", async () => {
        const agent = await login("coop.demo", "demo1234");
        const res = await agent.get("/api/auth/me");
        expect(res.body.user).toMatchObject({ username: "coop.demo", role: "COOPERATIVE", cooperativeName: "Coop Démo Taxi-Brousse" });
    });
});
describe("isolation entre coopératives", () => {
    let demo;
    let autre;
    beforeAll(async () => {
        demo = await login("coop.demo", "demo1234");
        autre = await login("coop.autre", "autre1234");
    });
    it("chaque coopérative ne voit que ses véhicules", async () => {
        const a = await demo.get("/api/vehicules?pageSize=100");
        const b = await autre.get("/api/vehicules?pageSize=100");
        expect(a.body.total).toBe(20);
        expect(b.body.total).toBe(5);
        expect(a.body.items.every((v) => v.numero.endsWith("TBA"))).toBe(true);
    });
    it("ne peut pas lire ni modifier le véhicule d'une autre coopérative", async () => {
        const other = (await autre.get("/api/vehicules")).body.items[0];
        expect((await demo.get(`/api/vehicules/${other.id}`)).status).toBe(404);
        expect((await demo.put(`/api/vehicules/${other.id}`).send({ statut: "MAINTENANCE" })).status).toBe(404);
    });
    it("ne renvoie pas imei / wallet à une coopérative", async () => {
        const v = (await demo.get("/api/vehicules")).body.items[0];
        expect(v).not.toHaveProperty("imei");
        expect(v).not.toHaveProperty("wallet");
    });
    it("l'admin voit imei", async () => {
        const admin = await login("admin", "admin1234");
        const v = (await admin.get("/api/vehicules")).body.items[0];
        expect(v).toHaveProperty("imei");
    });
    it("le statut HORS_SERVICE est bien renvoyé (un seul champ)", async () => {
        const res = await demo.get("/api/vehicules?statut=HORS_SERVICE");
        expect(res.body.total).toBe(1);
        expect(res.body.items[0].statut).toBe("HORS_SERVICE");
    });
    it("Ma coopérative renvoie un objet pré-rempli", async () => {
        const res = await demo.get("/api/cooperative");
        expect(Array.isArray(res.body)).toBe(false);
        expect(res.body.name).toBe("Coop Démo Taxi-Brousse");
    });
    it("détecte les papiers expirés", async () => {
        const res = await demo.get("/api/vehicules?search=1003");
        const assurance = res.body.items[0].papiers.find((p) => p.type === "ASSURANCE");
        expect(assurance.etat).toBe("EXPIRE");
        expect(res.body.items[0].papiersOk).toBe(false);
    });
});
