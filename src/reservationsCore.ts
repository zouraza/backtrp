/**
 * Cœur des réservations (docs/RESERVATIONS.md), partagé par les écrans internes et l'API publique :
 *  - disponibilités : départs planifiés du jour avec véhicule affecté, places du véhicule moins places déjà réservées ;
 *  - tarifs : matrice de la ligne réseau de même trajet (enfant / standard / haute saison) + supplément premium ;
 *  - création : sièges verrouillés par contrainte d'unicité (départ, siège), paiement selon les modes activés.
 */
import { randomBytes } from "node:crypto";
import type { CanalReservation, ModeReglement, Prisma, TypePrix } from "@prisma/client";
import { z } from "zod";
import { prisma } from "./db.js";
import { HttpError } from "./auth.js";
import { dayKey, parseDay } from "./util.js";

export const today = () => new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);

export const MODE_LIBELLE: Record<ModeReglement, string> = {
  PAIEMENT_DIFFERE: "Paiement différé (PA)",
  ESPECES: "Espèces",
  MOBILE_MONEY: "Mobile Money",
  VIREMENT: "Virement",
  BON_ACHAT: "Bon d'achat",
};

/** La date tombe-t-elle dans une catégorie de vente « haute saison » active ? */
export async function hauteSaison(date: Date) {
  const c = await prisma.categorieVente.findFirst({ where: { typePrix: "HAUTE_SAISON", actif: true, dateDebut: { lte: date }, dateFin: { gte: date } } });
  return c ? c.nom : null;
}

export interface Tarif {
  ligneReseauId: string | null;
  enfant: number;
  standard: number;
  hauteSaison: number;
  supplementPremium: number;
  source: "MATRICE" | "CATALOGUE";
}

/** Tarif d'un trajet ville → ville pour une coopérative (aller : zones croissantes ; retour : décroissantes). */
export async function tarifTrajet(cooperativeId: string, origineId: string, destinationId: string, fallbackPrix: number): Promise<Tarif> {
  const lignes = await prisma.ligneReseau.findMany({
    where: { cooperativeId, actif: true, OR: [{ villeDepartId: origineId, villeArriveeId: destinationId }, { villeDepartId: destinationId, villeArriveeId: origineId }] },
    include: { zones: { orderBy: { ordre: "asc" } }, matrice: true },
  });
  for (const l of lignes) {
    if (l.zones.length === 0) continue;
    const aller = l.villeDepartId === origineId;
    const [zd, za] = aller ? [l.zones[0], l.zones[l.zones.length - 1]] : [l.zones[l.zones.length - 1], l.zones[0]];
    const c = l.matrice.find((m) => m.zoneDepartId === zd.id && m.zoneArriveeId === za.id);
    if (c) return { ligneReseauId: l.id, enfant: c.prixEnfant, standard: c.prixStandard, hauteSaison: c.prixHauteSaison, supplementPremium: l.supplementPremium, source: "MATRICE" };
  }
  const l = lignes[0];
  return { ligneReseauId: l?.id ?? null, enfant: fallbackPrix, standard: fallbackPrix, hauteSaison: fallbackPrix, supplementPremium: l?.supplementPremium ?? 0, source: "CATALOGUE" };
}

export function prixPassager(t: Tarif, tarif: TypePrix, hs: boolean, premium: boolean) {
  const base = tarif === "ENFANT" ? t.enfant : hs || tarif === "HAUTE_SAISON" ? t.hauteSaison : t.standard;
  return base + (premium ? t.supplementPremium : 0);
}

const departInclude = {
  cooperative: { select: { id: true, name: true, sigle: true, logoUrl: true } },
  ligne: { include: { origine: true, destination: true, catalogProduct: { select: { price: true } } } },
  vehicule: { include: { modele: true } },
  template: { include: { modele: true } },
  planningModel: { include: { routes: { include: { vehicleModel: true } } } },
  _count: { select: { places: true } },
} satisfies Prisma.PlanningDepartureInclude;

