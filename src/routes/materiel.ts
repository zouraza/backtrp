/**
 * Gestion du matériel (docs/MATERIEL.md) : catalogue (TPE, tablettes, écrans…), parc par numéro de série et
 * emplacement (stock CPP, organisation, véhicule, point de vente d'une coopérative ou d'un partenaire),
 * entrées, sorties et mouvements, commandes (demandes de service des coopératives, commandes des partenaires
 * et des organisations). Toute la gestion est réservée au super admin ; les autres profils consultent leur
 * matériel et leurs commandes, et un partenaire ou une organisation commande pour ses propres emplacements.
 */
import { Router, type Request } from "express";
import { randomBytes } from "node:crypto";
import type { CommandeMateriel, EmplacementMateriel, Prisma, ProprieteMateriel } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db.js";
import { HttpError, requireRole } from "../auth.js";
import { ah } from "../util.js";

export const materielRouter = Router();
const admin = requireRole("ADMIN");

/* ------------------------------------------------------------------ */
/* Acteur et périmètre                                                  */
/* ------------------------------------------------------------------ */

interface Acteur { role: string; nom: string; cooperativeId: string | null; partenaireId: string | null; organisationId: string | null }
async function acteur(req: Request): Promise<Acteur> {
  const u = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id }, select: { role: true, displayName: true, username: true, cooperativeId: true, partenaireId: true, organisationId: true } });
  return { role: u.role, nom: u.displayName ?? u.username, cooperativeId: u.cooperativeId, partenaireId: u.partenaireId, organisationId: u.organisationId };
}

/** Matériel visible : tout pour le super admin ; sinon celui de la coopérative, du partenaire ou de l'organisation. */
function perimetreParc(a: Acteur): Prisma.MaterielWhereInput {
  if (a.role === "ADMIN") return {};
  if (a.role === "PARTENAIRE") return { partenaireId: a.partenaireId ?? "__aucun__" };
  if (a.role === "ORGANISATION") return { organisationId: a.organisationId ?? "__aucun__" };
  if (a.cooperativeId) return { cooperativeId: a.cooperativeId };
  return { id: "__aucun__" };
}

/** Commandes visibles : les siennes (et, pour une organisation, celles dont elle est le vendeur). */
function perimetreCommandes(a: Acteur): Prisma.CommandeMaterielWhereInput {
  if (a.role === "ADMIN") return {};
  if (a.role === "PARTENAIRE") return { partenaireId: a.partenaireId ?? "__aucun__" };
  if (a.role === "ORGANISATION") return { OR: [{ organisationId: a.organisationId ?? "__aucun__" }, { vendeurId: a.organisationId ?? "__aucun__" }] };
  if (a.cooperativeId) return { cooperativeId: a.cooperativeId };
  return { id: "__aucun__" };
}

/* ------------------------------------------------------------------ */
/* Emplacements                                                         */
/* ------------------------------------------------------------------ */

const EMPLACEMENT: Record<EmplacementMateriel, string> = { STOCK: "Stock CPP", ORGANISATION: "Organisation", VEHICULE: "Véhicule", POINT_VENTE_COOP: "Point de vente coopérative", POINT_VENTE_PARTENAIRE: "Point de vente partenaire" };

const destinationSchema = z.object({
  emplacement: z.enum(["STOCK", "ORGANISATION", "VEHICULE", "POINT_VENTE_COOP", "POINT_VENTE_PARTENAIRE"]),
  organisationId: z.string().nullable().optional(),
  cooperativeId: z.string().nullable().optional(),
  vehiculeId: z.string().nullable().optional(),
  arretId: z.string().nullable().optional(),
  pointVenteId: z.string().nullable().optional(),
  lieu: z.string().trim().max(120).nullable().optional().transform((v) => v || null),
});
type Destination = z.infer<typeof destinationSchema>;
interface Position { emplacement: EmplacementMateriel; organisationId: string | null; cooperativeId: string | null; vehiculeId: string | null; arretId: string | null; pointVenteId: string | null; partenaireId: string | null; lieu: string | null }

/** Vérifie une destination et en déduit les rattachements (coopérative du véhicule, partenaire du point de vente…). */
async function resoudre(d: Destination): Promise<Position & { libelle: string }> {
  const vide: Position = { emplacement: d.emplacement, organisationId: null, cooperativeId: null, vehiculeId: null, arretId: null, pointVenteId: null, partenaireId: null, lieu: d.lieu ?? null };
  const avecLieu = (t: string) => (d.lieu ? `${t} — ${d.lieu}` : t);
  switch (d.emplacement) {
    case "STOCK":
      return { ...vide, libelle: avecLieu("Stock CPP") };
    case "ORGANISATION": {
      const o = d.organisationId ? await prisma.organisation.findUnique({ where: { id: d.organisationId } }) : null;
      if (!o) throw new HttpError(400, "Choisissez l'organisation.");
      return { ...vide, organisationId: o.id, libelle: avecLieu(o.sigle ? `${o.nom} (${o.sigle})` : o.nom) };
    }
    case "VEHICULE": {
      const v = d.vehiculeId ? await prisma.vehicule.findUnique({ where: { id: d.vehiculeId }, include: { cooperative: { select: { name: true } } } }) : null;
      if (!v) throw new HttpError(400, "Choisissez le véhicule.");
      return { ...vide, vehiculeId: v.id, cooperativeId: v.cooperativeId, libelle: avecLieu(`Véhicule ${v.numero} (${v.cooperative.name})`) };
    }
    case "POINT_VENTE_COOP": {
      const c = d.cooperativeId ? await prisma.cooperative.findUnique({ where: { id: d.cooperativeId } }) : null;
      if (!c) throw new HttpError(400, "Choisissez la coopérative.");
      const ar = d.arretId ? await prisma.arret.findFirst({ where: { id: d.arretId, OR: [{ cooperativeId: null }, { cooperativeId: c.id }] }, include: { city: { select: { name: true } } } }) : null;
      if (d.arretId && !ar) throw new HttpError(400, "Point de vente (arrêt) introuvable pour cette coopérative.");
      return { ...vide, cooperativeId: c.id, arretId: ar?.id ?? null, libelle: avecLieu(`${c.name}${ar ? ` — ${ar.nom}` : ""}`) };
    }
    case "POINT_VENTE_PARTENAIRE": {
      const pv = d.pointVenteId ? await prisma.pointVente.findUnique({ where: { id: d.pointVenteId }, include: { partenaire: { select: { nom: true } } } }) : null;
      if (!pv) throw new HttpError(400, "Choisissez le point de vente du partenaire.");
      return { ...vide, pointVenteId: pv.id, partenaireId: pv.partenaireId, libelle: avecLieu(`${pv.partenaire?.nom ?? "Point de vente"} — ${pv.nom}`) };
    }
  }
}

