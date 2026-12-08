/**
 * Membres de la coopérative (docs/MEMBRES.md) : propriétaires, chauffeurs et receveurs, membres de bureau
 * (guichetier, administrateur, bagagiste, revendeur Panera) — fiche, documents, planning, statistiques —
 * et cartes CPP EPASS (véhicules, propriétaires, chauffeurs, membres de bureau).
 * Personnel des partenaires et des organisations (type « personnel ») : même fiche (détail, pièces jointes,
 * agenda), carte CPP EPASS émise par l'employeur, badgeage et présentation de la carte chez les partenaires.
 */
import { paiementSchema, verifierPaiement } from "./coopV2.js";
import { Router, type Request } from "express";
import { randomInt } from "node:crypto";
import { unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { Prisma, TitulaireEpass } from "@prisma/client";
import { prisma } from "../db.js";
import { coopForWrite, coopScope, HttpError, requireAuth, requireRole } from "../auth.js";
import { ah, dayKey } from "../util.js";
import { SAFE_NAME, UPLOAD_DIR, upload } from "../uploads.js";
import { createParse, findAllParse, isParseAuthConfigured, updateParse, type ParseObject } from "../parse.js";

export const membresRouter = Router();
membresRouter.use(requireAuth);

const optStr = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v === undefined ? undefined : v ? v : null));
const SOON = 30 * 86400000;
const TYPES = { proprietaires: "PROPRIETAIRE", chauffeurs: "CHAUFFEUR", bureau: "MEMBRE", personnel: "PERSONNEL" } as const;
type TypeParam = keyof typeof TYPES;
const today = () => new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
const parseDateValue = (value: unknown) => value && typeof value === "object" && "iso" in value ? String((value as { iso?: unknown }).iso ?? "") : value ?? null;

type Titulaire = "PROPRIETAIRE" | "CHAUFFEUR" | "MEMBRE" | "PERSONNEL";
type ParseChauffeur = ParseObject & Record<string, unknown>;
function typeDe(req: Request): { param: TypeParam; titulaire: Titulaire } {
  const t = String(req.params.type) as TypeParam;
  if (!(t in TYPES)) throw new HttpError(404, "Type de membre inconnu.");
  return { param: t, titulaire: TYPES[t] };
}
async function auteur(req: Request) {
  const u = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { displayName: true, username: true } });
  return u?.displayName ?? u?.username ?? null;
}
async function dropFile(name?: string | null) {
  if (name && SAFE_NAME.test(name)) await unlink(path.join(UPLOAD_DIR, name)).catch(() => undefined);
}
const etatDoc = (d?: Date | null) => (!d ? "MANQUANT" : d.getTime() < Date.now() ? "EXPIRE" : d.getTime() - Date.now() < SOON ? "EXPIRE_BIENTOT" : "OK");

/** Employeur du personnel : partenaire ou organisation de l'utilisateur ; l'admin filtre avec ?partenaireId= / ?organisationId=. */
export async function perimetrePersonnel(req: Request, pourCreer = false): Promise<{ partenaireId?: string; organisationId?: string }> {
  const u = req.user!;
  const me = await prisma.user.findUnique({ where: { id: u.id }, select: { partenaireId: true, organisationId: true } });
  if (u.role === "PARTENAIRE" && me?.partenaireId) return { partenaireId: me.partenaireId };
  if (u.role === "ORGANISATION" && me?.organisationId) return { organisationId: me.organisationId };
  if (u.role === "ADMIN") {
    const v = (k: string) => (typeof req.query[k] === "string" && req.query[k] ? String(req.query[k]) : typeof req.body?.[k] === "string" && req.body[k] ? String(req.body[k]) : undefined);
    if (v("partenaireId")) return { partenaireId: v("partenaireId") };
    if (v("organisationId")) return { organisationId: v("organisationId") };
    if (pourCreer) throw new HttpError(400, "Choisissez le partenaire ou l'organisation employeur.");
    return {};
  }
  throw new HttpError(403, "Le personnel est propre aux partenaires et aux organisations.");
}

/** Membre de la coopérative courante (ou de toute coopérative pour l'admin) ; personnel de l'employeur courant. */
async function trouver(req: Request) {
  const { titulaire } = typeDe(req);
  const id = String(req.params.id);
  if (titulaire === "PERSONNEL") {
    const p = await prisma.personnel.findFirst({ where: { id, ...(await perimetrePersonnel(req)) } });
    if (!p) throw new HttpError(404, "Membre introuvable.");
    return { titulaire, m: { ...p, cooperativeId: null as string | null } };
  }
  const scope = coopScope(req);
  if ((titulaire === "PROPRIETAIRE" || titulaire === "CHAUFFEUR" || titulaire === "MEMBRE") && isParseAuthConfigured()) {
    const classe = titulaire === "PROPRIETAIRE" ? "CppProprietaire" : titulaire === "CHAUFFEUR" ? "CppChauffeur" : "CppMembreBureau";
    const rows = await findAllParse<ParseChauffeur>(classe, { objectId: id, ...scope });
    const m = rows[0];
    if (!m) throw new HttpError(404, "Membre introuvable.");
    return { titulaire, m: { ...m, id: m.objectId, cooperativeId: typeof m.cooperativeId === "string" ? m.cooperativeId : null } as typeof m & { id: string; cooperativeId: string | null } };
  }
  const m =
    titulaire === "PROPRIETAIRE"
      ? await prisma.proprietaire.findFirst({ where: { id, ...scope } })
      : titulaire === "CHAUFFEUR"
        ? await prisma.chauffeur.findFirst({ where: { id, ...scope } })
        : await prisma.membreBureau.findFirst({ where: { id, ...scope } });
  if (!m) throw new HttpError(404, "Membre introuvable.");
  return { titulaire, m: m as typeof m & { cooperativeId: string | null } };
}

/* ================================================================== */
/* Carte CPP EPASS                                                      */
/* ================================================================== */

/** Numéro EP-XXXX-XXXX-C (chiffre de contrôle de Luhn). */
export function numeroEpass() {
  const digits = Array.from({ length: 8 }, () => randomInt(0, 10));
  let sum = 0;
  digits.forEach((d, i) => {
    let x = d;
    if ((digits.length - i) % 2 === 1) {
      x *= 2;
      if (x > 9) x -= 9;
    }
    sum += x;
  });
  const c = (10 - (sum % 10)) % 10;
  return `EP-${digits.slice(0, 4).join("")}-${digits.slice(4).join("")}-${c}`;
}

async function titulaireNom(cooperativeId: string, type: TitulaireEpass, id: string) {
  if (type === "VEHICULE") return (await prisma.vehicule.findFirst({ where: { id, cooperativeId } }))?.numero;
  if (type === "PROPRIETAIRE") return (await prisma.proprietaire.findFirst({ where: { id, cooperativeId } }))?.nom;
  if (type === "CHAUFFEUR") {
    const c = await prisma.chauffeur.findFirst({ where: { id, cooperativeId } });
    return c ? `${c.nom} ${c.prenom ?? ""}`.trim() : undefined;
  }
  const m = await prisma.membreBureau.findFirst({ where: { id, cooperativeId } });
  return m ? `${m.nom} ${m.prenom ?? ""}`.trim() : undefined;
}

export async function emettre(cooperativeId: string, type: TitulaireEpass, id: string) {
  const nom = await titulaireNom(cooperativeId, type, id);
  if (!nom) throw new HttpError(404, "Titulaire introuvable dans la coopérative.");
  if (await prisma.carteEpass.findFirst({ where: { titulaireType: type, titulaireId: id, statut: { in: ["ACTIVE", "SUSPENDUE"] } } })) throw new HttpError(409, `${nom} a déjà une carte CPP EPASS.`);
  const expireLe = new Date();
  expireLe.setFullYear(expireLe.getFullYear() + 3);
  for (let i = 0; i < 5; i++) {
    const numero = numeroEpass();
    if (!(await prisma.carteEpass.findUnique({ where: { numero } }))) {
      return prisma.carteEpass.create({ data: { numero, cooperativeId, titulaireType: type, titulaireId: id, titulaireNom: nom, expireLe } });
    }
  }
  throw new HttpError(500, "Impossible de générer un numéro de carte unique.");
}

