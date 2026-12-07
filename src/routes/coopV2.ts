/**
 * Ma coopérative V2 : profil, caractéristiques, modèles de versement, commissions
 * (définies par le super admin CPP), conditions de vente en ligne (docs/COOPERATIVE-V2.md).
 */
import { Router, type Request } from "express";
import { unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { CommissionType } from "@prisma/client";
import type { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { createParse, findAllParse, isParseAuthConfigured, updateParse, type ParseObject } from "../parse.js";
import { HttpError, requireAuth, requireRole } from "../auth.js";
import { ah } from "../util.js";
import { categorieDe, commissionsConsolidees, repartition, simuler, verifierPlafond } from "../commissions.js";
import { SAFE_NAME, UPLOAD_DIR, upload } from "../uploads.js";
import { motDePasseTemporaire } from "./organisations.js";
import { ACTIVITES, activiteSchema, typesLignesParse } from "../activites.js";

/** Moyen de paiement d'un acteur (coopérative, propriétaire, chauffeur, membre de bureau). */
export const paiementSchema = {
  paiementMode: z.enum(["ESPECES", "MOBILE_MONEY", "VIREMENT"]).nullable().optional(),
  paiementOperateur: z.string().trim().max(60).nullable().optional().transform((v) => (v === undefined ? undefined : v || null)),
  paiementNumero: z.string().trim().max(60).nullable().optional().transform((v) => (v === undefined ? undefined : v || null)),
  paiementTitulaire: z.string().trim().max(80).nullable().optional().transform((v) => (v === undefined ? undefined : v || null)),
};
export function verifierPaiement(d: { paiementMode?: string | null; paiementOperateur?: string | null; paiementNumero?: string | null }) {
  if (d.paiementMode === "MOBILE_MONEY" && (!d.paiementOperateur || !d.paiementNumero)) throw new HttpError(400, "Mobile Money : indiquez l'opérateur et le numéro.");
  if (d.paiementMode === "VIREMENT" && (!d.paiementOperateur || !d.paiementNumero)) throw new HttpError(400, "Virement : indiquez la banque et le RIB / numéro de compte.");
}

export const coopV2Router = Router();
coopV2Router.use(requireAuth);

/** Champ texte facultatif : absent → inchangé (undefined), vide → effacé (null). */
const optStr = (max: number) =>
  z.string().trim().max(max).nullable().optional().transform((v) => (v === undefined ? undefined : v ? v : null));

/** Coopérative ciblée : la sienne, ou ?cooperativeId pour l'admin. */
function targetCoop(req: Request): string {
  const u = req.user!;
  if (u.role === "ADMIN") {
    const id = (typeof req.query.cooperativeId === "string" && req.query.cooperativeId) || req.body?.cooperativeId;
    if (!id) throw new HttpError(400, "Choisissez une coopérative.");
    return id;
  }
  if (!u.cooperativeId) throw new HttpError(403, "Aucune coopérative associée à ce compte.");
  return u.cooperativeId;
}

async function displayName(req: Request) {
  const u = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { displayName: true, username: true } });
  return u?.displayName ?? u?.username ?? null;
}

/** Commissions par défaut : canal d'application selon le type. */
export const CANAL_DEFAUT: Record<CommissionType, "GARE" | "EN_LIGNE" | "TOUS"> = {
  GUICHET: "GARE",
  REVENDEUR_GARE: "GARE",
  COOPERATIVE: "TOUS",
  EN_LIGNE: "EN_LIGNE",
  RESEAU_CPP: "TOUS",
};

/* ------------------------------------------------------------------ */

