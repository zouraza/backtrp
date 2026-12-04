/**
 * Menu Vente : réservations (recherche, sièges, options, paiement, relances, annulations, statistiques),
 * paramétrage des paiements, catalogue « Options voyage », tableau planning par destination,
 * gestion des clés de l'API de réservation (super admin). Voir docs/RESERVATIONS.md.
 */
import { Router, type Request } from "express";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { coopForWrite, coopScope, HttpError, requireAuth, requireRole } from "../auth.js";
import { ah, dayKey, pagination, parseDay, searchParam } from "../util.js";
import { annulerReservation, creerReservation, etatReglement, planDepart, rechercheSchema, rechercher, reservationInclude, reservationSchema, today } from "../reservationsCore.js";

export const reservationsRouter = Router();
reservationsRouter.use(requireAuth);

const ventes = requireRole("ADMIN", "COOPERATIVE", "AGENT");

async function nomAuteur(req: Request) {
  const u = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { displayName: true, username: true } });
  return u?.displayName ?? u?.username ?? null;
}

/** Coopératives visibles : la sienne, ou toutes (admin, éventuellement filtré par ?cooperativeId). */
function coopsVisibles(req: Request): string[] | null {
  const s = coopScope(req);
  return s.cooperativeId ? [s.cooperativeId] : null;
}

/* ------------------------------------------------------------------ */
/* Recherche, plan, création                                            */
/* ------------------------------------------------------------------ */

/** Villes desservies (origines / destinations des lignes planifiées). */
reservationsRouter.get(
  "/reservations/villes",
  ventes,
  ah(async (req, res) => {
    const lignes = await prisma.ligne.findMany({ where: coopScope(req), select: { origine: true, destination: true } });
    const m = new Map<string, { id: string; name: string; code: string }>();
    for (const l of lignes) for (const c of [l.origine, l.destination]) m.set(c.id, { id: c.id, name: c.name, code: c.code });
    res.json([...m.values()].sort((a, b) => a.name.localeCompare(b.name)));
  }),
);

reservationsRouter.get(
  "/reservations/recherche",
  ventes,
  ah(async (req, res) => {
    res.json(await rechercher(rechercheSchema.parse(req.query), coopsVisibles(req)));
  }),
);

reservationsRouter.get(
  "/reservations/departs/:id/plan",
  ventes,
  ah(async (req, res) => {
    res.json(await planDepart(String(req.params.id), coopsVisibles(req)));
  }),
);

reservationsRouter.post(
  "/reservations",
  ventes,
  ah(async (req, res) => {
    const input = reservationSchema.parse(req.body);
    const canal = z.enum(["GUICHET", "EN_LIGNE"]).default("GUICHET").parse(req.body?.canal);
    res.status(201).json(await creerReservation(input, { canal, source: canal === "GUICHET" ? "Guichet CPP-Transport" : "Vente en ligne", creePar: await nomAuteur(req), cooperativeIds: coopsVisibles(req) }));
  }),
);

/* ------------------------------------------------------------------ */
/* Liste, détail, paiement, relance, annulation                         */
/* ------------------------------------------------------------------ */

function filtreEtat(etat: string | undefined): Prisma.ReservationWhereInput {
  const now = new Date();
  switch (etat) {
    case "PAYE":
      return { statut: "CONFIRMEE", reglementStatut: "PAYE" };
    case "EN_ATTENTE":
      return { statut: "CONFIRMEE", reglementStatut: "EN_ATTENTE", OR: [{ echeance: null }, { echeance: { gte: now } }] };
    case "EN_RETARD":
      return { statut: "CONFIRMEE", reglementStatut: "EN_ATTENTE", echeance: { lt: now } };
    case "ANNULEE":
      return { statut: "ANNULEE" };
    case "A_REMBOURSER":
      return { statut: "ANNULEE", reglementStatut: "REMBOURSE" };
    default:
      return {};
  }
}

