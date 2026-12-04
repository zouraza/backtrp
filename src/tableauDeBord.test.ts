/**
 * Tests : tableau de bord filtré et regroupé par type d'activité ; isolation par coopérative.
 * Base de démo + référentiel d'Amoronankona requis.
 */
import "dotenv/config";
import { beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import { prisma } from "./db.js";

const app = createApp();
async function login(username: string, password: string) {
  const agent = request.agent(app);
  expect((await agent.post("/api/auth/login").send({ username, password })).status).toBe(200);
  return agent;
}
type Agent = Awaited<ReturnType<typeof login>>;
let admin: Agent, demo: Agent, jovena: Agent;
let demoId: string;

beforeAll(async () => {
  admin = await login("admin", "admin1234");
  demo = await login("coop.demo", "demo1234");
  jovena = await login("jovena", "jovena1234");
  demoId = (await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } })).id;
});

describe("tableau de bord par activité", () => {
  it("super admin : coopératives, lignes et véhicules du taxi-brousse (référentiel compris)", async () => {
    const tout = (await admin.get("/api/tableau-de-bord")).body;
    const tb = (await admin.get("/api/tableau-de-bord?activite=TAXI_BROUSSE")).body;
    expect(tb.activite).toBe("TAXI_BROUSSE");
    expect(tb.kpi.cooperatives).toBeGreaterThanOrEqual(80);
    expect(tb.kpi.lignes).toBe(await prisma.ligneReseau.count({ where: { type: "TAXI_BROUSSE" } }));
    expect(tb.kpi.vehicules).toBe(await prisma.vehicule.count({ where: { typeActivite: "TAXI_BROUSSE" } }));
    expect(tb.kpi.allerSeul).toBeGreaterThanOrEqual(412);
    // les groupes couvrent tous les véhicules (activité renseignée ou non)
    const somme = tout.parActivite.reduce((s: number, g: { vehicules: number }) => s + g.vehicules, 0);
    expect(somme).toBe(tout.kpi.vehicules);
    expect(tout.parActivite.find((g: { activite: string }) => g.activite === "TAXI_BROUSSE").vehicules).toBe(tb.kpi.vehicules);
  });

  it("coopérative : ses seuls chiffres ; filtre inconnu = toutes activités", async () => {
    const r = (await demo.get("/api/tableau-de-bord?activite=INCONNUE")).body;
    expect(r.activite).toBeNull();
    expect(r.kpi.vehicules).toBe(await prisma.vehicule.count({ where: { cooperativeId: demoId } }));
    expect(r.kpi.cooperatives).toBe(1);
    // ?cooperativeId d'une autre coopérative ignoré
    const autre = await prisma.cooperative.findFirstOrThrow({ where: { codeReferentiel: "C-KOFIAM" } });
    expect((await demo.get(`/api/tableau-de-bord?cooperativeId=${autre.id}`)).body.kpi.vehicules).toBe(r.kpi.vehicules);
    expect((await jovena.get("/api/tableau-de-bord")).status).toBe(403);
  });
});
