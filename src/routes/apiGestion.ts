/**
 * Gestion des API (super admin uniquement) : tiers et clés, synthèse et statistiques, journal des appels,
 * coût potentiel et facturation mensuelle, export du rapport. Documentation : docs/API-TIERS.md.
 */
import { Router, type Request } from "express";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db.js";
import { HttpError, requireRole } from "../auth.js";
import { ah } from "../util.js";
import { bornesMois, bornesPeriode, calculerCout, hashCle, moisCourant, nouvelleCle, projection, usageParTiers } from "../apiTiers.js";
import { findApiClientParse, listApiClientsParse, syncApiClientCreate, syncApiClientDelete, syncApiClientUpdate, syncFactureCreate, syncFactureUpdate } from "../apiParseSync.js";
import { findAllParse } from "../parse.js";

export const apiGestionRouter = Router();
apiGestionRouter.use(["/admin/api-clients", "/admin/api"], requireRole("ADMIN"));

async function nomAuteur(req: Request) {
  const u = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { displayName: true, username: true } });
  return u?.displayName ?? u?.username ?? null;
}

const clientSelect = {
  id: true, nom: true, prefixe: true, cooperativeIds: true, actif: true, motifSuspension: true, appels: true, dernierAppel: true, creePar: true, createdAt: true,
  type: true, contactNom: true, contactEmail: true, contactTelephone: true, siteUrl: true, notes: true,
  quotaJour: true, limiteMinute: true, ipAutorisees: true, modesPaiement: true,
  forfaitMensuel: true, appelsInclus: true, prixMilleAppels: true, prixReservation: true, commissionPct: true,
  _count: { select: { reservations: true, factures: true } },
} as const;

const vide = (v: unknown) => (v === "" || v === undefined ? null : v);
const clientSchema = z.object({
  nom: z.string().trim().min(2, "Nom du tiers obligatoire.").max(60),
  type: z.enum(["SITE_WEB", "APPLICATION_MOBILE", "AGENCE_VOYAGE", "AGREGATEUR", "HOTEL", "AUTRE"]).default("SITE_WEB"),
  contactNom: z.preprocess(vide, z.string().trim().max(80).nullable()).default(null),
  contactEmail: z.preprocess(vide, z.string().trim().email("Email du contact invalide.").max(120).nullable()).default(null),
  contactTelephone: z.preprocess(vide, z.string().trim().regex(/^\+?[0-9 ]{8,20}$/, "Téléphone du contact invalide.").nullable()).default(null),
  siteUrl: z.preprocess(vide, z.string().trim().url("Adresse du site invalide (https://…).").max(200).nullable()).default(null),
  notes: z.preprocess(vide, z.string().trim().max(1000).nullable()).default(null),
  cooperativeIds: z.array(z.string()).max(500).default([]),
  actif: z.boolean().default(true),
  motifSuspension: z.preprocess(vide, z.string().trim().max(200).nullable()).default(null),
  quotaJour: z.preprocess(vide, z.coerce.number().int().min(1).max(10_000_000).nullable()).default(null),
  limiteMinute: z.coerce.number().int().min(1).max(10_000).default(120),
  ipAutorisees: z.array(z.string().trim().regex(/^[0-9a-fA-F:.]{3,45}$/, "Adresse IP invalide.")).max(50).default([]),
  modesPaiement: z.array(z.enum(["PAIEMENT_DIFFERE", "ESPECES", "MOBILE_MONEY", "VIREMENT", "BON_ACHAT"])).default([]),
  forfaitMensuel: z.coerce.number().int().min(0).default(0),
  appelsInclus: z.coerce.number().int().min(0).default(0),
  prixMilleAppels: z.coerce.number().int().min(0).default(0),
  prixReservation: z.coerce.number().int().min(0).default(0),
  commissionPct: z.coerce.number().min(0).max(50).default(0),
});

async function checkCoops(ids: string[]) {
  if (ids.length && (await prisma.cooperative.count({ where: { id: { in: ids } } })) !== new Set(ids).size) throw new HttpError(400, "Coopérative introuvable.");
}

async function trouverClient(id: string) {
  const c = await prisma.apiClient.findUnique({ where: { id }, select: clientSelect });
  if (!c) throw new HttpError(404, "Tiers introuvable.");
  return c;
}

