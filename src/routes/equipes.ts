/**
 * Planning d'équipe et disponibilités (docs/PLANNING-EQUIPE.md) — pour une coopérative, un partenaire ou une organisation :
 *  - personnes : chauffeurs/receveurs et membres de bureau (coopérative), personnel (partenaire, organisation) ;
 *  - types d'indisponibilité (personne : congé, arrêt… ; véhicule : fourrière, entretien…) ;
 *  - indisponibilités des personnes et des véhicules (agenda), bloquantes pour les affectations ;
 *  - modèles d'équipe (créneaux par jour, couleur, personnes rattachées) appliqués à un mois → tâches ;
 *  - affectation des personnes aux tâches, contrôlée (modèle, indisponibilité, chevauchement, départ).
 */
import { Router, type Request } from "express";
import { z } from "zod";
import type { Jour, Prisma, TitulaireEpass } from "@prisma/client";
import { prisma } from "../db.js";
import { HttpError, requireAuth, requireRole } from "../auth.js";
import { createParse, findAllParse, isParseAuthConfigured, type ParseObject } from "../parse.js";
import { ah, dayKey, parseDay } from "../util.js";

export const equipesRouter = Router();
equipesRouter.use(requireAuth);

export type Proprietaire = { cooperativeId?: string; partenaireId?: string; organisationId?: string };

/** Entité dont on gère le planning : sa coopérative, son partenaire, son organisation (ou celle choisie par l'admin). */
export async function proprietaireDe(req: Request): Promise<Proprietaire> {
  const u = req.user!;
  if (u.role === "COOPERATIVE" || u.role === "AGENT") return { cooperativeId: u.cooperativeId! };
  // En mode Parse, les identifiants de périmètre sont déjà issus de la session
  // Parse. Ne consultez pas la table Prisma locale (absente sur Render).
  if (isParseAuthConfigured()) {
    if (u.role === "PARTENAIRE" && u.partenaireId) return { partenaireId: u.partenaireId };
    if (u.role === "ORGANISATION" && u.organisationId) return { organisationId: u.organisationId };
  }
  const me = await prisma.user.findUnique({ where: { id: u.id }, select: { partenaireId: true, organisationId: true } });
  if (u.role === "PARTENAIRE") {
    if (me?.partenaireId) return { partenaireId: me.partenaireId };
    if (u.partenaireId) {
      const p = (await findAllParse<ParseObject & { prismaId?: string }>("Partenaire", { objectId: u.partenaireId }))[0];
      return { partenaireId: p?.prismaId ?? u.partenaireId };
    }
  }
  if (u.role === "ORGANISATION" && (me?.organisationId ?? u.organisationId)) return { organisationId: me?.organisationId ?? u.organisationId! };
  if (u.role === "ADMIN") {
    const q = (k: string) => (typeof req.query[k] === "string" && req.query[k] ? String(req.query[k]) : undefined);
    if (q("cooperativeId")) return { cooperativeId: q("cooperativeId") };
    if (q("partenaireId")) return { partenaireId: q("partenaireId") };
    if (q("organisationId")) return { organisationId: q("organisationId") };
    throw new HttpError(400, "Choisissez une coopérative, un partenaire ou une organisation.");
  }
  throw new HttpError(403, "Accès refusé.");
}
const gerer = requireRole("ADMIN", "COOPERATIVE", "PARTENAIRE", "ORGANISATION");
const where = (o: Proprietaire) => ({ cooperativeId: o.cooperativeId ?? null, partenaireId: o.partenaireId ?? null, organisationId: o.organisationId ?? null });

async function auteur(req: Request) {
  const u = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { displayName: true, username: true } });
  return u?.displayName ?? u?.username ?? null;
}

/* ------------------------------------------------------------------ */
/* Personnes                                                            */
/* ------------------------------------------------------------------ */

export interface Personne {
  type: TitulaireEpass;
  id: string;
  nom: string;
  fonction: string;
  pointVenteId?: string | null; // personnel d'un partenaire : point de vente d'affectation
}

/** Point de vente du partenaire (planning d'équipe, personnel) ; refusé pour une coopérative ou une organisation. */
async function pointVenteDe(o: Proprietaire, id: string | null | undefined) {
  if (!id) return null;
  const pv = o.partenaireId ? await prisma.pointVente.findFirst({ where: { id, partenaireId: o.partenaireId } }) : null;
  if (!pv) throw new HttpError(400, "Point de vente introuvable.");
  return pv;
}
const pvParam = (req: Request) => (typeof req.query.pointVenteId === "string" && req.query.pointVenteId ? req.query.pointVenteId : undefined);
const FONCTION: Record<string, string> = { CHAUFFEUR: "Chauffeur", RECEVEUR: "Receveur", GUICHETIER: "Guichetier", ADMIN_COOP: "Admin coopérative", BAGAGISTE: "Bagagiste", REVENDEUR_PANERA: "Revendeur Panera", AUTRE: "Autre" };