type DepartRow = Prisma.PlanningDepartureGetPayload<{ include: typeof departInclude }>;

/**
 * Gabarit des places d'un départ : véhicule affecté (sa capacité, son modèle) ;
 * à défaut, modèle de véhicule prévu par le modèle de planning ou le modèle d'itinéraire.
 */
export function gabarit(d: DepartRow) {
  if (d.vehicule) {
    const m = d.vehicule.modele && d.vehicule.modele.capacite === d.vehicule.placeMax ? d.vehicule.modele : null;
    return { capacite: d.vehicule.placeMax, modele: m, nomModele: d.vehicule.modele?.name ?? null, vehiculeAffecte: true };
  }
  const m = d.planningModel?.routes.find((r) => r.ligneId === d.ligneId)?.vehicleModel ?? d.template?.modele ?? null;
  return m ? { capacite: m.capacite, modele: m, nomModele: m.name, vehiculeAffecte: false } : null;
}

const optionsVehicule = (d: DepartRow) =>
  d.vehicule ? { numero: d.vehicule.numero, clim: d.vehicule.clim, classe: d.vehicule.classe, confortPlus: d.vehicule.confortPlus, modele: d.vehicule.modele?.name ?? null } : null;

export interface CriteresRecherche {
  depart: string;
  arrivee: string;
  date: string;
  clim?: boolean;
  classe?: "ECONOMIQUE" | "STANDARD" | "VIP";
  confortPlus?: boolean;
  places?: number;
}

export const rechercheSchema = z.object({
  depart: z.string().min(1, "Ville de départ obligatoire."),
  arrivee: z.string().min(1, "Ville d'arrivée obligatoire."),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date au format AAAA-MM-JJ."),
  clim: z.preprocess((v) => (v === "1" || v === "true" || v === true ? true : undefined), z.boolean().optional()),
  classe: z.enum(["ECONOMIQUE", "STANDARD", "VIP"]).optional().or(z.literal("").transform(() => undefined)),
  confortPlus: z.preprocess((v) => (v === "1" || v === "true" || v === true ? true : undefined), z.boolean().optional()),
  places: z.coerce.number().int().min(1).max(30).optional(),
});

/**
 * Anciens codes de ville remplacés par ceux du référentiel de la gare d'Amoronankona (novembre 2026) :
 * toujours acceptés pour ne pas casser les applications qui utilisent l'API de réservation.
 */
const ANCIENS_CODES: Record<string, string> = { FNR: "WFI", ATS: "AMO", ATB: "ATJ", ABL: "AMA", BHJ: "BHN" };

/** Ville par identifiant ou par code (TNR, WFI…), anciens codes compris. */
async function ville(v: string) {
  const code = v.toUpperCase();
  const c = await prisma.city.findFirst({ where: { OR: [{ id: v }, { code: ANCIENS_CODES[code] ?? code }] } });
  if (!c) throw new HttpError(400, `Ville inconnue : ${v}.`);
  return c;
}

