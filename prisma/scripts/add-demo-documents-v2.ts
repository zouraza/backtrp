/**
 * Démo Gestion des documents V2 : règles du référentiel (papiers exigés au départ, alertes),
 * types propres aux partenaires et organisations, et quelques documents déjà déposés.
 * Idempotent. À lancer après add-demo-equipes.ts : npx tsx prisma/scripts/add-demo-documents-v2.ts
 */
import "dotenv/config";
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CibleDocument, OrganisationType, PartenaireCategorie } from "@prisma/client";
import { prisma } from "../../src/db.js";
import { UPLOAD_DIR } from "../../src/uploads.js";

/** Petit PDF lisible (une ligne de texte) pour les documents de démonstration. */
async function pdfDemo(titre: string) {
  const texte = titre.replace(/[()\\]/g, "");
  const contenu = `BT /F1 18 Tf 60 760 Td (${texte}) Tj ET\nBT /F1 11 Tf 60 730 Td (Document de demonstration CPP-Transport) Tj ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${contenu.length} >>\nstream\n${contenu}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  await mkdir(UPLOAD_DIR, { recursive: true });
  const nom = `${Date.now()}-${randomBytes(12).toString("hex")}.pdf`;
  await writeFile(path.join(UPLOAD_DIR, nom), pdf);
  return nom;
}

async function main() {
  // Papiers contrôlés par la gare au départ
  await prisma.typeDocument.updateMany({ where: { code: { in: ["ASSURANCE_VEHICULE", "LICENCE_TRANSPORT", "VISITE_TECHNIQUE"] } }, data: { exigeAuDepart: true } });
  await prisma.typeDocument.updateMany({ where: { code: "ASSURANCE_VEHICULE" }, data: { alerteJours: 15 } });

  const types: { code: string; libelle: string; cible: CibleDocument; obligatoire: boolean; dureeValiditeMois?: number; typesOrganisation?: OrganisationType[]; categoriesPartenaire?: PartenaireCategorie[]; alerteJours?: number; description: string }[] = [
    { code: "STATUTS_COOPERATIVE", libelle: "Statuts de la coopérative", cible: "COOPERATIVE", obligatoire: true, description: "Statuts signés et enregistrés." },
    { code: "NIF_STAT_COOPERATIVE", libelle: "Carte fiscale (NIF / STAT) de la coopérative", cible: "COOPERATIVE", obligatoire: true, dureeValiditeMois: 12, description: "Carte fiscale de l'année en cours." },
    { code: "NIF_STAT_PARTENAIRE", libelle: "Carte fiscale (NIF / STAT)", cible: "PARTENAIRE", obligatoire: true, dureeValiditeMois: 12, description: "Exigée de tout partenaire facturant des prestations." },
    { code: "AGREMENT_ASSUREUR", libelle: "Agrément de la compagnie d'assurance", cible: "PARTENAIRE", obligatoire: true, dureeValiditeMois: 36, categoriesPartenaire: ["ASSURANCE"], description: "Agrément délivré par le ministère des Finances." },
    { code: "AGREMENT_CENTRE_CONTROLE", libelle: "Agrément du centre de contrôle technique", cible: "PARTENAIRE", obligatoire: true, dureeValiditeMois: 24, categoriesPartenaire: ["CONTROLE_TECHNIQUE"], alerteJours: 60, description: "Agrément du ministère des Transports." },
    { code: "CONTRAT_PARTENARIAT_CPP", libelle: "Contrat de partenariat CPP", cible: "PARTENAIRE", obligatoire: false, description: "Contrat signé avec CPP-Transport." },
    { code: "AUTORISATION_EXPLOITATION_GARE", libelle: "Autorisation d'exploitation de la gare", cible: "ORGANISATION", obligatoire: true, dureeValiditeMois: 12, typesOrganisation: ["GARE"], alerteJours: 45, description: "Délivrée par la commune." },
    { code: "PLAN_SECURITE_GARE", libelle: "Plan de sécurité et d'évacuation", cible: "ORGANISATION", obligatoire: false, typesOrganisation: ["GARE"], description: "Plan affiché dans la gare." },
    { code: "ARRETE_REGULATEUR", libelle: "Arrêté de création / mandat", cible: "ORGANISATION", obligatoire: true, typesOrganisation: ["REGULATEUR"], description: "Texte fondant la mission de régulation." },
    { code: "STATUTS_COLLECTIF", libelle: "Statuts du collectif", cible: "ORGANISATION", obligatoire: true, typesOrganisation: ["COLLECTIF"], description: "Statuts et liste des coopératives membres." },
    { code: "PV_ASSEMBLEE", libelle: "PV de la dernière assemblée générale", cible: "ORGANISATION", obligatoire: false, dureeValiditeMois: 12, typesOrganisation: ["COLLECTIF"], description: "Renouvelé chaque année." },
  ];
  for (const t of types) {
    const data = { libelle: t.libelle, cible: t.cible, obligatoire: t.obligatoire, dureeValiditeMois: t.dureeValiditeMois ?? null, typesOrganisation: t.typesOrganisation ?? [], categoriesPartenaire: t.categoriesPartenaire ?? [], alerteJours: t.alerteJours ?? 30, description: t.description };
    await prisma.typeDocument.upsert({ where: { code: t.code }, create: { code: t.code, ...data }, update: data });
  }
  const td = Object.fromEntries((await prisma.typeDocument.findMany()).map((t) => [t.code, t]));

  const coop = await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } });
  const gare = await prisma.organisation.findUniqueOrThrow({ where: { nom: "Gare routière d'Amoronankona" } });
  const assureur = await prisma.partenaire.findUnique({ where: { code: "ASSURANCE" } });
  const cct = await prisma.partenaire.findUnique({ where: { code: "CCT_AMBOHIMANAMBOLA" } });
  const dans = (jours: number) => new Date(Date.now() + jours * 86400000);
  const docs: { titulaireType: CibleDocument; titulaireId: string; code: string; numero: string; dateValidite: Date | null }[] = [
    { titulaireType: "COOPERATIVE", titulaireId: coop.id, code: "AGREMENT_TRANSPORT", numero: "AGR-2024-0417", dateValidite: null },
    { titulaireType: "COOPERATIVE", titulaireId: coop.id, code: "NIF_STAT_COOPERATIVE", numero: "NIF 4001234567", dateValidite: dans(12) },
    { titulaireType: "ORGANISATION", titulaireId: gare.id, code: "AUTORISATION_EXPLOITATION_GARE", numero: "CUA-GRV-2026-03", dateValidite: dans(40) },
    ...(assureur ? [{ titulaireType: "PARTENAIRE" as const, titulaireId: assureur.id, code: "NIF_STAT_PARTENAIRE", numero: "NIF 2000456789", dateValidite: dans(200) }] : []),
    ...(cct ? [{ titulaireType: "PARTENAIRE" as const, titulaireId: cct.id, code: "AGREMENT_CENTRE_CONTROLE", numero: "MT/CCT/2025-012", dateValidite: dans(300) }] : []),
  ];
  for (const d of docs) {
    const t = td[d.code];
    if (await prisma.documentEntite.findFirst({ where: { titulaireType: d.titulaireType, titulaireId: d.titulaireId, typeDocumentId: t.id } })) continue;
    await prisma.documentEntite.create({ data: { titulaireType: d.titulaireType, titulaireId: d.titulaireId, typeDocumentId: t.id, libelle: t.libelle, version: 1, numero: d.numero, dateValidite: d.dateValidite, fichier: await pdfDemo(t.libelle), auteurNom: "Démo" } });
  }
  console.log(`Documents V2 : ${types.length} types, ${docs.length} documents de démonstration.`);
}

main().finally(() => prisma.$disconnect());
