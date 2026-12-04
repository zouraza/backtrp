/**
 * Démo « planning d'équipe, disponibilités, contrôle technique et rendez-vous » (idempotent) — passe par l'API.
 * Compte de démonstration (fictif) : cct.ambohimanambola / cct1234 (Centre de contrôle technique d'Ambohimanambola)
 */
import "dotenv/config";
import bcrypt from "bcryptjs";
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
const iso = (d: Date) => d.toISOString().slice(0, 10);
const mois = (decalage: number) => {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + decalage);
  return iso(d).slice(0, 7);
};
const T = (jours: number, heure = "08:00") => new Date(`${iso(new Date(Date.now() + jours * 86400000))}T${heure}:00+03:00`).toISOString();

type Agent = Awaited<ReturnType<typeof login>>;

/** Applique les modèles sur le mois courant et le suivant, puis affecte les personnes disponibles sur 14 jours. */
async function planifier(agent: Agent, qs = "") {
  const modeles = ok(await agent.get(`/api/equipe/modeles${qs}`), "modèles") as { id: string }[];
  for (const m of modeles) for (const mo of [mois(0), mois(1)]) ok(await agent.post(`/api/equipe/modeles/${m.id}/appliquer${qs}`).send({ mois: mo }), "appliquer");
  const taches = ok(await agent.get(`/api/equipe/taches${qs ? `${qs}&` : "?"}du=${iso(new Date())}&au=${iso(new Date(Date.now() + 14 * 86400000))}`), "tâches") as { id: string; effectif: number; affectations: unknown[] }[];
  let n = 0;
  for (const [i, t] of taches.entries()) {
    const manque = t.effectif - t.affectations.length - (i % 5 === 4 ? 1 : 0); // quelques tâches laissées incomplètes
    if (manque <= 0) continue;
    const dispo = (ok(await agent.get(`/api/equipe/taches/${t.id}/disponibilites${qs}`), "dispos") as { type: string; id: string; motif: string | null }[]).filter((p) => !p.motif);
    for (const p of dispo.slice((i * 7) % Math.max(1, dispo.length - manque + 1)).slice(0, manque)) {
      const r = await agent.post(`/api/equipe/taches/${t.id}/affectations${qs}`).send({ titulaireType: p.type, titulaireId: p.id });
      if (r.status === 201) n++;
    }
  }
  return n;
}

