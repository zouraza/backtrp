/**
 * Locaux des gares (docs/LOCAUX.md) : types de locaux et loyers (box, boutiques, restaurants, vitrines, stands),
 * locaux numérotés par zone et par niveau, demandes de location (acceptation avec attribution d'un local, refus
 * motivé, annulation, résiliation), gares gérées en province, et points du réseau CPP (définis par le super admin).
 * Un local attribué devient un point de vente de son occupant (coopérative, partenaire ou organisation).
 *
 * Accès : la gestion est réservée à la gare (et aux gares qu'elle gère) et au super admin ; une coopérative,
 * un partenaire ou une organisation ne voit que ses propres demandes et locations.
 */
import { Router, type Request } from "express";
import { randomInt } from "node:crypto";
import { unlink } from "node:fs/promises";
import path from "node:path";
import type { LieuPointVente, Prisma, StatutLocal } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db.js";
import { HttpError, requireAuth, requireRole } from "../auth.js";
import { createParse, findAllParse, type ParseObject } from "../parse.js";
import { synchroniserOrganisationParse } from "./organisations.js";
import { ah } from "../util.js";
import { SAFE_NAME, UPLOAD_DIR, upload } from "../uploads.js";

export const locauxRouter = Router();
locauxRouter.use("/locaux", requireAuth);
const admin = requireRole("ADMIN");

/* ------------------------------------------------------------------ */
/* Acteur et périmètre                                                  */
/* ------------------------------------------------------------------ */

export interface Acteur { id: string; role: string; nom: string; cooperativeId: string | null; partenaireId: string | null; organisationId: string | null }
export async function acteur(req: Request): Promise<Acteur> {
  const u = req.user!;
  return { id: u.id, role: u.role, nom: u.displayName || u.username, cooperativeId: u.cooperativeId, partenaireId: u.partenaireId, organisationId: u.organisationId };
}

/** Gares gérées par l'acteur : toutes (admin) ; la gare de l'organisation et les gares qu'elle gère. */
export async function garesGerees(a: Acteur): Promise<string[] | "toutes"> {
  if (a.role === "ADMIN") return "toutes";
  if (a.role !== "ORGANISATION" || !a.organisationId) return [];
  await synchroniserOrganisationParse(a.organisationId);
  const org = await prisma.organisation.findUnique({ where: { id: a.organisationId }, select: { id: true, type: true, filiales: { where: { type: "GARE" }, select: { id: true } } } });
  if (!org) return [];
  return [...(org.type === "GARE" ? [org.id] : []), ...org.filiales.map((f) => f.id)];
}

/** Vérifie que l'acteur gère cette gare (sinon 404, sans révéler son existence). */
export async function gererGare(a: Acteur, gareId: string) {
  await synchroniserOrganisationParse(gareId);
  const g = await garesGerees(a);
  if (g !== "toutes" && !g.includes(gareId)) throw new HttpError(404, "Gare introuvable.");
  const gare = await prisma.organisation.findUnique({ where: { id: gareId }, include: { arret: { include: { city: { select: { name: true } } } } } });
  if (!gare || gare.type !== "GARE") throw new HttpError(404, "Gare introuvable.");
  return gare;
}

/** Organisation qui définit les types de locaux d'une gare : elle-même si elle en a, sinon la gare qui la gère. */
async function proprietaireTypes(gareId: string) {
  const g = await prisma.organisation.findUniqueOrThrow({ where: { id: gareId }, select: { id: true, maisonMereId: true, _count: { select: { typesLocal: true } }, maisonMere: { select: { id: true, type: true } } } });
  if (g._count.typesLocal === 0 && g.maisonMere?.type === "GARE") return g.maisonMere.id;
  return g.id;
}
async function typesDeGare(gareId: string, actifsSeulement = false) {
  const ids = [...new Set([gareId, await proprietaireTypes(gareId)])];
  return prisma.typeLocal.findMany({ where: { organisationId: { in: ids }, ...(actifsSeulement ? { actif: true } : {}) }, orderBy: [{ ordre: "asc" }, { libelle: "asc" }] });
}

const occupantDe = (a: Acteur) =>
  a.role === "COOPERATIVE" || a.role === "AGENT" ? { cooperativeId: a.cooperativeId ?? "__aucun__" }
    : a.role === "PARTENAIRE" ? { partenaireId: a.partenaireId ?? "__aucun__" }
      : a.role === "ORGANISATION" ? { organisationId: a.organisationId ?? "__aucun__" }
        : null;

const etape = (libelle: string, auteur: string) => ({ date: new Date().toISOString(), libelle, auteur });
const numeroLocation = () => `LOC-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${String(randomInt(0, 100000)).padStart(5, "0")}`;
const qStr = (req: Request, k: string) => (typeof req.query[k] === "string" && req.query[k] ? String(req.query[k]).trim() : undefined);
const page = (req: Request, max = 100) => {
  const p = Math.max(1, Number(req.query.page) || 1);
  const taille = Math.min(max, Math.max(5, Number(req.query.taille) || 20));
  return { p, taille, skip: (p - 1) * taille };
};
const optStr = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v === undefined ? undefined : v ? v : null));
const loyerDe = (l: { loyerMensuel: number | null; typeLocal: { loyerMensuel: number } }) => l.loyerMensuel ?? l.typeLocal.loyerMensuel;
const historique = (h: Prisma.JsonValue) => (Array.isArray(h) ? h : []) as Prisma.InputJsonValue[];

const locationInclude = {
  gare: { select: { id: true, nom: true, sigle: true } },
  typeLocal: { select: { id: true, libelle: true, couleur: true, loyerMensuel: true } },
  local: { select: { id: true, numero: true, zone: true, niveau: true } },
  cooperative: { select: { id: true, name: true } },
  partenaire: { select: { id: true, nom: true } },
  organisation: { select: { id: true, nom: true, sigle: true } },
  pointVente: { select: { id: true, nom: true, actif: true } },
  pieces: { select: { id: true, type: true, libelle: true, nomFichier: true, auteurNom: true, createdAt: true }, orderBy: { createdAt: "desc" } },
} satisfies Prisma.LocationLocalInclude;

type ParseRow = {
  objectId: string;
  createdAt?: string;
  updatedAt?: string;
  [key: string]: unknown;
};

const parseId = (row: ParseRow | undefined) => row?.objectId ?? null;
const parseDateValue = (value: unknown) => typeof value === "string" ? new Date(value).getTime() : 0;
const parseOwnerWhere = (occ: { cooperativeId?: string; partenaireId?: string; organisationId?: string }) => occ;

async function locationsParse(occ: { cooperativeId?: string; partenaireId?: string; organisationId?: string }) {
  const [locations, gares, types, locaux, cooperatives, partenaires, organisations, points, pieces] = await Promise.all([
    findAllParse<ParseRow>("LocationLocal", parseOwnerWhere(occ)),
    findAllParse<ParseRow>("Organisation"),
    findAllParse<ParseRow>("TypeLocal"),
    findAllParse<ParseRow>("Local"),
    findAllParse<ParseRow>("CppCooperative"),
    findAllParse<ParseRow>("Partenaire"),
    findAllParse<ParseRow>("Organisation"),
    findAllParse<ParseRow>("PointVente"),
    findAllParse<ParseRow>("PieceLocation"),
  ]);
  const byId = (rows: ParseRow[]) => new Map(rows.map((row) => [row.objectId, row]));
  const gareById = byId(gares), typeById = byId(types), localById = byId(locaux), coopById = byId(cooperatives);
  const partenaireById = byId(partenaires), organisationById = byId(organisations), pointById = byId(points);
  return locations
    .sort((a, b) => parseDateValue(b.createdAt) - parseDateValue(a.createdAt))
    .slice(0, 200)
    .map((location) => {
      const gare = gareById.get(String(location.gareId));
      const type = typeById.get(String(location.typeLocalId));
      const local = localById.get(String(location.localId));
      const cooperative = coopById.get(String(location.cooperativeId));
      const partenaire = partenaireById.get(String(location.partenaireId));
      const organisation = organisationById.get(String(location.organisationId));
      const pointVente = pointById.get(String(location.pointVenteId));
      return {
        ...location,
        id: location.objectId,
        gare: gare ? { id: gare.objectId, nom: gare.nom, sigle: gare.sigle } : null,
        typeLocal: type ? { id: type.objectId, libelle: type.libelle, couleur: type.couleur, loyerMensuel: type.loyerMensuel } : null,
        local: local ? { id: local.objectId, numero: local.numero, zone: local.zone, niveau: local.niveau } : null,
        cooperative: cooperative ? { id: cooperative.objectId, name: cooperative.name } : null,
        partenaire: partenaire ? { id: partenaire.objectId, nom: partenaire.nom } : null,
        organisation: organisation ? { id: organisation.objectId, nom: organisation.nom, sigle: organisation.sigle } : null,
        pointVente: pointVente ? { id: pointVente.objectId, nom: pointVente.nom, actif: pointVente.actif } : null,
        pieces: pieces.filter((piece) => piece.locationId === location.objectId)
          .sort((a, b) => parseDateValue(b.createdAt) - parseDateValue(a.createdAt))
          .map((piece) => ({ ...piece, id: piece.objectId })),
      };
    });
}

