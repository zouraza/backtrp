/**
 * Menu Départs (docs/DEPARTS.md) : gestion d'un départ (stats, schéma, passagers, annulation),
 * départ imminent → manifeste (ordre de mission) + demande de versement selon les règles du véhicule,
 * clôture → demande de quitus traitée par l'ATT (papiers contrôlés automatiquement, contrôles visuels),
 * validation avec QR, liens de partage (WhatsApp) et impression.
 */
import { Router, type Request } from "express";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { CanalReservation, Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { coopScope, HttpError, requireAuth, requireRole } from "../auth.js";
import { ah, dayKey, pagination, searchParam } from "../util.js";
import { annulerReservation, arretsDuTrajet, gabarit, planDepart } from "../reservationsCore.js";
import { commissionsConsolidees, repartition, type CanalSimu } from "../commissions.js";
import { docState } from "./vehicules.js";
import { findAllParse, type ParseObject } from "../parse.js";

export const departsRouter = Router();
export const partageRouter = Router(); // public : /api/partage/*
departsRouter.use(requireAuth);
type ParseRow = ParseObject & Record<string, any>;

function parseDepartureDate(value: unknown) {
  const raw = String(value ?? "").trim();
  const match = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  return match ? `${match[3]}-${match[2]}-${match[1]}T${match[4] ?? "00"}:${match[5] ?? "00"}:${match[6] ?? "00"}` : raw;
}

const gestion = requireRole("ADMIN", "COOPERATIVE", "AGENT");
const jeton = () => randomBytes(18).toString("base64url");
const code = (prefixe: string) => {
  const d = new Date();
  return `${prefixe}-${String(d.getUTCFullYear()).slice(2)}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}-${randomBytes(2).toString("hex").toUpperCase()}`;
};

async function nomAuteur(req: Request) {
  const u = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { displayName: true, username: true } });
  return u?.displayName ?? u?.username ?? null;
}

/** Téléphone masqué : 5 premiers caractères et 2 derniers (en clair pour le super admin). */
export function masquerTel(t: string | null | undefined, enClair: boolean) {
  if (!t) return null;
  if (enClair) return t;
  const c = t.replace(/\s+/g, "");
  return c.length <= 7 ? c : `${c.slice(0, 5)}${"•".repeat(Math.max(3, c.length - 7))}${c.slice(-2)}`;
}
/** « J. RAKOTO » : initiale du prénom et nom. */
export function nomPassager(p: { nom: string; prenom: string | null }) {
  if (p.prenom) return `${p.prenom.trim()[0]?.toUpperCase()}. ${p.nom.toUpperCase()}`;
  return p.nom;
}

const departInclude = {
  cooperative: { select: { id: true, name: true, sigle: true, logoUrl: true, phone: true } },
  ligne: { include: { origine: true, destination: true, catalogProduct: { select: { price: true } } } },
  vehicule: { include: { modele: true, organisationVersement: { select: { nom: true, sigle: true } }, documents: true } },
  chauffeur: { select: { id: true, nom: true, prenom: true, telephone: true, numeroPermis: true, categoriePermis: true } },
  template: { include: { modele: true } },
  planningModel: { include: { routes: { include: { vehicleModel: true } } } },
  manifeste: { select: { id: true, numero: true, jeton: true, createdAt: true } },
  versement: { select: { id: true, numero: true, statut: true, recette: true, verseLe: true } },
  _count: { select: { places: true } },
} satisfies Prisma.PlanningDepartureInclude;

async function trouverDepart(req: Request) {
  const d = await prisma.planningDeparture.findFirst({ where: { id: String(req.params.id), ...coopScope(req) }, include: departInclude });
  if (!d) throw new HttpError(404, "Départ introuvable.");
  return d;
}

const reservationsDu = (departureId: string) =>
  prisma.reservation.findMany({
    where: { departureId, statut: "CONFIRMEE" },
    include: { passagers: { orderBy: { siege: "asc" } }, arretMontee: { select: { id: true, nom: true } }, arretDescente: { select: { id: true, nom: true } } },
    orderBy: { createdAt: "asc" },
  });

/* ------------------------------------------------------------------ */
/* Gestion d'un départ                                                  */
/* ------------------------------------------------------------------ */

