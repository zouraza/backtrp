/**
 * Démo « Jovena — carte ENERGY+ » (idempotent) — passe par l'API.
 * Source : offre « La carte ENERGY+ de Jovena » (prix pompe gasoil 4 860 Ar TTC au 30/09/2026).
 *  - logo du partenaire ;
 *  - formulaires Jovena : demande de carte, accès à l'interface client, contact ;
 *  - souscriptions : carte personne morale (coopérative, 15 Ar/L sur le parc) et carte véhicule (100 Ar/L),
 *    avec les pièces à fournir de l'offre (documents, modèles à télécharger, formulaires) ;
 *  - offres cashback 15 % (lubrifiants, lave-glace, liquide de refroidissement) créditées sur la cagnotte ;
 *  - une carte véhicule de la Coop Démo souscrite, avec achats cashback et une utilisation de la cagnotte.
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

/** PDF d'une page (Helvetica, WinAnsi) : modèle à télécharger, compléter et signer. */
function pdf(titre: string, lignes: string[]) {
  const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const corps = [`BT /F1 16 Tf 60 780 Td (${esc(titre)}) Tj ET`, ...lignes.map((l, i) => `BT /F1 11 Tf 60 ${740 - i * 22} Td (${esc(l)}) Tj ET`)].join("\n");
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${Buffer.byteLength(corps, "latin1")} >>\nstream\n${corps}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
  ];
  let out = "%PDF-1.4\n";
  const offs: number[] = [];
  objs.forEach((o, i) => {
    offs.push(Buffer.byteLength(out, "latin1"));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

const CONDITIONS_CARTE = [
  "Carte ENERGY+ gratuite et sans abonnement, utilisable dans les 117 stations Jovena de Madagascar.",
  "Carte à puce sécurisée par code confidentiel ; individualisée par véhicule (immatriculation) ou carte parc.",
  "Carte de pointage : paiement en espèces à la pompe ; volume capté par le contrôleur DOMS, remise déclenchée en passant la carte en fin d'opération.",
  "Prix appliqué : prix affiché à la pompe (gasoil 4 860 Ar TTC au 30/09/2026, susceptible de changement).",
  "Relevé détaillé du mois M transmis à partir du 5 du mois M+1 ; interface client gratuite www.jovena.mg (7j/7, 24h/24).",
  "Remplacement d'une carte perdue ou détériorée : 24 000 Ar TTC (banque ou mobile money).",
].join("\n");

async function main() {
  const admin = await login("admin", "admin1234");
  const jovena = await login("jovena", "jovena1234");
  const demo = await login("coop.demo", "demo1234");
  const J = await prisma.partenaire.findUniqueOrThrow({ where: { code: "JOVENA" } });

  // 1. Logo
  if (!J.logo) ok(await admin.post(`/api/services/partenaires/${J.id}/logo`).attach("fichier", readFileSync(path.join(ICI, "assets/jovena-logo.png")), { filename: "jovena-logo.png", contentType: "image/png" }), "logo");

  // 2. Formulaires du partenaire
  const formulaires: Record<string, { titre: string; description: string; champs: object[] }> = {
    DEMANDE_CARTE: {
      titre: "Formulaire de demande de carte ENERGY+",
      description: "À compléter en ligne, imprimer, signer et joindre.",
      champs: [
        { cle: "raisonSociale", libelle: "Raison sociale / titulaire", type: "TEXTE", obligatoire: true, source: "cooperative.nom" },
        { cle: "nif", libelle: "NIF", type: "TEXTE", source: "cooperative.nif" },
        { cle: "stat", libelle: "N° STAT", type: "TEXTE", source: "cooperative.stat" },
        { cle: "adresse", libelle: "Adresse", type: "TEXTE", obligatoire: true, source: "cooperative.adresse" },
        { cle: "representant", libelle: "Représentant légal", type: "TEXTE", obligatoire: true, source: "cooperative.responsable" },
        { cle: "telephone", libelle: "Téléphone", type: "TEXTE", obligatoire: true, source: "cooperative.telephone" },
        { cle: "typeCarte", libelle: "Type de carte", type: "CHOIX", obligatoire: true, options: ["Carte véhicule (immatriculation)", "Carte parc (plusieurs véhicules)", "Carte parc II (liste de véhicules définie)"] },
        { cle: "immatriculations", libelle: "Immatriculation(s) concernée(s)", type: "ZONE", source: "vehicule.immatriculation", aide: "Une par ligne pour une carte parc II" },
        { cle: "carburant", libelle: "Carburant", type: "CHOIX", obligatoire: true, options: ["Gasoil", "Sans plomb"] },
        { cle: "volumeMensuel", libelle: "Volume mensuel estimé (litres)", type: "NOMBRE" },
        { cle: "date", libelle: "Date", type: "DATE", source: "date.jour" },
      ],
    },
    ACCES_INTERFACE: {
      titre: "Formulaire d'accès à l'interface client",
      description: "Personnes habilitées à consulter les cartes sur www.jovena.mg.",
      champs: [
        { cle: "nom", libelle: "Nom et prénom de la personne habilitée", type: "TEXTE", obligatoire: true, source: "cooperative.responsable" },
        { cle: "fonction", libelle: "Fonction", type: "TEXTE", obligatoire: true },
        { cle: "email", libelle: "Email (identifiant de connexion)", type: "TEXTE", obligatoire: true, source: "cooperative.email" },
        { cle: "telephone", libelle: "Téléphone", type: "TEXTE", source: "cooperative.responsableTelephone" },
        { cle: "consultation", libelle: "Consultation des consommations", type: "CASE" },
        { cle: "blocage", libelle: "Blocage / déblocage des cartes", type: "CASE" },
        { cle: "factures", libelle: "Réédition des factures", type: "CASE" },
      ],
    },
    CONTACT: {
      titre: "Fiche contact du transporteur",
      description: "Coordonnées du propriétaire du véhicule.",
      champs: [
        { cle: "nom", libelle: "Nom du propriétaire", type: "TEXTE", obligatoire: true, source: "proprietaire.nom" },
        { cle: "cin", libelle: "N° CIN", type: "TEXTE", obligatoire: true, source: "proprietaire.cin" },
        { cle: "telephone", libelle: "Téléphone", type: "TEXTE", obligatoire: true, source: "proprietaire.telephone" },
        { cle: "adresse", libelle: "Adresse de résidence", type: "TEXTE", source: "proprietaire.adresse" },
        { cle: "immatriculation", libelle: "Immatriculation", type: "TEXTE", obligatoire: true, source: "vehicule.immatriculation" },
      ],
    },
  };
  const fid: Record<string, string> = {};
  for (const [code, f] of Object.entries(formulaires)) {
    const ex = await prisma.formulairePartenaire.findUnique({ where: { partenaireId_code: { partenaireId: J.id, code } } });
    fid[code] = ex ? ex.id : ok(await jovena.post(`/api/services/partenaires/${J.id}/formulaires`).send({ code, ...f }), `formulaire ${code}`).id;
  }

  // 3. Opérations de souscription (créées par CPP), pièces paramétrées par Jovena
  const td = Object.fromEntries((await prisma.typeDocument.findMany()).map((t) => [t.code, t.id]));
  const ops = [
    {
      code: "CARTE-PM",
      libelle: "Carte carburant ENERGY+ — personne morale (coopérative)",
      cible: "COOPERATIVE",
      conditionsCommerciales: `Remise de 15 Ar par litre acheté par les véhicules de votre parc.\n${CONDITIONS_CARTE}`,
      tarifUsage: 15,
      uniteUsage: "par litre acheté par le parc",
      pieces: [
        { libelle: "Copie des documents fiscaux (carte fiscale, carte statistique, RCS)", type: "DOCUMENT" },
        { libelle: "Copie certifiée conforme de la pièce d'identité du représentant légal", type: "DOCUMENT" },
        { libelle: "Contrat de prise en main", type: "MODELE", description: "Téléchargez le modèle, complétez-le, signez et joignez-le." },
        { libelle: "Formulaire de demande de carte", type: "FORMULAIRE", formulaire: "DEMANDE_CARTE", signatureRequise: true },
        { libelle: "Formulaire d'accès interface", type: "FORMULAIRE", formulaire: "ACCES_INTERFACE", signatureRequise: true },
        { libelle: "Spécimen de signature", type: "MODELE" },
      ],
    },
    {
      code: "CARTE-ENERGY",
      libelle: "Carte carburant ENERGY+ — véhicule (transporteur)",
      cible: "VEHICULE",
      conditionsCommerciales: `Remise directe de 100 Ar TTC sur chaque litre acheté.\n${CONDITIONS_CARTE}`,
      tarifUsage: 100,
      uniteUsage: "par litre (remise directe)",
      pieces: [
        { libelle: "Copie de la carte grise", type: "DOCUMENT", typeDocument: "CARTE_GRISE" },
        { libelle: "Copie de la CIN du propriétaire", type: "DOCUMENT" },
        { libelle: "Copie de la licence du véhicule", type: "DOCUMENT", typeDocument: "LICENCE" },
        { libelle: "Certificat de résidence", type: "DOCUMENT" },
        { libelle: "Contact", type: "FORMULAIRE", formulaire: "CONTACT" },
        { libelle: "Contrat de prise en main", type: "MODELE" },
        { libelle: "Formulaire de demande de carte", type: "FORMULAIRE", formulaire: "DEMANDE_CARTE", signatureRequise: true },
        { libelle: "Formulaire d'accès interface", type: "FORMULAIRE", formulaire: "ACCES_INTERFACE", signatureRequise: true, obligatoire: false },
        { libelle: "Spécimen de signature", type: "MODELE" },
      ],
    },
  ];
  const modeles: Record<string, Buffer> = {
    "Contrat de prise en main": pdf("Jovena - Contrat de prise en main carte ENERGY+", ["Entre Jovena et : ................................................", "Titulaire de la carte : ..........................................", "Immatriculation(s) : ..............................................", "Le titulaire reconnait avoir recu la carte et son code confidentiel.", "Il s'engage a signaler sans delai toute perte ou vol de la carte.", "", "Fait a ...................... le ......................", "", "Signature du titulaire :                 Cachet Jovena :"]),
    "Spécimen de signature": pdf("Jovena - Specimen de signature", ["Titulaire : ......................................................", "Nom du signataire habilite : ....................................", "Fonction : .......................................................", "", "Signature 1 : ____________________", "", "Signature 2 : ____________________", "", "Signature 3 : ____________________"]),
  };
  for (const o of ops) {
    let op = await prisma.operationService.findFirst({ where: { partenaireId: J.id, code: o.code } });
    if (!op) {
      op = ok(
        await admin.post(`/api/services/partenaires/${J.id}/operations`).send({
          code: o.code, libelle: o.libelle, type: "SOUSCRIPTION", cible: o.cible, periodicite: "UNIQUE", gratuit: true, prix: 0,
          comCppMode: "POURCENTAGE", comCpp: 0, comCoopMode: "POURCENTAGE", comCoop: 0, comIntermediaireMode: "POURCENTAGE", comIntermediaire: 0,
          conditionsCommerciales: o.conditionsCommerciales, piecesRequises: [], delaiJours: 5, actif: true,
          tarifUsage: o.tarifUsage, tarifUsageMode: "MONTANT_FIXE", uniteUsage: o.uniteUsage, sensUsage: "REVENU", lienExterne: "https://www.jovena.mg",
        }),
        `opération ${o.code}`,
      );
    }
    if (!(await prisma.pieceOperation.count({ where: { operationId: op!.id } }))) {
      const pieces = ok(
        await jovena.put(`/api/services/operations/${op!.id}/pieces`).send({
          pieces: o.pieces.map((p) => ({ libelle: p.libelle, type: p.type, description: (p as { description?: string }).description ?? null, obligatoire: (p as { obligatoire?: boolean }).obligatoire ?? true, typeDocumentId: (p as { typeDocument?: string }).typeDocument ? td[(p as { typeDocument: string }).typeDocument] ?? null : null, formulaireId: (p as { formulaire?: string }).formulaire ? fid[(p as { formulaire: string }).formulaire] : null, signatureRequise: (p as { signatureRequise?: boolean }).signatureRequise ?? false })),
        }),
        `pièces ${o.code}`,
      ) as { id: string; libelle: string; type: string }[];
      for (const p of pieces.filter((x) => x.type === "MODELE")) ok(await jovena.post(`/api/services/pieces/${p.id}/modele`).attach("fichier", modeles[p.libelle], { filename: `${p.libelle}.pdf`, contentType: "application/pdf" }), `modèle ${p.libelle}`);
    }
  }

  // 4. Offres : carte ENERGY+ et cashback 15 % sur la cagnotte
  const offres = [
    { titre: "Carte ENERGY+ : 100 Ar de remise par litre", description: "Remise directe de 100 Ar TTC sur chaque litre de carburant acheté avec la carte véhicule ; 15 Ar par litre pour la coopérative sur l'ensemble de son parc.", conditions: "Prix pompe gasoil 4 860 Ar TTC au 30/09/2026, susceptible de changement." },
    { titre: "Lubrifiants : 15 % en cashback", description: "15 % du montant de vos achats de lubrifiants crédités sur la cagnotte de votre carte carburant, utilisable pour vos achats futurs.", conditions: "Achat réglé en station Jovena avec présentation de la carte.", cashbackPourcent: 15, produits: ["LUBRIFIANT"] },
    { titre: "Lave-glace : 15 % en cashback", description: "15 % du montant de vos achats de lave-glace crédités sur la cagnotte de votre carte carburant.", conditions: "Achat réglé en station Jovena avec présentation de la carte.", cashbackPourcent: 15, produits: ["LAVE_GLACE"] },
    { titre: "Liquide de refroidissement : 15 % en cashback", description: "15 % du montant de vos achats de liquide de refroidissement crédités sur la cagnotte de votre carte carburant.", conditions: "Achat réglé en station Jovena avec présentation de la carte.", cashbackPourcent: 15, produits: ["LIQUIDE_REFROIDISSEMENT"] },
  ];
  for (const o of offres) {
    if (!(await prisma.offrePartenaire.findFirst({ where: { partenaireId: J.id, titre: o.titre } }))) ok(await jovena.post(`/api/services/partenaires/${J.id}/offres`).send({ ...o, actif: true }), `offre ${o.titre}`);
  }

  // 5. Coop Démo : souscription d'une carte véhicule avec ses pièces, validée par Jovena, puis cagnotte
  const coop = await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } });
  const op = await prisma.operationService.findFirstOrThrow({ where: { partenaireId: J.id, code: "CARTE-ENERGY" }, include: { pieces: { include: { formulaire: true } } } });
  if (!(await prisma.demandeService.count({ where: { operationId: op.id, cooperativeId: coop.id } }))) {
    const veh = await prisma.vehicule.findFirstOrThrow({ where: { cooperativeId: coop.id, numero: "1004 TBA" } });
    const pre = ok(await demo.get(`/api/services/operations/${op.id}/preremplissage?refId=${veh.id}`), "pré-remplissage") as Record<string, string>;
    const formulairesRemplis = op.pieces
      .filter((p) => p.type === "FORMULAIRE" && p.formulaire)
      .map((p) => {
        const champs = p.formulaire!.champs as { cle: string; type: string; source?: string; options?: string[] }[];
        const valeurs = Object.fromEntries(champs.map((c) => [c.cle, c.source ? pre[c.source] || (c.type === "TEXTE" ? "—" : "") : c.type === "CHOIX" ? c.options![0] : c.type === "CASE" ? true : c.type === "NOMBRE" ? 900 : "Gestionnaire de flotte"]));
        return { pieceId: p.id, valeurs };
      });
    const d = ok(await demo.post("/api/services/demandes").send({ operationId: op.id, refId: veh.id, formulaires: formulairesRemplis }), "demande carte");
    const scan = pdf("Piece justificative (scan)", ["Document numerise joint a la demande de carte ENERGY+."]);
    for (const p of op.pieces.filter((x) => x.type !== "FORMULAIRE" || x.signatureRequise)) ok(await demo.post(`/api/services/demandes/${d.id}/pieces/${p.id}`).attach("fichier", scan, { filename: `${p.libelle}.pdf`, contentType: "application/pdf" }), `pièce ${p.libelle}`);
    ok(await jovena.put(`/api/services/demandes/${d.id}/traitement`).field("statut", "VALIDEE").field("confirmation", "Carte ENERGY+ activée : retrait en station Jovena Ambohimanarina avec votre code confidentiel."), "validation carte");
  }
  const carte = await prisma.membreService.findFirst({ where: { operationId: op.id, adhesion: { cooperativeId: coop.id }, actif: true } });
  if (carte && !(await prisma.cagnotteMouvement.count({ where: { membreServiceId: carte.id } }))) {
    const o = await prisma.offrePartenaire.findMany({ where: { partenaireId: J.id, cashbackPourcent: { gt: 0 } } });
    const offre = (p: string) => o.find((x) => x.produits.includes(p))!.id;
    for (const [produit, montantAchat] of [["LUBRIFIANT", 120000], ["LAVE_GLACE", 18000], ["LIQUIDE_REFROIDISSEMENT", 45000]] as const) {
      ok(await jovena.post(`/api/services/partenaires/${J.id}/cagnotte/achats`).send({ membreServiceId: carte.id, offreId: offre(produit), produit, montantAchat }), `achat ${produit}`);
    }
    ok(await jovena.post(`/api/services/partenaires/${J.id}/cagnotte/utilisations`).send({ membreServiceId: carte.id, montant: 10000, libelle: "Bidon d'huile moteur payé avec la cagnotte" }), "utilisation cagnotte");
  }
  console.log("Démo Jovena prête : logo, 3 formulaires, 2 souscriptions de carte, 4 offres, 1 carte véhicule avec cagnotte.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