async function pointsVenteParse(occ: { cooperativeId?: string; partenaireId?: string; organisationId?: string }) {
  const [points, gares, locaux, types] = await Promise.all([
    findAllParse<ParseRow>("PointVente", parseOwnerWhere(occ)),
    findAllParse<ParseRow>("Organisation"),
    findAllParse<ParseRow>("Local"),
    findAllParse<ParseRow>("TypeLocal"),
  ]);
  const gareById = new Map(gares.map((row) => [row.objectId, row]));
  const localById = new Map(locaux.map((row) => [row.objectId, row]));
  const typeById = new Map(types.map((row) => [row.objectId, row]));
  return points
    .sort((a, b) => Number(b.actif === true) - Number(a.actif === true) || String(a.nom ?? "").localeCompare(String(b.nom ?? "")))
    .map((point) => {
      const gare = gareById.get(String(point.gareId));
      const local = localById.get(String(point.localId));
      const type = local ? typeById.get(String(local.typeLocalId)) : undefined;
      return {
        ...point,
        id: point.objectId,
        gare: gare ? { id: gare.objectId, nom: gare.nom, sigle: gare.sigle } : null,
        local: local ? { numero: local.numero, zone: local.zone, niveau: local.niveau, typeLocal: type ? { libelle: type.libelle, couleur: type.couleur } : null } : null,
      };
    });
}

/** Date de fin d'après la durée (délai) de location. */
export const ajouterMois = (d: Date, n: number) => {
  const x = new Date(d);
  x.setUTCMonth(x.getUTCMonth() + n);
  x.setUTCDate(x.getUTCDate() - 1); // ex. 01/10 + 12 mois → 30/09 de l'année suivante
  return x;
};

/** Identité du locataire et conditions du contrat (demande, attribution, modification par la gare). */
const contratSchema = {
  occupantAdresse: optStr(200),
  nomCommercial: optStr(120),
  nif: optStr(30),
  stat: optStr(40),
  rcs: optStr(40),
  dureeMois: z.coerce.number().int().min(1).max(240).nullable().optional(),
  preavisMois: z.coerce.number().int().min(0).max(24).nullable().optional(),
  renouvellementAuto: z.boolean().optional(),
};
const gestionContratSchema = { ...contratSchema, codeClient: optStr(30), referenceContrat: optStr(60) };

/* ------------------------------------------------------------------ */
/* Point de vente d'un local attribué                                   */
/* ------------------------------------------------------------------ */

/** Crée (ou réactive) le point de vente de l'occupant dans le local attribué. */
async function pointVenteDuLocal(tx: Prisma.TransactionClient, loc: { cooperativeId: string | null; partenaireId: string | null; organisationId: string | null }, localId: string) {
  if (!loc.cooperativeId && !loc.partenaireId && !loc.organisationId) return null; // entité extérieure sans compte
  const local = await tx.local.findUniqueOrThrow({ where: { id: localId }, include: { typeLocal: true, organisation: { include: { arret: { include: { city: { select: { name: true } } } } } } } });
  const gare = local.organisation;
  const nom = `${local.typeLocal.libelle} ${local.numero} — ${gare.sigle ?? gare.nom}`.slice(0, 100);
  // un point de vente par local : l'ancien (location résiliée) est détaché
  await tx.pointVente.updateMany({ where: { localId }, data: { localId: null, actif: false } });
  const data = {
    nom, lieu: "LOCAL" as LieuPointVente, gareId: gare.id, localId,
    adresse: gare.adresse ?? gare.arret?.adresse ?? gare.arret?.nom ?? gare.nom, ville: gare.arret?.city.name ?? null,
    lat: gare.arret?.lat ?? 0, lng: gare.arret?.lng ?? 0, actif: true,
    cooperativeId: loc.cooperativeId, partenaireId: loc.partenaireId, organisationId: loc.organisationId,
  };
  const existant = loc.partenaireId ? await tx.pointVente.findFirst({ where: { partenaireId: loc.partenaireId, nom } }) : null;
  return existant ? tx.pointVente.update({ where: { id: existant.id }, data }) : tx.pointVente.create({ data });
}

/** Statut du local d'après ses locations (une seule location en cours par local). */
async function majStatutLocal(tx: Prisma.TransactionClient, localId: string) {
  const l = await tx.local.findUniqueOrThrow({ where: { id: localId }, select: { statut: true } });
  if (l.statut === "INDISPONIBLE") return;
  const [enCours, demandee] = await Promise.all([
    tx.locationLocal.count({ where: { localId, statut: "ACCEPTEE" } }),
    tx.locationLocal.count({ where: { localId, statut: "DEMANDEE" } }),
  ]);
  await tx.local.update({ where: { id: localId }, data: { statut: enCours ? "OCCUPE" : demandee ? "RESERVE" : "LIBRE" } });
}

/* ------------------------------------------------------------------ */
/* Lieux d'un point de vente : gare ou point du réseau CPP              */
/* ------------------------------------------------------------------ */

export const lieuSchema = {
  lieu: z.enum(["LIBRE", "GARE", "RESEAU_CPP"]).default("LIBRE"),
  gareId: z.string().nullable().optional(),
  hoteId: z.string().nullable().optional(),
};

/** Adresse et position reprises de la gare ou du point du réseau CPP choisi comme lieu. */
export async function resoudreLieu(d: { lieu: "LIBRE" | "GARE" | "RESEAU_CPP"; gareId?: string | null; hoteId?: string | null }, soiMeme?: string) {
  if (d.lieu === "GARE") {
    const g = d.gareId ? await prisma.organisation.findFirst({ where: { id: d.gareId, type: "GARE", actif: true }, include: { arret: { include: { city: { select: { name: true } } } } } }) : null;
    if (!g) throw new HttpError(400, "Choisissez la gare où se trouve le point de vente.");
    return { lieu: "GARE" as const, gareId: g.id, hoteId: null, ...(g.arret ? { adresse: g.adresse ?? g.arret.adresse ?? g.arret.nom, ville: g.arret.city.name, lat: g.arret.lat, lng: g.arret.lng } : {}) };
  }
  if (d.lieu === "RESEAU_CPP") {
    const h = d.hoteId ? await prisma.pointVente.findFirst({ where: { id: d.hoteId, reseauCpp: true, actif: true } }) : null;
    if (!h || h.id === soiMeme) throw new HttpError(400, "Choisissez le point du réseau CPP qui accueille le point de vente.");
    return { lieu: "RESEAU_CPP" as const, hoteId: h.id, gareId: h.gareId, adresse: h.adresse, ville: h.ville, lat: h.lat, lng: h.lng };
  }
  return { lieu: "LIBRE" as const, gareId: null, hoteId: null };
}