departsRouter.get(
  "/departs/:id",
  gestion,
  ah(async (req, res) => {
    const d = await trouverDepart(req);
    const admin = req.user!.role === "ADMIN";
    const g = gabarit(d);
    const capacite = g?.capacite ?? 0;
    const [resas, quitus] = await Promise.all([reservationsDu(d.id), d.manifeste ? prisma.quitus.findUnique({ where: { manifestId: d.manifeste.id }, select: { id: true, numero: true, statut: true, jeton: true, demandeId: true } }) : null]);
    const plan = g ? await planDepart(d.id, null, true) : null;
    const passagers = resas.flatMap((r) =>
      r.passagers.map((p) => ({
        siege: p.siege,
        nom: nomPassager(p),
        telephone: masquerTel(p.telephone ?? r.clientTelephone, admin),
        cin: p.cin,
        tarif: p.tarif,
        premium: p.premium,
        prix: p.prix,
        reservation: { id: r.id, numero: r.numero, canal: r.canal, paye: r.reglementStatut === "PAYE" },
        montee: r.arretMontee?.nom ?? null,
        descente: r.arretDescente?.nom ?? null,
      })),
    ).sort((a, b) => a.siege - b.siege);
    const recette = resas.reduce((s, r) => s + r.montantBillets, 0);
    const encaisse = resas.filter((r) => r.reglementStatut === "PAYE").reduce((s, r) => s + r.montantBillets, 0);
    const parCanal = Object.entries(resas.reduce<Record<string, number>>((acc, r) => ((acc[r.canal] = (acc[r.canal] ?? 0) + r.passagers.length), acc), {})).map(([canal, passagers]) => ({ canal, passagers }));
    res.json({
      id: d.id,
      date: dayKey(d.date),
      heure: d.heure,
      statut: d.statut,
      annuleMotif: d.annuleMotif,
      clotureLe: d.clotureLe,
      cooperative: d.cooperative,
      ligne: { id: d.ligne.id, origine: d.ligne.origine.name, destination: d.ligne.destination.name, color: d.ligne.color },
      vehicule: d.vehicule ? { id: d.vehicule.id, numero: d.vehicule.numero, placeMax: d.vehicule.placeMax, modele: d.vehicule.modele?.name ?? null, entiteVersement: d.vehicule.entiteVersement } : null,
      chauffeur: d.chauffeur,
      modele: g?.nomModele ?? null,
      stats: { capacite, reserves: passagers.length, libres: Math.max(0, capacite - passagers.length), taux: capacite ? Math.round((passagers.length / capacite) * 100) : 0, reservations: resas.length, recette, encaisse, aEncaisser: recette - encaisse, parCanal },
      schema: plan?.schema ?? null,
      occupes: plan?.occupes ?? [],
      arrets: (plan?.arrets ?? []).map((a) => ({ ...a, montees: passagers.filter((p) => p.montee === a.nom).length, descentes: passagers.filter((p) => p.descente === a.nom).length })),
      passagers,
      manifeste: d.manifeste,
      versement: d.versement,
      quitus,
      telephonesMasques: !admin,
    });
  }),
);

/** Annulation d'un départ (motif obligatoire) : toutes ses réservations sont annulées et les places libérées. */
departsRouter.post(
  "/departs/:id/annuler",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const d = await trouverDepart(req);
    const { motif } = z.object({ motif: z.string().trim().min(3, "Indiquez la raison de l'annulation.").max(200) }).parse(req.body);
    if (d.statut === "ANNULE") throw new HttpError(409, "Départ déjà annulé.");
    if (d.statut === "PARTI" || d.manifeste) throw new HttpError(409, "Le départ est parti (manifeste émis) : il ne peut plus être annulé.");
    const par = await nomAuteur(req);
    const resas = await prisma.reservation.findMany({ where: { departureId: d.id, statut: "CONFIRMEE" }, select: { id: true } });
    for (const r of resas) await annulerReservation(r.id, `Départ annulé : ${motif}`, par);
    await prisma.planningDeparture.update({ where: { id: d.id }, data: { statut: "ANNULE", annuleMotif: motif, annulePar: par } });
    res.json({ ok: true, reservationsAnnulees: resas.length });
  }),
);

/* ------------------------------------------------------------------ */
/* Départ imminent : manifeste + demande de versement                   */
/* ------------------------------------------------------------------ */