coopV2Router.get(
  "/cooperatives",
  requireRole("ADMIN"),
  ah(async (_req, res) => {
    if (isParseAuthConfigured()) {
      const [rows, orgs, users] = await Promise.all([
        findAllParse<ParseObject & Record<string, any>>("CppCooperative"),
        findAllParse<ParseObject & Record<string, any>>("Organisation"),
        findAllParse<ParseObject & Record<string, any>>("_User", { role: "COOPERATIVE" }),
      ]);
      const orgById = new Map(orgs.map((o) => [o.objectId, o]));
      return res.json(rows.map((c) => ({
        id: c.objectId,
        name: String(c.name ?? ""),
        sigle: typeof c.sigle === "string" ? c.sigle : null,
        venteEnLigneActive: c.venteEnLigneActive === true,
        conditionsAccepteesVersion: typeof c.conditionsAccepteesVersion === "number" ? c.conditionsAccepteesVersion : null,
        rattachements: (Array.isArray(c.organisationIds) ? c.organisationIds : []).map((id: unknown) => orgById.get(String(id))).filter(Boolean).map((o) => ({ organisation: { id: o!.objectId, nom: String(o!.nom ?? ""), sigle: typeof o!.sigle === "string" ? o!.sigle : null, type: o!.type } })),
        users: users.filter((u) => u.cooperativeId === c.objectId).map((u) => ({ username: String(u.username ?? ""), mustChangePassword: u.mustChangePassword === true })),
        _count: { commissions: 0, lignesReseau: 0 },
      })).filter((c) => c.name).sort((a, b) => a.name.localeCompare(b.name)));
    }
    const local = await prisma.cooperative.findMany({
        select: {
          id: true, name: true, sigle: true, venteEnLigneActive: true, conditionsAccepteesVersion: true,
          rattachements: { select: { organisation: { select: { id: true, nom: true, sigle: true, type: true } } } },
          users: { where: { role: "COOPERATIVE" }, select: { username: true, mustChangePassword: true } },
          _count: { select: { commissions: true, lignesReseau: true } },
        },
        orderBy: { name: "asc" },
      });
    if (local.length || !isParseAuthConfigured()) return res.json(local);

    // Après migration, Parse peut contenir les coopératives avant la création
    // de leur miroir Prisma. L'administration doit tout de même les afficher.
    const rows = await findAllParse<ParseObject & Record<string, any>>("CppCooperative");
    const items = rows
      .map((c) => ({
        id: c.objectId,
        name: String(c.name ?? ""),
        sigle: typeof c.sigle === "string" ? c.sigle : null,
        venteEnLigneActive: c.venteEnLigneActive === true,
        conditionsAccepteesVersion: typeof c.conditionsAccepteesVersion === "number" ? c.conditionsAccepteesVersion : null,
        rattachements: [],
        users: [],
        _count: { commissions: 0, lignesReseau: 0 },
      }))
      .filter((c) => c.name)
      .sort((a, b) => a.name.localeCompare(b.name));
    res.json(items);
  }),
);

/**
 * Annuaire des coopératives (super admin) : liste ou cartes, filtre par type d'activité,
 * recherche (nom, sigle, code du référentiel) et pagination côté serveur.
 */
coopV2Router.get(
  "/annuaire",
  requireRole("ADMIN"),
  ah(async (req, res) => {
    const ACT = ACTIVITES;
    const activite = ACT.find((a) => a === req.query.activite);
    const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
    const page = Math.max(1, Number(req.query.page) || 1);
    const taille = Math.min(96, Math.max(6, Number(req.query.taille) || 24));
    const cooperatives = await findAllParse<ParseObject & Record<string, any>>("CppCooperative");
    const filtered = cooperatives.filter((c) => {
      const types = typesLignesParse(c.typesLignes);
      const text = [c.name, c.sigle, c.codeReferentiel].map((v) => String(v ?? "")).join(" ").toLocaleLowerCase();
      return (!activite || types.includes(activite)) && (!q || text.includes(q.toLocaleLowerCase()));
    }).sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? "")));
    const total = filtered.length;
    const items = filtered.slice((page - 1) * taille, page * taille).map((c) => ({
      id: c.objectId,
      name: c.name ?? "",
      sigle: c.sigle ?? null,
      codeReferentiel: c.codeReferentiel ?? null,
      typesLignes: typesLignesParse(c.typesLignes),
      phone: c.phone ?? null,
      logoUrl: c.logoUrl ?? null,
      venteEnLigneActive: Boolean(c.venteEnLigneActive),
      rattachements: [],
      users: [],
      _count: { vehicules: 0, chauffeurs: 0, lignesReseau: 0 },
      parseObjectId: c.objectId,
    }));
    const parActivite = Object.fromEntries(ACT.map((a) => [a, filtered.filter((c) => typesLignesParse(c.typesLignes).includes(a)).length]));
    res.json({ total, page, taille, items, parActivite, toutes: cooperatives.length });
  }),
);