/** Gares et points du réseau CPP proposés comme lieu d'un point de vente. */
locauxRouter.get(
  "/locaux/lieux",
  ah(async (_req, res) => {
    const [gares, reseau] = await Promise.all([
      prisma.organisation.findMany({ where: { type: "GARE", actif: true }, include: { arret: { include: { city: { select: { name: true } } } } }, orderBy: { nom: "asc" } }),
      prisma.pointVente.findMany({ where: { reseauCpp: true, actif: true }, include: { partenaire: { select: { nom: true } } }, orderBy: [{ ville: "asc" }, { nom: "asc" }] }),
    ]);
    res.json({
      gares: gares.map((g) => ({ id: g.id, nom: g.nom, sigle: g.sigle, ville: g.arret?.city.name ?? null, adresse: g.adresse ?? g.arret?.adresse ?? null })),
      reseau: reseau.map((p) => ({ id: p.id, nom: p.nom, partenaire: p.partenaire?.nom ?? null, ville: p.ville, adresse: p.adresse, services: p.reseauServices })),
    });
  }),
);

/* ------------------------------------------------------------------ */
/* Réseau CPP (super admin)                                             */
/* ------------------------------------------------------------------ */

/** Points du réseau CPP (actifs) ; le super admin liste tous les points de vente des partenaires (?tous=1). */
locauxRouter.get(
  "/locaux/reseau-cpp",
  ah(async (req, res) => {
    const a = await acteur(req);
    const tous = a.role === "ADMIN" && req.query.tous === "1";
    const q = qStr(req, "q");
    const { p, taille, skip } = page(req);
    const where: Prisma.PointVenteWhereInput = {
      ...(tous ? { partenaireId: { not: null } } : { reseauCpp: true, actif: true }),
      ...(q ? { OR: [{ nom: { contains: q, mode: "insensitive" } }, { ville: { contains: q, mode: "insensitive" } }, { partenaire: { nom: { contains: q, mode: "insensitive" } } }] } : {}),
      ...(qStr(req, "ville") ? { ville: qStr(req, "ville") } : {}),
    };
    const [total, lignes, membres] = await Promise.all([
      prisma.pointVente.count({ where }),
      prisma.pointVente.findMany({ where, include: { partenaire: { select: { id: true, nom: true, couleur: true } } }, orderBy: [{ reseauCpp: "desc" }, { ville: "asc" }, { nom: "asc" }], skip, take: taille }),
      prisma.pointVente.count({ where: { reseauCpp: true, actif: true } }),
    ]);
    res.json({ total, page: p, taille, membres, lignes: lignes.map((l) => ({ id: l.id, nom: l.nom, ville: l.ville, adresse: l.adresse, telephone: l.telephone, horaires: l.horaires, actif: l.actif, reseauCpp: l.reseauCpp, reseauServices: l.reseauServices, partenaire: l.partenaire })) });
  }),
);

locauxRouter.put(
  "/locaux/reseau-cpp/:id",
  admin,
  ah(async (req, res) => {
    const d = z.object({ reseauCpp: z.boolean(), reseauServices: optStr(200) }).parse(req.body);
    const pv = await prisma.pointVente.findUnique({ where: { id: String(req.params.id) } });
    if (!pv || !pv.partenaireId) throw new HttpError(404, "Point de vente introuvable.");
    res.json(await prisma.pointVente.update({ where: { id: pv.id }, data: { reseauCpp: d.reseauCpp, reseauServices: d.reseauCpp ? d.reseauServices ?? pv.reseauServices ?? "Dépôt des demandes et remise des cartes et documents de la gare" : pv.reseauServices } }));
  }),
);

/* ------------------------------------------------------------------ */
/* Gares gérées                                                         */
/* ------------------------------------------------------------------ */

/** Gares gérées par l'acteur, avec le résumé de leurs locaux. */
locauxRouter.get(
  "/locaux/gares",
  ah(async (req, res) => {
    const a = await acteur(req);
    const organisations = await findAllParse<ParseObject & { nom?: string; sigle?: string | null; type?: string; niveaux?: string[]; adresse?: string | null; actif?: boolean; maisonMereId?: string | null }>("Organisation");
    let gares = organisations.filter((x) => x.type === "GARE" && x.actif !== false);
    if (a.role !== "ADMIN") {
      if (a.role !== "ORGANISATION" || !a.organisationId) throw new HttpError(403, "Réservé aux gares et au super admin.");
      gares = gares.filter((x) => x.objectId === a.organisationId || x.maisonMereId === a.organisationId);
    }
    if (gares.length === 0 && a.role !== "ADMIN" && a.role !== "ORGANISATION") throw new HttpError(403, "Réservé aux gares et au super admin.");

    const ids = gares.map((x) => x.objectId);
    const [locaux, demandes] = await Promise.all([
      findAllParse<ParseObject & { organisationId?: string; statut?: string; loyerMensuel?: number | null; typeLocalId?: string }>("Local"),
      findAllParse<ParseObject & { gareId?: string; statut?: string }>("LocationLocal"),
    ]);
    res.json(gares.map((x) => {
      const lignes = locaux.filter((l) => l.organisationId === x.objectId);
      const c = (s: string) => lignes.filter((l) => l.statut === s).length;
      return {
        id: x.objectId, parseObjectId: x.objectId, nom: x.nom, sigle: x.sigle ?? null, niveaux: x.niveaux ?? [], ville: null, adresse: x.adresse ?? null,
        geree: gares.some((o) => o.objectId === x.maisonMereId),
        maisonMere: x.maisonMereId ? { id: x.maisonMereId, nom: gares.find((o) => o.objectId === x.maisonMereId)?.nom ?? null } : null,
        locaux: c("LIBRE") + c("RESERVE") + c("OCCUPE") + c("INDISPONIBLE"), libres: c("LIBRE"), reserves: c("RESERVE"), occupes: c("OCCUPE"), indisponibles: c("INDISPONIBLE"),
        loyersMensuels: lignes.filter((l) => l.statut === "OCCUPE").reduce((s, l) => s + Number(l.loyerMensuel ?? 0), 0),
        demandes: demandes.filter((d) => d.gareId === x.objectId && d.statut === "DEMANDEE").length,
      };
    }));
  }),
);

/** Gares routières du référentiel pas encore reliées à une organisation (ajout d'une gare gérée). */
locauxRouter.get(
  "/locaux/arrets-gares",
  ah(async (req, res) => {
    const a = await acteur(req);
    const g = await garesGerees(a);
    if (g !== "toutes" && g.length === 0) throw new HttpError(403, "Réservé aux gares et au super admin.");
    const q = qStr(req, "q");
    res.json(await prisma.arret.findMany({
      where: { type: "GARE_ROUTIERE", cooperativeId: null, organisations: { none: {} }, ...(q ? { OR: [{ nom: { contains: q, mode: "insensitive" } }, { city: { name: { contains: q, mode: "insensitive" } } }] } : {}) },
      select: { id: true, nom: true, adresse: true, city: { select: { name: true } } },
      orderBy: { nom: "asc" },
      take: 50,
    }));
  }),
);