export async function personnesDe(o: Proprietaire): Promise<Personne[]> {
  if (o.cooperativeId) {
    if (isParseAuthConfigured()) {
      const [ch, mb] = await Promise.all([
        findAllParse<ParseObject & Record<string, any>>("CppChauffeur", { cooperativeId: o.cooperativeId }),
        findAllParse<ParseObject & Record<string, any>>("CppMembreBureau", { cooperativeId: o.cooperativeId }),
      ]);
      return [
        ...mb.filter((m) => m.actif !== false).map((m) => ({ type: "MEMBRE" as const, id: m.objectId, nom: `${m.prenom ?? ""} ${m.nom ?? ""}`.trim(), fonction: FONCTION[String(m.fonction ?? "AUTRE")] ?? String(m.fonction ?? "AUTRE") })),
        ...ch.filter((c) => String(c.statut ?? "ACTIF") !== "INACTIF").map((c) => ({ type: "CHAUFFEUR" as const, id: c.objectId, nom: `${c.prenom ?? ""} ${c.nom ?? ""}`.trim(), fonction: FONCTION[String(c.fonction ?? "CHAUFFEUR")] ?? String(c.fonction ?? "CHAUFFEUR") })),
      ];
    }
    const [ch, mb] = await Promise.all([
      prisma.chauffeur.findMany({ where: { cooperativeId: o.cooperativeId, statut: "ACTIF" }, orderBy: [{ nom: "asc" }] }),
      prisma.membreBureau.findMany({ where: { cooperativeId: o.cooperativeId, actif: true }, orderBy: [{ nom: "asc" }] }),
    ]);
    return [
      ...mb.map((m) => ({ type: "MEMBRE" as const, id: m.id, nom: `${m.prenom ?? ""} ${m.nom}`.trim(), fonction: FONCTION[m.fonction] ?? m.fonction })),
      ...ch.map((c) => ({ type: "CHAUFFEUR" as const, id: c.id, nom: `${c.prenom ?? ""} ${c.nom}`.trim(), fonction: FONCTION[c.fonction] ?? c.fonction })),
    ];
  }
  const p = await prisma.personnel.findMany({ where: { partenaireId: o.partenaireId ?? undefined, organisationId: o.organisationId ?? undefined, actif: true }, orderBy: { nom: "asc" } });
  return p.map((x) => ({ type: "PERSONNEL" as const, id: x.id, nom: `${x.prenom ?? ""} ${x.nom}`.trim(), fonction: x.fonction, pointVenteId: x.pointVenteId }));
}

equipesRouter.get(
  "/equipe/personnes",
  gerer,
  ah(async (req, res) => {
    res.json(await personnesDe(await proprietaireDe(req)));
  }),
);

/* Personnel des partenaires et organisations */

const personnelSchema = z.object({
  nom: z.string().trim().min(1).max(60).toUpperCase(),
  prenom: z.string().trim().max(60).nullable().optional(),
  fonction: z.string().trim().min(2).max(60),
  equipe: z.string().trim().max(60).nullable().optional().transform((v) => (v === undefined ? undefined : v || null)),
  telephone: z.string().trim().max(30).nullable().optional(),
  email: z.string().trim().email("Email invalide.").nullable().optional().or(z.literal("").transform(() => null)),
  pointVenteId: z.string().nullable().optional().transform((v) => v || null), // affectation (partenaire)
  actif: z.boolean().default(true),
});

equipesRouter.get(
  "/equipe/personnel",
  gerer,
  ah(async (req, res) => {
    const o = await proprietaireDe(req);
    if (o.cooperativeId) throw new HttpError(400, "Le personnel d'une coopérative se gère dans le menu Membres.");
    res.json(await prisma.personnel.findMany({ where: { partenaireId: o.partenaireId ?? null, organisationId: o.organisationId ?? null, ...(pvParam(req) ? { pointVenteId: pvParam(req) } : {}) }, include: { pointVente: { select: { id: true, nom: true } } }, orderBy: [{ actif: "desc" }, { nom: "asc" }] }));
  }),
);

equipesRouter.post(
  "/equipe/personnel",
  requireRole("ADMIN", "PARTENAIRE", "ORGANISATION"),
  ah(async (req, res) => {
    const o = await proprietaireDe(req);
    if (o.cooperativeId) throw new HttpError(400, "Le personnel d'une coopérative se gère dans le menu Membres.");
    const d = personnelSchema.parse(req.body);
    await pointVenteDe(o, d.pointVenteId);
    res.status(201).json(await prisma.personnel.create({ data: { ...d, partenaireId: o.partenaireId ?? null, organisationId: o.organisationId ?? null } }));
  }),
);

equipesRouter.put(
  "/equipe/personnel/:id",
  requireRole("ADMIN", "PARTENAIRE", "ORGANISATION"),
  ah(async (req, res) => {
    const o = await proprietaireDe(req);
    const p = await prisma.personnel.findFirst({ where: { id: String(req.params.id), partenaireId: o.partenaireId ?? null, organisationId: o.organisationId ?? null } });
    if (!p) throw new HttpError(404, "Personne introuvable.");
    const d = personnelSchema.parse(req.body);
    await pointVenteDe(o, d.pointVenteId);
    res.json(await prisma.personnel.update({ where: { id: p.id }, data: d }));
  }),
);

/* ------------------------------------------------------------------ */
/* Types d'indisponibilité                                              */
/* ------------------------------------------------------------------ */