coopV2Router.get(
  "/profil",
  ah(async (req, res) => {
    const id = targetCoop(req);
    type ParseRow = ParseObject & Record<string, any>;
    const [c, lignes, vehicules, chauffeurs] = await Promise.all([
      findAllParse<ParseRow>("CppCooperative", { objectId: id }).then((rows) => rows[0]),
      findAllParse<ParseRow>("CppLigneTaxibrousse", { cooperativeId: id }),
      findAllParse<ParseRow>("CppTransportVehicule", { cooperativeId: id }),
      findAllParse<ParseRow>("CppChauffeur", { cooperativeId: id, statut: "ACTIF" }),
    ]);
    if (!c) throw new HttpError(404, "Coopérative introuvable.");
    const lignesParType = lignes.reduce<Record<string, number>>((acc, ligne) => { if (typeof ligne.type === "string") acc[ligne.type] = (acc[ligne.type] ?? 0) + 1; return acc; }, {});
    const profil: Record<string, any> = {
      ...c,
      id: c.objectId,
      typesLignes: typesLignesParse(c.typesLignes),
    };
    delete profil.objectId;
    delete profil.catalogId;
    delete profil.idAdelya;
    res.json({
      ...profil,
      reseauCpp: {
        commission: null,
        active: c.reseauCppActive === true,
        activeLe: c.reseauCppActiveLe,
        activePar: c.reseauCppActivePar,
      },
      stats: { vehicules: vehicules.length, chauffeurs: chauffeurs.length, lignesParType },
      membres: [],
      venteEnLigne: {
        active: c.venteEnLigneActive,
        versionAcceptee: c.conditionsAccepteesVersion,
        accepteeLe: c.conditionsAccepteesLe,
        accepteePar: c.conditionsAccepteesPar,
        versionCourante: null,
        aJour: false,
      },
    });
  }),
);

const profilSchema = z.object({
  sigle: optStr(20),
  address: optStr(200),
  phone: optStr(30),
  email: z.string().trim().email("Email invalide.").nullable().optional().or(z.literal("").transform(() => null)),
  siteWeb: optStr(120),
  description: optStr(1000),
  nif: optStr(30),
  stat: optStr(30),
  numeroAgrement: optStr(40),
  dateCreation: z.coerce.date().nullable().optional(),
  responsableNom: optStr(80),
  responsableTelephone: optStr(30),
  typesLignes: z.array(activiteSchema).optional(),
  facebookUrl: z
    .string()
    .trim()
    .max(200)
    .nullable()
    .optional()
    .transform((v) => (v === undefined ? undefined : v || null))
    .refine((v) => !v || /^https:\/\/(www\.|m\.|web\.)?(facebook|fb)\.com\//i.test(v), "Indiquez l'adresse de la page Facebook (https://www.facebook.com/…)."),
  ...paiementSchema,
});

coopV2Router.put(
  "/profil",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const id = targetCoop(req);
    const data = profilSchema.parse(req.body);
    if (data.typesLignes) data.typesLignes = [...new Set(data.typesLignes)];
    // Les activités d'une coopérative s'activent par souscription auprès de son entité de rattachement (la gare)
    if (data.typesLignes && req.user!.role !== "ADMIN" && req.user!.role !== "COOPERATIVE") {
      const cooperative = (await findAllParse<ParseObject>("CppCooperative", { objectId: id }))[0];
      if (!cooperative) throw new HttpError(404, "Coopérative introuvable.");
      const actuelles = typesLignesParse(cooperative.typesLignes);
      if (data.typesLignes.length !== actuelles.length || data.typesLignes.some((t) => !actuelles.includes(t))) throw new HttpError(403, "Les activités s'activent par une demande de souscription auprès de votre gare (Ma coopérative → Activités).");
    }
    verifierPaiement(data);
    const cooperative = (await findAllParse<ParseObject>("CppCooperative", { objectId: id }))[0];
    if (!cooperative) throw new HttpError(404, "Coopérative introuvable.");
    const payload = Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined).map(([key, value]) => [
      key,
      key === "dateCreation" && value instanceof Date ? { __type: "Date", iso: value.toISOString() } : key === "typesLignes" ? JSON.stringify(value) : value,
    ]));
    await updateParse("CppCooperative", id, payload);
    res.json({ ok: true });
  }),
);

/* ------------------------------------------------------------------ */
/* Logo                                                                 */
/* ------------------------------------------------------------------ */

coopV2Router.post(
  "/logo",
  requireRole("ADMIN", "COOPERATIVE"),
  upload.single("fichier"),
  ah(async (req, res) => {
    const drop = (n?: string | null) => (n && SAFE_NAME.test(n) ? unlink(path.join(UPLOAD_DIR, n)).catch(() => undefined) : undefined);
    try {
      const id = targetCoop(req);
      if (!req.file?.mimetype.startsWith("image/")) throw new HttpError(400, "Le logo doit être une image (JPEG, PNG ou WebP).");
      const c = (await findAllParse<ParseObject>("CppCooperative", { objectId: id }))[0];
      if (!c) throw new HttpError(404, "Coopérative introuvable.");
      await updateParse("CppCooperative", id, { logoUrl: req.file.filename });
      await drop(typeof c.logoUrl === "string" ? c.logoUrl : null);
      res.json({ logoUrl: req.file.filename });
    } catch (e) {
      await drop(req.file?.filename);
      throw e;
    }
  }),
);