/** Carte CPP EPASS du personnel d'un partenaire ou d'une organisation (émise par l'employeur). */
export async function emettrePersonnel(personnelId: string) {
  const p = await prisma.personnel.findUnique({ where: { id: personnelId } });
  if (!p) throw new HttpError(404, "Personne introuvable.");
  const nom = `${p.nom} ${p.prenom ?? ""}`.trim();
  if (await prisma.carteEpass.findFirst({ where: { titulaireType: "PERSONNEL", titulaireId: p.id, statut: { in: ["ACTIVE", "SUSPENDUE"] } } })) throw new HttpError(409, `${nom} a déjà une carte CPP EPASS.`);
  const expireLe = new Date();
  expireLe.setFullYear(expireLe.getFullYear() + 3);
  for (let i = 0; i < 5; i++) {
    const numero = numeroEpass();
    if (!(await prisma.carteEpass.findUnique({ where: { numero } }))) {
      return prisma.carteEpass.create({ data: { numero, cooperativeId: null, partenaireId: p.partenaireId, organisationId: p.organisationId, titulaireType: "PERSONNEL", titulaireId: p.id, titulaireNom: nom, expireLe } });
    }
  }
  throw new HttpError(500, "Impossible de générer un numéro de carte unique.");
}

/** Cartes visibles : celles de la coopérative, ou celles du personnel de l'employeur (partenaire, organisation). */
async function cartesWhere(req: Request): Promise<Prisma.CarteEpassWhereInput> {
  if (req.user!.role === "PARTENAIRE" || req.user!.role === "ORGANISATION") return { titulaireType: "PERSONNEL", ...(await perimetrePersonnel(req)) };
  return coopScope(req);
}

const titulaireSchema = z.enum(["VEHICULE", "PROPRIETAIRE", "CHAUFFEUR", "MEMBRE"]);
const fonctionChauffeurSchema = z.enum(["CHAUFFEUR", "RECEVEUR"]);

membresRouter.get(
  "/epass",
  ah(async (req, res) => {
    const t = typeof req.query.titulaireType === "string" && req.query.titulaireType ? titulaireSchema.or(z.literal("PERSONNEL")).parse(req.query.titulaireType) : undefined;
    const id = typeof req.query.titulaireId === "string" && req.query.titulaireId ? req.query.titulaireId : undefined;
    if (isParseAuthConfigured()) {
      type ParseCarte = ParseObject & Record<string, any>;
      const rows = await findAllParse<ParseCarte>("CppCarteEpass", {
        ...(t ? { titulaireType: t } : {}),
        ...(id ? { titulaireId: id } : {}),
      });
      return res.json(rows.map((c) => ({ ...c, id: c.objectId })).sort((a, b) => String(b.emiseLe ?? b.createdAt ?? "").localeCompare(String(a.emiseLe ?? a.createdAt ?? ""))));
    }
    res.json(await prisma.carteEpass.findMany({ where: { ...(await cartesWhere(req)), ...(t ? { titulaireType: t } : {}), ...(id ? { titulaireId: id } : {}) }, orderBy: { emiseLe: "desc" } }));
  }),
);

/**
 * Service de commande de carte CPP EPASS proposé à la coopérative (ex. par sa gare) pour ce type de titulaire :
 * opération à demander, prix, partenaire et caisse de la gare. null si aucun service n'est disponible.
 */
membresRouter.get(
  "/epass/service",
  requireRole("COOPERATIVE"),
  ah(async (req, res) => {
    const cooperativeId = coopForWrite(req);
    const titulaireType = titulaireSchema.parse(req.query.titulaireType);
    if (isParseAuthConfigured()) {
      return res.json({ emission: null, perte: null, enCours: null });
    }
    const orgs = (await prisma.rattachement.findMany({ where: { cooperativeId }, select: { organisationId: true } })).map((r) => r.organisationId);
    const ops = await prisma.operationService.findMany({
      where: { epassAction: { not: null }, cible: titulaireType, actif: true, partenaire: { actif: true }, OR: [{ accordId: null }, { accord: { actif: true, organisationId: { in: orgs } } }] },
      include: { partenaire: { select: { id: true, nom: true, adhesions: { where: { cooperativeId }, select: { statut: true } } } }, accord: { select: { organisation: { select: { id: true, nom: true, sigle: true } } } } },
    });
    const vue = (action: "EMISSION" | "PERTE") => {
      const o = ops.find((x) => x.epassAction === action);
      return o ? { operationId: o.id, libelle: o.libelle, prix: o.gratuit ? 0 : o.prix, modesPaiement: o.modesPaiement, partenaire: { id: o.partenaire.id, nom: o.partenaire.nom }, adhesionActive: o.partenaire.adhesions[0]?.statut === "ACTIVE", gare: o.accord?.organisation ?? null } : null;
    };
    // Commande déjà en cours pour ce titulaire (évite une deuxième commande)
    const titulaireId = typeof req.query.titulaireId === "string" ? req.query.titulaireId : "";
    const enCours = titulaireId
      ? await prisma.demandeService.findFirst({ where: { cooperativeId, refId: titulaireId, statut: { in: ["SOUMISE", "EN_COURS"] }, operation: { epassAction: "EMISSION" } }, select: { id: true, numero: true, statut: true, paiementStatut: true, operation: { select: { partenaireId: true } } }, orderBy: { createdAt: "desc" } })
      : null;
    res.json({ emission: vue("EMISSION"), perte: vue("PERTE"), enCours });
  }),
);

/**
 * Émission directe : super admin ; un partenaire ou une organisation émet la carte de son propre personnel
 * (une coopérative commande la carte via les services de sa gare).
 */
membresRouter.post(
  "/epass",
  requireRole("ADMIN", "PARTENAIRE", "ORGANISATION"),
  ah(async (req, res) => {
    const b = z.object({ titulaireType: titulaireSchema.or(z.literal("PERSONNEL")), titulaireId: z.string(), cooperativeId: z.string().optional() }).parse(req.body);
    if (b.titulaireType === "PERSONNEL") {
      if (!(await prisma.personnel.findFirst({ where: { id: b.titulaireId, ...(await perimetrePersonnel(req)) } }))) throw new HttpError(404, "Personne introuvable.");
      return res.status(201).json(await emettrePersonnel(b.titulaireId));
    }
    if (req.user!.role !== "ADMIN") throw new HttpError(403, "Accès refusé.");
    res.status(201).json(await emettre(coopForWrite(req, b.cooperativeId), b.titulaireType, b.titulaireId));
  }),
);

/** Doter d'une carte tous les titulaires d'un type qui n'en ont pas. */
membresRouter.post(
  "/epass/emettre-tous",
  requireRole("ADMIN"),
  ah(async (req, res) => {
    const cooperativeId = coopForWrite(req, typeof req.body?.cooperativeId === "string" ? req.body.cooperativeId : undefined);
    const { titulaireType } = z.object({ titulaireType: titulaireSchema }).parse(req.body);
    const ids =
      titulaireType === "VEHICULE"
        ? (await prisma.vehicule.findMany({ where: { cooperativeId, statut: { not: "HORS_SERVICE" } }, select: { id: true } })).map((x) => x.id)
        : titulaireType === "PROPRIETAIRE"
          ? (await prisma.proprietaire.findMany({ where: { cooperativeId }, select: { id: true } })).map((x) => x.id)
          : titulaireType === "CHAUFFEUR"
            ? (await prisma.chauffeur.findMany({ where: { cooperativeId, statut: "ACTIF" }, select: { id: true } })).map((x) => x.id)
            : (await prisma.membreBureau.findMany({ where: { cooperativeId, actif: true }, select: { id: true } })).map((x) => x.id);
    const dotes = new Set((await prisma.carteEpass.findMany({ where: { titulaireType, titulaireId: { in: ids }, statut: { in: ["ACTIVE", "SUSPENDUE"] } }, select: { titulaireId: true } })).map((c) => c.titulaireId));
    let emises = 0;
    for (const id of ids.filter((x) => !dotes.has(x))) {
      await emettre(cooperativeId, titulaireType, id);
      emises++;
    }
    res.json({ emises, dejaDotes: dotes.size });
  }),
);