const CANAL_VERSEMENT: Record<CanalReservation, CanalSimu> = { GUICHET: "GARE", EN_LIGNE: "EN_LIGNE", RESEAU_CPP: "RESEAU_CPP", API: "EN_LIGNE" };

/** Répartition des recettes d'un départ (par canal de vente) selon le modèle de versement des propriétaires. */
async function calculerVersement(cooperativeId: string, payeur: string, recettes: Map<CanalSimu, number>) {
  const modele = (await prisma.modeleVersement.findFirst({ where: { cooperativeId, beneficiaire: "PROPRIETAIRE", parDefaut: true, actif: true } })) ?? (await prisma.modeleVersement.findFirst({ where: { cooperativeId, actif: true, parDefaut: true } }));
  const params = modele ?? { partChauffeurMode: "POURCENTAGE" as const, partChauffeurValeur: 0, versementChauffeurActif: false, versementProprietaireActif: false };
  const list = await commissionsConsolidees(cooperativeId);
  type R = ReturnType<typeof repartition>;
  const parts: R[] = [];
  let premier = true;
  for (const [canal, montant] of recettes) {
    if (montant <= 0) continue;
    // une part chauffeur fixe ne compte qu'une fois par départ
    const p = premier || params.partChauffeurMode === "POURCENTAGE" ? params : { ...params, partChauffeurValeur: 0 };
    parts.push(repartition(list, p, montant, 1, canal, payeur));
    premier = false;
  }
  const somme = (f: (r: R) => number) => parts.reduce((s, r) => s + f(r), 0);
  const versements = new Map<string, { beneficiaire: string; montant: number; detail: string }>();
  for (const r of parts) for (const v of r.versements) {
    const x = versements.get(v.beneficiaire) ?? { beneficiaire: v.beneficiaire, montant: 0, detail: v.detail.replace(/[0-9  ]+ Ar/g, "").trim() };
    x.montant += v.montant;
    versements.set(v.beneficiaire, x);
  }
  return {
    modele,
    detail: {
      parCanal: parts.map((r) => ({ canal: r.canal, recette: r.recette, systeme: r.systeme.total, cooperative: r.gains.cooperative })),
      systeme: somme((r) => r.systeme.total),
      gains: { cooperative: somme((r) => r.gains.cooperative), chauffeur: somme((r) => r.gains.chauffeur), proprietaire: somme((r) => r.gains.proprietaire) },
      aReglerParProprietaire: somme((r) => r.cooperative.aRegler),
      versements: [...versements.values()],
    },
  };
}