reservationsRouter.get(
  "/reservations",
  ventes,
  ah(async (req, res) => {
    const { page, pageSize, skip, take } = pagination(req);
    const s = searchParam(req);
    const q = req.query as Record<string, string | undefined>;
    const where: Prisma.ReservationWhereInput = {
      ...coopScope(req),
      ...filtreEtat(q.etat),
      ...(q.canal ? { canal: q.canal as never } : {}),
      ...(q.du || q.au ? { date: { ...(q.du ? { gte: parseDay(q.du) } : {}), ...(q.au ? { lte: parseDay(q.au) } : {}) } } : {}),
      ...(q.departureId ? { departureId: q.departureId } : {}),
      ...(s ? { OR: [{ numero: { contains: s, mode: "insensitive" } }, { clientNom: { contains: s, mode: "insensitive" } }, { clientTelephone: { contains: s } }] } : {}),
    };
    const [items, total, compteurs] = await Promise.all([
      prisma.reservation.findMany({ where, include: { ...reservationInclude, passagers: { select: { id: true } }, options: false }, orderBy: { createdAt: "desc" }, skip, take }),
      prisma.reservation.count({ where }),
      Promise.all(["EN_ATTENTE", "EN_RETARD", "PAYE", "ANNULEE"].map((e) => prisma.reservation.count({ where: { ...coopScope(req), ...filtreEtat(e) } }))),
    ]);
    res.json({
      page,
      pageSize,
      total,
      compteurs: { EN_ATTENTE: compteurs[0], EN_RETARD: compteurs[1], PAYE: compteurs[2], ANNULEE: compteurs[3] },
      items: items.map((r) => ({ ...r, nbPassagers: r.passagers.length, passagers: undefined, etat: etatReglement(r) })),
    });
  }),
);

async function trouver(req: Request) {
  const r = await prisma.reservation.findFirst({ where: { id: String(req.params.id), ...coopScope(req) }, include: reservationInclude });
  if (!r) throw new HttpError(404, "Réservation introuvable.");
  return r;
}

reservationsRouter.get(
  "/reservations/:id",
  ventes,
  ah(async (req, res) => {
    const r = await trouver(req);
    res.json({ ...r, etat: etatReglement(r) });
  }),
);

reservationsRouter.put(
  "/reservations/:id/paiement",
  ventes,
  ah(async (req, res) => {
    const r = await trouver(req);
    const { reference } = z.object({ reference: z.string().trim().min(2, "Indiquez la référence du paiement.").max(60) }).parse(req.body);
    if (r.statut === "ANNULEE") throw new HttpError(409, "Réservation annulée.");
    if (r.reglementStatut === "PAYE") throw new HttpError(409, "Réservation déjà payée.");
    const u = await prisma.reservation.update({ where: { id: r.id }, data: { reglementStatut: "PAYE", payeLe: new Date(), reference, echeance: null }, include: reservationInclude });
    res.json({ ...u, etat: etatReglement(u) });
  }),
);

/** Relance du client (SMS simulé en démonstration) pour un paiement en attente. */
reservationsRouter.post(
  "/reservations/:id/relance",
  ventes,
  ah(async (req, res) => {
    const r = await trouver(req);
    if (r.statut === "ANNULEE" || r.reglementStatut !== "EN_ATTENTE") throw new HttpError(409, "Aucun paiement en attente sur cette réservation.");
    const u = await prisma.reservation.update({ where: { id: r.id }, data: { relances: { increment: 1 }, derniereRelance: new Date() }, include: reservationInclude });
    const message = `CPP-Transport : votre réservation ${r.numero} (${r.montantTotal.toLocaleString("fr-FR")} Ar) est en attente de paiement. Merci de régler avant le départ.`;
    res.json({ ...u, etat: etatReglement(u), sms: { destinataire: r.clientTelephone, message, simule: process.env.NODE_ENV !== "production" } });
  }),
);

reservationsRouter.post(
  "/reservations/:id/annuler",
  ventes,
  ah(async (req, res) => {
    const r = await trouver(req);
    const { motif } = z.object({ motif: z.string().trim().min(3, "Indiquez le motif de l'annulation.").max(200) }).parse(req.body);
    const u = await annulerReservation(r.id, motif, await nomAuteur(req));
    res.json({ ...u, etat: etatReglement(u) });
  }),
);

/* ------------------------------------------------------------------ */
/* Statistiques                                                         */
/* ------------------------------------------------------------------ */

