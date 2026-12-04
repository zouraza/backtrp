/**
 * Distribution des offres partenaires (docs/DISTRIBUTION.md) :
 * - accords de distribution partenaire × organisation centralisatrice (ex. ARO × gare d'Amoronankona) ;
 * - relevés mensuels de commissions : qui doit quoi à qui selon le lieu d'encaissement ;
 * - bordereau des voyageurs assurés transmis au partenaire (assurance voyageur vendue avec le billet).
 */
import { Router, type Request } from "express";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { HttpError, requireAuth, requireRole } from "../auth.js";
import { ah, parseDay } from "../util.js";

export const distributionRouter = Router();
distributionRouter.use(requireAuth);

async function moi(req: Request) {
  return prisma.user.findUniqueOrThrow({ where: { id: req.user!.id }, select: { role: true, displayName: true, username: true, cooperativeId: true, partenaireId: true, organisationId: true } });
}
const optStr = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v ? v : null));

/* ================================================================== */
/* Accords de distribution                                              */
/* ================================================================== */

const accordSchema = z
  .object({
    partenaireId: z.string(),
    organisationId: z.string(),
    libelle: z.string().trim().min(3).max(100),
    description: optStr(2000),
    dateDebut: z.string().nullable().optional(),
    dateFin: z.string().nullable().optional(),
    actif: z.boolean().default(true),
    mandataireId: z.string().nullable().optional().transform((v) => v || null),
    agrementStatut: z.enum(["EN_COURS", "AGREE", "SUSPENDU"]).default("EN_COURS"),
    agrementReference: optStr(80),
    commissionCoopPar: z.enum(["PARTENAIRE", "MANDATAIRE"]).default("MANDATAIRE"),
  })
  .transform((a) => ({ ...a, dateDebut: a.dateDebut ? parseDay(a.dateDebut) : null, dateFin: a.dateFin ? parseDay(a.dateFin) : null }))
  .refine((a) => !a.dateDebut || !a.dateFin || a.dateFin >= a.dateDebut, { message: "La date de fin précède la date de début.", path: ["dateFin"] });

distributionRouter.get(
  "/services/accords",
  requireRole("ADMIN", "PARTENAIRE", "ORGANISATION"),
  ah(async (req, res) => {
    const u = await moi(req);
    const org = u.organisationId ?? "__aucun__";
    const where = u.role === "PARTENAIRE" ? { partenaireId: u.partenaireId ?? "__aucun__" } : u.role === "ORGANISATION" ? { OR: [{ organisationId: org }, { mandataireId: org }] } : {};
    const accords = await prisma.accordDistribution.findMany({
      where,
      include: {
        partenaire: { select: { id: true, nom: true, couleur: true, logo: true } },
        organisation: { select: { id: true, nom: true, sigle: true, type: true, maisonMere: { select: { id: true, nom: true, sigle: true } } } },
        mandataire: { select: { id: true, nom: true, sigle: true } },
        operations: { select: { id: true, libelle: true, type: true, prix: true, prixReference: true, modeCalcul: true, comCppMode: true, comCpp: true, comCoopMode: true, comCoop: true, comIntermediaireMode: true, comIntermediaire: true, actif: true } },
      },
      orderBy: { createdAt: "desc" },
    });
    // Coopératives couvertes et ventes réalisées via chaque accord
    const res2 = [];
    for (const a of accords) {
      const [cooperatives, ventes] = await Promise.all([
        prisma.rattachement.count({ where: { organisationId: a.organisationId } }),
        prisma.demandeService.aggregate({ where: { operation: { accordId: a.id }, statut: { notIn: ["REJETEE", "ANNULEE"] } }, _count: true, _sum: { montant: true, comIntermediaire: true } }),
      ]);
      res2.push({ ...a, cooperatives, ventes: { nombre: ventes._count, montant: ventes._sum.montant ?? 0, commissionOrganisation: ventes._sum.comIntermediaire ?? 0 } });
    }
    res.json(res2);
  }),
);