const materielInclude = {
  article: { select: { id: true, reference: true, libelle: true, categorie: true, marque: true, modele: true } },
  organisation: { select: { id: true, nom: true, sigle: true } },
  cooperative: { select: { id: true, name: true } },
  vehicule: { select: { id: true, numero: true } },
  arret: { select: { id: true, nom: true } },
  pointVente: { select: { id: true, nom: true, ville: true } },
  partenaire: { select: { id: true, nom: true } },
} satisfies Prisma.MaterielInclude;

export function libellePosition(m: Prisma.MaterielGetPayload<{ include: typeof materielInclude }>) {
  const t =
    m.emplacement === "STOCK" ? "Stock CPP"
    : m.emplacement === "ORGANISATION" ? (m.organisation?.sigle ?? m.organisation?.nom ?? "Organisation")
    : m.emplacement === "VEHICULE" ? `Véhicule ${m.vehicule?.numero ?? ""} (${m.cooperative?.name ?? ""})`
    : m.emplacement === "POINT_VENTE_COOP" ? `${m.cooperative?.name ?? ""}${m.arret ? ` — ${m.arret.nom}` : ""}`
    : `${m.partenaire?.nom ?? ""} — ${m.pointVente?.nom ?? ""}`;
  return m.lieu ? `${t} — ${m.lieu}` : t;
}

const proprieteDe = (mode: string, demandeur: string): ProprieteMateriel => (mode !== "VENTE" ? "CPP" : demandeur === "CPP" ? "CPP" : (demandeur as ProprieteMateriel));
const numeroCommande = () => `MAT-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${randomBytes(2).toString("hex").toUpperCase()}`;

/* ------------------------------------------------------------------ */
/* Catalogue                                                            */
/* ------------------------------------------------------------------ */

const vide = (v: unknown) => (v === "" || v === undefined ? null : v);
const articleSchema = z.object({
  reference: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{2,30}$/, "Référence : lettres majuscules, chiffres, - et _."),
  libelle: z.string().trim().min(2, "Libellé obligatoire.").max(120),
  categorie: z.enum(["TPE", "TABLETTE", "ECRAN", "IMPRIMANTE", "BORNE", "ROUTEUR", "LECTEUR_CARTE", "ACCESSOIRE", "AUTRE"]),
  marque: z.preprocess(vide, z.string().trim().max(60).nullable()).default(null),
  modele: z.preprocess(vide, z.string().trim().max(60).nullable()).default(null),
  description: z.preprocess(vide, z.string().trim().max(1000).nullable()).default(null),
  suiviSerie: z.boolean().default(true),
  prixAchat: z.preprocess(vide, z.coerce.number().int().min(0).nullable()).default(null),
  prixVente: z.preprocess(vide, z.coerce.number().int().min(0).nullable()).default(null),
  prixLocationMois: z.preprocess(vide, z.coerce.number().int().min(0).nullable()).default(null),
  seuilAlerte: z.coerce.number().int().min(0).default(0),
  vendeurId: z.preprocess(vide, z.string().nullable()).default(null),
  actif: z.boolean().default(true),
});

/** Stock de chaque article : unités en stock CPP, chez le vendeur, installées, en réparation ; quantité des consommables. */
async function stocks(articleIds?: string[]) {
  const w = articleIds ? { articleId: { in: articleIds } } : {};
  const [parStatut, quantites] = await Promise.all([
    prisma.materiel.groupBy({ by: ["articleId", "statut", "emplacement"], where: w, _count: { _all: true } }),
    prisma.mouvementMateriel.groupBy({ by: ["articleId", "type"], where: { ...w, materielId: null }, _sum: { quantite: true } }),
  ]);
  const m = new Map<string, { stockCpp: number; stockVendeur: number; installes: number; reparation: number; horsService: number; quantite: number }>();
  const get = (id: string) => m.get(id) ?? (m.set(id, { stockCpp: 0, stockVendeur: 0, installes: 0, reparation: 0, horsService: 0, quantite: 0 }), m.get(id)!);
  for (const g of parStatut) {
    const s = get(g.articleId);
    const n = g._count._all;
    if (g.statut === "EN_STOCK") g.emplacement === "STOCK" ? (s.stockCpp += n) : (s.stockVendeur += n);
    else if (g.statut === "INSTALLE") s.installes += n;
    else if (g.statut === "EN_REPARATION") s.reparation += n;
    else s.horsService += n;
  }
  for (const q of quantites) {
    const s = get(q.articleId);
    const n = q._sum.quantite ?? 0;
    s.quantite += ["ENTREE", "RETOUR"].includes(q.type) ? n : ["SORTIE", "INSTALLATION", "REBUT", "PERTE"].includes(q.type) ? -n : 0;
  }
  return (id: string) => m.get(id) ?? { stockCpp: 0, stockVendeur: 0, installes: 0, reparation: 0, horsService: 0, quantite: 0 };
}

/** Catalogue : articles actifs pour tous (pour commander), tous les articles avec leur stock pour le super admin. */
materielRouter.get(
  "/materiel/articles",
  ah(async (req, res) => {
    const estAdmin = req.user!.role === "ADMIN";
    const articles = await prisma.articleMateriel.findMany({ where: estAdmin ? {} : { actif: true }, include: { vendeur: { select: { id: true, nom: true, sigle: true } } }, orderBy: [{ categorie: "asc" }, { libelle: "asc" }] });
    if (!estAdmin) return res.json(articles.map(({ prixAchat: _p, seuilAlerte: _s, ...a }) => a));
    const st = await stocks();
    res.json(articles.map((a) => {
      const s = st(a.id);
      const dispo = a.suiviSerie ? s.stockCpp + s.stockVendeur : s.quantite; // stock CPP + stock de vente de l'organisation
      return { ...a, stock: s, disponible: dispo, alerte: a.actif && dispo <= a.seuilAlerte };
    }));
  }),
);