async function main() {
  const admin = await login("admin", "admin1234");
  const demo = await login("coop.demo", "demo1234");
  const gare = await login("gare.grv", "gare1234");
  const coop = await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } });

  // 1. Types d'indisponibilité communs
  const types = [
    { code: "CONGE", libelle: "Congé", cible: "PERSONNE", couleur: "#16a34a" },
    { code: "ARRET_MALADIE", libelle: "Arrêt maladie", cible: "PERSONNE", couleur: "#dc2626" },
    { code: "FORMATION", libelle: "Formation", cible: "PERSONNE", couleur: "#7c3aed" },
    { code: "ABSENCE", libelle: "Absence autorisée", cible: "PERSONNE", couleur: "#f59e0b" },
    { code: "FOURRIERE", libelle: "Fourrière", cible: "VEHICULE", couleur: "#111827" },
    { code: "ENTRETIEN", libelle: "Entretien / garage", cible: "VEHICULE", couleur: "#ea580c" },
    { code: "PANNE", libelle: "Panne", cible: "VEHICULE", couleur: "#b91c1c" },
    { code: "IMMOBILISATION", libelle: "Immobilisation administrative", cible: "VEHICULE", couleur: "#6b7280" },
    { code: "RDV_PRESTATAIRE", libelle: "Rendez-vous prestataire", cible: "TOUS", couleur: "#2563eb" },
  ];
  for (const t of types) {
    if (!(await prisma.typeIndisponibilite.findFirst({ where: { code: t.code, cooperativeId: null, partenaireId: null, organisationId: null } }))) ok(await admin.post("/api/indisponibilites/types").send(t), `type ${t.code}`);
  }
  if (!(await prisma.typeIndisponibilite.findFirst({ where: { code: "MISSION_BUREAU", cooperativeId: coop.id } }))) ok(await demo.post("/api/indisponibilites/types").send({ code: "MISSION_BUREAU", libelle: "Mission du bureau", cible: "PERSONNE", couleur: "#0891b2" }), "type coop");
  const ty = Object.fromEntries((await prisma.typeIndisponibilite.findMany()).map((t) => [t.code, t.id]));

  // 2. Centre de contrôle technique d'Ambohimanambola
  let cct = await prisma.partenaire.findUnique({ where: { code: "CCT_AMBOHIMANAMBOLA" } });
  if (!cct) {
    cct = ok(
      await admin.post("/api/services/partenaires").send({
        code: "CCT_AMBOHIMANAMBOLA",
        nom: "Centre de contrôle technique d'Ambohimanambola",
        categorie: "CONTROLE_TECHNIQUE",
        description: "Visites techniques périodiques et contre-visites des véhicules de transport, sur rendez-vous.",
        contact: "Route d'Ambohimanambola, Antananarivo",
        couleur: "#0f766e",
        conditionsGenerales: "Les rendez-vous se prennent sur les créneaux proposés. Présentez-vous 15 minutes avant l'heure avec la carte grise, l'assurance en cours et le précédent procès-verbal. Un rendez-vous manqué sans prévenir 24 h avant est perdu.",
        validationAdhesion: true,
        piecesAdhesion: [],
      }),
      "partenaire CCT",
    );
  }
  if (!(await prisma.user.findUnique({ where: { username: "cct.ambohimanambola" } }))) {
    await prisma.user.create({ data: { username: "cct.ambohimanambola", displayName: "CCT Ambohimanambola", role: "PARTENAIRE", partenaireId: cct!.id, passwordHash: await bcrypt.hash("cct1234", 10) } });
  }
  const cctAgent = await login("cct.ambohimanambola", "cct1234");
  const td = Object.fromEntries((await prisma.typeDocument.findMany()).map((t) => [t.code, t.id]));
  const base = { periodicite: "UNIQUE", comCppMode: "POURCENTAGE", comCpp: 0, comCoopMode: "POURCENTAGE", comCoop: 0, comIntermediaireMode: "POURCENTAGE", comIntermediaire: 0, piecesRequises: [], actif: true };
  const opsCct = [
    { code: "ABONNEMENT", libelle: "Abonnement flotte au contrôle technique", type: "SOUSCRIPTION", cible: "COOPERATIVE", gratuit: true, prix: 0, conditionsCommerciales: "Priorité de rendez-vous et rappel des échéances de visite pour toute la flotte." },
    { code: "RDV-VISITE", libelle: "Rendez-vous visite technique périodique", type: "RENDEZ_VOUS", typeDemande: "Visite technique", cible: "VEHICULE", gratuit: true, prix: 0, delaiJours: 1, dureeValeur: 6, dureeUnite: "MOIS", conditionsCommerciales: "Visite réglée au centre : 60 000 Ar. Le véhicule et son chauffeur titulaire sont bloqués dans le planning pendant le rendez-vous." },
    { code: "RDV-CONTRE", libelle: "Rendez-vous contre-visite", type: "RENDEZ_VOUS", typeDemande: "Contre-visite", cible: "VEHICULE", gratuit: true, prix: 0, conditionsCommerciales: "Contre-visite sous 15 jours après une visite défavorable : 25 000 Ar au centre." },
    { code: "PV-VISITE", libelle: "Délivrance du procès-verbal de visite technique", type: "DEMANDE", typeDemande: "Procès-verbal", cible: "VEHICULE", gratuit: false, prix: 60000, comCpp: 2, typeDocumentId: td.VISITE_TECHNIQUE, delaiJours: 1 },
  ];
  for (const o of opsCct) {
    if (!(await prisma.operationService.findFirst({ where: { partenaireId: cct!.id, code: o.code } }))) ok(await admin.post(`/api/services/partenaires/${cct!.id}/operations`).send({ ...base, ...o }), `opération ${o.code}`);
  }
  // Durée de la prestation : une visite technique est valable 6 mois (date de fin calculée quand le contrôle est terminé)
  await prisma.operationService.updateMany({ where: { partenaireId: cct!.id, code: "RDV-VISITE", dureeValeur: null }, data: { dureeValeur: 6, dureeUnite: "MOIS" } });
  const op = async (pid: string, code: string) => prisma.operationService.findFirstOrThrow({ where: { partenaireId: pid, code } });
  const rdvVisite = await op(cct!.id, "RDV-VISITE");
  const rdvContre = await op(cct!.id, "RDV-CONTRE");
  if (!(await prisma.modelePrestation.count({ where: { partenaireId: cct!.id } }))) {
    const heures = (de: number, a: number, pas = 30) => Array.from({ length: ((a - de) * 60) / pas }, (_, i) => `${String(de + Math.floor((i * pas) / 60)).padStart(2, "0")}:${String((i * pas) % 60).padStart(2, "0")}`);
    ok(await cctAgent.post(`/api/services/partenaires/${cct!.id}/modeles-prestation`).send({ operationId: rdvVisite.id, nom: "Visites — semaine", couleur: "#0f766e", dureeMinutes: 45, capacite: 2, jours: ["LUN", "MAR", "MER", "JEU", "VEN"], heures: heures(8, 16), lieu: "Piste 1 et 2 — CCT Ambohimanambola" }), "modèle visites");
    ok(await cctAgent.post(`/api/services/partenaires/${cct!.id}/modeles-prestation`).send({ operationId: rdvVisite.id, nom: "Visites — samedi matin", couleur: "#14b8a6", dureeMinutes: 45, capacite: 1, jours: ["SAM"], heures: heures(8, 11), lieu: "Piste 1 — CCT Ambohimanambola" }), "modèle samedi");
    ok(await cctAgent.post(`/api/services/partenaires/${cct!.id}/modeles-prestation`).send({ operationId: rdvContre.id, nom: "Contre-visites", couleur: "#f59e0b", dureeMinutes: 30, capacite: 1, jours: ["MAR", "JEU"], heures: ["14:00", "14:30", "15:00", "15:30"], lieu: "Piste 2 — CCT Ambohimanambola" }), "modèle contre-visites");
  }

  // Mutuelle santé : rendez-vous médical (personne seule)
  const mut = await prisma.partenaire.findUniqueOrThrow({ where: { code: "MUTUELLE_SANTE" } });
  if (!(await prisma.operationService.findFirst({ where: { partenaireId: mut.id, code: "RDV-MEDECIN" } }))) {
    ok(await admin.post(`/api/services/partenaires/${mut.id}/operations`).send({ ...base, code: "RDV-MEDECIN", libelle: "Rendez-vous consultation médicale", type: "RENDEZ_VOUS", typeDemande: "Consultation", cible: "CHAUFFEUR", gratuit: true, prix: 0, conditionsCommerciales: "Consultation prise en charge par la mutuelle (ticket modérateur 2 000 Ar)." }), "op mutuelle");
    const rdvMed = await op(mut.id, "RDV-MEDECIN");
    ok(await admin.post(`/api/services/partenaires/${mut.id}/modeles-prestation`).send({ operationId: rdvMed.id, nom: "Consultations du matin", couleur: "#7c3aed", dureeMinutes: 60, capacite: 3, jours: ["LUN", "MER", "VEN"], heures: ["08:00", "09:00", "10:00", "11:00"], lieu: "Cabinet médical de la mutuelle — Analakely" }), "modèle mutuelle");
  }

  // Adhésion de la Coop Démo au CCT (signature par code, validation par le centre)
  const adh = await prisma.adhesionService.findUnique({ where: { cooperativeId_partenaireId: { cooperativeId: coop.id, partenaireId: cct!.id } } });
  if (!adh || adh.statut !== "ACTIVE") {
    const a = adh ?? ok(await demo.post("/api/services/adhesions").send({ partenaireId: cct!.id }), "adhésion");
    const s = ok(await demo.post(`/api/services/adhesions/${a.id}/signature`).send({ canal: "SMS", destinataire: "+261 34 00 000 01", accepte: true }), "signature");
    ok(await demo.post(`/api/services/adhesions/${a.id}/signer`).send({ code: s.codeDemo }), "signer");
    ok(await cctAgent.put(`/api/services/adhesions/${a.id}/decision`).send({ decision: "VALIDER" }), "validation adhésion");
  }

  // Rendez-vous : visite technique (confirmée → véhicule + chauffeur titulaire bloqués), contre-visite en attente, consultation médicale
  if (!(await prisma.demandeService.count({ where: { cooperativeId: coop.id, operation: { type: "RENDEZ_VOUS" } } }))) {
    const vehAvecTitulaire = await prisma.vehicule.findFirstOrThrow({ where: { cooperativeId: coop.id, numero: "1005 TBA" } });
    const slots = ok(await demo.get(`/api/services/operations/${rdvVisite.id}/creneaux`), "créneaux") as { debut: string; libres: number; jour: string }[];
    const choix = slots.filter((x) => x.libres > 0 && new Date(x.debut).getTime() > Date.now() + 2 * 86400000)[3];
    const d1 = ok(await demo.post("/api/services/demandes").send({ operationId: rdvVisite.id, refId: vehAvecTitulaire.id, creneau: choix.debut, commentaire: "Visite annuelle avant expiration." }), "rdv visite");
    ok(await cctAgent.put(`/api/services/demandes/${d1.id}/traitement`).field("statut", "VALIDEE").field("confirmation", "Rendez-vous confirmé : présentez-vous avec la carte grise et l'assurance."), "confirmation visite");
    const contre = ok(await demo.get(`/api/services/operations/${rdvContre.id}/creneaux`), "créneaux contre") as { debut: string; libres: number }[];
    const v2 = await prisma.vehicule.findFirstOrThrow({ where: { cooperativeId: coop.id, numero: "1009 TBA" } });
    ok(await demo.post("/api/services/demandes").send({ operationId: rdvContre.id, refId: v2.id, creneau: contre.find((x) => x.libres > 0)!.debut, commentaire: "Contre-visite freinage." }), "rdv contre-visite");
    const rdvMed = await op(mut.id, "RDV-MEDECIN");
    const med = ok(await demo.get(`/api/services/operations/${rdvMed.id}/creneaux`), "créneaux médecin") as { debut: string; libres: number }[];
    const ch = await prisma.chauffeur.findFirstOrThrow({ where: { cooperativeId: coop.id, nom: { contains: "3" } } });
    const d3 = ok(await demo.post("/api/services/demandes").send({ operationId: rdvMed.id, refId: ch.id, creneau: med.find((x) => x.libres > 0)!.debut }), "rdv médecin");
    ok(await admin.put(`/api/services/demandes/${d3.id}/traitement`).field("statut", "VALIDEE"), "confirmation médecin");
  }

  // 3. Indisponibilités : véhicules (fourrière, entretien) et personnes (congé, arrêt)
  if (!(await prisma.membreAgenda.count({ where: { cooperativeId: coop.id, typeIndispoId: { not: null }, demandeId: null } }))) {
    const veh = async (n: string) => (await prisma.vehicule.findFirstOrThrow({ where: { cooperativeId: coop.id, numero: n } })).id;
    const mb = await prisma.membreBureau.findMany({ where: { cooperativeId: coop.id }, orderBy: { nom: "asc" } });
    const chs = await prisma.chauffeur.findMany({ where: { cooperativeId: coop.id }, orderBy: { nom: "asc" } });
    const poser = async (b: object) => ok(await demo.post("/api/indisponibilites").send(b), "indispo");
    for (const b of [
      { titulaireType: "VEHICULE", titulaireId: await veh("1011 TBA"), typeIndispoId: ty.FOURRIERE, titre: "Fourrière municipale (stationnement)", debut: T(1, "00:00"), fin: T(4, "23:00") },
      { titulaireType: "VEHICULE", titulaireId: await veh("1013 TBA"), typeIndispoId: ty.ENTRETIEN, titre: "Vidange et freins — Garage Ankorondrano", debut: T(3, "07:00"), fin: T(5, "18:00") },
      { titulaireType: "MEMBRE", titulaireId: mb.find((m) => m.fonction === "GUICHETIER")!.id, typeIndispoId: ty.CONGE, titre: "Congé annuel", debut: T(2, "00:00"), fin: T(9, "23:00") },
      { titulaireType: "CHAUFFEUR", titulaireId: chs[4].id, typeIndispoId: ty.ARRET_MALADIE, titre: "Arrêt maladie (certificat)", debut: T(0, "00:00"), fin: T(3, "23:00") },
      { titulaireType: "MEMBRE", titulaireId: mb.find((m) => m.fonction === "BAGAGISTE")!.id, typeIndispoId: ty.FORMATION, titre: "Formation sécurité du chargement", debut: T(5, "08:00"), fin: T(5, "17:00") },
    ]) await poser(b);
  }

  // Cohérence : une personne indisponible n'est pas laissée sur une tâche qui chevauche son indisponibilité
  for (const a of await prisma.membreAgenda.findMany({ where: { titulaireType: { not: "VEHICULE" } } })) {
    const aff = await prisma.affectationEquipe.findMany({ where: { titulaireType: a.titulaireType, titulaireId: a.titulaireId }, include: { tache: true } });
    const gene = aff.filter((x) => { const j = iso(x.tache.date); return new Date(`${j}T${x.tache.debut}:00+03:00`) < a.fin && new Date(`${j}T${x.tache.fin}:00+03:00`) > a.debut; });
    if (gene.length) await prisma.affectationEquipe.deleteMany({ where: { id: { in: gene.map((g) => g.id) } } });
  }

  // 4. Modèles d'équipe de la coopérative
  const mb = await prisma.membreBureau.findMany({ where: { cooperativeId: coop.id } });
  const rec = await prisma.chauffeur.findMany({ where: { cooperativeId: coop.id, fonction: "RECEVEUR" } });
  const M = (f: string) => mb.filter((m) => m.fonction === f).map((m) => ({ type: "MEMBRE", id: m.id }));
  const LS = ["LUN", "MAR", "MER", "JEU", "VEN", "SAM"];
  if (!(await prisma.modeleEquipe.count({ where: { cooperativeId: coop.id } }))) {
    for (const m of [
      { nom: "Guichet GRV", couleur: "#2563eb", description: "Vente des billets au guichet de la gare d'Amoronankona.", membres: [...M("GUICHETIER"), ...M("ADMIN_COOP")], creneaux: [{ jours: LS, debut: "05:00", fin: "12:00", tache: "Vente billets — matin", effectif: 2 }, { jours: LS, debut: "12:00", fin: "19:00", tache: "Vente billets — après-midi", effectif: 1 }] },
      { nom: "Bagagistes et Panera", couleur: "#f59e0b", description: "Chargement des bagages et vente Panera sur le quai.", membres: [...M("BAGAGISTE"), ...M("REVENDEUR_PANERA")], creneaux: [{ jours: [...LS, "DIM"], debut: "05:00", fin: "11:00", tache: "Chargement des bagages", effectif: 1 }, { jours: LS, debut: "06:00", fin: "14:00", tache: "Vente Panera sur le quai", effectif: 2 }] },
      { nom: "Receveurs en gare", couleur: "#16a34a", description: "Contrôle de l'embarquement des passagers.", membres: rec.map((r) => ({ type: "CHAUFFEUR", id: r.id })), creneaux: [{ jours: LS, debut: "06:00", fin: "10:00", tache: "Contrôle de l'embarquement", effectif: 2 }] },
    ]) ok(await demo.post("/api/equipe/modeles").send(m), `modèle ${m.nom}`);
  }
  const nCoop = await planifier(demo);

  // 5. Personnel et planning d'équipe du CCT et de la gare GRV
  const ajouterPersonnel = async (agent: Agent, liste: { nom: string; prenom: string; fonction: string }[]) => {
    const ex = ok(await agent.get("/api/equipe/personnel"), "personnel") as unknown[];
    if (!ex.length) for (const p of liste) ok(await agent.post("/api/equipe/personnel").send(p), "personne");
    return (ok(await agent.get("/api/equipe/personnel"), "personnel") as { id: string }[]).map((p) => ({ type: "PERSONNEL", id: p.id }));
  };
  const persCct = await ajouterPersonnel(cctAgent, [
    { nom: "RAKOTOARISOA", prenom: "Haja", fonction: "Contrôleur technique" },
    { nom: "RANDRIAMANANA", prenom: "Voahangy", fonction: "Contrôleur technique" },
    { nom: "ANDRIANJAFY", prenom: "Tovo", fonction: "Contrôleur technique" },
    { nom: "RAZANAMPARANY", prenom: "Lova", fonction: "Accueil et caisse" },
  ]);
  if (!(ok(await cctAgent.get("/api/equipe/modeles"), "modèles cct") as unknown[]).length) {
    ok(await cctAgent.post("/api/equipe/modeles").send({ nom: "Contrôle piste", couleur: "#0f766e", membres: persCct.slice(0, 3), creneaux: [{ jours: ["LUN", "MAR", "MER", "JEU", "VEN"], debut: "07:30", fin: "12:30", tache: "Piste 1 et 2 — matin", effectif: 2 }, { jours: ["LUN", "MAR", "MER", "JEU", "VEN"], debut: "12:30", fin: "16:30", tache: "Piste 1 et 2 — après-midi", effectif: 2 }, { jours: ["SAM"], debut: "07:30", fin: "11:30", tache: "Piste 1 — samedi", effectif: 1 }] }), "modèle cct");
    ok(await cctAgent.post("/api/equipe/modeles").send({ nom: "Accueil", couleur: "#7c3aed", membres: persCct.slice(3), creneaux: [{ jours: ["LUN", "MAR", "MER", "JEU", "VEN", "SAM"], debut: "07:30", fin: "16:30", tache: "Accueil et caisse", effectif: 1 }] }), "modèle accueil");
  }
  const nCct = await planifier(cctAgent);
  const persGare = await ajouterPersonnel(gare, [
    { nom: "RAVELOMANANA", prenom: "Faly", fonction: "Agent de quai" },
    { nom: "RASOANAIVO", prenom: "Mirana", fonction: "Agent de quai" },
    { nom: "RAMAROSON", prenom: "Jaona", fonction: "Agent de sécurité" },
  ]);
  if (!(ok(await gare.get("/api/equipe/modeles"), "modèles gare") as unknown[]).length) {
    ok(await gare.post("/api/equipe/modeles").send({ nom: "Quai des départs", couleur: "#d61f26", membres: persGare, creneaux: [{ jours: ["LUN", "MAR", "MER", "JEU", "VEN", "SAM", "DIM"], debut: "04:30", fin: "12:30", tache: "Régulation du quai — matin", effectif: 2 }, { jours: ["LUN", "MAR", "MER", "JEU", "VEN", "SAM", "DIM"], debut: "12:30", fin: "20:30", tache: "Régulation du quai — soir", effectif: 1 }] }), "modèle gare");
  }
  const nGare = await planifier(gare);
  console.log(`Démo planning d'équipe prête : ${nCoop} affectations coopérative, ${nCct} CCT, ${nGare} gare ; contrôle technique sur rendez-vous.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
