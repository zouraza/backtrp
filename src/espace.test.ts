/**
 * Tests : espaces partenaire et organisation (tableau de bord, Mon espace, services, membres, vente, rapport)
 * et durée des prestations (date de fin calculée quand la prestation est terminée).
 * Isolation : un partenaire ne voit que ses adhérents et transactions, une organisation que ses coopératives rattachées.
 * Base de démo requise (… + add-demo-equipes.ts). Écritures nettoyées.
 */
import "dotenv/config";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import { prisma } from "./db.js";
import { finPrestation } from "./routes/services.js";

const app = createApp();
async function login(username: string, password: string) {
  const agent = request.agent(app);
  expect((await agent.post("/api/auth/login").send({ username, password })).status).toBe(200);
  return agent;
}
type Agent = Awaited<ReturnType<typeof login>>;
let admin: Agent, demo: Agent, jovena: Agent, cct: Agent, gare: Agent;
let jovenaId: string, cctId: string, gareId: string, coopId: string;
const demandes: string[] = [];
let opAvant: { id: string; dureeValeur: number | null; dureeUnite: "JOURS" | "MOIS" | "ANNEES" | null } | null = null;
let ficheAvant: { telephone: string | null; responsableNom: string | null } | null = null;

beforeAll(async () => {
  admin = await login("admin", "admin1234");
  demo = await login("coop.demo", "demo1234");
  jovena = await login("jovena", "jovena1234");
  cct = await login("cct.ambohimanambola", "cct1234");
  gare = await login("gare.grv", "gare1234");
  jovenaId = (await prisma.partenaire.findUniqueOrThrow({ where: { code: "JOVENA" } })).id;
  const c = await prisma.partenaire.findUniqueOrThrow({ where: { code: "CCT_AMBOHIMANAMBOLA" } });
  cctId = c.id;
  gareId = (await prisma.organisation.findUniqueOrThrow({ where: { nom: "Gare routière d'Amoronankona" } })).id;
  coopId = (await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } })).id;
  ficheAvant = await prisma.partenaire.findUniqueOrThrow({ where: { id: jovenaId }, select: { telephone: true, responsableNom: true } });
});

afterAll(async () => {
  await prisma.demandeService.deleteMany({ where: { id: { in: demandes } } });
  if (opAvant) await prisma.operationService.update({ where: { id: opAvant.id }, data: { dureeValeur: opAvant.dureeValeur, dureeUnite: opAvant.dureeUnite } });
  if (ficheAvant) await prisma.partenaire.update({ where: { id: jovenaId }, data: ficheAvant });
});

describe("accès aux espaces", () => {
  it("réservé aux partenaires, organisations et au super admin", async () => {
    expect((await demo.get("/api/espace/tableau-de-bord")).status).toBe(403);
    expect((await demo.get("/api/espace/membres")).status).toBe(403);
    expect((await admin.get("/api/espace/profil")).status).toBe(400); // l'admin choisit l'espace
    const a = await admin.get(`/api/espace/profil?partenaireId=${jovenaId}`);
    expect(a.status).toBe(200);
    expect(a.body.nom).toMatch(/Jovena/i);
  });

  it("Mon espace : chacun voit et modifie sa propre fiche", async () => {
    const p = await jovena.get("/api/espace/profil");
    expect(p.status).toBe(200);
    expect(p.body.id).toBe(jovenaId);
    expect(p.body.comptes.every((u: { username: string }) => u.username !== "cct.ambohimanambola")).toBe(true);
    // ?partenaireId d'un autre partenaire ignoré pour un compte partenaire
    expect((await jovena.get(`/api/espace/profil?partenaireId=${cctId}`)).body.id).toBe(jovenaId);
    const u = await jovena.put("/api/espace/profil").send({ telephone: "034 00 000 01", responsableNom: "Responsable test", paiementMode: "MOBILE_MONEY" });
    expect(u.status).toBe(400); // Mobile Money sans opérateur ni numéro
    const ok = await jovena.put("/api/espace/profil").send({ telephone: "034 00 000 01", responsableNom: "Responsable test" });
    expect(ok.status).toBe(200);
    expect(ok.body.telephone).toBe("034 00 000 01");
    const g = await gare.get("/api/espace/profil");
    expect(g.body.type).toBe("ORGANISATION");
    expect(g.body.id).toBe(gareId);
  });
});

