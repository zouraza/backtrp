/**
 * Tests du cycle d'un départ : gestion (téléphones masqués), annulation, manifeste + versement,
 * clôture → quitus ATT (contrôles, validation, QR), partage public, isolation.
 * Base de démo requise (… + add-demo-departs.ts). Le départ de test est supprimé à la fin.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import { prisma } from "./db.js";
import { masquerTel, nomPassager } from "./routes/departs.js";
const app = createApp();
async function login(username, password) {
    const agent = request.agent(app);
    expect((await agent.post("/api/auth/login").send({ username, password })).status).toBe(200);
    return agent;
}
let admin, demo, autre, att, jovena;
let depId;
let annuleId;
const DATE = "2027-01-20";
async function nettoyer(ids) {
    const deps = await prisma.planningDeparture.findMany({ where: { id: { in: ids } }, include: { manifeste: { include: { quitus: true } } } });
    for (const d of deps) {
        const q = d.manifeste?.quitus;
        if (q) {
            await prisma.quitus.delete({ where: { id: q.id } });
            if (q.demandeId)
                await prisma.demandeService.delete({ where: { id: q.demandeId } });
        }
        await prisma.demandeVersement.deleteMany({ where: { departureId: d.id } });
        if (d.manifeste)
            await prisma.manifest.delete({ where: { id: d.manifeste.id } });
        await prisma.reservation.deleteMany({ where: { departureId: d.id } });
        await prisma.planningDeparture.delete({ where: { id: d.id } });
    }
}
beforeAll(async () => {
    admin = await login("admin", "admin1234");
    demo = await login("coop.demo", "demo1234");
    autre = await login("coop.autre", "autre1234");
    att = await login("att.services", "att1234");
    jovena = await login("jovena", "jovena1234");
    const coop = await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } });
    const old = await prisma.planningDeparture.findMany({ where: { cooperativeId: coop.id, date: new Date(`${DATE}T00:00:00Z`), heure: { in: ["05:15", "05:45"] } }, select: { id: true } });
    await nettoyer(old.map((o) => o.id));
    const ligne = await prisma.ligne.findFirstOrThrow({ where: { cooperativeId: coop.id, destination: { name: "Fianarantsoa" } } });
    depId = (await demo.post("/api/planning/departures").send({ ligneId: ligne.id, date: DATE, heure: "05:15" })).body.id;
    annuleId = (await demo.post("/api/planning/departures").send({ ligneId: ligne.id, date: DATE, heure: "05:45" })).body.id;
    const dispo = (await demo.get(`/api/planning/available?date=${DATE}`)).body;
    const v = dispo.vehicules.filter((x) => x.disponible);
    const c = dispo.chauffeurs.filter((x) => x.disponible);
    await demo.put(`/api/planning/departures/${depId}`).send({ vehiculeId: v[0].id, chauffeurId: c[0].id });
    await demo.put(`/api/planning/departures/${annuleId}`).send({ vehiculeId: v[1].id });
    for (const id of [depId, annuleId]) {
        const r = await demo.post("/api/reservations").send({
            departureId: id,
            client: { nom: "RABE Hery", telephone: "+261 34 12 345 67" },
            passagers: [{ siege: 3, nom: "RABE", prenom: "Hery", cin: "101211223344" }, { siege: 4, nom: "RABE", prenom: "Soa", telephone: "+261 33 98 765 43", tarif: "ENFANT" }],
            modeReglement: "ESPECES",
        });
        expect(r.status).toBe(201);
    }
});
afterAll(() => nettoyer([depId, annuleId]));
describe("gestion d'un départ", () => {
    it("masquage : 5 premiers et 2 derniers caractères ; initiale du prénom", () => {
        expect(masquerTel("+261 34 12 345 67", false)).toBe("+2613••••••67");
        expect(masquerTel("+261 34 12 345 67", true)).toBe("+261 34 12 345 67");
        expect(nomPassager({ nom: "Rabe", prenom: "hery" })).toBe("H. RABE");
    });
    it("liste du jour : réservés / capacité ; fiche du départ, téléphones en clair pour le super admin seulement", async () => {
        const jour = (await demo.get(`/api/planning/day?date=${DATE}`)).body.find((d) => d.id === depId);
        expect(jour).toMatchObject({ reserves: 2 });
        expect(jour.capacite).toBeGreaterThan(0);
        const g = (await demo.get(`/api/departs/${depId}`)).body;
        expect(g.stats).toMatchObject({ reserves: 2, reservations: 1 });
        expect(g.passagers[0]).toMatchObject({ siege: 3, nom: "H. RABE", cin: "101211223344", telephone: "+2613••••••67" });
        expect(g.passagers[1].telephone).toBe("+2613••••••43");
        expect((await admin.get(`/api/departs/${depId}`)).body.passagers[0].telephone).toBe("+261 34 12 345 67");
        expect((await autre.get(`/api/departs/${depId}`)).status).toBe(404);
    });
    it("annulation avec raison : réservations annulées, places libérées", async () => {
        expect((await demo.post(`/api/departs/${annuleId}/annuler`).send({})).status).toBe(400);
        const r = await demo.post(`/api/departs/${annuleId}/annuler`).send({ motif: "Panne du véhicule" });
        expect(r.body.reservationsAnnulees).toBe(1);
        expect((await demo.get(`/api/departs/${annuleId}`)).body).toMatchObject({ statut: "ANNULE", annuleMotif: "Panne du véhicule", stats: { reserves: 0 } });
        expect((await demo.post(`/api/departs/${annuleId}/manifeste`).send({})).status).toBe(409);
    });
});
describe("manifeste, versement, clôture, quitus", () => {
    it("départ imminent : manifeste (ordre de mission) et demande de versement", async () => {
        expect((await demo.post(`/api/departs/${depId}/cloturer`).send({})).status).toBe(409); // pas de manifeste
        const r = await demo.post(`/api/departs/${depId}/manifeste`).send({});
        expect(r.status).toBe(201);
        expect((await demo.post(`/api/departs/${depId}/manifeste`).send({})).status).toBe(409);
        const m = (await demo.get(`/api/manifestes/${r.body.manifeste.id}`)).body;
        expect(m.passagers).toHaveLength(2);
        expect(m.passagers[0].telephone).toBe("+2613••••••67");
        expect(m.trajet.destination).toBe("Fianarantsoa");
        expect(m.chauffeur.nom).toBeTruthy();
        const pub = await request(app).get(`/api/partage/manifeste/${r.body.manifeste.jeton}`);
        expect(pub.status).toBe(200);
        expect(pub.body.passagers[0].nomAffiche).toBe("H. RABE");
        expect((await request(app).get("/api/partage/manifeste/inconnu")).status).toBe(404);
        const v = (await demo.get("/api/versements?statut=A_VERSER")).body.items.find((x) => x.departure.id === depId);
        expect(v.recette).toBe(r.body.versement.recette);
        expect(v.repartition.versements.length).toBeGreaterThan(0);
        expect((await demo.get(`/api/departs/${depId}`)).body.statut).toBe("PARTI");
    });
    it("clôture après versement : quitus à contrôler, papiers en contrôle automatique", async () => {
        expect((await demo.post(`/api/departs/${depId}/cloturer`).send({})).status).toBe(409); // versement non fait
        const v = await prisma.demandeVersement.findUniqueOrThrow({ where: { departureId: depId } });
        expect((await autre.put(`/api/versements/${v.id}/verser`).send({ reference: "X1" })).status).toBe(404);
        expect((await demo.put(`/api/versements/${v.id}/verser`).send({ reference: "MVOLA-77" })).body.statut).toBe("VERSE");
        const c = await demo.post(`/api/departs/${depId}/cloturer`).send({});
        expect(c.status).toBe(201);
        const q = (await demo.get(`/api/quitus/${c.body.quitus.id}`)).body;
        expect(q.statut).toBe("A_CONTROLER");
        expect(q.papiers.every((p) => p.auto)).toBe(true);
        expect(q.controles.map((x) => `${x.code}:${x.statut}`)).toEqual(["ETAT_GENERAL:A_FAIRE", "HAUTEUR_BAGAGES:A_FAIRE", "CARBURANT:A_FAIRE", "PNEUS:A_FAIRE", "ALCOOLEMIE:A_FAIRE"]);
        expect((await demo.put(`/api/quitus/${q.id}/controles`).send({ controles: [] })).status).toBe(403);
        expect((await jovena.get(`/api/quitus/${q.id}`)).status).toBe(404); // autre partenaire
    });
    it("l'ATT contrôle et valide : QR / lien de partage du quitus", async () => {
        const q = (await att.get("/api/quitus?statut=A_CONTROLER")).body.find((x) => x.depart.date === DATE);
        expect(q).toBeTruthy();
        const papiersOk = q.papiers.every((p) => p.statut === "OK");
        expect((await att.post(`/api/quitus/${q.id}/decision`).send({ decision: "VALIDER" })).status).toBe(409); // contrôles à faire
        // cohérence : le quitus est une demande du back office ; il se décide depuis son contrôle, pas par le traitement générique
        const demandeId = (await prisma.quitus.findUniqueOrThrow({ where: { id: q.id } })).demandeId;
        const generique = await att.put(`/api/services/demandes/${demandeId}/traitement`).field("statut", "VALIDEE");
        expect(generique.status).toBe(409);
        expect(generique.body.error).toMatch(/contrôle/);
        const opQuitus = await prisma.operationService.findFirstOrThrow({ where: { code: "QUITUS", partenaire: { code: "ATT" } } });
        const v = await prisma.vehicule.findFirstOrThrow({ where: { cooperative: { name: "Coop Démo Taxi-Brousse" } } });
        const manuelle = await demo.post("/api/services/demandes").send({ operationId: opQuitus.id, refId: v.id });
        expect(manuelle.status).toBe(409);
        expect(manuelle.body.error).toMatch(/clôture du départ/);
        const att0 = (await demo.get("/api/services/partenaires")).body.find((p) => p.code === "ATT");
        expect(att0?.operations.some((o) => o.code === "QUITUS")).toBe(false);
        const ctl = await att.put(`/api/quitus/${q.id}/controles`).send({ controles: q.controles.map((c) => ({ code: c.code, statut: "OK" })) });
        expect(ctl.body.demande.statut).toBe("EN_COURS");
        const d = await att.post(`/api/quitus/${q.id}/decision`).send({ decision: "VALIDER" });
        if (!papiersOk) {
            expect(d.status).toBe(409);
            return;
        }
        expect(d.body).toMatchObject({ statut: "VALIDE", demande: { statut: "VALIDEE" } });
        expect(d.body.jeton).toBeTruthy();
        const pub = await request(app).get(`/api/partage/quitus/${d.body.jeton}`);
        expect(pub.body).toMatchObject({ numero: q.numero, statut: "VALIDE" });
        expect((await att.post(`/api/quitus/${q.id}/decision`).send({ decision: "REFUSER", motif: "trop tard" })).status).toBe(409);
    });
});