distributionRouter.post(
  "/services/accords",
  requireRole("ADMIN"),
  ah(async (req, res) => {
    const a = accordSchema.parse(req.body);
    if (!(await prisma.partenaire.findUnique({ where: { id: a.partenaireId } }))) throw new HttpError(400, "Partenaire introuvable.");
    if (!(await prisma.organisation.findUnique({ where: { id: a.organisationId } }))) throw new HttpError(400, "Organisation introuvable.");
    if (a.mandataireId && !(await prisma.organisation.findUnique({ where: { id: a.mandataireId } }))) throw new HttpError(400, "Intermédiaire agréé introuvable.");
    res.status(201).json(await prisma.accordDistribution.create({ data: a }));
  }),
);

distributionRouter.put(
  "/services/accords/:id",
  requireRole("ADMIN"),
  ah(async (req, res) => {
    const id = String(req.params.id);
    const cur = await prisma.accordDistribution.findUnique({ where: { id } });
    if (!cur) throw new HttpError(404, "Accord introuvable.");
    const a = accordSchema.parse(req.body);
    if (a.partenaireId !== cur.partenaireId || a.organisationId !== cur.organisationId) throw new HttpError(400, "Le partenaire et l'organisation d'un accord ne se modifient pas.");
    if (a.mandataireId && !(await prisma.organisation.findUnique({ where: { id: a.mandataireId } }))) throw new HttpError(400, "Intermédiaire agréé introuvable.");
    res.json(await prisma.accordDistribution.update({ where: { id }, data: a }));
  }),
);

/* ================================================================== */
/* Relevés mensuels de commissions                                      */
/* ================================================================== */

type Ligne = { partenaireId: string; partenaire: string; debiteur: string; creancier: string; motif: string; nombre: number; montant: number };

/**
 * Lignes « débiteur → créancier » d'un partenaire pour un mois, selon le lieu d'encaissement :
 * - point de vente du partenaire : le partenaire doit les commissions (CPP, coopérative, intermédiaire) ;
 * - en ligne : CPP a encaissé et doit le net au partenaire et les commissions ;
 * - caisse (gare, bureau) : la caisse garde sa commission et doit le reste ;
 * - assurance voyageur vendue avec le billet : la coopérative a encaissé et doit les parts du partenaire, de la gare et de CPP.
 * Offre d'un accord avec un intermédiaire agréé (ex. G2TP pour ARO) : toutes les commissions vont à l'intermédiaire,
 * qui rémunère les coopératives (orientation) et reverse sa part à CPP ; les organisations qu'il détient (sa gare) ne
 * forment qu'un avec lui.
 */