/** Logo : visible par tout utilisateur connecté (affiché dans l'en-tête, le catalogue, les billets). */
coopV2Router.get(
  "/logos/:name",
  ah(async (req, res) => {
    const name = String(req.params.name);
    const cooperatives = SAFE_NAME.test(name) ? await findAllParse<ParseObject>("CppCooperative", { logoUrl: name }) : [];
    if (!cooperatives.length) throw new HttpError(404, "Logo introuvable.");
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.sendFile(name, { root: UPLOAD_DIR });
  }),
);

/* ------------------------------------------------------------------ */
/* Sécurité : politique de mot de passe, durée de session, comptes      */
/* ------------------------------------------------------------------ */

type SecurityParseUser = ParseObject & {
  username?: string;
  fullName?: string;
  displayName?: string;
  role?: string;
  actif?: boolean;
  mustChangePassword?: boolean;
  derniereConnexion?: string | null;
  createdAt?: string;
  cooperativeId?: string;
};

async function comptesCooperativeParse(cooperativeId: string) {
  const [users, links] = await Promise.all([
    findAllParse<SecurityParseUser>("_User"),
    findAllParse<ParseObject>("CppUserCooperative"),
  ]);
  const linkedUserIds = new Set(
    links
      .filter((link) => (link.cooperative as { objectId?: string } | undefined)?.objectId === cooperativeId)
      .map((link) => (link.user as { objectId?: string } | undefined)?.objectId)
      .filter((id): id is string => typeof id === "string"),
  );
  return users
    .filter((user) => user.cooperativeId === cooperativeId || linkedUserIds.has(user.objectId))
    .sort((a, b) => String(a.role ?? "").localeCompare(String(b.role ?? "")) || String(a.username ?? "").localeCompare(String(b.username ?? "")))
    .map((user) => ({
      id: user.objectId,
      username: user.username,
      displayName: user.fullName ?? user.displayName ?? user.username,
      role: user.role,
      actif: user.actif !== false,
      mustChangePassword: user.mustChangePassword === true,
      derniereConnexion: user.derniereConnexion ?? null,
      createdAt: user.createdAt,
    }));
}

coopV2Router.get(
  "/securite",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const id = targetCoop(req);
    const cooperatives = await findAllParse<ParseObject>("CppCooperative", { objectId: id });
    const c = cooperatives[0];
    if (!c) throw new HttpError(404, "Coopérative introuvable.");
    const comptes = await comptesCooperativeParse(id);
    res.json({ mdpLongueurMin: c.mdpLongueurMin ?? 8, sessionHeures: c.sessionHeures ?? 12, comptes, moi: req.user!.id });
  }),
);

coopV2Router.put(
  "/securite",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const id = targetCoop(req);
    const d = z
      .object({
        mdpLongueurMin: z.coerce.number().int().min(8, "Au moins 8 caractères.").max(32),
        sessionHeures: z.coerce.number().int().min(1, "Durée de session : 1 h minimum.").max(72, "Durée de session : 72 h maximum."),
      })
      .parse(req.body);
    const cooperatives = await findAllParse<ParseObject>("CppCooperative", { objectId: id });
    if (!cooperatives[0]) throw new HttpError(404, "Coopérative introuvable.");
    res.json(await updateParse("CppCooperative", id, d));
  }),
);

coopV2Router.post(
  "/securite/comptes",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const id = targetCoop(req);
    const d = z
      .object({
        username: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,40}$/, "Identifiant : 3 à 40 caractères (lettres, chiffres, . _ -)."),
        displayName: z.string().trim().min(2).max(80),
        role: z.enum(["COOPERATIVE", "AGENT"]).default("COOPERATIVE"),
      })
      .parse(req.body);
    const motDePasse = motDePasseTemporaire();
    const u = await createParse<SecurityParseUser>("_User", {
      username: d.username,
      password: motDePasse,
      fullName: d.displayName,
      displayName: d.displayName,
      role: d.role,
      actif: true,
      mustChangePassword: true,
      cooperativeId: id,
    });
    res.status(201).json({
      id: u.objectId,
      username: u.username ?? d.username,
      displayName: u.fullName ?? u.displayName ?? d.displayName,
      role: u.role ?? d.role,
      actif: u.actif !== false,
      mustChangePassword: true,
      derniereConnexion: u.derniereConnexion ?? null,
      createdAt: u.createdAt ?? null,
      motDePasseTemporaire: motDePasse,
    });
  }),
);