materielRouter.post(
  "/materiel/articles",
  admin,
  ah(async (req, res) => {
    const d = articleSchema.parse(req.body);
    if (await prisma.articleMateriel.findUnique({ where: { reference: d.reference } })) throw new HttpError(409, "Cette référence existe déjà.");
    if (d.vendeurId && !(await prisma.organisation.findUnique({ where: { id: d.vendeurId } }))) throw new HttpError(400, "Organisation vendeuse introuvable.");
    res.status(201).json(await prisma.articleMateriel.create({ data: d }));
  }),
);

materielRouter.put(
  "/materiel/articles/:id",
  admin,
  ah(async (req, res) => {
    const a = await prisma.articleMateriel.findUnique({ where: { id: String(req.params.id) } });
    if (!a) throw new HttpError(404, "Article introuvable.");
    const d = articleSchema.parse(req.body);
    if (d.reference !== a.reference && (await prisma.articleMateriel.findUnique({ where: { reference: d.reference } }))) throw new HttpError(409, "Cette référence existe déjà.");
    if (d.suiviSerie !== a.suiviSerie && ((await prisma.materiel.count({ where: { articleId: a.id } })) || (await prisma.mouvementMateriel.count({ where: { articleId: a.id } })))) throw new HttpError(409, "Le suivi par numéro de série ne peut plus changer : l'article a déjà des mouvements.");
    res.json(await prisma.articleMateriel.update({ where: { id: a.id }, data: d }));
  }),
);

/* ------------------------------------------------------------------ */
/* Entrées en stock                                                     */
/* ------------------------------------------------------------------ */

materielRouter.post(
  "/materiel/entrees",
  admin,
  ah(async (req, res) => {
    const d = z
      .object({
        articleId: z.string(),
        numerosSerie: z.array(z.string().trim().min(3, "Numéro de série trop court.").max(60)).max(500).default([]),
        quantite: z.coerce.number().int().min(1).max(100000).optional(),
        reference: z.preprocess(vide, z.string().trim().max(60).nullable()).default(null),
        fournisseur: z.preprocess(vide, z.string().trim().max(120).nullable()).default(null),
        prixUnitaire: z.preprocess(vide, z.coerce.number().int().min(0).nullable()).default(null),
        destination: destinationSchema.optional(), // par défaut : stock CPP ; ORGANISATION = stock de vente de la gare
      })
      .parse(req.body);
    const art = await prisma.articleMateriel.findUnique({ where: { id: d.articleId } });
    if (!art) throw new HttpError(404, "Article introuvable.");
    const a = await acteur(req);
    const pos = await resoudre(d.destination ?? { emplacement: "STOCK", lieu: null });
    if (!["STOCK", "ORGANISATION"].includes(pos.emplacement)) throw new HttpError(400, "Une entrée se fait dans le stock CPP ou dans le stock d'une organisation.");
    const base = { type: "ENTREE" as const, articleId: art.id, vers: pos.libelle, depuis: d.fournisseur, reference: d.reference, prixUnitaire: d.prixUnitaire ?? art.prixAchat, auteur: a.nom };
    if (!art.suiviSerie) {
      if (!d.quantite) throw new HttpError(400, "Indiquez la quantité reçue.");
      await prisma.mouvementMateriel.create({ data: { ...base, quantite: d.quantite, motif: "Réception" } });
      return res.status(201).json({ recus: d.quantite });
    }
    const series = [...new Set(d.numerosSerie.map((s) => s.toUpperCase()))];
    if (!series.length) throw new HttpError(400, "Saisissez les numéros de série reçus (un par ligne).");
    if (series.length !== d.numerosSerie.length) throw new HttpError(400, "Numéro de série en double dans la saisie.");
    const existants = await prisma.materiel.findMany({ where: { numeroSerie: { in: series } }, select: { numeroSerie: true } });
    if (existants.length) throw new HttpError(409, `Numéro(s) de série déjà enregistré(s) : ${existants.map((e) => e.numeroSerie).join(", ")}.`);
    await prisma.$transaction(async (tx) => {
      for (const numeroSerie of series) {
        const m = await tx.materiel.create({ data: { articleId: art.id, numeroSerie, statut: "EN_STOCK", emplacement: pos.emplacement, organisationId: pos.organisationId, lieu: pos.lieu, propriete: pos.emplacement === "ORGANISATION" ? "ORGANISATION" : "CPP" } });
        await tx.mouvementMateriel.create({ data: { ...base, materielId: m.id, motif: "Réception" } });
      }
    });
    res.status(201).json({ recus: series.length });
  }),
);

/* ------------------------------------------------------------------ */
/* Parc                                                                 */
/* ------------------------------------------------------------------ */

materielRouter.get(
  "/materiel/parc",
  ah(async (req, res) => {
    const a = await acteur(req);
    const q = z
      .object({
        q: z.string().trim().max(60).optional(),
        categorie: z.string().optional(),
        statut: z.enum(["EN_STOCK", "INSTALLE", "EN_REPARATION", "HORS_SERVICE", "PERDU", ""]).optional(),
        emplacement: z.enum(["STOCK", "ORGANISATION", "VEHICULE", "POINT_VENTE_COOP", "POINT_VENTE_PARTENAIRE", ""]).optional(),
        articleId: z.string().optional(),
        page: z.coerce.number().int().min(1).default(1),
        taille: z.coerce.number().int().min(5).max(100).default(25),
      })
      .parse(req.query);
    const where: Prisma.MaterielWhereInput = {
      ...perimetreParc(a),
      ...(q.statut ? { statut: q.statut } : {}),
      ...(q.emplacement ? { emplacement: q.emplacement } : {}),
      ...(q.articleId ? { articleId: q.articleId } : {}),
      ...(q.categorie ? { article: { categorie: q.categorie as never } } : {}),
      ...(q.q ? { OR: [{ numeroSerie: { contains: q.q, mode: "insensitive" } }, { article: { libelle: { contains: q.q, mode: "insensitive" } } }, { vehicule: { numero: { contains: q.q, mode: "insensitive" } } }, { lieu: { contains: q.q, mode: "insensitive" } }] } : {}),
    };
    const [total, items] = await Promise.all([
      prisma.materiel.count({ where }),
      prisma.materiel.findMany({ where, include: materielInclude, orderBy: [{ updatedAt: "desc" }], skip: (q.page - 1) * q.taille, take: q.taille }),
    ]);
    res.json({ total, page: q.page, taille: q.taille, items: items.map((m) => ({ ...m, position: libellePosition(m), notes: a.role === "ADMIN" ? m.notes : undefined })) });
  }),
);

