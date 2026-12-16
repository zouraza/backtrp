/**
 * API publique de réservation v1 (sites et applications tiers) — authentification par en-tête « X-API-Key ».
 * Les tiers et leurs clés sont gérés par le super admin CPP (menu Gestion des API) ; une clé peut être limitée
 * à certaines coopératives, à des adresses IP, à un quota journalier, à une limite par minute et à des modes de paiement.
 * Chaque appel authentifié est journalisé (statistiques, rapports, facturation). Documentation : docs/API-TIERS.md.
 *
 *   GET  /api/public/v1/moi
 *   GET  /api/public/v1/cooperatives
 *   GET  /api/public/v1/cooperatives/:cooperativeId/lignes
 *   GET  /api/public/v1/chauffeurs[?cooperativeId=&search=&type=CHAUFFEUR|RECEVEUR&page=&taille=]
 *   GET  /api/public/v1/vehicules[?cooperativeId=&search=&statut=&page=&taille=]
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
import { syncApiAppel, syncApiClientUpdate } from "../apiParseSync.js";
import { findAllParse, type ParseObject } from "../parse.js";
import { normaliserActivite, typesLignesParse } from "../activites.js";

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
    const data = { legacyId: `${clientId}-${Date.now()}-${Math.random().toString(16).slice(2)}`, clientId, methode: req.method, route, statut: res.statusCode, dureeMs: Date.now() - debut, ip: ipNormalisee(req.ip) || null, erreur };
    syncApiAppel(data)
      .catch(() => undefined);
  });
}

async function authCle(req: Request, res: Response, next: NextFunction) {
  try {
    const cle = req.header("x-api-key") ?? "";
    const m = /^cpp_([a-f0-9]{8})_[a-f0-9]{48}$/.exec(cle);
    const clients = m ? await findAllParse<ParseObject & Record<string, any>>("CppApiClient", { prefixe: m[1] }) : [];
    const c = clients[0] ?? null;
    if (!c || c.cleHash !== hashCle(cle)) throw new HttpError(401, "Clé d'API invalide.");
    const clientId = String(c.legacyId ?? c.objectId);
    journaliser(req, res, clientId);
    if (!c.actif) throw new HttpError(403, c.motifSuspension ? `Clé d'API suspendue : ${c.motifSuspension}` : "Clé d'API désactivée.");
    const ipAutorisees = Array.isArray(c.ipAutorisees) ? c.ipAutorisees : [];
    const cooperativeIds = Array.isArray(c.cooperativeIds) ? c.cooperativeIds.map(String) : [];
    const modesPaiement = Array.isArray(c.modesPaiement) ? c.modesPaiement as ModeReglement[] : [];
    const limiteMinute = Number(c.limiteMinute ?? 120);
    const quotaJour = c.quotaJour == null ? null : Number(c.quotaJour);
    if (ipAutorisees.length && !ipAutorisees.includes(ipNormalisee(req.ip))) throw new HttpError(403, "Adresse IP non autorisée pour cette clé.");
    res.setHeader("X-RateLimit-Limit", String(limiteMinute));
    try {
      res.setHeader("X-RateLimit-Remaining", String(limiterMinute(clientId, limiteMinute)));
    } catch (e) {
      res.setHeader("Retry-After", "60");
      throw e;
    }
    if (quotaJour) {
      const minuit = new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
      const appels = await findAllParse<ParseObject & Record<string, any>>("CppApiAppel", { clientId });
      const n = appels.filter((a) => new Date(String(a.date ?? a.createdAt ?? 0)).getTime() >= minuit.getTime()).length;
      if (n >= quotaJour) throw new HttpError(429, `Quota journalier de ${quotaJour} appels atteint.`);
      res.setHeader("X-Quota-Restant", String(quotaJour - n - 1));
    }
    await syncApiClientUpdate(clientId, { appels: { __op: "Increment", amount: 1 }, dernierAppel: new Date() });
    req.apiClient = { id: clientId, nom: String(c.nom ?? ""), cooperativeIds, modesPaiement, quotaJour, limiteMinute };
    next();
  } catch (e) {
    next(e);
  }
}
apiPubliqueRouter.use(authCle);

const coops = (req: Request) => (req.apiClient!.cooperativeIds.length ? req.apiClient!.cooperativeIds : null);
const filtreCoop = (req: Request) => (coops(req) ? { cooperativeId: { in: coops(req)! } } : {});

/** Coopératives et lignes visibles par un tiers pour l'activité taxi-brousse. */
const filtreTaxiBrousse = (req: Request) => ({
  active: true,
  typesLignes: { has: "TAXI_BROUSSE" as const },
  ...(coops(req) ? { id: { in: coops(req)! } } : {}),
});

function estTaxiBrousse(value: unknown) {
  return typesLignesParse(value).some((x) => normaliserActivite(x) === "TAXI_BROUSSE") || normaliserActivite(value) === "TAXI_BROUSSE";
}

function estCooperativeActive(c: Record<string, any>) {
  return c.active !== false && c.actif !== false && estTaxiBrousse(c.typesLignes);
}