departsRouter.post(
  "/departs/:id/manifeste",
  requireRole("ADMIN", "COOPERATIVE", "AGENT"),
  ah(async (req, res) => {
    const d = await trouverDepart(req);
    if (d.statut === "ANNULE") throw new HttpError(409, "Départ annulé.");
    if (d.manifeste) throw new HttpError(409, `Manifeste déjà émis (${d.manifeste.numero}).`);
    if (!d.vehicule || !d.chauffeur) throw new HttpError(409, "Affectez un véhicule et un chauffeur avant le départ.");
    const resas = await reservationsDu(d.id);
    const arrets = await arretsDuTrajet((await prisma.reservation.findFirst({ where: { departureId: d.id, ligneReseauId: { not: null } }, select: { ligneReseauId: true } }))?.ligneReseauId ?? null, d.ligne.origineId);
    const passagers = resas.flatMap((r) =>
      r.passagers.map((p) => ({ siege: p.siege, nom: p.nom, prenom: p.prenom, cin: p.cin, telephone: p.telephone ?? r.clientTelephone, tarif: p.tarif, prix: p.prix, reservation: r.numero, paye: r.reglementStatut === "PAYE", montee: r.arretMontee?.nom ?? d.ligne.origine.name, descente: r.arretDescente?.nom ?? d.ligne.destination.name })),
    ).sort((a, b) => a.siege - b.siege);
    const payeur = d.vehicule.entiteVersement === "GARE" && d.vehicule.organisationVersement ? `la gare ${d.vehicule.organisationVersement.sigle ?? d.vehicule.organisationVersement.nom}` : "la coopérative";
    const recettes = new Map<CanalSimu, number>();
    for (const r of resas) recettes.set(CANAL_VERSEMENT[r.canal], (recettes.get(CANAL_VERSEMENT[r.canal]) ?? 0) + r.montantBillets);
    const v = await calculerVersement(d.cooperativeId, payeur, recettes);
    const recette = resas.reduce((s, r) => s + r.montantBillets, 0);
    const par = await nomAuteur(req);
    const rotation = (await prisma.manifest.count({ where: { vehiculeId: d.vehicule.id, manifoldDay: d.date } })) + 1;
    const contenu = {
      cooperative: { nom: d.cooperative.name, sigle: d.cooperative.sigle, telephone: d.cooperative.phone, logoUrl: d.cooperative.logoUrl },
      depart: { date: dayKey(d.date), heure: d.heure, emisLe: new Date().toISOString() },
      trajet: { origine: d.ligne.origine.name, destination: d.ligne.destination.name, arrets: arrets.map((a) => ({ nom: a.nom, ville: a.ville, ordre: a.ordre, distanceKm: a.distanceKm, montees: passagers.filter((p) => p.montee === a.nom).length, descentes: passagers.filter((p) => p.descente === a.nom).length })) },
      vehicule: { numero: d.vehicule.numero, modele: d.vehicule.modele?.name ?? null, places: d.vehicule.placeMax },
      chauffeur: { nom: `${d.chauffeur.prenom ?? ""} ${d.chauffeur.nom}`.trim(), telephone: d.chauffeur.telephone, permis: d.chauffeur.numeroPermis, categorie: d.chauffeur.categoriePermis },
      passagers,
      totaux: { passagers: passagers.length, places: d.vehicule.placeMax, recette, encaisse: resas.filter((r) => r.reglementStatut === "PAYE").reduce((s, r) => s + r.montantBillets, 0) },
      emisPar: par,
    };
    const m = await prisma.$transaction(async (tx) => {
      const manifeste = await tx.manifest.create({
        data: {
          numero: code("MF"),
          cooperativeId: d.cooperativeId,
          vehiculeId: d.vehicule!.id,
          chauffeurId: d.chauffeur!.id,
          ligneId: d.ligneId,
          manifoldDay: d.date,
          rotation,
          departureDate: new Date(),
          passengerCount: passagers.length,
          departureId: d.id,
          contenu,
          jeton: jeton(),
          creePar: par,
        },
      });
      const versement = await tx.demandeVersement.create({
        data: {
          numero: code("VR"),
          cooperativeId: d.cooperativeId,
          departureId: d.id,
          manifestId: manifeste.id,
          vehiculeId: d.vehicule!.id,
          modeleId: v.modele?.id ?? null,
          modeleNom: v.modele?.nom ?? null,
          payeur,
          nbPassagers: passagers.length,
          recette,
          repartition: v.detail,
        },
      });
      await tx.planningDeparture.update({ where: { id: d.id }, data: { statut: "PARTI" } });
      return { manifeste, versement };
    });
    res.status(201).json({ manifeste: { id: m.manifeste.id, numero: m.manifeste.numero, jeton: m.manifeste.jeton }, versement: { id: m.versement.id, numero: m.versement.numero, recette } });
  }),
);

/* ------------------------------------------------------------------ */
/* Manifestes                                                           */
/* ------------------------------------------------------------------ */

type ContenuManifeste = { passagers: { telephone: string | null; nom: string; prenom: string | null }[] } & Record<string, unknown>;
function manifestePublic(m: { contenu: Prisma.JsonValue }, enClair: boolean) {
  const c = m.contenu as unknown as ContenuManifeste;
  return { ...c, passagers: (c.passagers ?? []).map((p) => ({ ...p, nomAffiche: nomPassager(p), telephone: masquerTel(p.telephone, enClair) })) };
}

departsRouter.get(
  "/manifestes",
  gestion,
  ah(async (req, res) => {
    const { page, pageSize, skip, take } = pagination(req);
    const s = searchParam(req);
    const where: Prisma.ManifestWhereInput = { ...coopScope(req), departureId: { not: null }, ...(s ? { OR: [{ numero: { contains: s, mode: "insensitive" } }, { vehicule: { numero: { contains: s, mode: "insensitive" } } }] } : {}) };
    const [items, total] = await Promise.all([
      prisma.manifest.findMany({ where, include: { vehicule: { select: { numero: true } }, chauffeur: { select: { nom: true, prenom: true } }, ligne: { include: { origine: true, destination: true } }, versement: { select: { statut: true } }, quitus: { select: { statut: true } } }, orderBy: { createdAt: "desc" }, skip, take }),
      prisma.manifest.count({ where }),
    ]);
    res.json({ page, pageSize, total, items: items.map(({ contenu: _c, ...m }) => m) });
  }),
);

