/**
 * Démo « ARO — assurances » distribuées via la gare d'Amoronankona (idempotent) — passe par l'API.
 *  - partenaire ARO (assurance) avec son logo officiel (aro.mg) et ses agences à Madagascar comme points de vente
 *    (adresses relevées sur aro.mg et les annuaires ; positions GPS approximatives au centre-ville, à confirmer) ;
 *  - organisation G2TP (courtier, bureau d'Ankadidramamy) qui encaisse et touche 10 % sur les renouvellements ;
 *  - logo de la gare d'Amoronankona ; accord de distribution ARO × gare ;
 *  - offres : souscription 3 mois « spéciale gare » (90 000 Ar au lieu de 120 000 Ar), renouvellement 3 mois,
 *    activation de l'assurance voyageur (publiée dans les options de voyage de la coopérative).
 * Organisation : G2TP détient la gare d'Amoronankona et devient l'intermédiaire agréé d'ARO. Il établit les contrats,
 * reçoit les commissions, rémunère les coopératives (qui orientent les clients sans vendre l'assurance) et reverse sa part à CPP.
 * Comptes : aro / aro1234 (partenaire), g2tp / g2tp1234 (organisation).
 */
import "dotenv/config";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";
import request from "supertest";
import { createApp } from "../../src/app.js";
import { prisma } from "../../src/db.js";

const app = createApp();
const ICI = path.dirname(fileURLToPath(import.meta.url));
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

const AGENCES: { nom: string; adresse: string; lat: number; lng: number; telephone?: string }[] = [
  { nom: "ARO Antsahavola (siège)", adresse: "77 rue des Parlementaires Français, Antsahavola, Antananarivo", lat: -18.9105, lng: 47.5262 },
  { nom: "ARO Analakely", adresse: "13 avenue de l'Indépendance, Analakely, Antananarivo", lat: -18.9071, lng: 47.5245 },
  { nom: "ARO Ampefiloha", adresse: "Ampefiloha, Antananarivo", lat: -18.9165, lng: 47.5155 },
  { nom: "ARO Ankorondrano", adresse: "Ankorondrano, Antananarivo", lat: -18.8790, lng: 47.5220 },
  { nom: "ARO Talatamaty", adresse: "Talatamaty, Antananarivo", lat: -18.8330, lng: 47.4655 },
  { nom: "ARO Anosizato", adresse: "Anosizato, Antananarivo", lat: -18.9300, lng: 47.4980 },
  { nom: "ARO Toamasina", adresse: "Boulevard Joffre, Toamasina", lat: -18.1492, lng: 49.4023, telephone: "+261 20 53 339 50" },
  { nom: "ARO Mahajanga", adresse: "Rue Georges V, Mahajanga", lat: -15.7167, lng: 46.3167, telephone: "+261 20 62 228 15" },
  { nom: "ARO Fianarantsoa", adresse: "Rue Clémenceau, Ambalapaiso, Fianarantsoa", lat: -21.4536, lng: 47.0857, telephone: "+261 20 75 502 51" },
  { nom: "ARO Toliara", adresse: "Boulevard Philibert Tsiranana, Toliara", lat: -23.3500, lng: 43.6667, telephone: "+261 20 94 426 08" },
  { nom: "ARO Antsiranana", adresse: "Rue Colbert, Antsiranana", lat: -12.2787, lng: 49.2917, telephone: "+261 20 82 221 96" },
  { nom: "ARO Antsirabe", adresse: "Rue Ralaimongo, Antsirabe", lat: -19.8659, lng: 47.0333 },
  { nom: "ARO Taolagnaro", adresse: "Place de France, Taolagnaro", lat: -25.0225, lng: 46.9854 },
  { nom: "ARO Nosy Be", adresse: "Hell-Ville, Nosy Be", lat: -13.4000, lng: 48.2667 },
  { nom: "ARO Antalaha", adresse: "Tanambao, Antalaha", lat: -14.9003, lng: 50.2788 },
  { nom: "ARO Morondava", adresse: "Morondava", lat: -20.2833, lng: 44.2833 },
  { nom: "ARO Ambanja", adresse: "Ambanja", lat: -13.6833, lng: 48.4500 },
  { nom: "ARO Sambava", adresse: "Sambava", lat: -14.2667, lng: 50.1667 },
  { nom: "ARO Antsohihy", adresse: "Antsohihy", lat: -14.8796, lng: 47.9875 },
  { nom: "ARO Manakara", adresse: "Manakara", lat: -22.1333, lng: 48.0167 },
  { nom: "ARO Moramanga", adresse: "Moramanga", lat: -18.9333, lng: 48.2000 },
  { nom: "ARO Ambatondrazaka", adresse: "Ambatondrazaka", lat: -17.8333, lng: 48.4167 },
];