membresRouter.put(
  "/epass/:id",
  requireRole("ADMIN", "COOPERATIVE", "PARTENAIRE", "ORGANISATION"),
  ah(async (req, res) => {
    const c = await prisma.carteEpass.findFirst({ where: { id: String(req.params.id), ...(await cartesWhere(req)) } });
    if (!c) throw new HttpError(404, "Carte introuvable.");
    const { action, motif } = z.object({ action: z.enum(["SUSPENDRE", "REACTIVER", "DECLARER_PERDUE", "REMPLACER"]), motif: optStr(200) }).parse(req.body);
    if (action === "REACTIVER") {
      if (c.statut !== "SUSPENDUE") throw new HttpError(409, "Seule une carte suspendue peut être réactivée.");
      return res.json(await prisma.carteEpass.update({ where: { id: c.id }, data: { statut: "ACTIVE", motif: null } }));
    }
    if (c.statut !== "ACTIVE" && c.statut !== "SUSPENDUE" && action !== "REMPLACER") throw new HttpError(409, "Cette carte n'est plus en service.");
    if (action === "SUSPENDRE") return res.json(await prisma.carteEpass.update({ where: { id: c.id }, data: { statut: "SUSPENDUE", motif: motif ?? null } }));
    if (action === "DECLARER_PERDUE") return res.json(await prisma.carteEpass.update({ where: { id: c.id }, data: { statut: "PERDUE", motif: motif ?? "Déclarée perdue" } }));
    // Remplacement : l'ancienne carte est retirée, une nouvelle est émise
    if (c.statut === "REMPLACEE") throw new HttpError(409, "Cette carte a déjà été remplacée.");
    await prisma.carteEpass.update({ where: { id: c.id }, data: { statut: "REMPLACEE", motif: motif ?? c.motif ?? "Remplacée" } });
    res.status(201).json(c.titulaireType === "PERSONNEL" || !c.cooperativeId ? await emettrePersonnel(c.titulaireId) : await emettre(c.cooperativeId, c.titulaireType, c.titulaireId));
  }),
);

/* Badgeage et contrôle de la carte ------------------------------------------------------- */

async function lieuDe(req: Request) {
  const me = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id }, select: { displayName: true, username: true, partenaire: { select: { id: true, nom: true } }, organisation: { select: { id: true, nom: true } } } });
  return { auteurNom: me.displayName ?? me.username, lieuPartenaireId: me.partenaire?.id ?? null, lieuOrganisationId: me.organisation?.id ?? null, lieuNom: me.partenaire?.nom ?? me.organisation?.nom ?? "CPP" };
}

/** Employeur ou coopérative du titulaire d'une carte (affiché au contrôle). */
async function entiteCarte(c: { cooperativeId: string | null; partenaireId: string | null; organisationId: string | null }) {
  if (c.cooperativeId) return (await prisma.cooperative.findUnique({ where: { id: c.cooperativeId }, select: { name: true } }))?.name ?? null;
  if (c.partenaireId) return (await prisma.partenaire.findUnique({ where: { id: c.partenaireId }, select: { nom: true } }))?.nom ?? null;
  if (c.organisationId) return (await prisma.organisation.findUnique({ where: { id: c.organisationId }, select: { nom: true } }))?.nom ?? null;
  return null;
}

const numeroCarte = z.string().trim().toUpperCase().regex(/^EP-\d{4}-\d{4}-\d$/, "Numéro de carte au format EP-0000-0000-0.");

/** Vérifie une carte (numéro lu ou saisi) : titulaire, rattachement, validité. */
membresRouter.get(
  "/epass/verifier",
  ah(async (req, res) => {
    const numero = numeroCarte.parse(req.query.numero);
    const c = await prisma.carteEpass.findUnique({ where: { numero } });
    if (!c) throw new HttpError(404, "Carte inconnue.");
    const valide = c.statut === "ACTIVE" && c.expireLe >= new Date();
    res.json({ numero: c.numero, statut: c.statut, valide, expireLe: c.expireLe, titulaireType: c.titulaireType, titulaireNom: c.titulaireNom, entite: await entiteCarte(c) });
  }),
);

/** Badgeage (entrée, sortie) ou présentation de la carte chez un partenaire ; refusé si la carte n'est pas valide. */
membresRouter.post(
  "/epass/badger",
  requireRole("ADMIN", "PARTENAIRE", "ORGANISATION"),
  ah(async (req, res) => {
    const b = z.object({ numero: numeroCarte, sens: z.enum(["ENTREE", "SORTIE", "CONTROLE"]).default("CONTROLE") }).parse(req.body);
    const c = await prisma.carteEpass.findUnique({ where: { numero: b.numero } });
    if (!c) throw new HttpError(404, "Carte inconnue.");
    if (c.statut !== "ACTIVE") throw new HttpError(409, `Carte ${c.statut === "SUSPENDUE" ? "suspendue" : c.statut === "PERDUE" ? "déclarée perdue" : "remplacée"} : passage refusé.`);
    if (c.expireLe < new Date()) throw new HttpError(409, "Carte expirée : passage refusé.");
    const p = await prisma.passageBadge.create({ data: { carteId: c.id, titulaireType: c.titulaireType, titulaireId: c.titulaireId, titulaireNom: c.titulaireNom, sens: b.sens, ...(await lieuDe(req)) } });
    res.status(201).json({ ...p, entite: await entiteCarte(c) });
  }),
);

/** Passages : d'un titulaire (sa coopérative ou son employeur), ou au lieu de l'utilisateur pour un jour (?jour=AAAA-MM-JJ). */
membresRouter.get(
  "/epass/passages",
  ah(async (req, res) => {
    const titulaireId = typeof req.query.titulaireId === "string" ? req.query.titulaireId : "";
    const p = Math.max(1, Number(req.query.page) || 1);
    const taille = Math.min(100, Math.max(5, Number(req.query.taille) || 30));
    let where: Prisma.PassageBadgeWhereInput;
    if (titulaireId) {
      const carte = await prisma.carteEpass.findFirst({ where: { titulaireId, ...(await cartesWhere(req)) }, select: { id: true } });
      if (!carte) throw new HttpError(404, "Titulaire introuvable.");
      where = { titulaireId };
    } else {
      const l = await lieuDe(req);
      if (req.user!.role !== "ADMIN" && !l.lieuPartenaireId && !l.lieuOrganisationId) throw new HttpError(403, "Accès refusé.");
      const jour = typeof req.query.jour === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.jour) ? new Date(`${req.query.jour}T00:00:00Z`) : today();
      where = { createdAt: { gte: jour, lt: new Date(jour.getTime() + 86400000) }, ...(l.lieuPartenaireId ? { lieuPartenaireId: l.lieuPartenaireId } : l.lieuOrganisationId ? { lieuOrganisationId: l.lieuOrganisationId } : {}) };
    }
    const [total, lignes] = await Promise.all([prisma.passageBadge.count({ where }), prisma.passageBadge.findMany({ where, orderBy: { createdAt: "desc" }, skip: (p - 1) * taille, take: taille })]);
    res.json({ total, page: p, taille, lignes });
  }),
);

/* ================================================================== */
/* Membres : liste, fiche, création, modification                       */
/* ================================================================== */

async function cartesDe(ids: string[]) {
  const cartes = await prisma.carteEpass.findMany({ where: { titulaireId: { in: ids }, statut: { in: ["ACTIVE", "SUSPENDUE"] } } });
  return new Map(cartes.map((c) => [c.titulaireId, { id: c.id, numero: c.numero, statut: c.statut, expireLe: c.expireLe }]));
}

async function docsAlertes(titulaire: Titulaire, ids: string[]) {
  const types = await prisma.typeDocument.findMany({ where: { cible: titulaire, obligatoire: true }, select: { id: true } });
  const docs = await prisma.membreDocument.findMany({ where: { titulaireType: titulaire, titulaireId: { in: ids } }, orderBy: { version: "desc" } });
  const out = new Map<string, number>();
  for (const id of ids) {
    let n = 0;
    for (const t of types) {
      const d = docs.find((x) => x.titulaireId === id && x.typeDocumentId === t.id);
      if (etatDoc(d?.dateValidite ?? (d ? new Date(8.64e15) : null)) !== "OK") n++;
    }
    out.set(id, n);
  }
  return out;
}