/** Ajoute une gare gérée (en province) à partir d'une gare routière du référentiel. */
locauxRouter.post(
  "/locaux/gares",
  ah(async (req, res) => {
    const a = await acteur(req);
    const d = z.object({ arretId: z.string(), nom: optStr(120), telephone: optStr(30), maisonMereId: z.string().optional() }).parse(req.body);
    let mereId: string;
    if (a.role === "ADMIN") {
      if (!d.maisonMereId) throw new HttpError(400, "Choisissez la gare qui gère cette nouvelle gare.");
      mereId = d.maisonMereId;
    } else {
      const g = await garesGerees(a);
      if (g === "toutes" || !a.organisationId || !g.includes(a.organisationId)) throw new HttpError(403, "Seule une gare peut gérer d'autres gares.");
      mereId = a.organisationId;
    }
    const mere = await prisma.organisation.findUnique({ where: { id: mereId } });
    if (!mere || mere.type !== "GARE") throw new HttpError(404, "Gare introuvable.");
    const arret = await prisma.arret.findFirst({ where: { id: d.arretId, type: "GARE_ROUTIERE", cooperativeId: null, organisations: { none: {} } }, include: { city: { select: { name: true } } } });
    if (!arret) throw new HttpError(400, "Gare routière introuvable ou déjà gérée.");
    const nom = d.nom ?? arret.nom;
    const organisations = await findAllParse<ParseObject & { nom?: string; type?: string }>("Organisation");
    if (organisations.some((o) => o.nom === nom)) throw new HttpError(409, `Une organisation « ${nom} » existe déjà.`);

    // Les anciennes références Prisma servent uniquement à retrouver les objets
    // déjà migrés dans Parse. La nouvelle gare est créée exclusivement dans Parse.
    const mereParse = organisations.find((o) => o.objectId === mere.id || o.nom === mere.nom);
    if (!mereParse) throw new HttpError(409, "La gare gestionnaire n'existe pas encore dans Parse.");
    const arretsParse = await findAllParse<ParseObject & { prismaId?: string; nom?: string }>("CppBusArret");
    const arretParse = arretsParse.find((o) => o.prismaId === arret.id || (o.nom === arret.nom && o.objectId === d.arretId));
    if (!arretParse) throw new HttpError(409, "L'arrêt routier n'existe pas encore dans Parse.");

    const gare = await createParse<ParseObject>("Organisation", {
      nom,
      type: "GARE",
      arretId: arretParse.objectId,
      maisonMereId: mereParse.objectId,
      typesActivite: mere.typesActivite,
      telephone: d.telephone ?? null,
      adresse: arret.adresse ?? `${arret.nom}, ${arret.city.name}`,
      description: `Gare gérée par ${mere.nom}.`,
      actif: true,
      niveaux: [],
    });
    res.status(201).json({ ...gare, id: gare.objectId, parseObjectId: gare.objectId });
  }),
);

locauxRouter.put(
  "/locaux/gares/:id/niveaux",
  ah(async (req, res) => {
    const gare = await gererGare(await acteur(req), String(req.params.id));
    const d = z.object({ niveaux: z.array(z.string().trim().min(1).max(40)).max(20) }).parse(req.body);
    res.json(await prisma.organisation.update({ where: { id: gare.id }, data: { niveaux: [...new Set(d.niveaux)] }, select: { id: true, niveaux: true } }));
  }),
);

/* ------------------------------------------------------------------ */
/* Types de locaux et loyers                                            */
/* ------------------------------------------------------------------ */

locauxRouter.get(
  "/locaux/types",
  ah(async (req, res) => {
    const gare = await gererGare(await acteur(req), qStr(req, "gareId") ?? "");
    const [types, nb] = await Promise.all([typesDeGare(gare.id), prisma.local.groupBy({ by: ["typeLocalId", "statut"], where: { organisationId: gare.id }, _count: true })]);
    const proprio = await proprietaireTypes(gare.id);
    res.json(types.map((t) => ({ ...t, herite: t.organisationId !== gare.id, modifiable: t.organisationId === gare.id || proprio === gare.id, locaux: nb.filter((n) => n.typeLocalId === t.id).reduce((s, n) => s + n._count, 0), libres: nb.find((n) => n.typeLocalId === t.id && n.statut === "LIBRE")?._count ?? 0 })));
  }),
);

const typeSchema = z.object({
  code: z.string().trim().min(2).max(30).toUpperCase().regex(/^[A-Z0-9_-]+$/, "Code : lettres, chiffres, - ou _."),
  libelle: z.string().trim().min(2).max(60),
  loyerMensuel: z.coerce.number().int().min(0).max(1_000_000_000),
  description: optStr(300),
  couleur: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#0f7a3a"),
  ordre: z.coerce.number().int().min(0).max(999).default(0),
  actif: z.boolean().default(true),
});

locauxRouter.post(
  "/locaux/types",
  ah(async (req, res) => {
    const gare = await gererGare(await acteur(req), String(req.body?.gareId ?? ""));
    const d = typeSchema.parse(req.body);
    const orgId = await proprietaireTypes(gare.id);
    if (await prisma.typeLocal.findUnique({ where: { organisationId_code: { organisationId: orgId, code: d.code } } })) throw new HttpError(409, `Le type ${d.code} existe déjà.`);
    res.status(201).json(await prisma.typeLocal.create({ data: { ...d, organisationId: orgId } }));
  }),
);

locauxRouter.put(
  "/locaux/types/:id",
  ah(async (req, res) => {
    const t = await prisma.typeLocal.findUnique({ where: { id: String(req.params.id) } });
    if (!t) throw new HttpError(404, "Type de local introuvable.");
    await gererGare(await acteur(req), t.organisationId);
    const d = typeSchema.omit({ code: true }).parse(req.body);
    res.json(await prisma.typeLocal.update({ where: { id: t.id }, data: d }));
  }),
);

/* ------------------------------------------------------------------ */
/* Locaux                                                               */
/* ------------------------------------------------------------------ */

/** Locaux d'une gare (plan), filtrés par type, statut, zone, niveau ou recherche ; pagination côté serveur. */
locauxRouter.get(
  "/locaux",
  ah(async (req, res) => {
    const gare = await gererGare(await acteur(req), qStr(req, "gareId") ?? "");
    const q = qStr(req, "q");
    const niveau = qStr(req, "niveau");
    const where: Prisma.LocalWhereInput = {
      organisationId: gare.id,
      ...(qStr(req, "typeLocalId") ? { typeLocalId: qStr(req, "typeLocalId") } : {}),
      ...(qStr(req, "statut") ? { statut: qStr(req, "statut") as StatutLocal } : {}),
      ...(qStr(req, "zone") ? { zone: qStr(req, "zone") } : {}),
      ...(niveau ? { niveau: niveau === "__aucun__" ? null : niveau } : {}),
      ...(q ? { OR: [{ numero: { contains: q, mode: "insensitive" } }, { note: { contains: q, mode: "insensitive" } }, { locations: { some: { statut: { in: ["ACCEPTEE", "DEMANDEE"] }, occupantNom: { contains: q, mode: "insensitive" } } } }] } : {}),
    };
    const { p, taille, skip } = page(req, 200);
    const [total, lignes, zones, niveaux, compteurs] = await Promise.all([
      prisma.local.count({ where }),
      prisma.local.findMany({
        where,
        include: {
          typeLocal: { select: { id: true, code: true, libelle: true, couleur: true, loyerMensuel: true } },
          locations: { where: { statut: { in: ["ACCEPTEE", "DEMANDEE"] } }, include: locationInclude, orderBy: { createdAt: "asc" } },
        },
        orderBy: [{ zone: "asc" }, { numero: "asc" }],
        skip, take: taille,
      }),
      prisma.local.groupBy({ by: ["zone"], where: { organisationId: gare.id }, _count: true, orderBy: { zone: "asc" } }),
      prisma.local.groupBy({ by: ["niveau"], where: { organisationId: gare.id }, _count: true, orderBy: { niveau: "asc" } }),
      prisma.local.groupBy({ by: ["statut"], where: { organisationId: gare.id }, _count: true }),
    ]);
    // tri naturel des numéros (RN2-2 avant RN2-10)
    lignes.sort((x, y) => (x.zone ?? "").localeCompare(y.zone ?? "") || x.numero.localeCompare(y.numero, "fr", { numeric: true }));
    res.json({
      total, page: p, taille,
      gare: { id: gare.id, nom: gare.nom, niveaux: gare.niveaux },
      zones: zones.map((z) => ({ zone: z.zone, nombre: z._count })),
      niveaux: niveaux.map((n) => ({ niveau: n.niveau, nombre: n._count })),
      compteurs: Object.fromEntries(compteurs.map((c) => [c.statut, c._count])),
      lignes: lignes.map((l) => ({ ...l, loyer: loyerDe(l), occupation: l.locations.find((x) => x.statut === "ACCEPTEE") ?? null, demandes: l.locations.filter((x) => x.statut === "DEMANDEE") })),
    });
  }),
);

