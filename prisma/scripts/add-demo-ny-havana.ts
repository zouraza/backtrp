/**
 * Démo « NY Havana — Assurances » (idempotent), sur le même principe qu'ARO — passe par l'API :
 *  - partenaire NY Havana (assurance), réservé au taxi-brousse, avec son logo officiel (nyhavana.mg), compte nyhavana / nyhavana1234 ;
 *  - ses 28 agences (24 agences centrales, 4 agences générales) comme points de vente, d'après la page
 *    « Nos agences » de nyhavana.mg (novembre 2026) ; positions GPS approximatives au centre-ville, à confirmer ;
 *  - accord de distribution NY Havana × gare d'Amoronankona (NY Havana traite elle-même ; un intermédiaire agréé
 *    comme G2TP peut être désigné dans l'accord) ;
 *  - souscription de la coopérative, assurance automobile (souscription et renouvellement, prime sur devis de
 *    l'agence), déclarations (sinistre, autre) avec formulaires, offre détaillée ; adhésion de la Coop Démo.
 * Tarifs et commissions : non communiqués par NY Havana, à négocier (notes internes).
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
const ROUGE = "#d71920"; // rouge du logo NY Havana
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

const TANA = "Antananarivo";
/** Agences de nyhavana.mg/nos-agences (nom, ville, adresse, téléphones). Positions : centre-ville ou quartier, approximatives. */
const AGENCES: { nom: string; ville: string; adresse: string; telephone?: string; lat: number; lng: number }[] = [
  { nom: "NY Havana Antananarivo — siège (67 Ha)", ville: TANA, adresse: "Immeuble NY Havana, Zone des 67 Ha, BP 3881, Antananarivo 101", telephone: "034 07 220 30 / 032 04 511 06", lat: -18.9005, lng: 47.509 },
  { nom: "NY Havana Antananarivo II — Ankorondrano", ville: TANA, adresse: "Ex-Village des jeux Ankorondrano, BP 8137, Antananarivo 101", telephone: "034 07 220 31 / 032 05 008 58", lat: -18.879, lng: 47.522 },
  { nom: "NY Havana Antananarivo III — Ambatomena", ville: TANA, adresse: "30 rue Jean Jaurès, Ambatomena, BP 54, Antananarivo 101", telephone: "034 07 220 36 / 032 05 008 24", lat: -18.9045, lng: 47.5235 },
  { nom: "NY Havana CAP 3000 — Andraharo", ville: TANA, adresse: "Enceinte CAP 3000, Andraharo, Antananarivo 101", telephone: "034 07 220 79 / 032 05 008 45", lat: -18.8885, lng: 47.5145 },
  { nom: "NY Havana Indépendance", ville: TANA, adresse: "18 avenue de l'Indépendance, BP 405, Antananarivo 101", telephone: "034 07 220 84 / 032 05 008 64", lat: -18.9071, lng: 47.5245 },
  { nom: "NY Havana Minoris — Ambohibao", ville: TANA, adresse: "Lot 003 G Bis Ambohibao Antehiroka, BP 11010, Antananarivo 101", telephone: "034 07 220 90 / 032 05 008 78", lat: -18.855, lng: 47.487 },
  { nom: "NY Havana Itaosy", ville: TANA, adresse: "Centre commercial Horizon Ivato, Antanikatsaka Itaosy, Antananarivo 102", telephone: "034 07 220 87 / 032 05 008 69", lat: -18.923, lng: 47.471 },
  { nom: "NY Havana Diego", ville: "Antsiranana", adresse: "Immeuble NY Havana, avenue Lally Tollendal, BP 337, Antsiranana 201", telephone: "034 07 220 40 / 032 05 008 66", lat: -12.2787, lng: 49.2917 },
  { nom: "NY Havana Antsirabe", ville: "Antsirabe", adresse: "Immeuble La Planète, avenue Jean Ralaimongo, BP 194, Antsirabe", telephone: "034 07 220 39 / 032 05 008 33", lat: -19.8659, lng: 47.0333 },
  { nom: "NY Havana Mahajanga", ville: "Mahajanga", adresse: "Rue Henri Palu, BP 367, Mahajanga", telephone: "034 07 220 44 / 032 79 358 41", lat: -15.7167, lng: 46.3167 },
  { nom: "NY Havana Toamasina", ville: "Toamasina", adresse: "Boulevard de l'OUA, BP 158, Toamasina", telephone: "034 07 220 46 / 032 05 008 19", lat: -18.1492, lng: 49.4023 },
  { nom: "NY Havana Taolagnaro", ville: "Taolagnaro", adresse: "Immeuble NY Havana, Ampasikabo, BP 114, Taolagnaro", telephone: "034 07 220 26 / 032 05 008 39", lat: -25.0225, lng: 46.9854 },
  { nom: "NY Havana Nosy Be", ville: "Nosy Be", adresse: "Ambonara, en face d'Air Madagascar, Nosy Be", telephone: "034 07 220 43 / 032 03 008 02", lat: -13.4, lng: 48.2667 },
  { nom: "NY Havana Moramanga", ville: "Moramanga", adresse: "Fokontany Ambarilava, Moramanga", telephone: "034 07 220 48 / 032 03 008 74", lat: -18.9333, lng: 48.2 },
  { nom: "NY Havana Ambositra", ville: "Ambositra", adresse: "Andrefantsena, Ambositra", telephone: "034 07 220 51 / 032 05 008 29", lat: -20.5306, lng: 47.2442 },
  { nom: "NY Havana Antsohihy", ville: "Antsohihy", adresse: "Ambalabe Ouest, Antsohihy 407", telephone: "034 07 220 45 / 032 05 008 26", lat: -14.8796, lng: 47.9875 },
  { nom: "NY Havana Ambatondrazaka", ville: "Ambatondrazaka", adresse: "Antsahatanteraka, BP 60, Ambatondrazaka 503", telephone: "034 07 220 47 / 032 61 190 24", lat: -17.8333, lng: 48.4167 },
  { nom: "NY Havana Toliara", ville: "Toliara", adresse: "Boulevard Galliéni, BP 27, Toliara", telephone: "034 07 220 52 / 032 05 008 34", lat: -23.35, lng: 43.6667 },
  { nom: "NY Havana Sambava", ville: "Sambava", adresse: "Immeuble NY Havana, Ambodisatrana, BP 74, Sambava", telephone: "034 07 220 41 / 032 05 008 42", lat: -14.2667, lng: 50.1667 },
  { nom: "NY Havana Fianarantsoa", ville: "Fianarantsoa", adresse: "ISAHA, BP 1261, Fianarantsoa 301", telephone: "034 07 220 49 / 032 03 008 75", lat: -21.4536, lng: 47.0857 },
  { nom: "NY Havana Antalaha", ville: "Antalaha", adresse: "Boulevard de Paris, BP 150, Antalaha 206", telephone: "034 07 220 42 / 032 05 008 54", lat: -14.9003, lng: 50.2788 },
  { nom: "NY Havana Analavory", ville: "Analavory", adresse: "Lot AVI 56, Analavory 117", telephone: "034 07 220 38 / 032 05 008 27", lat: -18.965, lng: 46.74 },
  { nom: "NY Havana Morondava", ville: "Morondava", adresse: "Avenue Philibert Tsiranana, BP 157, Morondava 619", telephone: "034 07 220 53 / 032 03 008 62", lat: -20.2833, lng: 44.2833 },
  { nom: "NY Havana Manakara", ville: "Manakara", adresse: "Boulevard n° 1 Làlan'ny Firaisina, BP 60, Manakara 316", telephone: "034 07 220 50 / 032 05 008 23", lat: -22.1333, lng: 48.0167 },
  // Agences générales
  { nom: "Agence générale Union (RAR) — Ambohijatovo", ville: TANA, adresse: "Lot IA 68 rue Ramelina, 1er étage, Ambohijatovo, BP 3272, Antananarivo", telephone: "020 78 267 28 / 032 07 174 01", lat: -18.912, lng: 47.526 },
  { nom: "Agence générale Paositra Malagasy — Antaninarenina", ville: TANA, adresse: "Place Philibert Tsiranana, Antaninarenina, BP 555, Antananarivo 101", lat: -18.91, lng: 47.527 },
  { nom: "Agence générale SAMASS — Ampandrana", ville: TANA, adresse: "Lot II B 37 Ampandrana Ouest, Antananarivo", telephone: "032 02 408 83 / 033 12 646 99", lat: -18.902, lng: 47.535 },
  { nom: "Agence générale Avenir — Ambanja", ville: "Ambanja", adresse: "Lot 05 D06170, Tanambao Mission, Ambanja 203", telephone: "032 11 064 60", lat: -13.6833, lng: 48.45 },
];

