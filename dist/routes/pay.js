/**
 * Matrice tarifaire (zone de départ → zone d'arrivée), vente en ligne par ligne,
 * publication dans CPP PAY, catégories de vente et catalogue (docs/CPP-PAY.md).
 */
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../db.js";
import { coopScope, HttpError, requireAuth, requireRole } from "../auth.js";
import { ah, parseDay } from "../util.js";
import { descriptionProduit, LIBELLE_COURT_MAX, libelleCourtAuto } from "../payLibelles.js";
import { findAllParse, updateParse } from "../parse.js";
export const payRouter = Router();
payRouter.use(requireAuth);
async function findLigne(req) {
    const l = await prisma.ligneReseau.findFirst({
        where: { id: String(req.params.id), ...coopScope(req) },
        include: { zones: { orderBy: { ordre: "asc" } }, arrets: { orderBy: { ordre: "asc" }, include: { arret: { include: { city: true } } } }, cooperative: true, matrice: true },
    });
    if (!l)
        throw new HttpError(404, "Ligne introuvable.");
    return l;
}
/* ------------------------------------------------------------------ */
/* Matrice tarifaire                                                    */
/* ------------------------------------------------------------------ */
const celluleSchema = z
    .object({
    zoneDepartId: z.string(),
    zoneArriveeId: z.string(),
    prixEnfant: z.coerce.number().int().min(0),
    prixStandard: z.coerce.number().int().min(0),
    prixHauteSaison: z.coerce.number().int().min(0),
})
    .refine((c) => c.prixEnfant <= c.prixStandard && c.prixStandard <= c.prixHauteSaison, {
    message: "Dans chaque case : prix enfant (minimum) ≤ prix standard ≤ prix haute saison (maximum).",
});
async function findParseLigne(req) {
    const row = (await findAllParse("CppLigneTaxibrousse", { objectId: String(req.params.id) }))[0];
    if (!row)
        return null;
    if (req.user.role !== "ADMIN" && row.cooperativeId !== req.user.cooperativeId)
        throw new HttpError(404, "Ligne introuvable.");
    return row;
}
payRouter.put("/reseau/lignes/:id/matrice", requireRole("ADMIN", "COOPERATIVE"), ah(async (req, res) => {
    const { cellules } = z.object({ cellules: z.array(celluleSchema).max(900) }).parse(req.body);
    const parseLine = await findParseLigne(req);
    if (parseLine) {
        const zones = Array.isArray(parseLine.zones) ? parseLine.zones : [];
        const zoneIds = new Set(zones.map((z, i) => String(z.id ?? `${parseLine.objectId}-z${i}`)));
        const seen = new Set();
        for (const c of cellules) {
            if (!zoneIds.has(c.zoneDepartId) || !zoneIds.has(c.zoneArriveeId))
                throw new HttpError(400, "Une zone de la matrice n'appartient pas à cette ligne.");
            const k = `${c.zoneDepartId}|${c.zoneArriveeId}`;
            if (seen.has(k))
                throw new HttpError(400, "Une même paire de zones apparaît deux fois.");
            seen.add(k);
        }
        await updateParse("CppLigneTaxibrousse", parseLine.objectId, { matrice: cellules });
        return res.json(cellules.map((c, i) => ({ ...c, id: `${parseLine.objectId}-m${i}`, ligneId: parseLine.objectId })));
    }
    const l = await findLigne(req);
    const zoneIds = new Set(l.zones.map((z) => z.id));
    const seen = new Set();
    for (const c of cellules) {
        if (!zoneIds.has(c.zoneDepartId) || !zoneIds.has(c.zoneArriveeId))
            throw new HttpError(400, "Une zone de la matrice n'appartient pas à cette ligne.");
        const k = `${c.zoneDepartId}|${c.zoneArriveeId}`;
        if (seen.has(k))
            throw new HttpError(400, "Une même paire de zones apparaît deux fois.");
        seen.add(k);
    }
    await prisma.$transaction([
        prisma.tarifMatrice.deleteMany({ where: { ligneId: l.id } }),
        prisma.tarifMatrice.createMany({ data: cellules.map((c) => ({ ...c, ligneId: l.id })) }),
        prisma.ligneReseau.update({ where: { id: l.id }, data: { updatedAt: new Date() } }),
    ]);
    res.json(await prisma.tarifMatrice.findMany({ where: { ligneId: l.id } }));
}));
/* ------------------------------------------------------------------ */
/* Vente en ligne et publication CPP PAY                                */
/* ------------------------------------------------------------------ */
/** Prérequis de la vente en ligne d'une ligne. */
async function prerequis(l) {
    const derniere = await prisma.conditionsVente.findFirst({ orderBy: { version: "desc" } });
    const manques = [];
    if (!l.cooperative.venteEnLigneActive)
        manques.push("La coopérative n'a pas activé la vente en ligne (Ma coopérative → Vente en ligne).");
    else if (!derniere || l.cooperative.conditionsAccepteesVersion !== derniere.version)
        manques.push("La coopérative doit accepter la dernière version des conditions de vente.");
    if (!(await prisma.commission.count({ where: { cooperativeId: l.cooperativeId, actif: true } })))
        manques.push("Les commissions de la coopérative ne sont pas définies par CPP.");
    if (!l.actif)
        manques.push("La ligne est inactive.");
    if (!l.matrice.length)
        manques.push("La matrice tarifaire de la ligne est vide.");
    return manques;
}
payRouter.get("/reseau/lignes/:id/vente-en-ligne", ah(async (req, res) => {
    const l = await findLigne(req);
    res.json({ venteEnLigne: l.venteEnLigne, prerequisManquants: await prerequis(l) });
}));
payRouter.post("/reseau/lignes/:id/vente-en-ligne", requireRole("ADMIN", "COOPERATIVE"), ah(async (req, res) => {
    const l = await findLigne(req);
    const { active } = z.object({ active: z.boolean() }).parse(req.body);
    if (active) {
        const manques = await prerequis(l);
        if (manques.length)
            throw new HttpError(409, manques[0]);
        await prisma.ligneReseau.update({ where: { id: l.id }, data: { venteEnLigne: true } });
    }
    else {
        await prisma.$transaction([
            prisma.ligneReseau.update({ where: { id: l.id }, data: { venteEnLigne: false } }),
            prisma.payProduit.updateMany({ where: { ligneId: l.id }, data: { statut: "RETIRE" } }),
        ]);
    }
    res.json({ ok: true, venteEnLigne: active });
}));
/**
 * Publication : un produit CPP PAY par case de la matrice.
 * Sens déduit de l'ordre des zones (départ avant arrivée → aller, sinon retour) ;
 * gare de départ = premier arrêt du sens rattaché à la zone de départ.
 */
