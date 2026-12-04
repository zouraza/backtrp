/** Libellé court et description des articles CPP PAY. */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import { prisma } from "./db.js";
import { ascii, descriptionProduit, libelleCourtAuto } from "./payLibelles.js";
const tnr = { code: "TNR", name: "Antananarivo" };
const fnr = { code: "FNR", name: "Fianarantsoa" };
describe("génération (unitaire)", () => {
    it("entre deux villes : type + codes villes", () => {
        expect(libelleCourtAuto("TAXI_BROUSSE", { nom: "Gare routière d'Amoronankona", code: "GRV", city: tnr }, { nom: "Gare routière de Fianarantsoa", code: null, city: fnr })).toBe("TB TNR-FNR");
    });
    it("dans la même ville : arrêts raccourcis, 24 caractères max, ASCII", () => {
        const l = libelleCourtAuto("TAXI_BE", { nom: "Analakely", code: null, city: tnr }, { nom: "Ambohimanarina", code: null, city: tnr });
        expect(l.length).toBeLessThanOrEqual(24);
        expect(l).toMatch(/^TBE ANALAKEL[A-Z]*-AMBOHIMA[A-Z]*$/);
        expect(libelleCourtAuto("BUS_PERSONNEL", { nom: "Gare routière d'Ambodivona", code: null, city: tnr }, { nom: "Zone industrielle d'Ivato", code: null, city: tnr })).toMatch(/^BUS AMBODIVONA-INDUSTRI/);
        expect(ascii("Côté Évêché")).toBe("COTE EVECHE");
    });
    it("description concaténée", () => {
        const d = descriptionProduit({
            type: "TAXI_BROUSSE", typeAutre: null, ligneCode: "TB-TNR-FNR", ligneNom: "Antananarivo – Fianarantsoa (RN7)",
            depart: { nom: "Gare routière d'Amoronankona", code: "GRV", city: tnr }, arrivee: { nom: "Gare routière de Fianarantsoa", code: null, city: fnr },
            zoneDepart: "Z0 Antananarivo", zoneArrivee: "Z4 Fianarantsoa", distanceKm: 410, dureeMinutes: 600, cooperative: "Coop Démo Taxi-Brousse",
        });
        expect(d).toBe("Taxi-brousse · Ligne TB-TNR-FNR Antananarivo – Fianarantsoa (RN7) · Gare routière d'Amoronankona (Antananarivo) → Gare routière de Fianarantsoa (Fianarantsoa) · Zones Z0 Antananarivo → Z4 Fianarantsoa · 410 km · env. 10 h · Coop Démo Taxi-Brousse");
    });
});
describe("publication et personnalisation (API)", () => {
    const app = createApp();
    let demo;
    let autre;
    let tbId;
    let tbeId;
    const CODE = "TB-TNR-FNR-15";
    beforeAll(async () => {
        demo = request.agent(app);
        await demo.post("/api/auth/login").send({ username: "coop.demo", password: "demo1234" });
        autre = request.agent(app);
        await autre.post("/api/auth/login").send({ username: "coop.autre", password: "autre1234" });
        const lignes = (await demo.get("/api/reseau/lignes")).body;
        tbId = lignes.find((l) => l.code === "TB-TNR-FNR").id;
        tbeId = lignes.find((l) => l.code === "TBE-119").id;
        await prisma.payProduit.updateMany({ where: { ligneId: { in: [tbId, tbeId] } }, data: { libelleCourtManuel: false } });
        expect((await demo.post(`/api/reseau/lignes/${tbId}/publier`).send({})).status).toBe(200);
        expect((await demo.post(`/api/reseau/lignes/${tbeId}/publier`).send({})).status).toBe(200);
    });
    afterAll(async () => {
        await prisma.payProduit.updateMany({ where: { ligneId: { in: [tbId, tbeId] } }, data: { libelleCourtManuel: false } });
        await demo.post(`/api/reseau/lignes/${tbId}/publier`).send({});
    });
    it("chaque article publié a un libellé court unique dans sa ligne et une description", async () => {
        const p = await prisma.payProduit.findUniqueOrThrow({ where: { code: CODE } });
        expect(p.libelleCourt).toBe("TB TNR-WFI");
        expect(p.description).toContain("410 km");
        expect(p.description).toContain("env. 10 h");
        const tous = await prisma.payProduit.findMany({ where: { ligneId: tbId, statut: "PUBLIE" } });
        expect(new Set(tous.map((x) => x.libelleCourt)).size).toBe(tous.length);
        expect(tous.every((x) => x.libelleCourt.length <= 24 && /^[\x20-\x7E]+$/.test(x.libelleCourt))).toBe(true);
    });
    it("le libellé court saisi est conservé à la republication ; vide = retour à l'automatique", async () => {
        const p = await prisma.payProduit.findUniqueOrThrow({ where: { code: CODE } });
        const r = await demo.put(`/api/pay/produits/${p.id}/libelle-court`).send({ libelleCourt: "Tana-Fianar direct" });
        expect(r.body).toMatchObject({ libelleCourt: "TANA-FIANAR DIRECT", libelleCourtManuel: true });
        await demo.post(`/api/reseau/lignes/${tbId}/publier`).send({});
        expect((await prisma.payProduit.findUniqueOrThrow({ where: { code: CODE } })).libelleCourt).toBe("TANA-FIANAR DIRECT");
        const reset = await demo.put(`/api/pay/produits/${p.id}/libelle-court`).send({ libelleCourt: "" });
        expect(reset.body).toMatchObject({ libelleCourt: "TB TNR-WFI", libelleCourtManuel: false }); // rétabli immédiatement
    });
    it("valide la longueur et les caractères ; isolation entre coopératives", async () => {
        const p = await prisma.payProduit.findUniqueOrThrow({ where: { code: CODE } });
        expect((await demo.put(`/api/pay/produits/${p.id}/libelle-court`).send({ libelleCourt: "X".repeat(25) })).status).toBe(400);
        expect((await demo.put(`/api/pay/produits/${p.id}/libelle-court`).send({ libelleCourt: "Tana → Fianar" })).status).toBe(400);
        expect((await autre.put(`/api/pay/produits/${p.id}/libelle-court`).send({ libelleCourt: "PIRATE" })).status).toBe(404);
    });
    it("le catalogue renvoie libellé court et description", async () => {
        const cat = (await demo.get("/api/pay/catalogue")).body;
        const v = cat.catalogues.flatMap((c) => c.lignes.flatMap((l) => l.variantes)).find((x) => x.code === CODE);
        expect(v).toMatchObject({ libelleCourt: "TB TNR-WFI", libelleCourtManuel: false, description: expect.stringContaining("Gare routière d'Amoronankona") });
    });
});