/** Départs disponibles pour un trajet et une date, limités aux coopératives autorisées (null = toutes). */
export async function rechercher(c: CriteresRecherche, cooperativeIds: string[] | null) {
  const [o, d] = await Promise.all([ville(c.depart), ville(c.arrivee)]);
  const date = parseDay(c.date);
  if (date < today()) throw new HttpError(400, "La date de voyage est passée.");
  const deps = await prisma.planningDeparture.findMany({
    where: {
      date,
      statut: { in: ["PREVU", "AFFECTE"] },
      ...(cooperativeIds ? { cooperativeId: { in: cooperativeIds } } : {}),
      ligne: { origineId: o.id, destinationId: d.id },
      // critères de confort : seulement les départs dont le véhicule affecté y répond
      ...(c.clim || c.classe || c.confortPlus ? { vehicule: { ...(c.clim ? { clim: true } : {}), ...(c.classe ? { classe: c.classe } : {}), ...(c.confortPlus ? { confortPlus: true } : {}) } } : {}),
    },
    include: departInclude,
    orderBy: [{ heure: "asc" }, { slot: "asc" }],
  });
  const hs = await hauteSaison(date);
  const tarifs = new Map<string, Tarif>();
  const out = [];
  for (const dep of deps) {
    const key = dep.cooperativeId;
    if (!tarifs.has(key)) tarifs.set(key, await tarifTrajet(dep.cooperativeId, o.id, d.id, dep.ligne.catalogProduct.price));
    const t = tarifs.get(key)!;
    const g = gabarit(dep);
    if (!g) continue; // ni véhicule ni modèle prévu : places inconnues
    const total = g.capacite;
    const libres = Math.max(0, total - dep._count.places);
    if (c.places && libres < c.places) continue;
    out.push({
      departureId: dep.id,
      cooperative: dep.cooperative,
      date: dayKey(dep.date),
      heure: dep.heure,
      trajet: { origine: { id: o.id, name: o.name, code: o.code }, destination: { id: d.id, name: d.name, code: d.code } },
      vehicule: optionsVehicule(dep),
      modele: g.nomModele,
      places: { total, reservees: dep._count.places, libres },
      tarif: t,
      hauteSaison: hs,
      prixAdulte: hs ? t.hauteSaison : t.standard,
    });
  }
  return { trajet: { origine: o, destination: d }, date: c.date, hauteSaison: hs, departs: out };
}

/**
 * Arrêts desservis par un départ (ligne du réseau de même trajet, dans le bon sens) :
 * permet de réserver une montée ou une descente à un arrêt intermédiaire.
 */
export async function arretsDuTrajet(ligneReseauId: string | null, origineId: string) {
  if (!ligneReseauId) return [];
  const l = await prisma.ligneReseau.findUnique({ where: { id: ligneReseauId }, include: { arrets: { orderBy: { ordre: "asc" }, include: { arret: { include: { city: { select: { name: true } } } } } } } });
  if (!l) return [];
  const sens = l.villeDepartId === origineId ? "ALLER" : "RETOUR";
  return l.arrets.filter((a) => a.sens === sens).map((a) => ({ arretId: a.arretId, nom: a.arret.nom, ville: a.arret.city.name, ordre: a.ordre, distanceKm: a.distanceKm, tempsMinutes: a.tempsMinutes, lat: a.arret.lat, lng: a.arret.lng }));
}

/** Plan des sièges d'un départ : disposition du modèle, sièges pris, sièges premium, tarifs, options et paiements. */
export async function planDepart(departureId: string, cooperativeIds: string[] | null, consultation = false) {
  const dep = await prisma.planningDeparture.findFirst({
    where: { id: departureId, ...(cooperativeIds ? { cooperativeId: { in: cooperativeIds } } : {}) },
    include: { ...departInclude, places: { select: { siege: true } } },
  });
  const g = dep ? gabarit(dep) : null;
  if (!dep || !g) throw new HttpError(404, "Départ introuvable ou sans véhicule ni modèle de véhicule prévu.");
  if (!consultation && (dep.statut === "ANNULE" || dep.statut === "PARTI")) throw new HttpError(409, "Ce départ n'est plus ouvert à la réservation.");
  const m = g.modele;
  const rangees = m ? m.placesParRangee : Array.from({ length: Math.ceil(g.capacite / 4) }, (_, i) => Math.min(4, g.capacite - i * 4));
  const [t, hs, options, coop] = await Promise.all([
    tarifTrajet(dep.cooperativeId, dep.ligne.origineId, dep.ligne.destinationId, dep.ligne.catalogProduct.price),
    hauteSaison(dep.date),
    prisma.optionVoyage.findMany({ where: { cooperativeId: dep.cooperativeId, actif: true }, orderBy: [{ type: "asc" }, { libelle: "asc" }] }),
    prisma.cooperative.findUniqueOrThrow({ where: { id: dep.cooperativeId }, select: { reservationModesPaiement: true, reservationDelaiHeures: true } }),
  ]);
  const arrets = await arretsDuTrajet(t.ligneReseauId, dep.ligne.origineId);
  return {
    departureId: dep.id,
    cooperative: dep.cooperative,
    date: dayKey(dep.date),
    heure: dep.heure,
    statut: dep.statut,
    trajet: { origine: dep.ligne.origine, destination: dep.ligne.destination },
    vehicule: optionsVehicule(dep),
    modele: g.nomModele,
    schema: { avant: m?.avant ?? null, rangees, capacite: g.capacite, premium: m?.placesPremium ?? [] },
    occupes: dep.places.map((p) => p.siege).sort((a, b) => a - b),
    tarif: t,
    hauteSaison: hs,
    options,
    modesPaiement: coop.reservationModesPaiement,
    delaiPaiementHeures: coop.reservationDelaiHeures,
    arrets,
  };
}