const localSchema = z.object({
  typeLocalId: z.string(),
  numero: z.string().trim().min(1).max(30),
  zone: optStr(40),
  niveau: optStr(40),
  surface: z.coerce.number().min(0).max(100000).nullable().optional(),
  loyerMensuel: z.coerce.number().int().min(0).nullable().optional(),
  statut: z.enum(["LIBRE", "INDISPONIBLE"]).optional(),
  description: optStr(300),
  note: optStr(500),
});

async function verifierType(gareId: string, typeLocalId: string) {
  const ok = (await typesDeGare(gareId)).some((t) => t.id === typeLocalId);
  if (!ok) throw new HttpError(400, "Type de local inconnu pour cette gare.");
}

locauxRouter.post(
  "/locaux",
  ah(async (req, res) => {
    const gare = await gererGare(await acteur(req), String(req.body?.gareId ?? ""));
    const d = localSchema.parse(req.body);
    await verifierType(gare.id, d.typeLocalId);
    if (await prisma.local.findUnique({ where: { organisationId_numero: { organisationId: gare.id, numero: d.numero } } })) throw new HttpError(409, `Le local ${d.numero} existe déjà.`);
    res.status(201).json(await prisma.local.create({ data: { ...d, organisationId: gare.id } }));
  }),
);

/** Crée une série de locaux numérotés (ex. 22 boutiques BOUT-01 à BOUT-22). */
locauxRouter.post(
  "/locaux/serie",
  ah(async (req, res) => {
    const gare = await gererGare(await acteur(req), String(req.body?.gareId ?? ""));
    const d = z.object({
      typeLocalId: z.string(),
      prefixe: z.string().trim().min(1).max(20).regex(/^[A-Za-z0-9 _-]+$/),
      debut: z.coerce.number().int().min(0).max(9999).default(1),
      nombre: z.coerce.number().int().min(1).max(300),
      zone: optStr(40),
      niveau: optStr(40),
    }).parse(req.body);
    await verifierType(gare.id, d.typeLocalId);
    const largeur = String(d.debut + d.nombre - 1).length < 2 ? 2 : String(d.debut + d.nombre - 1).length;
    const numeros = Array.from({ length: d.nombre }, (_, i) => `${d.prefixe}-${String(d.debut + i).padStart(largeur, "0")}`);
    const existants = await prisma.local.findMany({ where: { organisationId: gare.id, numero: { in: numeros } }, select: { numero: true } });
    if (existants.length) throw new HttpError(409, `Numéros déjà utilisés : ${existants.map((e) => e.numero).slice(0, 5).join(", ")}${existants.length > 5 ? "…" : ""}`);
    await prisma.local.createMany({ data: numeros.map((numero) => ({ organisationId: gare.id, typeLocalId: d.typeLocalId, numero, zone: d.zone ?? null, niveau: d.niveau ?? null })) });
    res.status(201).json({ crees: numeros.length, premier: numeros[0], dernier: numeros.at(-1) });
  }),
);

locauxRouter.put(
  "/locaux/:id",
  ah(async (req, res) => {
    const l = await prisma.local.findUnique({ where: { id: String(req.params.id) } });
    if (!l) throw new HttpError(404, "Local introuvable.");
    await gererGare(await acteur(req), l.organisationId);
    const d = localSchema.parse(req.body);
    await verifierType(l.organisationId, d.typeLocalId);
    if (d.numero !== l.numero && await prisma.local.findUnique({ where: { organisationId_numero: { organisationId: l.organisationId, numero: d.numero } } })) throw new HttpError(409, `Le local ${d.numero} existe déjà.`);
    if (d.statut === "INDISPONIBLE" && l.statut === "OCCUPE") throw new HttpError(409, "Local occupé : résiliez d'abord la location.");
    const statut = d.statut === "INDISPONIBLE" ? "INDISPONIBLE" : l.statut === "INDISPONIBLE" ? "LIBRE" : l.statut;
    const maj = await prisma.$transaction(async (tx) => {
      const r = await tx.local.update({ where: { id: l.id }, data: { ...d, statut } });
      if (statut === "LIBRE") await majStatutLocal(tx, l.id);
      return r;
    });
    res.json(maj);
  }),
);

/** Modifie plusieurs locaux à la fois : zone, niveau, type, loyer propre. */
locauxRouter.post(
  "/locaux/lot",
  ah(async (req, res) => {
    const a = await acteur(req);
    const d = z.object({
      ids: z.array(z.string()).min(1).max(500),
      zone: optStr(40),
      niveau: optStr(40),
      typeLocalId: z.string().optional(),
      loyerMensuel: z.coerce.number().int().min(0).nullable().optional(),
    }).parse(req.body);
    const locaux = await prisma.local.findMany({ where: { id: { in: d.ids } }, select: { organisationId: true } });
    const gares = [...new Set(locaux.map((l) => l.organisationId))];
    if (locaux.length !== new Set(d.ids).size || gares.length !== 1) throw new HttpError(400, "Sélection de locaux invalide.");
    await gererGare(a, gares[0]);
    if (d.typeLocalId) await verifierType(gares[0], d.typeLocalId);
    const { ids, ...data } = d;
    const r = await prisma.local.updateMany({ where: { id: { in: ids } }, data });
    res.json({ modifies: r.count });
  }),
);

/** Attribue directement un local libre (coopérative, partenaire, organisation ou entité extérieure). */
locauxRouter.post(
  "/locaux/:id/attribuer",
  ah(async (req, res) => {
    const a = await acteur(req);
    const l = await prisma.local.findUnique({ where: { id: String(req.params.id) }, include: { typeLocal: true } });
    if (!l) throw new HttpError(404, "Local introuvable.");
    await gererGare(a, l.organisationId);
    const d = z.object({
      occupantType: z.enum(["COOPERATIVE", "PARTENAIRE", "ORGANISATION", "EXTERIEUR"]),
      occupantId: z.string().optional(),
      occupantNom: optStr(120),
      occupantContact: optStr(120),
      activite: optStr(120),
      dateDebut: z.coerce.date(),
      dateFin: z.coerce.date().nullable().optional(),
      loyerMensuel: z.coerce.number().int().min(0).nullable().optional(),
      ...gestionContratSchema,
    }).parse(req.body);
    if (l.statut !== "LIBRE" && l.statut !== "RESERVE") throw new HttpError(409, `Le local ${l.numero} n'est pas libre.`);
    const occ = await occupantPour(d.occupantType, d.occupantId, d.occupantNom);
    const loc = await prisma.$transaction(async (tx) => {
      const pv = await pointVenteDuLocal(tx, occ, l.id);
      const r = await tx.locationLocal.create({
        data: {
          numero: numeroLocation(), gareId: l.organisationId, typeLocalId: l.typeLocalId, localId: l.id, ...occ, occupantContact: d.occupantContact ?? null,
          statut: "ACCEPTEE", activite: d.activite ?? null, dateDebut: d.dateDebut, dateFin: d.dateFin ?? (d.dureeMois ? ajouterMois(d.dateDebut, d.dureeMois) : null), loyerMensuel: d.loyerMensuel ?? loyerDe(l), pointVenteId: pv?.id ?? null,
          occupantAdresse: d.occupantAdresse ?? null, nomCommercial: d.nomCommercial ?? null, nif: d.nif ?? null, stat: d.stat ?? null, rcs: d.rcs ?? null, codeClient: d.codeClient ?? null, referenceContrat: d.referenceContrat ?? null,
          dureeMois: d.dureeMois ?? null, preavisMois: d.preavisMois ?? null, renouvellementAuto: d.renouvellementAuto ?? false,
          historique: [etape(`Local ${l.numero} attribué directement par la gare`, a.nom)],
        },
        include: locationInclude,
      });
      await majStatutLocal(tx, l.id);
      return r;
    });
    res.status(201).json(loc);
  }),
);

