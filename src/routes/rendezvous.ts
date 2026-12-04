/**
 * Rendez-vous et planning de prestation (partenaires) — docs/PLANNING-EQUIPE.md.
 *  - modèles de planning de prestation : créneaux proposés pour une opération « rendez-vous » ;
 *  - créneaux disponibles (capacité − rendez-vous déjà pris) choisis par la coopérative à la demande ;
 *  - planning de prestation du partenaire (rendez-vous demandés et confirmés par jour) ;
 *  - à la validation, le rendez-vous est inscrit dans les indisponibilités du véhicule (et de ses chauffeurs)
 *    ou de la personne concernée.
 */
import { Router, type Request } from "express";
import { z } from "zod";
import type { Jour, Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { HttpError, requireAuth, requireRole } from "../auth.js";
import { ah, dayKey, parseDay } from "../util.js";
import { instant } from "./equipes.js";

export const rendezvousRouter = Router();
rendezvousRouter.use(requireAuth);

const JOURS: Jour[] = ["LUN", "MAR", "MER", "JEU", "VEN", "SAM", "DIM"];
async function acteur(req: Request) {
  const u = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id }, select: { role: true, partenaireId: true, cooperativeId: true } });
  return u;
}
async function gere(req: Request, partenaireId: string) {
  const a = await acteur(req);
  if (a.role === "ADMIN" || (a.role === "PARTENAIRE" && a.partenaireId === partenaireId)) return a;
  throw new HttpError(404, "Partenaire introuvable.");
}

/* ------------------------------------------------------------------ */
/* Modèles de planning de prestation                                    */
/* ------------------------------------------------------------------ */

const heure = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Heure au format HH:MM.");
const modeleSchema = z.object({
  operationId: z.string(),
  nom: z.string().trim().min(2).max(80),
  couleur: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#0f766e"),
  dureeMinutes: z.coerce.number().int().min(5).max(600).default(30),
  capacite: z.coerce.number().int().min(1).max(100).default(1),
  jours: z.array(z.enum(JOURS as [Jour, ...Jour[]])).min(1, "Choisissez au moins un jour."),
  heures: z.array(heure).min(1, "Indiquez au moins une heure de rendez-vous.").max(60),
  lieu: z.string().trim().max(120).nullable().optional(),
  pointVenteId: z.string().nullable().optional().transform((v) => v || null), // créneaux proposés dans ce point de vente
  dateDebut: z.string().nullable().optional(),
  dateFin: z.string().nullable().optional(),
  actif: z.boolean().default(true),
});

async function donnees(pid: string, body: unknown) {
  const d = modeleSchema.parse(body);
  const op = await prisma.operationService.findFirst({ where: { id: d.operationId, partenaireId: pid } });
  if (!op) throw new HttpError(400, "Prestation introuvable pour ce partenaire.");
  if (op.type !== "RENDEZ_VOUS") throw new HttpError(400, "Un planning de prestation s'applique à une opération de type « rendez-vous ».");
  if (d.pointVenteId) {
    const pv = await prisma.pointVente.findFirst({ where: { id: d.pointVenteId, partenaireId: pid }, include: { operations: { select: { id: true } } } });
    if (!pv) throw new HttpError(400, "Point de vente introuvable pour ce partenaire.");
    if (!op.tousPointsVente && !pv.operations.some((o) => o.id === op.id)) throw new HttpError(400, `La prestation n'est pas proposée au point de vente « ${pv.nom} ».`);
  }
  return { ...d, heures: [...new Set(d.heures)].sort(), dateDebut: d.dateDebut ? parseDay(d.dateDebut) : null, dateFin: d.dateFin ? parseDay(d.dateFin) : null };
}

rendezvousRouter.get(
  "/partenaires/:id/modeles-prestation",
  ah(async (req, res) => {
    const pid = String(req.params.id);
    const a = await acteur(req);
    if (a.role === "PARTENAIRE" && a.partenaireId !== pid) throw new HttpError(404, "Partenaire introuvable.");
    res.json(await prisma.modelePrestation.findMany({ where: { partenaireId: pid, ...(a.role === "COOPERATIVE" ? { actif: true } : {}) }, include: { pointVente: { select: { id: true, nom: true, ville: true } } }, orderBy: { nom: "asc" } }));
  }),
);

rendezvousRouter.post(
  "/partenaires/:id/modeles-prestation",
  requireRole("ADMIN", "PARTENAIRE"),
  ah(async (req, res) => {
    const pid = String(req.params.id);
    await gere(req, pid);
    res.status(201).json(await prisma.modelePrestation.create({ data: { ...(await donnees(pid, req.body)), partenaireId: pid } }));
  }),
);