equipesRouter.get(
  "/indisponibilites/types",
  ah(async (req, res) => {
    const u = req.user!;
    const o = u.role === "ADMIN" ? {} : await proprietaireDe(req).catch(() => ({}));
    const propres = Object.entries(o).filter(([, v]) => v).map(([k, v]) => ({ [k]: v }));
    res.json(await prisma.typeIndisponibilite.findMany({ where: { actif: true, OR: [{ cooperativeId: null, partenaireId: null, organisationId: null }, ...propres] }, orderBy: [{ cible: "asc" }, { libelle: "asc" }] }));
  }),
);

const typeSchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_]{2,30}$/, "Code : lettres, chiffres et _."),
  libelle: z.string().trim().min(2).max(60),
  cible: z.enum(["PERSONNE", "VEHICULE", "TOUS"]),
  couleur: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#6b7280"),
  bloquant: z.boolean().default(true),
});

/** Le super admin crée les types communs ; chaque coopérative, partenaire ou organisation peut ajouter les siens. */
equipesRouter.post(
  "/indisponibilites/types",
  gerer,
  ah(async (req, res) => {
    const d = typeSchema.parse(req.body);
    const o = req.user!.role === "ADMIN" ? {} : await proprietaireDe(req);
    const ex = await prisma.typeIndisponibilite.findFirst({ where: { code: d.code, OR: [{ cooperativeId: null, partenaireId: null, organisationId: null }, ...(Object.keys(o).length ? [where(o)] : [])] } });
    if (ex) throw new HttpError(409, `Le type « ${d.code} » existe déjà.`);
    res.status(201).json(await prisma.typeIndisponibilite.create({ data: { ...d, ...(req.user!.role === "ADMIN" ? {} : where(o)) } }));
  }),
);

/* ------------------------------------------------------------------ */
/* Indisponibilités (agenda des personnes et des véhicules)             */
/* ------------------------------------------------------------------ */

/** Début et fin d'un créneau « AAAA-MM-JJ » + « HH:MM » (heure de Madagascar). */
export const instant = (jour: string, heure: string) => new Date(`${jour}T${heure}:00+03:00`);

/** Indisponibilités bloquantes d'un titulaire qui chevauchent l'intervalle. */
export async function indisposBloquantes(type: TitulaireEpass, id: string, debut: Date, fin: Date) {
  return prisma.membreAgenda.findMany({
    where: {
      titulaireType: type,
      titulaireId: id,
      debut: { lt: fin },
      fin: { gt: debut },
      OR: [{ type: "INDISPONIBILITE", typeIndispo: { is: null } }, { type: "RENDEZ_VOUS" }, { typeIndispo: { bloquant: true } }],
    },
    include: { typeIndispo: { select: { libelle: true } } },
  });
}
export const motifIndispo = (a: { titre: string; typeIndispo: { libelle: string } | null }) => (a.typeIndispo ? `${a.typeIndispo.libelle} — ${a.titre}` : a.titre);

/** Vérifie qu'un titulaire appartient à l'entité ; renvoie son nom. */
async function titulaireDe(o: Proprietaire, type: TitulaireEpass, id: string) {
  if (type === "VEHICULE") {
    if (!o.cooperativeId) throw new HttpError(400, "Seules les coopératives gèrent des véhicules.");
    const v = await prisma.vehicule.findFirst({ where: { id, cooperativeId: o.cooperativeId } });
    return v?.numero ?? null;
  }
  if (type === "PROPRIETAIRE") return o.cooperativeId ? (await prisma.proprietaire.findFirst({ where: { id, cooperativeId: o.cooperativeId } }))?.nom ?? null : null;
  return (await personnesDe(o)).find((p) => p.type === type && p.id === id)?.nom ?? null;
}

equipesRouter.get(
  "/indisponibilites",
  gerer,
  ah(async (req, res) => {
    const o = await proprietaireDe(req);
    const du = typeof req.query.du === "string" ? parseDay(req.query.du) : new Date(Date.now() - 30 * 86400000);
    const au = typeof req.query.au === "string" ? new Date(parseDay(req.query.au).getTime() + 86400000) : new Date(Date.now() + 90 * 86400000);
    const cible = req.query.cible === "VEHICULE" ? { titulaireType: "VEHICULE" as const } : req.query.cible === "PERSONNE" ? { titulaireType: { not: "VEHICULE" as const } } : {};
    const titulaire = typeof req.query.titulaireId === "string" ? { titulaireId: req.query.titulaireId } : {};
    const items = await prisma.membreAgenda.findMany({ where: { ...where(o), ...cible, ...titulaire, debut: { lt: au }, fin: { gte: du } }, include: { typeIndispo: true }, orderBy: { debut: "asc" }, take: 500 });
    const noms = new Map<string, string>();
    const vehicules = o.cooperativeId ? await prisma.vehicule.findMany({ where: { cooperativeId: o.cooperativeId }, select: { id: true, numero: true } }) : [];
    for (const v of vehicules) noms.set(`VEHICULE:${v.id}`, v.numero);
    for (const p of await personnesDe(o)) noms.set(`${p.type}:${p.id}`, p.nom);
    res.json(items.map((a) => ({ ...a, titulaireNom: noms.get(`${a.titulaireType}:${a.titulaireId}`) ?? "—" })));
  }),
);

