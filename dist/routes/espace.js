/**
 * Espaces partenaire et organisation (docs/ESPACES.md) :
 * tableau de bord (KPI), Mon espace (fiche technique, logo, comptes), Mes services,
 * Membres (adhérents ou coopératives rattachées), Vente (transactions, versements par coopérative, rapport mensuel).
 * Un partenaire ne voit que ses adhérents et ses demandes ; une organisation que ses coopératives rattachées.
 */
import { Router } from "express";
import { unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { prisma } from "../db.js";
import { HttpError, requireAuth, requireRole } from "../auth.js";
import { ah } from "../util.js";
import { SAFE_NAME, UPLOAD_DIR, upload } from "../uploads.js";
import { proprietaireDe } from "./equipes.js";
import { paiementSchema, verifierPaiement } from "./coopV2.js";
import { commissionsConsolidees, montant as montantCommission } from "../commissions.js";
import { findAllParse, isParseAuthConfigured } from "../parse.js";
export const espaceRouter = Router();
espaceRouter.use(requireAuth);
const acces = requireRole("ADMIN", "PARTENAIRE", "ORGANISATION");
/** Partenaire ou organisation de l'utilisateur (l'admin passe ?partenaireId= ou ?organisationId=). */
async function espaceDe(req) {
    const o = await proprietaireDe(req);
    if (o.partenaireId)
        return { type: "PARTENAIRE", id: o.partenaireId };
    if (o.organisationId)
        return { type: "ORGANISATION", id: o.organisationId };
    throw new HttpError(400, "Cet espace est réservé aux partenaires et aux organisations.");
}
const optStr = (max) => z.string().trim().max(max).nullable().optional().transform((v) => (v === undefined ? undefined : v ? v : null));
const ACTIVES = { notIn: ["REJETEE", "ANNULEE"] };
const debutMois = (d = new Date()) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
const cleMois = (d) => d.toISOString().slice(0, 7);
const page = (req) => {
    const p = Math.max(1, Number(req.query.page) || 1);
    const taille = Math.min(100, Math.max(5, Number(req.query.taille) || 20));
    return { p, taille, skip: (p - 1) * taille };
};
const qStr = (req, k) => (typeof req.query[k] === "string" && req.query[k] ? String(req.query[k]).trim() : undefined);
/** Coopératives rattachées à une organisation. */
async function coopsRattachees(organisationId) {
    return (await prisma.rattachement.findMany({ where: { organisationId }, select: { cooperativeId: true } })).map((r) => r.cooperativeId);
}
/** Commission système de l'organisation sur chaque versement de départ (recalculée par canal de vente). */
async function commissionsOrgSurVersements(organisationId, coopIds, depuis, jusqua) {
    const versements = await prisma.demandeVersement.findMany({
        where: { cooperativeId: { in: coopIds }, createdAt: { gte: depuis, ...(jusqua ? { lt: jusqua } : {}) } },
        include: { cooperative: { select: { id: true, name: true } }, departure: { select: { date: true } } },
        orderBy: { createdAt: "desc" },
    });
    const cache = new Map();
    const lignes = [];
    for (const v of versements) {
        if (!cache.has(v.cooperativeId))
            cache.set(v.cooperativeId, (await commissionsConsolidees(v.cooperativeId)).find((c) => c.cle === `ORG:${organisationId}`) ?? null);
        const c = cache.get(v.cooperativeId);
        const parCanal = (v.repartition?.parCanal ?? []);
        const commission = c ? parCanal.reduce((s, x) => s + montantCommission(c, x.recette, x.canal), 0) : 0;
        lignes.push({ id: v.id, numero: v.numero, date: v.createdAt, cooperative: v.cooperative, recette: v.recette, nbPassagers: v.nbPassagers, payeur: v.payeur, statut: v.statut, verseLe: v.verseLe, commission });
    }
    return lignes;
}
/* ================================================================== */
/* Mon espace : fiche technique, logo, comptes                          */
/* ================================================================== */
const ficheSchema = z.object({
    description: optStr(1000),
    contact: optStr(120),
    telephone: optStr(30),
    email: z.string().trim().email("Email invalide.").nullable().optional().or(z.literal("").transform(() => null)),
    adresse: optStr(200),
    siteWeb: optStr(200),
    facebookUrl: optStr(200),
    nif: optStr(40),
    stat: optStr(40),
    responsableNom: optStr(80),
    responsableTelephone: optStr(30),
    ...paiementSchema,
});
async function profil(e) {
    const comptes = await prisma.user.findMany({
        where: e.type === "PARTENAIRE" ? { partenaireId: e.id } : { organisationId: e.id },
        select: { id: true, username: true, displayName: true, actif: true, derniereConnexion: true, mustChangePassword: true },
        orderBy: { username: "asc" },
    });
    if (e.type === "PARTENAIRE") {
        const p = await prisma.partenaire.findUniqueOrThrow({ where: { id: e.id } });
        return { type: e.type, id: p.id, nom: p.nom, code: p.code, categorie: p.categorie, couleur: p.couleur, logo: p.logo, typesActivite: p.typesActivite, arret: null, description: p.description, contact: p.contact, telephone: p.telephone, email: p.email, adresse: p.adresse, siteWeb: p.siteWeb ?? p.siteExterne, facebookUrl: p.facebookUrl, nif: p.nif, stat: p.stat, responsableNom: p.responsableNom, responsableTelephone: p.responsableTelephone, paiementMode: p.paiementMode, paiementOperateur: p.paiementOperateur, paiementNumero: p.paiementNumero, paiementTitulaire: p.paiementTitulaire, conditionsVersion: p.conditionsVersion, actif: p.actif, createdAt: p.createdAt, comptes };
    }
    const o = await prisma.organisation.findUniqueOrThrow({ where: { id: e.id }, include: { arret: { select: { nom: true, lat: true, lng: true, city: { select: { name: true } } } } } });
    return { type: e.type, id: o.id, nom: o.nom, code: o.sigle, categorie: o.type, couleur: "#111827", logo: o.logo, typesActivite: o.typesActivite, arret: o.arret ? { nom: o.arret.nom, ville: o.arret.city.name, lat: o.arret.lat, lng: o.arret.lng } : null, description: o.description, contact: null, telephone: o.telephone, email: o.email, adresse: o.adresse ?? (o.arret ? `${o.arret.nom}, ${o.arret.city.name}` : null), siteWeb: o.siteWeb, facebookUrl: o.facebookUrl, nif: o.nif, stat: o.stat, responsableNom: o.responsableNom, responsableTelephone: o.responsableTelephone, paiementMode: o.paiementMode, paiementOperateur: o.paiementOperateur, paiementNumero: o.paiementNumero, paiementTitulaire: o.paiementTitulaire, conditionsVersion: null, actif: o.actif, createdAt: o.createdAt, comptes };
}
espaceRouter.get("/espace/profil", acces, ah(async (req, res) => {
    res.json(await profil(await espaceDe(req)));
}));
espaceRouter.put("/espace/profil", acces, ah(async (req, res) => {
    const e = await espaceDe(req);
    const d = ficheSchema.parse(req.body);
    verifierPaiement(d);
    if (e.type === "PARTENAIRE")
        await prisma.partenaire.update({ where: { id: e.id }, data: d });
    else {
        const { contact: _c, ...reste } = d;
        await prisma.organisation.update({ where: { id: e.id }, data: reste });
    }
    res.json(await profil(e));
}));
/** Logo de l'organisation (le logo d'un partenaire passe par /services/partenaires/:id/logo). */
espaceRouter.post("/espace/logo", acces, upload.single("fichier"), ah(async (req, res) => {
    const drop = (n) => (n && SAFE_NAME.test(n) ? unlink(path.join(UPLOAD_DIR, n)).catch(() => undefined) : undefined);
    try {
        const e = await espaceDe(req);
        if (!req.file?.mimetype.startsWith("image/"))
            throw new HttpError(400, "Le logo doit être une image (JPEG, PNG ou WebP).");
        const avant = e.type === "PARTENAIRE" ? (await prisma.partenaire.findUniqueOrThrow({ where: { id: e.id } })).logo : (await prisma.organisation.findUniqueOrThrow({ where: { id: e.id } })).logo;
        if (e.type === "PARTENAIRE")
            await prisma.partenaire.update({ where: { id: e.id }, data: { logo: req.file.filename } });
        else
            await prisma.organisation.update({ where: { id: e.id }, data: { logo: req.file.filename } });
        await drop(avant);
        res.json({ logo: req.file.filename });
    }
    catch (err) {
        await drop(req.file?.filename);
        throw err;
    }
}));
/** Logo d'une organisation : visible par tout utilisateur connecté. */
espaceRouter.get("/espace/logos/:name", ah(async (req, res) => {
    const name = String(req.params.name);
    if (!SAFE_NAME.test(name) || !(await prisma.organisation.findFirst({ where: { logo: name }, select: { id: true } })))
        throw new HttpError(404, "Logo introuvable.");
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.sendFile(name, { root: UPLOAD_DIR });
}));
/* ================================================================== */
/* Tableau de bord                                                      */
/* ================================================================== */
espaceRouter.get("/espace/tableau-de-bord", acces, ah(async (req, res) => {
    const e = await espaceDe(req);
    const maintenant = new Date();
    const mois = debutMois(maintenant);
    const depuis12 = new Date(Date.UTC(mois.getUTCFullYear(), mois.getUTCMonth() - 11, 1));
    const serie = Array.from({ length: 12 }, (_, i) => ({ mois: cleMois(new Date(Date.UTC(depuis12.getUTCFullYear(), depuis12.getUTCMonth() + i, 1))), ca: 0, encaisse: 0, transactions: 0, nouveauxMembres: 0 }));
    const dansSerie = (d) => serie.find((s) => s.mois === cleMois(d));
    if (e.type === "PARTENAIRE") {
        const [ops, offres, membres, adhesions, demandes, enAttente, aTerminer, echeances] = await Promise.all([
            prisma.operationService.findMany({ where: { partenaireId: e.id }, select: { id: true, libelle: true, type: true, actif: true } }),
            prisma.offrePartenaire.count({ where: { partenaireId: e.id, actif: true } }),
            prisma.membreService.findMany({ where: { adhesion: { partenaireId: e.id } }, select: { cible: true, actif: true, depuis: true } }),
            prisma.adhesionService.findMany({ where: { partenaireId: e.id }, select: { statut: true, valideeLe: true, signeLe: true, createdAt: true } }),
            prisma.demandeService.findMany({ where: { partenaireId: e.id, statut: ACTIVES, montant: { gt: 0 }, createdAt: { gte: depuis12 } }, select: { operationId: true, montant: true, netPartenaire: true, comCpp: true, paiementStatut: true, createdAt: true } }),
            prisma.demandeService.count({ where: { partenaireId: e.id, statut: { in: ["SOUMISE", "EN_COURS"] } } }),
            prisma.demandeService.count({ where: { partenaireId: e.id, statut: "VALIDEE", operation: { type: "RENDEZ_VOUS" }, realiseeLe: null } }),
            prisma.demandeService.count({ where: { partenaireId: e.id, dateFinPrestation: { gte: maintenant, lt: new Date(maintenant.getTime() + 30 * 86400000) } } }),
        ]);
        for (const d of demandes) {
            const s = dansSerie(d.createdAt);
            if (!s)
                continue;
            s.ca += d.montant;
            s.transactions++;
            if (d.paiementStatut === "PAYE" || d.paiementStatut === "REVERSE")
                s.encaisse += d.montant;
        }
        for (const m of membres) {
            const s = dansSerie(m.depuis);
            if (s)
                s.nouveauxMembres++;
        }
        const parOp = new Map();
        for (const d of demandes)
            parOp.set(d.operationId, (parOp.get(d.operationId) ?? 0) + d.montant);
        const duMois = demandes.filter((d) => d.createdAt >= mois);
        const parType = {};
        for (const o of ops.filter((x) => x.actif))
            parType[o.type] = (parType[o.type] ?? 0) + 1;
        const actifs = membres.filter((m) => m.actif);
        const parCible = {};
        for (const m of actifs)
            parCible[m.cible] = (parCible[m.cible] ?? 0) + 1;
        return res.json({
            type: e.type,
            kpi: {
                operations: ops.filter((o) => o.actif).length,
                offres,
                parType,
                membresActifs: actifs.length,
                nouveauxMembres: membres.filter((m) => m.depuis >= mois).length,
                parCible,
                cooperatives: adhesions.filter((a) => a.statut === "ACTIVE").length,
                nouvellesCooperatives: adhesions.filter((a) => a.statut === "ACTIVE" && (a.valideeLe ?? a.signeLe ?? a.createdAt) >= mois).length,
                caMois: duMois.reduce((s, d) => s + d.montant, 0),
                ca12: demandes.reduce((s, d) => s + d.montant, 0),
                netMois: duMois.reduce((s, d) => s + d.netPartenaire, 0),
                aEncaisser: demandes.filter((d) => d.paiementStatut === "A_PAYER").reduce((s, d) => s + d.montant, 0),
                transactionsMois: duMois.length,
                enAttente,
                aTerminer,
                echeances30j: echeances,
            },
            serie,
            top: [...parOp.entries()].map(([id, ca]) => ({ libelle: ops.find((o) => o.id === id)?.libelle ?? "—", type: ops.find((o) => o.id === id)?.type ?? null, ca })).sort((a, b) => b.ca - a.ca).slice(0, 5),
        });
    }
    // Organisation : coopératives rattachées, commissions système, intermédiation services
    const rattachements = await prisma.rattachement.findMany({ where: { organisationId: e.id }, select: { cooperativeId: true, depuis: true } });
    const coopIds = rattachements.map((r) => r.cooperativeId);
    const [commissions, vehicules, vehiculesGare, chauffeurs, servicesInterm, caisseAttente, lignesVers] = await Promise.all([
        prisma.commissionOrganisation.count({ where: { organisationId: e.id, actif: true } }),
        prisma.vehicule.count({ where: { cooperativeId: { in: coopIds } } }),
        prisma.vehicule.count({ where: { organisationVersementId: e.id, entiteVersement: "GARE" } }),
        prisma.chauffeur.count({ where: { cooperativeId: { in: coopIds }, statut: "ACTIF" } }),
        prisma.demandeService.findMany({ where: { OR: [{ intermediaireId: e.id }, { caisseId: e.id }], statut: ACTIVES, createdAt: { gte: depuis12 } }, select: { montant: true, comIntermediaire: true, intermediaireId: true, caisseId: true, paiementStatut: true, createdAt: true } }),
        prisma.demandeService.count({ where: { caisseId: e.id, modePaiement: "CAISSE_GARE", paiementStatut: "A_PAYER", statut: ACTIVES } }),
        commissionsOrgSurVersements(e.id, coopIds, depuis12),
    ]);
    for (const v of lignesVers) {
        const s = dansSerie(v.date);
        if (s) {
            s.ca += v.commission;
            s.transactions++;
            if (v.statut === "VERSE")
                s.encaisse += v.commission;
        }
    }
    for (const d of servicesInterm) {
        const s = dansSerie(d.createdAt);
        if (s && d.intermediaireId === e.id) {
            s.ca += d.comIntermediaire;
            s.transactions++;
            if (d.paiementStatut === "REVERSE")
                s.encaisse += d.comIntermediaire;
        }
    }
    for (const r of rattachements) {
        const s = dansSerie(r.depuis);
        if (s)
            s.nouveauxMembres++;
    }
    const duMois = serie[serie.length - 1];
    const coops = await prisma.cooperative.findMany({ where: { id: { in: coopIds } }, select: { id: true, name: true } });
    const parCoop = new Map();
    for (const v of lignesVers)
        parCoop.set(v.cooperative.id, (parCoop.get(v.cooperative.id) ?? 0) + v.commission);
    res.json({
        type: e.type,
        kpi: {
            operations: commissions,
            offres: 0,
            parType: { COMMISSIONS: commissions },
            membresActifs: coopIds.length,
            nouveauxMembres: rattachements.filter((r) => r.depuis >= mois).length,
            parCible: { COOPERATIVE: coopIds.length, VEHICULE: vehicules, CHAUFFEUR: chauffeurs },
            cooperatives: coopIds.length,
            nouvellesCooperatives: rattachements.filter((r) => r.depuis >= mois).length,
            vehiculesGare,
            caMois: duMois.ca,
            ca12: serie.reduce((s, x) => s + x.ca, 0),
            netMois: duMois.encaisse,
            aEncaisser: lignesVers.filter((v) => v.statut === "A_VERSER").reduce((s, v) => s + v.commission, 0),
            transactionsMois: duMois.transactions,
            enAttente: caisseAttente,
            aTerminer: 0,
            echeances30j: 0,
        },
        serie,
        top: [...parCoop.entries()].map(([id, ca]) => ({ libelle: coops.find((c) => c.id === id)?.name ?? "—", type: null, ca })).sort((a, b) => b.ca - a.ca).slice(0, 5),
    });
}));
/* ================================================================== */
/* Mes services                                                         */
/* ================================================================== */
espaceRouter.get("/espace/services", acces, ah(async (req, res) => {
    const e0 = await espaceDe(req);
    // une organisation qui propose ses propres services (la gare) les présente comme un partenaire
    const lie = e0.type === "ORGANISATION" ? await prisma.partenaire.findUnique({ where: { organisationId: e0.id }, select: { id: true, nom: true } }) : null;
    const e = lie ? { type: "PARTENAIRE", id: lie.id } : e0;
    let prestations = null;
    if (e.type === "PARTENAIRE") {
        const [operations, offres, stats, membres] = await Promise.all([
            prisma.operationService.findMany({ where: { partenaireId: e.id }, include: { typeDocument: { select: { libelle: true } }, _count: { select: { pieces: true } } }, orderBy: [{ type: "asc" }, { libelle: "asc" }] }),
            prisma.offrePartenaire.findMany({ where: { partenaireId: e.id }, orderBy: { createdAt: "desc" } }),
            prisma.demandeService.groupBy({ by: ["operationId"], where: { partenaireId: e.id, statut: ACTIVES }, _count: true, _sum: { montant: true } }),
            prisma.membreService.groupBy({ by: ["operationId"], where: { adhesion: { partenaireId: e.id }, actif: true }, _count: true }),
        ]);
        prestations = {
            type: "PARTENAIRE",
            partenaire: lie,
            operations: operations.map((o) => ({ ...o, noteInterne: undefined, demandes: stats.find((s) => s.operationId === o.id)?._count ?? 0, ca: stats.find((s) => s.operationId === o.id)?._sum.montant ?? 0, membresActifs: membres.find((m) => m.operationId === o.id)?._count ?? 0 })),
            offres: offres.map((o) => ({ ...o, noteInterne: undefined })),
        };
        if (!lie)
            return res.json(prestations);
    }
    const [commissions, intermediaire] = await Promise.all([
        prisma.commissionOrganisation.findMany({ where: { organisationId: e0.id }, include: { cooperative: { select: { name: true } } }, orderBy: [{ cooperativeId: "asc" }, { libelle: "asc" }] }),
        prisma.operationService.findMany({ where: { actif: true, comIntermediaire: { gt: 0 } }, include: { partenaire: { select: { nom: true, couleur: true } } }, orderBy: { libelle: "asc" } }),
    ]);
    res.json({ type: "ORGANISATION", commissions, intermediaire, prestations });
}));
/* ================================================================== */
/* Membres                                                              */
/* ================================================================== */
espaceRouter.get("/espace/membres", acces, ah(async (req, res) => {
    const e = await espaceDe(req);
    const { p, taille, skip } = page(req);
    const q = qStr(req, "q");
    const type = qStr(req, "type") ?? "TOUS";
    const statut = qStr(req, "statut") ?? "ACTIFS"; // ACTIFS | NOUVEAUX | INACTIFS | TOUS
    const mois = debutMois();
    if (e.type === "PARTENAIRE") {
        const where = {
            adhesion: { partenaireId: e.id },
            ...(type === "PERSONNE" ? { cible: { in: ["CHAUFFEUR", "PROPRIETAIRE", "MEMBRE"] } } : type !== "TOUS" ? { cible: type } : {}),
            ...(statut === "ACTIFS" ? { actif: true } : statut === "INACTIFS" ? { actif: false } : statut === "NOUVEAUX" ? { actif: true, depuis: { gte: mois } } : {}),
            ...(q ? { OR: [{ libelle: { contains: q, mode: "insensitive" } }, { adhesion: { cooperative: { name: { contains: q, mode: "insensitive" } } } }] } : {}),
        };
        const [total, lignes, parCible] = await Promise.all([
            prisma.membreService.count({ where }),
            prisma.membreService.findMany({ where, include: { operation: { select: { libelle: true } }, adhesion: { select: { cooperative: { select: { id: true, name: true } } } } }, orderBy: { depuis: "desc" }, skip, take: taille }),
            prisma.membreService.groupBy({ by: ["cible"], where: { adhesion: { partenaireId: e.id }, actif: true }, _count: true }),
        ]);
        return res.json({
            total, page: p, taille,
            compteurs: Object.fromEntries(parCible.map((x) => [x.cible, x._count])),
            lignes: lignes.map((m) => ({ id: m.id, type: m.cible, libelle: m.libelle, cooperative: m.adhesion.cooperative, offre: m.operation.libelle, depuis: m.depuis, jusquA: m.jusquA, actif: m.actif, nouveau: m.depuis >= mois })),
        });
    }
    // Organisation : coopératives rattachées, leurs véhicules et leur personnel roulant
    if (e.type === "ORGANISATION" && (type === "COOPERATIVE" || type === "VEHICULE" || type === "CHAUFFEUR" || type === "PERSONNE") && isParseAuthConfigured()) {
        const rows = await findAllParse("CppCooperative");
        const rattachees = rows.filter((c) => Array.isArray(c.organisationIds) && c.organisationIds.map(String).includes(e.id));
        const coopIds = new Set(rattachees.map((c) => c.objectId));
        const coopById = new Map(rattachees.map((c) => [c.objectId, { id: c.objectId, name: String(c.name ?? "") }]));
        if (type === "VEHICULE") {
            const vehicules = await findAllParse("CppTransportVehicule");
            const lignes = vehicules
                .filter((v) => {
                const relation = v.cooperativeId ?? v.cooperative;
                return coopIds.has(typeof relation === "object" ? String(relation?.objectId ?? "") : String(relation ?? ""));
            })
                .filter((v) => !q || [v.numero, v.marque, v.modele].some((x) => String(x ?? "").toLocaleLowerCase().includes(q.toLocaleLowerCase())))
                .filter((v) => statut !== "NOUVEAUX" || new Date(String(v.createdAt ?? 0)) >= mois)
                .sort((a, b) => String(a.numero ?? "").localeCompare(String(b.numero ?? "")));
            const total = lignes.length;
            return res.json({ total, page: p, taille, compteurs: { COOPERATIVE: rattachees.length, VEHICULE: total, CHAUFFEUR: 0 }, lignes: lignes.slice(skip, skip + taille).map((v) => {
                    const relation = v.cooperativeId ?? v.cooperative;
                    const cooperativeId = typeof relation === "object" ? String(relation?.objectId ?? "") : String(relation ?? "");
                    return { id: v.objectId, type: "VEHICULE", libelle: `${String(v.numero ?? "Véhicule")}${v.marque ? ` · ${v.marque}` : ""}`, cooperative: coopById.get(cooperativeId) ?? null, offre: "Véhicule d'une coopérative rattachée", depuis: v.createdAt, jusquA: null, actif: v.statut !== "HORS_SERVICE", nouveau: new Date(String(v.createdAt ?? 0)) >= mois };
                }) });
        }
        if (type === "CHAUFFEUR" || type === "PERSONNE") {
            const chauffeurs = await findAllParse("CppChauffeur");
            const lignes = chauffeurs
                .filter((c) => {
                const relation = c.cooperativeId ?? c.cooperative;
                return coopIds.has(typeof relation === "object" ? String(relation?.objectId ?? "") : String(relation ?? ""));
            })
                .filter((c) => statut === "TOUS" || (statut === "INACTIFS" ? c.statut !== "ACTIF" : c.statut === "ACTIF"))
                .filter((c) => statut !== "NOUVEAUX" || new Date(String(c.createdAt ?? 0)) >= mois)
                .filter((c) => !q || [c.nom, c.prenom, c.numeroPermis].some((x) => String(x ?? "").toLocaleLowerCase().includes(q.toLocaleLowerCase())))
                .sort((a, b) => String(a.nom ?? "").localeCompare(String(b.nom ?? "")));
            const total = lignes.length;
            return res.json({ total, page: p, taille, compteurs: { COOPERATIVE: rattachees.length, VEHICULE: 0, CHAUFFEUR: total }, lignes: lignes.slice(skip, skip + taille).map((c) => {
                    const relation = c.cooperativeId ?? c.cooperative;
                    const cooperativeId = typeof relation === "object" ? String(relation?.objectId ?? "") : String(relation ?? "");
                    return { id: c.objectId, type: "CHAUFFEUR", libelle: `${String(c.prenom ?? "")} ${String(c.nom ?? "")}`.trim(), cooperative: coopById.get(cooperativeId) ?? null, offre: c.fonction === "RECEVEUR" ? "Receveur" : "Chauffeur", depuis: c.createdAt, jusquA: null, actif: c.statut === "ACTIF", nouveau: new Date(String(c.createdAt ?? 0)) >= mois };
                }) });
        }
        const filtrees = rattachees
            .filter((c) => !q || String(c.name ?? "").toLocaleLowerCase().includes(q.toLocaleLowerCase()))
            .filter((c) => statut !== "NOUVEAUX" || new Date(String(c.createdAt ?? 0)) >= mois)
            .sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? "")));
        const total = filtrees.length;
        const lignes = filtrees.slice(skip, skip + taille).map((c) => ({ id: c.objectId, type: "COOPERATIVE", libelle: String(c.name ?? ""), cooperative: null, offre: "Coopérative rattachée", depuis: c.createdAt, jusquA: null, actif: c.status !== "INACTIF", nouveau: new Date(String(c.createdAt ?? 0)) >= mois }));
        return res.json({ total, page: p, taille, compteurs: { COOPERATIVE: rattachees.length, VEHICULE: 0, CHAUFFEUR: 0 }, lignes });
    }
    const rattachements = await prisma.rattachement.findMany({ where: { organisationId: e.id }, include: { cooperative: { select: { id: true, name: true, sigle: true, phone: true } } } });
    const coopIds = rattachements.map((r) => r.cooperativeId);
    const depuis = new Map(rattachements.map((r) => [r.cooperativeId, r.depuis]));
    const coopNom = new Map(rattachements.map((r) => [r.cooperativeId, r.cooperative]));
    const compteurs = {
        COOPERATIVE: coopIds.length,
        VEHICULE: await prisma.vehicule.count({ where: { cooperativeId: { in: coopIds } } }),
        CHAUFFEUR: await prisma.chauffeur.count({ where: { cooperativeId: { in: coopIds }, statut: "ACTIF" } }),
    };
    if (type === "VEHICULE") {
        const where = { cooperativeId: { in: coopIds }, ...(statut === "NOUVEAUX" ? { createdAt: { gte: mois } } : {}), ...(q ? { OR: [{ numero: { contains: q, mode: "insensitive" } }, { marque: { contains: q, mode: "insensitive" } }] } : {}) };
        const [total, vs] = await Promise.all([prisma.vehicule.count({ where }), prisma.vehicule.findMany({ where, orderBy: { numero: "asc" }, skip, take: taille })]);
        return res.json({ total, page: p, taille, compteurs, lignes: vs.map((v) => ({ id: v.id, type: "VEHICULE", libelle: `${v.numero}${v.marque ? ` · ${v.marque}` : ""}`, cooperative: coopNom.get(v.cooperativeId), offre: v.entiteVersement === "GARE" && v.organisationVersementId === e.id ? "Versement à la gare" : "Versement à la coopérative", depuis: v.createdAt, jusquA: null, actif: true, nouveau: v.createdAt >= mois })) });
    }
    if (type === "CHAUFFEUR" || type === "PERSONNE") {
        const where = { cooperativeId: { in: coopIds }, ...(statut === "INACTIFS" ? { statut: { not: "ACTIF" } } : statut === "TOUS" ? {} : { statut: "ACTIF" }), ...(statut === "NOUVEAUX" ? { createdAt: { gte: mois } } : {}), ...(q ? { OR: [{ nom: { contains: q, mode: "insensitive" } }, { prenom: { contains: q, mode: "insensitive" } }] } : {}) };
        const [total, cs] = await Promise.all([prisma.chauffeur.count({ where }), prisma.chauffeur.findMany({ where, orderBy: { nom: "asc" }, skip, take: taille })]);
        return res.json({ total, page: p, taille, compteurs, lignes: cs.map((c) => ({ id: c.id, type: "CHAUFFEUR", libelle: `${c.prenom ?? ""} ${c.nom}`.trim(), cooperative: coopNom.get(c.cooperativeId), offre: c.fonction === "RECEVEUR" ? "Receveur" : "Chauffeur", depuis: c.createdAt, jusquA: null, actif: c.statut === "ACTIF", nouveau: c.createdAt >= mois })) });
    }
    let coops = rattachements.filter((r) => (!q || r.cooperative.name.toLowerCase().includes(q.toLowerCase())) && (statut !== "NOUVEAUX" || r.depuis >= mois));
    const total = coops.length;
    coops = coops.sort((a, b) => a.cooperative.name.localeCompare(b.cooperative.name)).slice(skip, skip + taille);
    const nb = await prisma.vehicule.groupBy({ by: ["cooperativeId"], where: { cooperativeId: { in: coops.map((c) => c.cooperativeId) } }, _count: true });
    res.json({ total, page: p, taille, compteurs, lignes: coops.map((r) => ({ id: r.cooperativeId, type: "COOPERATIVE", libelle: r.cooperative.name, cooperative: null, offre: `${nb.find((x) => x.cooperativeId === r.cooperativeId)?._count ?? 0} véhicule(s)`, depuis: depuis.get(r.cooperativeId), jusquA: null, actif: true, nouveau: r.depuis >= mois })) });
}));
/* ================================================================== */
/* Vente : transactions, versements par coopérative, rapport mensuel    */
/* ================================================================== */
function periodeDe(req) {
    const mois = qStr(req, "mois");
    if (mois && /^\d{4}-\d{2}$/.test(mois)) {
        const [a, m] = mois.split("-").map(Number);
        return { depuis: new Date(Date.UTC(a, m - 1, 1)), jusqua: new Date(Date.UTC(a, m, 1)), mois };
    }
    const d = debutMois();
    return { depuis: d, jusqua: new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)), mois: cleMois(d) };
}
espaceRouter.get("/espace/transactions", acces, ah(async (req, res) => {
    const e = await espaceDe(req);
    const { p, taille, skip } = page(req);
    const { depuis, jusqua, mois } = periodeDe(req);
    const q = qStr(req, "q");
    const statut = qStr(req, "paiement"); // A_PAYER | PAYE | REVERSE
    if (e.type === "PARTENAIRE") {
        const where = {
            partenaireId: e.id, statut: ACTIVES, montant: { gt: 0 }, createdAt: { gte: depuis, lt: jusqua },
            ...(statut ? { paiementStatut: statut } : {}),
            ...(q ? { OR: [{ numero: { contains: q, mode: "insensitive" } }, { libelleCible: { contains: q, mode: "insensitive" } }, { cooperative: { name: { contains: q, mode: "insensitive" } } }, { operation: { libelle: { contains: q, mode: "insensitive" } } }] } : {}),
        };
        const [total, lignes, somme] = await Promise.all([
            prisma.demandeService.count({ where }),
            prisma.demandeService.findMany({ where, include: { cooperative: { select: { id: true, name: true } }, operation: { select: { libelle: true, type: true } } }, orderBy: { createdAt: "desc" }, skip, take: taille }),
            prisma.demandeService.aggregate({ where, _sum: { montant: true, netPartenaire: true, comCpp: true, comCoop: true, comIntermediaire: true } }),
        ]);
        return res.json({
            mois, total, page: p, taille,
            totaux: { montant: somme._sum.montant ?? 0, net: somme._sum.netPartenaire ?? 0, commissions: (somme._sum.comCpp ?? 0) + (somme._sum.comCoop ?? 0) + (somme._sum.comIntermediaire ?? 0) },
            lignes: lignes.map((d) => ({ id: d.id, numero: d.numero, date: d.createdAt, cooperative: d.cooperative, libelle: d.operation.libelle, type: d.operation.type, beneficiaire: d.libelleCible, montant: d.montant, commissions: d.comCpp + d.comCoop + d.comIntermediaire, net: d.netPartenaire, paiement: d.paiementStatut, mode: d.modePaiement, dateFinPrestation: d.dateFinPrestation })),
        });
    }
    // Organisation : commission système sur les versements des départs + commissions d'intermédiation des services
    const coopIds = await coopsRattachees(e.id);
    const vers = await commissionsOrgSurVersements(e.id, coopIds, depuis, jusqua);
    const serv = await prisma.demandeService.findMany({ where: { intermediaireId: e.id, statut: ACTIVES, createdAt: { gte: depuis, lt: jusqua } }, include: { cooperative: { select: { id: true, name: true } }, operation: { select: { libelle: true, type: true } } } });
    let toutes = [
        ...vers.map((v) => ({ id: v.id, numero: v.numero, date: v.date, cooperative: v.cooperative, libelle: `Versement départ (${v.nbPassagers} passagers)`, type: "VERSEMENT", beneficiaire: v.payeur, montant: v.recette, commissions: v.commission, net: v.commission, paiement: v.statut === "VERSE" ? "REVERSE" : "A_PAYER", mode: null, dateFinPrestation: null })),
        ...serv.map((d) => ({ id: d.id, numero: d.numero, date: d.createdAt, cooperative: d.cooperative, libelle: d.operation.libelle, type: d.operation.type, beneficiaire: d.libelleCible, montant: d.montant, commissions: d.comIntermediaire, net: d.comIntermediaire, paiement: d.paiementStatut, mode: d.modePaiement, dateFinPrestation: d.dateFinPrestation })),
    ];
    if (q)
        toutes = toutes.filter((t) => [t.numero, t.libelle, t.beneficiaire, t.cooperative.name].some((x) => x.toLowerCase().includes(q.toLowerCase())));
    if (statut)
        toutes = toutes.filter((t) => t.paiement === statut);
    toutes.sort((a, b) => b.date.getTime() - a.date.getTime());
    res.json({
        mois, total: toutes.length, page: p, taille,
        totaux: { montant: toutes.reduce((s, t) => s + t.montant, 0), net: toutes.reduce((s, t) => s + t.net, 0), commissions: toutes.reduce((s, t) => s + t.commissions, 0) },
        lignes: toutes.slice(skip, skip + taille),
    });
}));
/** Versements à faire par coopérative (mois choisi) : dû, réglé, reste et état. */
espaceRouter.get("/espace/versements", acces, ah(async (req, res) => {
    const e = await espaceDe(req);
    const { depuis, jusqua, mois } = periodeDe(req);
    const parCoop = new Map();
    const ligne = (c) => {
        const l = parCoop.get(c.id) ?? { cooperative: c, transactions: 0, montant: 0, du: 0, regle: 0, enAttente: 0 };
        parCoop.set(c.id, l);
        return l;
    };
    if (e.type === "PARTENAIRE") {
        const ds = await prisma.demandeService.findMany({ where: { partenaireId: e.id, statut: ACTIVES, montant: { gt: 0 }, createdAt: { gte: depuis, lt: jusqua } }, include: { cooperative: { select: { id: true, name: true } } } });
        for (const d of ds) {
            const l = ligne(d.cooperative);
            l.transactions++;
            l.montant += d.montant;
            l.du += d.netPartenaire;
            if (d.paiementStatut === "REVERSE")
                l.regle += d.netPartenaire;
            else if (d.paiementStatut === "PAYE")
                l.enAttente += d.netPartenaire; // payé par la coopérative, net à reverser par CPP
        }
    }
    else {
        const coopIds = await coopsRattachees(e.id);
        for (const v of await commissionsOrgSurVersements(e.id, coopIds, depuis, jusqua)) {
            const l = ligne(v.cooperative);
            l.transactions++;
            l.montant += v.recette;
            l.du += v.commission;
            if (v.statut === "VERSE")
                l.regle += v.commission;
        }
        const serv = await prisma.demandeService.findMany({ where: { intermediaireId: e.id, statut: ACTIVES, createdAt: { gte: depuis, lt: jusqua } }, include: { cooperative: { select: { id: true, name: true } } } });
        for (const d of serv) {
            const l = ligne(d.cooperative);
            l.transactions++;
            l.montant += d.montant;
            l.du += d.comIntermediaire;
            if (d.paiementStatut === "REVERSE")
                l.regle += d.comIntermediaire;
            else if (d.paiementStatut === "PAYE")
                l.enAttente += d.comIntermediaire;
        }
    }
    const lignes = [...parCoop.values()]
        .map((l) => {
        const reste = l.du - l.regle;
        return { ...l, reste, etat: l.du === 0 ? "AUCUN" : reste <= 0 ? "SOLDE" : l.regle > 0 || l.enAttente > 0 ? "PARTIEL" : "A_VERSER" };
    })
        .sort((a, b) => b.reste - a.reste);
    res.json({ mois, lignes, totaux: { du: lignes.reduce((s, l) => s + l.du, 0), regle: lignes.reduce((s, l) => s + l.regle, 0), reste: lignes.reduce((s, l) => s + l.reste, 0), enAttente: lignes.reduce((s, l) => s + l.enAttente, 0) } });
}));
/** Rapport mensuel macro de l'année : transactions, montants, dû, réglé, reste — par mois et par coopérative. */
espaceRouter.get("/espace/rapport-mensuel", acces, ah(async (req, res) => {
    const e = await espaceDe(req);
    const annee = Number(req.query.annee) || new Date().getUTCFullYear();
    const depuis = new Date(Date.UTC(annee, 0, 1));
    const jusqua = new Date(Date.UTC(annee + 1, 0, 1));
    const mois = Array.from({ length: 12 }, (_, i) => ({ mois: `${annee}-${String(i + 1).padStart(2, "0")}`, transactions: 0, montant: 0, du: 0, regle: 0, reste: 0, cooperatives: 0 }));
    const coopsParMois = mois.map(() => new Set());
    const parCoop = new Map();
    const ajouter = (date, coop, montant, du, regle) => {
        const i = date.getUTCMonth();
        const m = mois[i];
        m.transactions++;
        m.montant += montant;
        m.du += du;
        m.regle += regle;
        m.reste = m.du - m.regle;
        coopsParMois[i].add(coop.id);
        const c = parCoop.get(coop.id) ?? { cooperative: coop.name, mois: Array(12).fill(0), du: 0, regle: 0 };
        c.mois[i] += du;
        c.du += du;
        c.regle += regle;
        parCoop.set(coop.id, c);
    };
    if (e.type === "PARTENAIRE") {
        const ds = await prisma.demandeService.findMany({ where: { partenaireId: e.id, statut: ACTIVES, montant: { gt: 0 }, createdAt: { gte: depuis, lt: jusqua } }, include: { cooperative: { select: { id: true, name: true } } } });
        for (const d of ds)
            ajouter(d.createdAt, d.cooperative, d.montant, d.netPartenaire, d.paiementStatut === "REVERSE" ? d.netPartenaire : 0);
    }
    else {
        const coopIds = await coopsRattachees(e.id);
        for (const v of await commissionsOrgSurVersements(e.id, coopIds, depuis, jusqua))
            ajouter(v.date, v.cooperative, v.recette, v.commission, v.statut === "VERSE" ? v.commission : 0);
        const serv = await prisma.demandeService.findMany({ where: { intermediaireId: e.id, statut: ACTIVES, createdAt: { gte: depuis, lt: jusqua } }, include: { cooperative: { select: { id: true, name: true } } } });
        for (const d of serv)
            ajouter(d.createdAt, d.cooperative, d.montant, d.comIntermediaire, d.paiementStatut === "REVERSE" ? d.comIntermediaire : 0);
    }
    mois.forEach((m, i) => (m.cooperatives = coopsParMois[i].size));
    const tot = mois.reduce((s, m) => ({ transactions: s.transactions + m.transactions, montant: s.montant + m.montant, du: s.du + m.du, regle: s.regle + m.regle }), { transactions: 0, montant: 0, du: 0, regle: 0 });
    res.json({ annee, mois, totaux: { ...tot, reste: tot.du - tot.regle }, parCooperative: [...parCoop.values()].map((c) => ({ ...c, reste: c.du - c.regle })).sort((a, b) => b.du - a.du) });
}));