async function main() {
  const admin = await login("admin", "admin1234");
  const gare = await prisma.organisation.findUniqueOrThrow({ where: { nom: "Gare routière d'Amoronankona" } });

  // Partenaire
  let p = await prisma.partenaire.findUnique({ where: { code: "NY_HAVANA" } });
  if (!p) {
    p = ok(
      await admin.post("/api/services/partenaires").send({
        code: "NY_HAVANA", nom: "NY Havana — Assurances", categorie: "ASSURANCE", couleur: ROUGE,
        description: "Assurances et Réassurance NY Havana : automobile, transport, responsabilité civile, accident et protection des personnes. 28 agences dans toute l'île.",
        contact: "info@nyhavana.mg · +261 34 07 220 32",
        conditionsGenerales: "Les garanties sont celles du contrat NY Havana souscrit. L'attestation d'assurance est délivrée par l'agence après paiement de la prime. Toute fausse déclaration entraîne la nullité de la garantie. Les sinistres se déclarent sans délai auprès d'une agence NY Havana.",
        reglement: "Offres distribuées par CPP-Transport et les organisations partenaires (gares). Les commissions sont réglées selon le relevé mensuel.",
        piecesAdhesion: [{ nom: "Statuts de la coopérative", obligatoire: true }, { nom: "Carte fiscale (NIF / STAT)", obligatoire: true }],
        validationAdhesion: true,
        siteExterne: "https://nyhavana.mg",
        typesActivite: ["TAXI_BROUSSE"],
      }),
      "partenaire NY Havana",
    );
  }
  const pid = p!.id;
  // Logo officiel (nyhavana.mg, logo.png) et rouge de la marque
  if (p!.couleur !== ROUGE) await prisma.partenaire.update({ where: { id: pid }, data: { couleur: ROUGE } });
  if (!p!.logo) ok(await admin.post(`/api/services/partenaires/${pid}/logo`).attach("fichier", readFileSync(path.join(ICI, "assets/ny-havana-logo.png")), { filename: "ny-havana-logo.png", contentType: "image/png" }), "logo NY Havana");
  if (!(await prisma.user.findUnique({ where: { username: "nyhavana" } })))
    await prisma.user.create({ data: { username: "nyhavana", displayName: "NY Havana — Assurances", role: "PARTENAIRE", partenaireId: pid, passwordHash: await bcrypt.hash("nyhavana1234", 10) } });

  // Accord de distribution avec la gare (offres réservées à ses coopératives)
  let accord = await prisma.accordDistribution.findFirst({ where: { partenaireId: pid, organisationId: gare.id } });
  if (!accord)
    accord = ok(await admin.post("/api/services/accords").send({ partenaireId: pid, organisationId: gare.id, libelle: "Assurance flotte NY Havana — coopératives de la gare", description: "Les coopératives de la gare d'Amoronankona orientent leurs propriétaires vers les agences NY Havana." }), "accord NY Havana × gare");

  const typeAssurance = await prisma.typeDocument.findUnique({ where: { code: "ASSURANCE_VEHICULE" } });
  const base = { periodicite: "UNIQUE", piecesRequises: [], actif: true, accordId: accord!.id, comCpp: 0, comCoop: 0, comIntermediaire: 0 };
  const opId = async (code: string) => (await prisma.operationService.findFirst({ where: { partenaireId: pid, code } }))?.id ?? null;
  const NOTE_TARIF = "Prime et commissions non communiquées par NY Havana : à négocier (commission coopérative, gare et CPP).";

  // 1. Souscription de la coopérative (préalable)
  if (!(await opId("DISTRIB-NYH")))
    ok(await admin.post(`/api/services/partenaires/${pid}/operations`).send({
      ...base, code: "DISTRIB-NYH", libelle: "Souscription de la coopérative — proposer les assurances NY Havana à ses membres", type: "SOUSCRIPTION", cible: "COOPERATIVE",
      gratuit: true, prix: 0, modesPaiement: ["EN_LIGNE"], delaiJours: 2,
      conditionsCommerciales: "Permet de proposer les assurances NY Havana aux propriétaires de votre coopérative, de demander les renouvellements et de déclarer les sinistres.",
    }), "souscription de la coopérative");
  const distrib = (await opId("DISTRIB-NYH"))!;

  // 2. Assurance automobile : prime sur devis de l'agence (montant saisi à la demande)
  const ops = [
    {
      code: "AUTO-NYH", libelle: "Assurance automobile NY Havana — souscription", type: "SOUSCRIPTION", cible: "VEHICULE", prixVariable: true, prix: 0,
      modesPaiement: ["POINT_VENTE"], delaiJours: 2, typeDocumentId: typeAssurance?.id ?? null, prerequisId: distrib,
      conditionsCommerciales: "Prime établie par l'agence NY Havana (devis) selon le véhicule et les garanties. Indiquez le montant du devis. Paiement et attestation en agence. Pièces : carte grise, CIN du propriétaire.",
      noteInterne: NOTE_TARIF,
    },
    {
      code: "RENOUV-NYH", libelle: "Renouvellement assurance automobile NY Havana", type: "DEMANDE", typeDemande: "Renouvellement", cible: "VEHICULE", prixVariable: true, prix: 0,
      modesPaiement: ["EN_LIGNE", "CAISSE_GARE", "POINT_VENTE"], livraison: true, delaiJours: 2, typeDocumentId: typeAssurance?.id ?? null, prerequisId: distrib,
      conditionsCommerciales: "Montant de l'avis d'échéance NY Havana. Attestation livrée à la gare ou en agence. Paiement en ligne, en caisse de gare ou en agence.",
      noteInterne: NOTE_TARIF,
    },
  ];
  for (const o of ops) if (!(await opId(o.code))) ok(await admin.post(`/api/services/partenaires/${pid}/operations`).send({ ...base, ...o }), `opération ${o.code}`);

  // Pièces de l'assurance auto : documents du dossier du véhicule (la dernière version est transmise à NY Havana)
  const carteGrise = await prisma.typeDocument.findUnique({ where: { code: "CARTE_GRISE" } });
  const piecesAuto: Record<string, { libelle: string; typeDocumentId: string | null; obligatoire: boolean; description: string }[]> = {
    "AUTO-NYH": [{ libelle: "Carte grise", typeDocumentId: carteGrise?.id ?? null, obligatoire: true, description: "Utilisez la carte grise du dossier du véhicule : NY Havana verra toujours sa dernière version." }],
    "RENOUV-NYH": [
      { libelle: "Carte grise", typeDocumentId: carteGrise?.id ?? null, obligatoire: true, description: "Document du dossier du véhicule." },
      { libelle: "Attestation d'assurance en cours", typeDocumentId: typeAssurance?.id ?? null, obligatoire: false, description: "Dernière attestation du dossier du véhicule." },
    ],
  };
  for (const [code, pieces] of Object.entries(piecesAuto)) {
    const id = await opId(code);
    if (id && !(await prisma.pieceOperation.count({ where: { operationId: id } })))
      ok(await admin.put(`/api/services/operations/${id}/pieces`).send({ pieces: pieces.map((x) => ({ ...x, type: "DOCUMENT" })) }), `pièces ${code}`);
  }

  // 3. Formulaires et déclarations (compte NY Havana)
  const nyh = await login("nyhavana", "nyhavana1234");
  const formulaires: Record<string, { titre: string; description: string; champs: object[] }> = {
    SINISTRE_AUTO: {
      titre: "Déclaration de sinistre automobile",
      description: "À remplir sans délai après le sinistre. Joignez les photos et, s'il existe, le procès-verbal.",
      champs: [
        { cle: "immatriculation", libelle: "Immatriculation", type: "TEXTE", obligatoire: true, source: "vehicule.immatriculation" },
        { cle: "dateSinistre", libelle: "Date du sinistre", type: "DATE", obligatoire: true },
        { cle: "lieu", libelle: "Lieu (route, PK, commune)", type: "TEXTE", obligatoire: true },
        { cle: "nature", libelle: "Nature du sinistre", type: "CHOIX", obligatoire: true, options: ["Accident de circulation", "Vol", "Incendie", "Bris de glace", "Autre"] },
        { cle: "conducteur", libelle: "Conducteur au moment du sinistre", type: "REFERENCE", reference: "CHAUFFEUR", obligatoire: true },
        { cle: "circonstances", libelle: "Circonstances", type: "ZONE", obligatoire: true },
        { cle: "tiers", libelle: "Tiers impliqué (nom, véhicule, assureur)", type: "ZONE" },
        { cle: "blesses", libelle: "Y a-t-il des blessés ?", type: "CASE" },
        { cle: "numeroPv", libelle: "N° du procès-verbal (gendarmerie, police)", type: "TEXTE" },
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
    const ex = await prisma.formulairePartenaire.findUnique({ where: { partenaireId_code: { partenaireId: pid, code } } });
    fid[code] = ex ? ex.id : ok(await nyh.post(`/api/services/partenaires/${pid}/formulaires`).send({ code, ...f }), `formulaire ${code}`).id;
  }

  // Champ « conducteur » : chauffeur de la coopérative (élément de la base) dans les formulaires déjà créés
  for (const f of await prisma.formulairePartenaire.findMany({ where: { partenaireId: pid, code: "SINISTRE_AUTO" } })) {
    const champs = (f.champs as { cle: string; type: string }[]).map((c) => (c.cle === "conducteur" && c.type === "TEXTE" ? { ...c, type: "REFERENCE", reference: "CHAUFFEUR" } : c));
    await prisma.formulairePartenaire.update({ where: { id: f.id }, data: { champs } });
  }
  const declarations = [
    { code: "SINISTRE-NYH", libelle: "Déclaration de sinistre (accident, vol, incendie…)", cible: "VEHICULE", formulaire: "SINISTRE_AUTO", pieces: [{ libelle: "Photos des dégâts", obligatoire: true }, { libelle: "Procès-verbal (gendarmerie, police)", obligatoire: false }, { libelle: "Constat amiable signé", obligatoire: false }] },
    { code: "AUTRE-DECLARATION-NYH", libelle: "Autre déclaration à l'assureur", cible: "COOPERATIVE", formulaire: "AUTRE_DECLARATION", pieces: [{ libelle: "Justificatif", obligatoire: false }] },
  ];
  for (const dcl of declarations) {
    if (await opId(dcl.code)) continue;
    const op = ok(await admin.post(`/api/services/partenaires/${pid}/operations`).send({
      ...base, code: dcl.code, libelle: dcl.libelle, type: "DECLARATION", cible: dcl.cible, gratuit: true, prix: 0, modesPaiement: ["EN_LIGNE"], prerequisId: distrib, delaiJours: 5,
      conditionsCommerciales: "Déclaration gratuite : remplissez le formulaire et joignez les pièces. Vous suivez l'instruction dans la demande.",
    }), `déclaration ${dcl.code}`);
    ok(await nyh.put(`/api/services/operations/${op.id}/pieces`).send({
      pieces: [
        { libelle: formulaires[dcl.formulaire].titre, type: "FORMULAIRE", formulaireId: fid[dcl.formulaire], obligatoire: true, signatureRequise: false },
        ...dcl.pieces.map((x) => ({ libelle: x.libelle, type: "DOCUMENT", obligatoire: x.obligatoire, signatureRequise: false })),
      ],
    }), `pièces ${dcl.code}`);
  }

  // 4. Agences (points de vente) : souscriptions et renouvellements
  const opIds = (await prisma.operationService.findMany({ where: { partenaireId: pid, code: { in: ["AUTO-NYH", "RENOUV-NYH"] } }, select: { id: true } })).map((x) => x.id);
  const existants = new Set((await prisma.pointVente.findMany({ where: { partenaireId: pid }, select: { nom: true } })).map((x) => x.nom));
  for (const a of AGENCES) {
    if (existants.has(a.nom)) continue;
    ok(await admin.post(`/api/services/partenaires/${pid}/points-vente`).send({ ...a, adresse: `${a.adresse} (position approximative, à confirmer)`, horaires: "Lun–ven 8h–17h", operationIds: opIds }), `agence ${a.nom}`);
  }

  // 5. Offre détaillée reliée aux opérations
  if (!(await prisma.offrePartenaire.findFirst({ where: { partenaireId: pid } }))) {
    const ids = (await prisma.operationService.findMany({ where: { partenaireId: pid }, select: { id: true } })).map((x) => x.id);
    ok(await nyh.post(`/api/services/partenaires/${pid}/offres`).send({
      titre: "Assurance automobile NY Havana — coopératives de la gare",
      description: "Assurance de vos véhicules auprès de NY Havana : prime établie sur devis par l'agence selon le véhicule et les garanties choisies. Souscription et renouvellement dans les 28 agences de l'île, attestation délivrée en agence.",
      conditions: "Réservé aux coopératives de la gare d'Amoronankona ayant souscrit. Pièces : carte grise, CIN du propriétaire. Sinistre à déclarer sans délai.",
      actif: true, operationIds: ids,
    }), "offre NY Havana");
  }

  // Adhésion de démonstration (Coop Démo)
  const coop = await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } });
  if (!(await prisma.adhesionService.findUnique({ where: { cooperativeId_partenaireId: { cooperativeId: coop.id, partenaireId: pid } } })))
    await prisma.adhesionService.create({ data: { cooperativeId: coop.id, partenaireId: pid, statut: "ACTIVE", conditionsVersion: 1, canal: "SMS", signeLe: new Date(), signePar: "Coop Démo", valideeLe: new Date(), valideePar: "NY Havana" } });

  console.log(`Démo NY Havana prête : ${AGENCES.length} agences, accord avec la gare, souscription coopérative, assurance auto (sur devis), déclarations, offre, adhésion de la Coop Démo.`);
}

main().finally(() => prisma.$disconnect());