async function compteDe(req: Request) {
  const comptes = await comptesCooperativeParse(targetCoop(req));
  const u = comptes.find((compte) => compte.id === String(req.params.id));
  if (!u) throw new HttpError(404, "Compte introuvable.");
  return u;
}

/** Au moins un compte gestionnaire (COOPERATIVE) actif doit subsister. */
async function garderUnGestionnaire(cooperativeId: string, exclu: string) {
  const comptes = await comptesCooperativeParse(cooperativeId);
  const n = comptes.filter((compte) => compte.id !== exclu && compte.role === "COOPERATIVE" && compte.actif).length;
  if (!n) throw new HttpError(409, "La coopérative doit garder au moins un compte gestionnaire actif.");
}

coopV2Router.put(
  "/securite/comptes/:id",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const u = await compteDe(req);
    const d = z.object({ displayName: z.string().trim().min(2).max(80).optional(), role: z.enum(["COOPERATIVE", "AGENT"]).optional(), actif: z.boolean().optional() }).parse(req.body);
    if (u.id === req.user!.id && (d.actif === false || (d.role && d.role !== u.role))) throw new HttpError(409, "Vous ne pouvez pas désactiver ni rétrograder votre propre compte.");
    if (u.role === "COOPERATIVE" && (d.actif === false || d.role === "AGENT")) await garderUnGestionnaire(targetCoop(req), u.id);
    const updated = await updateParse<SecurityParseUser>("_User", u.id, d);
    res.json({ id: updated.objectId, username: updated.username ?? u.username, displayName: updated.fullName ?? updated.displayName ?? u.displayName, role: updated.role ?? d.role ?? u.role, actif: updated.actif !== false, mustChangePassword: updated.mustChangePassword === true, derniereConnexion: updated.derniereConnexion ?? u.derniereConnexion, createdAt: updated.createdAt ?? u.createdAt });
  }),
);

coopV2Router.post(
  "/securite/comptes/:id/reinitialiser",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const u = await compteDe(req);
    const motDePasse = motDePasseTemporaire();
    await updateParse("_User", u.id, { password: motDePasse, mustChangePassword: true });
    res.json({ username: u.username, motDePasseTemporaire: motDePasse });
  }),
);

/* ------------------------------------------------------------------ */
/* Modèles de versement                                                 */
/* ------------------------------------------------------------------ */

const versementSchema = z
  .object({
    nom: z.string().trim().min(2, "Nom du modèle obligatoire.").max(60),
    beneficiaire: z.enum(["PROPRIETAIRE", "COOPERATIVE", "CHAUFFEUR"]),
    mode: z.enum(["ESPECES", "MOBILE_MONEY", "VIREMENT"]),
    operateur: optStr(40),
    frequence: z.enum(["PAR_DEPART", "JOURNALIER", "HEBDOMADAIRE", "MENSUEL"]),
    jour: z.coerce.number().int().min(1).max(31).nullable().optional(),
    delaiJours: z.coerce.number().int().min(0).max(60).default(0),
    minimum: z.coerce.number().int().min(0).nullable().optional(),
    commentaire: optStr(300),
    parDefaut: z.boolean().default(false),
    actif: z.boolean().default(true),
    deductions: z.array(z.string()).default([]),
    partChauffeurMode: z.enum(["POURCENTAGE", "MONTANT_FIXE"]).default("POURCENTAGE"),
    partChauffeurValeur: z.coerce.number().min(0).default(0),
    versementChauffeurActif: z.boolean().default(false),
    versementProprietaireActif: z.boolean().default(false),
  })
  .refine((v) => v.partChauffeurMode !== "POURCENTAGE" || v.partChauffeurValeur <= 100, { message: "Part du chauffeur : 100 % maximum.", path: ["partChauffeurValeur"] })
  .refine((v) => v.mode === "ESPECES" || !!v.operateur, { message: "Précisez l'opérateur (Mobile Money) ou la banque (virement).", path: ["operateur"] })
  .refine((v) => v.frequence !== "HEBDOMADAIRE" || (v.jour != null && v.jour <= 7), { message: "Versement hebdomadaire : jour de la semaine entre 1 (lundi) et 7 (dimanche).", path: ["jour"] })
  .refine((v) => v.frequence !== "MENSUEL" || v.jour != null, { message: "Versement mensuel : indiquez le jour du mois.", path: ["jour"] });