membresRouter.get(
  "/membres/:type",
  ah(async (req, res) => {
    const { titulaire } = typeDe(req);
    const scope = titulaire === "PERSONNEL" ? {} : coopScope(req);
    const s = typeof req.query.search === "string" && req.query.search.trim() ? req.query.search.trim() : undefined;
    const f = typeof req.query.fonction === "string" && req.query.fonction ? req.query.fonction : undefined;
    // Une valeur inconnue de query ne doit jamais parvenir à Prisma comme enum.
    const fChauffeur = titulaire === "CHAUFFEUR" && f ? fonctionChauffeurSchema.parse(f) : undefined;
    const fPersonnel = titulaire === "PERSONNEL" && f ? fonctionPersonnelSchema.parse(f) : undefined;
    const since = new Date(today().getTime() - 30 * 86400000);
    let items: { id: string; nom: string; prenom: string | null; fonction: string; telephone: string | null; photo: string | null; statut: string; actif: boolean; resume: string; indicateur: number; indicateurLibelle: string; lieu: string | null; equipe?: string | null; matricule?: string | null }[];
    if (titulaire === "PROPRIETAIRE") {
      if (isParseAuthConfigured()) {
        const rows = (await findAllParse<ParseChauffeur>("CppProprietaire", scope))
          .filter((p) => !s || [p.nom, p.email, p.telephone, p.cin].some((v) => typeof v === "string" && v.toLocaleLowerCase().includes(s.toLocaleLowerCase())))
          .sort((a, b) => String(a.nom ?? "").localeCompare(String(b.nom ?? "")));
        const vehicules = await findAllParse<ParseChauffeur>("CppTransportVehicule");
        const pointerId = (value: unknown) => value && typeof value === "object" ? String((value as { objectId?: unknown }).objectId ?? "") : String(value ?? "");
        const parProprietaire = new Map<string, string[]>();
        for (const v of vehicules) {
          const proprietaireId = pointerId(v.proprietaireId ?? v.proprietaire);
          if (proprietaireId) parProprietaire.set(proprietaireId, [...(parProprietaire.get(proprietaireId) ?? []), String(v.numero ?? "")]);
        }
        items = rows.map((p) => { const vs = parProprietaire.get(p.objectId) ?? []; return { id: p.objectId, nom: String(p.nom ?? ""), prenom: null, fonction: "PROPRIETAIRE", telephone: typeof p.telephone === "string" ? p.telephone : null, photo: typeof p.photoUrl === "string" ? p.photoUrl : null, statut: p.statut === "REJETE" ? "REJETE" : p.statut === "EN_ATTENTE" ? "EN_ATTENTE" : "APPROUVE", actif: p.statut !== "REJETE", resume: vs.filter(Boolean).join(", ") || "Aucun véhicule", indicateur: 0, indicateurLibelle: "départs de ses véhicules (30 j)", lieu: null }; });
        return res.json(items.map((i) => ({ ...i, epass: null, documentsAlertes: 0 })));
      } else {
      const rows = await prisma.proprietaire.findMany({
        where: { ...scope, ...(s ? { OR: [{ nom: { contains: s, mode: "insensitive" } }, { cin: { contains: s } }, { telephone: { contains: s } }] } : {}) },
        include: { vehicules: { select: { numero: true, _count: { select: { departures: { where: { date: { gte: since, lt: today() }, statut: { not: "ANNULE" } } } } } } } },
        orderBy: { nom: "asc" },
      });
      items = rows.map((p) => ({ id: p.id, nom: p.nom, prenom: null, fonction: "PROPRIETAIRE", telephone: p.telephone, photo: p.photoUrl, statut: p.statut, actif: p.statut !== "REJETE", resume: p.vehicules.map((v) => v.numero).join(", ") || "Aucun véhicule", indicateur: p.vehicules.reduce((t, v) => t + v._count.departures, 0), indicateurLibelle: "départs de ses véhicules (30 j)", lieu: null }));
      }
    } else if (titulaire === "CHAUFFEUR") {
      if (isParseAuthConfigured()) {
        const rows = (await findAllParse<ParseChauffeur>("CppChauffeur", scope))
          .filter((c) => !fChauffeur || c.fonction === fChauffeur)
          .filter((c) => !s || [c.nom, c.prenom, c.numeroPermis].some((v) => typeof v === "string" && v.toLocaleLowerCase().includes(s.toLocaleLowerCase())))
          .sort((a, b) => String(a.nom ?? "").localeCompare(String(b.nom ?? "")) || String(a.prenom ?? "").localeCompare(String(b.prenom ?? "")));
        items = rows.map((c) => ({ id: c.objectId, nom: String(c.nom ?? ""), prenom: typeof c.prenom === "string" ? c.prenom : null, fonction: c.fonction === "RECEVEUR" ? "RECEVEUR" : "CHAUFFEUR", telephone: typeof c.telephone === "string" ? c.telephone : null, photo: typeof c.photo === "string" ? c.photo : null, statut: c.statut === "INACTIF" ? "INACTIF" : "ACTIF", actif: c.statut !== "INACTIF", resume: "Sans véhicule attitré", indicateur: 0, indicateurLibelle: "départs (30 j)", lieu: null }));
      } else {
      const rows = await prisma.chauffeur.findMany({
        where: { ...scope, ...(fChauffeur ? { fonction: fChauffeur } : {}), ...(s ? { OR: [{ nom: { contains: s, mode: "insensitive" } }, { prenom: { contains: s, mode: "insensitive" } }, { numeroPermis: { contains: s, mode: "insensitive" } }] } : {}) },
        include: { equipes: { include: { vehicule: { select: { numero: true } } } }, _count: { select: { departures: { where: { date: { gte: since, lt: today() }, statut: { not: "ANNULE" } } } } } },
        orderBy: [{ nom: "asc" }, { prenom: "asc" }],
      });
      items = rows.map((c) => ({ id: c.id, nom: c.nom, prenom: c.prenom, fonction: c.fonction, telephone: c.telephone, photo: c.photo, statut: c.statut, actif: c.statut === "ACTIF", resume: c.equipes.map((e) => e.vehicule.numero).join(", ") || "Sans véhicule attitré", indicateur: c._count.departures, indicateurLibelle: "départs (30 j)", lieu: null }));
      }
    } else if (titulaire === "PERSONNEL") {
      const rows = await prisma.personnel.findMany({
        where: { ...(await perimetrePersonnel(req)), ...(fPersonnel ? { fonction: fPersonnel } : {}), ...(s ? { OR: [{ nom: { contains: s, mode: "insensitive" } }, { prenom: { contains: s, mode: "insensitive" } }, { matricule: { contains: s, mode: "insensitive" } }, { fonction: { contains: s, mode: "insensitive" } }] } : {}) },
        include: { pointVente: { select: { nom: true } } },
        orderBy: [{ equipe: "asc" }, { nom: "asc" }],
      });
      items = rows.map((m) => ({ id: m.id, nom: m.nom, prenom: m.prenom, fonction: m.fonction, telephone: m.telephone, photo: m.photo, statut: m.actif ? "ACTIF" : "INACTIF", actif: m.actif, resume: [m.equipe ?? "Sans équipe", m.matricule, m.pointVente?.nom].filter(Boolean).join(" · "), indicateur: m.dateEntree ? Math.floor((Date.now() - m.dateEntree.getTime()) / (365.25 * 86400000) * 10) / 10 : 0, indicateurLibelle: "an(s) d'ancienneté", lieu: m.pointVente?.nom ?? null, equipe: m.equipe, matricule: m.matricule }));
    } else {
      if (isParseAuthConfigured()) {
        const rows = (await findAllParse<ParseChauffeur>("CppMembreBureau", scope))
          .filter((m) => !f || m.fonction === f)
          .filter((m) => !s || [m.nom, m.prenom].some((v) => typeof v === "string" && v.toLocaleLowerCase().includes(s.toLocaleLowerCase())))
          .sort((a, b) => String(a.fonction ?? "").localeCompare(String(b.fonction ?? "")) || String(a.nom ?? "").localeCompare(String(b.nom ?? "")));
        items = rows.map((m) => ({ id: m.objectId, nom: String(m.nom ?? ""), prenom: typeof m.prenom === "string" ? m.prenom : null, fonction: String(m.fonction ?? "AUTRE"), telephone: typeof m.telephone === "string" ? m.telephone : null, photo: typeof m.photo === "string" ? m.photo : null, statut: m.actif === false ? "INACTIF" : "ACTIF", actif: m.actif !== false, resume: "Lieu de travail non renseigné", indicateur: 0, indicateurLibelle: "an(s) d'ancienneté", lieu: null }));
      } else {
      const rows = await prisma.membreBureau.findMany({
        where: { ...scope, ...(f ? { fonction: f as never } : {}), ...(s ? { OR: [{ nom: { contains: s, mode: "insensitive" } }, { prenom: { contains: s, mode: "insensitive" } }] } : {}) },
        include: { lieuTravail: { select: { nom: true } } },
        orderBy: [{ fonction: "asc" }, { nom: "asc" }],
      });
      items = rows.map((m) => ({ id: m.id, nom: m.nom, prenom: m.prenom, fonction: m.fonction, telephone: m.telephone, photo: m.photo, statut: m.actif ? "ACTIF" : "INACTIF", actif: m.actif, resume: m.lieuTravail?.nom ?? "Lieu de travail non renseigné", indicateur: m.dateEntree ? Math.floor((Date.now() - m.dateEntree.getTime()) / (365.25 * 86400000) * 10) / 10 : 0, indicateurLibelle: "an(s) d'ancienneté", lieu: m.lieuTravail?.nom ?? null }));
      }
    }
    // En mode Parse, la liste ne doit pas retomber sur les tables Prisma
    // historiques pour compléter les lignes.
    if (isParseAuthConfigured() && titulaire !== "PERSONNEL") {
      return res.json(items.map((i) => ({ ...i, epass: null, documentsAlertes: 0 })));
    }
    const ids = items.map((i) => i.id);
    const [cartes, alertes] = await Promise.all([cartesDe(ids), docsAlertes(titulaire, ids)]);
    res.json(items.map((i) => ({ ...i, epass: cartes.get(i.id) ?? null, documentsAlertes: alertes.get(i.id) ?? 0 })));
  }),
);