payRouter.post("/reseau/lignes/:id/publier", requireRole("ADMIN", "COOPERATIVE"), ah(async (req, res) => {
    res.json(await publierLigne(await findLigne(req)));
}));
/**
 * Synchronisation : transpose toutes les lignes en vente en ligne de la coopérative dans le catalogue CPP PAY
 * (republie chaque matrice) et rend compte ligne par ligne.
 */
payRouter.post("/pay/synchroniser", requireRole("ADMIN", "COOPERATIVE"), ah(async (req, res) => {
    const scope = coopScope(req);
    const cooperativeId = req.user.role === "ADMIN" ? (typeof req.body?.cooperativeId === "string" ? req.body.cooperativeId : undefined) : scope.cooperativeId;
    const lignes = await prisma.ligneReseau.findMany({
        where: { ...(cooperativeId ? { cooperativeId } : {}) },
        include: { zones: { orderBy: { ordre: "asc" } }, arrets: { orderBy: { ordre: "asc" }, include: { arret: { include: { city: true } } } }, cooperative: true, matrice: true },
        orderBy: { code: "asc" },
    });
    const resultats = [];
    for (const l of lignes) {
        if (!l.venteEnLigne) {
            resultats.push({ ligneId: l.id, code: l.code, nom: l.nom, statut: "IGNOREE", publies: 0, message: "Vente en ligne non activée pour cette ligne.", publieLe: null });
            continue;
        }
        try {
            const r = await publierLigne(l);
            resultats.push({ ligneId: l.id, code: l.code, nom: l.nom, statut: "SYNCHRONISEE", publies: r.publies, message: r.ignores.length ? `${r.ignores.length} case(s) ignorée(s)` : null, publieLe: r.publieLe });
        }
        catch (e) {
            resultats.push({ ligneId: l.id, code: l.code, nom: l.nom, statut: "ERREUR", publies: 0, message: e instanceof HttpError ? e.message : "Erreur inattendue.", publieLe: null });
        }
    }
    res.json({ resultats, synchronisees: resultats.filter((r) => r.statut === "SYNCHRONISEE").length });
}));
async function publierLigne(l) {
    {
        if (!l.venteEnLigne)
            throw new HttpError(409, "Activez d'abord la vente en ligne de cette ligne.");
        const manques = await prerequis(l);
        if (manques.length)
            throw new HttpError(409, manques[0]);
        const zone = new Map(l.zones.map((z) => [z.id, z]));
        const ignores = [];
        const produits = [];
        for (const c of l.matrice) {
            const zd = zone.get(c.zoneDepartId);
            const za = zone.get(c.zoneArriveeId);
            const sens = zd.ordre <= za.ordre ? "ALLER" : "RETOUR";
            const passages = l.arrets.filter((a) => a.sens === sens);
            const gare = passages.find((p) => p.zoneId === zd.id);
            const arrivee = [...passages].reverse().find((p) => p.zoneId === za.id);
            if (!gare || !arrivee) {
                ignores.push(`${zd.nom} → ${za.nom} : aucun arrêt du sens ${sens.toLowerCase()} dans ${!gare ? zd.nom : za.nom}`);
                continue;
            }
            produits.push({
                cooperativeId: l.cooperativeId,
                ligneId: l.id,
                gareDepartId: gare.arretId,
                zoneDepartId: zd.id,
                zoneArriveeId: za.id,
                code: `${l.code}-${zd.ordre}${za.ordre}`,
                libelle: `${gare.arret.nom} → ${arrivee.arret.nom}`,
                libelleCourt: libelleCourtAuto(l.type, gare.arret, arrivee.arret),
                description: descriptionProduit({
                    type: l.type,
                    typeAutre: l.typeAutre,
                    ligneCode: l.code,
                    ligneNom: l.nom,
                    depart: gare.arret,
                    arrivee: arrivee.arret,
                    zoneDepart: zd.nom,
                    zoneArrivee: za.nom,
                    distanceKm: gare.distanceKm != null && arrivee.distanceKm != null ? arrivee.distanceKm - gare.distanceKm : null,
                    dureeMinutes: gare.tempsMinutes != null && arrivee.tempsMinutes != null ? arrivee.tempsMinutes - gare.tempsMinutes : null,
                    cooperative: l.cooperative.name,
                }),
                prixEnfant: c.prixEnfant,
                prixStandard: c.prixStandard,
                prixHauteSaison: c.prixHauteSaison,
            });
        }
        if (!produits.length)
            throw new HttpError(409, "Aucun produit publiable : rattachez les arrêts aux zones de la matrice.");
        // Libellés courts identiques au sein de la ligne (ex. deux zones dans la même ville) : on ajoute le n° de zone
        const compte = new Map();
        for (const p of produits)
            compte.set(p.libelleCourt, (compte.get(p.libelleCourt) ?? 0) + 1);
        for (const p of produits) {
            if ((compte.get(p.libelleCourt) ?? 0) > 1) {
                const zd = zone.get(p.zoneDepartId);
                const za = zone.get(p.zoneArriveeId);
                const suffixe = ` Z${zd.ordre}${za.ordre}`;
                p.libelleCourt = `${p.libelleCourt.slice(0, LIBELLE_COURT_MAX - suffixe.length)}${suffixe}`;
            }
            p.libelleCourtAuto = p.libelleCourt;
        }
        // Libellés courts saisis à la main : conservés
        const manuels = new Set((await prisma.payProduit.findMany({ where: { ligneId: l.id, libelleCourtManuel: true }, select: { zoneDepartId: true, zoneArriveeId: true } })).map((m) => `${m.zoneDepartId}|${m.zoneArriveeId}`));
        const now = new Date();
        await prisma.$transaction(async (tx) => {
            const keys = produits.map((p) => ({ zoneDepartId: p.zoneDepartId, zoneArriveeId: p.zoneArriveeId }));
            await tx.payProduit.updateMany({ where: { ligneId: l.id, NOT: { OR: keys } }, data: { statut: "RETIRE" } });
            for (const p of produits) {
                await tx.payProduit.upsert({
                    where: { ligneId_zoneDepartId_zoneArriveeId: { ligneId: l.id, zoneDepartId: p.zoneDepartId, zoneArriveeId: p.zoneArriveeId } },
                    create: { ...p, publieLe: now },
                    update: {
                        ...p,
                        ...(manuels.has(`${p.zoneDepartId}|${p.zoneArriveeId}`) ? { libelleCourt: undefined } : {}),
                        statut: "PUBLIE",
                        publieLe: now,
                        version: { increment: 1 },
                    },
                });
            }
        });
        return { publies: produits.length, ignores, publieLe: now };
    }
}
/** Libellé court personnalisé d'un article (vide = retour au libellé automatique à la prochaine publication). */
payRouter.put("/pay/produits/:id/libelle-court", requireRole("ADMIN", "COOPERATIVE"), ah(async (req, res) => {
    const p = await prisma.payProduit.findFirst({ where: { id: String(req.params.id), ...coopScope(req) } });
    if (!p)
        throw new HttpError(404, "Article introuvable.");
    const { libelleCourt } = z
        .object({
        libelleCourt: z
            .string()
            .trim()
            .max(LIBELLE_COURT_MAX, `Libellé court : ${LIBELLE_COURT_MAX} caractères maximum.`)
            .refine((v) => v === "" || v.length >= 3, "Libellé court : 3 caractères minimum.")
            .refine((v) => /^[ -~]*$/.test(v), "Libellé court : caractères simples uniquement (sans accent), pour l'affichage caisse et le ticket."),
    })
        .parse(req.body);
    const updated = await prisma.payProduit.update({
        where: { id: p.id },
        data: libelleCourt
            ? { libelleCourt: libelleCourt.toUpperCase(), libelleCourtManuel: true }
            : { libelleCourt: p.libelleCourtAuto || p.code, libelleCourtManuel: false },
    });
    res.json({ id: updated.id, libelleCourt: updated.libelleCourt, libelleCourtManuel: updated.libelleCourtManuel });
}));
/* ------------------------------------------------------------------ */
/* Catégories de vente (super admin) et catalogue                       */
/* ------------------------------------------------------------------ */
const categorieSchema = z
    .object({
    nom: z.string().trim().min(2).max(40),
    typePrix: z.enum(["ENFANT", "STANDARD", "HAUTE_SAISON"]),
    couleur: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
    dateDebut: z.string().nullable().optional(),
    dateFin: z.string().nullable().optional(),
    ordre: z.coerce.number().int().min(0).default(0),
    actif: z.boolean().default(true),
})
    .transform((c) => ({ ...c, dateDebut: c.dateDebut ? parseDay(c.dateDebut) : null, dateFin: c.dateFin ? parseDay(c.dateFin) : null }))
    .refine((c) => !c.dateDebut || !c.dateFin || c.dateFin >= c.dateDebut, { message: "La date de fin de publication précède la date de début.", path: ["dateFin"] });