function parseId(value: unknown) {
  return value && typeof value === "object" ? String((value as { objectId?: unknown }).objectId ?? "") : String(value ?? "");
}

function parseIds(value: unknown) {
  if (Array.isArray(value)) return value.map(parseId).filter(Boolean);
  const id = parseId(value);
  return id ? [id] : [];
}

function appartientAuxCooperatives(row: Record<string, any>, cooperativeIds: string[] | null, cooperativeId?: string) {
  const ids = parseIds(row.cooperativeId ?? row.cooperative ?? row.coopId);
  if (cooperativeId && !ids.includes(cooperativeId)) return false;
  return !cooperativeIds || ids.some((id) => cooperativeIds.includes(id));
}

function texteRecherche(row: Record<string, any>) {
  return [row.nom, row.prenom, row.numero, row.immatriculation, row.marque, row.modele, row.name]
    .filter((value) => typeof value === "string")
    .join(" ")
    .toLocaleLowerCase();
}

function paginationPublique(req: Request) {
  return z.object({
    page: z.coerce.number().int().min(1).default(1),
    taille: z.coerce.number().int().min(1).max(100).default(20),
    search: z.string().trim().max(100).optional(),
    cooperativeId: z.string().trim().min(1).optional(),
  }).parse(req.query);
}

const typeChauffeurParam = z.enum(["CHAUFFEUR", "RECEVEUR"]).optional();

/** Chauffeurs et véhicules exposés aux applications partenaires, depuis les classes Parse métier. */
apiPubliqueRouter.get(
  "/chauffeurs",
  ah(async (req, res) => {
    const q = paginationPublique(req);
    const type = typeChauffeurParam.parse(req.query.type ?? req.query.fonction);
    const rows = await findAllParse<ParseObject & Record<string, any>>("CppChauffeur");
    const search = q.search?.toLocaleLowerCase();
    const filtered = rows
      .filter((row) => appartientAuxCooperatives(row, coops(req), q.cooperativeId))
      .filter((row) => !type || String(row.fonction ?? row.type ?? "CHAUFFEUR").toUpperCase() === type)
      .filter((row) => !search || texteRecherche(row).includes(search))
      .sort((a, b) => `${a.nom ?? ""} ${a.prenom ?? ""}`.localeCompare(`${b.nom ?? ""} ${b.prenom ?? ""}`));
    const items = filtered.slice((q.page - 1) * q.taille, q.page * q.taille).map((row) => ({
      id: row.objectId,
      cooperativeId: parseId(row.cooperativeId ?? row.cooperative),
      nom: row.nom ?? null,
      prenom: row.prenom ?? null,
      telephone: row.telephone ?? null,
      fonction: row.fonction ?? "CHAUFFEUR",
      statut: row.statut ?? "ACTIF",
    }));
    res.json({ items, total: filtered.length, page: q.page, taille: q.taille });
  }),
);

apiPubliqueRouter.get(
  "/vehicules",
  ah(async (req, res) => {
    const q = paginationPublique(req);
    const statut = typeof req.query.statut === "string" ? req.query.statut : undefined;
    const rows = await findAllParse<ParseObject & Record<string, any>>("CppTransportVehicule");
    const search = q.search?.toLocaleLowerCase();
    const filtered = rows
      .filter((row) => appartientAuxCooperatives(row, coops(req), q.cooperativeId))
      .filter((row) => String(row.type ?? row.typeActivite ?? "").toUpperCase().replace(/[-\s]/g, "_") === "TAXI_BROUSSE")
      .filter((row) => !statut || String(row.statut ?? row.etat ?? "") === statut)
      .filter((row) => !search || texteRecherche(row).includes(search))
      .sort((a, b) => String(a.numero ?? a.immatriculation ?? "").localeCompare(String(b.numero ?? b.immatriculation ?? "")));
    const items = filtered.slice((q.page - 1) * q.taille, q.page * q.taille).map((row) => ({
      id: row.objectId,
      cooperativeId: parseId(row.cooperativeId ?? row.cooperative),
      numero: row.numero ?? row.immatriculation ?? null,
      marque: row.marque ?? null,
      modele: row.modele ?? row.name ?? null,
      placeMax: row.placeMax ?? row.capacite ?? null,
      statut: row.statut ?? row.etat ?? null,
      type: row.type ?? row.typeActivite ?? null,
      photoUrl: row.photoUrl ?? row.photoAvantUrl ?? null,
    }));
    res.json({ items, total: filtered.length, page: q.page, taille: q.taille });
  }),
);

function prixLigne(l: Record<string, any>) {
  const direct = [l.price, l.prix, l.prixStandard, l.tarif, l.tarifStandard].find((v) => typeof v === "number" && Number.isFinite(v));
  if (typeof direct === "number") return direct;
  const cellules = Array.isArray(l.matrice) ? l.matrice : [];
  const cellule = cellules.find((c: any) => typeof c?.prixStandard === "number" || typeof c?.price === "number" || typeof c?.prix === "number");
  return cellule?.prixStandard ?? cellule?.price ?? cellule?.prix ?? null;
}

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