reservationsRouter.get(
  "/reservations-stats",
  ventes,
  ah(async (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    const au = q.au ? parseDay(q.au) : new Date(today().getTime() + 30 * 86400000);
    const du = q.du ? parseDay(q.du) : new Date(today().getTime() - 30 * 86400000);
    const rows = await prisma.reservation.findMany({
      where: { ...coopScope(req), date: { gte: du, lte: au } },
      select: { date: true, statut: true, canal: true, modeReglement: true, reglementStatut: true, echeance: true, montantTotal: true, montantOptions: true, createdAt: true, villeArrivee: { select: { name: true } }, _count: { select: { passagers: true } } },
    });
    const confirmees = rows.filter((r) => r.statut === "CONFIRMEE");
    const grp = <K extends string>(list: typeof rows, key: (r: (typeof rows)[number]) => K) => {
      const m = new Map<K, { reservations: number; passagers: number; montant: number }>();
      for (const r of list) {
        const k = key(r);
        const x = m.get(k) ?? { reservations: 0, passagers: 0, montant: 0 };
        x.reservations++;
        x.passagers += r._count.passagers;
        x.montant += r.montantTotal;
        m.set(k, x);
      }
      return [...m.entries()].map(([cle, v]) => ({ cle, ...v }));
    };
    res.json({
      du: dayKey(du),
      au: dayKey(au),
      totaux: {
        reservations: rows.length,
        confirmees: confirmees.length,
        annulees: rows.length - confirmees.length,
        tauxAnnulation: rows.length ? Math.round(((rows.length - confirmees.length) / rows.length) * 1000) / 10 : 0,
        passagers: confirmees.reduce((s, r) => s + r._count.passagers, 0),
        chiffreAffaires: confirmees.reduce((s, r) => s + r.montantTotal, 0),
        options: confirmees.reduce((s, r) => s + r.montantOptions, 0),
        encaisse: confirmees.filter((r) => r.reglementStatut === "PAYE").reduce((s, r) => s + r.montantTotal, 0),
        enAttente: confirmees.filter((r) => etatReglement(r) === "EN_ATTENTE").reduce((s, r) => s + r.montantTotal, 0),
        enRetard: confirmees.filter((r) => etatReglement(r) === "EN_RETARD").length,
      },
      parJour: grp(confirmees, (r) => dayKey(r.date)).sort((a, b) => a.cle.localeCompare(b.cle)),
      parCanal: grp(confirmees, (r) => r.canal),
      parMode: grp(confirmees, (r) => r.modeReglement),
      parDestination: grp(confirmees, (r) => r.villeArrivee.name).sort((a, b) => b.passagers - a.passagers),
    });
  }),
);

/* ------------------------------------------------------------------ */
/* Paramétrage des paiements (coopérative)                              */
/* ------------------------------------------------------------------ */

function coopCible(req: Request) {
  if (req.user!.role === "ADMIN") {
    const id = (typeof req.query.cooperativeId === "string" && req.query.cooperativeId) || req.body?.cooperativeId;
    if (!id) throw new HttpError(400, "Choisissez une coopérative.");
    return String(id);
  }
  return coopForWrite(req);
}

reservationsRouter.get(
  "/reservations-parametres",
  ventes,
  ah(async (req, res) => {
    const c = await prisma.cooperative.findUnique({ where: { id: coopCible(req) }, select: { reservationModesPaiement: true, reservationDelaiHeures: true } });
    if (!c) throw new HttpError(404, "Coopérative introuvable.");
    res.json({ modesPaiement: c.reservationModesPaiement, delaiHeures: c.reservationDelaiHeures });
  }),
);

reservationsRouter.put(
  "/reservations-parametres",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const d = z
      .object({
        modesPaiement: z.array(z.enum(["PAIEMENT_DIFFERE", "ESPECES", "MOBILE_MONEY", "VIREMENT", "BON_ACHAT"])).min(1, "Activez au moins un mode de paiement."),
        delaiHeures: z.coerce.number().int().min(1, "Délai : 1 h minimum.").max(720, "Délai : 30 jours maximum."),
      })
      .parse(req.body);
    const c = await prisma.cooperative.update({ where: { id: coopCible(req) }, data: { reservationModesPaiement: [...new Set(d.modesPaiement)], reservationDelaiHeures: d.delaiHeures } });
    res.json({ modesPaiement: c.reservationModesPaiement, delaiHeures: c.reservationDelaiHeures });
  }),
);

/* ------------------------------------------------------------------ */
/* Catalogue « Options voyage »                                         */
/* ------------------------------------------------------------------ */

const optionSchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,20}$/, "Code : 2 à 20 caractères (lettres, chiffres, tirets)."),
  libelle: z.string().trim().min(2).max(80),
  type: z.enum(["BAGAGE", "DEPOT_ARRIVEE", "RAMASSAGE", "REPAS", "AUTRE"]),
  prix: z.coerce.number().int().min(0).max(10_000_000),
  description: z.string().trim().max(300).nullable().optional(),
  actif: z.boolean().default(true),
});

reservationsRouter.get(
  "/options-voyage",
  ah(async (req, res) => {
    res.json(await prisma.optionVoyage.findMany({ where: coopScope(req), include: { cooperative: { select: { name: true } } }, orderBy: [{ type: "asc" }, { libelle: "asc" }] }));
  }),
);

reservationsRouter.post(
  "/options-voyage",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const d = optionSchema.parse(req.body);
    res.status(201).json(await prisma.optionVoyage.create({ data: { ...d, cooperativeId: coopForWrite(req, req.body?.cooperativeId) } }));
  }),
);

reservationsRouter.put(
  "/options-voyage/:id",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const o = await prisma.optionVoyage.findFirst({ where: { id: String(req.params.id), ...coopScope(req) } });
    if (!o) throw new HttpError(404, "Option introuvable.");
    // Assurance voyageur publiée par un partenaire : prix et garanties fixés par l'offre ; la coopérative peut seulement suspendre la vente
    if (o.operationId) {
      const { actif } = z.object({ actif: z.boolean() }).parse(req.body);
      return res.json(await prisma.optionVoyage.update({ where: { id: o.id }, data: { actif } }));
    }
    res.json(await prisma.optionVoyage.update({ where: { id: o.id }, data: optionSchema.parse(req.body) }));
  }),
);

/* ------------------------------------------------------------------ */
/* Planning par destination : véhicules planifiés et personnes réservées par jour */
/* ------------------------------------------------------------------ */

reservationsRouter.get(
  "/planning-destinations",
  ah(async (req, res) => {
    const mois = typeof req.query.mois === "string" && /^\d{4}-\d{2}$/.test(req.query.mois) ? req.query.mois : dayKey(today()).slice(0, 7);
    const [y, m] = mois.split("-").map(Number);
    const debut = new Date(Date.UTC(y, m - 1, 1));
    const fin = new Date(Date.UTC(y, m, 1));
    const jours = Math.round((fin.getTime() - debut.getTime()) / 86400000);
    const scope = coopScope(req);
    const [lignes, deps] = await Promise.all([
      prisma.ligne.findMany({ where: scope, include: { origine: true, destination: true }, orderBy: { destination: { name: "asc" } } }),
      prisma.planningDeparture.findMany({
        where: { ...scope, date: { gte: debut, lt: fin }, statut: { not: "ANNULE" } },
        select: {
          ligneId: true,
          date: true,
          vehiculeId: true,
          vehicule: { select: { placeMax: true } },
          template: { select: { modele: { select: { capacite: true } } } },
          planningModel: { select: { routes: { select: { ligneId: true, vehicleModel: { select: { capacite: true } } } } } },
          _count: { select: { places: true } },
        },
      }),
    ]);
    const rows = lignes.map((l) => {
      const cells = Array.from({ length: jours }, () => ({ departs: 0, vehicules: 0, places: 0, reserves: 0 }));
      for (const d of deps.filter((x) => x.ligneId === l.id)) {
        const c = cells[d.date.getUTCDate() - 1];
        c.departs++;
        if (d.vehiculeId) c.vehicules++;
        c.places += d.vehicule?.placeMax ?? d.planningModel?.routes.find((r) => r.ligneId === l.id)?.vehicleModel.capacite ?? d.template?.modele?.capacite ?? 0;
        c.reserves += d._count.places;
      }
      const tot = cells.reduce((s, c) => ({ departs: s.departs + c.departs, vehicules: s.vehicules + c.vehicules, places: s.places + c.places, reserves: s.reserves + c.reserves }), { departs: 0, vehicules: 0, places: 0, reserves: 0 });
      return { ligneId: l.id, origine: l.origine.name, destination: l.destination.name, color: l.color, jours: cells, total: tot };
    });
    res.json({ mois, jours, lignes: rows });
  }),
);