payRouter.get("/pay/categories", ah(async (_req, res) => {
    res.json(await prisma.categorieVente.findMany({ orderBy: [{ ordre: "asc" }, { nom: "asc" }] }));
}));
payRouter.post("/pay/categories", requireRole("ADMIN"), ah(async (req, res) => {
    res.status(201).json(await prisma.categorieVente.create({ data: categorieSchema.parse(req.body) }));
}));
payRouter.put("/pay/categories/:id", requireRole("ADMIN"), ah(async (req, res) => {
    const id = String(req.params.id);
    if (!(await prisma.categorieVente.findUnique({ where: { id } })))
        throw new HttpError(404, "Catégorie introuvable.");
    res.json(await prisma.categorieVente.update({ where: { id }, data: categorieSchema.parse(req.body) }));
}));
payRouter.delete("/pay/categories/:id", requireRole("ADMIN"), ah(async (req, res) => {
    const id = String(req.params.id);
    if (!(await prisma.categorieVente.findUnique({ where: { id } })))
        throw new HttpError(404, "Catégorie introuvable.");
    await prisma.categorieVente.delete({ where: { id } });
    res.json({ ok: true });
}));
/** Catalogue : coopérative (la sienne), admin (toutes), organisation (coopératives rattachées ; gare : produits au départ de sa gare). */
async function catalogueScope(req) {
    if (req.user.role !== "ORGANISATION")
        return coopScope(req);
    const me = await prisma.user.findUnique({ where: { id: req.user.id }, include: { organisation: { include: { rattachements: { select: { cooperativeId: true } } } } } });
    const org = me?.organisation;
    if (!org)
        throw new HttpError(403, "Aucune organisation associée à ce compte.");
    return { cooperativeId: { in: org.rattachements.map((r) => r.cooperativeId) }, ...(org.type === "GARE" && org.arretId ? { gareDepartId: org.arretId } : {}) };
}
export function categorieVisible(c, jour) {
    return c.actif && (!c.dateDebut || c.dateDebut <= jour) && (!c.dateFin || c.dateFin >= jour);
}
const PRIX = { ENFANT: "prixEnfant", STANDARD: "prixStandard", HAUTE_SAISON: "prixHauteSaison" };
/**
 * Catalogue CPP PAY : catalogues = gares de départ, produits = lignes, variantes = trajets zone → zone,
 * prix par catégorie de vente visible à la date demandée.
 */