materielRouter.get(
  "/materiel/parc/:id",
  ah(async (req, res) => {
    const a = await acteur(req);
    const m = await prisma.materiel.findFirst({ where: { id: String(req.params.id), ...perimetreParc(a) }, include: { ...materielInclude, mouvements: { orderBy: { date: "desc" }, take: 100 } } });
    if (!m) throw new HttpError(404, "Matériel introuvable.");
    res.json({ ...m, position: libellePosition(m), notes: a.role === "ADMIN" ? m.notes : undefined });
  }),
);

/** Fiche (super admin) : notes, garantie, précision du lieu. */
materielRouter.put(
  "/materiel/parc/:id",
  admin,
  ah(async (req, res) => {
    const d = z.object({ notes: z.preprocess(vide, z.string().trim().max(1000).nullable()).default(null), garantieJusquA: z.preprocess(vide, z.coerce.date().nullable()).default(null), lieu: z.preprocess(vide, z.string().trim().max(120).nullable()).default(null) }).parse(req.body);
    const m = await prisma.materiel.findUnique({ where: { id: String(req.params.id) } });
    if (!m) throw new HttpError(404, "Matériel introuvable.");
    res.json(await prisma.materiel.update({ where: { id: m.id }, data: d }));
  }),
);

/**
 * Mouvement d'une unité (super admin) : installation ou transfert vers un emplacement, retour au stock,
 * envoi en réparation, rebut (hors service) ou perte.
 */
materielRouter.post(
  "/materiel/parc/:id/mouvements",
  admin,
  ah(async (req, res) => {
    const d = z
      .object({
        type: z.enum(["INSTALLATION", "TRANSFERT", "RETOUR", "REPARATION", "REBUT", "PERTE"]),
        destination: destinationSchema.optional(),
        propriete: z.enum(["CPP", "ORGANISATION", "COOPERATIVE", "PARTENAIRE"]).optional(),
        motif: z.preprocess(vide, z.string().trim().max(200).nullable()).default(null),
        reference: z.preprocess(vide, z.string().trim().max(60).nullable()).default(null),
      })
      .parse(req.body);
    const m = await prisma.materiel.findUnique({ where: { id: String(req.params.id) }, include: materielInclude });
    if (!m) throw new HttpError(404, "Matériel introuvable.");
    if (m.statut === "PERDU") throw new HttpError(409, "Matériel déclaré perdu : aucun mouvement possible.");
    const a = await acteur(req);
    const depuis = libellePosition(m);
    let data: Prisma.MaterielUncheckedUpdateInput;
    let vers: string;
    if (d.type === "INSTALLATION" || d.type === "TRANSFERT") {
      if (!d.destination) throw new HttpError(400, "Choisissez la destination.");
      if (m.statut === "HORS_SERVICE") throw new HttpError(409, "Matériel hors service : il ne peut pas être installé.");
      const p = await resoudre(d.destination);
      const enStock = p.emplacement === "STOCK" || (p.emplacement === "ORGANISATION" && d.type === "TRANSFERT");
      data = { emplacement: p.emplacement, organisationId: p.organisationId, cooperativeId: p.cooperativeId, vehiculeId: p.vehiculeId, arretId: p.arretId, pointVenteId: p.pointVenteId, partenaireId: p.partenaireId, lieu: p.lieu, statut: enStock ? "EN_STOCK" : "INSTALLE", installeLe: enStock ? m.installeLe : new Date(), ...(d.propriete ? { propriete: d.propriete } : {}) };
      vers = p.libelle;
    } else if (d.type === "RETOUR") {
      data = { emplacement: "STOCK", organisationId: null, cooperativeId: null, vehiculeId: null, arretId: null, pointVenteId: null, partenaireId: null, lieu: null, statut: "EN_STOCK", propriete: d.propriete ?? "CPP" };
      vers = "Stock CPP";
    } else if (d.type === "REPARATION") {
      data = { statut: "EN_REPARATION" };
      vers = "En réparation";
    } else {
      if (!d.motif) throw new HttpError(400, d.type === "PERTE" ? "Indiquez les circonstances de la perte." : "Indiquez le motif de la mise au rebut.");
      data = { statut: d.type === "PERTE" ? "PERDU" : "HORS_SERVICE" };
      vers = d.type === "PERTE" ? "Perdu" : "Hors service";
    }
    const [u] = await prisma.$transaction([
      prisma.materiel.update({ where: { id: m.id }, data, include: materielInclude }),
      prisma.mouvementMateriel.create({ data: { type: d.type, articleId: m.articleId, materielId: m.id, depuis, vers, motif: d.motif, reference: d.reference, auteur: a.nom } }),
    ]);
    res.json({ ...u, position: libellePosition(u) });
  }),
);

/** Sortie d'un consommable (quantité) hors commande : usage interne, casse… */
materielRouter.post(
  "/materiel/sorties",
  admin,
  ah(async (req, res) => {
    const d = z.object({ articleId: z.string(), quantite: z.coerce.number().int().min(1), destination: destinationSchema.optional(), motif: z.string().trim().min(3, "Indiquez le motif de la sortie.").max(200), reference: z.preprocess(vide, z.string().trim().max(60).nullable()).default(null) }).parse(req.body);
    const art = await prisma.articleMateriel.findUnique({ where: { id: d.articleId } });
    if (!art) throw new HttpError(404, "Article introuvable.");
    if (art.suiviSerie) throw new HttpError(400, "Article suivi par numéro de série : utilisez les mouvements de chaque unité.");
    const dispo = (await stocks([art.id]))(art.id).quantite;
    if (d.quantite > dispo) throw new HttpError(409, `Stock insuffisant : ${dispo} disponible(s).`);
    const vers = d.destination ? (await resoudre(d.destination)).libelle : null;
    const a = await acteur(req);
    res.status(201).json(await prisma.mouvementMateriel.create({ data: { type: "SORTIE", articleId: art.id, quantite: d.quantite, depuis: "Stock CPP", vers, motif: d.motif, reference: d.reference, auteur: a.nom } }));
  }),
);

