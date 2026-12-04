/**
 * Services proposés par la gare d'Amoronankona à ses coopératives (idempotent) — passe par l'API :
 *  - commande de carte CPP EPASS (20 000 Ar) pour un chauffeur, un véhicule, un propriétaire ou un membre de bureau :
 *    la validation par la gare émet la carte ;
 *  - porte-badge (à la quantité) ;
 *  - déclaration de perte de carte : la carte est désactivée dès la déclaration ;
 *  - activation des activités de la coopérative (taxi-brousse, taxi-be, bus du personnel, navette) par souscription,
 *    avec l'autorisation d'exploitation (obligatoire) et les autres pièces ;
 *  - tablette de billetterie, box à la gare (point de vente), installation d'un TPE ou d'une tablette pour activer les retours.
 * La gare traite les demandes depuis son espace (intermédiaire de l'accord). Adhésion de démonstration : Coop Démo.
 * À lancer après add-demo-aro.ts : npx tsx prisma/scripts/add-demo-grv-services.ts
 */
import "dotenv/config";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import request from "supertest";
import { createApp } from "../../src/app.js";
import { prisma } from "../../src/db.js";

const app = createApp();
const ICI = path.dirname(fileURLToPath(import.meta.url));
function ok(r: request.Response, what: string) {
  if (r.status >= 300) throw new Error(`${what} : ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

const CIBLES = [
  ["CHAUFFEUR", "chauffeur ou receveur"],
  ["VEHICULE", "véhicule"],
  ["PROPRIETAIRE", "propriétaire"],
  ["MEMBRE", "membre de bureau"],
] as const;

async function main() {
  const admin = request.agent(app);
  ok(await admin.post("/api/auth/login").send({ username: "admin", password: "admin1234" }), "connexion admin");
  const gare = await prisma.organisation.findUniqueOrThrow({ where: { nom: "Gare routière d'Amoronankona" } });

  let p = await prisma.partenaire.findUnique({ where: { code: "GRV_SERVICES" } });
  if (!p) {
    p = ok(
      await admin.post("/api/services/partenaires").send({
        code: "GRV_SERVICES", nom: "Gare d'Amoronankona — services aux coopératives", categorie: "ADMINISTRATIF", couleur: "#0f7a3a",
        description: "Cartes CPP EPASS (badges) des chauffeurs, véhicules, propriétaires et membres, porte-badges et déclarations de perte.",
        contact: "Guichet des services de la gare",
        conditionsGenerales: "La carte CPP EPASS est personnelle et valable 3 ans. Elle est remise au guichet de la gare après paiement. Toute perte doit être déclarée sans délai : la carte est alors désactivée et une nouvelle carte peut être commandée.",
        piecesAdhesion: [], validationAdhesion: false,
      }),
      "partenaire GRV_SERVICES",
    );
  }
  const pid = p!.id;
  if (!p!.logo) ok(await admin.post(`/api/services/partenaires/${pid}/logo`).attach("fichier", readFileSync(path.join(ICI, "assets/gare-amoronankona-logo.png")), { filename: "gare.png", contentType: "image/png" }), "logo");

  // Accord : services réservés aux coopératives de la gare, traités par la gare elle-même
  let accord = await prisma.accordDistribution.findFirst({ where: { partenaireId: pid, organisationId: gare.id } });
  if (!accord) accord = ok(await admin.post("/api/services/accords").send({ partenaireId: pid, organisationId: gare.id, libelle: "Services de la gare", mandataireId: gare.id, agrementStatut: "AGREE", description: "La gare d'Amoronankona traite les commandes de cartes et de porte-badges de ses coopératives." }), "accord");

  const base = { periodicite: "UNIQUE", piecesRequises: [], actif: true, accordId: accord!.id, comCpp: 0, comCoop: 0, comIntermediaire: 0 };
  const ACTIVITES = [
    ["TAXI_BROUSSE", "taxi-brousse"],
    ["TAXI_BE", "taxi-be"],
    ["BUS_PERSONNEL", "bus du personnel"],
    ["NAVETTE", "navette"],
  ] as const;
  const sansPrix = "Tarif communiqué par la gare lors du traitement de la demande.";
  const ops: Record<string, unknown>[] = [
    ...ACTIVITES.map(([act, nom]) => ({
      code: `ACTIVATION-${act}`, libelle: `Activation de l'activité ${nom}`, type: "SOUSCRIPTION", cible: "COOPERATIVE", gratuit: true, prix: 0,
      modesPaiement: ["EN_LIGNE"], activiteActivee: act, delaiJours: 5,
      conditionsCommerciales: `Joignez l'autorisation d'exploitation ${nom} et, si besoin, les autres pièces. Une fois la demande validée par la gare, l'activité apparaît dans vos écrans (véhicules, arrêts, lignes, planning).`,
      noteInterne: "Frais d'activation éventuels à définir par la gare.",
    })),
    {
      code: "TABLETTE", libelle: "Ajout d'une tablette de billetterie", type: "DEMANDE", typeDemande: "Équipement", cible: "COOPERATIVE", gratuit: true, prix: 0,
      modesPaiement: ["EN_LIGNE"], delaiJours: 7,
      conditionsCommerciales: `Tablette configurée pour la vente des billets de la coopérative (précisez le nombre dans le message). ${sansPrix}`, noteInterne: "Prix de la tablette (achat ou location) à définir.",
    },
    {
      code: "BOX-GARE", libelle: "Box à la gare (point de vente)", type: "DEMANDE", typeDemande: "Point de vente", cible: "COOPERATIVE", gratuit: true, prix: 0,
      modesPaiement: ["EN_LIGNE"], delaiJours: 15,
      conditionsCommerciales: `Emplacement de vente (box) dans la gare d'Amoronankona, attribué selon les disponibilités. ${sansPrix}`, noteInterne: "Loyer mensuel du box à définir.",
    },
    ...[["TPE", "un TPE"], ["TABLETTE", "une tablette"]].map(([code, nom]) => ({
      code: `INSTALLATION-RETOUR-${code}`, libelle: `Installation d'${nom} pour activer les retours`,
      type: "DEMANDE", typeDemande: "Installation", cible: "COOPERATIVE", gratuit: true, prix: 0, modesPaiement: ["EN_LIGNE"], delaiJours: 7,
      conditionsCommerciales: `Installation d'${nom} au point de départ du retour, pour vendre et contrôler les billets du trajet retour. ${sansPrix}`,
      noteInterne: "Prix de l'installation à définir.",
    })),
    ...CIBLES.map(([cible, nom]) => ({
      code: `EPASS-${cible}`, libelle: `Carte CPP EPASS — ${nom}`, type: "DEMANDE", typeDemande: "Carte CPP EPASS", cible, prix: 20000,
      modesPaiement: ["CAISSE_GARE", "EN_LIGNE"], epassAction: "EMISSION", delaiJours: 3, dureeValeur: 3, dureeUnite: "ANNEES",
      conditionsCommerciales: "Carte remise au guichet de la gare après paiement, valable 3 ans.",
    })),
    {
      code: "PORTE-BADGE", libelle: "Porte-badge", type: "DEMANDE", typeDemande: "Porte-badge", cible: "COOPERATIVE", prix: 5000,
      quantiteVariable: true, unite: "porte-badge", modesPaiement: ["CAISSE_GARE", "EN_LIGNE"], delaiJours: 2,
      conditionsCommerciales: "Porte-badge avec cordon, à retirer au guichet de la gare.", noteInterne: "Prix de 5 000 Ar à confirmer par la gare.",
    },
    ...CIBLES.map(([cible, nom]) => ({
      code: `PERTE-${cible}`, libelle: `Déclaration de perte de carte — ${nom}`, type: "DECLARATION", cible, gratuit: true, prix: 0,
      modesPaiement: ["EN_LIGNE"], epassAction: "PERTE",
      conditionsCommerciales: "La carte est désactivée dès la déclaration. Commandez ensuite une nouvelle carte.",
    })),
  ];
  for (const o of ops) {
    const ex = await prisma.operationService.findFirst({ where: { partenaireId: pid, code: o.code as string } });
    if (!ex) ok(await admin.post(`/api/services/partenaires/${pid}/operations`).send({ ...base, ...o }), `opération ${o.code}`);
  }

  // Pièces des demandes d'activation : autorisation d'exploitation (obligatoire) et autres pièces
  for (const [act, nom] of ACTIVITES) {
    const op = await prisma.operationService.findFirstOrThrow({ where: { partenaireId: pid, code: `ACTIVATION-${act}` } });
    if (!(await prisma.pieceOperation.count({ where: { operationId: op.id } })))
      ok(await admin.put(`/api/services/operations/${op.id}/pieces`).send({ pieces: [
        { libelle: `Autorisation d'exploitation ${nom}`, description: "Délivrée par l'ATT (ou l'autorité compétente), en cours de validité.", type: "DOCUMENT", obligatoire: true },
        { libelle: "Autres pièces (agrément, statuts, liste des véhicules…)", type: "DOCUMENT", obligatoire: false },
      ] }), `pièces ${act}`);
  }
  // La gare est pour l'instant l'entité de rattachement de toutes les activités (taxi-be : G2TP Urbain plus tard)
  await prisma.organisation.update({ where: { id: gare.id }, data: { typesActivite: ["TAXI_BROUSSE", "TAXI_BE", "BUS_PERSONNEL", "NAVETTE"] } });
  // Coop Autre (coopérative de test) : taxi-brousse, comme les coopératives de la gare
  const coopAutre = await prisma.cooperative.findUnique({ where: { name: "Coop Autre" } });
  if (coopAutre && !coopAutre.typesLignes.length) await prisma.cooperative.update({ where: { id: coopAutre.id }, data: { typesLignes: ["TAXI_BROUSSE"] } });
  // Partenaires propres au taxi-brousse
  for (const code of ["ARO", "POINTAGE_GRV_AMORONAKONA"]) {
    const p = await prisma.partenaire.findUnique({ where: { code } });
    if (p && !p.typesActivite.length) await prisma.partenaire.update({ where: { id: p.id }, data: { typesActivite: ["TAXI_BROUSSE"] } });
  }

  // Offre affichée dans l'onglet Offres de la coopérative
  const ids = (await prisma.operationService.findMany({ where: { partenaireId: pid }, select: { id: true } })).map((x) => x.id);
  if (!(await prisma.offrePartenaire.findFirst({ where: { partenaireId: pid } })))
    ok(await admin.post(`/api/services/partenaires/${pid}/offres`).send({ titre: "Carte CPP EPASS — 20 000 Ar", description: "Badge d'identification des chauffeurs, receveurs, véhicules, propriétaires et membres de bureau, valable 3 ans. Porte-badge disponible.", conditions: "Remise au guichet de la gare après paiement. Perte : déclarez-la, la carte est désactivée tout de suite.", actif: true, operationIds: ids }), "offre");

  // Adhésion de démonstration (Coop Démo) : les autres coopératives adhèrent depuis leur menu Services
  const coop = await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } });
  if (!(await prisma.adhesionService.findUnique({ where: { cooperativeId_partenaireId: { cooperativeId: coop.id, partenaireId: pid } } })))
    await prisma.adhesionService.create({ data: { cooperativeId: coop.id, partenaireId: pid, statut: "ACTIVE", conditionsVersion: 1, canal: "SMS", signeLe: new Date(), signePar: "Coop Démo", valideeLe: new Date(), valideePar: "Gare d'Amoronankona" } });

  console.log(`Services de la gare prêts : ${ops.length} opérations (activations, cartes EPASS 20 000 Ar, porte-badge, pertes, tablette, box, installations), offre, adhésion de la Coop Démo.`);
}

main().finally(() => prisma.$disconnect());