rendezvousRouter.put(
  "/modeles-prestation/:id",
  requireRole("ADMIN", "PARTENAIRE"),
  ah(async (req, res) => {
    const m = await prisma.modelePrestation.findUnique({ where: { id: String(req.params.id) } });
    if (!m) throw new HttpError(404, "Modèle introuvable.");
    await gere(req, m.partenaireId);
    res.json(await prisma.modelePrestation.update({ where: { id: m.id }, data: await donnees(m.partenaireId, req.body) }));
  }),
);

rendezvousRouter.delete(
  "/modeles-prestation/:id",
  requireRole("ADMIN", "PARTENAIRE"),
  ah(async (req, res) => {
    const m = await prisma.modelePrestation.findUnique({ where: { id: String(req.params.id) } });
    if (!m) throw new HttpError(404, "Modèle introuvable.");
    await gere(req, m.partenaireId);
    await prisma.modelePrestation.delete({ where: { id: m.id } });
    res.json({ ok: true });
  }),
);

/* ------------------------------------------------------------------ */
/* Créneaux disponibles                                                 */
/* ------------------------------------------------------------------ */

const ACTIVES = { statut: { notIn: ["REJETEE", "ANNULEE"] } } satisfies Prisma.DemandeServiceWhereInput;

/** Créneaux d'une opération entre deux dates (capacité, pris, libres), éventuellement d'un seul point de vente. */
export async function creneaux(operationId: string, du: Date, au: Date, pointVenteId?: string) {
  const modeles = await prisma.modelePrestation.findMany({ where: { operationId, actif: true, ...(pointVenteId ? { pointVenteId } : {}) }, include: { pointVente: { select: { id: true, nom: true, adresse: true, ville: true } } } });
  if (!modeles.length) return [];
  const pris = await prisma.demandeService.findMany({ where: { operationId, ...ACTIVES, OR: [{ rdvDebut: { gte: du, lt: new Date(au.getTime() + 86400000 * 2) } }, { rdvDebut: null, creneauDemande: { gte: du, lt: new Date(au.getTime() + 86400000 * 2) } }] }, select: { rdvDebut: true, creneauDemande: true, modelePrestationId: true } });
  // places prises par modèle (point de vente) ; une ancienne demande sans modèle compte pour tous
  const occupe = new Map<string, number>();
  for (const p of pris) {
    const k = `${p.modelePrestationId ?? "*"}|${(p.rdvDebut ?? p.creneauDemande)!.getTime()}`;
    occupe.set(k, (occupe.get(k) ?? 0) + 1);
  }
  const maintenant = Date.now();
  const out: { debut: string; fin: string; jour: string; heure: string; modeleId: string; modele: string; couleur: string; lieu: string | null; pointVente: { id: string; nom: string; ville: string | null } | null; capacite: number; pris: number; libres: number }[] = [];
  for (let t = du.getTime(); t <= au.getTime(); t += 86400000) {
    const date = new Date(t);
    const jour = dayKey(date);
    const jj = JOURS[(date.getUTCDay() + 6) % 7];
    for (const m of modeles) {
      if (!m.jours.includes(jj) || (m.dateDebut && date < m.dateDebut) || (m.dateFin && date > m.dateFin)) continue;
      for (const h of m.heures) {
        const d = instant(jour, h);
        if (d.getTime() < maintenant) continue;
        const n = (occupe.get(`${m.id}|${d.getTime()}`) ?? 0) + (occupe.get(`*|${d.getTime()}`) ?? 0);
        const pv = m.pointVente ? { id: m.pointVente.id, nom: m.pointVente.nom, ville: m.pointVente.ville } : null;
        out.push({ debut: d.toISOString(), fin: new Date(d.getTime() + m.dureeMinutes * 60000).toISOString(), jour, heure: h, modeleId: m.id, modele: m.nom, couleur: m.couleur, lieu: m.lieu ?? (m.pointVente ? [m.pointVente.nom, m.pointVente.adresse].filter(Boolean).join(", ") : null), pointVente: pv, capacite: m.capacite, pris: n, libres: Math.max(0, m.capacite - n) });
      }
    }
  }
  return out.sort((a, b) => a.debut.localeCompare(b.debut));
}

rendezvousRouter.get(
  "/operations/:id/creneaux",
  ah(async (req, res) => {
    const op = await prisma.operationService.findUnique({ where: { id: String(req.params.id) } });
    if (!op || op.type !== "RENDEZ_VOUS") throw new HttpError(404, "Prestation sur rendez-vous introuvable.");
    const du = typeof req.query.du === "string" ? parseDay(req.query.du) : parseDay(dayKey(new Date()));
    const au0 = typeof req.query.au === "string" ? parseDay(req.query.au) : new Date(du.getTime() + 13 * 86400000);
    const au = new Date(Math.min(au0.getTime(), du.getTime() + 45 * 86400000));
    const pointVenteId = typeof req.query.pointVenteId === "string" && req.query.pointVenteId ? req.query.pointVenteId : undefined;
    res.json(await creneaux(op.id, du, au, pointVenteId));
  }),
);

