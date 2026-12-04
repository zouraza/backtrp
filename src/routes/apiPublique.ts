/**
 * API publique de réservation v1 (sites et applications tiers) — authentification par en-tête « X-API-Key ».
 * Les tiers et leurs clés sont gérés par le super admin CPP (menu Gestion des API) ; une clé peut être limitée
 * à certaines coopératives, à des adresses IP, à un quota journalier, à une limite par minute et à des modes de paiement.
 * Chaque appel authentifié est journalisé (statistiques, rapports, facturation). Documentation : docs/API-TIERS.md.
 *
 *   GET  /api/public/v1/moi
 *   GET  /api/public/v1/villes
 *   GET  /api/public/v1/trajets?depart=TNR
 *   GET  /api/public/v1/disponibilites?depart=TNR&arrivee=WFI&date=2026-12-01[&places=2&clim=1&classe=VIP&confortPlus=1]
 *   GET  /api/public/v1/departs/:id/plan
 *   POST /api/public/v1/reservations
 *   GET  /api/public/v1/reservations[?du=&au=&statut=&page=&taille=]
 *   GET  /api/public/v1/reservations/:numero
 *   POST /api/public/v1/reservations/:numero/paiement
 *   POST /api/public/v1/reservations/:numero/annuler
 */
import { Router, type NextFunction, type Request, type Response } from "express";
import type { ModeReglement, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db.js";
import { HttpError } from "../auth.js";
import { ah } from "../util.js";
import { annulerReservation, creerReservation, etatReglement, planDepart, rechercheSchema, rechercher, reservationInclude, reservationSchema } from "../reservationsCore.js";
import { hashCle, ipNormalisee, limiterMinute } from "../apiTiers.js";

export const apiPubliqueRouter = Router();

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      apiClient?: { id: string; nom: string; cooperativeIds: string[]; modesPaiement: ModeReglement[]; quotaJour: number | null; limiteMinute: number };
    }
  }
}

/** Journalise l'appel à la fin de la réponse (route, statut, durée, IP, message d'erreur). */
function journaliser(req: Request, res: Response, clientId: string) {
  const debut = Date.now();
  let erreur: string | null = null;
  const json = res.json.bind(res);
  res.json = (body: unknown) => {
    if (res.statusCode >= 400 && body && typeof body === "object" && "error" in body) erreur = String((body as { error: unknown }).error).slice(0, 300);
    return json(body);
  };
  res.on("finish", () => {
    const route = req.route?.path ? String(req.route.path) : req.path;
    prisma.apiAppel
      .create({ data: { clientId, methode: req.method, route, statut: res.statusCode, dureeMs: Date.now() - debut, ip: ipNormalisee(req.ip) || null, erreur } })
      .catch(() => undefined);
  });
}

async function authCle(req: Request, res: Response, next: NextFunction) {
  try {
    const cle = req.header("x-api-key") ?? "";
    const m = /^cpp_([a-f0-9]{8})_[a-f0-9]{48}$/.exec(cle);
    const c = m ? await prisma.apiClient.findUnique({ where: { prefixe: m[1] } }) : null;
    if (!c || c.cleHash !== hashCle(cle)) throw new HttpError(401, "Clé d'API invalide.");
    journaliser(req, res, c.id);
    if (!c.actif) throw new HttpError(403, c.motifSuspension ? `Clé d'API suspendue : ${c.motifSuspension}` : "Clé d'API désactivée.");
    if (c.ipAutorisees.length && !c.ipAutorisees.includes(ipNormalisee(req.ip))) throw new HttpError(403, "Adresse IP non autorisée pour cette clé.");
    res.setHeader("X-RateLimit-Limit", String(c.limiteMinute));
    try {
      res.setHeader("X-RateLimit-Remaining", String(limiterMinute(c.id, c.limiteMinute)));
    } catch (e) {
      res.setHeader("Retry-After", "60");
      throw e;
    }
    if (c.quotaJour) {
      const minuit = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
      const n = await prisma.apiAppel.count({ where: { clientId: c.id, date: { gte: minuit } } });
      if (n >= c.quotaJour) throw new HttpError(429, `Quota journalier de ${c.quotaJour} appels atteint.`);
      res.setHeader("X-Quota-Restant", String(c.quotaJour - n - 1));
    }
    await prisma.apiClient.update({ where: { id: c.id }, data: { appels: { increment: 1 }, dernierAppel: new Date() } });
    req.apiClient = { id: c.id, nom: c.nom, cooperativeIds: c.cooperativeIds, modesPaiement: c.modesPaiement, quotaJour: c.quotaJour, limiteMinute: c.limiteMinute };
    next();
  } catch (e) {
    next(e);
  }
}
apiPubliqueRouter.use(authCle);