/** Ville = dernier élément de l'adresse (« Rue Colbert, Antsiranana » → « Antsiranana »). */
const villeDe = (adresse: string) => adresse.split(",").pop()!.trim();

async function main() {
  const admin = await login("admin", "admin1234");
  const gareRow = await prisma.organisation.findUniqueOrThrow({ where: { nom: "Gare routière d'Amoronankona" } });

  // Logo de la gare (par son propre compte : Mon espace)
  if (!gareRow.logo) {
    const gare = await login("gare.grv", "gare1234");
    ok(await gare.post("/api/espace/logo").attach("fichier", readFileSync(path.join(ICI, "assets/gare-amoronankona-logo.png")), { filename: "gare-amoronankona.png", contentType: "image/png" }), "logo de la gare");
  }

  // Partenaire ARO
  let aro = await prisma.partenaire.findUnique({ where: { code: "ARO" } });
  if (!aro) {
    aro = ok(
      await admin.post("/api/services/partenaires").send({
        code: "ARO", nom: "ARO — Assurances", categorie: "ASSURANCE", couleur: "#0b553e",
        description: "Assurance automobile de la flotte et assurance voyageur vendue avec le billet. Agences dans toute l'île.",
        contact: "contact@aro.mg",
        conditionsGenerales: "Les garanties sont celles du contrat ARO souscrit. L'attestation d'assurance est délivrée après paiement de la prime. Toute fausse déclaration entraîne la nullité de la garantie. Les sinistres se déclarent dans les 5 jours ouvrés auprès d'une agence ARO.",
        reglement: "Offres distribuées par CPP-Transport et les organisations partenaires (gares). Les commissions des intermédiaires sont réglées selon le relevé mensuel.",
        piecesAdhesion: [{ nom: "Statuts de la coopérative", obligatoire: true }, { nom: "Carte fiscale (NIF / STAT)", obligatoire: true }],
        validationAdhesion: true,
        siteExterne: "https://www.aro.mg",
      }),
      "partenaire ARO",
    );
  }
  const aroId = aro!.id;
  // Logo officiel (aro.mg, LOGO-512.png) et vert de la marque
  if (aro!.couleur !== "#0b553e") await prisma.partenaire.update({ where: { id: aroId }, data: { couleur: "#0b553e" } });
  if (!aro!.logo) ok(await admin.post(`/api/services/partenaires/${aroId}/logo`).attach("fichier", readFileSync(path.join(ICI, "assets/aro-logo.png")), { filename: "aro-logo.png", contentType: "image/png" }), "logo ARO");
  if (!(await prisma.user.findUnique({ where: { username: "aro" } }))) await prisma.user.create({ data: { username: "aro", displayName: "ARO — Assurances", role: "PARTENAIRE", partenaireId: aroId, passwordHash: await bcrypt.hash("aro1234", 10) } });

  // G2TP : courtier, bureau d'Ankadidramamy (organisation qui encaisse et touche une commission)
  let g2tp = await prisma.organisation.findUnique({ where: { nom: "G2TP — bureau d'Ankadidramamy" } });
  if (!g2tp) g2tp = ok(await admin.post("/api/organisations").send({ nom: "G2TP — bureau d'Ankadidramamy", sigle: "G2TP", type: "AUTRE", description: "Courtier : renouvellements d'assurance, encaissement au bureau d'Ankadidramamy.", telephone: null, email: null }), "organisation G2TP");
  if (!(await prisma.user.findUnique({ where: { username: "g2tp" } }))) await prisma.user.create({ data: { username: "g2tp", displayName: "G2TP Ankadidramamy", role: "ORGANISATION", organisationId: g2tp!.id, passwordHash: await bcrypt.hash("g2tp1234", 10) } });

  // G2TP détient la gare
  if (gareRow.maisonMereId !== g2tp!.id) await prisma.organisation.update({ where: { id: gareRow.id }, data: { maisonMereId: g2tp!.id } });

  // Accord de distribution ARO × gare d'Amoronankona, intermédiaire agréé : G2TP (agrément ARO en cours)
  const accordData = {
    partenaireId: aroId, organisationId: gareRow.id, libelle: "Assurance flotte — offre spéciale gare",
    description: "Les coopératives de la gare d'Amoronankona orientent leurs propriétaires et passagers vers les offres ARO. G2TP, propriétaire de la gare et intermédiaire agréé d'ARO, établit les contrats, rémunère les coopératives et reverse la redevance système à CPP.",
    mandataireId: g2tp!.id, agrementStatut: "EN_COURS", agrementReference: null,
  };
  let accord = await prisma.accordDistribution.findFirst({ where: { partenaireId: aroId, organisationId: gareRow.id } });
  if (!accord) accord = ok(await admin.post("/api/services/accords").send(accordData), "accord ARO × gare");
  else if (!accord.mandataireId) ok(await admin.put(`/api/services/accords/${accord.id}`).send(accordData), "accord : intermédiaire agréé");

  const typeAssurance = await prisma.typeDocument.findUnique({ where: { code: "ASSURANCE_VEHICULE" } });
  const base = { periodicite: "UNIQUE", piecesRequises: [], actif: true };
  const ops = [
    {
      code: "AUTO-GARE-3M", libelle: "Assurance auto 3 mois — offre spéciale gare", type: "SOUSCRIPTION", cible: "VEHICULE",
      prix: 90000, prixReference: 120000, modeCalcul: "DEDUITES", accordId: accord!.id,
      comCppMode: "MONTANT_FIXE", comCpp: 5000, comCoopMode: "MONTANT_FIXE", comCoop: 5000, comIntermediaireMode: "MONTANT_FIXE", comIntermediaire: 5000,
      modesPaiement: ["POINT_VENTE"], dureeValeur: 3, dureeUnite: "MOIS", delaiJours: 1, typeDocumentId: typeAssurance?.id ?? null,
      conditionsCommerciales: "Réservée aux coopératives de la gare d'Amoronankona. Rendez-vous et paiement dans l'agence ARO choisie. ARO règle chaque mois les commissions : 5 000 Ar à la coopérative, 5 000 Ar à la gare, 5 000 Ar à CPP par voiture souscrite.",
    },
    {
      code: "RENOUV-3M", libelle: "Renouvellement assurance auto 3 mois", type: "DEMANDE", typeDemande: "Renouvellement", cible: "VEHICULE",
      prix: 90000, modeCalcul: "DEDUITES", beneficiaireOrganisationId: g2tp!.id,
      comCppMode: "POURCENTAGE", comCpp: 5, comCoopMode: "MONTANT_FIXE", comCoop: 1000, comIntermediaireMode: "POURCENTAGE", comIntermediaire: 10,
      modesPaiement: ["EN_LIGNE", "CAISSE_GARE", "POINT_VENTE"], livraison: true, dureeValeur: 3, dureeUnite: "MOIS", delaiJours: 2, typeDocumentId: typeAssurance?.id ?? null,
      conditionsCommerciales: "Attestation livrée à la gare ou dans l'agence ARO de votre choix. Paiement en ligne, en caisse de gare, au bureau G2TP d'Ankadidramamy ou en agence ARO. Commissions : 1 000 Ar à la coopérative qui commande, 10 % à G2TP, 5 % à CPP.",
    },
    {
      code: "ASSUR-VOYAGEUR", libelle: "Assurance voyageur — demande de publication", type: "SOUSCRIPTION", cible: "COOPERATIVE", gratuit: true, prix: 0,
      modesPaiement: ["EN_LIGNE"],
      optionVoyage: {
        code: "ASSUR-VOY-ARO", libelle: "Assurance voyageur ARO",
        garanties: "Accident : indemnité de 300 000 à 500 000 Ar ; décès : jusqu'à 2 000 000 Ar versés à la famille. Sans frais pour le chauffeur ni le propriétaire.",
        prixPartenaire: 1000, partCooperative: 200, partGare: 200, partCpp: 600,
      },
      conditionsCommerciales: "Une fois la publication validée par ARO, l'assurance voyageur (2 000 Ar par passager) apparaît dans vos options de voyage et se vend avec le billet : 1 000 Ar pour ARO, 200 Ar pour la coopérative, 200 Ar pour la gare, 600 Ar pour CPP.",
    },
    { code: "ASSUR-VOYAGEUR-STOP", libelle: "Arrêt de l'assurance voyageur", type: "RESILIATION", cible: "COOPERATIVE", gratuit: true, prix: 0, modesPaiement: ["EN_LIGNE"], conditionsCommerciales: "L'option est retirée de vos options de voyage." },
  ];
  for (const o of ops) {
    const cur = await prisma.operationService.findFirst({ where: { partenaireId: aroId, code: o.code } });
    if (!cur) ok(await admin.post(`/api/services/partenaires/${aroId}/operations`).send({ ...base, ...o }), `opération ${o.code}`);
  }
  await prisma.operationService.updateMany({ where: { partenaireId: aroId, accordId: null }, data: { accordId: accord!.id } });
  // Assurance voyageur déjà publiée : l'intermédiaire agréé reçoit l'argent des ventes
  for (const o of await prisma.optionVoyage.findMany({ where: { repartition: { path: ["partenaireId"], equals: aroId } } })) {
    const r = (o.repartition ?? {}) as Record<string, unknown>;
    if (r.mandataireId !== g2tp!.id) await prisma.optionVoyage.update({ where: { id: o.id }, data: { repartition: { ...r, mandataireId: g2tp!.id } } });
  }
  const opIds = (await prisma.operationService.findMany({ where: { partenaireId: aroId, code: { in: ["AUTO-GARE-3M", "RENOUV-3M"] } }, select: { id: true } })).map((x) => x.id);

  // Agences ARO (points de vente) : souscriptions spéciales gare et renouvellements
  const existants = new Set((await prisma.pointVente.findMany({ where: { partenaireId: aroId }, select: { nom: true } })).map((p) => p.nom));
  for (const a of AGENCES) {
    if (existants.has(a.nom)) continue;
    ok(await admin.post(`/api/services/partenaires/${aroId}/points-vente`).send({ ...a, ville: villeDe(a.adresse), adresse: `${a.adresse} (position approximative, à confirmer)`, horaires: "Lun–ven 8h–16h", operationIds: opIds }), `agence ${a.nom}`);
  }

  // Adhésion de la Coop Démo à ARO (déjà signée et validée) pour la démonstration
  const coop = await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } });
  if (!(await prisma.adhesionService.findUnique({ where: { cooperativeId_partenaireId: { cooperativeId: coop.id, partenaireId: aroId } } })))
    await prisma.adhesionService.create({ data: { cooperativeId: coop.id, partenaireId: aroId, statut: "ACTIVE", conditionsVersion: 1, canal: "SMS", signeLe: new Date(), signePar: "Coop Démo", valideeLe: new Date(), valideePar: "ARO" } });

  await offresEtDeclarations(admin, aroId, accord!.id);
  await textesAro(aroId);
  // Ville des points de vente (filtre de l'onglet) : agences ARO d'après leur adresse ; autres points de démo à Antananarivo
  for (const a of AGENCES) await prisma.pointVente.updateMany({ where: { partenaireId: aroId, nom: a.nom, ville: null }, data: { ville: villeDe(a.adresse) } });
  await prisma.pointVente.updateMany({ where: { ville: null, partenaireId: { not: aroId } }, data: { ville: "Antananarivo" } });
  console.log(`Démo ARO prête : ${AGENCES.length} agences, G2TP, accord avec la gare, souscription coopérative, offres et déclarations, adhésion de la Coop Démo.`);
}