describe("tableau de bord, services, membres", () => {
  it("partenaire : KPI de ses seules opérations et adhérents", async () => {
    const r = await jovena.get("/api/espace/tableau-de-bord");
    expect(r.status).toBe(200);
    const actifs = await prisma.membreService.count({ where: { adhesion: { partenaireId: jovenaId }, actif: true } });
    expect(r.body.kpi.membresActifs).toBe(actifs);
    expect(r.body.kpi.operations).toBe(await prisma.operationService.count({ where: { partenaireId: jovenaId, actif: true } }));
    expect(r.body.serie).toHaveLength(12);
    const s = await jovena.get("/api/espace/services");
    expect(s.body.operations.every((o: { partenaireId: string }) => o.partenaireId === jovenaId)).toBe(true);
  });

  it("partenaire : membres = adhérents de ses offres (pagination, recherche)", async () => {
    const r = await jovena.get("/api/espace/membres?statut=TOUS&taille=5");
    expect(r.status).toBe(200);
    expect(r.body.lignes.length).toBeLessThanOrEqual(5);
    const ids = r.body.lignes.map((l: { id: string }) => l.id);
    const autres = await prisma.membreService.count({ where: { id: { in: ids }, adhesion: { partenaireId: { not: jovenaId } } } });
    expect(autres).toBe(0);
    const vide = await jovena.get("/api/espace/membres?q=zzz-aucun");
    expect(vide.body.total).toBe(0);
  });

  it("organisation : membres = coopératives rattachées, leurs véhicules et chauffeurs", async () => {
    const rattachees = (await prisma.rattachement.findMany({ where: { organisationId: gareId } })).map((r) => r.cooperativeId);
    const c = await gare.get("/api/espace/membres?type=COOPERATIVE&statut=TOUS");
    expect(c.status).toBe(200);
    expect(c.body.lignes.every((l: { id: string }) => rattachees.includes(l.id))).toBe(true);
    const v = await gare.get("/api/espace/membres?type=VEHICULE&statut=TOUS&taille=100");
    const vs = await prisma.vehicule.findMany({ where: { id: { in: v.body.lignes.map((l: { id: string }) => l.id) } }, select: { cooperativeId: true } });
    expect(vs.every((x) => rattachees.includes(x.cooperativeId))).toBe(true);
    const d = await gare.get("/api/espace/tableau-de-bord");
    expect(d.body.kpi.cooperatives).toBe(rattachees.length);
  });
});