const coops = (req: Request) => (req.apiClient!.cooperativeIds.length ? req.apiClient!.cooperativeIds : null);
const filtreCoop = (req: Request) => (coops(req) ? { cooperativeId: { in: coops(req)! } } : {});

/** Réponse publique : jamais de champ interne (auteur, coopérative complète…). */
function publique(r: Awaited<ReturnType<typeof creerReservation>>) {
  return {
    numero: r.numero,
    statut: r.statut,
    paiement: { mode: r.modeReglement, etat: etatReglement(r), echeance: r.echeance, reference: r.reference },
    date: r.date.toISOString().slice(0, 10),
    heure: r.heure,
    trajet: { depart: r.villeDepart, arrivee: r.villeArrivee },
    cooperative: { nom: r.cooperative.name, sigle: r.cooperative.sigle },
    vehicule: r.departure?.vehicule?.numero ?? null,
    client: { nom: r.clientNom, telephone: r.clientTelephone },
    passagers: r.passagers.map((p) => ({ siege: p.siege, nom: p.nom, tarif: p.tarif, premium: p.premium, prix: p.prix })),
    options: r.options.map((o) => ({ libelle: o.libelle, quantite: o.quantite, montant: o.montant })),
    montants: { billets: r.montantBillets, options: r.montantOptions, total: r.montantTotal },
    creeeLe: r.createdAt,
  };
}

/** Le tiers : coopératives accessibles, limites et usage du jour. */
apiPubliqueRouter.get(
  "/moi",
  ah(async (req, res) => {
    const c = req.apiClient!;
    const minuit = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
    const [appelsAujourdhui, cooperatives] = await Promise.all([
      prisma.apiAppel.count({ where: { clientId: c.id, date: { gte: minuit } } }),
      prisma.cooperative.findMany({ where: coops(req) ? { id: { in: coops(req)! } } : { lignes: { some: {} } }, select: { name: true, sigle: true }, orderBy: { name: "asc" } }),
    ]);
    res.json({ nom: c.nom, cooperatives, modesPaiement: c.modesPaiement.length ? c.modesPaiement : "selon la coopérative", limites: { parMinute: c.limiteMinute, parJour: c.quotaJour }, appelsAujourdhui });
  }),
);

/** Villes de départ et d'arrivée desservies par les coopératives accessibles. */
apiPubliqueRouter.get(
  "/villes",
  ah(async (req, res) => {
    const lignes = await prisma.ligne.findMany({ where: filtreCoop(req), select: { origineId: true, destinationId: true } });
    const ids = [...new Set(lignes.flatMap((l) => [l.origineId, l.destinationId]))];
    res.json(await prisma.city.findMany({ where: { id: { in: ids }, actif: true }, select: { code: true, name: true, region: true }, orderBy: { name: "asc" } }));
  }),
);

/** Destinations au départ d'une ville (code), avec les coopératives qui les desservent. */
apiPubliqueRouter.get(
  "/trajets",
  ah(async (req, res) => {
    const depart = z.string().trim().min(2, "Paramètre depart obligatoire (code ville).").parse(req.query.depart).toUpperCase();
    const lignes = await prisma.ligne.findMany({
      where: { ...filtreCoop(req), origine: { code: depart } },
      select: { origine: { select: { code: true, name: true } }, destination: { select: { code: true, name: true } }, cooperative: { select: { name: true, sigle: true } } },
    });
    const parDest = new Map<string, { arrivee: { code: string; name: string }; cooperatives: { name: string; sigle: string | null }[] }>();
    for (const l of lignes) {
      const t = parDest.get(l.destination.code) ?? (parDest.set(l.destination.code, { arrivee: l.destination, cooperatives: [] }), parDest.get(l.destination.code)!);
      if (!t.cooperatives.some((c) => c.name === l.cooperative.name)) t.cooperatives.push(l.cooperative);
    }
    res.json({ depart: lignes[0]?.origine ?? { code: depart }, trajets: [...parDest.values()].sort((a, b) => a.arrivee.name.localeCompare(b.arrivee.name)) });
  }),
);