membresRouter.get(
  "/membres/:type/:id",
  ah(async (req, res) => {
    const { titulaire, m } = await trouver(req);
    if (isParseAuthConfigured() && titulaire !== "PERSONNEL") {
      let lieu: unknown = null;
      if (titulaire === "MEMBRE") {
        const raw = (m as ParseObject & Record<string, any>).lieuTravail;
        const id = raw && typeof raw === "object" ? String(raw.objectId ?? "") : String((m as any).lieuTravailId ?? "");
        let nom = raw && typeof raw === "object" ? String(raw.nom ?? raw.name ?? "") : String((m as any).lieuTravailNom ?? (m as any).lieuNom ?? "");
        if (id && !nom) nom = String((await findAllParse<ParseObject & Record<string, any>>("CppBusArret", { objectId: id }))[0]?.nom ?? "");
        lieu = id || nom ? { id, nom, lat: 0, lng: 0, adresse: null, city: { name: "" } } : null;
      }
      return res.json({
        titulaire,
        ...m,
        dateEntree: parseDateValue((m as any).dateEntree),
        dateEmbauche: parseDateValue((m as any).dateEmbauche),
        cartes: [],
        services: [],
        rattachement: titulaire === "CHAUFFEUR" || titulaire === "PROPRIETAIRE" ? { vehicules: [] } : { lieu },
      });
    }
    const [cartes, services] = await Promise.all([
      prisma.carteEpass.findMany({ where: { titulaireType: titulaire, titulaireId: m.id }, orderBy: { emiseLe: "desc" } }),
      titulaire === "PERSONNEL" ? Promise.resolve([]) : prisma.membreService.findMany({ where: { cible: titulaire, refId: m.id }, include: { operation: { select: { libelle: true } }, adhesion: { select: { partenaire: { select: { id: true, nom: true, couleur: true } } } } }, orderBy: { depuis: "desc" } }),
    ]);
    let rattachement: unknown = null;
    if (titulaire === "PROPRIETAIRE") rattachement = { vehicules: await prisma.vehicule.findMany({ where: { proprietaireId: m.id }, select: { id: true, numero: true, statut: true, placeMax: true, modele: { select: { name: true } } }, orderBy: { numero: "asc" } }) };
    if (titulaire === "CHAUFFEUR") rattachement = { vehicules: (await prisma.vehiculeEquipe.findMany({ where: { chauffeurId: m.id }, include: { vehicule: { select: { id: true, numero: true, statut: true, placeMax: true, modele: { select: { name: true } } } } } })).map((e) => ({ ...e.vehicule, role: e.role, depuis: e.depuis })) };
    if (titulaire === "PERSONNEL") {
      const p = m as unknown as { pointVenteId: string | null; partenaireId: string | null; organisationId: string | null };
      const [pointVente, employeur, affectations] = await Promise.all([
        p.pointVenteId ? prisma.pointVente.findUnique({ where: { id: p.pointVenteId }, select: { id: true, nom: true, adresse: true, ville: true, lat: true, lng: true } }) : null,
        p.partenaireId ? prisma.partenaire.findUnique({ where: { id: p.partenaireId }, select: { nom: true } }).then((x) => x?.nom ?? null) : p.organisationId ? prisma.organisation.findUnique({ where: { id: p.organisationId }, select: { nom: true } }).then((x) => x?.nom ?? null) : null,
        prisma.affectationEquipe.findMany({ where: { titulaireType: "PERSONNEL", titulaireId: m.id, tache: { date: { gte: today() } } }, include: { tache: { select: { date: true, debut: true, fin: true, libelle: true, lieu: true, modele: { select: { nom: true, couleur: true } } } } }, orderBy: { tache: { date: "asc" } }, take: 15 }),
      ]);
      rattachement = { pointVente, employeur, taches: affectations.map((a) => a.tache) };
    }
    if (titulaire === "MEMBRE") {
      const lieuId = (m as { lieuTravailId: string | null }).lieuTravailId;
      rattachement = { lieu: lieuId ? await prisma.arret.findUnique({ where: { id: lieuId }, include: { city: { select: { name: true } } } }) : null };
    }
    res.json({ titulaire, ...m, cartes, services: services.map((x) => ({ id: x.id, libelle: x.operation.libelle, partenaire: x.adhesion.partenaire, actif: x.actif, depuis: x.depuis, jusquA: x.jusquA })), rattachement });
  }),
);

const proprietaireSchema = z.object({ nom: z.string().trim().min(2).max(100), email: z.string().trim().email("Email invalide.").nullable().optional().or(z.literal("").transform(() => null)), telephone: optStr(30), cin: optStr(30), adresse: optStr(200), statut: z.enum(["EN_ATTENTE", "APPROUVE", "REJETE"]).optional(), ...paiementSchema });
const chauffeurSchema = z.object({
  nom: z.string().trim().min(1).max(60).toUpperCase(), prenom: optStr(60), telephone: optStr(30), fonction: z.enum(["CHAUFFEUR", "RECEVEUR"]).default("CHAUFFEUR"),
  categoriePermis: optStr(10), numeroPermis: optStr(40), cin: optStr(30), adresse: optStr(200), dateEmbauche: z.coerce.date().nullable().optional(), statut: z.enum(["ACTIF", "INACTIF"]).optional(), ...paiementSchema,
});
const bureauSchema = z.object({
  nom: z.string().trim().min(1).max(60).toUpperCase(), prenom: optStr(60), fonction: z.enum(["GUICHETIER", "ADMIN_COOP", "BAGAGISTE", "REVENDEUR_PANERA", "AUTRE"]),
  telephone: optStr(30), email: z.string().trim().email("Email invalide.").nullable().optional().or(z.literal("").transform(() => null)), cin: optStr(30), adresse: optStr(200),
  lieuTravailId: z.string().nullable().optional(), dateEntree: z.coerce.date().nullable().optional(), actif: z.boolean().optional(), ...paiementSchema,
});