export const reservationSchema = z.object({
  departureId: z.string().min(1),
  client: z.object({
    nom: z.string().trim().min(2, "Nom du client obligatoire.").max(80),
    telephone: z.string().trim().regex(/^\+?[0-9 ]{8,20}$/, "Téléphone du client invalide."),
    email: z.string().trim().email("Email invalide.").max(120).nullable().optional().or(z.literal("").transform(() => null)),
  }),
  passagers: z
    .array(
      z.object({
        siege: z.coerce.number().int().min(1),
        nom: z.string().trim().min(2, "Nom de chaque passager obligatoire.").max(80),
        prenom: z.string().trim().max(60).nullable().optional().transform((v) => v || null),
        telephone: z.string().trim().regex(/^\+?[0-9 ]{8,20}$/, "Téléphone d'un passager invalide.").nullable().optional().or(z.literal("").transform(() => null)),
        cin: z.string().trim().max(30).nullable().optional().transform((v) => v || null),
        tarif: z.enum(["ENFANT", "STANDARD"]).default("STANDARD"),
      }),
    )
    .min(1, "Choisissez au moins une place.")
    .max(30),
  options: z.array(z.object({ optionId: z.string(), quantite: z.coerce.number().int().min(1).max(50) })).max(20).default([]),
  modeReglement: z.enum(["PAIEMENT_DIFFERE", "ESPECES", "MOBILE_MONEY", "VIREMENT", "BON_ACHAT"]),
  reference: z.string().trim().max(60).nullable().optional(),
  arretMonteeId: z.string().nullable().optional(),
  arretDescenteId: z.string().nullable().optional(),
});
export type ReservationInput = z.infer<typeof reservationSchema>;