coopV2Router.get(
  "/versements",
  ah(async (req, res) => {
    res.json(await prisma.modeleVersement.findMany({ where: { cooperativeId: targetCoop(req) }, orderBy: [{ parDefaut: "desc" }, { nom: "asc" }] }));
  }),
);

async function saveVersement(cooperativeId: string, id: string | null, data: z.infer<typeof versementSchema>) {
  const cles = new Set((await commissionsConsolidees(cooperativeId)).map((c) => c.cle));
  const inconnues = data.deductions.filter((d) => !cles.has(d));
  if (inconnues.length) throw new HttpError(400, "Une commission à déduire n'existe pas (ou plus) pour cette coopérative.");
  data.deductions = [...new Set(data.deductions)];
  return prisma.$transaction(async (tx) => {
    // un seul modèle par défaut par bénéficiaire
    if (data.parDefaut) await tx.modeleVersement.updateMany({ where: { cooperativeId, beneficiaire: data.beneficiaire }, data: { parDefaut: false } });
    const payload = { ...data, jour: data.frequence === "HEBDOMADAIRE" || data.frequence === "MENSUEL" ? data.jour ?? null : null };
    return id ? tx.modeleVersement.update({ where: { id }, data: payload }) : tx.modeleVersement.create({ data: { ...payload, cooperativeId } });
  });
}

coopV2Router.post(
  "/versements",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    res.status(201).json(await saveVersement(targetCoop(req), null, versementSchema.parse(req.body)));
  }),
);

coopV2Router.put(
  "/versements/:id",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const cooperativeId = targetCoop(req);
    const v = await prisma.modeleVersement.findFirst({ where: { id: String(req.params.id), cooperativeId } });
    if (!v) throw new HttpError(404, "Modèle de versement introuvable.");
    res.json(await saveVersement(cooperativeId, v.id, versementSchema.parse(req.body)));
  }),
);

coopV2Router.delete(
  "/versements/:id",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const v = await prisma.modeleVersement.findFirst({ where: { id: String(req.params.id), cooperativeId: targetCoop(req) } });
    if (!v) throw new HttpError(404, "Modèle de versement introuvable.");
    await prisma.modeleVersement.delete({ where: { id: v.id } });
    res.json({ ok: true });
  }),
);

const simulationSchema = z.object({ recette: z.coerce.number().int().min(0).max(100_000_000), canal: z.enum(["GARE", "EN_LIGNE", "RESEAU_CPP"]).default("GARE") });

/** Simulation par acteur : prix du billet × nombre de personnes, canal, véhicule (entité qui verse). */
coopV2Router.post(
  "/versements/:id/repartition",
  ah(async (req, res) => {
    const cooperativeId = targetCoop(req);
    const v = await prisma.modeleVersement.findFirst({ where: { id: String(req.params.id), cooperativeId } });
    if (!v) throw new HttpError(404, "Modèle de versement introuvable.");
    const b = z
      .object({
        prix: z.coerce.number().int().min(0).max(10_000_000),
        nbPersonnes: z.coerce.number().int().min(1, "Au moins 1 personne.").max(100),
        canal: z.enum(["GARE", "EN_LIGNE", "RESEAU_CPP"]).default("GARE"),
        vehiculeId: z.string().nullable().optional(),
      })
      .parse(req.body);
    let payeur = "la coopérative";
    if (b.vehiculeId) {
      const veh = await prisma.vehicule.findFirst({ where: { id: b.vehiculeId, cooperativeId }, include: { organisationVersement: { select: { nom: true, sigle: true } } } });
      if (!veh) throw new HttpError(404, "Véhicule introuvable.");
      if (veh.entiteVersement === "GARE" && veh.organisationVersement) payeur = `la gare ${veh.organisationVersement.sigle ?? veh.organisationVersement.nom}`;
    }
    res.json(repartition(await commissionsConsolidees(cooperativeId), v, b.prix, b.nbPersonnes, b.canal, payeur));
  }),
);