async function checkCoopsParse(ids: string[]) {
  if (!ids.length) return;
  const rows = await findAllParse<{ objectId: string }>("CppCooperative");
  const known = new Set(rows.map((x) => x.objectId));
  if (ids.some((id) => !known.has(id))) throw new HttpError(400, "Cooperative introuvable.");
}

function clientParse(c: Awaited<ReturnType<typeof listApiClientsParse>>[number]) {
  return {
    id: c.legacyId ?? c.objectId, nom: c.nom, prefixe: c.prefixe, cooperativeIds: c.cooperativeIds ?? [], actif: c.actif,
    motifSuspension: c.motifSuspension ?? null, appels: c.appels ?? 0, dernierAppel: c.dernierAppel ?? null, creePar: c.creePar ?? null,
    createdAt: c.createdAt ?? null, type: c.type, contactNom: c.contactNom ?? null, contactEmail: c.contactEmail ?? null,
    contactTelephone: c.contactTelephone ?? null, siteUrl: c.siteUrl ?? null, notes: c.notes ?? null, quotaJour: c.quotaJour ?? null,
    limiteMinute: c.limiteMinute ?? 120, ipAutorisees: c.ipAutorisees ?? [], modesPaiement: c.modesPaiement ?? [],
    forfaitMensuel: c.forfaitMensuel ?? 0, appelsInclus: c.appelsInclus ?? 0, prixMilleAppels: c.prixMilleAppels ?? 0,
    prixReservation: c.prixReservation ?? 0, commissionPct: c.commissionPct ?? 0,
    _count: { reservations: 0, factures: 0 },
  };
}

/* ------------------------------------------------------------------ */
/* Tiers et clés                                                        */
/* ------------------------------------------------------------------ */

/** Liste des tiers avec l'usage et le coût du mois en cours (et sa projection). */
apiGestionRouter.get(
  "/admin/api-clients",
  ah(async (req, res) => {
    const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
    const etat = req.query.etat === "actif" ? true : req.query.etat === "suspendu" ? false : undefined;
    const clients = (await listApiClientsParse()).filter((c) => (!q || [c.nom, c.contactNom, c.prefixe].some((v) => String(v ?? "").toLocaleLowerCase().includes(q.toLocaleLowerCase()))) && (etat === undefined || c.actif === etat));
    const mois = moisCourant();
    const { du, au } = bornesMois(mois);
    const u = await usageParTiers(du, au);
    res.json(clients.map((raw) => { const c = clientParse(raw); const id = c.id; return { ...c, mois: { periode: mois, ...u.get(id), cout: calculerCout(c, u.get(id)).total, projection: projection(c, u.get(id), mois) } }; }));
  }),
);

apiGestionRouter.get(
  "/admin/api-clients/:id",
  ah(async (req, res) => {
    const c = await trouverClient(String(req.params.id));
    const cooperatives = c.cooperativeIds.length ? await prisma.cooperative.findMany({ where: { id: { in: c.cooperativeIds } }, select: { id: true, name: true } }) : [];
    res.json({ ...c, cooperatives });
  }),
);

/** Création : la clé n'est renvoyée qu'une fois (stockée hachée). */
apiGestionRouter.post(
  "/admin/api-clients",
  ah(async (req, res) => {
    const d = clientSchema.parse(req.body);
    await checkCoopsParse(d.cooperativeIds);
    if ((await listApiClientsParse()).some((c) => c.nom.toLocaleLowerCase() === d.nom.toLocaleLowerCase())) throw new HttpError(409, "Un tiers porte deja ce nom.");
    const { prefixe, cle } = nouvelleCle();
    const c = await syncApiClientCreate({ ...d, prefixe, cleHash: hashCle(cle), creePar: req.user?.displayName ?? req.user?.username ?? null, appels: 0, createdAt: new Date() });
    res.status(201).json({ ...clientParse({ ...c, ...d, prefixe, appels: 0 } as any), cle });
  }),
);