/** Journal des mouvements (super admin). */
materielRouter.get(
  "/materiel/mouvements",
  admin,
  ah(async (req, res) => {
    const q = z.object({ type: z.string().optional(), articleId: z.string().optional(), q: z.string().trim().max(60).optional(), page: z.coerce.number().int().min(1).default(1), taille: z.coerce.number().int().min(5).max(100).default(30) }).parse(req.query);
    const where: Prisma.MouvementMaterielWhereInput = {
      ...(q.type ? { type: q.type as never } : {}),
      ...(q.articleId ? { articleId: q.articleId } : {}),
      ...(q.q ? { OR: [{ materiel: { numeroSerie: { contains: q.q, mode: "insensitive" } } }, { reference: { contains: q.q, mode: "insensitive" } }, { vers: { contains: q.q, mode: "insensitive" } }, { depuis: { contains: q.q, mode: "insensitive" } }] } : {}),
    };
    const [total, items] = await Promise.all([
      prisma.mouvementMateriel.count({ where }),
      prisma.mouvementMateriel.findMany({ where, include: { article: { select: { reference: true, libelle: true } }, materiel: { select: { id: true, numeroSerie: true } }, commande: { select: { id: true, numero: true } } }, orderBy: { date: "desc" }, skip: (q.page - 1) * q.taille, take: q.taille }),
    ]);
    res.json({ total, page: q.page, taille: q.taille, items });
  }),
);

/* ------------------------------------------------------------------ */
/* Commandes                                                            */
/* ------------------------------------------------------------------ */

const commandeInclude = {
  lignes: { include: { article: { select: { id: true, reference: true, libelle: true, categorie: true, suiviSerie: true } } } },
  cooperative: { select: { id: true, name: true } },
  partenaire: { select: { id: true, nom: true } },
  organisation: { select: { id: true, nom: true, sigle: true } },
  vendeur: { select: { id: true, nom: true, sigle: true } },
  demandeService: { select: { id: true, numero: true, statut: true } },
  mouvements: { include: { materiel: { select: { numeroSerie: true } } }, orderBy: { date: "asc" } },
} satisfies Prisma.CommandeMaterielInclude;

async function destinationCommande(c: Pick<CommandeMateriel, "emplacement" | "organisationId" | "cooperativeId" | "vehiculeId" | "arretId" | "pointVenteId" | "lieu">) {
  return resoudre({ emplacement: c.emplacement, organisationId: c.organisationId, cooperativeId: c.cooperativeId, vehiculeId: c.vehiculeId, arretId: c.arretId, pointVenteId: c.pointVenteId, lieu: c.lieu });
}

materielRouter.get(
  "/materiel/commandes",
  ah(async (req, res) => {
    const a = await acteur(req);
    const q = z.object({ statut: z.enum(["DEMANDEE", "VALIDEE", "LIVREE", "REFUSEE", "ANNULEE", ""]).optional(), demandeur: z.string().optional(), page: z.coerce.number().int().min(1).default(1), taille: z.coerce.number().int().min(5).max(100).default(20) }).parse(req.query);
    const where: Prisma.CommandeMaterielWhereInput = { ...perimetreCommandes(a), ...(q.statut ? { statut: q.statut } : {}), ...(q.demandeur ? { demandeur: q.demandeur as never } : {}) };
    const [total, items, parStatut] = await Promise.all([
      prisma.commandeMateriel.count({ where }),
      prisma.commandeMateriel.findMany({ where, include: commandeInclude, orderBy: { createdAt: "desc" }, skip: (q.page - 1) * q.taille, take: q.taille }),
      prisma.commandeMateriel.groupBy({ by: ["statut"], where: perimetreCommandes(a), _count: { _all: true } }),
    ]);
    const out = [];
    for (const c of items) out.push({ ...c, destination: (await destinationCommande(c).catch(() => ({ libelle: EMPLACEMENT[c.emplacement] }))).libelle });
    res.json({ total, page: q.page, taille: q.taille, items: out, parStatut: Object.fromEntries(parStatut.map((s) => [s.statut, s._count._all])) });
  }),
);

materielRouter.get(
  "/materiel/commandes/:id",
  ah(async (req, res) => {
    const a = await acteur(req);
    const c = await prisma.commandeMateriel.findFirst({ where: { id: String(req.params.id), ...perimetreCommandes(a) }, include: commandeInclude });
    if (!c) throw new HttpError(404, "Commande introuvable.");
    res.json({ ...c, destination: (await destinationCommande(c)).libelle });
  }),
);

const commandeSchema = z.object({
  mode: z.enum(["VENTE", "LOCATION", "MISE_A_DISPOSITION"]).default("VENTE"),
  demandeur: z.enum(["COOPERATIVE", "PARTENAIRE", "ORGANISATION", "CPP"]).optional(), // super admin
  cooperativeId: z.string().nullable().optional(),
  partenaireId: z.string().nullable().optional(),
  organisationId: z.string().nullable().optional(),
  destination: destinationSchema,
  lignes: z.array(z.object({ articleId: z.string(), quantite: z.coerce.number().int().min(1).max(500) })).min(1, "Ajoutez au moins un article.").max(30),
  commentaire: z.preprocess(vide, z.string().trim().max(500).nullable()).default(null),
});

/**
 * Commande de matériel : un partenaire pour ses points de vente, une organisation pour elle-même,
 * le super admin pour n'importe quel demandeur. Les coopératives commandent par les services de leur gare (menu Services).
 */
