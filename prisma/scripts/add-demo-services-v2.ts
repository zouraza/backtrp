/**
 * Démo « Services V2 » (idempotent) : règlements, pièces d'adhésion, offres, types de documents,
 * partenaire ATT, renouvellement d'assurance, comptes partenaires, paiement en caisse de gare.
 * Comptes de démonstration (fictifs) :
 *   assureur / assur1234   (partenaire : Assurance flotte)
 *   jovena / jovena1234    (partenaire : Jovena)
 *   att.services / att1234 (partenaire : ATT — services administratifs)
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
// PDF minimal valide (pièces de démonstration)
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");

const REGLEMENT = (nom: string) =>
  `Règlement du service ${nom} (démonstration).\n1. Le service est réservé aux coopératives membres du réseau CPP.\n2. Chaque demande est traitée dans le délai indiqué sur l'opération.\n3. Les justificatifs transmis doivent être lisibles et en cours de validité.\n4. Les échanges se font dans la demande ; les décisions sont confirmées par écrit.\n5. Toute fausse déclaration entraîne la suspension de l'adhésion.`;

const PIECES: Record<string, { nom: string; description?: string; obligatoire: boolean }[]> = {
  CPP_RELAIS: [{ nom: "Statuts de la coopérative", obligatoire: true }],
  JOVENA: [{ nom: "Statuts de la coopérative", obligatoire: true }, { nom: "Liste des véhicules", description: "Immatriculations et modèles", obligatoire: true }],
  ASSURANCE: [{ nom: "Statuts de la coopérative", obligatoire: true }, { nom: "Agrément de transport", obligatoire: true }, { nom: "Relevé de sinistralité", description: "3 dernières années, si disponible", obligatoire: false }],
  CNAPS: [{ nom: "Statuts de la coopérative", obligatoire: true }, { nom: "Carte statistique (STAT)", obligatoire: true }, { nom: "NIF", obligatoire: true }],
  MUTUELLE_SANTE: [{ nom: "Statuts de la coopérative", obligatoire: true }],
  CUA: [{ nom: "Agrément de transport", obligatoire: true }],
  ATT: [{ nom: "Statuts de la coopérative", obligatoire: true }, { nom: "Agrément de transport", obligatoire: true }],
};

const OFFRES: Record<string, { titre: string; description: string; conditions?: string }[]> = {
  JOVENA: [{ titre: "Remise flotte -30 Ar/litre", description: "Remise sur le gasoil dans toutes les stations Jovena pour les cartes flotte.", conditions: "À partir de 5 véhicules adhérents." }],
  ASSURANCE: [{ titre: "-10 % sur la responsabilité civile", description: "Réduction pour toute flotte de plus de 10 véhicules assurés.", conditions: "Sur la prime annuelle, hors taxes." }],
  MUTUELLE_SANTE: [{ titre: "1er mois offert", description: "Le premier mois de cotisation est offert pour tout nouveau chauffeur adhérent." }],
};

const TYPES_DOC = [
  { code: "ASSURANCE_VEHICULE", libelle: "Attestation d'assurance", cible: "VEHICULE", typeVehicule: "ASSURANCE", dureeValiditeMois: 12, obligatoire: true, description: "Responsabilité civile du véhicule." },
  { code: "LICENCE_TRANSPORT", libelle: "Licence de transport", cible: "VEHICULE", typeVehicule: "LICENCE", dureeValiditeMois: 12, obligatoire: true, description: "Délivrée par l'ATT." },
  { code: "CARTE_GRISE", libelle: "Carte grise", cible: "VEHICULE", typeVehicule: "CARTE_GRISE", obligatoire: true },
  { code: "VISITE_TECHNIQUE", libelle: "Visite technique", cible: "VEHICULE", typeVehicule: "VISITE_TECHNIQUE", dureeValiditeMois: 6, obligatoire: true },
  { code: "AUTORISATION_SORTIE", libelle: "Autorisation de sortie", cible: "VEHICULE", typeVehicule: "AUTRE", dureeValiditeMois: 1, description: "Délivrée par l'ATT ou la CUA." },
  { code: "AUTORISATION_STATIONNEMENT", libelle: "Autorisation de stationnement", cible: "VEHICULE", typeVehicule: "AUTRE", dureeValiditeMois: 12, description: "Délivrée par la CUA." },
  { code: "PERMIS_CONDUIRE", libelle: "Permis de conduire", cible: "CHAUFFEUR", obligatoire: true },
  { code: "CARTE_CNAPS", libelle: "Carte d'affiliation CNaPS", cible: "CHAUFFEUR" },
  { code: "CIN", libelle: "Carte d'identité nationale", cible: "PROPRIETAIRE", obligatoire: true },
  { code: "AGREMENT_TRANSPORT", libelle: "Agrément de transport", cible: "COOPERATIVE", obligatoire: true },
] as const;

async function main() {
  const admin = await login("admin", "admin1234");
  const demo = await login("coop.demo", "demo1234");

  // Types de documents
  for (const t of TYPES_DOC) await prisma.typeDocument.upsert({ where: { code: t.code }, create: { ...t }, update: {} });
  const td = Object.fromEntries((await prisma.typeDocument.findMany()).map((t) => [t.code, t.id]));

  // Partenaire ATT (services administratifs)
  if (!(await prisma.partenaire.findUnique({ where: { code: "ATT" } }))) {
    const att = ok(
      await admin.post("/api/services/partenaires").send({
        code: "ATT", nom: "ATT — Agence de Transport Terrestre", categorie: "ADMINISTRATIF", couleur: "#1d4ed8",
        description: "Licences de transport, autorisations de sortie et démarches réglementaires.", contact: "services@att.exemple.mg",
        conditionsGenerales: "Conditions générales de démonstration des démarches ATT via le réseau CPP : dossiers complets, frais de dossier non remboursables, délais indicatifs.",
      }),
      "partenaire ATT",
    );
    ok(await admin.post(`/api/services/partenaires/${att.id}/operations`).send({ code: "LICENCE", libelle: "Demande de licence de transport", type: "DEMANDE", typeDemande: "Licence", cible: "VEHICULE", periodicite: "ANNUELLE", prix: 120000, comCpp: 2, comCoop: 2, comIntermediaire: 1, piecesRequises: ["Carte grise", "Visite technique", "Assurance"], typeDocumentId: td.LICENCE_TRANSPORT, delaiJours: 15 }), "op licence");
    ok(await admin.post(`/api/services/partenaires/${att.id}/operations`).send({ code: "SORTIE", libelle: "Autorisation de sortie", type: "DEMANDE", typeDemande: "Autorisation de sortie", cible: "VEHICULE", prix: 10000, comCpp: 5, comCoop: 5, piecesRequises: ["Licence", "Assurance"], typeDocumentId: td.AUTORISATION_SORTIE, delaiJours: 2 }), "op sortie ATT");
  }
  const parts = Object.fromEntries((await prisma.partenaire.findMany()).map((p) => [p.code, p]));

  // Service CPP : une coopérative doit adhérer au service Crédit SMS avant de lancer ses campagnes.
  const cppSms = await prisma.partenaire.upsert({
    where: { code: "CPP_SMS" },
    create: {
      code: "CPP_SMS",
      nom: "CPP — Crédit SMS",
      categorie: "AUTRE",
      couleur: "#7c3aed",
      description: "Crédits SMS pour informer les voyageurs et les membres de la coopérative.",
      contact: "support@cpp-transport.mg",
      conditionsGenerales: "La coopérative adhère au service CPP Crédit SMS. Les crédits sont ajoutés par l'administrateur CPP et consommés à raison d'un crédit par destinataire unique. Les campagnes sont soumises aux règles d'utilisation du réseau CPP.",
      validationAdhesion: false,
    },
    update: { nom: "CPP — Crédit SMS", description: "Crédits SMS pour informer les voyageurs et les membres de la coopérative.", validationAdhesion: false, actif: true },
  });
  await prisma.operationService.upsert({
    where: { partenaireId_code: { partenaireId: cppSms.id, code: "CREDIT-SMS" } },
    create: {
      partenaireId: cppSms.id,
      code: "CREDIT-SMS",
      libelle: "Crédit SMS pour les campagnes",
      type: "SOUSCRIPTION",
      cible: "COOPERATIVE",
      gratuit: true,
      conditionsCommerciales: "Après adhésion, l'administrateur CPP crédite le compte SMS de la coopérative. Chaque destinataire unique consomme un crédit lors du lancement d'une campagne.",
      tarifUsageMode: "MONTANT_FIXE",
      tarifUsage: 1,
      uniteUsage: "SMS",
      sensUsage: "COUT",
      rubrique: "Communication",
    },
    update: { libelle: "Crédit SMS pour les campagnes", actif: true, gratuit: true, conditionsCommerciales: "Après adhésion, l'administrateur CPP crédite le compte SMS de la coopérative. Chaque destinataire unique consomme un crédit lors du lancement d'une campagne." },
  });

  // CUA : autorisation de sortie ; liaison des opérations aux types de documents
  if (!(await prisma.operationService.findFirst({ where: { partenaireId: parts.CUA.id, code: "SORTIE" } }))) {
    ok(await admin.post(`/api/services/partenaires/${parts.CUA.id}/operations`).send({ code: "SORTIE", libelle: "Autorisation de sortie (CUA)", type: "DEMANDE", typeDemande: "Autorisation de sortie", cible: "VEHICULE", prix: 8000, comCpp: 5, comCoop: 5, piecesRequises: ["Carte grise"], typeDocumentId: td.AUTORISATION_SORTIE, delaiJours: 1 }), "op sortie CUA");
  }
  await prisma.operationService.updateMany({ where: { partenaireId: parts.CUA.id, code: "STATIONNEMENT" }, data: { typeDocumentId: td.AUTORISATION_STATIONNEMENT } });
  await prisma.operationService.updateMany({ where: { partenaireId: parts.ASSURANCE.id, code: "RC-VEH" }, data: { typeDocumentId: td.ASSURANCE_VEHICULE } });
  await prisma.operationService.updateMany({ where: { partenaireId: parts.CNAPS.id, code: "AFFILIATION" }, data: { typeDocumentId: td.CARTE_CNAPS } });
  if (!(await prisma.operationService.findFirst({ where: { partenaireId: parts.ASSURANCE.id, code: "RENOUVELLEMENT" } }))) {
    ok(await admin.post(`/api/services/partenaires/${parts.ASSURANCE.id}/operations`).send({ code: "RENOUVELLEMENT", libelle: "Renouvellement de l'assurance", type: "DEMANDE", typeDemande: "Renouvellement", cible: "VEHICULE", periodicite: "ANNUELLE", prix: 450000, comCpp: 3, comCoop: 5, comIntermediaire: 1, piecesRequises: ["Carte grise", "Visite technique"], typeDocumentId: td.ASSURANCE_VEHICULE, delaiJours: 3 }), "op renouvellement");
  }

  // Règlement, pièces d'adhésion, validation par le partenaire (mise en place initiale : pas de nouvelle version des conditions)
  for (const [code, pieces] of Object.entries(PIECES)) {
    await prisma.partenaire.update({ where: { code }, data: { reglement: parts[code].reglement ?? REGLEMENT(parts[code].nom), piecesAdhesion: pieces, validationAdhesion: true } });
  }
  for (const [code, offres] of Object.entries(OFFRES)) {
    if (await prisma.offrePartenaire.count({ where: { partenaireId: parts[code].id } })) continue;
    for (const o of offres) ok(await admin.post(`/api/services/partenaires/${parts[code].id}/offres`).send(o), `offre ${code}`);
  }

  // Comptes partenaires (démo : mot de passe fixe, sans changement imposé)
  for (const [username, pwd, code] of [["assureur", "assur1234", "ASSURANCE"], ["jovena", "jovena1234", "JOVENA"], ["att.services", "att1234", "ATT"]] as const) {
    if (!(await prisma.user.findUnique({ where: { username } }))) {
      await prisma.user.create({ data: { username, displayName: parts[code].nom, role: "PARTENAIRE", partenaireId: parts[code].id, passwordHash: await bcrypt.hash(pwd, 10) } });
    }
  }

  // Coop Démo : adhésion ATT par le parcours complet (pièces → signature → validation par l'ATT)
  const coop = await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } });
  const adhAtt = await prisma.adhesionService.findUnique({ where: { cooperativeId_partenaireId: { cooperativeId: coop.id, partenaireId: parts.ATT.id } } });
  if (!adhAtt) {
    const a = ok(await demo.post("/api/services/adhesions").send({ partenaireId: parts.ATT.id }), "dossier ATT");
    for (const p of PIECES.ATT) ok(await demo.post(`/api/services/adhesions/${a.id}/pieces`).field("nom", p.nom).attach("fichier", PDF, { filename: `${p.nom}.pdf`, contentType: "application/pdf" }), `pièce ${p.nom}`);
    const s = ok(await demo.post(`/api/services/adhesions/${a.id}/signature`).send({ canal: "EMAIL", destinataire: "coop.demo@exemple.mg", accepte: true }), "signature ATT");
    ok(await demo.post(`/api/services/adhesions/${a.id}/signer`).send({ code: s.codeDemo }), "code ATT");
    const att = await login("att.services", "att1234");
    ok(await att.put(`/api/services/adhesions/${a.id}/decision`).send({ decision: "VALIDER" }), "validation ATT");
  }

  // Renouvellement d'assurance du 1003 TBA (assurance expirée) : payé en caisse GRV, en cours chez l'assureur, avec échanges
  const v1003 = await prisma.vehicule.findUniqueOrThrow({ where: { numero: "1003 TBA" } });
  const renouv = await prisma.operationService.findFirstOrThrow({ where: { partenaireId: parts.ASSURANCE.id, code: "RENOUVELLEMENT" } });
  if (!(await prisma.demandeService.findFirst({ where: { operationId: renouv.id, refId: v1003.id } }))) {
    const grv = await prisma.organisation.findFirstOrThrow({ where: { sigle: "GRV" } });
    const d = ok(await demo.post("/api/services/demandes").send({ operationId: renouv.id, refId: v1003.id, piecesFournies: ["Carte grise", "Visite technique"], modePaiement: "CAISSE_GARE", caisseId: grv.id, commentaire: "Assurance expirée, véhicule immobilisé : merci de traiter en priorité." }), "renouvellement");
    const gare = await login("gare.grv", "gare1234");
    ok(await gare.put(`/api/services/demandes/${d.id}/paiement`).send({ etape: "PAYE", reference: "CAISSE-GRV-000418" }), "paiement caisse");
    const assureur = await login("assureur", "assur1234");
    ok(await assureur.put(`/api/services/demandes/${d.id}/traitement`).field("statut", "EN_COURS"), "prise en charge");
    ok(await assureur.post(`/api/services/demandes/${d.id}/messages`).field("texte", "Bonjour, pouvez-vous confirmer le kilométrage actuel du véhicule pour l'avenant ?"), "message assureur");
    ok(await demo.post(`/api/services/demandes/${d.id}/messages`).field("texte", "Bonjour, 218 400 km au dernier recensement. Carte grise jointe.").attach("fichiers", PDF, { filename: "carte-grise-1003.pdf", contentType: "application/pdf" }), "réponse coop");
    ok(await assureur.post(`/api/services/demandes/${d.id}/messages`).field("texte", "Dossier complet. Attestation à émettre après contrôle de la sinistralité.").field("interne", "true"), "note interne");
  }
  console.log("Services V2 : types de documents, ATT, offres, pièces d'adhésion, comptes partenaires, renouvellement en cours.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
