/**
 * Démo « commissions système, versements par acteur, sécurité, réservations » (idempotent) — passe par l'API.
 *  - CPCTRV à 0,4 % ; réseau CPP facultatif (2 %) ; commission revendeur réglée hors recette ;
 *  - libellés courts des lignes (10 + 10 caractères), supplément premium, sièges premium des modèles ;
 *  - options de confort des véhicules, options voyage, réservations (payées, en attente, en retard, annulées) ;
 *  - indisponibilités d'agenda, moyens de paiement des acteurs, compte agent.
 * Compte de démonstration (fictif) : guichet.demo / guichet1234 (agent de la Coop Démo)
 */
import "dotenv/config";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../../src/app.js";
import { prisma } from "../../src/db.js";
import { libelleCourtLigne } from "../../src/payLibelles.js";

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
const iso = (d: Date) => d.toISOString().slice(0, 10);

async function main() {
  const admin = await login("admin", "admin1234");
  const demo = await login("coop.demo", "demo1234");
  const coop = await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } });

  // 1. Commissions système : CPCTRV 0,4 %, réseau CPP facultatif et moins cher que la vente en ligne
  const cpctrv = await prisma.organisation.findFirstOrThrow({ where: { sigle: "CPCTRV" } });
  ok(await admin.put(`/api/organisations/${cpctrv.id}/commissions`).send({ commission: { libelle: "Cotisation du collectif", mode: "POURCENTAGE", valeur: 0.4, obligatoire: true } }), "CPCTRV 0,4 %");
  for (const c of await prisma.cooperative.findMany({ where: { commissions: { some: {} } } })) {
    const list = await prisma.commission.findMany({ where: { cooperativeId: c.id } });
    ok(
      await admin.put(`/api/coop-v2/commissions?cooperativeId=${c.id}`).send({
        commissions: list.map((x) => ({
          type: x.type,
          mode: x.mode,
          valeur: x.type === "RESEAU_CPP" ? 2 : x.valeur,
          canal: x.type === "RESEAU_CPP" ? "TOUS" : x.canal,
          actif: x.actif,
          obligatoire: x.type === "RESEAU_CPP" ? false : true,
          deduiteRecette: x.type === "REVENDEUR_GARE" ? false : x.deduiteRecette,
        })),
      }),
      "commissions",
    );
  }

  // 2. Lignes : libellé court (10 + 10 caractères) et supplément premium
  for (const l of await prisma.ligneReseau.findMany({ include: { villeDepart: true, villeArrivee: true } })) {
    await prisma.ligneReseau.update({ where: { id: l.id }, data: { libelleCourt: libelleCourtLigne(l.villeDepart.name, l.villeArrivee.name), ...(l.type === "TAXI_BROUSSE" ? { supplementPremium: 10000 } : {}) } });
  }
  // sièges premium : la rangée avant de chaque modèle
  for (const m of await prisma.vehicleModel.findMany()) {
    ok(await admin.put(`/api/v2/vehicle-models/${m.id}/premium`).send({ placesPremium: Array.from({ length: m.placesParRangee[0] }, (_, i) => i + 1) }), `premium ${m.name}`);
  }

  // 3. Options de confort des véhicules et entité de versement
  const vehs = await prisma.vehicule.findMany({ where: { cooperativeId: coop.id }, orderBy: { numero: "asc" } });
  const grv = await prisma.organisation.findFirstOrThrow({ where: { sigle: "GRV" } });
  for (const [i, v] of vehs.entries()) {
    ok(
      await demo.put(`/api/v2/vehicules/${v.id}`).send({
        clim: i % 2 === 0,
        classe: i % 5 === 0 ? "VIP" : i % 5 === 4 ? "ECONOMIQUE" : "STANDARD",
        confortPlus: i % 3 === 0,
        entiteVersement: i % 4 === 1 ? "GARE" : "COOPERATIVE",
        organisationVersementId: i % 4 === 1 ? grv.id : null,
      }),
      `options ${v.numero}`,
    );
  }

  // 4. Profil coopérative : page Facebook, moyen de paiement ; sécurité ; compte agent
  ok(await demo.put("/api/coop-v2/profil").send({ facebookUrl: "https://www.facebook.com/coopdemo.taxibrousse", paiementMode: "MOBILE_MONEY", paiementOperateur: "MVola", paiementNumero: "+261 34 00 000 01", paiementTitulaire: "Coop Démo Taxi-Brousse" }), "profil");
  ok(await demo.put("/api/coop-v2/securite").send({ mdpLongueurMin: 8, sessionHeures: 12 }), "sécurité");
  if (!(await prisma.user.findUnique({ where: { username: "guichet.demo" } }))) {
    await prisma.user.create({ data: { username: "guichet.demo", displayName: "Guichet GRV (démo)", role: "AGENT", cooperativeId: coop.id, passwordHash: await bcrypt.hash("guichet1234", 10) } });
  }

  // 5. Moyens de paiement des acteurs
  const props = await prisma.proprietaire.findMany({ where: { cooperativeId: coop.id } });
  for (const [i, p] of props.entries()) {
    await prisma.proprietaire.update({ where: { id: p.id }, data: i % 2 ? { paiementMode: "VIREMENT", paiementOperateur: "BNI Madagascar", paiementNumero: `00005 0001${i} 1234567890 12`, paiementTitulaire: p.nom } : { paiementMode: "MOBILE_MONEY", paiementOperateur: "MVola", paiementNumero: `+261 34 11 222 ${String(10 + i).padStart(2, "0")}`, paiementTitulaire: p.nom } });
  }
  const chauffeurs = await prisma.chauffeur.findMany({ where: { cooperativeId: coop.id }, orderBy: { nom: "asc" } });
  for (const [i, c] of chauffeurs.entries()) {
    await prisma.chauffeur.update({ where: { id: c.id }, data: i % 3 === 2 ? { paiementMode: "ESPECES" } : { paiementMode: "MOBILE_MONEY", paiementOperateur: i % 2 ? "Orange Money" : "Airtel Money", paiementNumero: `+261 32 44 555 ${String(10 + i).padStart(2, "0")}`, paiementTitulaire: `${c.prenom ?? ""} ${c.nom}`.trim() } });
  }

  // 6. Modèle de versement avec part chauffeur et versements directs
  const v = await prisma.modeleVersement.findFirst({ where: { cooperativeId: coop.id, beneficiaire: "PROPRIETAIRE" } });
  if (v) await prisma.modeleVersement.update({ where: { id: v.id }, data: { partChauffeurMode: "POURCENTAGE", partChauffeurValeur: 10, versementChauffeurActif: true, versementProprietaireActif: true } });

  // 7. Agenda : indisponibilités et rendez-vous
  if (!(await prisma.membreAgenda.count({ where: { cooperativeId: coop.id } }))) {
    const today = new Date(`${iso(new Date())}T00:00:00Z`);
    const j = (n: number, h = 0) => new Date(today.getTime() + n * 86400000 + h * 3600000);
    ok(await demo.post(`/api/membres/chauffeurs/${chauffeurs[0].id}/agenda`).send({ type: "INDISPONIBILITE", titre: "Congé annuel", debut: j(8), fin: j(12, 23) }), "agenda 1");
    ok(await demo.post(`/api/membres/chauffeurs/${chauffeurs[1].id}/agenda`).send({ type: "RENDEZ_VOUS", titre: "Visite médicale d'aptitude", debut: j(3, 9), fin: j(3, 10), lieu: "Centre médical Analakely" }), "agenda 2");
    if (props[0]) ok(await demo.post(`/api/membres/proprietaires/${props[0].id}/agenda`).send({ type: "RENDEZ_VOUS", titre: "Assemblée des propriétaires", debut: j(6, 14), fin: j(6, 16), lieu: "Siège de la coopérative" }), "agenda 3");
  }

  // 8. Options voyage de la coopérative
  for (const o of [
    { code: "BAGAGE-SUP", libelle: "Bagage supplémentaire (20 kg)", type: "BAGAGE", prix: 5000 },
    { code: "DEPOT-ARR", libelle: "Dépôt à l'arrivée (adresse en ville)", type: "DEPOT_ARRIVEE", prix: 4000 },
    { code: "RAMASSAGE", libelle: "Ramassage à domicile", type: "RAMASSAGE", prix: 5000 },
    { code: "REPAS", libelle: "Repas à bord", type: "REPAS", prix: 8000 },
  ]) {
    const ex = await prisma.optionVoyage.findUnique({ where: { cooperativeId_code: { cooperativeId: coop.id, code: o.code } } });
    if (!ex) ok(await demo.post("/api/options-voyage").send(o), `option ${o.code}`);
  }
  ok(await demo.put("/api/reservations-parametres").send({ modesPaiement: ["ESPECES", "MOBILE_MONEY", "PAIEMENT_DIFFERE", "VIREMENT", "BON_ACHAT"], delaiHeures: 24 }), "paramètres");

  // 9. Réservations de démonstration sur les prochains départs
  if ((await prisma.reservation.count({ where: { cooperativeId: coop.id } })) < 10) {
    const options = await prisma.optionVoyage.findMany({ where: { cooperativeId: coop.id } });
    const clients = ["RAKOTO Jean", "RASOA Marie", "ANDRIA Paul", "RANDRIA Lalao", "RAZAFY Hery", "RABE Nirina", "RAVELO Tiana", "RAHARISON Fara", "RAJAONA Mamy", "RAMANANA Soa"];
    const modes = ["ESPECES", "MOBILE_MONEY", "PAIEMENT_DIFFERE", "PAIEMENT_DIFFERE", "VIREMENT", "BON_ACHAT"] as const;
    const deps = await prisma.planningDeparture.findMany({
      where: { cooperativeId: coop.id, statut: { in: ["PREVU", "AFFECTE"] }, date: { gte: new Date(`${iso(new Date())}T00:00:00Z`) } },
      include: { vehicule: true },
      orderBy: [{ date: "asc" }, { heure: "asc" }],
      take: 60,
    });
    let n = 0;
    for (const [i, d] of deps.entries()) {
      const nb = 1 + (i % 4);
      for (let k = 0; k < (i % 3 === 0 ? 2 : 1); k++) {
        const plan = ok(await demo.get(`/api/reservations/departs/${d.id}/plan`), "plan");
        const libres = Array.from({ length: plan.schema.capacite }, (_, s) => s + 1).filter((s) => !plan.occupes.includes(s));
        if (libres.length < nb) continue;
        const mode = modes[n % modes.length];
        const client = clients[n % clients.length];
        const r = ok(
          await demo.post("/api/reservations").send({
            departureId: d.id,
            canal: n % 4 === 3 ? "EN_LIGNE" : "GUICHET",
            client: { nom: client, telephone: `+261 34 12 345 ${String(10 + (n % 80)).padStart(2, "0")}` },
            passagers: libres.slice(k === 0 ? 0 : libres.length - nb, k === 0 ? nb : libres.length).map((s, x) => ({ siege: s, nom: x === 0 ? client : `${client.split(" ")[0]} ${["Kanto", "Fidy", "Noro", "Toky"][x % 4]}`, tarif: x === 2 ? "ENFANT" : "STANDARD" })),
            options: n % 3 === 0 && options.length ? [{ optionId: options[n % options.length].id, quantite: 1 }] : [],
            modeReglement: mode,
            reference: mode === "BON_ACHAT" ? `BON-${1000 + n}` : mode === "VIREMENT" && n % 2 ? `VIR-${2000 + n}` : null,
          }),
          "réservation",
        );
        n++;
        // quelques paiements différés en retard (échéance dépassée) et des annulations
        if (r.reglementStatut === "EN_ATTENTE" && n % 3 === 0) await prisma.reservation.update({ where: { id: r.id }, data: { echeance: new Date(Date.now() - 6 * 3600000), createdAt: new Date(Date.now() - 30 * 3600000) } });
        if (n % 9 === 0) ok(await demo.post(`/api/reservations/${r.id}/annuler`).send({ motif: "Changement de programme du client" }), "annulation");
      }
    }
    console.log(`${n} réservations créées.`);
  }
  // 10. Une application tierce de démonstration (la clé se génère dans Admin → API de réservation)
  if (!(await prisma.apiClient.findUnique({ where: { nom: "Site partenaire (démo)" } }))) {
    ok(await admin.post("/api/admin/api-clients").send({ nom: "Site partenaire (démo)", cooperativeIds: [coop.id] }), "client API");
  }
  console.log("Démo commissions système, versements, sécurité et réservations prête.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