main().finally(() => prisma.$disconnect());

/**
 * Souscription de la coopérative (préalable pour proposer les offres à ses membres), déclarations
 * (sinistre véhicule, accident et décès de voyageur, autre) avec les formulaires d'ARO, et offres
 * détaillées reliées aux opérations (onglet « Offres » de la coopérative).
 */
async function offresEtDeclarations(admin: Awaited<ReturnType<typeof login>>, aroId: string, accordId: string) {
  const aro = await login("aro", "aro1234");
  const opId = async (code: string) => (await prisma.operationService.findFirst({ where: { partenaireId: aroId, code } }))?.id ?? null;

  // 1. Souscription de la coopérative
  if (!(await opId("DISTRIB-ARO")))
    ok(await admin.post(`/api/services/partenaires/${aroId}/operations`).send({
      code: "DISTRIB-ARO", libelle: "Souscription de la coopérative — proposer les offres ARO à ses membres", type: "SOUSCRIPTION", cible: "COOPERATIVE",
      gratuit: true, prix: 0, periodicite: "UNIQUE", piecesRequises: [], modesPaiement: ["EN_LIGNE"], accordId, actif: true, delaiJours: 2,
      conditionsCommerciales: "Après validation, votre coopérative peut orienter ses propriétaires vers l'assurance auto 3 mois, demander les renouvellements et déclarer les sinistres. Les contrats sont établis par G2TP, intermédiaire agréé d'ARO, qui rémunère votre coopérative sur chaque souscription.",
    }), "souscription de la coopérative");
  const distrib = (await opId("DISTRIB-ARO"))!;
  const voyageur = (await opId("ASSUR-VOYAGEUR"))!;
  await prisma.operationService.updateMany({ where: { partenaireId: aroId, code: { in: ["AUTO-GARE-3M", "RENOUV-3M"] }, prerequisId: null }, data: { prerequisId: distrib } });
  await prisma.operationService.updateMany({ where: { partenaireId: aroId, code: "ASSUR-VOYAGEUR-STOP", prerequisId: null }, data: { prerequisId: voyageur } });
  // Demande de démonstration créée avant la règle de souscription préalable : retirée
  await prisma.demandeService.deleteMany({ where: { numero: "SRV-20261122-72732", statut: "SOUMISE" } });

  // 2. Formulaires d'ARO
  const formulaires: Record<string, { titre: string; description: string; champs: object[] }> = {
    SINISTRE_AUTO: {
      titre: "Déclaration de sinistre automobile",
      description: "À remplir dans les 5 jours ouvrés suivant le sinistre. Joignez les photos et, s'il existe, le procès-verbal.",
      champs: [
        { cle: "immatriculation", libelle: "Immatriculation", type: "TEXTE", obligatoire: true, source: "vehicule.immatriculation" },
        { cle: "dateSinistre", libelle: "Date du sinistre", type: "DATE", obligatoire: true },
        { cle: "heure", libelle: "Heure", type: "TEXTE" },
        { cle: "lieu", libelle: "Lieu (route, PK, commune)", type: "TEXTE", obligatoire: true },
        { cle: "nature", libelle: "Nature du sinistre", type: "CHOIX", obligatoire: true, options: ["Accident de circulation", "Vol", "Incendie", "Bris de glace", "Autre"] },
        { cle: "conducteur", libelle: "Conducteur au moment du sinistre", type: "REFERENCE", reference: "CHAUFFEUR", obligatoire: true },
        { cle: "circonstances", libelle: "Circonstances", type: "ZONE", obligatoire: true },
        { cle: "tiers", libelle: "Tiers impliqué (nom, véhicule, assureur)", type: "ZONE" },
        { cle: "blesses", libelle: "Y a-t-il des blessés ?", type: "CASE" },
        { cle: "numeroPv", libelle: "N° du procès-verbal (gendarmerie, police)", type: "TEXTE" },
      ],
    },
    ACCIDENT_VOYAGEUR: {
      titre: "Déclaration d'accident d'un voyageur assuré",
      description: "Indemnité de 300 000 à 500 000 Ar selon les blessures, sans frais pour le chauffeur ni le propriétaire.",
      champs: [
        { cle: "voyageur", libelle: "Nom et prénom du voyageur", type: "TEXTE", obligatoire: true },
        { cle: "cin", libelle: "CIN du voyageur", type: "TEXTE" },
        { cle: "reservation", libelle: "N° de réservation (billet)", type: "TEXTE", obligatoire: true },
        { cle: "dateAccident", libelle: "Date de l'accident", type: "DATE", obligatoire: true },
        { cle: "lieu", libelle: "Lieu", type: "TEXTE", obligatoire: true },
        { cle: "blessures", libelle: "Nature des blessures", type: "ZONE", obligatoire: true },
        { cle: "hopital", libelle: "Établissement de soins", type: "TEXTE" },
        { cle: "telephone", libelle: "Téléphone du voyageur ou d'un proche", type: "TEXTE", obligatoire: true },
      ],
    },
    DECES_VOYAGEUR: {
      titre: "Déclaration de décès d'un voyageur assuré",
      description: "Capital jusqu'à 2 000 000 Ar versé à la famille (ayant droit).",
      champs: [
        { cle: "defunt", libelle: "Nom et prénom du défunt", type: "TEXTE", obligatoire: true },
        { cle: "cin", libelle: "CIN du défunt", type: "TEXTE" },
        { cle: "reservation", libelle: "N° de réservation (billet)", type: "TEXTE", obligatoire: true },
        { cle: "dateDeces", libelle: "Date du décès", type: "DATE", obligatoire: true },
        { cle: "lieu", libelle: "Lieu", type: "TEXTE", obligatoire: true },
        { cle: "circonstances", libelle: "Circonstances", type: "ZONE", obligatoire: true },
        { cle: "ayantDroit", libelle: "Ayant droit (nom et prénom)", type: "TEXTE", obligatoire: true },
        { cle: "lien", libelle: "Lien avec le défunt", type: "CHOIX", obligatoire: true, options: ["Conjoint", "Enfant", "Père / mère", "Frère / sœur", "Autre"] },
        { cle: "telephoneAyantDroit", libelle: "Téléphone de l'ayant droit", type: "TEXTE", obligatoire: true },
      ],
    },
    AUTRE_DECLARATION: {
      titre: "Autre déclaration",
      description: "Tout autre événement à signaler à l'assureur.",
      champs: [
        { cle: "objet", libelle: "Objet", type: "TEXTE", obligatoire: true },
        { cle: "dateEvenement", libelle: "Date de l'événement", type: "DATE", obligatoire: true },
        { cle: "description", libelle: "Description", type: "ZONE", obligatoire: true },
        { cle: "contact", libelle: "Personne à contacter", type: "TEXTE", source: "cooperative.responsable" },
      ],
    },
  };
  const fid: Record<string, string> = {};
  for (const [code, f] of Object.entries(formulaires)) {
    const ex = await prisma.formulairePartenaire.findUnique({ where: { partenaireId_code: { partenaireId: aroId, code } } });
    fid[code] = ex ? ex.id : ok(await aro.post(`/api/services/partenaires/${aroId}/formulaires`).send({ code, ...f }), `formulaire ${code}`).id;
  }


  // Champ « conducteur » : chauffeur de la coopérative (élément de la base) dans les formulaires déjà créés
  for (const f of await prisma.formulairePartenaire.findMany({ where: { partenaireId: aroId, code: "SINISTRE_AUTO" } })) {
    const champs = (f.champs as { cle: string; type: string }[]).map((c) => (c.cle === "conducteur" && c.type === "TEXTE" ? { ...c, type: "REFERENCE", reference: "CHAUFFEUR" } : c));
    await prisma.formulairePartenaire.update({ where: { id: f.id }, data: { champs } });
  }
  // 3. Déclarations ponctuelles (traitées par G2TP, intermédiaire agréé)
  const declarations = [
    { code: "SINISTRE-AUTO", libelle: "Déclaration de sinistre (accident, vol, incendie…)", cible: "VEHICULE", prerequisId: null, formulaire: "SINISTRE_AUTO", pieces: [{ libelle: "Photos des dégâts", type: "DOCUMENT" }, { libelle: "Procès-verbal (gendarmerie, police)", type: "DOCUMENT", obligatoire: false }, { libelle: "Constat amiable signé", type: "DOCUMENT", obligatoire: false }] },
    { code: "ACCIDENT-VOYAGEUR", libelle: "Déclaration d'accident d'un voyageur assuré", cible: "COOPERATIVE", prerequisId: voyageur, formulaire: "ACCIDENT_VOYAGEUR", pieces: [{ libelle: "Certificat médical", type: "DOCUMENT" }, { libelle: "Copie du billet", type: "DOCUMENT", obligatoire: false }] },
    { code: "DECES-VOYAGEUR", libelle: "Déclaration de décès d'un voyageur assuré", cible: "COOPERATIVE", prerequisId: voyageur, formulaire: "DECES_VOYAGEUR", pieces: [{ libelle: "Acte de décès", type: "DOCUMENT" }, { libelle: "Procès-verbal", type: "DOCUMENT", obligatoire: false }, { libelle: "Pièce d'identité de l'ayant droit", type: "DOCUMENT" }] },
    { code: "AUTRE-DECLARATION", libelle: "Autre déclaration à l'assureur", cible: "COOPERATIVE", prerequisId: distrib, formulaire: "AUTRE_DECLARATION", pieces: [{ libelle: "Justificatif", type: "DOCUMENT", obligatoire: false }] },
  ];
  for (const dcl of declarations) {
    if (await opId(dcl.code)) continue;
    const op = ok(await admin.post(`/api/services/partenaires/${aroId}/operations`).send({
      code: dcl.code, libelle: dcl.libelle, type: "DECLARATION", cible: dcl.cible, periodicite: "UNIQUE", gratuit: true, prix: 0, piecesRequises: [],
      modesPaiement: ["EN_LIGNE"], accordId, prerequisId: dcl.prerequisId, actif: true, delaiJours: 5,
      conditionsCommerciales: "Déclaration gratuite, traitée par G2TP pour le compte d'ARO. Vous suivez l'instruction et échangez dans la demande.",
    }), `déclaration ${dcl.code}`);
    ok(await aro.put(`/api/services/operations/${op.id}/pieces`).send({
      pieces: [
        { libelle: formulaires[dcl.formulaire].titre, type: "FORMULAIRE", formulaireId: fid[dcl.formulaire], obligatoire: true, signatureRequise: false },
        ...dcl.pieces.map((x) => ({ libelle: x.libelle, type: x.type, obligatoire: (x as { obligatoire?: boolean }).obligatoire ?? true, signatureRequise: false })),
      ],
    }), `pièces ${dcl.code}`);
  }

  // 4. Offres détaillées pour les membres, reliées aux opérations à demander
  const ids = async (codes: string[]) => (await prisma.operationService.findMany({ where: { partenaireId: aroId, code: { in: codes } }, select: { id: true } })).map((x) => x.id);
  const offres = [
    {
      titre: "Assurance auto 3 mois — offre spéciale gare d'Amoronankona",
      description: "Responsabilité civile et garanties ARO pour vos véhicules pendant 3 mois : 90 000 Ar au lieu de 120 000 Ar. Rendez-vous et paiement dans l'agence ARO de votre choix, attestation délivrée par G2TP. Renouvellement 3 mois à 90 000 Ar, livré à la gare ou en agence.",
      conditions: "Réservé aux coopératives rattachées à la gare d'Amoronankona ayant souscrit l'offre. Pièces : carte grise, CIN du propriétaire, ancienne attestation pour un renouvellement. Sinistre à déclarer dans les 5 jours ouvrés. Rémunération de la coopérative : 5 000 Ar par souscription, 1 000 Ar par renouvellement, versée par G2TP.",
      codes: ["DISTRIB-ARO", "AUTO-GARE-3M", "RENOUV-3M", "SINISTRE-AUTO", "AUTRE-DECLARATION"],
    },
    {
      titre: "Assurance voyageur — 2 000 Ar par passager",
      description: "Vendue avec le billet : en cas d'accident, indemnité de 300 000 à 500 000 Ar ; en cas de décès, jusqu'à 2 000 000 Ar versés à la famille. Sans frais pour le chauffeur ni le propriétaire.",
      conditions: "Activation par une demande de publication : l'option apparaît ensuite dans vos options de voyage. Déclarer l'accident ou le décès avec le n° du billet. Répartition : 1 000 Ar ARO, 200 Ar coopérative, 200 Ar gare, 600 Ar CPP.",
      codes: ["ASSUR-VOYAGEUR", "ACCIDENT-VOYAGEUR", "DECES-VOYAGEUR", "ASSUR-VOYAGEUR-STOP"],
    },
  ];
  for (const o of offres) {
    // offre déjà créée (éventuellement renommée par textesAro) : seules les opérations liées sont mises à jour
    const ex = await prisma.offrePartenaire.findFirst({ where: { partenaireId: aroId, titre: { in: [o.titre, "Assurance automobile — tarif spécial gare d'Amoronankona"].filter((t) => o.titre.startsWith("Assurance auto") || t === o.titre) } } });
    if (ex) {
      await prisma.offrePartenaire.update({ where: { id: ex.id }, data: { operations: { set: (await ids(o.codes)).map((id) => ({ id })) } } });
      continue;
    }
    const body = { titre: o.titre, description: o.description, conditions: o.conditions, actif: true, operationIds: await ids(o.codes) };
    if (ex) ok(await aro.put(`/api/services/offres/${ex.id}`).send(body), `offre ${o.titre}`);
    else ok(await aro.post(`/api/services/partenaires/${aroId}/offres`).send(body), `offre ${o.titre}`);
  }
}