departsRouter.get(
  "/manifestes/:id",
  gestion,
  ah(async (req, res) => {
    const m = await prisma.manifest.findFirst({ where: { id: String(req.params.id), ...coopScope(req) } });
    if (!m) throw new HttpError(404, "Manifeste introuvable.");
    res.json({ id: m.id, numero: m.numero, jeton: m.jeton, departureId: m.departureId, createdAt: m.createdAt, ...manifestePublic(m, req.user!.role === "ADMIN") });
  }),
);

/* ------------------------------------------------------------------ */
/* Versements                                                           */
/* ------------------------------------------------------------------ */

departsRouter.get(
  "/versements",
  gestion,
  ah(async (req, res) => {
    const { page, pageSize, skip, take } = pagination(req);
    const statut = req.query.statut === "A_VERSER" || req.query.statut === "VERSE" ? req.query.statut : undefined;
    const where: Prisma.DemandeVersementWhereInput = { ...coopScope(req), ...(statut ? { statut } : {}) };
    const [items, total, aVerser] = await Promise.all([
      prisma.demandeVersement.findMany({ where, include: { departure: { select: { id: true, date: true, heure: true, clotureLe: true, ligne: { include: { origine: true, destination: true } }, vehicule: { select: { numero: true } } } }, manifest: { select: { numero: true } } }, orderBy: { createdAt: "desc" }, skip, take }),
      prisma.demandeVersement.count({ where }),
      prisma.demandeVersement.aggregate({ where: { ...coopScope(req), statut: "A_VERSER" }, _sum: { recette: true }, _count: true }),
    ]);
    res.json({ page, pageSize, total, aVerser: { nombre: aVerser._count, recette: aVerser._sum.recette ?? 0 }, items });
  }),
);

departsRouter.put(
  "/versements/:id/verser",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const v = await prisma.demandeVersement.findFirst({ where: { id: String(req.params.id), ...coopScope(req) } });
    if (!v) throw new HttpError(404, "Demande de versement introuvable.");
    if (v.statut === "VERSE") throw new HttpError(409, "Versement déjà effectué.");
    const { reference } = z.object({ reference: z.string().trim().min(2, "Indiquez la référence du versement.").max(60) }).parse(req.body);
    res.json(await prisma.demandeVersement.update({ where: { id: v.id }, data: { statut: "VERSE", reference, verseLe: new Date(), versePar: await nomAuteur(req) } }));
  }),
);

/* ------------------------------------------------------------------ */
/* Clôture du véhicule → demande de quitus à l'ATT                      */
/* ------------------------------------------------------------------ */

export const CONTROLES_VISUELS = [
  { code: "ETAT_GENERAL", libelle: "État général du véhicule" },
  { code: "HAUTEUR_BAGAGES", libelle: "Hauteur des bagages sur le toit" },
  { code: "CARBURANT", libelle: "Niveau de carburant ≥ 75 %" },
  { code: "PNEUS", libelle: "État des pneus (et roue de secours)" },
  { code: "ALCOOLEMIE", libelle: "Alcoolémie du chauffeur (alcootest)" },
];
const PAPIERS: Record<string, string> = { ASSURANCE: "Assurance", LICENCE: "Licence de transport", CARTE_GRISE: "Carte grise", VISITE_TECHNIQUE: "Visite technique" };