async function lignesReleve(partenaireId: string, mois: string): Promise<Ligne[]> {
  const [a, m] = mois.split("-").map(Number);
  const depuis = new Date(Date.UTC(a, m - 1, 1));
  const jusqua = new Date(Date.UTC(a, m, 1));
  const p = await prisma.partenaire.findUniqueOrThrow({ where: { id: partenaireId }, select: { nom: true } });
  const map = new Map<string, Ligne>();
  const add = (debiteur: string, creancier: string, motif: string, montant: number, nombre = 1) => {
    if (montant <= 0 || debiteur === creancier) return;
    const k = `${debiteur}|${creancier}|${motif}`;
    const l = map.get(k) ?? { partenaireId, partenaire: p.nom, debiteur, creancier, motif, nombre: 0, montant: 0 };
    l.nombre += nombre;
    l.montant += montant;
    map.set(k, l);
  };
  const P = `PARTENAIRE:${partenaireId}`;
  const demandes = await prisma.demandeService.findMany({ where: { partenaireId, paiementStatut: { in: ["PAYE", "REVERSE"] }, payeLe: { gte: depuis, lt: jusqua }, statut: { notIn: ["REJETEE", "ANNULEE"] } }, include: { operation: { select: { accord: { select: { mandataireId: true, commissionCoopPar: true } } } } } });
  const groupe = new Map((await prisma.organisation.findMany({ where: { maisonMereId: { not: null } }, select: { id: true, maisonMereId: true } })).map((o) => [`ORGANISATION:${o.id}`, `ORGANISATION:${o.maisonMereId}`]));
  /** Une organisation détenue par l'intermédiaire (sa gare) compte comme l'intermédiaire. */
  const via = (cle: string | null, M: string) => (cle && groupe.get(cle) === M ? M : cle);
  for (const d of demandes) {
    const C = `COOPERATIVE:${d.cooperativeId}`;
    const I = d.intermediaireId ? `ORGANISATION:${d.intermediaireId}` : null;
    const mandataire = d.operation.accord?.mandataireId;
    if (mandataire) {
      const M = `ORGANISATION:${mandataire}`;
      const E = via(d.modePaiement === "POINT_VENTE" ? P : d.modePaiement === "CAISSE_GARE" && d.caisseId ? `ORGANISATION:${d.caisseId}` : "CPP", M)!;
      const lieu = d.modePaiement === "POINT_VENTE" ? "payé à l'agence" : d.modePaiement === "CAISSE_GARE" ? "payé en caisse" : "payé en ligne";
      const coopParPartenaire = d.operation.accord?.commissionCoopPar === "PARTENAIRE";
      add(E, P, coopParPartenaire ? `Net partenaire + rémunération coopérative (${lieu})` : `Net partenaire (${lieu})`, d.netPartenaire + (coopParPartenaire ? d.comCoop : 0));
      add(E, M, `Commissions de l'intermédiaire agréé (${lieu})`, d.comCpp + d.comIntermediaire + (coopParPartenaire ? 0 : d.comCoop));
      add(coopParPartenaire ? P : M, C, "Rémunération de la coopérative (orientation du client)", d.comCoop);
      add(M, "CPP", "Redevance système CPP", d.comCpp);
      const Iv = via(I, M);
      if (Iv && Iv !== M) add(M, Iv, "Prime de l'organisation", d.comIntermediaire);
      continue;
    }
    if (d.modePaiement === "POINT_VENTE") {
      add(P, "CPP", "Commissions CPP (payé à l'agence)", d.comCpp);
      add(P, C, "Commissions coopérative (payé à l'agence)", d.comCoop);
      if (I) add(P, I, "Commissions intermédiaire (payé à l'agence)", d.comIntermediaire);
    } else if (d.modePaiement === "CAISSE_GARE" && d.caisseId) {
      const K = `ORGANISATION:${d.caisseId}`;
      add(K, P, "Net partenaire (payé en caisse)", d.netPartenaire);
      add(K, "CPP", "Commissions CPP (payé en caisse)", d.comCpp);
      add(K, C, "Commissions coopérative (payé en caisse)", d.comCoop);
      if (I && I !== K) add(K, I, "Commissions intermédiaire (payé en caisse)", d.comIntermediaire);
    } else {
      add("CPP", P, "Net partenaire (payé en ligne)", d.netPartenaire);
      add("CPP", C, "Commissions coopérative (payé en ligne)", d.comCoop);
      if (I) add("CPP", I, "Commissions intermédiaire (payé en ligne)", d.comIntermediaire);
    }
  }
  const options = await prisma.reservationOption.findMany({
    where: { repartition: { path: ["partenaireId"], equals: partenaireId }, reservation: { statut: "CONFIRMEE", createdAt: { gte: depuis, lt: jusqua } } },
    include: { reservation: { select: { cooperativeId: true } } },
  });
  for (const o of options) {
    const r = o.repartition as { mandataireId?: string | null; commissionCoopPar?: string; partenaire: number; cooperative: number; gare: number; cpp: number; organisationId: string | null };
    const C = `COOPERATIVE:${o.reservation.cooperativeId}`;
    if (r.mandataireId) {
      // La coopérative encaisse avec le billet et remet tout à l'intermédiaire agréé, qui la rémunère
      const M = `ORGANISATION:${r.mandataireId}`;
      add(C, M, "Assurance voyageur : montant encaissé avec les billets", r.partenaire + r.cooperative + r.gare + r.cpp, o.quantite);
      const coopParPartenaire = r.commissionCoopPar === "PARTENAIRE";
      add(M, P, coopParPartenaire ? "Assurance voyageur : prime du partenaire + rémunération coopérative" : "Assurance voyageur : prime du partenaire", r.partenaire + (coopParPartenaire ? r.cooperative : 0), o.quantite);
      add(coopParPartenaire ? P : M, C, "Assurance voyageur : rémunération de la coopérative", r.cooperative, o.quantite);
      add(M, "CPP", "Assurance voyageur : redevance système CPP", r.cpp, o.quantite);
      const G = via(r.organisationId ? `ORGANISATION:${r.organisationId}` : null, M);
      if (G && G !== M) add(M, G, "Assurance voyageur : part de la gare", r.gare, o.quantite);
      continue;
    }
    add(C, P, "Assurance voyageur : part du partenaire", r.partenaire, o.quantite);
    if (r.organisationId) add(C, `ORGANISATION:${r.organisationId}`, "Assurance voyageur : part de la gare", r.gare, o.quantite);
    add(C, "CPP", "Assurance voyageur : part CPP", r.cpp, o.quantite);
  }
  return [...map.values()];
}