apiPubliqueRouter.get(
  "/disponibilites",
  ah(async (req, res) => {
    res.json(await rechercher(rechercheSchema.parse(req.query), coops(req)));
  }),
);

apiPubliqueRouter.get(
  "/departs/:id/plan",
  ah(async (req, res) => {
    const p = await planDepart(String(req.params.id), coops(req));
    const modes = req.apiClient!.modesPaiement;
    res.json({ ...p, modesPaiement: modes.length ? p.modesPaiement.filter((m) => modes.includes(m)) : p.modesPaiement });
  }),
);

apiPubliqueRouter.post(
  "/reservations",
  ah(async (req, res) => {
    const input = reservationSchema.parse(req.body);
    const modes = req.apiClient!.modesPaiement;
    if (modes.length && !modes.includes(input.modeReglement)) throw new HttpError(400, `Mode de paiement non autorisé pour ce tiers. Modes autorisés : ${modes.join(", ")}.`);
    const r = await creerReservation(input, { canal: "API", source: req.apiClient!.nom, apiClientId: req.apiClient!.id, creePar: `API ${req.apiClient!.nom}`, cooperativeIds: coops(req) });
    res.status(201).json(publique(r));
  }),
);

/** Réservations du tiers (les siennes seulement), paginées. */
apiPubliqueRouter.get(
  "/reservations",
  ah(async (req, res) => {
    const q = z
      .object({
        du: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        au: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        statut: z.enum(["CONFIRMEE", "ANNULEE"]).optional(),
        page: z.coerce.number().int().min(1).default(1),
        taille: z.coerce.number().int().min(1).max(100).default(20),
      })
      .parse(req.query);
    const where: Prisma.ReservationWhereInput = {
      apiClientId: req.apiClient!.id,
      ...(q.statut ? { statut: q.statut } : {}),
      ...(q.du || q.au ? { date: { ...(q.du ? { gte: new Date(`${q.du}T00:00:00Z`) } : {}), ...(q.au ? { lte: new Date(`${q.au}T00:00:00Z`) } : {}) } } : {}),
    };
    const [total, items] = await Promise.all([
      prisma.reservation.count({ where }),
      prisma.reservation.findMany({ where, include: reservationInclude, orderBy: { createdAt: "desc" }, skip: (q.page - 1) * q.taille, take: q.taille }),
    ]);
    res.json({ total, page: q.page, taille: q.taille, items: items.map(publique) });
  }),
);

async function parNumero(req: Request) {
  const r = await prisma.reservation.findFirst({ where: { numero: String(req.params.numero), apiClientId: req.apiClient!.id }, include: reservationInclude });
  if (!r) throw new HttpError(404, "Réservation introuvable.");
  return r;
}

apiPubliqueRouter.get(
  "/reservations/:numero",
  ah(async (req, res) => {
    res.json(publique(await parNumero(req)));
  }),
);

/** Paiement encaissé par le tiers (Mobile Money, virement…) : la réservation passe « payée ». */
apiPubliqueRouter.post(
  "/reservations/:numero/paiement",
  ah(async (req, res) => {
    const r = await parNumero(req);
    const { reference } = z.object({ reference: z.string().trim().min(2, "Indiquez la référence du paiement.").max(60) }).parse(req.body ?? {});
    if (r.statut === "ANNULEE") throw new HttpError(409, "Réservation annulée.");
    if (r.reglementStatut === "PAYE") throw new HttpError(409, "Réservation déjà payée.");
    const u = await prisma.reservation.update({ where: { id: r.id }, data: { reglementStatut: "PAYE", payeLe: new Date(), reference, echeance: null }, include: reservationInclude });
    res.json(publique(u));
  }),
);

apiPubliqueRouter.post(
  "/reservations/:numero/annuler",
  ah(async (req, res) => {
    const r = await parNumero(req);
    const { motif } = z.object({ motif: z.string().trim().min(3).max(200).default("Annulée par l'application partenaire") }).parse(req.body ?? {});
    res.json(publique(await annulerReservation(r.id, motif, `API ${req.apiClient!.nom}`)));
  }),
);
