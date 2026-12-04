/**
 * Démo « départs » (idempotent) — passe par l'API :
 *  - services de l'ATT : quitus, déplacement spécial, exploitation d'une nouvelle ligne ;
 *  - passagers enrichis (prénom, CIN), montées à un arrêt intermédiaire ;
 *  - un départ du jour affecté et rempli, un départ parti (manifeste + versement à faire),
 *    un départ versé et clôturé (quitus à contrôler par l'ATT).
 */
import "dotenv/config";
import request from "supertest";
import { createApp } from "../../src/app.js";
import { prisma } from "../../src/db.js";

const app = createApp();
async function login(username: string, password: string) {
  const agent = request.agent(app);
  const r = await agent.post("/api/auth/login").send({ username, password });
  if (r.status !== 200) throw new Error(`Connexion ${username} impossible`);
  return agent;
}
function ok(r: request.Response, what: string) {
  if (r.status >= 300) throw new Error(`${what} : ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const PRENOMS = ["Jean", "Marie", "Paul", "Lalao", "Hery", "Nirina", "Tiana", "Fara", "Mamy", "Soa", "Kanto", "Fidy", "Noro", "Toky"];

async function main() {
  const demo = await login("coop.demo", "demo1234");
  const coop = await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } });

  // 1. Services de l'ATT
  const att = await prisma.partenaire.findUniqueOrThrow({ where: { code: "ATT" } });
  for (const o of [
    { code: "QUITUS", libelle: "Quitus de départ (contrôle du véhicule)", typeDemande: "Quitus", cible: "VEHICULE" as const, conditionsCommerciales: "Créé automatiquement à la clôture d'un départ : papiers contrôlés d'office, contrôles visuels par l'opérateur ATT." },
    { code: "DEPLACEMENT-SPECIAL", libelle: "Autorisation de déplacement spécial", typeDemande: "Déplacement spécial", cible: "VEHICULE" as const, piecesRequises: ["Ordre de mission", "Liste des passagers"] },
    { code: "NOUVELLE-LIGNE", libelle: "Demande d'exploitation d'une nouvelle ligne", typeDemande: "Exploitation de ligne", cible: "COOPERATIVE" as const, piecesRequises: ["Itinéraire et arrêts", "Liste des véhicules affectés"], delaiJours: 30 },
  ]) {
    const ex = await prisma.operationService.findFirst({ where: { partenaireId: att.id, code: o.code } });
    if (!ex) await prisma.operationService.create({ data: { partenaireId: att.id, type: "DEMANDE", gratuit: true, ...o } });
  }

  // 2. Passagers : prénom et CIN, en séparant « NOM Prénom »
  const sans = await prisma.reservationPassager.findMany({ where: { prenom: null, reservation: { cooperativeId: coop.id } } });
  for (const [i, p] of sans.entries()) {
    const [nom, ...reste] = p.nom.split(" ");
    await prisma.reservationPassager.update({ where: { id: p.id }, data: { nom: nom.toUpperCase(), prenom: reste.join(" ") || PRENOMS[i % PRENOMS.length], cin: `1012${String(110000000 + i * 7919).slice(0, 8)}` } });
  }

  // 3. Départs du jour vers Fianarantsoa : affectation + réservations avec montée intermédiaire
  const today = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
  const fnr = await prisma.ligne.findFirstOrThrow({ where: { cooperativeId: coop.id, destination: { name: "Fianarantsoa" } } });
  let deps = await prisma.planningDeparture.findMany({ where: { cooperativeId: coop.id, ligneId: fnr.id, date: today }, orderBy: { slot: "asc" } });
  while (deps.length < 3) {
    ok(await demo.post("/api/planning/departures").send({ ligneId: fnr.id, date: today.toISOString().slice(0, 10), heure: ["06:00", "09:30", "13:00"][deps.length] }), "départ");
    deps = await prisma.planningDeparture.findMany({ where: { cooperativeId: coop.id, ligneId: fnr.id, date: today }, orderBy: { slot: "asc" } });
  }
  const dispo = ok(await demo.get(`/api/planning/available?date=${today.toISOString().slice(0, 10)}`), "dispo") as { vehicules: { id: string; disponible: boolean; departureId: string | null }[]; chauffeurs: { id: string; disponible: boolean; departureId: string | null }[] };
  const vLibres = dispo.vehicules.filter((v) => v.disponible);
  const cLibres = dispo.chauffeurs.filter((c) => c.disponible);
  for (const [i, d] of deps.slice(0, 3).entries()) {
    if (!d.vehiculeId && vLibres[i]) ok(await demo.put(`/api/planning/departures/${d.id}`).send({ vehiculeId: vLibres[i].id }), "véhicule");
    if (!d.chauffeurId && cLibres[i]) ok(await demo.put(`/api/planning/departures/${d.id}`).send({ chauffeurId: cLibres[i].id }), "chauffeur");
  }
  for (const [i, d] of deps.slice(0, 3).entries()) {
    if (await prisma.reservation.count({ where: { departureId: d.id } })) continue;
    const plan = ok(await demo.get(`/api/reservations/departs/${d.id}/plan`), "plan");
    const inter = plan.arrets.length > 2 ? plan.arrets[1] : null;
    const nb = [11, 7, 4][i];
    for (let k = 0; k < nb; k += 2) {
      const sieges = [k + 1, k + 2].filter((s) => s <= Math.min(nb, plan.schema.capacite));
      const prenom = PRENOMS[(i * 5 + k) % PRENOMS.length];
      ok(
        await demo.post("/api/reservations").send({
          departureId: d.id,
          client: { nom: `RAKOTO${["NIRINA", "ARISOA", "MALALA", "VAO"][k % 4]} ${prenom}`, telephone: `+261 34 55 ${String(100 + k).padStart(3, "0")} ${String(10 + i).padStart(2, "0")}` },
          passagers: sieges.map((s, x) => ({ siege: s, nom: `RAKOTO${["NIRINA", "ARISOA", "MALALA", "VAO"][k % 4]}`, prenom: x ? PRENOMS[(k + 3) % PRENOMS.length] : prenom, cin: `10121${String(2000000 + i * 1000 + s).padStart(7, "0")}`, telephone: `+261 33 ${String(10 + s).padStart(2, "0")} 456 7${x}` })),
          modeReglement: k % 4 === 0 ? "ESPECES" : "MOBILE_MONEY",
          reference: k % 4 === 0 ? null : `MP${k}${i}`,
          arretMonteeId: inter && k % 3 === 1 ? inter.arretId : null,
        }),
        "réservation",
      );
    }
  }

  // 4. Départ n° 2 : départ imminent → manifeste + demande de versement (à verser)
  const d2 = await prisma.planningDeparture.findUniqueOrThrow({ where: { id: deps[1].id }, include: { manifeste: true } });
  if (!d2.manifeste) ok(await demo.post(`/api/departs/${d2.id}/manifeste`).send({}), "manifeste 2");

  // 5. Départ n° 1 : manifeste, versement effectué, clôture → quitus à contrôler par l'ATT
  const d1 = await prisma.planningDeparture.findUniqueOrThrow({ where: { id: deps[0].id }, include: { manifeste: true, versement: true } });
  if (!d1.manifeste) ok(await demo.post(`/api/departs/${d1.id}/manifeste`).send({}), "manifeste 1");
  const v1 = await prisma.demandeVersement.findUniqueOrThrow({ where: { departureId: d1.id } });
  if (v1.statut === "A_VERSER") ok(await demo.put(`/api/versements/${v1.id}/verser`).send({ reference: "MVOLA-VERS-0001" }), "versement");
  const d1b = await prisma.planningDeparture.findUniqueOrThrow({ where: { id: d1.id } });
  if (!d1b.clotureLe) ok(await demo.post(`/api/departs/${d1.id}/cloturer`).send({}), "clôture");

  console.log("Démo départs prête : 3 départs du jour vers Fianarantsoa, 2 manifestes, 1 versement effectué, 1 quitus à contrôler (att.services).");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