apiGestionRouter.put(
  "/admin/api-clients/:id",
  ah(async (req, res) => {
    const c = await trouverClient(String(req.params.id));
    const d = clientSchema.parse(req.body);
    await checkCoops(d.cooperativeIds);
    if (d.nom !== c.nom && (await prisma.apiClient.findUnique({ where: { nom: d.nom } }))) throw new HttpError(409, "Un tiers porte déjà ce nom.");
    const u = await prisma.apiClient.update({ where: { id: c.id }, data: { ...d, motifSuspension: d.actif ? null : d.motifSuspension }, select: clientSelect });
    await syncApiClientUpdate(c.id, { ...d, motifSuspension: d.actif ? null : d.motifSuspension });
    res.json(u);
  }),
);

/** Suspension (motif communiqué au tiers dans la réponse 403) et réactivation. */
apiGestionRouter.post(
  "/admin/api-clients/:id/suspendre",
  ah(async (req, res) => {
    const c = await trouverClient(String(req.params.id));
    const { motif } = z.object({ motif: z.string().trim().min(3, "Indiquez le motif de la suspension.").max(200) }).parse(req.body ?? {});
    const u = await prisma.apiClient.update({ where: { id: c.id }, data: { actif: false, motifSuspension: motif }, select: clientSelect });
    await syncApiClientUpdate(c.id, { actif: false, motifSuspension: motif });
    res.json(u);
  }),
);

apiGestionRouter.post(
  "/admin/api-clients/:id/reactiver",
  ah(async (req, res) => {
    const c = await trouverClient(String(req.params.id));
    const u = await prisma.apiClient.update({ where: { id: c.id }, data: { actif: true, motifSuspension: null }, select: clientSelect });
    await syncApiClientUpdate(c.id, { actif: true, motifSuspension: null });
    res.json(u);
  }),
);

apiGestionRouter.post(
  "/admin/api-clients/:id/regenerer",
  ah(async (req, res) => {
    const c = await trouverClient(String(req.params.id));
    const { prefixe, cle } = nouvelleCle();
    const u = await prisma.apiClient.update({ where: { id: c.id }, data: { prefixe, cleHash: hashCle(cle) }, select: clientSelect });
    await syncApiClientUpdate(c.id, { prefixe, cleHash: hashCle(cle) });
    res.json({ ...u, cle });
  }),
);

/** Suppression : seulement un tiers sans réservation ni facture (sinon, suspendre). */
apiGestionRouter.delete(
  "/admin/api-clients/:id",
  ah(async (req, res) => {
    const c = await trouverClient(String(req.params.id));
    if (c._count.reservations || c._count.factures) throw new HttpError(409, "Ce tiers a des réservations ou des factures : suspendez-le plutôt que de le supprimer.");
    await prisma.apiClient.delete({ where: { id: c.id } });
    await syncApiClientDelete(c.id);
    res.status(204).end();
  }),
);

/* ------------------------------------------------------------------ */
/* Synthèse et statistiques                                             */
/* ------------------------------------------------------------------ */