materielRouter.post(
  "/materiel/commandes",
  requireRole("ADMIN", "PARTENAIRE", "ORGANISATION", "COOPERATIVE"),
  ah(async (req, res) => {
    const a = await acteur(req);
    if (a.role === "COOPERATIVE") throw new HttpError(403, "Commandez le matériel (tablette, TPE…) par les services de votre gare : menu Services.");
    const d = commandeSchema.parse(req.body);
    const pos = await resoudre(d.destination);
    let demandeur: "COOPERATIVE" | "PARTENAIRE" | "ORGANISATION" | "CPP";
    let ids: { cooperativeId: string | null; partenaireId: string | null; organisationId: string | null };
    if (a.role === "PARTENAIRE") {
      if (pos.emplacement !== "POINT_VENTE_PARTENAIRE" || pos.partenaireId !== a.partenaireId) throw new HttpError(400, "Choisissez un de vos points de vente.");
      demandeur = "PARTENAIRE";
      ids = { cooperativeId: null, partenaireId: a.partenaireId, organisationId: null };
    } else if (a.role === "ORGANISATION") {
      if (pos.emplacement !== "ORGANISATION" || pos.organisationId !== a.organisationId) throw new HttpError(400, "La livraison se fait à votre organisation.");
      demandeur = "ORGANISATION";
      ids = { cooperativeId: null, partenaireId: null, organisationId: a.organisationId };
    } else {
      demandeur = d.demandeur ?? "CPP";
      ids = { cooperativeId: demandeur === "COOPERATIVE" ? (d.cooperativeId ?? pos.cooperativeId) : null, partenaireId: demandeur === "PARTENAIRE" ? (d.partenaireId ?? pos.partenaireId) : null, organisationId: demandeur === "ORGANISATION" ? (d.organisationId ?? pos.organisationId) : null };
      if ((demandeur === "COOPERATIVE" && !ids.cooperativeId) || (demandeur === "PARTENAIRE" && !ids.partenaireId) || (demandeur === "ORGANISATION" && !ids.organisationId)) throw new HttpError(400, "Précisez le demandeur.");
    }
    const articles = await prisma.articleMateriel.findMany({ where: { id: { in: d.lignes.map((l) => l.articleId) }, actif: true } });
    if (articles.length !== new Set(d.lignes.map((l) => l.articleId)).size) throw new HttpError(400, "Article introuvable ou retiré du catalogue.");
    const prix = (id: string) => {
      const x = articles.find((y) => y.id === id)!;
      return d.mode === "VENTE" ? (x.prixVente ?? 0) : d.mode === "LOCATION" ? (x.prixLocationMois ?? 0) : 0;
    };
    const vendeurs = [...new Set(articles.map((x) => x.vendeurId).filter(Boolean))];
    const c = await prisma.commandeMateriel.create({
      data: {
        numero: numeroCommande(), mode: d.mode, demandeur, ...ids, vendeurId: vendeurs.length === 1 ? vendeurs[0] : null,
        emplacement: pos.emplacement, vehiculeId: pos.vehiculeId, arretId: pos.arretId, pointVenteId: pos.pointVenteId, lieu: pos.lieu,
        commentaire: d.commentaire, creePar: a.nom,
        montant: d.lignes.reduce((s, l) => s + l.quantite * prix(l.articleId), 0),
        lignes: { create: d.lignes.map((l) => ({ articleId: l.articleId, quantite: l.quantite, prixUnitaire: prix(l.articleId) })) },
        ...(pos.emplacement === "ORGANISATION" && !ids.organisationId ? { organisationId: pos.organisationId } : {}),
      },
      include: commandeInclude,
    });
    res.status(201).json({ ...c, destination: pos.libelle });
  }),
);

/** Annulation par le demandeur tant que la commande n'est pas validée. */
materielRouter.post(
  "/materiel/commandes/:id/annuler",
  requireRole("ADMIN", "PARTENAIRE", "ORGANISATION"),
  ah(async (req, res) => {
    const a = await acteur(req);
    const w = a.role === "ADMIN" ? {} : a.role === "PARTENAIRE" ? { partenaireId: a.partenaireId ?? "__aucun__" } : { organisationId: a.organisationId ?? "__aucun__" };
    const c = await prisma.commandeMateriel.findFirst({ where: { id: String(req.params.id), ...w } });
    if (!c) throw new HttpError(404, "Commande introuvable.");
    if (c.demandeServiceId && a.role !== "ADMIN") throw new HttpError(409, "Commande liée à une demande de service : elle suit la demande.");
    if (!(c.statut === "DEMANDEE" || (a.role === "ADMIN" && c.statut === "VALIDEE"))) throw new HttpError(409, "Cette commande ne peut plus être annulée.");
    if (c.statut === "VALIDEE" && (await prisma.commandeMaterielLigne.count({ where: { commandeId: c.id, livree: { gt: 0 } } }))) throw new HttpError(409, "Une partie est déjà livrée : faites revenir le matériel avant d'annuler.");
    res.json(await prisma.commandeMateriel.update({ where: { id: c.id }, data: { statut: "ANNULEE" }, include: commandeInclude }));
  }),
);

/** Validation ou refus (super admin). */
materielRouter.put(
  "/materiel/commandes/:id/statut",
  admin,
  ah(async (req, res) => {
    const d = z.object({ statut: z.enum(["VALIDEE", "REFUSEE"]), motif: z.preprocess(vide, z.string().trim().max(200).nullable()).default(null) }).parse(req.body);
    const c = await prisma.commandeMateriel.findUnique({ where: { id: String(req.params.id) } });
    if (!c) throw new HttpError(404, "Commande introuvable.");
    if (c.statut !== "DEMANDEE") throw new HttpError(409, "Seule une commande en attente se valide ou se refuse.");
    if (d.statut === "REFUSEE" && !d.motif) throw new HttpError(400, "Indiquez le motif du refus.");
    res.json(await prisma.commandeMateriel.update({ where: { id: c.id }, data: d.statut === "VALIDEE" ? { statut: "VALIDEE", valideeLe: new Date() } : { statut: "REFUSEE", motifRefus: d.motif }, include: commandeInclude }));
  }),
);

/**
 * Livraison (super admin) : unités choisies par numéro de série (en stock) ou quantité de consommables.
 * Le matériel est installé à la destination de la commande ; la commande est livrée quand toutes les lignes le sont.
 */