describe("vente : transactions, versements par coopérative, rapport mensuel", () => {
  it("partenaire : uniquement ses transactions ; totaux cohérents", async () => {
    const mois = new Date().toISOString().slice(0, 7);
    const t = await jovena.get(`/api/espace/transactions?mois=${mois}&taille=100`);
    expect(t.status).toBe(200);
    const ds = await prisma.demandeService.findMany({ where: { id: { in: t.body.lignes.map((l: { id: string }) => l.id) } }, select: { partenaireId: true } });
    expect(ds.every((d) => d.partenaireId === jovenaId)).toBe(true);
    const v = await jovena.get(`/api/espace/versements?mois=${mois}`);
    expect(v.status).toBe(200);
    expect(v.body.totaux.reste).toBe(v.body.totaux.du - v.body.totaux.regle);
    const annee = new Date().getUTCFullYear();
    const r = await jovena.get(`/api/espace/rapport-mensuel?annee=${annee}`);
    expect(r.body.mois).toHaveLength(12);
    expect(r.body.totaux.du).toBe(r.body.mois.reduce((s: number, m: { du: number }) => s + m.du, 0));
    const c = await cct.get(`/api/espace/transactions?mois=${mois}&taille=100`);
    const dc = await prisma.demandeService.findMany({ where: { id: { in: c.body.lignes.map((l: { id: string }) => l.id) } }, select: { partenaireId: true } });
    expect(dc.every((d) => d.partenaireId === cctId)).toBe(true);
  });

  it("organisation : versements des seules coopératives rattachées", async () => {
    const rattachees = (await prisma.rattachement.findMany({ where: { organisationId: gareId } })).map((r) => r.cooperativeId);
    const v = await gare.get("/api/espace/versements");
    expect(v.status).toBe(200);
    expect(v.body.lignes.every((l: { cooperative: { id: string } }) => rattachees.includes(l.cooperative.id))).toBe(true);
    expect((await gare.get("/api/espace/rapport-mensuel")).status).toBe(200);
  });
});

describe("durée des prestations", () => {
  it("calcul de la date de fin", () => {
    const d = new Date("2027-01-31T09:00:00Z");
    expect(finPrestation(d, { dureeValeur: 6, dureeUnite: "MOIS" })?.toISOString().slice(0, 10)).toBe("2027-07-31");
    expect(finPrestation(d, { dureeValeur: 10, dureeUnite: "JOURS" })?.toISOString().slice(0, 10)).toBe("2027-02-10");
    expect(finPrestation(d, { dureeValeur: 1, dureeUnite: "ANNEES" })?.toISOString().slice(0, 10)).toBe("2028-01-31");
    expect(finPrestation(d, { dureeValeur: null, dureeUnite: null })).toBeNull();
  });

  it("contrôle terminé : date de fin calculée, visible par le partenaire et la coopérative", async () => {
    const op = await prisma.operationService.findUniqueOrThrow({ where: { partenaireId_code: { partenaireId: cctId, code: "RDV-VISITE" } } });
    opAvant = { id: op.id, dureeValeur: op.dureeValeur, dureeUnite: op.dureeUnite };
    await prisma.operationService.update({ where: { id: op.id }, data: { dureeValeur: 6, dureeUnite: "MOIS" } });
    const v = await prisma.vehicule.findFirstOrThrow({ where: { cooperativeId: coopId } });
    const rdv = new Date("2026-11-10T07:00:00Z");
    const d = await prisma.demandeService.create({
      data: { numero: `SRV-ZZTEST-${Date.now()}`, cooperativeId: coopId, partenaireId: cctId, operationId: op.id, cible: "VEHICULE", refId: v.id, libelleCible: v.numero, statut: "VALIDEE", paiementStatut: "GRATUIT", rdvDebut: rdv, rdvFin: new Date(rdv.getTime() + 3600000) },
    });
    demandes.push(d.id);
    expect((await demo.put(`/api/services/demandes/${d.id}/terminer`).send({})).status).toBe(403);
    expect((await jovena.put(`/api/services/demandes/${d.id}/terminer`).send({})).status).toBe(404);
    expect((await cct.put(`/api/services/demandes/${d.id}/terminer`).send({ date: "2030-01-01" })).status).toBe(400);
    const r = await cct.put(`/api/services/demandes/${d.id}/terminer`).send({ date: "2026-11-10" });
    expect(r.status).toBe(200);
    expect(r.body.dateFinPrestation.slice(0, 10)).toBe("2027-05-10");
    expect((await cct.put(`/api/services/demandes/${d.id}/terminer`).send({})).status).toBe(409);
    const vueCoop = await demo.get(`/api/services/demandes/${d.id}`);
    expect(vueCoop.status).toBe(200);
    expect(JSON.stringify(vueCoop.body)).toContain("2027-05-10");
  });
});