coopV2Router.post(
  "/versements/:id/simulation",
  ah(async (req, res) => {
    const cooperativeId = targetCoop(req);
    const v = await prisma.modeleVersement.findFirst({ where: { id: String(req.params.id), cooperativeId } });
    if (!v) throw new HttpError(404, "Modèle de versement introuvable.");
    const { recette, canal } = simulationSchema.parse(req.body);
    res.json({ beneficiaire: v.beneficiaire, ...simuler(await commissionsConsolidees(cooperativeId), v.deductions, recette, canal) });
  }),
);

/* ------------------------------------------------------------------ */
/* Commissions — lecture par la coopérative, définition par le super admin */

/** Toutes les commissions prélevées sur la coopérative : CPP par canal + organisations de rattachement. */
coopV2Router.get(
  "/commissions/consolidees",
  ah(async (req, res) => {
    res.json(await commissionsConsolidees(targetCoop(req)));
  }),
);
/* ------------------------------------------------------------------ */

coopV2Router.get(
  "/commissions",
  ah(async (req, res) => {
    res.json(await prisma.commission.findMany({ where: { cooperativeId: targetCoop(req) }, orderBy: { type: "asc" } }));
  }),
);

const commissionsSchema = z.object({
  commissions: z
    .array(
      z
        .object({
          type: z.enum(["GUICHET", "REVENDEUR_GARE", "COOPERATIVE", "EN_LIGNE", "RESEAU_CPP"]),
          mode: z.enum(["POURCENTAGE", "MONTANT_FIXE"]),
          valeur: z.coerce.number().min(0),
          canal: z.enum(["GARE", "EN_LIGNE", "TOUS"]).optional(),
          actif: z.boolean().default(true),
          obligatoire: z.boolean().default(true),
          deduiteRecette: z.boolean().default(true),
        })
        .refine((c) => c.mode !== "POURCENTAGE" || c.valeur <= 100, { message: "Un pourcentage ne peut pas dépasser 100 %.", path: ["valeur"] }),
    )
    .max(5),
});

coopV2Router.put(
  "/commissions",
  requireRole("ADMIN"),
  ah(async (req, res) => {
    const cooperativeId = targetCoop(req);
    if (!(await prisma.cooperative.findUnique({ where: { id: cooperativeId } }))) throw new HttpError(404, "Coopérative introuvable.");
    const { commissions } = commissionsSchema.parse(req.body);
    const types = commissions.map((c) => c.type);
    if (new Set(types).size !== types.length) throw new HttpError(400, "Chaque type de commission ne peut figurer qu'une fois.");
    // Garde-fou : total des pourcentages par canal ≤ 100 %, commissions des organisations de rattachement comprises
    const orgs = (await commissionsConsolidees(cooperativeId)).filter((c) => c.source === "ORGANISATION");
    verifierPlafond([...orgs, ...commissions.map((c) => ({ ...c, canal: c.canal ?? CANAL_DEFAUT[c.type] }))]);
    // « obligatoire » ne concerne que les commissions système, « déduite de la recette » que les commissions coopérative
    for (const c of commissions) {
      if (categorieDe(c.type) === "SYSTEME") c.deduiteRecette = true;
      else c.obligatoire = true;
    }
    const modifiePar = await displayName(req);
    await prisma.$transaction([
      prisma.commission.deleteMany({ where: { cooperativeId, type: { notIn: types } } }),
      ...commissions.map((c) =>
        prisma.commission.upsert({
          where: { cooperativeId_type: { cooperativeId, type: c.type } },
          create: { ...c, canal: c.canal ?? CANAL_DEFAUT[c.type], cooperativeId, modifiePar },
          update: { ...c, canal: c.canal ?? CANAL_DEFAUT[c.type], modifiePar },
        }),
      ),
    ]);
    res.json(await prisma.commission.findMany({ where: { cooperativeId }, orderBy: { type: "asc" } }));
  }),
);

/** La coopérative choisit si une commission coopérative est retenue sur la recette ou réglée ensuite par le propriétaire / chauffeur. */
coopV2Router.put(
  "/commissions/:type/deduction",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const cooperativeId = targetCoop(req);
    const type = z.enum(["GUICHET", "REVENDEUR_GARE", "COOPERATIVE"], { message: "Seules les commissions coopérative peuvent être réglées hors recette." }).parse(req.params.type);
    const { deduiteRecette } = z.object({ deduiteRecette: z.boolean() }).parse(req.body);
    const c = await prisma.commission.findUnique({ where: { cooperativeId_type: { cooperativeId, type } } });
    if (!c) throw new HttpError(404, "Commission non définie par CPP.");
    res.json(await prisma.commission.update({ where: { id: c.id }, data: { deduiteRecette, modifiePar: await displayName(req) } }));
  }),
);