async function occupantPour(type: "COOPERATIVE" | "PARTENAIRE" | "ORGANISATION" | "EXTERIEUR", id?: string, nom?: string | null) {
  const vide = { cooperativeId: null, partenaireId: null, organisationId: null };
  if (type === "EXTERIEUR") {
    if (!nom) throw new HttpError(400, "Indiquez le nom de l'entité extérieure.");
    return { ...vide, occupantNom: nom };
  }
  if (!id) throw new HttpError(400, "Choisissez l'occupant.");
  if (type === "COOPERATIVE") {
    const c = await prisma.cooperative.findUnique({ where: { id }, select: { id: true, name: true } });
    if (!c) throw new HttpError(404, "Coopérative introuvable.");
    return { ...vide, cooperativeId: c.id, occupantNom: c.name };
  }
  if (type === "PARTENAIRE") {
    const p = await prisma.partenaire.findUnique({ where: { id }, select: { id: true, nom: true } });
    if (!p) throw new HttpError(404, "Partenaire introuvable.");
    return { ...vide, partenaireId: p.id, occupantNom: p.nom };
  }
  const o = await prisma.organisation.findUnique({ where: { id }, select: { id: true, nom: true } });
  if (!o) throw new HttpError(404, "Organisation introuvable.");
  return { ...vide, organisationId: o.id, occupantNom: o.nom };
}

/** Occupants possibles (attribution directe ou rattachement d'une location importée). */
locauxRouter.get(
  "/locaux/occupants",
  ah(async (req, res) => {
    const a = await acteur(req);
    const g = await garesGerees(a);
    if (g !== "toutes" && g.length === 0) throw new HttpError(403, "Réservé aux gares et au super admin.");
    const q = qStr(req, "q");
    const f = q ? { contains: q, mode: "insensitive" as const } : undefined;
    const [coops, parts, orgs] = await Promise.all([
      prisma.cooperative.findMany({ where: f ? { name: f } : {}, select: { id: true, name: true }, orderBy: { name: "asc" }, take: 30 }),
      prisma.partenaire.findMany({ where: { actif: true, organisationId: null, ...(f ? { nom: f } : {}) }, select: { id: true, nom: true }, orderBy: { nom: "asc" }, take: 30 }),
      prisma.organisation.findMany({ where: { actif: true, ...(f ? { nom: f } : {}) }, select: { id: true, nom: true }, orderBy: { nom: "asc" }, take: 30 }),
    ]);
    res.json([...coops.map((c) => ({ type: "COOPERATIVE", id: c.id, nom: c.name })), ...parts.map((p) => ({ type: "PARTENAIRE", id: p.id, nom: p.nom })), ...orgs.map((o) => ({ type: "ORGANISATION", id: o.id, nom: o.nom }))]);
  }),
);

/* ------------------------------------------------------------------ */
/* Locations : demandes (coopératives, partenaires, organisations)      */
/* ------------------------------------------------------------------ */

/** Gares qui proposent des locaux, avec les types, loyers et locaux libres (formulaire de demande). */
locauxRouter.get(
  "/locaux/offre",
  ah(async (_req, res) => {
    const gares = await prisma.organisation.findMany({ where: { type: "GARE", actif: true }, include: { arret: { include: { city: { select: { name: true } } } } }, orderBy: { createdAt: "asc" } });
    const r = [];
    for (const g of gares) {
      const types = await typesDeGare(g.id, true);
      if (!types.length) continue;
      const libres = await prisma.local.findMany({ where: { organisationId: g.id, statut: "LIBRE", typeLocalId: { in: types.map((t) => t.id) } }, select: { id: true, numero: true, zone: true, niveau: true, typeLocalId: true, loyerMensuel: true, surface: true } });
      libres.sort((x, y) => x.numero.localeCompare(y.numero, "fr", { numeric: true }));
      r.push({
        id: g.id, nom: g.nom, sigle: g.sigle, ville: g.arret?.city.name ?? null,
        types: types.map((t) => ({ id: t.id, libelle: t.libelle, loyerMensuel: t.loyerMensuel, description: t.description, couleur: t.couleur, libres: libres.filter((l) => l.typeLocalId === t.id).length })),
        libres: libres.map((l) => ({ ...l, loyerMensuel: l.loyerMensuel ?? types.find((t) => t.id === l.typeLocalId)!.loyerMensuel })),
      });
    }
    res.json(r);
  }),
);

/** Demandes et locations de l'acteur (coopérative, partenaire ou organisation occupante). */
locauxRouter.get(
  "/locaux/mes-locations",
  ah(async (req, res) => {
    const a = await acteur(req);
    const occ = occupantDe(a);
    if (!occ) throw new HttpError(403, "Réservé aux coopératives, partenaires et organisations.");
    res.json(await locationsParse(occ));
  }),
);

/** Points de vente de l'acteur (coopérative ou organisation) : locaux loués dans les gares. */
locauxRouter.get(
  "/locaux/mes-points-vente",
  ah(async (req, res) => {
    const a = await acteur(req);
    const occ = occupantDe(a);
    if (!occ) throw new HttpError(403, "Réservé aux coopératives, partenaires et organisations.");
    res.json(await pointsVenteParse(occ));
  }),
);

locauxRouter.post(
  "/locaux/demandes",
  requireRole("COOPERATIVE", "PARTENAIRE", "ORGANISATION"),
  ah(async (req, res) => {
    const a = await acteur(req);
    const d = z.object({
      gareId: z.string(),
      typeLocalId: z.string(),
      localId: z.string().nullable().optional(),
      dateDebut: z.coerce.date().nullable().optional(),
      activite: optStr(120),
      message: optStr(1000),
      occupantContact: optStr(120),
      ...contratSchema,
    }).parse(req.body);
    const gare = await prisma.organisation.findFirst({ where: { id: d.gareId, type: "GARE", actif: true } });
    if (!gare) throw new HttpError(404, "Gare introuvable.");
    if (a.role === "ORGANISATION" && (await garesGerees(a) as string[]).includes(gare.id)) throw new HttpError(400, "Votre gare attribue elle-même ses locaux (Locaux et locations).");
    const type = (await typesDeGare(gare.id, true)).find((t) => t.id === d.typeLocalId);
    if (!type) throw new HttpError(400, "Type de local inconnu pour cette gare.");
    if (d.localId) {
      const l = await prisma.local.findUnique({ where: { id: d.localId } });
      if (!l || l.organisationId !== gare.id || l.typeLocalId !== type.id) throw new HttpError(400, "Local introuvable dans cette gare pour ce type.");
      if (l.statut !== "LIBRE") throw new HttpError(409, `Le local ${l.numero} n'est plus libre : choisissez-en un autre ou laissez la gare l'attribuer.`);
    }
    const occ = occupantDe(a)!;
    const deja = await prisma.locationLocal.count({ where: { ...occ, gareId: gare.id, typeLocalId: type.id, statut: "DEMANDEE" } });
    if (deja) throw new HttpError(409, `Une demande de ${type.libelle.toLowerCase()} est déjà en attente dans cette gare.`);
    const nom = a.role === "COOPERATIVE" || a.role === "AGENT" ? (await prisma.cooperative.findUniqueOrThrow({ where: { id: a.cooperativeId! } })).name
      : a.role === "PARTENAIRE" ? (await prisma.partenaire.findUniqueOrThrow({ where: { id: a.partenaireId! } })).nom
        : (await prisma.organisation.findUniqueOrThrow({ where: { id: a.organisationId! } })).nom;
    const loc = await prisma.$transaction(async (tx) => {
      const r = await tx.locationLocal.create({
        data: {
          numero: numeroLocation(), gareId: gare.id, typeLocalId: type.id, localId: d.localId ?? null,
          cooperativeId: null, partenaireId: null, organisationId: null, ...occ, occupantNom: nom, occupantContact: d.occupantContact ?? null,
          dateDebut: d.dateDebut ?? null, activite: d.activite ?? null, message: d.message ?? null,
          occupantAdresse: d.occupantAdresse ?? null, nomCommercial: d.nomCommercial ?? null, nif: d.nif ?? null, stat: d.stat ?? null, rcs: d.rcs ?? null,
          dureeMois: d.dureeMois ?? null, preavisMois: d.preavisMois ?? null, renouvellementAuto: d.renouvellementAuto ?? false,
          historique: [etape(`Demande de location : ${type.libelle}${d.dureeMois ? `, ${d.dureeMois} mois` : ""}${d.localId ? " (local souhaité)" : ""}`, a.nom)],
        },
        include: locationInclude,
      });
      if (d.localId) await majStatutLocal(tx, d.localId);
      return r;
    });
    res.status(201).json(loc);
  }),
);