/** Synthèse sur une période (?du=&au=, défaut : mois en cours), globale ou d'un tiers (?clientId=). */
apiGestionRouter.get(
  "/admin/api/synthese",
  ah(async (req, res) => {
    const { du, au } = bornesPeriode(req.query.du, req.query.au);
    const clientId = typeof req.query.clientId === "string" && req.query.clientId ? req.query.clientId : undefined;
    if (clientId) await trouverClient(clientId);
    const tousLesAppels = await findAllParse<{ objectId: string; clientId: string; date: string; statut: number; methode: string; route: string; dureeMs: number }>("CppApiAppel");
    const journalJours = tousLesAppels.filter((a) => (!clientId || a.clientId === clientId) && new Date(a.date) >= du && new Date(a.date) < au);
    const appels = journalJours.length;
    const duree = { _avg: { dureeMs: appels ? journalJours.reduce((s, a) => s + (a.dureeMs ?? 0), 0) / appels : 0 } };
    const statuts = new Map<number, number>();
    const routes = new Map<string, { methode: string; route: string; appels: number; duree: number; erreurs: number }>();
    for (const a of journalJours) {
      statuts.set(a.statut, (statuts.get(a.statut) ?? 0) + 1);
      const k = `${a.methode} ${a.route}`;
      const x = routes.get(k) ?? { methode: a.methode, route: a.route, appels: 0, duree: 0, erreurs: 0 };
      x.appels++; x.duree += a.dureeMs ?? 0; if (a.statut >= 400) x.erreurs++; routes.set(k, x);
    }
    const parStatut = [...statuts].map(([statut, n]) => ({ statut, _count: { _all: n } }));
    const parRoute = [...routes.values()].map((r) => ({ methode: r.methode, route: r.route, _count: { _all: r.appels }, _avg: { dureeMs: r.appels ? r.duree / r.appels : 0 } }));
    const erreursRoute = parRoute.map((r) => ({ methode: r.methode, route: r.route, _count: { _all: routes.get(`${r.methode} ${r.route}`)?.erreurs ?? 0 } }));
    const resas: any[] = [];
    const clients = (await listApiClientsParse()).filter((c) => !clientId || (c.legacyId ?? c.objectId) === clientId).map(clientParse);
    const passagers = 0;

    // Série par jour
    const jours = new Map<string, { date: string; appels: number; erreurs: number; reservations: number; ca: number }>();
    for (let t = du.getTime(); t < au.getTime(); t += 86400000) {
      const k = new Date(t).toISOString().slice(0, 10);
      jours.set(k, { date: k, appels: 0, erreurs: 0, reservations: 0, ca: 0 });
    }
    for (const a of journalJours) {
      const j = jours.get(new Date(a.date).toISOString().slice(0, 10));
      if (j) {
        j.appels++;
        if (a.statut >= 400) j.erreurs++;
      }
    }
    const confirmees = resas.filter((r) => r.statut === "CONFIRMEE");
    for (const r of confirmees) {
      const j = jours.get(r.createdAt.toISOString().slice(0, 10));
      if (j) {
        j.reservations++;
        j.ca += r.montantTotal;
      }
    }

    // Par coopérative
    const parCoop = new Map<string, { cooperative: string; reservations: number; ca: number }>();
    for (const r of confirmees) {
      const c = parCoop.get(r.cooperative.name) ?? (parCoop.set(r.cooperative.name, { cooperative: r.cooperative.name, reservations: 0, ca: 0 }), parCoop.get(r.cooperative.name)!);
      c.reservations++;
      c.ca += r.montantTotal;
    }

    // Par tiers et coût (mois civils couverts : coût calculé sur la période, forfait compté une fois par mois entamé)
    const u = await usageParTiers(du, au, clientId);
    const nbMois = Math.max(1, (au.getUTCFullYear() - du.getUTCFullYear()) * 12 + au.getUTCMonth() - du.getUTCMonth() + (au.getUTCDate() > 1 ? 1 : 0));
    const parTiers = clients
      .map((c) => {
        const us = u.get(c.id);
        const cout = calculerCout({ ...c, forfaitMensuel: c.forfaitMensuel * nbMois, appelsInclus: c.appelsInclus * nbMois }, us);
        return { id: c.id, nom: c.nom, actif: c.actif, ...us, cout: cout.total };
      })
      .sort((a, b) => b.appels - a.appels || b.ca - a.ca);

    const erreurs = parStatut.filter((s) => s.statut >= 400).reduce((s, x) => s + x._count._all, 0);
    res.json({
      periode: { du: du.toISOString().slice(0, 10), au: new Date(au.getTime() - 86400000).toISOString().slice(0, 10) },
      totaux: {
        tiers: clients.length,
        tiersActifs: clients.filter((c) => c.actif).length,
        tiersUtilisateurs: parTiers.filter((t) => t.appels > 0).length,
        appels,
        erreurs,
        tauxErreur: appels ? Math.round((erreurs / appels) * 1000) / 10 : 0,
        dureeMoyenneMs: Math.round(duree._avg.dureeMs ?? 0),
        reservations: confirmees.length,
        annulees: resas.length - confirmees.length,
        passagers,
        ca: confirmees.reduce((s, r) => s + r.montantTotal, 0),
        encaisse: confirmees.filter((r) => r.reglementStatut === "PAYE").reduce((s, r) => s + r.montantTotal, 0),
        conversion: appels ? Math.round((confirmees.length / appels) * 10000) / 100 : 0,
        coutPotentiel: parTiers.reduce((s, t) => s + t.cout, 0),
      },
      parJour: [...jours.values()],
      parStatut: parStatut.map((s) => ({ statut: s.statut, appels: s._count._all })).sort((a, b) => a.statut - b.statut),
      parRoute: parRoute
        .map((r) => ({ route: `${r.methode} ${r.route}`, appels: r._count._all, erreurs: erreursRoute.find((e) => e.methode === r.methode && e.route === r.route)?._count._all ?? 0, dureeMoyenneMs: Math.round(r._avg.dureeMs ?? 0) }))
        .sort((a, b) => b.appels - a.appels),
      parTiers,
      parCooperative: [...parCoop.values()].sort((a, b) => b.ca - a.ca),
    });
  }),
);