/** Noms lisibles des clés « TYPE:id ». */
async function noms(cles: string[]) {
  const ids = (t: string) => cles.filter((c) => c.startsWith(`${t}:`)).map((c) => c.slice(t.length + 1));
  const [coops, orgs, parts] = await Promise.all([
    prisma.cooperative.findMany({ where: { id: { in: ids("COOPERATIVE") } }, select: { id: true, name: true } }),
    prisma.organisation.findMany({ where: { id: { in: ids("ORGANISATION") } }, select: { id: true, nom: true, sigle: true } }),
    prisma.partenaire.findMany({ where: { id: { in: ids("PARTENAIRE") } }, select: { id: true, nom: true } }),
  ]);
  const m = new Map<string, string>([["CPP", "CPP-Transport"]]);
  for (const c of coops) m.set(`COOPERATIVE:${c.id}`, c.name);
  for (const o of orgs) m.set(`ORGANISATION:${o.id}`, o.sigle ? `${o.nom} (${o.sigle})` : o.nom);
  for (const p of parts) m.set(`PARTENAIRE:${p.id}`, p.nom);
  return m;
}

/** Clé de l'utilisateur dans les relevés, et partenaires concernés. */
async function perimetreReleves(req: Request) {
  const u = await moi(req);
  if (u.role === "ADMIN") return { cle: null as string | null, partenaires: typeof req.query.partenaireId === "string" && req.query.partenaireId ? [req.query.partenaireId] : null };
  if (u.role === "PARTENAIRE" && u.partenaireId) return { cle: `PARTENAIRE:${u.partenaireId}`, partenaires: [u.partenaireId] };
  if (u.role === "COOPERATIVE" && u.cooperativeId) return { cle: `COOPERATIVE:${u.cooperativeId}`, partenaires: null };
  if (u.role === "ORGANISATION" && u.organisationId) return { cle: `ORGANISATION:${u.organisationId}`, partenaires: null };
  throw new HttpError(403, "Accès refusé.");
}

const moisValide = (v: unknown) => (typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v) ? v : new Date().toISOString().slice(0, 7));