function numero() {
  const d = new Date();
  const ymd = `${String(d.getUTCFullYear()).slice(2)}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
  return `R${ymd}-${randomBytes(3).toString("hex").toUpperCase()}`;
}

export const reservationInclude = {
  passagers: { orderBy: { siege: "asc" } },
  options: true,
  villeDepart: { select: { id: true, name: true, code: true } },
  villeArrivee: { select: { id: true, name: true, code: true } },
  cooperative: { select: { id: true, name: true, sigle: true } },
  arretMontee: { select: { id: true, nom: true } },
  arretDescente: { select: { id: true, nom: true } },
  departure: { select: { id: true, statut: true, vehicule: { select: { numero: true } } } },
  apiClient: { select: { nom: true } },
} satisfies Prisma.ReservationInclude;

export async function creerReservation(input: ReservationInput, ctx: { canal: CanalReservation; source?: string | null; apiClientId?: string | null; creePar?: string | null; cooperativeIds: string[] | null }) {
  const plan = await planDepart(input.departureId, ctx.cooperativeIds);
  const date = parseDay(plan.date);
  if (date < today()) throw new HttpError(409, "Ce départ est passé.");
  if (!plan.modesPaiement.includes(input.modeReglement)) throw new HttpError(400, `Mode de paiement non activé par la coopérative : ${MODE_LIBELLE[input.modeReglement]}.`);
  if (input.modeReglement === "BON_ACHAT" && !input.reference) throw new HttpError(400, "Indiquez le numéro du bon d'achat.");
  const sieges = input.passagers.map((p) => p.siege);
  if (new Set(sieges).size !== sieges.length) throw new HttpError(400, "Une place est choisie deux fois.");
  if (sieges.some((s) => s > plan.schema.capacite)) throw new HttpError(400, `Ce véhicule compte ${plan.schema.capacite} places.`);
  const pris = sieges.filter((s) => plan.occupes.includes(s));
  if (pris.length) throw new HttpError(409, `Place(s) déjà réservée(s) : ${pris.join(", ")}.`);

  const hs = !!plan.hauteSaison;
  const passagers = input.passagers.map((p) => {
    const premium = plan.schema.premium.includes(p.siege);
    const tarif: TypePrix = p.tarif === "ENFANT" ? "ENFANT" : hs ? "HAUTE_SAISON" : "STANDARD";
    return { siege: p.siege, nom: p.nom, prenom: p.prenom ?? null, telephone: p.telephone ?? null, cin: p.cin ?? null, tarif, premium, prix: prixPassager(plan.tarif, tarif, hs, premium), departureId: plan.departureId };
  });
  // Gare de rattachement : bénéficiaire de la part « gare » d'une assurance voyageur
  const gareCoop = plan.options.some((x) => x.repartition)
    ? await prisma.rattachement.findFirst({ where: { cooperativeId: plan.cooperative.id, organisation: { type: "GARE", actif: true } }, select: { organisationId: true } })
    : null;
  const options = input.options.map((o) => {
    const opt = plan.options.find((x) => x.id === o.optionId);
    if (!opt) throw new HttpError(400, "Option de voyage introuvable pour cette coopérative.");
    // Assurance voyageur : une par passager, répartition enregistrée (partenaire, coopérative, gare, CPP)
    const quantite = opt.type === "ASSURANCE" ? input.passagers.length : o.quantite;
    const r = opt.repartition as { partenaireId: string; mandataireId?: string | null; commissionCoopPar?: string; partenaire: number; cooperative: number; gare: number; cpp: number } | null;
    const repartition = r
      ? { partenaireId: r.partenaireId, mandataireId: r.mandataireId ?? null, commissionCoopPar: r.commissionCoopPar ?? "MANDATAIRE", partenaire: r.partenaire * quantite, cooperative: (r.cooperative + (gareCoop ? 0 : r.gare)) * quantite, organisationId: gareCoop?.organisationId ?? null, gare: gareCoop ? r.gare * quantite : 0, cpp: r.cpp * quantite }
      : undefined;
    return { optionId: opt.id, libelle: opt.libelle, quantite, prixUnitaire: opt.prix, montant: opt.prix * quantite, ...(repartition ? { repartition } : {}) };
  });
  const ordre = (id?: string | null) => (id ? plan.arrets.find((x) => x.arretId === id)?.ordre : undefined);
  if (input.arretMonteeId && ordre(input.arretMonteeId) === undefined) throw new HttpError(400, "Arrêt de montée inconnu sur ce trajet.");
  if (input.arretDescenteId && ordre(input.arretDescenteId) === undefined) throw new HttpError(400, "Arrêt de descente inconnu sur ce trajet.");
  if (input.arretMonteeId && input.arretDescenteId && ordre(input.arretDescenteId)! <= ordre(input.arretMonteeId)!) throw new HttpError(400, "L'arrêt de descente doit suivre l'arrêt de montée.");
  const montantBillets = passagers.reduce((s, p) => s + p.prix, 0);
  const montantOptions = options.reduce((s, o) => s + o.montant, 0);
  // Espèces : encaissé au guichet. Mobile Money, virement, bon : payé si la référence est fournie. Sinon en attente jusqu'à l'échéance.
  const paye = input.modeReglement === "ESPECES" || (input.modeReglement !== "PAIEMENT_DIFFERE" && !!input.reference);
  const now = new Date();
  const dep = await prisma.planningDeparture.findUniqueOrThrow({ where: { id: plan.departureId }, select: { cooperativeId: true, heure: true, ligne: { select: { origineId: true, destinationId: true } } } });

  for (let essai = 0; essai < 3; essai++) {
    try {
      return await prisma.reservation.create({
        data: {
          numero: numero(),
          cooperativeId: dep.cooperativeId,
          departureId: plan.departureId,
          ligneReseauId: plan.tarif.ligneReseauId,
          date,
          heure: dep.heure,
          villeDepartId: dep.ligne.origineId,
          villeArriveeId: dep.ligne.destinationId,
          arretMonteeId: input.arretMonteeId ?? null,
          arretDescenteId: input.arretDescenteId ?? null,
          canal: ctx.canal,
          source: ctx.source ?? null,
          apiClientId: ctx.apiClientId ?? null,
          clientNom: input.client.nom,
          clientTelephone: input.client.telephone,
          clientEmail: input.client.email ?? null,
          modeReglement: input.modeReglement,
          reglementStatut: paye ? "PAYE" : "EN_ATTENTE",
          payeLe: paye ? now : null,
          reference: input.reference ?? null,
          echeance: paye ? null : new Date(now.getTime() + plan.delaiPaiementHeures * 3600000),
          hauteSaison: hs,
          montantBillets,
          montantOptions,
          montantTotal: montantBillets + montantOptions,
          creePar: ctx.creePar ?? null,
          passagers: { create: passagers },
          options: { create: options },
        },
        include: reservationInclude,
      });
    } catch (e) {
      if (e && typeof e === "object" && (e as { code?: string }).code === "P2002") {
        const target = String(((e as { meta?: { target?: unknown } }).meta)?.target ?? "");
        if (target.includes("numero")) continue; // numéro déjà pris : on retire
        throw new HttpError(409, "Une des places vient d'être réservée par quelqu'un d'autre : choisissez-en une autre.");
      }
      throw e;
    }
  }
  throw new HttpError(500, "Impossible d'attribuer un numéro de réservation.");
}

/** Annulation : libère les sièges ; un paiement déjà reçu passe « à rembourser ». */
export async function annulerReservation(id: string, motif: string, par: string | null) {
  const r = await prisma.reservation.findUniqueOrThrow({ where: { id } });
  if (r.statut === "ANNULEE") throw new HttpError(409, "Réservation déjà annulée.");
  await prisma.$transaction([
    prisma.reservationPassager.updateMany({ where: { reservationId: id }, data: { departureId: null } }),
    prisma.reservation.update({
      where: { id },
      data: { statut: "ANNULEE", annuleLe: new Date(), annulePar: par, motifAnnulation: motif, reglementStatut: r.reglementStatut === "PAYE" ? "REMBOURSE" : r.reglementStatut, echeance: null },
    }),
  ]);
  return prisma.reservation.findUniqueOrThrow({ where: { id }, include: reservationInclude });
}

/** Statut de paiement affiché : « en retard » si l'échéance est dépassée. */
export function etatReglement(r: { statut: string; reglementStatut: string; echeance: Date | null }) {
  if (r.statut === "ANNULEE") return r.reglementStatut === "REMBOURSE" ? "A_REMBOURSER" : "ANNULEE";
  if (r.reglementStatut === "PAYE") return "PAYE";
  return r.echeance && r.echeance < new Date() ? "EN_RETARD" : "EN_ATTENTE";
}