/** Journal des appels, paginé et filtrable (tiers, résultat, route, période). */
apiGestionRouter.get(
  "/admin/api/journal",
  ah(async (req, res) => {
    const q = z
      .object({
        clientId: z.string().optional(),
        resultat: z.enum(["succes", "erreur", ""]).optional(),
        statut: z.coerce.number().int().optional(),
        route: z.string().trim().max(100).optional(),
        page: z.coerce.number().int().min(1).default(1),
        taille: z.coerce.number().int().min(10).max(200).default(50),
      })
      .parse(req.query);
    const { du, au } = req.query.du ? bornesPeriode(req.query.du, req.query.au) : { du: new Date(Date.now() - 30 * 86400000), au: new Date(Date.now() + 60000) };
    const [all, clients] = await Promise.all([
      findAllParse<{ objectId: string; legacyId?: string; clientId: string; date: string; methode: string; route: string; statut: number; dureeMs: number; ip?: string | null; erreur?: string | null }>("CppApiAppel"),
      listApiClientsParse(),
    ]);
    const clientMap = new Map(clients.map((c) => [c.legacyId ?? c.objectId, { id: c.legacyId ?? c.objectId, nom: c.nom }]));
    const filtered = all.filter((a) => {
      const date = new Date(a.date);
      return date >= du && date < au && (!q.clientId || a.clientId === q.clientId) && (!q.statut || a.statut === q.statut) && (!q.resultat || q.resultat === "" || (q.resultat === "succes" ? a.statut < 400 : a.statut >= 400)) && (!q.route || a.route.toLocaleLowerCase().includes(q.route.toLocaleLowerCase()));
    }).sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
    const items = filtered.slice((q.page - 1) * q.taille, q.page * q.taille).map((a) => ({ ...a, id: a.legacyId ?? a.objectId, date: new Date(a.date), client: clientMap.get(a.clientId) ?? { id: a.clientId, nom: "Tiers introuvable" } }));
    res.json({ total: filtered.length, page: q.page, taille: q.taille, items });
  }),
);

/* ------------------------------------------------------------------ */
/* Facturation                                                          */
/* ------------------------------------------------------------------ */

/** Coût de chaque tiers pour un mois (?mois=AAAA-MM) : détail, projection fin de mois, facture émise. */
apiGestionRouter.get(
  "/admin/api/facturation",
  ah(async (req, res) => {
    const mois = typeof req.query.mois === "string" && req.query.mois ? req.query.mois : moisCourant();
    const { du, au } = bornesMois(mois);
    const [rawClients, rawFactures] = await Promise.all([
      listApiClientsParse(),
      findAllParse<{ objectId: string; legacyId?: string; numero: string; clientId: string; periode: string; montant: number; statut: "EMISE" | "PAYEE" | "ANNULEE"; emiseLe: string; echeance?: string | null; payeeLe?: string | null; reference?: string | null }>("CppFactureApi"),
    ]);
    const clients = rawClients.filter((c) => !c.createdAt || new Date(c.createdAt) < au).map(clientParse).sort((a, b) => a.nom.localeCompare(b.nom));
    const factures = rawFactures.filter((f) => f.periode === mois).map((f) => ({ ...f, id: f.legacyId ?? f.objectId, emiseLe: new Date(f.emiseLe), echeance: f.echeance ? new Date(f.echeance) : null, payeeLe: f.payeeLe ? new Date(f.payeeLe) : null }));
    const u = await usageParTiers(du, au);
    const enCours = mois === moisCourant();
    const termine = Date.now() >= au.getTime();
    const lignes = clients.map((c) => {
      const us = u.get(c.id);
      const cout = calculerCout(c, us);
      return { client: { id: c.id, nom: c.nom, actif: c.actif, type: c.type, contactEmail: c.contactEmail }, usage: us, detail: cout.lignes, total: cout.total, projection: enCours ? projection(c, us, mois) : cout.total, facture: factures.find((f) => f.clientId === c.id && f.statut !== "ANNULEE") ?? factures.find((f) => f.clientId === c.id) ?? null };
    });
    const facturees = lignes.filter((l) => l.facture && l.facture.statut !== "ANNULEE");
    res.json({
      mois,
      enCours,
      termine,
      lignes,
      totaux: {
        potentiel: lignes.reduce((s, l) => s + l.total, 0),
        projection: lignes.reduce((s, l) => s + l.projection, 0),
        facture: facturees.reduce((s, l) => s + l.facture!.montant, 0),
        encaisse: facturees.filter((l) => l.facture!.statut === "PAYEE").reduce((s, l) => s + l.facture!.montant, 0),
        aFacturer: lignes.filter((l) => l.total > 0 && !(l.facture && l.facture.statut !== "ANNULEE")).length,
      },
    });
  }),
);