distributionRouter.get(
  "/services/releves",
  requireRole("ADMIN", "PARTENAIRE", "COOPERATIVE", "ORGANISATION"),
  ah(async (req, res) => {
    const mois = moisValide(req.query.mois);
    const { cle, partenaires } = await perimetreReleves(req);
    const ids = partenaires ?? (await prisma.partenaire.findMany({ select: { id: true } })).map((p) => p.id);
    let lignes: Ligne[] = [];
    for (const id of ids) lignes.push(...(await lignesReleve(id, mois)));
    if (cle) lignes = lignes.filter((l) => l.debiteur === cle || l.creancier === cle);
    // Regroupement par paire débiteur → créancier et partenaire (une ligne à régler)
    const paires = new Map<string, { partenaireId: string; partenaire: string; debiteur: string; creancier: string; montant: number; details: { motif: string; nombre: number; montant: number }[] }>();
    for (const l of lignes) {
      const k = `${l.partenaireId}|${l.debiteur}|${l.creancier}`;
      const x = paires.get(k) ?? { partenaireId: l.partenaireId, partenaire: l.partenaire, debiteur: l.debiteur, creancier: l.creancier, montant: 0, details: [] };
      x.montant += l.montant;
      x.details.push({ motif: l.motif, nombre: l.nombre, montant: l.montant });
      paires.set(k, x);
    }
    const reglements = await prisma.reglementCommission.findMany({ where: { mois, partenaireId: { in: ids } } });
    const n = await noms([...new Set([...paires.values()].flatMap((x) => [x.debiteur, x.creancier]))]);
    const out = [...paires.values()].map((x) => {
      const r = reglements.find((y) => y.partenaireId === x.partenaireId && y.debiteur === x.debiteur && y.creancier === x.creancier);
      return {
        ...x,
        debiteurNom: n.get(x.debiteur) ?? x.debiteur,
        creancierNom: n.get(x.creancier) ?? x.creancier,
        sens: cle ? (x.creancier === cle ? "A_RECEVOIR" : "A_PAYER") : null,
        reglement: r ? { montant: r.montant, reference: r.reference, regleLe: r.regleLe, reglePar: r.reglePar, complet: r.montant >= x.montant } : null,
        peutConfirmer: !cle || x.creancier === cle,
      };
    });
    out.sort((a, b) => a.partenaire.localeCompare(b.partenaire) || b.montant - a.montant);
    const somme = (f: (x: (typeof out)[number]) => boolean) => out.filter(f).reduce((s, x) => s + x.montant, 0);
    res.json({
      mois,
      lignes: out,
      totaux: cle ? { aRecevoir: somme((x) => x.sens === "A_RECEVOIR"), aPayer: somme((x) => x.sens === "A_PAYER"), regle: out.filter((x) => x.reglement?.complet).reduce((s, x) => s + x.montant, 0) } : { total: somme(() => true), regle: out.filter((x) => x.reglement?.complet).reduce((s, x) => s + x.montant, 0) },
    });
  }),
);

/** Le créancier (ou le super admin) confirme avoir reçu le règlement d'une ligne du relevé. */
distributionRouter.post(
  "/services/releves/regler",
  requireRole("ADMIN", "PARTENAIRE", "COOPERATIVE", "ORGANISATION"),
  ah(async (req, res) => {
    const b = z.object({ partenaireId: z.string(), mois: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), debiteur: z.string(), creancier: z.string(), reference: optStr(80) }).parse(req.body);
    const { cle } = await perimetreReleves(req);
    if (cle && b.creancier !== cle) throw new HttpError(403, "Seul le bénéficiaire confirme la réception d'un règlement.");
    const montant = (await lignesReleve(b.partenaireId, b.mois)).filter((l) => l.debiteur === b.debiteur && l.creancier === b.creancier).reduce((s, l) => s + l.montant, 0);
    if (montant <= 0) throw new HttpError(404, "Aucun montant dû pour cette ligne du relevé.");
    const u = await moi(req);
    const data = { montant, reference: b.reference, reglePar: u.displayName ?? u.username, regleLe: new Date() };
    res.json(await prisma.reglementCommission.upsert({ where: { partenaireId_mois_debiteur_creancier: { partenaireId: b.partenaireId, mois: b.mois, debiteur: b.debiteur, creancier: b.creancier } }, create: { partenaireId: b.partenaireId, mois: b.mois, debiteur: b.debiteur, creancier: b.creancier, ...data }, update: data }));
  }),
);