materielRouter.post(
  "/materiel/commandes/:id/livrer",
  admin,
  ah(async (req, res) => {
    const d = z.object({ lignes: z.array(z.object({ ligneId: z.string(), materielIds: z.array(z.string()).max(500).default([]), quantite: z.coerce.number().int().min(0).default(0) })).min(1), reference: z.preprocess(vide, z.string().trim().max(60).nullable()).default(null) }).parse(req.body);
    const c = await prisma.commandeMateriel.findUnique({ where: { id: String(req.params.id) }, include: { lignes: { include: { article: true } } } });
    if (!c) throw new HttpError(404, "Commande introuvable.");
    if (c.statut !== "VALIDEE") throw new HttpError(409, c.statut === "DEMANDEE" ? "Validez la commande avant de livrer." : "Cette commande n'est plus à livrer.");
    const pos = await destinationCommande(c);
    const a = await acteur(req);
    const propriete = proprieteDe(c.mode, c.demandeur);
    const st = await stocks(c.lignes.map((l) => l.articleId));
    const livres: string[] = [];
    await prisma.$transaction(async (tx) => {
      for (const x of d.lignes) {
        const l = c.lignes.find((y) => y.id === x.ligneId);
        if (!l) throw new HttpError(400, "Ligne de commande introuvable.");
        const reste = l.quantite - l.livree;
        if (l.article.suiviSerie) {
          if (!x.materielIds.length) continue;
          if (x.materielIds.length > reste) throw new HttpError(400, `${l.article.libelle} : ${reste} unité(s) restant à livrer.`);
          const unites = await tx.materiel.findMany({ where: { id: { in: x.materielIds }, articleId: l.articleId, statut: "EN_STOCK", OR: [{ emplacement: "STOCK" }, ...(c.vendeurId ? [{ emplacement: "ORGANISATION" as const, organisationId: c.vendeurId }] : [])] }, include: materielInclude });
          if (unites.length !== new Set(x.materielIds).size) throw new HttpError(409, `${l.article.libelle} : unité indisponible (déjà sortie du stock ?).`);
          for (const u of unites) {
            await tx.materiel.update({ where: { id: u.id }, data: { emplacement: pos.emplacement, organisationId: pos.organisationId, cooperativeId: pos.cooperativeId, vehiculeId: pos.vehiculeId, arretId: pos.arretId, pointVenteId: pos.pointVenteId, partenaireId: pos.partenaireId, lieu: pos.lieu, statut: "INSTALLE", installeLe: new Date(), propriete } });
            await tx.mouvementMateriel.create({ data: { type: "INSTALLATION", articleId: l.articleId, materielId: u.id, depuis: libellePosition(u), vers: pos.libelle, commandeId: c.id, reference: d.reference, prixUnitaire: l.prixUnitaire, auteur: a.nom, motif: `Commande ${c.numero}` } });
            livres.push(`${l.article.libelle} n° ${u.numeroSerie}`);
          }
          await tx.commandeMaterielLigne.update({ where: { id: l.id }, data: { livree: { increment: unites.length } } });
        } else {
          if (!x.quantite) continue;
          if (x.quantite > reste) throw new HttpError(400, `${l.article.libelle} : ${reste} restant à livrer.`);
          if (x.quantite > st(l.articleId).quantite) throw new HttpError(409, `${l.article.libelle} : stock insuffisant (${st(l.articleId).quantite}).`);
          await tx.mouvementMateriel.create({ data: { type: "SORTIE", articleId: l.articleId, quantite: x.quantite, depuis: "Stock CPP", vers: pos.libelle, commandeId: c.id, reference: d.reference, prixUnitaire: l.prixUnitaire, auteur: a.nom, motif: `Commande ${c.numero}` } });
          await tx.commandeMaterielLigne.update({ where: { id: l.id }, data: { livree: { increment: x.quantite } } });
          livres.push(`${x.quantite} × ${l.article.libelle}`);
        }
      }
      if (!livres.length) throw new HttpError(400, "Choisissez les unités ou la quantité à livrer.");
      const apres = await tx.commandeMaterielLigne.findMany({ where: { commandeId: c.id } });
      if (apres.every((l) => l.livree >= l.quantite)) await tx.commandeMateriel.update({ where: { id: c.id }, data: { statut: "LIVREE", livreeLe: new Date() } });
      // Demande de service liée : le suivi indique le matériel livré
      if (c.demandeServiceId) {
        const ds = await tx.demandeService.findUnique({ where: { id: c.demandeServiceId } });
        if (ds) await tx.demandeService.update({ where: { id: ds.id }, data: { etapes: [...((ds.etapes as object[]) ?? []), { date: new Date().toISOString(), auteur: a.nom, libelle: `Matériel livré : ${livres.join(", ")}` }] } });
      }
    });
    const u = await prisma.commandeMateriel.findUniqueOrThrow({ where: { id: c.id }, include: commandeInclude });
    res.json({ ...u, destination: pos.libelle });
  }),
);

/* ------------------------------------------------------------------ */
/* Commandes issues des demandes de service                             */
/* ------------------------------------------------------------------ */

/** Demande de service portant sur un article (tablette, TPE…) : commande de matériel créée pour la coopérative. */
export async function commandeDepuisDemande(demande: { id: string; numero: string; cooperativeId: string; cible: string; refId: string; quantite: number | null; libelleCible: string }, op: { articleMaterielId: string | null; libelle: string; prix: number; gratuit: boolean }, auteur: string) {
  if (!op.articleMaterielId) return null;
  const art = await prisma.articleMateriel.findUnique({ where: { id: op.articleMaterielId } });
  if (!art) return null;
  const quantite = Math.max(1, demande.quantite ?? 1);
  const pu = op.gratuit ? 0 : op.prix || art.prixVente || 0;
  return prisma.commandeMateriel.create({
    data: {
      numero: numeroCommande(), mode: "VENTE", demandeur: "COOPERATIVE", cooperativeId: demande.cooperativeId, vendeurId: art.vendeurId, demandeServiceId: demande.id,
      emplacement: demande.cible === "VEHICULE" ? "VEHICULE" : "POINT_VENTE_COOP", vehiculeId: demande.cible === "VEHICULE" ? demande.refId : null,
      commentaire: `${op.libelle} — demande ${demande.numero}`, creePar: auteur, montant: quantite * pu,
      lignes: { create: [{ articleId: art.id, quantite, prixUnitaire: pu }] },
    },
  });
}