/** Émission de la facture d'un tiers pour un mois terminé (instantané du calcul ; une seule facture active par mois). */
apiGestionRouter.post(
  "/admin/api/factures",
  ah(async (req, res) => {
    const d = z.object({ clientId: z.string(), mois: z.string(), echeanceJours: z.coerce.number().int().min(0).max(90).default(15) }).parse(req.body);
    const { du, au } = bornesMois(d.mois);
    if (Date.now() < au.getTime()) throw new HttpError(409, "Le mois n'est pas terminé : la facture s'émet à partir du 1er du mois suivant.");
    const c = await prisma.apiClient.findUnique({ where: { id: d.clientId } });
    if (!c) throw new HttpError(404, "Tiers introuvable.");
    const ex = await prisma.factureApi.findUnique({ where: { clientId_periode: { clientId: c.id, periode: d.mois } } });
    if (ex && ex.statut !== "ANNULEE") throw new HttpError(409, `Facture déjà émise pour ce mois (${ex.numero}).`);
    const cout = calculerCout(c, (await usageParTiers(du, au, c.id)).get(c.id));
    if (cout.total <= 0) throw new HttpError(409, "Rien à facturer pour ce mois.");
    const data = { lignes: cout.lignes as unknown as Prisma.InputJsonValue, montant: cout.total, statut: "EMISE" as const, emiseLe: new Date(), echeance: new Date(Date.now() + d.echeanceJours * 86400000), payeeLe: null, reference: null, creePar: await nomAuteur(req) };
    const numero = `FAPI-${d.mois.replace("-", "")}-${String((await prisma.factureApi.count({ where: { periode: d.mois } })) + 1).padStart(3, "0")}`;
    const f = ex ? await prisma.factureApi.update({ where: { id: ex.id }, data }) : await prisma.factureApi.create({ data: { ...data, numero, clientId: c.id, periode: d.mois } });
    if (ex) await syncFactureUpdate(f.id, data);
    else await syncFactureCreate({ legacyId: f.id, numero: f.numero, clientId: f.clientId, periode: f.periode, ...data });
    res.status(201).json(f);
  }),
);

apiGestionRouter.get(
  "/admin/api/factures",
  ah(async (req, res) => {
    const q = z.object({ statut: z.enum(["EMISE", "PAYEE", "ANNULEE", ""]).optional(), clientId: z.string().optional(), page: z.coerce.number().int().min(1).default(1), taille: z.coerce.number().int().min(5).max(100).default(20) }).parse(req.query);
    const [raw, clients] = await Promise.all([
      findAllParse<{ objectId: string; legacyId?: string; numero: string; clientId: string; periode: string; lignes: unknown; montant: number; statut: "EMISE" | "PAYEE" | "ANNULEE"; emiseLe: string; echeance?: string | null; payeeLe?: string | null; reference?: string | null }>("CppFactureApi"),
      listApiClientsParse(),
    ]);
    const clientMap = new Map(clients.map((c) => [c.legacyId ?? c.objectId, { id: c.legacyId ?? c.objectId, nom: c.nom, contactEmail: c.contactEmail ?? null }]));
    const filtered = raw.filter((f) => (!q.statut || f.statut === q.statut) && (!q.clientId || f.clientId === q.clientId)).sort((a, b) => `${b.periode}${b.numero}`.localeCompare(`${a.periode}${a.numero}`));
    const items = filtered.slice((q.page - 1) * q.taille, q.page * q.taille).map((f) => ({ ...f, id: f.legacyId ?? f.objectId, emiseLe: new Date(f.emiseLe), echeance: f.echeance ? new Date(f.echeance) : null, payeeLe: f.payeeLe ? new Date(f.payeeLe) : null, client: clientMap.get(f.clientId) ?? { id: f.clientId, nom: "Tiers introuvable", contactEmail: null } }));
    const resumeMap = new Map<string, { nombre: number; montant: number }>();
    for (const f of filtered) { const x = resumeMap.get(f.statut) ?? { nombre: 0, montant: 0 }; x.nombre++; x.montant += f.montant; resumeMap.set(f.statut, x); }
    const resume = Object.fromEntries(resumeMap);
    const now = new Date();
    res.json({
      total,
      page: q.page,
      taille: q.taille,
       items: items.map((f) => ({ ...f, enRetard: f.statut === "EMISE" && !!f.echeance && f.echeance < now })),
       resume,
    });
  }),
);

