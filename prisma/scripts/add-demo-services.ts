/**
 * Démo « Services partenaires » (idempotent) — passe par l'API.
 * Partenaires : CPP_RELAIS, JOVENA, ASSURANCE, CNAPS, MUTUELLE_SANTE, CUA. Taux et prix FICTIFS, à remplacer par les contrats réels.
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
const CG = (nom: string) =>
  `Conditions générales de démonstration du service ${nom} proposé via le réseau CPP. 1) La coopérative adhère pour son compte et celui de ses membres. 2) Les prix et commissions affichés s'appliquent à chaque opération. 3) Les pièces demandées sont obligatoires. 4) Les commissions sont reversées après paiement et validation. (Texte à remplacer par le contrat signé avec le partenaire.)`;

type Op = Record<string, unknown>;
const PARTENAIRES: { code: string; nom: string; categorie: string; couleur: string; description: string; contact: string; ops: Op[] }[] = [
  {
    code: "CPP_RELAIS", nom: "CPP Relais", categorie: "RELAIS", couleur: "#d61f26", description: "Colis et points relais en gare.", contact: "relais@exemple.mg",
    ops: [
      { code: "POINT-RELAIS", libelle: "Ouverture d'un point relais en gare", type: "SOUSCRIPTION", cible: "COOPERATIVE", periodicite: "ANNUELLE", prix: 50000, comCpp: 10, comIntermediaire: 5, piecesRequises: ["Statuts de la coopérative"], delaiJours: 7 },
      { code: "COLIS", libelle: "Expédition de colis", type: "DEMANDE", typeDemande: "Expédition de colis", cible: "VEHICULE", prixVariable: true, comCpp: 5, comCoop: 10, comIntermediaire: 5 },
    ],
  },
  {
    code: "JOVENA", nom: "Jovena — carburant", categorie: "CARBURANT", couleur: "#ea580c", description: "Cartes carburant pour la flotte.", contact: "flotte@exemple.mg",
    ops: [
      { code: "CARTE", libelle: "Carte carburant flotte", type: "SOUSCRIPTION", cible: "VEHICULE", prix: 10000, comCpp: 2, comCoop: 3, comIntermediaire: 1, piecesRequises: ["Carte grise", "CIN du propriétaire"], delaiJours: 3, conditionsCommerciales: "Remise de 30 Ar par litre en station partenaire." },
      { code: "RECHARGE", libelle: "Recharge carte carburant", type: "DEMANDE", typeDemande: "Recharge", cible: "VEHICULE", prixVariable: true, comCpp: 1, comCoop: 1.5 },
      { code: "CARTE-RESIL", libelle: "Résiliation de la carte carburant", type: "RESILIATION", cible: "VEHICULE", gratuit: true },
    ],
  },
  {
    code: "ASSURANCE", nom: "Assurance flotte (assureur partenaire)", categorie: "ASSURANCE", couleur: "#2563eb", description: "Responsabilité civile et sinistres des véhicules.", contact: "assurance@exemple.mg",
    ops: [
      { code: "RC-VEH", libelle: "Assurance responsabilité civile véhicule", type: "SOUSCRIPTION", cible: "VEHICULE", periodicite: "ANNUELLE", prix: 450000, comCpp: 3, comCoop: 5, comIntermediaire: 1, piecesRequises: ["Carte grise", "Visite technique", "Permis du chauffeur"], delaiJours: 5 },
      { code: "SINISTRE", libelle: "Déclaration de sinistre", type: "DEMANDE", typeDemande: "Sinistre", cible: "VEHICULE", gratuit: true, piecesRequises: ["Constat amiable", "Photos"] },
      { code: "RC-RESIL", libelle: "Résiliation de l'assurance", type: "RESILIATION", cible: "VEHICULE", gratuit: true },
    ],
  },
  {
    code: "CNAPS", nom: "CNaPS — protection sociale", categorie: "PROTECTION_SOCIALE", couleur: "#16a34a", description: "Affiliation des chauffeurs et déclarations de cotisations.", contact: "cnaps@exemple.mg",
    ops: [
      { code: "AFFILIATION", libelle: "Affiliation d'un chauffeur", type: "SOUSCRIPTION", cible: "CHAUFFEUR", gratuit: true, piecesRequises: ["CIN", "Contrat de travail"] },
      { code: "COTISATIONS", libelle: "Déclaration mensuelle des cotisations", type: "DECLARATION", cible: "COOPERATIVE", periodicite: "MENSUELLE", obligatoire: true, prixVariable: true, comCppMode: "MONTANT_FIXE", comCpp: 1000 },
      { code: "RADIATION", libelle: "Radiation d'un chauffeur", type: "RESILIATION", cible: "CHAUFFEUR", gratuit: true },
    ],
  },
  {
    code: "MUTUELLE_SANTE", nom: "Mutuelle santé", categorie: "SANTE", couleur: "#9333ea", description: "Couverture santé des chauffeurs.", contact: "mutuelle@exemple.mg",
    ops: [
      { code: "ADHESION", libelle: "Adhésion à la mutuelle santé", type: "SOUSCRIPTION", cible: "CHAUFFEUR", periodicite: "MENSUELLE", prix: 15000, comCpp: 2, comCoop: 5, piecesRequises: ["CIN"] },
      { code: "REMBOURSEMENT", libelle: "Demande de remboursement de soins", type: "DEMANDE", typeDemande: "Remboursement", cible: "CHAUFFEUR", gratuit: true, piecesRequises: ["Facture", "Ordonnance"] },
      { code: "ADH-RESIL", libelle: "Résiliation de la mutuelle", type: "RESILIATION", cible: "CHAUFFEUR", gratuit: true },
    ],
  },
  {
    code: "CUA", nom: "CUA — Commune urbaine d'Antananarivo", categorie: "COLLECTIVITE", couleur: "#0891b2", description: "Autorisations et droits de stationnement.", contact: "cua@exemple.mg",
    ops: [
      { code: "STATIONNEMENT", libelle: "Autorisation de stationnement", type: "DEMANDE", typeDemande: "Autorisation", cible: "VEHICULE", periodicite: "ANNUELLE", prix: 25000, comCpp: 2, comCoop: 3, comIntermediaire: 2, piecesRequises: ["Carte grise", "Licence"], delaiJours: 10 },
      { code: "DROITS", libelle: "Droits de stationnement mensuels", type: "DECLARATION", cible: "COOPERATIVE", periodicite: "MENSUELLE", obligatoire: true, prixVariable: true, comCpp: 1, comCoop: 2 },
    ],
  },
];

async function main() {
  if (await prisma.partenaire.count()) return console.log("Déjà présent.");
  const admin = await login("admin", "admin1234");
  const demo = await login("coop.demo", "demo1234");

  const ops: Record<string, string> = {};
  const parts: Record<string, string> = {};
  for (const p of PARTENAIRES) {
    const { ops: list, ...data } = p;
    const created = ok(await admin.post("/api/services/partenaires").send({ ...data, conditionsGenerales: CG(p.nom) }), `partenaire ${p.code}`);
    parts[p.code] = created.id;
    for (const o of list) ops[`${p.code}/${o.code}`] = ok(await admin.post(`/api/services/partenaires/${created.id}/operations`).send(o), `opération ${o.code}`).id;
  }

  // Adhésions signées (code reçu en mode démonstration)
  for (const code of ["JOVENA", "ASSURANCE", "CNAPS", "MUTUELLE_SANTE", "CUA"]) {
    const a = ok(await demo.post("/api/services/adhesions").send({ partenaireId: parts[code], canal: code === "CNAPS" ? "EMAIL" : "SMS", destinataire: code === "CNAPS" ? "coop.demo@exemple.mg" : "+261 34 05 000 00", accepte: true }), `adhésion ${code}`);
    ok(await demo.post(`/api/services/adhesions/${a.adhesionId}/signer`).send({ code: a.codeDemo }), `signature ${code}`);
  }

  const cibles = ok(await demo.get("/api/services/cibles"), "cibles") as Record<string, { id: string; libelle: string }[]>;
  const veh = (n: string) => cibles.VEHICULE.find((v) => v.libelle === n)!.id;
  const ch = (i: number) => cibles.CHAUFFEUR[i].id;
  const coopId = cibles.COOPERATIVE[0].id;
  const demande = async (op: string, refId: string, extra: Op = {}) => ok(await demo.post("/api/services/demandes").send({ operationId: ops[op], refId, ...extra }), `demande ${op}`).id as string;
  const traiter = async (id: string, statut: string, motif?: string) => ok(await admin.put(`/api/services/demandes/${id}/traitement`).send({ statut, motif }), `traitement ${statut}`);
  const payer = async (id: string, ref: string) => ok(await admin.put(`/api/services/demandes/${id}/paiement`).send({ etape: "PAYE", reference: ref }), "paiement");
  const reverser = async (id: string) => ok(await admin.put(`/api/services/demandes/${id}/paiement`).send({ etape: "REVERSE" }), "reversement");

  // JOVENA : cartes carburant
  const pj = ["Carte grise", "CIN du propriétaire"];
  for (const [i, n] of ["1001 TBA", "1002 TBA", "1004 TBA"].entries()) {
    const id = await demande("JOVENA/CARTE", veh(n), { piecesFournies: pj });
    if (i < 2) {
      await payer(id, `CPPPAY-${7000 + i}`);
      await traiter(id, "VALIDEE");
      if (i === 0) await reverser(id);
    }
  }
  const recharge = await demande("JOVENA/RECHARGE", veh("1001 TBA"), { montant: 300000 });
  await payer(recharge, "MVOLA-88231");
  await traiter(recharge, "VALIDEE");
  await reverser(recharge);

  // Assurance
  const pa = ["Carte grise", "Visite technique", "Permis du chauffeur"];
  const rc1 = await demande("ASSURANCE/RC-VEH", veh("1001 TBA"), { piecesFournies: pa });
  await payer(rc1, "CPPPAY-7105");
  await traiter(rc1, "VALIDEE");
  await demande("ASSURANCE/RC-VEH", veh("1002 TBA"), { piecesFournies: pa });
  const sin = await demande("ASSURANCE/SINISTRE", veh("1001 TBA"), { piecesFournies: ["Constat amiable", "Photos"], commentaire: "Accrochage léger à Behenjy, pare-choc avant." });
  await traiter(sin, "EN_COURS");

  // CNaPS : affiliations + déclaration du mois précédent
  for (const i of [0, 1, 2]) await traiter(await demande("CNAPS/AFFILIATION", ch(i), { piecesFournies: ["CIN", "Contrat de travail"] }), "VALIDEE");
  const d = new Date();
  const precedent = new Date(d.getFullYear(), d.getMonth() - 1, 1);
  const periodePrec = `${precedent.getFullYear()}-${String(precedent.getMonth() + 1).padStart(2, "0")}`;
  const decl = await demande("CNAPS/COTISATIONS", coopId, { periode: periodePrec, montant: 180000 });
  await payer(decl, "CPPPAY-7220");
  await traiter(decl, "VALIDEE");
  await reverser(decl);

  // Mutuelle santé
  const m1 = await demande("MUTUELLE_SANTE/ADHESION", ch(0), { piecesFournies: ["CIN"] });
  await payer(m1, "MVOLA-90112");
  await traiter(m1, "VALIDEE");
  await demande("MUTUELLE_SANTE/ADHESION", ch(1), { piecesFournies: ["CIN"] });

  // CUA : autorisation en cours, droits du mois précédent déclarés
  const cua = await demande("CUA/STATIONNEMENT", veh("1004 TBA"), { piecesFournies: ["Carte grise", "Licence"] });
  await traiter(cua, "EN_COURS");
  const droits = await demande("CUA/DROITS", coopId, { periode: periodePrec, montant: 60000 });
  await payer(droits, "CPPPAY-7301");

  console.log(`Services de démo : ${PARTENAIRES.length} partenaires, ${Object.keys(ops).length} opérations, 5 adhésions signées.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