/* ------------------------------------------------------------------ */
/* Planning de prestation (partenaire)                                  */
/* ------------------------------------------------------------------ */

rendezvousRouter.get(
  "/partenaires/:id/planning-prestation",
  requireRole("ADMIN", "PARTENAIRE"),
  ah(async (req, res) => {
    const pid = String(req.params.id);
    await gere(req, pid);
    const m = typeof req.query.mois === "string" && /^\d{4}-\d{2}$/.test(req.query.mois) ? req.query.mois : dayKey(new Date()).slice(0, 7);
    const [y, mo] = m.split("-").map(Number);
    const n = new Date(Date.UTC(y, mo, 0)).getUTCDate();
    const debut = instant(`${m}-01`, "00:00");
    const fin = instant(dayKey(new Date(Date.UTC(y, mo - 1, n))), "23:59");
    const pointVenteId = typeof req.query.pointVenteId === "string" && req.query.pointVenteId ? req.query.pointVenteId : undefined;
    const [rdvs, modeles] = await Promise.all([
      prisma.demandeService.findMany({
        where: { partenaireId: pid, operation: { type: "RENDEZ_VOUS" }, ...ACTIVES, ...(pointVenteId ? { pointVenteId } : {}), OR: [{ rdvDebut: { gte: debut, lte: fin } }, { rdvDebut: null, creneauDemande: { gte: debut, lte: fin } }] },
        include: { operation: { select: { id: true, libelle: true } }, cooperative: { select: { name: true } }, pointVente: { select: { id: true, nom: true } } },
        orderBy: [{ rdvDebut: "asc" }, { creneauDemande: "asc" }],
      }),
      prisma.modelePrestation.findMany({ where: { partenaireId: pid, ...(pointVenteId ? { pointVenteId } : {}) }, include: { pointVente: { select: { id: true, nom: true, ville: true } } }, orderBy: { nom: "asc" } }),
    ]);
    const couleur = new Map(modeles.map((x) => [x.operationId, x.couleur]));
    res.json({
      mois: m,
      jours: n,
      modeles,
      rendezvous: rdvs.map((d) => {
        const quand = d.rdvDebut ?? d.creneauDemande!;
        return { id: d.id, numero: d.numero, statut: d.statut, confirme: !!d.rdvDebut, debut: quand, fin: d.rdvFin, jour: dayKey(new Date(quand.getTime() + 3 * 3600000)), operation: d.operation, couleur: couleur.get(d.operationId) ?? "#0f766e", cooperative: d.cooperative.name, beneficiaire: d.libelleCible, lieu: d.rdvLieu, pointVente: d.pointVente };
      }),
    });
  }),
);

/* ------------------------------------------------------------------ */
/* Validation : rendez-vous inscrit dans les indisponibilités           */
/* ------------------------------------------------------------------ */

/**
 * Inscrit le rendez-vous confirmé dans l'agenda : véhicule + chauffeur(s) titulaire(s) du véhicule,
 * ou la seule personne concernée (chauffeur, propriétaire, membre de bureau).
 */
export async function inscrireRendezVous(tx: Prisma.TransactionClient, d: { id: string; cooperativeId: string; cible: string; refId: string; libelleCible: string }, titre: string, debut: Date, fin: Date, lieu: string | null, auteurNom: string) {
  const type = await tx.typeIndisponibilite.findFirst({ where: { code: "RDV_PRESTATAIRE", cooperativeId: null, partenaireId: null, organisationId: null } });
  const base = { cooperativeId: d.cooperativeId, type: "RENDEZ_VOUS" as const, titre, debut, fin, lieu, demandeId: d.id, typeIndispoId: type?.id ?? null, auteurNom };
  const cibles: { titulaireType: "VEHICULE" | "CHAUFFEUR" | "PROPRIETAIRE" | "MEMBRE"; titulaireId: string }[] = [];
  if (d.cible === "VEHICULE") {
    cibles.push({ titulaireType: "VEHICULE", titulaireId: d.refId });
    const equipe = await tx.vehiculeEquipe.findMany({ where: { vehiculeId: d.refId, role: "TITULAIRE" }, select: { chauffeurId: true } });
    for (const e of equipe) if (e.chauffeurId) cibles.push({ titulaireType: "CHAUFFEUR", titulaireId: e.chauffeurId });
  } else if (d.cible === "CHAUFFEUR" || d.cible === "PROPRIETAIRE" || d.cible === "MEMBRE") {
    cibles.push({ titulaireType: d.cible, titulaireId: d.refId });
  }
  await tx.membreAgenda.deleteMany({ where: { demandeId: d.id } });
  if (cibles.length) await tx.membreAgenda.createMany({ data: cibles.map((c) => ({ ...base, ...c })) });
  return cibles.length;
}