departsRouter.post(
  "/departs/:id/cloturer",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const d = await trouverDepart(req);
    if (!d.manifeste || !d.vehicule) throw new HttpError(409, "Émettez d'abord le manifeste du départ.");
    if (d.versement?.statut !== "VERSE") throw new HttpError(409, "Le versement du départ doit être effectué avant la clôture.");
    if (d.clotureLe) throw new HttpError(409, "Départ déjà clôturé.");
    const att = await prisma.partenaire.findUnique({ where: { code: "ATT" }, include: { operations: { where: { code: "QUITUS", actif: true } } } });
    const op = att?.operations[0];
    if (!att || !op) throw new HttpError(409, "Le service « Quitus » de l'ATT n'est pas configuré.");
    // papiers : contrôle automatique sur la base documentaire du véhicule
    const papiers = Object.entries(PAPIERS).map(([type, libelle]) => {
      const doc = d.vehicule!.documents.find((x) => x.type === type);
      const etat = docState(doc?.dateValidite, d.date);
      return { code: type, libelle, statut: etat === "OK" || etat === "EXPIRE_BIENTOT" ? "OK" : "KO", detail: doc ? `valide jusqu'au ${doc.dateValidite.toLocaleDateString("fr-FR")}` : "absent", auto: true };
    });
    const par = await nomAuteur(req);
    const jour = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const q = await prisma.$transaction(async (tx) => {
      const demande = await tx.demandeService.create({
        data: {
          numero: `SRV-${jour}-${String(Math.floor(Math.random() * 100000)).padStart(5, "0")}`,
          cooperativeId: d.cooperativeId,
          partenaireId: att.id,
          operationId: op.id,
          cible: "VEHICULE",
          refId: d.vehicule!.id,
          libelleCible: d.vehicule!.numero,
          commentaire: `Quitus du départ ${d.ligne.origine.name} → ${d.ligne.destination.name} du ${d.date.toLocaleDateString("fr-FR")} (manifeste ${d.manifeste!.numero}).`,
          paiementStatut: "GRATUIT",
          etapes: [{ date: new Date().toISOString(), libelle: `Demande de quitus créée à la clôture du véhicule (manifeste ${d.manifeste!.numero})`, auteur: par }],
        },
      });
      const quitus = await tx.quitus.create({
        data: {
          numero: code("QT"),
          manifestId: d.manifeste!.id,
          cooperativeId: d.cooperativeId,
          vehiculeId: d.vehicule!.id,
          demandeId: demande.id,
          documentsChecked: papiers,
          physicalChecks: CONTROLES_VISUELS.map((c) => ({ ...c, statut: "A_FAIRE", observation: null })),
        },
      });
      await tx.planningDeparture.update({ where: { id: d.id }, data: { clotureLe: new Date() } });
      return { quitus, demande };
    });
    res.status(201).json({ quitus: { id: q.quitus.id, numero: q.quitus.numero }, demande: { id: q.demande.id, numero: q.demande.numero } });
  }),
);

/* ------------------------------------------------------------------ */
/* Quitus : coopérative (lecture), ATT (contrôles et validation)        */
/* ------------------------------------------------------------------ */

const quitusInclude = {
  manifest: { select: { id: true, numero: true, jeton: true, contenu: true, departureId: true } },
  demande: { select: { id: true, numero: true, statut: true, partenaireId: true, cooperative: { select: { name: true } } } },
} satisfies Prisma.QuitusInclude;

/** Accès : la coopérative du véhicule, le partenaire qui traite la demande (ATT), le super admin. */
async function accesQuitus(req: Request): Promise<Prisma.QuitusWhereInput> {
  const u = req.user!;
  if (u.role === "ADMIN") return {};
  if (u.role === "PARTENAIRE") {
    const me = await prisma.user.findUnique({ where: { id: u.id }, select: { partenaireId: true } });
    if (!me?.partenaireId) throw new HttpError(403, "Accès refusé.");
    return { demande: { partenaireId: me.partenaireId } };
  }
  if (u.role === "COOPERATIVE" || u.role === "AGENT") return { cooperativeId: u.cooperativeId! };
  throw new HttpError(403, "Accès refusé.");
}

function quitusDto(q: Prisma.QuitusGetPayload<{ include: typeof quitusInclude }>) {
  const c = q.manifest.contenu as unknown as { vehicule: { numero: string }; chauffeur: { nom: string; telephone: string | null }; trajet: { origine: string; destination: string }; depart: { date: string; heure: string | null }; cooperative: { nom: string }; totaux: { passagers: number } };
  return {
    id: q.id,
    numero: q.numero,
    statut: q.statut,
    jeton: q.statut === "VALIDE" ? q.jeton : null,
    createdAt: q.createdAt,
    valideLe: q.valideLe,
    validePar: q.validePar,
    motifRefus: q.motifRefus,
    papiers: q.documentsChecked,
    controles: q.physicalChecks,
    manifeste: { id: q.manifest.id, numero: q.manifest.numero },
    demande: q.demande,
    depart: { cooperative: c.cooperative?.nom, vehicule: c.vehicule?.numero, chauffeur: c.chauffeur?.nom, telephoneChauffeur: c.chauffeur?.telephone, trajet: c.trajet, date: c.depart?.date, heure: c.depart?.heure, passagers: c.totaux?.passagers },
  };
}

