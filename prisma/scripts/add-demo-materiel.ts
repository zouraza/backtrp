/**
 * Gestion du matériel — données de démonstration (idempotent), via l'API :
 * catalogue (TPE, tablette, écran, imprimante, rouleaux), entrées en stock, installations (bus et guichet de la
 * Coop Démo, hall de la gare, agences ARO), commande en attente d'ARO, et services de la gare reliés au matériel
 * (tablette, installations pour les retours, achat d'un TPE ou d'un écran vendus par la gare).
 * Numéros de série fictifs (DEMO-…). Prix non renseignés : à fixer dans le catalogue.
 * À lancer après add-demo-grv-services.ts : npx tsx prisma/scripts/add-demo-materiel.ts
 */
import "dotenv/config";
import request from "supertest";
import { createApp } from "../../src/app.js";
import { prisma } from "../../src/db.js";

const app = createApp();
function ok(r: request.Response, what: string) {
  if (r.status >= 300) throw new Error(`${what} : ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
const series = (p: string, n: number) => Array.from({ length: n }, (_, i) => `DEMO-${p}-${String(i + 1).padStart(4, "0")}`);

async function main() {
  const admin = request.agent(app);
  ok(await admin.post("/api/auth/login").send({ username: "admin", password: "admin1234" }), "connexion admin");
  const gare = await prisma.organisation.findUniqueOrThrow({ where: { nom: "Gare routière d'Amoronankona" } });
  const coop = await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } });

  const ARTICLES = [
    { reference: "TPE-CPP-PAY", libelle: "TPE Android CPP PAY", categorie: "TPE", marque: "PAX", modele: "A920", seuilAlerte: 3, vendeurId: gare.id, description: "Terminal de paiement et de vente des billets (carte, Mobile Money, QR).", series: series("TPE", 8) },
    { reference: "TAB-10", libelle: "Tablette de billetterie 10 pouces", categorie: "TABLETTE", marque: "Samsung", modele: "Galaxy Tab A", seuilAlerte: 2, description: "Vente et contrôle des billets au guichet ou dans le bus.", series: series("TAB", 6) },
    { reference: "ECRAN-43", libelle: "Écran d'affichage des départs 43 pouces", categorie: "ECRAN", seuilAlerte: 1, vendeurId: gare.id, description: "Affichage des départs et des places disponibles dans le hall de la gare.", series: series("ECR", 3), stockGare: true },
    { reference: "IMP-58", libelle: "Imprimante de tickets 58 mm", categorie: "IMPRIMANTE", seuilAlerte: 1, series: series("IMP", 4) },
    { reference: "ROUL-58", libelle: "Rouleau papier thermique 58 mm", categorie: "ACCESSOIRE", suiviSerie: false, seuilAlerte: 50, quantite: 200 },
  ] as const;

  const ids: Record<string, string> = {};
  for (const { series: s, quantite, stockGare, ...a } of ARTICLES as unknown as { reference: string; series?: string[]; quantite?: number; stockGare?: boolean; suiviSerie?: boolean }[]) {
    const ex = await prisma.articleMateriel.findUnique({ where: { reference: a.reference } });
    const art = ex ?? ok(await admin.post("/api/materiel/articles").send(a), `article ${a.reference}`);
    ids[a.reference] = art.id;
    const deja = await prisma.mouvementMateriel.count({ where: { articleId: art.id, type: "ENTREE" } });
    if (deja) continue;
    const destination = stockGare ? { emplacement: "ORGANISATION", organisationId: gare.id, lieu: "Réserve de la gare" } : undefined;
    ok(await admin.post("/api/materiel/entrees").send({ articleId: art.id, ...(s ? { numerosSerie: s } : { quantite }), reference: "BL-DEMO-2026-11", fournisseur: "Fournisseur de démonstration", destination }), `entrée ${a.reference}`);
  }

  // Installations (une seule fois : seulement si l'article n'a encore rien d'installé)
  const installer = async (ref: string, n: number, destination: Record<string, unknown>, propriete: string) => {
    if (await prisma.materiel.count({ where: { articleId: ids[ref], statut: "INSTALLE", ...(destination.vehiculeId ? { vehiculeId: destination.vehiculeId as string } : destination.pointVenteId ? { pointVenteId: destination.pointVenteId as string } : { emplacement: destination.emplacement as never, ...(destination.organisationId ? { organisationId: destination.organisationId as string } : {}), ...(destination.cooperativeId ? { cooperativeId: destination.cooperativeId as string } : {}) }) } })) return;
    const unites = await prisma.materiel.findMany({ where: { articleId: ids[ref], statut: "EN_STOCK" }, take: n, orderBy: { numeroSerie: "asc" } });
    for (const u of unites) ok(await admin.post(`/api/materiel/parc/${u.id}/mouvements`).send({ type: "INSTALLATION", destination, propriete, motif: "Installation initiale (démo)" }), `installation ${ref}`);
  };
  const vehicules = await prisma.vehicule.findMany({ where: { cooperativeId: coop.id }, orderBy: { numero: "asc" }, take: 2 });
  for (const v of vehicules) await installer("TAB-10", 1, { emplacement: "VEHICULE", vehiculeId: v.id }, "CPP");
  const arretGare = gare.arretId ? await prisma.arret.findUnique({ where: { id: gare.arretId } }) : null;
  await installer("TPE-CPP-PAY", 1, { emplacement: "POINT_VENTE_COOP", cooperativeId: coop.id, arretId: arretGare?.id ?? null, lieu: "Guichet de la Coop Démo" }, "COOPERATIVE");
  await installer("ECRAN-43", 1, { emplacement: "ORGANISATION", organisationId: gare.id, lieu: "Hall des départs" }, "ORGANISATION");
  const agences = await prisma.pointVente.findMany({ where: { partenaire: { code: "ARO" } }, orderBy: { nom: "asc" }, take: 3 });
  for (const pv of agences.slice(0, 2)) await installer("TPE-CPP-PAY", 1, { emplacement: "POINT_VENTE_PARTENAIRE", pointVenteId: pv.id }, "PARTENAIRE");

  // Commande en attente d'ARO pour une troisième agence
  if (agences[2] && !(await prisma.commandeMateriel.count({ where: { partenaire: { code: "ARO" } } }))) {
    const aro = request.agent(app);
    ok(await aro.post("/api/auth/login").send({ username: "aro", password: "aro1234" }), "connexion aro");
    ok(await aro.post("/api/materiel/commandes").send({ mode: "LOCATION", destination: { emplacement: "POINT_VENTE_PARTENAIRE", pointVenteId: agences[2].id, lieu: "Accueil" }, lignes: [{ articleId: ids["TPE-CPP-PAY"], quantite: 1 }, { articleId: ids["ROUL-58"], quantite: 20 }], commentaire: "Ouverture de l'agence : TPE et rouleaux." }), "commande ARO");
  }

  // Services de la gare reliés au matériel
  const grv = await prisma.partenaire.findUniqueOrThrow({ where: { code: "GRV_SERVICES" } });
  const lier: [string, string][] = [["TABLETTE", "TAB-10"], ["INSTALLATION-RETOUR-TPE", "TPE-CPP-PAY"], ["INSTALLATION-RETOUR-TABLETTE", "TAB-10"]];
  for (const [code, ref] of lier) await prisma.operationService.updateMany({ where: { partenaireId: grv.id, code, articleMaterielId: null }, data: { articleMaterielId: ids[ref] } });
  const accord = await prisma.accordDistribution.findFirstOrThrow({ where: { partenaireId: grv.id, organisationId: gare.id } });
  const ventes = [
    { code: "ACHAT-TPE", libelle: "Achat d'un TPE CPP PAY", ref: "TPE-CPP-PAY", texte: "TPE vendu par la gare, configuré pour la vente des billets de la coopérative." },
    { code: "ACHAT-ECRAN", libelle: "Achat d'un écran d'affichage des départs", ref: "ECRAN-43", texte: "Écran installé au guichet ou au box de la coopérative pour afficher ses départs." },
  ];
  for (const v of ventes) {
    if (await prisma.operationService.findFirst({ where: { partenaireId: grv.id, code: v.code } })) continue;
    ok(await admin.post(`/api/services/partenaires/${grv.id}/operations`).send({
      code: v.code, libelle: v.libelle, type: "DEMANDE", typeDemande: "Matériel", cible: "COOPERATIVE", gratuit: true, prix: 0, periodicite: "UNIQUE", piecesRequises: [], actif: true,
      accordId: accord.id, comCpp: 0, comCoop: 0, comIntermediaire: 0, modesPaiement: ["EN_LIGNE"], delaiJours: 7, articleMaterielId: ids[v.ref],
      conditionsCommerciales: `${v.texte} Tarif communiqué par la gare lors du traitement de la demande.`, noteInterne: "Prix de vente à définir.",
    }), `opération ${v.code}`);
  }

  console.log(`Matériel prêt : ${ARTICLES.length} articles, stock, installations (bus, guichet Coop Démo, gare, agences ARO), commande ARO, services de la gare reliés.`);
}

main().finally(() => prisma.$disconnect());