/**
 * Textes vus par les coopératives : courts, fondés sur les produits d'aro.mg (packs auto Mandeha, Miaraka,
 * Tafita, Milay). La répartition des commissions et les accords sont des notes internes (super admin).
 */
async function textesAro(aroId: string) {
  await prisma.partenaire.update({
    where: { id: aroId },
    data: { description: "Assureur de référence à Madagascar depuis 50 ans, 27 agences. Assurance automobile de la flotte et assurance des voyageurs." },
  });
  const DECL = "Déclaration gratuite : remplissez le formulaire et joignez les pièces. Vous suivez l'instruction dans la demande.";
  const ops: Record<string, { conditions: string; note: string }> = {
    "DISTRIB-ARO": {
      conditions: "Permet de proposer les assurances ARO aux propriétaires de votre coopérative, de demander les renouvellements et de déclarer les sinistres.",
      note: "Validée par G2TP, intermédiaire agréé d'ARO (agrément en cours). Rémunération des coopératives versée par G2TP selon l'accord.",
    },
    "AUTO-GARE-3M": {
      conditions: "Contrat de 3 mois au tarif gare. Pack à choisir avec l'agence ARO (Mandeha, Miaraka, Tafita ou Milay). Rendez-vous et paiement en agence. Pièces : carte grise, CIN du propriétaire.",
      note: "Commissions déduites du prix ARO : 5 000 Ar coopérative, 5 000 Ar gare (G2TP), 5 000 Ar CPP ; net ARO 75 000 Ar. ARO verse les commissions à G2TP au relevé mensuel. Tarif par pack à confirmer avec ARO.",
    },
    "RENOUV-3M": {
      conditions: "Renouvellement pour 3 mois. Attestation livrée à la gare ou en agence ARO. Paiement en ligne, en caisse de gare, au bureau G2TP ou en agence.",
      note: "Commissions déduites : 1 000 Ar coopérative, 10 % G2TP, 5 % CPP ; net ARO 75 500 Ar.",
    },
    "ASSUR-VOYAGEUR": {
      conditions: "Ajoute l'assurance voyageur (2 000 Ar par passager) à vos options de voyage, après validation.",
      note: "Répartition par passager : 1 000 Ar ARO, 200 Ar coopérative, 200 Ar gare, 600 Ar CPP. La coopérative remet l'encaissé à G2TP, qui reverse.",
    },
    "ASSUR-VOYAGEUR-STOP": { conditions: "Retire l'assurance voyageur de vos options de voyage.", note: "" },
    "SINISTRE-AUTO": { conditions: `${DECL} À déclarer sous 5 jours ouvrés.`, note: "Instruite par G2TP pour ARO." },
    "ACCIDENT-VOYAGEUR": { conditions: `${DECL} Indiquez le n° du billet.`, note: "Instruite par G2TP pour ARO." },
    "DECES-VOYAGEUR": { conditions: `${DECL} Indiquez le n° du billet et l'ayant droit.`, note: "Instruite par G2TP pour ARO." },
    "AUTRE-DECLARATION": { conditions: DECL, note: "Instruite par G2TP pour ARO." },
  };
  for (const [code, t] of Object.entries(ops)) await prisma.operationService.updateMany({ where: { partenaireId: aroId, code }, data: { conditionsCommerciales: t.conditions, noteInterne: t.note || null } });

  const offres = [
    {
      anciens: ["Assurance auto 3 mois — offre spéciale gare d'Amoronankona"],
      titre: "Assurance automobile — tarif spécial gare d'Amoronankona",
      description: "Les 4 packs ARO : Mandeha (responsabilité civile + recours), Miaraka (+ incendie, vol, bris de glace), Tafita (+ tierce collision, remorquage jusqu'à 200 000 Ar, véhicule de remplacement 8 jours) et Milay (tous risques, remorquage jusqu'à 500 000 Ar). Contrat de 3 mois : 90 000 Ar au lieu de 120 000 Ar.",
      conditions: "Réservé aux coopératives de la gare d'Amoronankona ayant souscrit. Pièces : carte grise, CIN du propriétaire. Sinistre à déclarer sous 5 jours ouvrés.",
      note: "Contrats établis par G2TP. Rémunération coopérative : 5 000 Ar par souscription, 1 000 Ar par renouvellement, versée par G2TP. Tarif gare à confirmer pack par pack avec ARO.",
    },
    {
      anciens: [],
      titre: "Assurance voyageur — 2 000 Ar par passager",
      description: "Vendue avec le billet. Accident : 300 000 à 500 000 Ar. Décès : jusqu'à 2 000 000 Ar pour la famille. Sans frais pour le chauffeur ni le propriétaire.",
      conditions: "Activée après validation de votre demande. En cas d'accident ou de décès, déclarez-le avec le n° du billet.",
      note: "Répartition par passager : 1 000 Ar ARO, 200 Ar coopérative, 200 Ar gare, 600 Ar CPP.",
    },
  ];
  for (const o of offres) {
    const ex = await prisma.offrePartenaire.findFirst({ where: { partenaireId: aroId, titre: { in: [o.titre, ...o.anciens] } } });
    if (ex) await prisma.offrePartenaire.update({ where: { id: ex.id }, data: { titre: o.titre, description: o.description, conditions: o.conditions, noteInterne: o.note } });
  }
  await prisma.accordDistribution.updateMany({
    where: { partenaireId: aroId },
    data: { description: "Les coopératives de la gare orientent leurs propriétaires et passagers vers ARO. G2TP, propriétaire de la gare et intermédiaire agréé, établit les contrats." },
  });
}