const indispoSchema = z
  .object({
    titulaireType: z.enum(["VEHICULE", "CHAUFFEUR", "MEMBRE", "PROPRIETAIRE", "PERSONNEL"]),
    titulaireId: z.string(),
    typeIndispoId: z.string().nullable().optional(),
    type: z.enum(["INDISPONIBILITE", "RENDEZ_VOUS"]).default("INDISPONIBILITE"),
    titre: z.string().trim().min(2).max(100),
    debut: z.coerce.date(),
    fin: z.coerce.date(),
    lieu: z.string().trim().max(120).nullable().optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .refine((a) => a.fin > a.debut, { message: "La fin doit suivre le début.", path: ["fin"] });

/** Pose d'une indisponibilité (personne ou véhicule) ; signale les affectations déjà en conflit. */
equipesRouter.post(
  "/indisponibilites",
  gerer,
  ah(async (req, res) => {
    const o = await proprietaireDe(req);
    const d = indispoSchema.parse(req.body);
    const nom = await titulaireDe(o, d.titulaireType, d.titulaireId);
    if (!nom) throw new HttpError(404, "Personne ou véhicule introuvable.");
    if (d.typeIndispoId) {
      const t = await prisma.typeIndisponibilite.findUnique({ where: { id: d.typeIndispoId } });
      const vehicule = d.titulaireType === "VEHICULE";
      if (!t || (t.cible !== "TOUS" && (t.cible === "VEHICULE") !== vehicule)) throw new HttpError(400, `Ce type ne s'applique pas à ${vehicule ? "un véhicule" : "une personne"}.`);
    }
    const a = await prisma.membreAgenda.create({ data: { ...d, ...where(o), auteurNom: await auteur(req) }, include: { typeIndispo: true } });
    res.status(201).json({ ...a, titulaireNom: nom, conflits: await conflits(d.titulaireType, d.titulaireId, d.debut, d.fin) });
  }),
);

equipesRouter.delete(
  "/indisponibilites/:id",
  gerer,
  ah(async (req, res) => {
    const o = await proprietaireDe(req);
    const a = await prisma.membreAgenda.findFirst({ where: { id: String(req.params.id), ...where(o) } });
    if (!a) throw new HttpError(404, "Indisponibilité introuvable.");
    await prisma.membreAgenda.delete({ where: { id: a.id } });
    res.json({ ok: true });
  }),
);

/** Départs et tâches d'équipe déjà affectés pendant une période. */
export async function conflits(type: TitulaireEpass, id: string, debut: Date, fin: Date) {
  const jours = { gte: new Date(`${dayKey(new Date(debut.getTime() + 3 * 3600000))}T00:00:00Z`), lte: new Date(`${dayKey(new Date(fin.getTime() + 3 * 3600000))}T00:00:00Z`) };
  const out: string[] = [];
  if (type === "VEHICULE" || type === "CHAUFFEUR") {
    const deps = await prisma.planningDeparture.findMany({ where: { [type === "VEHICULE" ? "vehiculeId" : "chauffeurId"]: id, statut: { not: "ANNULE" }, date: jours }, include: { ligne: { include: { destination: true } } } });
    out.push(...deps.map((d) => `Départ du ${d.date.toLocaleDateString("fr-FR")} ${d.heure ?? ""} vers ${d.ligne.destination.name}`));
  }
  if (type !== "VEHICULE") {
    const aff = await prisma.affectationEquipe.findMany({ where: { titulaireType: type, titulaireId: id, tache: { date: jours } }, include: { tache: true } });
    out.push(...aff.filter((x) => instant(dayKey(x.tache.date), x.tache.debut) < fin && instant(dayKey(x.tache.date), x.tache.fin) > debut).map((x) => `Tâche « ${x.tache.libelle} » du ${x.tache.date.toLocaleDateString("fr-FR")} ${x.tache.debut}-${x.tache.fin}`));
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Modèles d'équipe                                                     */
/* ------------------------------------------------------------------ */

const JOURS: Jour[] = ["LUN", "MAR", "MER", "JEU", "VEN", "SAM", "DIM"];
const heure = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Heure au format HH:MM.");
const modeleSchema = z.object({
  nom: z.string().trim().min(2).max(80),
  couleur: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#2563eb"),
  description: z.string().trim().max(500).nullable().optional(),
  membres: z.array(z.object({ type: z.enum(["CHAUFFEUR", "MEMBRE", "PERSONNEL"]), id: z.string() })).max(200).default([]),
  pointVenteId: z.string().nullable().optional().transform((v) => v || null), // planning d'un point de vente (partenaire)
  creneaux: z
    .array(
      z
        .object({ jours: z.array(z.enum(JOURS as [Jour, ...Jour[]])).min(1, "Choisissez au moins un jour."), debut: heure, fin: heure, tache: z.string().trim().min(2).max(80), effectif: z.coerce.number().int().min(1).max(100) })
        .refine((c) => c.fin > c.debut, { message: "Chaque créneau doit finir après son début.", path: ["fin"] }),
    )
    .min(1, "Ajoutez au moins un créneau.")
    .max(50),
  // effectif nécessaire par heure (ex. pointes des premiers départs 7 h-8 h et de l'après-midi 14 h-17 h)
  besoins: z.array(z.object({ heure: z.coerce.number().int().min(0).max(23), effectif: z.coerce.number().int().min(0).max(500) })).max(24).default([])
    .transform((b) => [...new Map(b.filter((x) => x.effectif > 0).map((x) => [x.heure, x])).values()].sort((x, y) => x.heure - y.heure)),
  actif: z.boolean().default(true),
});

async function verifierMembres(o: Proprietaire, membres: { type: string; id: string }[]) {
  const ok = new Set((await personnesDe(o)).map((p) => `${p.type}:${p.id}`));
  if (membres.some((m) => !ok.has(`${m.type}:${m.id}`))) throw new HttpError(400, "Une personne rattachée n'appartient pas à votre équipe.");
}

equipesRouter.get(
  "/equipe/modeles",
  gerer,
  ah(async (req, res) => {
    const o = await proprietaireDe(req);
    if (isParseAuthConfigured()) {
      const rows = await findAllParse<ParseObject & Record<string, any>>("ModeleEquipe", {
        ...(o.cooperativeId ? { cooperativeId: o.cooperativeId } : {}),
        ...(o.partenaireId ? { partenaireId: o.partenaireId } : {}),
        ...(o.organisationId ? { organisationId: o.organisationId } : {}),
      });
      return res.json(rows.sort((a, b) => String(a.nom ?? a.name ?? "").localeCompare(String(b.nom ?? b.name ?? ""))).map((m) => ({ ...m, id: m.objectId, nom: m.nom ?? m.name ?? "", _count: { taches: 0 }, pointVente: null })));
    }
    res.json(await prisma.modeleEquipe.findMany({ where: { ...where(o), ...(pvParam(req) ? { pointVenteId: pvParam(req) } : {}) }, include: { _count: { select: { taches: true } }, pointVente: { select: { id: true, nom: true } } }, orderBy: { nom: "asc" } }));
  }),
);

equipesRouter.post(
  "/equipe/modeles",
  gerer,
  ah(async (req, res) => {
    const o = await proprietaireDe(req);
    const d = modeleSchema.parse(req.body);
    await verifierMembres(o, d.membres);
    await pointVenteDe(o, d.pointVenteId);
    res.status(201).json(await prisma.modeleEquipe.create({ data: { ...d, ...where(o) } }));
  }),
);

async function trouverModele(req: Request) {
  const o = await proprietaireDe(req);
  const m = await prisma.modeleEquipe.findFirst({ where: { id: String(req.params.id), ...where(o) } });
  if (!m) throw new HttpError(404, "Modèle introuvable.");
  return { o, m };
}

equipesRouter.put(
  "/equipe/modeles/:id",
  gerer,
  ah(async (req, res) => {
    const { o, m } = await trouverModele(req);
    const d = modeleSchema.parse(req.body);
    await verifierMembres(o, d.membres);
    await pointVenteDe(o, d.pointVenteId);
    res.json(await prisma.modeleEquipe.update({ where: { id: m.id }, data: d }));
  }),
);

equipesRouter.delete(
  "/equipe/modeles/:id",
  gerer,
  ah(async (req, res) => {
    const { m } = await trouverModele(req);
    await prisma.modeleEquipe.delete({ where: { id: m.id } });
    res.json({ ok: true });
  }),
);

/** Application d'un modèle sur un mois : une tâche par créneau et par jour concerné (sans doublon). */
equipesRouter.post(
  "/equipe/modeles/:id/appliquer",
  gerer,
  ah(async (req, res) => {
    const { o, m } = await trouverModele(req);
    const { mois } = z.object({ mois: z.string().regex(/^\d{4}-\d{2}$/, "Mois au format AAAA-MM.") }).parse(req.body);
    const [y, mo] = mois.split("-").map(Number);
    const n = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    const creneaux = m.creneaux as unknown as z.infer<typeof modeleSchema>["creneaux"];
    const existantes = await prisma.tacheEquipe.findMany({ where: { modeleId: m.id, date: { gte: new Date(Date.UTC(y, mo - 1, 1)), lte: new Date(Date.UTC(y, mo - 1, n)) } }, select: { date: true, debut: true, libelle: true } });
    const deja = new Set(existantes.map((t) => `${dayKey(t.date)}|${t.debut}|${t.libelle}`));
    const data: Prisma.TacheEquipeCreateManyInput[] = [];
    for (let j = 1; j <= n; j++) {
      const date = new Date(Date.UTC(y, mo - 1, j));
      const jour = JOURS[(date.getUTCDay() + 6) % 7];
      for (const c of creneaux.filter((x) => x.jours.includes(jour))) {
        if (deja.has(`${dayKey(date)}|${c.debut}|${c.tache}`)) continue;
        data.push({ ...where(o), modeleId: m.id, date, debut: c.debut, fin: c.fin, libelle: c.tache, effectif: c.effectif, pointVenteId: m.pointVenteId });
      }
    }
    if (data.length) await prisma.tacheEquipe.createMany({ data });
    res.json({ creees: data.length, dejaPlanifiees: deja.size });
  }),
);

/* ------------------------------------------------------------------ */
/* Tâches et affectations                                               */
/* ------------------------------------------------------------------ */

const tacheInclude = { modele: { select: { id: true, nom: true, couleur: true, membres: true } }, pointVente: { select: { id: true, nom: true } }, affectations: { orderBy: { nom: "asc" } } } satisfies Prisma.TacheEquipeInclude;

equipesRouter.get(
  "/equipe/taches",
  gerer,
  ah(async (req, res) => {
    const o = await proprietaireDe(req);
    const du = parseDay(String(req.query.du ?? dayKey(new Date())));
    const au = parseDay(String(req.query.au ?? dayKey(du)));
    if (isParseAuthConfigured()) {
      type ParseTache = ParseObject & Record<string, any>;
      const rows = await findAllParse<ParseTache>("TacheEquipe", {
        ...(o.cooperativeId ? { cooperativeId: o.cooperativeId } : {}),
        ...(o.partenaireId ? { partenaireId: o.partenaireId } : {}),
        ...(o.organisationId ? { organisationId: o.organisationId } : {}),
      });
      const dateValue = (v: unknown) => v && typeof v === "object" && "iso" in v ? String((v as { iso?: unknown }).iso ?? "") : String(v ?? "");
      return res.json(rows
        .filter((t) => { const d = dateValue(t.date).slice(0, 10); return d >= dayKey(du) && d <= dayKey(au); })
        .sort((a, b) => dateValue(a.date).localeCompare(dateValue(b.date)) || String(a.debut ?? "").localeCompare(String(b.debut ?? "")))
        .map((t) => ({ ...t, id: t.objectId, date: dateValue(t.date).slice(0, 10), modele: null, affectations: Array.isArray(t.affectations) ? t.affectations : [] })));
    }
    res.json(await prisma.tacheEquipe.findMany({ where: { ...where(o), date: { gte: du, lte: au }, ...(pvParam(req) ? { pointVenteId: pvParam(req) } : {}) }, include: tacheInclude, orderBy: [{ date: "asc" }, { debut: "asc" }, { libelle: "asc" }] }));
  }),
);

equipesRouter.post(
  "/equipe/taches",
  gerer,
  ah(async (req, res) => {
    const o = await proprietaireDe(req);
    const d = z.object({ date: z.string(), debut: heure, fin: heure, libelle: z.string().trim().min(2).max(80), effectif: z.coerce.number().int().min(1).max(100).default(1), lieu: z.string().trim().max(120).nullable().optional(), modeleId: z.string().nullable().optional(), pointVenteId: z.string().nullable().optional().transform((v) => v || null) }).refine((t) => t.fin > t.debut, { message: "La tâche doit finir après son début.", path: ["fin"] }).parse(req.body);
    if (d.modeleId && !(await prisma.modeleEquipe.findFirst({ where: { id: d.modeleId, ...where(o) } }))) throw new HttpError(400, "Modèle introuvable.");
    await pointVenteDe(o, d.pointVenteId);
    res.status(201).json(await prisma.tacheEquipe.create({ data: { ...d, date: parseDay(d.date), ...where(o) }, include: tacheInclude }));
  }),
);

async function trouverTache(req: Request, id = String(req.params.id)) {
  const o = await proprietaireDe(req);
  if (isParseAuthConfigured()) {
    const rows = await findAllParse<ParseObject & Record<string, any>>("TacheEquipe", { objectId: id });
    const row = rows[0];
    if (!row) throw new HttpError(404, "Tâche introuvable.");
    const dateValue = row.date && typeof row.date === "object" && "iso" in row.date ? String(row.date.iso ?? "") : String(row.date ?? "");
    return { o, t: { ...row, id: row.objectId, date: new Date(dateValue), debut: String(row.debut ?? ""), fin: String(row.fin ?? ""), pointVenteId: row.pointVenteId ?? null, modele: null, affectations: Array.isArray(row.affectations) ? row.affectations : [] } };
  }
  const t = await prisma.tacheEquipe.findFirst({ where: { id, ...where(o) }, include: tacheInclude });
  if (!t) throw new HttpError(404, "Tâche introuvable.");
  return { o, t };
}

equipesRouter.delete(
  "/equipe/taches/:id",
  gerer,
  ah(async (req, res) => {
    const { t } = await trouverTache(req);
    await prisma.tacheEquipe.delete({ where: { id: t.id } });
    res.json({ ok: true });
  }),
);

/** Motif pour lequel une personne ne peut pas être affectée à une tâche (null si disponible). */
async function empechement(o: Proprietaire, t: { id: string; date: Date; debut: string; fin: string; pointVenteId?: string | null; modele: { membres: Prisma.JsonValue } | null }, type: TitulaireEpass, id: string) {
  const membres = (t.modele?.membres as { type: string; id: string }[] | undefined) ?? [];
  if (membres.length && !membres.some((m) => m.type === type && m.id === id)) return "Hors de l'équipe du modèle";
  if (t.pointVenteId && type === "PERSONNEL") {
    const p = await prisma.personnel.findUnique({ where: { id }, include: { pointVente: { select: { nom: true } } } });
    if (p?.pointVenteId && p.pointVenteId !== t.pointVenteId) return `Affecté(e) au point de vente « ${p.pointVente?.nom ?? "autre"} »`;
  }
  const jour = dayKey(t.date);
  const debut = instant(jour, t.debut);
  const fin = instant(jour, t.fin);
  const ind = await indisposBloquantes(type, id, debut, fin);
  if (ind.length) return `Indisponible : ${motifIndispo(ind[0])}`;
  const autres = await prisma.affectationEquipe.findMany({ where: { titulaireType: type, titulaireId: id, tacheId: { not: t.id }, tache: { date: t.date } }, include: { tache: true } });
  const chev = autres.find((a) => a.tache.debut < t.fin && a.tache.fin > t.debut);
  if (chev) return `Déjà affecté(e) : ${chev.tache.libelle} ${chev.tache.debut}-${chev.tache.fin}`;
  if (type === "CHAUFFEUR") {
    const dep = await prisma.planningDeparture.findFirst({ where: { chauffeurId: id, date: t.date, statut: { not: "ANNULE" } }, include: { ligne: { include: { destination: true } } } });
    if (dep) return `Conduit le départ de ${dep.heure ?? "?"} vers ${dep.ligne.destination.name}`;
  }
  void o;
  return null;
}

/** Personnes affectables à une tâche (disponibles en premier, motifs sinon). */
equipesRouter.get(
  "/equipe/taches/:id/disponibilites",
  gerer,
  ah(async (req, res) => {
    const { o, t } = await trouverTache(req);
    const pers = await personnesDe(o);
    if (isParseAuthConfigured()) {
      const affectes = new Set((t.affectations ?? []).map((a: { titulaireType?: string; titulaireId?: string }) => `${a.titulaireType}:${a.titulaireId}`));
      return res.json(pers.filter((p) => !affectes.has(`${p.type}:${p.id}`)).map((p) => ({ ...p, motif: null })));
    }
    const out = [];
    for (const p of pers) {
      if (t.affectations.some((a) => a.titulaireType === p.type && a.titulaireId === p.id)) continue;
      out.push({ ...p, motif: await empechement(o, t, p.type, p.id) });
    }
    res.json(out.sort((a, b) => Number(!!a.motif) - Number(!!b.motif) || a.nom.localeCompare(b.nom)));
  }),
);

equipesRouter.post(
  "/equipe/taches/:id/affectations",
  gerer,
  ah(async (req, res) => {
    const { o, t } = await trouverTache(req);
    const b = z.object({ titulaireType: z.enum(["CHAUFFEUR", "MEMBRE", "PERSONNEL"]), titulaireId: z.string() }).parse(req.body);
    const p = (await personnesDe(o)).find((x) => x.type === b.titulaireType && x.id === b.titulaireId);
    if (!p) throw new HttpError(404, "Personne introuvable dans votre équipe.");
    if (isParseAuthConfigured()) {
      const affectation = await createParse<ParseObject>("AffectationEquipe", {
        tacheId: t.id,
        titulaireType: p.type,
        titulaireId: p.id,
        nom: p.nom,
        auteurNom: req.user?.displayName ?? req.user?.username ?? null,
      });
      return res.status(201).json({ ...affectation, id: affectation.objectId });
    }
    const motif = await empechement(o, t, p.type, p.id);
    if (motif) throw new HttpError(409, `${p.nom} ne peut pas être positionné(e) : ${motif}.`);
    res.status(201).json(await prisma.affectationEquipe.create({ data: { tacheId: t.id, titulaireType: p.type, titulaireId: p.id, nom: p.nom, auteurNom: await auteur(req) } }));
  }),
);

equipesRouter.delete(
  "/equipe/affectations/:id",
  gerer,
  ah(async (req, res) => {
    const a = await prisma.affectationEquipe.findUnique({ where: { id: String(req.params.id) } });
    if (!a) throw new HttpError(404, "Affectation introuvable.");
    await trouverTache(req, a.tacheId);
    await prisma.affectationEquipe.delete({ where: { id: a.id } });
    res.json({ ok: true });
  }),
);

/* ------------------------------------------------------------------ */
/* Vues : calendrier du mois, personnes × dates                         */
/* ------------------------------------------------------------------ */

function mois(req: Request) {
  const m = typeof req.query.mois === "string" && /^\d{4}-\d{2}$/.test(req.query.mois) ? req.query.mois : dayKey(new Date()).slice(0, 7);
  const [y, mo] = m.split("-").map(Number);
  const n = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return { m, n, debut: new Date(Date.UTC(y, mo - 1, 1)), fin: new Date(Date.UTC(y, mo - 1, n)) };
}

equipesRouter.get(
  "/equipe/mois",
  gerer,
  ah(async (req, res) => {
    const o = await proprietaireDe(req);
    const { m, n, debut, fin } = mois(req);
    if (isParseAuthConfigured()) {
      const rows = await findAllParse<ParseObject & Record<string, any>>("TacheEquipe", {
        ...(o.cooperativeId ? { cooperativeId: o.cooperativeId } : {}),
      });
      const iso = (v: unknown) => v && typeof v === "object" && "iso" in v ? String((v as { iso?: unknown }).iso ?? "") : String(v ?? "");
      const jours = Array.from({ length: n }, (_, i) => ({ jour: i + 1, taches: 0, prevus: 0, affectes: 0, couleurs: [] as string[] }));
      for (const t of rows) {
        const d = iso(t.date);
        if (d < debut.toISOString() || d > fin.toISOString()) continue;
        const j = jours[Number(d.slice(8, 10)) - 1];
        if (!j) continue;
        j.taches++;
        j.prevus += Number(t.effectif ?? 0);
        j.affectes += Array.isArray(t.affectations) ? t.affectations.length : 0;
        if (t.couleur || t.color) j.couleurs.push(String(t.couleur ?? t.color));
      }
      return res.json({ mois: m, jours });
    }
    const taches = await prisma.tacheEquipe.findMany({ where: { ...where(o), date: { gte: debut, lte: fin }, ...(pvParam(req) ? { pointVenteId: pvParam(req) } : {}) }, select: { date: true, effectif: true, modele: { select: { couleur: true } }, _count: { select: { affectations: true } } } });
    const jours = Array.from({ length: n }, (_, i) => ({ jour: i + 1, taches: 0, prevus: 0, affectes: 0, couleurs: [] as string[] }));
    for (const t of taches) {
      const j = jours[t.date.getUTCDate() - 1];
      j.taches++;
      j.prevus += t.effectif;
      j.affectes += t._count.affectations;
      if (t.modele && !j.couleurs.includes(t.modele.couleur)) j.couleurs.push(t.modele.couleur);
    }
    const indispos = await prisma.membreAgenda.count({ where: { ...where(o), titulaireType: { not: "VEHICULE" }, debut: { lte: new Date(fin.getTime() + 86400000) }, fin: { gte: debut } } });
    res.json({ mois: m, jours, indisponibilites: indispos });
  }),
);

equipesRouter.get(
  "/equipe/personnes-mois",
  gerer,
  ah(async (req, res) => {
    const o = await proprietaireDe(req);
    const { m, n, debut, fin } = mois(req);
    const modeleId = typeof req.query.modeleId === "string" && req.query.modeleId ? req.query.modeleId : undefined;
    const [pers, aff, ind, modele] = await Promise.all([
      personnesDe(o),
      prisma.affectationEquipe.findMany({ where: { tache: { ...where(o), date: { gte: debut, lte: fin }, ...(pvParam(req) ? { pointVenteId: pvParam(req) } : {}) } }, include: { tache: { select: { date: true, debut: true, fin: true, libelle: true, modele: { select: { id: true, nom: true, couleur: true } } } } } }),
      prisma.membreAgenda.findMany({ where: { ...where(o), titulaireType: { not: "VEHICULE" }, debut: { lte: new Date(fin.getTime() + 86400000) }, fin: { gte: debut } }, include: { typeIndispo: { select: { libelle: true, couleur: true } } } }),
      modeleId ? prisma.modeleEquipe.findFirst({ where: { id: modeleId, ...where(o) } }) : null,
    ]);
    const filtre = modele ? new Set((modele.membres as { type: string; id: string }[]).map((x) => `${x.type}:${x.id}`)) : null;
    const pv = pvParam(req);
    if (pv) for (let i = pers.length - 1; i >= 0; i--) if (pers[i].pointVenteId && pers[i].pointVenteId !== pv) pers.splice(i, 1); // personnel des autres points de vente retiré
    const lignes = pers
      .filter((p) => !filtre || filtre.has(`${p.type}:${p.id}`))
      .map((p) => {
        const jours = Array.from({ length: n }, (_, i) => {
          const date = new Date(Date.UTC(debut.getUTCFullYear(), debut.getUTCMonth(), i + 1));
          const k = dayKey(date);
          const a = aff.filter((x) => x.titulaireType === p.type && x.titulaireId === p.id && dayKey(x.tache.date) === k).map((x) => ({ id: x.id, libelle: x.tache.libelle, debut: x.tache.debut, fin: x.tache.fin, couleur: x.tache.modele?.couleur ?? "#6b7280", modele: x.tache.modele?.nom ?? null }));
          const d0 = instant(k, "00:00");
          const d1 = instant(k, "23:59");
          const i2 = ind.filter((x) => x.titulaireType === p.type && x.titulaireId === p.id && x.debut < d1 && x.fin > d0).map((x) => ({ titre: x.titre, type: x.type, libelle: x.typeIndispo?.libelle ?? (x.type === "RENDEZ_VOUS" ? "Rendez-vous" : "Indisponible"), couleur: x.typeIndispo?.couleur ?? (x.type === "RENDEZ_VOUS" ? "#2563eb" : "#dc2626") }));
          return { affectations: a, indispos: i2 };
        });
        return { ...p, jours, total: jours.reduce((s, j) => s + j.affectations.length, 0) };
      });
    // effectif prévu / affecté par jour et par équipe (modèle)
    const taches = await prisma.tacheEquipe.findMany({ where: { ...where(o), date: { gte: debut, lte: fin }, ...(modeleId ? { modeleId } : {}) }, select: { date: true, effectif: true, modele: { select: { nom: true, couleur: true } }, _count: { select: { affectations: true } } } });
    const equipes = new Map<string, { nom: string; couleur: string; prevus: number[]; affectes: number[] }>();
    for (const t of taches) {
      const nom = t.modele?.nom ?? "Tâches ponctuelles";
      const e = equipes.get(nom) ?? { nom, couleur: t.modele?.couleur ?? "#6b7280", prevus: Array(n).fill(0), affectes: Array(n).fill(0) };
      e.prevus[t.date.getUTCDate() - 1] += t.effectif;
      e.affectes[t.date.getUTCDate() - 1] += t._count.affectations;
      equipes.set(nom, e);
    }
    res.json({ mois: m, jours: n, personnes: lignes, equipes: [...equipes.values()] });
  }),
);