/* ================================================================== */
/* Bordereau des voyageurs assurés                                      */
/* ================================================================== */

/** Voyageurs assurés d'un jour (assurance voyageur d'un partenaire) : liste transmise à l'assureur. */
distributionRouter.get(
  "/services/bordereau-assures",
  requireRole("ADMIN", "PARTENAIRE", "ORGANISATION"),
  ah(async (req, res) => {
    const u = await moi(req);
    // L'intermédiaire agréé voit les voyageurs assurés par son intermédiaire
    const accordMandataire = u.role === "ORGANISATION" ? await prisma.accordDistribution.findFirst({ where: { mandataireId: u.organisationId ?? "__aucun__", partenaire: { operations: { some: { optionVoyage: { not: null } } } } }, select: { partenaireId: true } }) : null;
    if (u.role === "ORGANISATION" && !accordMandataire) throw new HttpError(403, "Réservé au partenaire et à son intermédiaire agréé.");
    const partenaireId = u.role === "PARTENAIRE" ? u.partenaireId : u.role === "ORGANISATION" ? accordMandataire!.partenaireId : typeof req.query.partenaireId === "string" ? req.query.partenaireId : null;
    if (!partenaireId) throw new HttpError(400, "Choisissez le partenaire.");
    const jour = typeof req.query.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? req.query.date : new Date().toISOString().slice(0, 10);
    const lignes = await prisma.reservationOption.findMany({
      where: {
        repartition: { path: ["partenaireId"], equals: partenaireId },
        ...(u.role === "ORGANISATION" ? { AND: [{ repartition: { path: ["mandataireId"], equals: u.organisationId! } }] } : {}),
        reservation: { statut: "CONFIRMEE", departure: { date: parseDay(jour) } },
      },
      include: {
        reservation: {
          select: {
            numero: true,
            cooperative: { select: { name: true } },
            departure: { select: { id: true, heure: true, vehicule: { select: { numero: true } }, ligne: { select: { origine: { select: { name: true } }, destination: { select: { name: true } } } } } },
            passagers: { where: { departureId: { not: null } }, select: { siege: true, nom: true, prenom: true, cin: true }, orderBy: { siege: "asc" } },
          },
        },
      },
    });
    const departs = new Map<string, { departId: string; heure: string | null; ligne: string; vehicule: string | null; cooperative: string; assures: { reservation: string; siege: number; nom: string; prenom: string | null; cin: string | null }[] }>();
    for (const l of lignes) {
      const r = l.reservation;
      const d: { departId: string; heure: string | null; ligne: string; vehicule: string | null; cooperative: string; assures: { reservation: string; siege: number; nom: string; prenom: string | null; cin: string | null }[] } = departs.get(r.departure.id) ?? { departId: r.departure.id, heure: r.departure.heure, ligne: `${r.departure.ligne.origine.name} → ${r.departure.ligne.destination.name}`, vehicule: r.departure.vehicule?.numero ?? null, cooperative: r.cooperative.name, assures: [] };
      for (const p of r.passagers) d.assures.push({ reservation: r.numero, ...p });
      departs.set(r.departure.id, d);
    }
    const liste = [...departs.values()].sort((a, b) => (a.heure ?? "").localeCompare(b.heure ?? ""));
    res.json({ date: jour, departs: liste, total: liste.reduce((s, d) => s + d.assures.length, 0), prime: lignes.reduce((s, l) => s + ((l.repartition as { partenaire: number }).partenaire ?? 0), 0) });
  }),
);