departsRouter.get(
  "/quitus",
  ah(async (req, res) => {
    const parseQuitus = await findAllParse<ParseRow>("CppQuitus");
    const scope = coopScope(req);
    let cooperativeName = req.user?.cooperativeName ?? "";
    if (scope.cooperativeId && !cooperativeName) {
      const cooperative = (await findAllParse<ParseRow>("CppCooperative", { objectId: scope.cooperativeId }))[0];
      cooperativeName = String(cooperative?.name ?? cooperative?.nom ?? "");
    }
    const parseItems = parseQuitus
      .filter((q) => !scope.cooperativeId || String(q.koperativa ?? "").trim().toLowerCase() === cooperativeName.trim().toLowerCase())
      .filter((q) => !req.query.statut || req.query.statut === "A_CONTROLER" || q.statut === req.query.statut)
      .sort((a, b) => String(b.departureDate ?? b.createdAt).localeCompare(String(a.departureDate ?? a.createdAt)))
      .slice(0, 200)
      .map((q) => {
        const papiers = typeof q.documentsChecked === "string" ? JSON.parse(q.documentsChecked || "[]") : (q.documentsChecked ?? []);
        const controles = typeof q.physicalChecks === "string" ? JSON.parse(q.physicalChecks || "{}") : (q.physicalChecks ?? {});
        return {
          id: q.objectId,
          numero: String(q.numero ?? q.manifestNumber ?? q.objectId),
          statut: q.statut === "VALIDE" || q.statut === "REFUSE" ? q.statut : "A_CONTROLER",
          jeton: null,
          createdAt: q.createdAt,
          valideLe: null,
          validePar: null,
          motifRefus: null,
          papiers: Array.isArray(papiers) ? papiers : [],
          controles: Array.isArray(controles) ? controles : [],
          manifeste: { id: String(q.manifoldObjectId ?? ""), numero: String(q.manifestNumber ?? "") },
          demande: null,
          depart: {
            cooperative: String(q.koperativa ?? "Non renseignée"),
            vehicule: String(q.vehiculeNumero ?? "Non renseigné"),
            chauffeur: String(q.chauffeur ?? "Non renseigné"),
            telephoneChauffeur: null,
            trajet: { origine: "", destination: String(q.destination ?? "Non renseignée") },
            date: parseDepartureDate(q.departureDate),
            heure: String(q.departureDate ?? "").match(/(?:[ T])(\d{2}:\d{2})/)?.[1] ?? null,
            passagers: Number(q.passengerCount ?? 0),
          },
        };
      });
    if (parseQuitus.length > 0) return res.json(parseItems);
    const where: Prisma.QuitusWhereInput = { ...(await accesQuitus(req)), demandeId: { not: null } };
    if (typeof req.query.demandeId === "string") where.demandeId = req.query.demandeId;
    if (req.query.statut === "A_CONTROLER" || req.query.statut === "VALIDE" || req.query.statut === "REFUSE") where.statut = req.query.statut;
    const items = await prisma.quitus.findMany({ where, include: quitusInclude, orderBy: { createdAt: "desc" }, take: 200 });
    res.json(items.map(quitusDto));
  }),
);

async function trouverQuitus(req: Request) {
  const q = await prisma.quitus.findFirst({ where: { id: String(req.params.id), ...(await accesQuitus(req)) }, include: quitusInclude });
  if (!q) throw new HttpError(404, "Quitus introuvable.");
  return q;
}

departsRouter.get(
  "/quitus/:id",
  ah(async (req, res) => {
    res.json(quitusDto(await trouverQuitus(req)));
  }),
);