/** Coopératives actives qui proposent l'activité taxi-brousse. */
apiPubliqueRouter.get(
  "/cooperatives",
  ah(async (req, res) => {
    const autorisees = coops(req);
    const rows = await findAllParse<ParseObject & Record<string, any>>("CppCooperative");
    const cooperatives = rows.filter((c) => estCooperativeActive(c) && (!autorisees || autorisees.includes(c.objectId) || autorisees.includes(String(c.legacyId ?? ""))))
      .map((c) => ({ id: c.objectId, name: String(c.name ?? ""), sigle: c.sigle ?? null, logoUrl: c.logoUrl ?? null, phone: c.phone ?? null, email: c.email ?? null }))
      .filter((c) => c.name)
      .sort((a, b) => a.name.localeCompare(b.name));
    res.json(cooperatives);
  }),
);

/** Lignes taxi-brousse actives d'une coopérative accessible. */
apiPubliqueRouter.get(
  "/cooperatives/:cooperativeId/lignes",
  ah(async (req, res) => {
    const cooperativeId = String(req.params.cooperativeId);
    const autorisees = coops(req);
    const cooperatives = await findAllParse<ParseObject & Record<string, any>>("CppCooperative");
    const cooperative = cooperatives.find((c) => (c.objectId === cooperativeId || String(c.legacyId ?? "") === cooperativeId) && estCooperativeActive(c) && (!autorisees || autorisees.includes(c.objectId) || autorisees.includes(String(c.legacyId ?? ""))));
    if (!cooperative) throw new HttpError(404, "Cooperative taxi-brousse introuvable.");

    const [rows, cities] = await Promise.all([
      findAllParse<ParseObject & Record<string, any>>("CppLigneTaxibrousse"),
      findAllParse<ParseObject & Record<string, any>>("CppVille"),
    ]);
    const villes = new Map(cities.flatMap((c) => [
      [c.objectId, c],
      [String(c.prismaId ?? ""), c],
      [String(c.id ?? ""), c],
      [String(c.code ?? "").toUpperCase(), c],
    ] as [string, Record<string, any>][]).filter(([id]) => id));
    const ville = (value: unknown, fallbackId?: unknown, fallbackName?: unknown) => {
      const id = parseId(value) || String(fallbackId ?? "");
      const name = String(fallbackName ?? "").trim().toLocaleLowerCase();
      const c = villes.get(id) ?? villes.get(id.toUpperCase())
        ?? (name ? cities.find((x) => String(x.name ?? x.nom ?? x.libelle ?? "").trim().toLocaleLowerCase().includes(name)) : undefined);
      return c ? { id: c.objectId, name: String(c.name ?? c.nom ?? c.libelle ?? ""), code: String(c.code ?? "") } : null;
    };
    const lignes = rows.filter((l) => (String(l.cooperativeId ?? l.cooperative?.objectId ?? "") === cooperativeId || String(l.cooperativeId ?? l.cooperative?.legacyId ?? "") === String(cooperative.objectId) || String(l.cooperativeId ?? "") === String(cooperative.legacyId ?? "")) && l.active !== false && l.actif !== false && (!l.type || normaliserActivite(l.type) === "TAXI_BROUSSE"))
      .map((l) => {
        // Les anciennes lignes Parse ne contiennent parfois que `code: TNR->ATJ`.
        const [codeDepart, codeArrivee] = String(l.code ?? "").split(/\s*(?:->|→)\s*/);
        // Certaines anciennes lignes utilisent `Destination: "TANA - ANTSIRABE"`
        // et un ancien code ville (`ATJ`). La ville Parse est alors retrouvée par son nom.
        const destinationDescription = String(l.Destination ?? l.destinationDescription ?? "").trim();
        const destinationNom = destinationDescription.split(/\s*(?:-|→)\s*/).pop()?.trim() ?? "";
        const arrivee = ville(l.villeArrivee ?? l.destination, l.villeArriveeId ?? l.destinationId ?? codeArrivee, destinationNom);
        const depart = ville(l.villeDepart ?? l.origine, l.villeDepartId ?? l.origineId ?? codeDepart);
        const prix = prixLigne(l);
        return {
          id: l.objectId,
          code: l.code ?? null,
          // Pour l'API publique, le nom de la ligne est la destination.
          nom: arrivee?.name || l.villeArriveeNom || destinationNom || l.nom || l.name || "",
          // Le libellé court public correspond à la description de la ligne.
          libelleCourt: l.description ?? l.descriptionLigne ?? l.Destination ?? l.libelleCourt ?? l.libelle ?? "",
          ...(prix != null ? { price: prix } : {}),
          distanceKm: l.distanceKm ?? null,
          dureeMinutes: l.dureeMinutes ?? null,
          retourActif: l.retourActif !== false,
          villeDepart: depart ?? l.villeDepart ?? l.origine ?? null,
          villeArrivee: arrivee ?? l.villeArrivee ?? l.destination ?? null,
        };
      })
      .sort((a, b) => a.nom.localeCompare(b.nom));
    res.json(lignes);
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