locauxRouter.post(
  "/locaux/demandes/:id/annuler",
  ah(async (req, res) => {
    const a = await acteur(req);
    const occ = occupantDe(a);
    const loc = occ ? await prisma.locationLocal.findFirst({ where: { id: String(req.params.id), ...occ } }) : null;
    if (!loc) throw new HttpError(404, "Demande introuvable.");
    if (loc.statut !== "DEMANDEE") throw new HttpError(409, "Seule une demande en attente peut être annulée.");
    const r = await prisma.$transaction(async (tx) => {
      const x = await tx.locationLocal.update({ where: { id: loc.id }, data: { statut: "ANNULEE", historique: [...historique(loc.historique), etape("Demande annulée par le demandeur", a.nom)] }, include: locationInclude });
      if (loc.localId) await majStatutLocal(tx, loc.localId);
      return x;
    });
    res.json(r);
  }),
);

/* ------------------------------------------------------------------ */
/* Locations : traitement par la gare                                   */
/* ------------------------------------------------------------------ */

locauxRouter.get(
  "/locaux/locations",
  ah(async (req, res) => {
    const a = await acteur(req);
    const gareId = qStr(req, "gareId");
    const g = await garesGerees(a);
    if (g !== "toutes" && g.length === 0) throw new HttpError(403, "Réservé aux gares et au super admin.");
    if (gareId) await gererGare(a, gareId);
    const q = qStr(req, "q");
    const statut = qStr(req, "statut");
    const where: Prisma.LocationLocalWhereInput = {
      ...(gareId ? { gareId } : g === "toutes" ? {} : { gareId: { in: g } }),
      ...(statut ? { statut: { in: statut.split(",") as never } } : {}),
      ...(qStr(req, "typeLocalId") ? { typeLocalId: qStr(req, "typeLocalId") } : {}),
      ...(req.query.echeance === "1" ? { statut: "ACCEPTEE", dateFin: { lte: new Date(Date.now() + 60 * 86400000) } } : {}),
      ...(req.query.contrat === "manquant" ? { statut: "ACCEPTEE", pieces: { none: { type: "CONTRAT_SIGNE" } } } : {}),
      ...(q ? { OR: [{ numero: { contains: q, mode: "insensitive" } }, { occupantNom: { contains: q, mode: "insensitive" } }, { nomCommercial: { contains: q, mode: "insensitive" } }, { referenceContrat: { contains: q, mode: "insensitive" } }, { codeClient: { contains: q, mode: "insensitive" } }, { local: { numero: { contains: q, mode: "insensitive" } } }] } : {}),
    };
    const { p, taille, skip } = page(req);
    const perimetre: Prisma.LocationLocalWhereInput = gareId ? { gareId } : g === "toutes" ? {} : { gareId: { in: g } };
    const [total, lignes, compteurs, sansContrat, echeances] = await Promise.all([
      prisma.locationLocal.count({ where }),
      prisma.locationLocal.findMany({ where, include: locationInclude, orderBy: [{ createdAt: "desc" }], skip, take: taille }),
      prisma.locationLocal.groupBy({ by: ["statut"], where: perimetre, _count: true }),
      prisma.locationLocal.count({ where: { ...perimetre, statut: "ACCEPTEE", pieces: { none: { type: "CONTRAT_SIGNE" } } } }),
      prisma.locationLocal.count({ where: { ...perimetre, statut: "ACCEPTEE", dateFin: { lte: new Date(Date.now() + 60 * 86400000) } } }),
    ]);
    res.json({ total, page: p, taille, compteurs: Object.fromEntries(compteurs.map((c) => [c.statut, c._count])), sansContrat, echeances, lignes });
  }),
);

async function locationGeree(req: Request) {
  const a = await acteur(req);
  const loc = await prisma.locationLocal.findUnique({ where: { id: String(req.params.id) } });
  if (!loc) throw new HttpError(404, "Location introuvable.");
  await gererGare(a, loc.gareId);
  return { a, loc };
}

/** Accepte une demande : attribue un local libre de la gare, fixe le loyer et crée le point de vente de l'occupant. */
locauxRouter.post(
  "/locaux/locations/:id/accepter",
  ah(async (req, res) => {
    const { a, loc } = await locationGeree(req);
    const d = z.object({ localId: z.string(), dateDebut: z.coerce.date(), dateFin: z.coerce.date().nullable().optional(), loyerMensuel: z.coerce.number().int().min(0).nullable().optional(), note: optStr(500), dureeMois: z.coerce.number().int().min(1).max(240).nullable().optional(), referenceContrat: optStr(60), codeClient: optStr(30) }).parse(req.body);
    const duree = d.dureeMois ?? loc.dureeMois;
    if (loc.statut !== "DEMANDEE") throw new HttpError(409, "Cette demande a déjà été traitée.");
    const l = await prisma.local.findUnique({ where: { id: d.localId }, include: { typeLocal: true } });
    if (!l || l.organisationId !== loc.gareId) throw new HttpError(400, "Local introuvable dans cette gare.");
    const autre = await prisma.locationLocal.count({ where: { localId: l.id, statut: "ACCEPTEE" } });
    if (autre || l.statut === "INDISPONIBLE" || l.statut === "OCCUPE") throw new HttpError(409, `Le local ${l.numero} n'est pas libre.`);
    const r = await prisma.$transaction(async (tx) => {
      const pv = await pointVenteDuLocal(tx, loc, l.id);
      const x = await tx.locationLocal.update({
        where: { id: loc.id },
        data: {
          statut: "ACCEPTEE", localId: l.id, typeLocalId: l.typeLocalId, dateDebut: d.dateDebut, dateFin: d.dateFin ?? (duree ? ajouterMois(d.dateDebut, duree) : null), dureeMois: duree ?? null, loyerMensuel: d.loyerMensuel ?? loyerDe(l), pointVenteId: pv?.id ?? null,
          referenceContrat: d.referenceContrat ?? loc.referenceContrat, codeClient: d.codeClient ?? loc.codeClient,
          historique: [...historique(loc.historique), etape(`Acceptée : local ${l.numero} attribué${pv ? ", point de vente créé" : ""}${d.note ? ` — ${d.note}` : ""}`, a.nom)],
        },
        include: locationInclude,
      });
      await majStatutLocal(tx, l.id);
      if (loc.localId && loc.localId !== l.id) await majStatutLocal(tx, loc.localId);
      return x;
    });
    res.json(r);
  }),
);

locauxRouter.post(
  "/locaux/locations/:id/refuser",
  ah(async (req, res) => {
    const { a, loc } = await locationGeree(req);
    const d = z.object({ motif: z.string().trim().min(3, "Indiquez le motif du refus.").max(500) }).parse(req.body);
    if (loc.statut !== "DEMANDEE") throw new HttpError(409, "Cette demande a déjà été traitée.");
    const r = await prisma.$transaction(async (tx) => {
      const x = await tx.locationLocal.update({ where: { id: loc.id }, data: { statut: "REFUSEE", motifRefus: d.motif, historique: [...historique(loc.historique), etape(`Refusée : ${d.motif}`, a.nom)] }, include: locationInclude });
      if (loc.localId) await majStatutLocal(tx, loc.localId);
      return x;
    });
    res.json(r);
  }),
);