/** L'opérateur de l'ATT saisit les contrôles visuels (le super admin aussi). */
departsRouter.put(
  "/quitus/:id/controles",
  requireRole("ADMIN", "PARTENAIRE"),
  ah(async (req, res) => {
    const q = await trouverQuitus(req);
    if (q.statut !== "A_CONTROLER") throw new HttpError(409, "Ce quitus n'est plus modifiable.");
    const { controles } = z.object({ controles: z.array(z.object({ code: z.string(), statut: z.enum(["A_FAIRE", "OK", "KO"]), observation: z.string().trim().max(200).nullable().optional() })) }).parse(req.body);
    const actuels = q.physicalChecks as { code: string; libelle: string }[];
    const maj = actuels.map((c) => {
      const n = controles.find((x) => x.code === c.code);
      return n ? { ...c, statut: n.statut, observation: n.observation || null } : c;
    });
    await prisma.quitus.update({ where: { id: q.id }, data: { physicalChecks: maj } });
    if (q.demande && q.demande.statut === "SOUMISE") {
      await prisma.demandeService.update({ where: { id: q.demande.id }, data: { statut: "EN_COURS" } });
    }
    res.json(quitusDto(await trouverQuitus(req)));
  }),
);

departsRouter.post(
  "/quitus/:id/decision",
  requireRole("ADMIN", "PARTENAIRE"),
  ah(async (req, res) => {
    const q = await trouverQuitus(req);
    if (q.statut !== "A_CONTROLER") throw new HttpError(409, "Décision déjà prise.");
    const b = z.object({ decision: z.enum(["VALIDER", "REFUSER"]), motif: z.string().trim().max(300).optional() }).parse(req.body);
    const par = await nomAuteur(req);
    const etape = (libelle: string) => ({ date: new Date().toISOString(), libelle, auteur: par });
    const demande = q.demandeId ? await prisma.demandeService.findUnique({ where: { id: q.demandeId } }) : null;
    const etapes = [...((demande?.etapes as unknown[]) ?? [])];
    if (b.decision === "VALIDER") {
      const papiersKo = (q.documentsChecked as { statut: string; libelle: string }[]).filter((p) => p.statut !== "OK");
      const visuels = (q.physicalChecks as { statut: string; libelle: string }[]).filter((p) => p.statut !== "OK");
      if (papiersKo.length) throw new HttpError(409, `Papiers non conformes : ${papiersKo.map((p) => p.libelle).join(", ")}.`);
      if (visuels.length) throw new HttpError(409, `Contrôles à faire ou non conformes : ${visuels.map((p) => p.libelle).join(", ")}.`);
      await prisma.$transaction([
        prisma.quitus.update({ where: { id: q.id }, data: { statut: "VALIDE", jeton: jeton(), valideLe: new Date(), validePar: par } }),
        ...(demande ? [prisma.demandeService.update({ where: { id: demande.id }, data: { statut: "VALIDEE", etapes: [...etapes, etape(`Quitus ${q.numero} délivré`)] as Prisma.InputJsonValue } })] : []),
      ]);
    } else {
      if (!b.motif || b.motif.length < 3) throw new HttpError(400, "Indiquez le motif du refus.");
      await prisma.$transaction([
        prisma.quitus.update({ where: { id: q.id }, data: { statut: "REFUSE", motifRefus: b.motif, validePar: par, valideLe: new Date() } }),
        ...(demande ? [prisma.demandeService.update({ where: { id: demande.id }, data: { statut: "REJETEE", motif: b.motif, etapes: [...etapes, etape(`Quitus refusé : ${b.motif}`)] as Prisma.InputJsonValue } })] : []),
      ]);
    }
    res.json(quitusDto(await trouverQuitus(req)));
  }),
);

/* ------------------------------------------------------------------ */
/* Partage public (lien WhatsApp, QR) : téléphones toujours masqués     */
/* ------------------------------------------------------------------ */

partageRouter.get(
  "/manifeste/:jeton",
  ah(async (req, res) => {
    const m = await prisma.manifest.findUnique({ where: { jeton: String(req.params.jeton) } });
    if (!m) throw new HttpError(404, "Manifeste introuvable.");
    res.setHeader("Cache-Control", "no-store");
    res.json({ numero: m.numero, createdAt: m.createdAt, ...manifestePublic(m, false) });
  }),
);

partageRouter.get(
  "/quitus/:jeton",
  ah(async (req, res) => {
    const q = await prisma.quitus.findUnique({ where: { jeton: String(req.params.jeton) }, include: quitusInclude });
    if (!q || q.statut !== "VALIDE") throw new HttpError(404, "Quitus introuvable ou non valide.");
    res.setHeader("Cache-Control", "no-store");
    const d = quitusDto(q);
    res.json({ ...d, demande: d.demande ? { numero: d.demande.numero } : null, depart: { ...d.depart, telephoneChauffeur: masquerTel(d.depart.telephoneChauffeur, false) } });
  }),
);
