/** Migre OperationService et AdhesionService de Prisma vers Parse, de façon idempotente. */
import path from "node:path";
import dotenv from "dotenv";
import { PrismaClient } from "@prisma/client";

for (const candidate of [path.resolve(process.cwd(), "server/.env"), path.resolve(process.cwd(), ".env"), path.resolve(process.cwd(), "../.env")]) dotenv.config({ path: candidate });

const appId = process.env.PARSE_APP_ID;
const restKey = process.env.PARSE_API_KEY_REST;
const masterKey = process.env.PARSE_MASTER_KEY;
const host = process.env.PARSE_QA === "yes" ? process.env.PARSE_URL_QA : process.env.PARSE_PROD_URL;
if (!appId || !restKey || !masterKey || !host) throw new Error("Configuration Parse incomplète.");
const baseUrl = `${host.replace(/\/$/, "")}/parse`;
const headers = { "Content-Type": "application/json", "X-Parse-Application-Id": appId, "X-Parse-REST-API-Key": restKey, "X-Parse-Master-Key": masterKey };
const prisma = new PrismaClient();

function parseValue(value: unknown): unknown {
  if (value instanceof Date) return { __type: "Date", iso: value.toISOString() };
  if (Array.isArray(value)) return value.map(parseValue);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, parseValue(v)]));
  return value;
}

async function findByPrismaId(className: string, prismaId: string) {
  const where = encodeURIComponent(JSON.stringify({ prismaId }));
  const r = await fetch(`${baseUrl}/classes/${className}?where=${where}&limit=1`, { headers });
  const body = await r.json().catch(() => ({})) as { results?: Array<{ objectId: string }> };
  if (!r.ok) throw new Error(`Lecture Parse ${className} impossible (${r.status}).`);
  return body.results?.[0] ?? null;
}

async function save(className: string, prismaId: string, data: Record<string, unknown>) {
  const current = await findByPrismaId(className, prismaId);
  const url = current ? `${baseUrl}/classes/${className}/${current.objectId}` : `${baseUrl}/classes/${className}`;
  const r = await fetch(url, { method: current ? "PUT" : "POST", headers, body: JSON.stringify(parseValue({ ...data, prismaId })) });
  const body = await r.json().catch(() => ({})) as { error?: string; objectId?: string };
  if (!r.ok) throw new Error(`Écriture Parse ${className} impossible (${r.status}) : ${body.error ?? "erreur inconnue"}.`);
  return body.objectId ?? current?.objectId;
}

async function main() {
  const partenaires = await prisma.partenaire.findMany();
  for (const p of partenaires) {
    await save("Partenaire", p.id, {
      code: p.code, nom: p.nom, categorie: p.categorie, description: p.description, contact: p.contact,
      couleur: p.couleur, photo: p.photo, logo: p.logo, conditionsGenerales: p.conditionsGenerales,
      conditionsVersion: p.conditionsVersion, reglement: p.reglement, piecesAdhesion: { items: p.piecesAdhesion },
      validationAdhesion: p.validationAdhesion, siteExterne: p.siteExterne, typesActivite: p.typesActivite,
      actif: p.actif, telephone: p.telephone, email: p.email, adresse: p.adresse, siteWeb: p.siteWeb,
      createdAtPrisma: p.createdAt, updatedAtPrisma: p.updatedAt,
    });
  }

  const operations = await prisma.operationService.findMany({ include: { pointsVente: { select: { id: true } }, pieces: true } });
  for (const o of operations) {
    await save("OperationService", o.id, {
      code: o.code, partenaireId: o.partenaireId, libelle: o.libelle, type: o.type, typeDemande: o.typeDemande,
      cible: o.cible, periodicite: o.periodicite, obligatoire: o.obligatoire, gratuit: o.gratuit, prixVariable: o.prixVariable,
      prix: o.prix, comCppMode: o.comCppMode, comCpp: o.comCpp, comCoopMode: o.comCoopMode, comCoop: o.comCoop,
      comIntermediaireMode: o.comIntermediaireMode, comIntermediaire: o.comIntermediaire, dateDebut: o.dateDebut, dateFin: o.dateFin,
      conditionsCommerciales: o.conditionsCommerciales, noteInterne: o.noteInterne, piecesRequises: o.piecesRequises,
      quantiteVariable: o.quantiteVariable, unite: o.unite, tarifUsageMode: o.tarifUsageMode, tarifUsage: o.tarifUsage,
      uniteUsage: o.uniteUsage, sensUsage: o.sensUsage, lienExterne: o.lienExterne, tousPointsVente: o.tousPointsVente,
      pointVenteIds: o.pointsVente.map((p) => p.id), typeDocumentId: o.typeDocumentId, delaiJours: o.delaiJours,
      modeCalcul: o.modeCalcul, prixReference: o.prixReference, accordId: o.accordId, beneficiaireOrganisationId: o.beneficiaireOrganisationId,
      modesPaiement: o.modesPaiement, livraison: o.livraison, optionVoyage: o.optionVoyage, prerequisId: o.prerequisId,
      articleMaterielId: o.articleMaterielId, rubrique: o.rubrique, locationLocal: o.locationLocal, activiteActivee: o.activiteActivee,
      epassAction: o.epassAction, dureeValeur: o.dureeValeur, dureeUnite: o.dureeUnite, actif: o.actif, createdAtPrisma: o.createdAt,
    });
  }

  const adhesions = await prisma.adhesionService.findMany({ include: { pieces: true, membres: true } });
  for (const a of adhesions) {
    await save("AdhesionService", a.id, {
      cooperativeId: a.cooperativeId, partenaireId: a.partenaireId, statut: a.statut, conditionsVersion: a.conditionsVersion,
      canal: a.canal, destinataire: a.destinataire, codeHash: a.codeHash, codeExpire: a.codeExpire, tentatives: a.tentatives,
      signeLe: a.signeLe, signePar: a.signePar, resilieLe: a.resilieLe, valideeLe: a.valideeLe, valideePar: a.valideePar,
      motifRejet: a.motifRejet, pieces: a.pieces.map((p) => ({ prismaId: p.id, nom: p.nom, description: p.description, fichier: p.fichier, original: p.original, createdAt: p.createdAt })),
      membres: a.membres.map((m) => ({ prismaId: m.id, operationId: m.operationId, cible: m.cible, refId: m.refId, libelle: m.libelle, actif: m.actif, depuis: m.depuis, jusquA: m.jusquA })),
      createdAtPrisma: a.createdAt,
    });
  }
  console.log(`Migration Parse terminée : ${partenaires.length} partenaires, ${operations.length} opérations, ${adhesions.length} adhésions.`);
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
