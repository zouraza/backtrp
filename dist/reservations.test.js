/**
 * Tests : sécurité de la coopérative, commissions système / coopérative, répartition par acteur,
 * lignes (libellé court, synchronisation), agenda des membres, réservations et API publique.
 * Base de démo requise (… + add-demo-reservations.ts). Écritures nettoyées.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import { prisma } from "./db.js";
import { repartition } from "./commissions.js";
const app = createApp();
async function login(username, password, expected = 200) {
    const agent = request.agent(app);
    expect((await agent.post("/api/auth/login").send({ username, password })).status).toBe(expected);
    return agent;
}
let admin, demo, autre;
let demoId;
const P = "zztest";
const creees = [];
async function departLibre(cooperativeId) {
    const deps = await prisma.planningDeparture.findMany({
        where: { cooperativeId, statut: { in: ["PREVU", "AFFECTE"] }, date: { gte: new Date(Date.now() + 2 * 86400000) }, ligne: { destination: { name: "Fianarantsoa" } } },
        include: { _count: { select: { places: true } } },
        orderBy: { date: "asc" },
    });
    return deps.find((d) => d._count.places === 0);
}
beforeAll(async () => {
    admin = await login("admin", "admin1234");
    demo = await login("coop.demo", "demo1234");
    autre = await login("coop.autre", "autre1234");
    demoId = (await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } })).id;
    await prisma.user.deleteMany({ where: { username: { startsWith: P } } });
});
afterAll(async () => {
    await prisma.reservation.deleteMany({ where: { id: { in: creees } } });
    await prisma.user.deleteMany({ where: { username: { startsWith: P } } });
    await prisma.membreAgenda.deleteMany({ where: { titre: { startsWith: P } } });
    await prisma.apiClient.deleteMany({ where: { nom: { startsWith: P } } });
    await prisma.cooperative.update({ where: { id: demoId }, data: { reseauCppActive: false } });
});
describe("sécurité de la coopérative", () => {
    it("comptes : création d'un agent, désactivation (connexion refusée), garde d'un gestionnaire", async () => {
        const c = await demo.post("/api/coop-v2/securite/comptes").send({ username: `${P}.agent`, displayName: "Agent test", role: "AGENT" });
        expect(c.status).toBe(201);
        const agent = await login(`${P}.agent`, c.body.motDePasseTemporaire);
        expect((await agent.get("/api/coop-v2/securite")).status).toBe(403);
        expect((await autre.put(`/api/coop-v2/securite/comptes/${c.body.id}`).send({ actif: false })).status).toBe(404);
        expect((await demo.put(`/api/coop-v2/securite/comptes/${c.body.id}`).send({ actif: false })).body.actif).toBe(false);
        await login(`${P}.agent`, c.body.motDePasseTemporaire, 403);
        const moi = (await demo.get("/api/coop-v2/securite")).body;
        expect((await demo.put(`/api/coop-v2/securite/comptes/${moi.moi}`).send({ actif: false })).status).toBe(409);
    });
    it("politique : longueur minimale du mot de passe appliquée au changement", async () => {
        expect((await demo.put("/api/coop-v2/securite").send({ mdpLongueurMin: 4, sessionHeures: 12 })).status).toBe(400);
        const c = await demo.post("/api/coop-v2/securite/comptes").send({ username: `${P}.mdp`, displayName: "Mdp test", role: "AGENT" });
        await demo.put("/api/coop-v2/securite").send({ mdpLongueurMin: 12, sessionHeures: 8 });
        const a = await login(`${P}.mdp`, c.body.motDePasseTemporaire);
        expect((await a.post("/api/auth/password").send({ currentPassword: c.body.motDePasseTemporaire, newPassword: "abcdefgh12" })).status).toBe(400);
        expect((await a.post("/api/auth/password").send({ currentPassword: c.body.motDePasseTemporaire, newPassword: "abcdefgh1234" })).status).toBe(200);
        await demo.put("/api/coop-v2/securite").send({ mdpLongueurMin: 8, sessionHeures: 12 });
    });
    it("page Facebook et moyen de paiement validés", async () => {
        expect((await demo.put("/api/coop-v2/profil").send({ facebookUrl: "https://example.com/x" })).status).toBe(400);
        expect((await demo.put("/api/coop-v2/profil").send({ paiementMode: "MOBILE_MONEY", paiementOperateur: null, paiementNumero: null })).status).toBe(400);
        expect((await demo.get("/api/coop-v2/profil")).body.facebookUrl).toBe("https://www.facebook.com/coopdemo.taxibrousse");
    });
});
describe("commissions système et coopérative", () => {
    it("catégories, réseau CPP facultatif activable avec les conditions, déduction de recette", async () => {
        const list = (await demo.get("/api/coop-v2/commissions/consolidees")).body;
        expect(list.filter((c) => c.categorie === "SYSTEME").map((c) => c.organisation?.sigle ?? c.type).sort()).toEqual(["CPCTRV", "EN_LIGNE", "GRV", "RESEAU_CPP"]);
        expect(list.find((c) => c.type === "RESEAU_CPP")).toMatchObject({ obligatoire: false, enAttenteActivation: true, actif: false });
        const conditions = (await demo.get("/api/coop-v2/conditions")).body;
        expect((await demo.post("/api/coop-v2/reseau-cpp").send({ activer: true })).status).toBe(400);
        expect((await demo.post("/api/coop-v2/reseau-cpp").send({ activer: true, accepte: true, version: conditions.version })).status).toBe(200);
        expect((await demo.get("/api/coop-v2/commissions/consolidees")).body.find((c) => c.type === "RESEAU_CPP")?.actif).toBe(true);
        expect((await demo.put("/api/coop-v2/commissions/EN_LIGNE/deduction").send({ deduiteRecette: false })).status).toBe(400);
        expect((await demo.put("/api/coop-v2/commissions/GUICHET/deduction").send({ deduiteRecette: true })).body.deduiteRecette).toBe(true);
        expect((await autre.post("/api/coop-v2/reseau-cpp").send({ activer: true })).status).toBe(409);
    });
    it("répartition par acteur : système, coopérative, chauffeur, propriétaire", () => {
        const c = (o) => ({ cle: o.libelle, source: "CPP", type: null, organisation: null, mode: "POURCENTAGE", canal: "TOUS", actif: true, obligatoire: true, deduiteRecette: true, enAttenteActivation: false, specifique: true, ...o });
        const list = [c({ libelle: "GRV", categorie: "SYSTEME", valeur: 1.3 }), c({ libelle: "Coop", categorie: "COOPERATIVE", valeur: 5 }), c({ libelle: "Revendeur", categorie: "COOPERATIVE", valeur: 5, canal: "GARE", deduiteRecette: false })];
        const r = repartition(list, { partChauffeurMode: "POURCENTAGE", partChauffeurValeur: 10, versementChauffeurActif: true, versementProprietaireActif: true }, 40000, 10, "GARE", "la coopérative");
        expect(r.recette).toBe(400000);
        expect(r.systeme.total).toBe(5200);
        expect(r.cooperative).toMatchObject({ totalDeduit: 20000, aRegler: 20000 });
        expect(r.gains).toMatchObject({ chauffeur: 40000, proprietaire: 314800 });
        expect(r.versements.find((v) => v.beneficiaire === "PROPRIETAIRE")?.montant).toBe(334800);
        const parDefaut = repartition(list, { partChauffeurMode: "POURCENTAGE", partChauffeurValeur: 10, versementChauffeurActif: false, versementProprietaireActif: false }, 40000, 10, "GARE", "la coopérative");
        expect(parDefaut.versements.map((v) => v.beneficiaire)).toEqual(["PLATEFORME", "COOPERATIVE"]);
        expect(parDefaut.versements[1].montant).toBe(394800);
    });
    it("simulation d'un modèle : nombre de personnes et entité de versement du véhicule (gare)", async () => {
        const v = await prisma.modeleVersement.findFirstOrThrow({ where: { cooperativeId: demoId, beneficiaire: "PROPRIETAIRE" } });
        const veh = await prisma.vehicule.findFirstOrThrow({ where: { cooperativeId: demoId, entiteVersement: "GARE" } });
        const s = (await demo.post(`/api/coop-v2/versements/${v.id}/repartition`).send({ prix: 45000, nbPersonnes: 12, canal: "GARE", vehiculeId: veh.id })).body;
        expect(s.recette).toBe(540000);
        expect(s.payeur).toBe("la gare GRV");
        expect((await autre.post(`/api/coop-v2/versements/${v.id}/repartition`).send({ prix: 1, nbPersonnes: 1 })).status).toBe(404);
    });
    it("le véhicule ne peut verser que par une gare de rattachement", async () => {
        const veh = await prisma.vehicule.findFirstOrThrow({ where: { cooperativeId: demoId } });
        const att = await prisma.organisation.findFirstOrThrow({ where: { sigle: "ATT" } });
        expect((await demo.put(`/api/v2/vehicules/${veh.id}`).send({ entiteVersement: "GARE", organisationVersementId: att.id })).status).toBe(400);
    });
});
describe("lignes, modèles, agenda", () => {
    it("libellé court 10 + 10 caractères, synchronisation du catalogue, sièges premium par l'admin", async () => {
        const l = (await demo.get("/api/reseau/lignes")).body.find((x) => x.code === "TB-TNR-FNR");
        expect(l.libelleCourt).toBe("ANTANANARI -> FIANARANTS");
        expect(l.publication.produitsPublies).toBeGreaterThan(0);
        const sync = (await demo.post("/api/pay/synchroniser").send({})).body;
        expect(sync.resultats.find((r) => r.code === "TB-TNR-FNR").statut).toBe("SYNCHRONISEE");
        expect(sync.resultats.find((r) => r.code === "BUS-ZI").statut).toBe("IGNOREE");
        const m = await prisma.vehicleModel.findFirstOrThrow();
        expect((await demo.put(`/api/v2/vehicle-models/${m.id}/premium`).send({ placesPremium: [1] })).status).toBe(403);
        expect((await admin.put(`/api/v2/vehicle-models/${m.id}/premium`).send({ placesPremium: [99] })).status).toBe(400);
    });
    it("agenda : indisponibilité d'un chauffeur avec départs en conflit ; isolation", async () => {
        const dep0 = await prisma.planningDeparture.findFirstOrThrow({ where: { cooperativeId: demoId, date: { gte: new Date() } }, orderBy: { date: "asc" } });
        const ch = await prisma.chauffeur.findFirstOrThrow({ where: { cooperativeId: demoId } });
        const dep = await prisma.planningDeparture.update({ where: { id: dep0.id }, data: { chauffeurId: ch.id } });
        const d = dep.date.toISOString().slice(0, 10);
        const r = await demo.post(`/api/membres/chauffeurs/${dep.chauffeurId}/agenda`).send({ type: "INDISPONIBILITE", titre: `${P} congé`, debut: `${d}T00:00:00Z`, fin: `${d}T23:00:00Z` });
        expect(r.status).toBe(201);
        expect(r.body.conflits.length).toBeGreaterThan(0);
        expect((await autre.get(`/api/membres/chauffeurs/${dep.chauffeurId}/agenda`)).status).toBe(404);
        expect((await demo.delete(`/api/membres/chauffeurs/${dep.chauffeurId}/agenda/${r.body.id}`)).status).toBe(200);
        expect((await demo.get(`/api/membres/chauffeurs/${dep.chauffeurId}/planning?mois=${d.slice(0, 7)}`)).body.items.length).toBeGreaterThan(0);
        await prisma.planningDeparture.update({ where: { id: dep0.id }, data: { chauffeurId: dep0.chauffeurId } });
    });
});
describe("réservations", () => {
    it("recherche limitée à sa coopérative ; tarif enfant, premium et paiement différé", async () => {
        const dep = await departLibre(demoId);
        const date = dep.date.toISOString().slice(0, 10);
        const tnr = await prisma.city.findUniqueOrThrow({ where: { code: "TNR" } });
        const r = (await demo.get(`/api/reservations/recherche?depart=TNR&arrivee=WFI&date=${date}`)).body;
        expect(r.departs.some((x) => x.departureId === dep.id)).toBe(true);
        expect((await autre.get(`/api/reservations/recherche?depart=${tnr.id}&arrivee=FNR&date=${date}`)).body.departs).toHaveLength(0);
        expect((await autre.get(`/api/reservations/departs/${dep.id}/plan`)).status).toBe(404);
        const plan = (await demo.get(`/api/reservations/departs/${dep.id}/plan`)).body;
        const premium = plan.schema.premium[0];
        const normal = plan.schema.capacite;
        const t = plan.tarif;
        const opt = plan.options[0];
        const res = await demo.post("/api/reservations").send({
            departureId: dep.id,
            client: { nom: "Client Test", telephone: "+261 34 00 000 99" },
            passagers: [{ siege: premium, nom: "Adulte Premium", tarif: "STANDARD" }, { siege: normal, nom: "Enfant", tarif: "ENFANT" }],
            options: [{ optionId: opt.id, quantite: 2 }],
            modeReglement: "PAIEMENT_DIFFERE",
        });
        expect(res.status).toBe(201);
        creees.push(res.body.id);
        const adulte = plan.hauteSaison ? t.hauteSaison : t.standard;
        expect(res.body.montantBillets).toBe(adulte + t.supplementPremium + t.enfant);
        expect(res.body.montantOptions).toBe(opt.prix * 2);
        expect(res.body).toMatchObject({ reglementStatut: "EN_ATTENTE", canal: "GUICHET" });
        expect(new Date(res.body.echeance).getTime()).toBeGreaterThan(Date.now() + 23 * 3600000);
        // siège déjà pris
        const conflit = await demo.post("/api/reservations").send({ departureId: dep.id, client: { nom: "Autre", telephone: "+261 34 00 000 98" }, passagers: [{ siege: premium, nom: "Xavier" }], modeReglement: "ESPECES" });
        expect(conflit.status).toBe(409);
        // relance, paiement, puis annulation : le siège est libéré
        expect((await demo.post(`/api/reservations/${res.body.id}/relance`)).body.relances).toBe(1);
        expect((await autre.post(`/api/reservations/${res.body.id}/relance`)).status).toBe(404);
        expect((await demo.put(`/api/reservations/${res.body.id}/paiement`).send({ reference: "MVOLA-123" })).body.etat).toBe("PAYE");
        const a = (await demo.post(`/api/reservations/${res.body.id}/annuler`).send({ motif: "Test annulation" })).body;
        expect(a).toMatchObject({ statut: "ANNULEE", reglementStatut: "REMBOURSE", etat: "A_REMBOURSER" });
        expect((await demo.get(`/api/reservations/departs/${dep.id}/plan`)).body.occupes).not.toContain(premium);
    });
    it("modes de paiement activés et paiement en retard visible", async () => {
        await demo.put("/api/reservations-parametres").send({ modesPaiement: ["ESPECES"], delaiHeures: 24 });
        const dep = await departLibre(demoId);
        const body = { departureId: dep.id, client: { nom: "Client Test", telephone: "+261 34 00 000 97" }, passagers: [{ siege: 1, nom: "Passager" }], modeReglement: "MOBILE_MONEY" };
        expect((await demo.post("/api/reservations").send(body)).status).toBe(400);
        await demo.put("/api/reservations-parametres").send({ modesPaiement: ["ESPECES", "MOBILE_MONEY", "PAIEMENT_DIFFERE", "VIREMENT", "BON_ACHAT"], delaiHeures: 24 });
        const enRetard = (await demo.get("/api/reservations?etat=EN_RETARD")).body;
        expect(enRetard.total).toBeGreaterThan(0);
        expect(enRetard.items.every((r) => r.etat === "EN_RETARD")).toBe(true);
        expect((await autre.get("/api/reservations")).body.total).toBe(0);
        const stats = (await demo.get("/api/reservations-stats")).body;
        expect(stats.totaux.reservations).toBeGreaterThan(0);
        expect(stats.parCanal.length).toBeGreaterThan(0);
    });
    it("tableau planning par destination : véhicules et personnes par jour", async () => {
        const d = (await demo.get("/api/planning-destinations?mois=2026-11")).body;
        expect(d.jours).toBe(30);
        const fnr = d.lignes.find((l) => l.destination === "Fianarantsoa");
        expect(fnr.total.reserves).toBeGreaterThan(0);
        expect((await autre.get("/api/planning-destinations?mois=2026-11")).body.lignes.every((l) => l.total.reserves === 0)).toBe(true);
    });
});
describe("API publique de réservation", () => {
    it("clé gérée par le super admin ; disponibilités, réservation, consultation, annulation", async () => {
        expect((await demo.get("/api/admin/api-clients")).status).toBe(403);
        const c = await admin.post("/api/admin/api-clients").send({ nom: `${P} appli`, cooperativeIds: [demoId] });
        expect(c.status).toBe(201);
        const cle = c.body.cle;
        expect((await request(app).get("/api/public/v1/disponibilites")).status).toBe(401);
        const dep = await departLibre(demoId);
        const date = dep.date.toISOString().slice(0, 10);
        const dispo = await request(app).get(`/api/public/v1/disponibilites?depart=TNR&arrivee=FNR&date=${date}`).set("X-API-Key", cle);
        expect(dispo.status).toBe(200);
        expect(dispo.body.departs.length).toBeGreaterThan(0);
        const r = await request(app)
            .post("/api/public/v1/reservations")
            .set("X-API-Key", cle)
            .send({ departureId: dep.id, client: { nom: "Client API", telephone: "+261 34 00 000 96" }, passagers: [{ siege: 2, nom: "Client API" }], modeReglement: "PAIEMENT_DIFFERE" });
        expect(r.status).toBe(201);
        expect(r.body.paiement.etat).toBe("EN_ATTENTE");
        const res = await prisma.reservation.findUniqueOrThrow({ where: { numero: r.body.numero } });
        creees.push(res.id);
        expect(res).toMatchObject({ canal: "API", source: `${P} appli` });
        expect((await request(app).get(`/api/public/v1/reservations/${r.body.numero}`).set("X-API-Key", cle)).body.numero).toBe(r.body.numero);
        expect((await request(app).post(`/api/public/v1/reservations/${r.body.numero}/annuler`).set("X-API-Key", cle).send({})).body.statut).toBe("ANNULEE");
        // désactivation
        await admin.put(`/api/admin/api-clients/${c.body.id}`).send({ nom: `${P} appli`, cooperativeIds: [demoId], actif: false });
        expect((await request(app).get(`/api/public/v1/disponibilites?depart=TNR&arrivee=FNR&date=${date}`).set("X-API-Key", cle)).status).toBe(403);
    });
});