/**
 * Réseau CPP connecté : si CPP l'a rendu facultatif, la coopérative l'active en acceptant les conditions de vente en ligne.
 * Les réservations venues du réseau CPP supportent alors la commission réseau (moins chère que la vente en ligne seule).
 */
coopV2Router.post(
  "/reseau-cpp",
  requireRole("COOPERATIVE"),
  ah(async (req, res) => {
    const id = targetCoop(req);
    const body = z.object({ activer: z.boolean(), accepte: z.boolean().optional(), version: z.number().int().optional() }).parse(req.body);
    const c = await prisma.commission.findUnique({ where: { cooperativeId_type: { cooperativeId: id, type: "RESEAU_CPP" } } });
    if (!c) throw new HttpError(409, "La commission réseau CPP n'est pas encore définie par CPP.");
    if (c.obligatoire) throw new HttpError(409, "Le réseau CPP est obligatoire pour votre coopérative : il est déjà actif.");
    if (!body.activer) {
      await prisma.cooperative.update({ where: { id }, data: { reseauCppActive: false } });
      return res.json({ ok: true, active: false });
    }
    const conditions = await prisma.conditionsVente.findFirst({ orderBy: { version: "desc" } });
    if (!conditions) throw new HttpError(409, "Les conditions de vente en ligne ne sont pas encore publiées par CPP.");
    if (!body.accepte || body.version !== conditions.version) throw new HttpError(400, `Vous devez accepter les conditions de vente en vigueur (version ${conditions.version}).`);
    const par = await displayName(req);
    await prisma.cooperative.update({
      where: { id },
      data: { reseauCppActive: true, reseauCppActiveLe: new Date(), reseauCppActivePar: par, conditionsAccepteesVersion: conditions.version, conditionsAccepteesLe: new Date(), conditionsAccepteesPar: par },
    });
    res.json({ ok: true, active: true });
  }),
);

/* ------------------------------------------------------------------ */
/* Conditions de vente en ligne                                         */
/* ------------------------------------------------------------------ */

coopV2Router.get(
  "/conditions",
  ah(async (_req, res) => {
    res.json(await prisma.conditionsVente.findFirst({ orderBy: { version: "desc" } }));
  }),
);

coopV2Router.post(
  "/conditions",
  requireRole("ADMIN"),
  ah(async (req, res) => {
    const { titre, contenu } = z.object({ titre: z.string().trim().min(3).max(120), contenu: z.string().trim().min(20, "Le texte des conditions est trop court.").max(20000) }).parse(req.body);
    const last = await prisma.conditionsVente.findFirst({ orderBy: { version: "desc" } });
    res.status(201).json(await prisma.conditionsVente.create({ data: { titre, contenu, version: (last?.version ?? 0) + 1, publiePar: await displayName(req) } }));
  }),
);

/** La coopérative accepte les conditions en vigueur et active (ou désactive) la vente en ligne. */
coopV2Router.post(
  "/vente-en-ligne",
  requireRole("COOPERATIVE"),
  ah(async (req, res) => {
    const id = targetCoop(req);
    const body = z.object({ activer: z.boolean(), accepte: z.boolean().optional(), version: z.number().int().optional() }).parse(req.body);
    if (!body.activer) {
      await prisma.$transaction([
        prisma.cooperative.update({ where: { id }, data: { venteEnLigneActive: false } }),
        prisma.payProduit.updateMany({ where: { cooperativeId: id }, data: { statut: "RETIRE" } }),
      ]);
      return res.json({ ok: true, active: false });
    }
    const conditions = await prisma.conditionsVente.findFirst({ orderBy: { version: "desc" } });
    if (!conditions) throw new HttpError(409, "Les conditions de vente en ligne ne sont pas encore publiées par CPP.");
    if (!body.accepte || body.version !== conditions.version) throw new HttpError(400, `Vous devez accepter les conditions de vente en vigueur (version ${conditions.version}).`);
    const commissions = await prisma.commission.count({ where: { cooperativeId: id, actif: true } });
    if (!commissions) throw new HttpError(409, "Vos commissions n'ont pas encore été définies par CPP : la vente en ligne ne peut pas être activée.");
    await prisma.cooperative.update({
      where: { id },
      data: { venteEnLigneActive: true, conditionsAccepteesVersion: conditions.version, conditionsAccepteesLe: new Date(), conditionsAccepteesPar: await displayName(req) },
    });
    res.json({ ok: true, active: true });
  }),
);