payRouter.get("/pay/catalogue", ah(async (req, res) => {
    const jour = typeof req.query.date === "string" && req.query.date ? parseDay(req.query.date) : parseDay(new Date().toISOString().slice(0, 10));
    const toutes = req.query.statut === "tous";
    const [produits, categories] = await Promise.all([
        prisma.payProduit.findMany({
            where: { ...(await catalogueScope(req)), ...(toutes ? {} : { statut: "PUBLIE" }) },
            include: {
                gareDepart: { include: { city: { select: { name: true, code: true } } } },
                ligne: { select: { id: true, code: true, nom: true, type: true, typeAutre: true, couleur: true, villeDepartId: true, villeArriveeId: true } },
                cooperative: { select: { id: true, name: true } },
                zoneDepart: { select: { nom: true, ordre: true } },
                zoneArrivee: { select: { nom: true, ordre: true } },
            },
            orderBy: [{ code: "asc" }],
        }),
        prisma.categorieVente.findMany({ orderBy: [{ ordre: "asc" }, { nom: "asc" }] }),
    ]);
    const visibles = categories.filter((c) => categorieVisible(c, jour));
    const gares = new Map();
    for (const p of produits) {
        const g = gares.get(p.gareDepartId) ?? { id: p.gareDepart.id, nom: p.gareDepart.nom, ville: p.gareDepart.city.name, type: p.gareDepart.type, lat: p.gareDepart.lat, lng: p.gareDepart.lng, lignes: new Map() };
        const list = g.lignes.get(p.ligneId) ?? [];
        list.push({
            id: p.id,
            code: p.code,
            libelle: p.libelle,
            libelleCourt: p.libelleCourt || p.code,
            libelleCourtManuel: p.libelleCourtManuel,
            description: p.description,
            zoneDepart: p.zoneDepart.nom,
            zoneArrivee: p.zoneArrivee.nom,
            statut: p.statut,
            version: p.version,
            publieLe: p.publieLe,
            prix: { ENFANT: p.prixEnfant, STANDARD: p.prixStandard, HAUTE_SAISON: p.prixHauteSaison },
            prixAffiches: visibles.map((c) => ({ categorieId: c.id, categorie: c.nom, typePrix: c.typePrix, prix: p[PRIX[c.typePrix]] })),
        });
        g.lignes.set(p.ligneId, list);
        gares.set(p.gareDepartId, g);
    }
    const lignes = new Map(produits.map((p) => [p.ligneId, { ...p.ligne, cooperative: p.cooperative }]));
    res.json({
        date: jour.toISOString().slice(0, 10),
        categories: categories.map((c) => ({ ...c, visible: categorieVisible(c, jour) })),
        catalogues: [...gares.values()]
            .map((g) => ({ ...g, lignes: [...g.lignes.entries()].map(([id, variantes]) => ({ ...lignes.get(id), variantes })) }))
            .sort((a, b) => a.ville.localeCompare(b.ville) || a.nom.localeCompare(b.nom)),
        totaux: { produits: produits.length, gares: gares.size, lignes: lignes.size },
    });
}));
