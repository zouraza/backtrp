/**
 * Démo « COLIS, RH, points de vente, membres, CPP EPASS » (idempotent) — passe par l'API.
 * Compte de démonstration (fictif) : pointage.grv / pointage1234 (partenaire RH : Pointage GRV Amoronankona)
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
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
const RELAIS = "https://relais.cpp-system.com";

async function main() {
  const admin = await login("admin", "admin1234");
  const demo = await login("coop.demo", "demo1234");
  const coop = await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } });
  const arret = async (nom: string) => prisma.arret.findFirstOrThrow({ where: { nom } });
  const grv = await arret("Gare routière d'Amoronankona");
  const analakely = await arret("Analakely");

  // Types de documents des membres
  for (const t of [
    { code: "CONTRAT_TRAVAIL", libelle: "Contrat de travail", cible: "MEMBRE", obligatoire: true },
    { code: "CIN_MEMBRE", libelle: "Carte d'identité (membre de bureau)", cible: "MEMBRE", obligatoire: true },
    { code: "CERTIFICAT_MEDICAL", libelle: "Certificat médical d'aptitude", cible: "CHAUFFEUR", dureeValiditeMois: 12 },
    { code: "ATTESTATION_POINTAGE", libelle: "Relevé de présence (pointage)", cible: "MEMBRE", dureeValiditeMois: 1 },
  ] as const) await prisma.typeDocument.upsert({ where: { code: t.code }, create: t, update: {} });
  const td = Object.fromEntries((await prisma.typeDocument.findMany()).map((t) => [t.code, t.id]));

  /* ---------------- Service COLIS (fournisseur : CPP Relais) ---------------- */
  const relais = await prisma.partenaire.findUniqueOrThrow({ where: { code: "CPP_RELAIS" } });
  if (relais.categorie !== "COLIS") {
    await prisma.partenaire.update({
      where: { id: relais.id },
      data: { categorie: "COLIS", nom: "COLIS — CPP Relais", siteExterne: RELAIS, description: "Envoi, transport interville et retrait de colis dans le réseau CPP. Les prestations se définissent sur relais.cpp-system.com." },
    });
    await prisma.operationService.updateMany({ where: { partenaireId: relais.id, code: { in: ["POINT-RELAIS", "COLIS"] } }, data: { actif: false } });
    const ops = [
      { code: "IMPRIMANTE", libelle: "Commande d'une imprimante de tickets", type: "DEMANDE", typeDemande: "Commande de matériel", cible: "COOPERATIVE", prix: 250000, conditionsCommerciales: "Imprimante fournie par le fournisseur du service COLIS.", delaiJours: 7 },
      { code: "ROULEAUX", libelle: "Commande de rouleaux autocollants", type: "DEMANDE", typeDemande: "Commande de consommables", cible: "COOPERATIVE", prix: 20000, quantiteVariable: true, unite: "rouleau de 1 000 étiquettes", delaiJours: 3 },
      { code: "TICKET", libelle: "Activation du service ticket colis simple", type: "SOUSCRIPTION", cible: "COOPERATIVE", gratuit: true, tarifUsageMode: "MONTANT_FIXE", tarifUsage: 200, uniteUsage: "ticket", sensUsage: "COUT", lienExterne: RELAIS },
      { code: "SMS-SUIVI", libelle: "Option SMS de suivi des colis", type: "SOUSCRIPTION", cible: "COOPERATIVE", gratuit: true, tarifUsageMode: "MONTANT_FIXE", tarifUsage: 500, uniteUsage: "SMS de suivi", sensUsage: "COUT" },
      { code: "POINT-RETRAIT", libelle: "Devenir point de retrait des colis des autres opérateurs CPP", type: "SOUSCRIPTION", cible: "COOPERATIVE", gratuit: true, tarifUsageMode: "MONTANT_FIXE", tarifUsage: 500, uniteUsage: "colis reçu", sensUsage: "REVENU" },
      { code: "TRANSPORT", libelle: "Transport de colis interville", type: "SOUSCRIPTION", cible: "COOPERATIVE", gratuit: true, tarifUsageMode: "POURCENTAGE", tarifUsage: 15, uniteUsage: "transport de colis (commission de la plateforme)", sensUsage: "COUT", lienExterne: RELAIS, conditionsCommerciales: "La coopérative définit ses prestations (lignes, prix, horaires) sur relais.cpp-system.com." },
    ];
    for (const o of ops) ok(await admin.post(`/api/services/partenaires/${relais.id}/operations`).send(o), `op ${o.code}`);
  }
  const opsRelais = await prisma.operationService.findMany({ where: { partenaireId: relais.id, actif: true } });

  /* ---------------- Service RH : Pointage GRV Amoronankona ---------------- */
  let pointage = await prisma.partenaire.findUnique({ where: { code: "POINTAGE_GRV_AMORONAKONA" } });
  if (!pointage) {
    pointage = ok(
      await admin.post("/api/services/partenaires").send({
        code: "POINTAGE_GRV_AMORONAKONA", nom: "Pointage GRV Amoronankona", categorie: "RH", couleur: "#0f766e",
        description: "Pointage des chauffeurs, receveurs et membres de bureau par carte CPP EPASS à la gare routière d'Amoronankona ; relevés de présence mensuels.",
        contact: "pointage@grv.exemple.mg",
        conditionsGenerales: "Conditions de démonstration du service de pointage : chaque membre inscrit pointe avec sa carte CPP EPASS ; relevé mensuel transmis à la coopérative.",
        reglement: "1. Le pointage se fait à l'arrivée et au départ, avec la carte CPP EPASS.\n2. Une carte perdue doit être déclarée et remplacée.\n3. Les relevés sont transmis le 1er de chaque mois.",
        piecesAdhesion: [{ nom: "Liste du personnel", obligatoire: true }],
      }),
      "partenaire pointage",
    );
    const P = pointage!.id;
    for (const o of [
      { code: "INSCRIPTION-BUREAU", libelle: "Inscription au pointage — membre de bureau", type: "SOUSCRIPTION", cible: "MEMBRE", periodicite: "MENSUELLE", prix: 3000, comCpp: 10, comCoop: 0, comIntermediaire: 5 },
      { code: "INSCRIPTION-CHAUFFEUR", libelle: "Inscription au pointage — chauffeur ou receveur", type: "SOUSCRIPTION", cible: "CHAUFFEUR", periodicite: "MENSUELLE", prix: 3000, comCpp: 10, comIntermediaire: 5 },
      { code: "RELEVE", libelle: "Relevé de présence mensuel", type: "DEMANDE", typeDemande: "Relevé de présence", cible: "MEMBRE", gratuit: true, typeDocumentId: td.ATTESTATION_POINTAGE, delaiJours: 1 },
      { code: "DESINSCRIPTION", libelle: "Désinscription du pointage", type: "RESILIATION", cible: "MEMBRE", gratuit: true },
    ]) ok(await admin.post(`/api/services/partenaires/${P}/operations`).send(o), `op ${o.code}`);
    if (!(await prisma.user.findUnique({ where: { username: "pointage.grv" } }))) {
      await prisma.user.create({ data: { username: "pointage.grv", displayName: "Pointage GRV Amoronankona", role: "PARTENAIRE", partenaireId: P, passwordHash: await bcrypt.hash("pointage1234", 10) } });
    }
  }
  const opsPointage = await prisma.operationService.findMany({ where: { partenaireId: pointage!.id } });

  /* ---------------- Points de vente ---------------- */
  const pv = async (code: string, nom: string, data: Record<string, unknown>, opCodes: string[] | "tous") => {
    const p = await prisma.partenaire.findUniqueOrThrow({ where: { code }, include: { operations: { where: { actif: true } }, pointsVente: true } });
    if (p.pointsVente.some((x) => x.nom === nom)) return;
    const operationIds = p.operations.filter((o) => opCodes === "tous" || opCodes.includes(o.code)).map((o) => o.id);
    ok(await admin.post(`/api/services/partenaires/${p.id}/points-vente`).send({ nom, ...data, operationIds }), `point de vente ${nom}`);
  };
  await pv("CPP_RELAIS", "Relais colis — GRV Amoronankona", { adresse: "Gare routière d'Amoronankona, quai colis", lat: grv.lat, lng: grv.lng, horaires: "5 h – 19 h, 7 j/7", tpeCppPay: true, tpeNumero: "TPE-CPP-0412", boutiqueCppPay: "CPP RELAIS GRV", groupeAdelya: "CPP_RELAIS" }, "tous");
  await pv("CPP_RELAIS", "Relais colis — Analakely", { adresse: "Analakely, pavillon 12", lat: analakely.lat, lng: analakely.lng, horaires: "8 h – 17 h, lun.–sam.", tpeCppPay: true, tpeNumero: "TPE-CPP-0413", boutiqueCppPay: "CPP RELAIS ANALAKELY", groupeAdelya: "CPP_RELAIS", epassObligatoire: true }, ["ROULEAUX", "TICKET", "SMS-SUIVI"]);
  await pv("POINTAGE_GRV_AMORONAKONA", "Borne de pointage — GRV", { adresse: "Hall principal de la gare", lat: grv.lat, lng: grv.lng, horaires: "4 h 30 – 21 h", epassObligatoire: true }, "tous");
  await pv("JOVENA", "Station Jovena — Ambohimanarina", { adresse: "Route d'Ambohimanarina", lat: -18.8705, lng: 47.5062, horaires: "24 h / 24", tpeCppPay: true, tpeNumero: "TPE-CPP-0201", boutiqueCppPay: "JOVENA AMBOHIMANARINA", groupeAdelya: "JOVENA", epassObligatoire: true }, ["CARTE", "RECHARGE"]);
  await pv("ASSURANCE", "Agence assurance — Analakely", { adresse: "Rue Indépendance, Analakely", lat: -18.9065, lng: 47.5245, horaires: "8 h – 16 h, lun.–ven.", tpeCppPay: true, tpeNumero: "TPE-CPP-0305", boutiqueCppPay: "ASSURANCE FLOTTE ANALAKELY" }, ["RC-VEH", "RENOUVELLEMENT", "SINISTRE"]);
  await pv("ATT", "Guichet ATT — Alarobia", { adresse: "Alarobia, Antananarivo", lat: -18.8885, lng: 47.5205, horaires: "8 h – 15 h, lun.–ven.", tpeCppPay: true, tpeNumero: "TPE-CPP-0501", boutiqueCppPay: "ATT ALAROBIA" }, ["LICENCE", "SORTIE"]);
  await pv("CUA", "Guichet CUA — Hôtel de ville", { adresse: "Hôtel de ville, Analakely", lat: -18.9098, lng: 47.5262, horaires: "8 h – 16 h", tpeCppPay: true, tpeNumero: "TPE-CPP-0602", boutiqueCppPay: "CUA HOTEL DE VILLE" }, ["STATIONNEMENT", "SORTIE", "DROITS"]);

  /* ---------------- Membres ---------------- */
  if (!(await prisma.membreBureau.count({ where: { cooperativeId: coop.id } }))) {
    const bureau = [
      ["RAHARISON", "Voahangy", "ADMIN_COOP", "+261 34 10 100 01"],
      ["RANDRIANARISOA", "Mamy", "GUICHETIER", "+261 34 10 100 02"],
      ["RAZAFINDRABE", "Lalao", "GUICHETIER", "+261 34 10 100 03"],
      ["RAKOTONIRINA", "Fetra", "BAGAGISTE", "+261 34 10 100 04"],
      ["ANDRIAMANANTENA", "Nirina", "REVENDEUR_PANERA", "+261 34 10 100 05"],
      ["RASOLOFO", "Tiana", "REVENDEUR_PANERA", "+261 34 10 100 06"],
    ] as const;
    for (const [i, [nom, prenom, fonction, telephone]] of bureau.entries()) {
      const m = ok(await demo.post("/api/membres/bureau").send({ nom, prenom, fonction, telephone, lieuTravailId: grv.id, dateEntree: `${2016 + i}-0${(i % 9) + 1}-01`, cin: `101 21${i} 000 00${i}` }), `membre ${nom}`);
      if (i < 4) {
        ok(await demo.post(`/api/membres/bureau/${m.id}/documents`).field("typeDocumentId", td.CONTRAT_TRAVAIL).field("numero", `CT-${2016 + i}-${i}`).attach("fichier", PDF, { filename: "contrat.pdf", contentType: "application/pdf" }), "contrat");
        ok(await demo.post(`/api/membres/bureau/${m.id}/documents`).field("typeDocumentId", td.CIN_MEMBRE).field("numero", `101 21${i} 000 00${i}`).attach("fichier", PDF, { filename: "cin.pdf", contentType: "application/pdf" }), "cin");
      }
    }
    // Receveurs et compléments de fiche des chauffeurs
    const chauffeurs = await prisma.chauffeur.findMany({ where: { cooperativeId: coop.id }, orderBy: { nom: "asc" } });
    for (const [i, c] of chauffeurs.entries()) {
      await prisma.chauffeur.update({ where: { id: c.id }, data: { fonction: i >= 8 ? "RECEVEUR" : "CHAUFFEUR", cin: `101 31${i} 000 0${i}`, adresse: "Antananarivo", dateEmbauche: new Date(Date.UTC(2015 + (i % 8), i % 12, 1)) } });
      if (i < 8) {
        ok(await demo.post(`/api/membres/chauffeurs/${c.id}/documents`).field("typeDocumentId", td.PERMIS_CONDUIRE).field("numero", c.numeroPermis ?? `P-${i}`).attach("fichier", PDF, { filename: "permis.pdf", contentType: "application/pdf" }), "permis");
        ok(await demo.post(`/api/membres/chauffeurs/${c.id}/documents`).field("typeDocumentId", td.CERTIFICAT_MEDICAL).field("dateValidite", i === 3 ? "2026-12-05" : "2027-06-30").attach("fichier", PDF, { filename: "certificat.pdf", contentType: "application/pdf" }), "certificat");
      }
    }
    const proprio = await prisma.proprietaire.findFirstOrThrow({ where: { cooperativeId: coop.id } });
    await prisma.proprietaire.update({ where: { id: proprio.id }, data: { adresse: "Lot II J 45, Antananarivo", email: "rakoto.jean@exemple.mg" } });
    ok(await demo.post(`/api/membres/proprietaires/${proprio.id}/documents`).field("typeDocumentId", td.CIN).field("numero", proprio.cin ?? "101 011 000 001").attach("fichier", PDF, { filename: "cin.pdf", contentType: "application/pdf" }), "cin propriétaire");
  }

  /* ---------------- Cartes CPP EPASS ---------------- */
  for (const titulaireType of ["VEHICULE", "PROPRIETAIRE", "CHAUFFEUR", "MEMBRE"]) ok(await demo.post("/api/epass/emettre-tous").send({ titulaireType }), `EPASS ${titulaireType}`);

  /* ---------------- Adhésion au pointage et inscriptions ---------------- */
  const adh = await prisma.adhesionService.findUnique({ where: { cooperativeId_partenaireId: { cooperativeId: coop.id, partenaireId: pointage!.id } } });
  if (!adh) {
    const a = ok(await demo.post("/api/services/adhesions").send({ partenaireId: pointage!.id }), "dossier pointage");
    ok(await demo.post(`/api/services/adhesions/${a.id}/pieces`).field("nom", "Liste du personnel").attach("fichier", PDF, { filename: "personnel.pdf", contentType: "application/pdf" }), "pièce pointage");
    const s = ok(await demo.post(`/api/services/adhesions/${a.id}/signature`).send({ canal: "SMS", destinataire: "+261 34 05 000 00", accepte: true }), "signature pointage");
    ok(await demo.post(`/api/services/adhesions/${a.id}/signer`).send({ code: s.codeDemo }), "code pointage");
    const p = await login("pointage.grv", "pointage1234");
    ok(await p.put(`/api/services/adhesions/${a.id}/decision`).send({ decision: "VALIDER" }), "validation pointage");
    const borne = await prisma.pointVente.findFirstOrThrow({ where: { partenaireId: pointage!.id } });
    const insc = opsPointage.find((o) => o.code === "INSCRIPTION-BUREAU")!;
    for (const m of (await prisma.membreBureau.findMany({ where: { cooperativeId: coop.id }, orderBy: { nom: "asc" }, take: 3 }))) {
      const d = ok(await demo.post("/api/services/demandes").send({ operationId: insc.id, refId: m.id, modePaiement: "POINT_VENTE", pointVenteId: borne.id }), "inscription pointage");
      ok(await admin.put(`/api/services/demandes/${d.id}/paiement`).send({ etape: "PAYE", reference: `CPPPAY-PTG-${m.nom.slice(0, 4)}` }), "paiement pointage");
      ok(await p.put(`/api/services/demandes/${d.id}/traitement`).field("statut", "VALIDEE").field("confirmation", "Inscription au pointage active : badge CPP EPASS enregistré à la borne."), "validation inscription");
    }
  }
  // La coopérative s'inscrit au service ticket colis (une demande n'est possible que pour un membre inscrit)
  const ticket = opsRelais.find((o) => o.code === "TICKET");
  if (ticket && !(await prisma.membreService.findFirst({ where: { operationId: ticket.id, refId: coop.id, actif: true } }))) {
    const enCours = await prisma.demandeService.findFirst({ where: { operationId: ticket.id, cooperativeId: coop.id, statut: { in: ["SOUMISE", "EN_COURS"] } } });
    const d = enCours ?? ok(await demo.post("/api/services/demandes").send({ operationId: ticket.id, refId: coop.id }), "souscription ticket colis");
    ok(await admin.put(`/api/services/demandes/${d.id}/traitement`).field("statut", "VALIDEE").field("confirmation", "Service ticket colis activé."), "validation ticket colis");
  }
  // Commande de rouleaux (quantité) au relais GRV
  const rouleaux = opsRelais.find((o) => o.code === "ROULEAUX");
  if (rouleaux && !(await prisma.demandeService.findFirst({ where: { operationId: rouleaux.id } }))) {
    const relaisGrv = await prisma.pointVente.findFirstOrThrow({ where: { nom: "Relais colis — GRV Amoronankona" } });
    ok(await demo.post("/api/services/demandes").send({ operationId: rouleaux.id, refId: coop.id, quantite: 5, modePaiement: "POINT_VENTE", pointVenteId: relaisGrv.id }), "commande rouleaux");
  }
  console.log("Démo COLIS, RH, points de vente, membres et cartes CPP EPASS prête.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