/** Résilie une location en cours : le local redevient libre et le point de vente est désactivé. */
locauxRouter.post(
  "/locaux/locations/:id/resilier",
  ah(async (req, res) => {
    const { a, loc } = await locationGeree(req);
    const d = z.object({ dateFin: z.coerce.date().optional(), motif: optStr(500) }).parse(req.body);
    if (loc.statut !== "ACCEPTEE") throw new HttpError(409, "Seule une location en cours peut être résiliée.");
    const r = await prisma.$transaction(async (tx) => {
      if (loc.pointVenteId) await tx.pointVente.update({ where: { id: loc.pointVenteId }, data: { actif: false, localId: null } });
      const x = await tx.locationLocal.update({ where: { id: loc.id }, data: { statut: "RESILIEE", dateFin: d.dateFin ?? new Date(), historique: [...historique(loc.historique), etape(`Résiliée${d.motif ? ` : ${d.motif}` : ""}`, a.nom)] }, include: locationInclude });
      if (loc.localId) await majStatutLocal(tx, loc.localId);
      return x;
    });
    res.json(r);
  }),
);

/** Rattache une location (ex. importée du plan des box) à une coopérative, un partenaire ou une organisation. */
locauxRouter.post(
  "/locaux/locations/:id/rattacher",
  ah(async (req, res) => {
    const { a, loc } = await locationGeree(req);
    const d = z.object({ occupantType: z.enum(["COOPERATIVE", "PARTENAIRE", "ORGANISATION"]), occupantId: z.string() }).parse(req.body);
    if (loc.statut !== "ACCEPTEE" || !loc.localId) throw new HttpError(409, "Seule une location en cours peut être rattachée.");
    const occ = await occupantPour(d.occupantType, d.occupantId);
    const r = await prisma.$transaction(async (tx) => {
      const pv = await pointVenteDuLocal(tx, occ, loc.localId!);
      return tx.locationLocal.update({
        where: { id: loc.id },
        data: { ...occ, pointVenteId: pv?.id ?? null, historique: [...historique(loc.historique), etape(`Rattachée à ${occ.occupantNom} (avant : ${loc.occupantNom})`, a.nom)] },
        include: locationInclude,
      });
    });
    res.json(r);
  }),
);

/* ------------------------------------------------------------------ */
/* Contrat : modification par la gare, pièces jointes                   */
/* ------------------------------------------------------------------ */

/** Modifie le contrat d'une location (gare) : identité, référence, durée, dates, loyer, préavis. */
locauxRouter.put(
  "/locaux/locations/:id",
  ah(async (req, res) => {
    const { a, loc } = await locationGeree(req);
    const d = z.object({
      ...gestionContratSchema,
      occupantNom: z.string().trim().min(2).max(120).optional(),
      occupantContact: optStr(120),
      activite: optStr(120),
      dateDebut: z.coerce.date().nullable().optional(),
      dateFin: z.coerce.date().nullable().optional(),
      loyerMensuel: z.coerce.number().int().min(0).nullable().optional(),
    }).parse(req.body);
    if (loc.statut === "REFUSEE" || loc.statut === "ANNULEE") throw new HttpError(409, "Cette demande est close.");
    const debut = d.dateDebut === undefined ? loc.dateDebut : d.dateDebut;
    const duree = d.dureeMois === undefined ? loc.dureeMois : d.dureeMois;
    const dateFin = d.dateFin !== undefined ? d.dateFin : d.dureeMois !== undefined && debut && duree ? ajouterMois(debut, duree) : undefined;
    res.json(await prisma.locationLocal.update({
      where: { id: loc.id },
      data: { ...d, ...(dateFin !== undefined ? { dateFin } : {}), historique: [...historique(loc.historique), etape("Contrat mis à jour", a.nom)] },
      include: locationInclude,
    }));
  }),
);

/** Location accessible : par la gare qui la gère, ou par le demandeur (coopérative, partenaire, organisation). */
async function locationAccessible(req: Request, id: string) {
  const a = await acteur(req);
  const loc = await prisma.locationLocal.findUnique({ where: { id } });
  if (!loc) throw new HttpError(404, "Location introuvable.");
  const occ = occupantDe(a);
  const demandeur = !!occ && Object.entries(occ).every(([k, v]) => (loc as Record<string, unknown>)[k] === v);
  if (!demandeur) await gererGare(a, loc.gareId);
  return { a, loc, demandeur };
}

const LIBELLES_PIECE = { CONTRAT_SIGNE: "Contrat de location signé", CIN: "Carte d'identité du locataire", NIF_STAT: "NIF / STAT", RCS: "Registre du commerce (RCS)", AUTORISATION: "Autorisation d'exploitation", AUTRE: "Autre pièce" } as const;

/** Dépose une pièce : contrat signé, CIN, NIF/STAT, RCS, autorisation… (PDF ou image). */
locauxRouter.post(
  "/locaux/locations/:id/pieces",
  upload.single("fichier"),
  ah(async (req, res) => {
    const supprimer = async () => { if (req.file && SAFE_NAME.test(req.file.filename)) await unlink(path.join(UPLOAD_DIR, req.file.filename)).catch(() => undefined); };
    try {
      const { a, loc, demandeur } = await locationAccessible(req, String(req.params.id));
      if (!req.file) throw new HttpError(400, "Joignez le fichier (PDF ou image).");
      const d = z.object({ type: z.enum(["CONTRAT_SIGNE", "CIN", "NIF_STAT", "RCS", "AUTORISATION", "AUTRE"]), libelle: optStr(120) }).parse(req.body);
      if (demandeur && !["DEMANDEE", "ACCEPTEE"].includes(loc.statut)) throw new HttpError(409, "Cette demande est close.");
      const p = await prisma.pieceLocation.create({ data: { locationId: loc.id, type: d.type, libelle: d.libelle ?? LIBELLES_PIECE[d.type], fichier: req.file.filename, nomFichier: req.file.originalname.slice(0, 120), auteurNom: a.nom } });
      await prisma.locationLocal.update({ where: { id: loc.id }, data: { historique: [...historique(loc.historique), etape(`Pièce déposée : ${p.libelle}`, a.nom)] } });
      res.status(201).json(p);
    } catch (e) {
      await supprimer();
      throw e;
    }
  }),
);

locauxRouter.get(
  "/locaux/pieces/:id/fichier",
  ah(async (req, res) => {
    const p = await prisma.pieceLocation.findUnique({ where: { id: String(req.params.id) } });
    if (!p || !SAFE_NAME.test(p.fichier)) throw new HttpError(404, "Pièce introuvable.");
    await locationAccessible(req, p.locationId);
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Disposition", `inline; filename="${encodeURIComponent(p.nomFichier)}"`);
    res.sendFile(p.fichier, { root: UPLOAD_DIR });
  }),
);

/** Retire une pièce : la gare, ou le demandeur tant que sa demande est en attente. */
locauxRouter.delete(
  "/locaux/pieces/:id",
  ah(async (req, res) => {
    const p = await prisma.pieceLocation.findUnique({ where: { id: String(req.params.id) } });
    if (!p) throw new HttpError(404, "Pièce introuvable.");
    const { a, loc, demandeur } = await locationAccessible(req, p.locationId);
    if (demandeur && loc.statut !== "DEMANDEE") throw new HttpError(409, "Seule la gare retire une pièce d'une location en cours.");
    await prisma.pieceLocation.delete({ where: { id: p.id } });
    await unlink(path.join(UPLOAD_DIR, p.fichier)).catch(() => undefined);
    await prisma.locationLocal.update({ where: { id: loc.id }, data: { historique: [...historique(loc.historique), etape(`Pièce retirée : ${p.libelle}`, a.nom)] } });
    res.json({ ok: true });
  }),
);