/** La demande suit son cours : validée → commande validée ; rejetée ou annulée → commande annulée (si rien n'est livré). */
export async function suivreDemande(demandeId: string, statut: string) {
  const c = await prisma.commandeMateriel.findUnique({ where: { demandeServiceId: demandeId }, include: { lignes: true } });
  if (!c) return;
  if (statut === "VALIDEE" && c.statut === "DEMANDEE") await prisma.commandeMateriel.update({ where: { id: c.id }, data: { statut: "VALIDEE", valideeLe: new Date() } });
  if ((statut === "REJETEE" || statut === "ANNULEE") && ["DEMANDEE", "VALIDEE"].includes(c.statut) && c.lignes.every((l) => l.livree === 0)) await prisma.commandeMateriel.update({ where: { id: c.id }, data: { statut: "ANNULEE" } });
}

/* ------------------------------------------------------------------ */
/* Tableau de bord (super admin)                                        */
/* ------------------------------------------------------------------ */

materielRouter.get(
  "/materiel/tableau-de-bord",
  admin,
  ah(async (req, res) => {
    const [articles, parStatut, parEmplacement, parCategorie, commandes, mouvements, enAttente] = await Promise.all([
      prisma.articleMateriel.findMany({ where: { actif: true } }),
      prisma.materiel.groupBy({ by: ["statut"], _count: { _all: true } }),
      prisma.materiel.groupBy({ by: ["emplacement"], where: { statut: { notIn: ["PERDU"] } }, _count: { _all: true } }),
      prisma.materiel.findMany({ select: { statut: true, article: { select: { categorie: true, prixAchat: true } } } }),
      prisma.commandeMateriel.groupBy({ by: ["statut"], _count: { _all: true }, _sum: { montant: true } }),
      prisma.mouvementMateriel.findMany({ include: { article: { select: { libelle: true } }, materiel: { select: { id: true, numeroSerie: true } } }, orderBy: { date: "desc" }, take: 10 }),
      prisma.commandeMateriel.findMany({ where: { statut: { in: ["DEMANDEE", "VALIDEE"] } }, include: commandeInclude, orderBy: { createdAt: "asc" }, take: 8 }),
    ]);
    const st = await stocks(articles.map((a) => a.id));
    const alertes = articles.map((a) => ({ id: a.id, reference: a.reference, libelle: a.libelle, disponible: a.suiviSerie ? st(a.id).stockCpp + st(a.id).stockVendeur : st(a.id).quantite, seuil: a.seuilAlerte })).filter((a) => a.disponible <= a.seuil);
    const cat = new Map<string, { categorie: string; total: number; enStock: number; installes: number }>();
    let valeurStock = 0;
    for (const m of parCategorie) {
      const c = cat.get(m.article.categorie) ?? (cat.set(m.article.categorie, { categorie: m.article.categorie, total: 0, enStock: 0, installes: 0 }), cat.get(m.article.categorie)!);
      if (m.statut === "PERDU") continue;
      c.total++;
      if (m.statut === "EN_STOCK") {
        c.enStock++;
        valeurStock += m.article.prixAchat ?? 0;
      }
      if (m.statut === "INSTALLE") c.installes++;
    }
    for (const a of articles.filter((x) => !x.suiviSerie)) valeurStock += Math.max(0, st(a.id).quantite) * (a.prixAchat ?? 0);
    const out = [];
    for (const c of enAttente) out.push({ ...c, destination: (await destinationCommande(c).catch(() => ({ libelle: EMPLACEMENT[c.emplacement] }))).libelle });
    res.json({
      parc: Object.fromEntries(parStatut.map((s) => [s.statut, s._count._all])),
      parEmplacement: Object.fromEntries(parEmplacement.map((s) => [s.emplacement, s._count._all])),
      parCategorie: [...cat.values()].sort((a, b) => b.total - a.total),
      commandes: Object.fromEntries(commandes.map((c) => [c.statut, { nombre: c._count._all, montant: c._sum.montant ?? 0 }])),
      valeurStock,
      alertes,
      enAttente: out,
      derniersMouvements: mouvements,
    });
  }),
);

/** Listes d'aide à la saisie (super admin) : organisations, coopératives, partenaires et leurs points de vente. */
materielRouter.get(
  "/materiel/referentiels",
  admin,
  ah(async (_req, res) => {
    const [organisations, cooperatives, pointsVente] = await Promise.all([
      prisma.organisation.findMany({ where: { actif: true }, select: { id: true, nom: true, sigle: true }, orderBy: { nom: "asc" } }),
      prisma.cooperative.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
      prisma.pointVente.findMany({ where: { actif: true }, select: { id: true, nom: true, ville: true, partenaire: { select: { id: true, nom: true } } }, orderBy: [{ partenaire: { nom: "asc" } }, { nom: "asc" }] }),
    ]);
    res.json({ organisations, cooperatives, pointsVente });
  }),
);

/** Véhicules et points de vente (arrêts) d'une coopérative, pour choisir une destination (super admin). */
materielRouter.get(
  "/materiel/referentiels/cooperatives/:id",
  admin,
  ah(async (req, res) => {
    const id = String(req.params.id);
    const [vehicules, arrets] = await Promise.all([
      prisma.vehicule.findMany({ where: { cooperativeId: id }, select: { id: true, numero: true }, orderBy: { numero: "asc" } }),
      prisma.arret.findMany({ where: { actif: true, OR: [{ cooperativeId: id }, { type: { in: ["GARE_ROUTIERE", "POINT_DE_VENTE"] }, cooperativeId: null }] }, select: { id: true, nom: true, type: true }, orderBy: { nom: "asc" } }),
    ]);
    res.json({ vehicules, arrets });
  }),
);

/** Points de vente du partenaire connecté (pour sa commande). */
materielRouter.get(
  "/materiel/mes-points-vente",
  requireRole("PARTENAIRE"),
  ah(async (req, res) => {
    const a = await acteur(req);
    res.json(await prisma.pointVente.findMany({ where: { partenaireId: a.partenaireId ?? "__aucun__", actif: true }, select: { id: true, nom: true, ville: true }, orderBy: { nom: "asc" } }));
  }),
);