/** Paiement (référence obligatoire) ou annulation d'une facture. */
apiGestionRouter.put(
  "/admin/api/factures/:id",
  ah(async (req, res) => {
    const f = await prisma.factureApi.findUnique({ where: { id: String(req.params.id) } });
    if (!f) throw new HttpError(404, "Facture introuvable.");
    const d = z.discriminatedUnion("statut", [
      z.object({ statut: z.literal("PAYEE"), reference: z.string().trim().min(2, "Indiquez la référence du paiement.").max(60) }),
      z.object({ statut: z.literal("ANNULEE"), reference: z.string().trim().max(60).optional() }),
      z.object({ statut: z.literal("EMISE") }),
    ]).parse(req.body);
    if (f.statut === "ANNULEE") throw new HttpError(409, "Facture annulée : émettez-en une nouvelle.");
    if (d.statut === "PAYEE") { const u = await prisma.factureApi.update({ where: { id: f.id }, data: { statut: "PAYEE", payeeLe: new Date(), reference: d.reference } }); await syncFactureUpdate(f.id, { statut: "PAYEE", payeeLe: u.payeeLe, reference: u.reference }); return res.json(u); }
    if (d.statut === "ANNULEE") { const u = await prisma.factureApi.update({ where: { id: f.id }, data: { statut: "ANNULEE", reference: d.reference ?? f.reference } }); await syncFactureUpdate(f.id, { statut: "ANNULEE", reference: u.reference }); return res.json(u); }
    const u = await prisma.factureApi.update({ where: { id: f.id }, data: { statut: "EMISE", payeeLe: null } });
    await syncFactureUpdate(f.id, { statut: "EMISE", payeeLe: null });
    res.json(u); // paiement saisi par erreur
  }),
);

/** Rapport mensuel par tiers au format CSV (séparateur « ; », ouvrable dans Excel). */
apiGestionRouter.get(
  "/admin/api/rapport.csv",
  ah(async (req, res) => {
    const mois = typeof req.query.mois === "string" && req.query.mois ? req.query.mois : moisCourant();
    const { du, au } = bornesMois(mois);
    const [clients, factures] = await Promise.all([prisma.apiClient.findMany({ orderBy: { nom: "asc" } }), prisma.factureApi.findMany({ where: { periode: mois, statut: { not: "ANNULEE" } } })]);
    const u = await usageParTiers(du, au);
    const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lignes = [["Tiers", "Type", "Etat", "Appels", "Erreurs", "Reservations", "Annulees", "Ventes (Ar)", "Cout (Ar)", "Facture", "Statut facture"].join(";")];
    for (const c of clients) {
      const us = u.get(c.id);
      const f = factures.find((x) => x.clientId === c.id);
      lignes.push([esc(c.nom), c.type, c.actif ? "actif" : "suspendu", us.appels, us.erreurs, us.reservations, us.annulees, us.ca, calculerCout(c, us).total, esc(f?.numero ?? ""), f?.statut ?? ""].join(";"));
    }
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="rapport-api-${mois}.csv"`);
    res.send(`﻿${lignes.join("\r\n")}\r\n`);
  }),
);