const FONCTIONS_PERSONNEL = ["DIRECTION", "ADMINISTRATION", "CAISSE", "GUICHET", "ACCUEIL", "LOGISTIQUE", "MAINTENANCE", "PARKING", "SECURITE", "NETTOYAGE", "BAGAGES", "REGULATION", "CONTROLE", "INFORMATIQUE", "COMMUNICATION", "COMPTABILITE", "RESSOURCES_HUMAINES", "AUTRE"] as const;
const fonctionPersonnelSchema = z.string().trim().min(2).max(60).transform((value) => {
  const key = value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[’'_-]+/g, " ").replace(/\s+/g, " ").trim();
  const aliases: Record<string, (typeof FONCTIONS_PERSONNEL)[number]> = {
    DIRECTEUR: "DIRECTION", ADMIN: "ADMINISTRATION", ADMINISTRATIF: "ADMINISTRATION", CAISSIER: "CAISSE", CAISSIERE: "CAISSE",
    "AGENT DE CAISSE": "CAISSE", "AGENT DE MAINTENANCE": "MAINTENANCE", MAINTENANCIEN: "MAINTENANCE", "AGENT PARKING": "PARKING",
    "AGENT DE PARKING": "PARKING", "AGENT DE SECURITE": "SECURITE", SECURITE: "SECURITE", "AGENT LOGISTIQUE": "LOGISTIQUE",
    "AGENT D ACCUEIL": "ACCUEIL", "AGENT ACCUEIL": "ACCUEIL", BAGAGISTE: "BAGAGES", REGULATEUR: "REGULATION", CONTROLEUR: "CONTROLE",
    RH: "RESSOURCES_HUMAINES", "RESSOURCES HUMAINES": "RESSOURCES_HUMAINES",
  };
  const canonical = aliases[key] ?? ((FONCTIONS_PERSONNEL as readonly string[]).includes(key) ? key as (typeof FONCTIONS_PERSONNEL)[number] : "AUTRE");
  return canonical;
});

const personnelSchema = z.object({
  nom: z.string().trim().min(1).max(60).toUpperCase(), prenom: optStr(60), fonction: fonctionPersonnelSchema, equipe: optStr(60), matricule: optStr(30),
  telephone: optStr(30), email: z.string().trim().email("Email invalide.").nullable().optional().or(z.literal("").transform(() => null)), cin: optStr(30), adresse: optStr(200),
  dateNaissance: z.coerce.date().nullable().optional(), dateEntree: z.coerce.date().nullable().optional(), typeContrat: optStr(40), contactUrgence: optStr(120), note: optStr(500),
  pointVenteId: z.string().nullable().optional().transform((v) => (v === undefined ? undefined : v || null)), actif: z.boolean().optional(),
});

async function checkPointVente(employeur: { partenaireId?: string | null }, id?: string | null) {
  if (id && !(await prisma.pointVente.findFirst({ where: { id, partenaireId: employeur.partenaireId ?? "__aucun__" } }))) throw new HttpError(400, "Point de vente introuvable.");
}

/** Écriture : coopérative (ses membres), partenaire ou organisation (son personnel), super admin. */
const ecrire = requireRole("ADMIN", "COOPERATIVE", "PARTENAIRE", "ORGANISATION");
function verifierEcriture(req: Request, titulaire: Titulaire) {
  const r = req.user!.role;
  if ((r === "PARTENAIRE" || r === "ORGANISATION") && titulaire !== "PERSONNEL") throw new HttpError(403, "Accès refusé.");
  if (r === "COOPERATIVE" && titulaire === "PERSONNEL") throw new HttpError(403, "Le personnel est propre aux partenaires et aux organisations.");
}

async function checkLieu(id?: string | null) {
  if (id && !(await prisma.arret.findUnique({ where: { id } }))) throw new HttpError(400, "Lieu de travail introuvable.");
}

membresRouter.post(
  "/membres/:type",
  ecrire,
  ah(async (req, res) => {
    const { titulaire } = typeDe(req);
    verifierEcriture(req, titulaire);
    if (titulaire === "PERSONNEL") {
      const employeur = await perimetrePersonnel(req, true);
      const d = personnelSchema.parse(req.body);
      await checkPointVente(employeur, d.pointVenteId);
      return res.status(201).json(await prisma.personnel.create({ data: { ...d, partenaireId: employeur.partenaireId ?? null, organisationId: employeur.organisationId ?? null } }));
    }
    const cooperativeId = coopForWrite(req, req.body?.cooperativeId);
    verifierPaiement(req.body ?? {});
    if (titulaire === "PROPRIETAIRE") {
      const data = { ...proprietaireSchema.parse(req.body), cooperativeId };
      if (isParseAuthConfigured()) {
        const created = await createParse<ParseObject>("CppProprietaire", data);
        return res.status(201).json({ ...created, id: created.objectId });
      }
      return res.status(201).json(await prisma.proprietaire.create({ data }));
    }
    if (titulaire === "CHAUFFEUR") {
      const data = { ...chauffeurSchema.parse(req.body), cooperativeId };
      if (isParseAuthConfigured()) {
        const created = await createParse<ParseObject>("CppChauffeur", data);
        return res.status(201).json({ ...created, id: created.objectId });
      }
      return res.status(201).json(await prisma.chauffeur.create({ data }));
    }
    const b = bureauSchema.parse(req.body);
    if (isParseAuthConfigured()) {
      const created = await createParse<ParseObject>("CppMembreBureau", { ...b, cooperativeId });
      return res.status(201).json({ ...created, id: created.objectId });
    }
    await checkLieu(b.lieuTravailId);
    res.status(201).json(await prisma.membreBureau.create({ data: { ...b, cooperativeId } }));
  }),
);

membresRouter.put(
  "/membres/:type/:id",
  ecrire,
  ah(async (req, res) => {
    const { titulaire, m } = await trouver(req);
    verifierEcriture(req, titulaire);
    if (titulaire === "PERSONNEL") {
      const d = personnelSchema.partial().parse(req.body);
      await checkPointVente(m as unknown as { partenaireId: string | null }, d.pointVenteId);
      return res.json(await prisma.personnel.update({ where: { id: m.id }, data: d }));
    }
    verifierPaiement(req.body ?? {});
    if (titulaire === "PROPRIETAIRE") {
      const data = proprietaireSchema.partial().parse(req.body);
      if (isParseAuthConfigured()) {
        const updated = await updateParse<ParseObject>("CppProprietaire", m.id, data);
        return res.json({ ...updated, id: updated.objectId });
      }
      return res.json(await prisma.proprietaire.update({ where: { id: m.id }, data }));
    }
    if (titulaire === "CHAUFFEUR") {
      const data = chauffeurSchema.partial().parse(req.body);
      if (isParseAuthConfigured()) {
        const updated = await updateParse<ParseObject>("CppChauffeur", m.id, data);
        return res.json({ ...updated, id: updated.objectId });
      }
      return res.json(await prisma.chauffeur.update({ where: { id: m.id }, data }));
    }
    const b = bureauSchema.partial().parse(req.body);
    if (isParseAuthConfigured()) {
      const updated = await updateParse<ParseObject>("CppMembreBureau", m.id, b);
      return res.json({ ...updated, id: updated.objectId });
    }
    await checkLieu(b.lieuTravailId);
    res.json(await prisma.membreBureau.update({ where: { id: m.id }, data: b }));
  }),
);

membresRouter.post(
  "/membres/:type/:id/photo",
  ecrire,
  upload.single("fichier"),
  ah(async (req, res) => {
    try {
      const { titulaire, m } = await trouver(req);
      verifierEcriture(req, titulaire);
      if (!req.file?.mimetype.startsWith("image/")) throw new HttpError(400, "La photo doit être une image (JPEG, PNG ou WebP).");
      const name = req.file.filename;
      let ancienne: string | null = null;
      if (titulaire === "PROPRIETAIRE") {
        ancienne = (m as { photoUrl: string | null }).photoUrl;
        await prisma.proprietaire.update({ where: { id: m.id }, data: { photoUrl: name } });
      } else if (titulaire === "CHAUFFEUR") {
        ancienne = (m as { photo: string | null }).photo;
        await prisma.chauffeur.update({ where: { id: m.id }, data: { photo: name } });
      } else if (titulaire === "PERSONNEL") {
        ancienne = (m as { photo: string | null }).photo;
        await prisma.personnel.update({ where: { id: m.id }, data: { photo: name } });
      } else {
        ancienne = (m as { photo: string | null }).photo;
        await prisma.membreBureau.update({ where: { id: m.id }, data: { photo: name } });
      }
      await dropFile(ancienne);
      res.json({ photo: name });
    } catch (e) {
      await dropFile(req.file?.filename);
      throw e;
    }
  }),
);

/** Photos et documents des membres : réservés à la coopérative (et à l'admin). */
membresRouter.get(
  "/membres-fichiers/:name",
  ah(async (req, res) => {
    const name = String(req.params.name);
    if (!SAFE_NAME.test(name)) throw new HttpError(404, "Fichier introuvable.");
    const r = req.user!.role;
    if (r === "PARTENAIRE" || r === "ORGANISATION" || (r === "ADMIN" && !req.query.cooperativeId)) {
      const employeur = r === "ADMIN" ? {} : await perimetrePersonnel(req);
      const okPersonnel =
        (await prisma.membreDocument.findFirst({ where: { fichier: name, titulaireType: "PERSONNEL", ...employeur }, select: { id: true } })) ||
        (await prisma.personnel.findFirst({ where: { photo: name, ...employeur }, select: { id: true } }));
      if (okPersonnel) {
        res.setHeader("Cache-Control", "private, max-age=3600");
        res.setHeader("X-Content-Type-Options", "nosniff");
        return res.sendFile(name, { root: UPLOAD_DIR });
      }
      if (r !== "ADMIN") throw new HttpError(404, "Fichier introuvable.");
    }
    const scope = coopScope(req);
    if (isParseAuthConfigured()) {
      const docs = await findAllParse<ParseObject & Record<string, any>>("CppMembreDocument", { fichier: name });
      const cooperativeId = req.user?.cooperativeId;
      const role = String(r);
      const personnelAutorise = docs.some((d) => d.titulaireType === "PERSONNEL" && (role === "ADMIN" || (role === "PARTENAIRE" && d.partenaireId === req.user?.partenaireId) || (role === "ORGANISATION" && d.organisationId === req.user?.organisationId)));
      const coopAutorise = Boolean(cooperativeId) && docs.some((d) => d.titulaireType !== "PERSONNEL" && d.cooperativeId === cooperativeId);
      if (personnelAutorise || coopAutorise || (r === "ADMIN" && req.query.cooperativeId)) {
        res.setHeader("Cache-Control", "private, max-age=3600");
        res.setHeader("X-Content-Type-Options", "nosniff");
        return res.sendFile(name, { root: UPLOAD_DIR });
      }
    }
    const ok =
      (await prisma.membreDocument.findFirst({ where: { fichier: name, ...scope }, select: { id: true } })) ||
      (await prisma.proprietaire.findFirst({ where: { photoUrl: name, ...scope }, select: { id: true } })) ||
      (await prisma.chauffeur.findFirst({ where: { photo: name, ...scope }, select: { id: true } })) ||
      (await prisma.membreBureau.findFirst({ where: { photo: name, ...scope }, select: { id: true } }));
    if (!ok) throw new HttpError(404, "Fichier introuvable.");
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.sendFile(name, { root: UPLOAD_DIR });
  }),
);

/* ================================================================== */
/* Documents, planning, statistiques                                    */
/* ================================================================== */

membresRouter.get(
  "/membres/:type/:id/documents",
  ah(async (req, res) => {
    const { titulaire, m } = await trouver(req);
    if (isParseAuthConfigured()) {
      type ParseTypeDocument = ParseObject & Record<string, any>;
      const [types, docs] = await Promise.all([
        findAllParse<ParseTypeDocument>("CppTypeDocument", { cible: titulaire }),
        findAllParse<ParseTypeDocument>("CppMembreDocument", { titulaireType: titulaire, titulaireId: m.id }),
      ]);
      const sortedTypes = types.sort((a, b) => Number(b.obligatoire === true) - Number(a.obligatoire === true) || String(a.libelle ?? "").localeCompare(String(b.libelle ?? "")));
      const sortedDocs = docs.sort((a, b) => String(b.version ?? 0).localeCompare(String(a.version ?? 0), undefined, { numeric: true }) || String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")));
      const dateValue = (value: unknown) => value && typeof value === "object" && "iso" in value ? String((value as { iso?: unknown }).iso ?? "") : value ?? null;
      const toDoc = (d: ParseTypeDocument) => ({ ...d, id: d.objectId, dateValidite: dateValue(d.dateValidite), createdAt: dateValue(d.createdAt) });
      return res.json({
        attendus: sortedTypes.map((t) => {
          const versions = sortedDocs.filter((d) => d.typeDocumentId === t.objectId);
          const cur = versions[0];
          return { type: { ...t, id: t.objectId }, courant: cur ? toDoc(cur) : null, etat: cur ? (cur.dateValidite ? etatDoc(new Date(String(dateValue(cur.dateValidite)))) : "OK") : "MANQUANT", versions: versions.map(toDoc) };
        }),
        autres: sortedDocs.filter((d) => !d.typeDocumentId || !sortedTypes.some((t) => t.objectId === d.typeDocumentId)).map(toDoc),
      });
    }
    const [types, docs] = await Promise.all([
      prisma.typeDocument.findMany({ where: { cible: titulaire }, orderBy: [{ obligatoire: "desc" }, { libelle: "asc" }] }),
      prisma.membreDocument.findMany({ where: { titulaireType: titulaire, titulaireId: m.id }, orderBy: [{ libelle: "asc" }, { version: "desc" }] }),
    ]);
    res.json({
      attendus: types.map((t) => {
        const versions = docs.filter((d) => d.typeDocumentId === t.id);
        const cur = versions[0];
        return { type: t, courant: cur ?? null, etat: cur ? (cur.dateValidite ? etatDoc(cur.dateValidite) : "OK") : "MANQUANT", versions };
      }),
      autres: docs.filter((d) => !d.typeDocumentId || !types.some((t) => t.id === d.typeDocumentId)),
    });
  }),
);

membresRouter.post(
  "/membres/:type/:id/documents",
  ecrire,
  upload.single("fichier"),
  ah(async (req, res) => {
    try {
      const { titulaire, m } = await trouver(req);
      verifierEcriture(req, titulaire);
      const b = z.object({ typeDocumentId: optStr(40), libelle: optStr(100), numero: optStr(60), dateValidite: z.coerce.date().nullable().optional() }).parse(Object.fromEntries(Object.entries(req.body ?? {}).filter(([, v]) => v !== "")));
      if (isParseAuthConfigured()) {
        type ParseTypeDocument = ParseObject & Record<string, any>;
        const types = await findAllParse<ParseTypeDocument>("CppTypeDocument", { cible: titulaire });
        const type = b.typeDocumentId ? types.find((x) => x.objectId === b.typeDocumentId) : null;
        let libelle = b.libelle ?? null;
        if (b.typeDocumentId) {
          if (!type) throw new HttpError(400, "Ce type de document ne concerne pas ce membre.");
          libelle = String(type.libelle ?? "");
          if (type.dureeValiditeMois && !b.dateValidite) throw new HttpError(400, "Indiquez la date de fin de validité.");
        }
        if (!libelle) throw new HttpError(400, "Choisissez le type de document ou indiquez son nom.");
        const existing = await findAllParse<ParseTypeDocument>("CppMembreDocument", { titulaireType: titulaire, titulaireId: m.id, ...(b.typeDocumentId ? { typeDocumentId: b.typeDocumentId } : { libelle }) });
        const version = Math.max(0, ...existing.map((x) => Number(x.version) || 0)) + 1;
        const created = await createParse<ParseTypeDocument>("CppMembreDocument", {
          cooperativeId: m.cooperativeId,
          ...employeurDe(m),
          titulaireType: titulaire,
          titulaireId: m.id,
          typeDocumentId: b.typeDocumentId ?? null,
          libelle,
          version,
          numero: b.numero ?? null,
          dateValidite: b.dateValidite ?? null,
          fichier: req.file?.filename ?? null,
          auteurNom: await auteur(req),
        });
        return res.status(201).json({ ...created, id: created.objectId });
      }
      let libelle = b.libelle ?? null;
      if (b.typeDocumentId) {
        const t = await prisma.typeDocument.findUnique({ where: { id: b.typeDocumentId } });
        if (!t || t.cible !== titulaire) throw new HttpError(400, "Ce type de document ne concerne pas ce membre.");
        libelle = t.libelle;
        if (t.dureeValiditeMois && !b.dateValidite) throw new HttpError(400, "Indiquez la date de fin de validité.");
      }
      if (!libelle) throw new HttpError(400, "Choisissez le type de document ou indiquez son nom.");
      const last = await prisma.membreDocument.aggregate({ where: { titulaireType: titulaire, titulaireId: m.id, ...(b.typeDocumentId ? { typeDocumentId: b.typeDocumentId } : { libelle }) }, _max: { version: true } });
      res.status(201).json(
        await prisma.membreDocument.create({
          data: { cooperativeId: m.cooperativeId, ...employeurDe(m), titulaireType: titulaire, titulaireId: m.id, typeDocumentId: b.typeDocumentId ?? null, libelle, version: (last._max.version ?? 0) + 1, numero: b.numero ?? null, dateValidite: b.dateValidite ?? null, fichier: req.file?.filename ?? null, auteurNom: await auteur(req) },
        }),
      );
    } catch (e) {
      await dropFile(req.file?.filename);
      throw e;
    }
  }),
);

/** Partenaire ou organisation employeur (personnel) ; vide pour un membre de coopérative. */
const employeurDe = (m: object) => {
  const x = m as { partenaireId?: string | null; organisationId?: string | null; cooperativeId?: string | null };
  return x.cooperativeId ? {} : { partenaireId: x.partenaireId ?? null, organisationId: x.organisationId ?? null };
};

const departInclude = { ligne: { include: { origine: true, destination: true } }, vehicule: { select: { id: true, numero: true } }, chauffeur: { select: { nom: true, prenom: true } } } satisfies Prisma.PlanningDepartureInclude;

function departsWhere(titulaire: string, id: string): Prisma.PlanningDepartureWhereInput | null {
  // chauffeur : ses départs et ceux des véhicules dont il fait partie de l'équipe
  if (titulaire === "CHAUFFEUR") return { OR: [{ chauffeurId: id }, { vehicule: { equipe: { some: { chauffeurId: id } } } }] };
  if (titulaire === "PROPRIETAIRE") return { vehicule: { proprietaireId: id } };
  return null; // membre de bureau : pas de départs
}

membresRouter.get(
  "/membres/:type/:id/planning",
  ah(async (req, res) => {
    const { titulaire, m } = await trouver(req);
    if (isParseAuthConfigured() && titulaire !== "PERSONNEL") {
      return res.json({ applicable: true, items: [] });
    }
    const w = departsWhere(titulaire, m.id);
    if (!w) return res.json({ items: [], applicable: false });
    const mois = typeof req.query.mois === "string" && /^\d{4}-\d{2}$/.test(req.query.mois) ? req.query.mois : null;
    if (mois) {
      const [y, mo] = mois.split("-").map(Number);
      return res.json({
        applicable: true,
        items: await prisma.planningDeparture.findMany({
          where: { ...w, statut: { not: "ANNULE" }, date: { gte: new Date(Date.UTC(y, mo - 1, 1)), lt: new Date(Date.UTC(y, mo, 1)) } },
          include: departInclude,
          orderBy: [{ date: "asc" }, { heure: "asc" }],
        }),
      });
    }
    const avenir = req.query.periode !== "passe";
    res.json({
      applicable: true,
      items: await prisma.planningDeparture.findMany({
        where: { ...w, statut: { not: "ANNULE" }, date: avenir ? { gte: today() } : { lt: today() } },
        include: departInclude,
        orderBy: avenir ? [{ date: "asc" }, { heure: "asc" }] : [{ date: "desc" }, { heure: "desc" }],
        take: 60,
      }),
    });
  }),
);

/* Agenda : indisponibilités et rendez-vous ------------------------------------------------ */

membresRouter.get(
  "/membres/:type/:id/agenda",
  ah(async (req, res) => {
    const { titulaire, m } = await trouver(req);
    if (isParseAuthConfigured() && titulaire !== "PERSONNEL") {
      type ParseAgenda = ParseObject & Record<string, unknown>;
      const where: Record<string, unknown> = { titulaireType: titulaire, titulaireId: m.id };
      const mois = typeof req.query.mois === "string" && /^\d{4}-\d{2}$/.test(req.query.mois) ? req.query.mois : null;
      if (mois) where.mois = mois;
      const entries = await findAllParse<ParseAgenda>("CppMembreAgenda", where);
      return res.json(entries.map((x) => ({ ...x, id: x.objectId })));
    }
    const mois = typeof req.query.mois === "string" && /^\d{4}-\d{2}$/.test(req.query.mois) ? req.query.mois : null;
    let range: Prisma.MembreAgendaWhereInput = {};
    if (mois) {
      const [y, mo] = mois.split("-").map(Number);
      range = { debut: { lt: new Date(Date.UTC(y, mo, 1)) }, fin: { gte: new Date(Date.UTC(y, mo - 1, 1)) } };
    }
    res.json(await prisma.membreAgenda.findMany({ where: { titulaireType: titulaire, titulaireId: m.id, ...range }, include: { typeIndispo: { select: { libelle: true, couleur: true } } }, orderBy: { debut: "asc" } }));
  }),
);

const agendaSchema = z
  .object({
    type: z.enum(["INDISPONIBILITE", "RENDEZ_VOUS"]),
    typeIndispoId: z.string().nullable().optional(),
    titre: z.string().trim().min(2, "Indiquez un intitulé.").max(100),
    debut: z.coerce.date(),
    fin: z.coerce.date(),
    lieu: optStr(120),
    note: optStr(500),
  })
  .refine((a) => a.fin >= a.debut, { message: "La fin précède le début.", path: ["fin"] })
  .refine((a) => a.fin.getTime() - a.debut.getTime() <= 366 * 86400000, { message: "Durée maximale : un an.", path: ["fin"] });

membresRouter.post(
  "/membres/:type/:id/agenda",
  ecrire,
  ah(async (req, res) => {
    const { titulaire, m } = await trouver(req);
    verifierEcriture(req, titulaire);
    const a = agendaSchema.parse(req.body);
    const created = await prisma.membreAgenda.create({ data: { ...a, cooperativeId: m.cooperativeId, ...employeurDe(m), titulaireType: titulaire, titulaireId: m.id, auteurNom: await auteur(req) } });
    // départs déjà affectés au chauffeur pendant une indisponibilité : signalés
    let conflits: { id: string; date: Date; heure: string | null; destination: string }[] = [];
    if (a.type === "INDISPONIBILITE" && titulaire === "CHAUFFEUR") {
      const deps = await prisma.planningDeparture.findMany({
        where: { chauffeurId: m.id, statut: { not: "ANNULE" }, date: { gte: new Date(Date.UTC(a.debut.getUTCFullYear(), a.debut.getUTCMonth(), a.debut.getUTCDate())), lte: a.fin } },
        include: { ligne: { include: { destination: true } } },
      });
      conflits = deps.map((d) => ({ id: d.id, date: d.date, heure: d.heure, destination: d.ligne.destination.name }));
    }
    res.status(201).json({ ...created, conflits });
  }),
);

membresRouter.delete(
  "/membres/:type/:id/agenda/:agendaId",
  ecrire,
  ah(async (req, res) => {
    const { titulaire, m } = await trouver(req);
    verifierEcriture(req, titulaire);
    const a = await prisma.membreAgenda.findFirst({ where: { id: String(req.params.agendaId), titulaireType: titulaire, titulaireId: m.id } });
    if (!a) throw new HttpError(404, "Entrée d'agenda introuvable.");
    await prisma.membreAgenda.delete({ where: { id: a.id } });
    res.json({ ok: true });
  }),
);

membresRouter.get(
  "/membres/:type/:id/stats",
  ah(async (req, res) => {
    const { titulaire, m } = await trouver(req);
    if (isParseAuthConfigured() && titulaire !== "PERSONNEL") {
      const t = today();
      const from = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - 5, 1));
      const mois = Array.from({ length: 6 }, (_, i) => ({ mois: new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + i, 1)).toISOString().slice(0, 7), departs: 0 }));
      return res.json({ applicable: true, mois, totaux: { departs: 0, joursActifs: 0, vehicules: 0, placesOffertes: 0, km: 0, services: 0, documents: 0 } });
    }
    const w = departsWhere(titulaire, m.id);
    const t = today();
    const from = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - 5, 1));
    const mois = Array.from({ length: 6 }, (_, i) => ({ mois: new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + i, 1)).toISOString().slice(0, 7), departs: 0 }));
    const [services, docs] = await Promise.all([
      titulaire === "PERSONNEL" ? Promise.resolve(0) : prisma.membreService.count({ where: { cible: titulaire, refId: m.id, actif: true } }),
      prisma.membreDocument.count({ where: { titulaireType: titulaire, titulaireId: m.id } }),
    ]);
    if (!w) return res.json({ applicable: false, mois, totaux: { services, documents: docs } });
    const deps = await prisma.planningDeparture.findMany({ where: { ...w, date: { gte: from, lt: t }, statut: { not: "ANNULE" } }, select: { date: true, vehicule: { select: { numero: true, placeMax: true } }, ligne: { select: { distanceKm: true, color: true, destination: { select: { name: true } } } } } });
    const dest = new Map<string, { destination: string; color: string | null; departs: number }>();
    const jours = new Set<string>();
    const vehicules = new Set<string>();
    let places = 0;
    let km = 0;
    for (const d of deps) {
      const k = dayKey(d.date);
      mois.find((x) => x.mois === k.slice(0, 7))!.departs++;
      jours.add(k);
      if (d.vehicule) {
        vehicules.add(d.vehicule.numero);
        places += d.vehicule.placeMax;
      }
      km += d.ligne.distanceKm;
      const x = dest.get(d.ligne.destination.name) ?? { destination: d.ligne.destination.name, color: d.ligne.color, departs: 0 };
      x.departs++;
      dest.set(d.ligne.destination.name, x);
    }
    res.json({ applicable: true, mois, parDestination: [...dest.values()].sort((a, b) => b.departs - a.departs), totaux: { departs: deps.length, joursActifs: jours.size, vehicules: vehicules.size, placesOffertes: places, km, services, documents: docs } });
  }),
);
