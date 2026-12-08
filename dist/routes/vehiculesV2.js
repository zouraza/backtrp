/**
 * Véhicules V2 — fiche véhicule complète (docs/VEHICULES-V2.md).
 * La V1 (/api/vehicules) n'est pas modifiée ; seule la table DocumentVehicule (papier en cours)
 * est tenue à jour quand une nouvelle version de document est ajoutée.
 */
import { Router } from "express";
import { randomUUID } from "node:crypto";
import { unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { prisma } from "../db.js";
import { coopScope, HttpError, requireAuth, requireRole } from "../auth.js";
import { ah, dayKey, pagination, searchParam } from "../util.js";
import { docState } from "./vehicules.js";
import { SAFE_NAME, UPLOAD_DIR, upload } from "../uploads.js";
import { activiteSchema, normaliserActivite } from "../activites.js";
import { activiteParam } from "../activites.js";
import { createParse, findAllParse, isParseAuthConfigured, updateParse } from "../parse.js";
export const vehiculesV2Router = Router();
vehiculesV2Router.use(requireAuth);
const DOC_TYPES = ["ASSURANCE", "LICENCE", "CARTE_GRISE", "VISITE_TECHNIQUE"];
const today = () => new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
const canEdit = requireRole("ADMIN", "COOPERATIVE");
function parseOwnerId(value) {
    return value && typeof value === "object" ? String(value.objectId ?? "") : String(value ?? "");
}
function parsePointerId(value) {
    return value && typeof value === "object" ? String(value.objectId ?? "") : String(value ?? "");
}
function parseEquipeId(value) {
    return String(value?.id ?? value?.objectId ?? "");
}
async function findParseVehicleForRequest(req) {
    if (!isParseAuthConfigured())
        return undefined;
    const vehicle = (await findAllParse("CppTransportVehicule", { objectId: String(req.params.id) }))[0];
    if (!vehicle)
        return undefined;
    const scope = coopScope(req);
    const cooperativeId = parsePointerId(vehicle.cooperative ?? vehicle.cooperativeId);
    if (scope.cooperativeId && cooperativeId !== scope.cooperativeId)
        throw new HttpError(404, "Véhicule introuvable.");
    return vehicle;
}
async function parseChauffeurForVehicle(req, vehicle, chauffeurId) {
    const chauffeur = (await findAllParse("CppChauffeur", { objectId: chauffeurId }))[0];
    const vehicleCooperativeId = parsePointerId(vehicle.cooperative ?? vehicle.cooperativeId);
    const chauffeurCooperativeId = parsePointerId(chauffeur?.cooperativeId ?? chauffeur?.cooperative);
    if (!chauffeur || (vehicleCooperativeId && chauffeurCooperativeId !== vehicleCooperativeId)) {
        throw new HttpError(400, "Chauffeur introuvable dans la coopérative.");
    }
    return chauffeur;
}
function parseEquipeResponse(member, chauffeur) {
    return {
        id: parseEquipeId(member),
        role: member.role,
        chauffeur: chauffeur ? {
            id: chauffeur.objectId,
            nom: String(chauffeur.nom ?? ""),
            prenom: chauffeur.prenom ?? null,
            telephone: chauffeur.telephone ?? null,
            categoriePermis: chauffeur.categoriePermis ?? null,
        } : null,
        nom: member.nom ?? null,
        telephone: member.telephone ?? null,
        depuis: member.depuis ?? null,
    };
}
function parseVehicleActivity(vehicle) {
    const value = vehicle.typeActivite ?? vehicle.type;
    return normaliserActivite(value);
}
function statutParse(value) {
    const statut = String(value ?? "").trim().toUpperCase();
    if (statut.includes("HORS"))
        return "HORS_SERVICE";
    if (statut.includes("MAINT"))
        return "MAINTENANCE";
    if (statut.includes("SERVICE"))
        return "EN_SERVICE";
    return "DISPONIBLE";
}
async function findVehicule(req) {
    const v = await prisma.vehicule.findFirst({ where: { id: String(req.params.id), ...coopScope(req) } });
    if (!v)
        throw new HttpError(404, "Véhicule introuvable.");
    return v;
}
async function auteur(req) {
    const u = await prisma.user.findUnique({ where: { id: req.user.id }, select: { displayName: true, username: true } });
    return u?.displayName ?? u?.username ?? null;
}
async function logEvent(req, vehiculeId, type, message) {
    await prisma.vehiculeEvent.create({ data: { vehiculeId, type, message, auteurNom: await auteur(req) } });
}
function papiers(docs) {
    const list = DOC_TYPES.map((type) => {
        const d = docs.find((x) => x.type === type);
        return { type, dateValidite: d?.dateValidite ?? null, etat: docState(d?.dateValidite) };
    });
    return { list, ok: list.every((p) => p.etat === "OK" || p.etat === "EXPIRE_BIENTOT") };
}
/* ------------------------------------------------------------------ */
/* Liste avec résumé                                                    */
/* ------------------------------------------------------------------ */
vehiculesV2Router.get("/vehicules", ah(async (req, res) => {
    const { skip, take, page, pageSize } = pagination(req);
    const search = searchParam(req);
    const scope = coopScope(req);
    const statut = typeof req.query.statut === "string" && req.query.statut ? req.query.statut : undefined;
    const modeleId = typeof req.query.modeleId === "string" && req.query.modeleId ? req.query.modeleId : undefined;
    const papiersKo = req.query.papiers === "KO";
    const sort = String(req.query.sort ?? "numero");
    const activite = req.query.activite === "NON_PRECISE" ? null : activiteParam(req.query.activite);
    const [parseVehicles, parseCooperatives, parseOwners] = await Promise.all([
        findAllParse("CppTransportVehicule"),
        findAllParse("CppCooperative"),
        findAllParse("CppProprietaire"),
    ]);
    const cooperativeNames = new Map(parseCooperatives.map((c) => [c.objectId, String(c.name ?? c.nom ?? "")]));
    const ownerNames = new Map(parseOwners.map((p) => [p.objectId, { id: p.objectId, nom: String(p.nom ?? ""), telephone: typeof p.telephone === "string" ? p.telephone : null }]));
    const filteredParseVehicles = parseVehicles.filter((v) => {
        const pointerId = v.cooperative && typeof v.cooperative === "object" ? v.cooperative.objectId : undefined;
        const cooperativeName = pointerId ? cooperativeNames.get(pointerId) ?? String(v.cooperative.name ?? "") : "";
        const inCooperative = !scope.cooperativeId || pointerId === scope.cooperativeId;
        const matchesSearch = !search || [v.numero, v.marque, cooperativeName].some((value) => String(value ?? "").toLowerCase().includes(search.toLowerCase()));
        const matchesStatus = !statut || statutParse(v.status ?? v.statut) === statut;
        const matchesActivity = activite === undefined || (activite === null ? !parseVehicleActivity(v) : parseVehicleActivity(v) === activite);
        return inCooperative && matchesSearch && matchesStatus && matchesActivity;
    });
    const itemsParse = filteredParseVehicles.slice(skip, skip + take).map((v) => {
        const pointerId = v.cooperative && typeof v.cooperative === "object" ? v.cooperative.objectId : undefined;
        const cooperativeName = pointerId ? cooperativeNames.get(pointerId) ?? String(v.cooperative.name ?? "") : "Non renseignée";
        return {
            id: v.objectId,
            numero: String(v.numero ?? "—"),
            cooperative: { id: pointerId ?? "", name: cooperativeName },
            marque: v.marque ?? null,
            modele: v.modele ? { id: String(v.modele.objectId ?? ""), name: String(v.modele.name ?? v.modele) } : null,
            placeMax: Number(v.placeMax ?? 0),
            statut: statutParse(v.status ?? v.statut),
            typeActivite: parseVehicleActivity(v),
            proprietaire: ownerNames.get(parseOwnerId(v.proprietaireId ?? v.proprietaire)) ?? null,
            photo: null,
            titulaire: null,
            papiers: [],
            papiersOk: true,
            prochainDepart: null,
            departs30j: 0,
        };
    });
    const parStatutParse = Object.fromEntries(["DISPONIBLE", "EN_SERVICE", "MAINTENANCE", "HORS_SERVICE"].map((s) => [s, filteredParseVehicles.filter((v) => statutParse(v.status ?? v.statut) === s).length]));
    return res.json({ items: itemsParse, total: filteredParseVehicles.length, page, pageSize, synthese: { total: filteredParseVehicles.length, parStatut: parStatutParse, papiersAregulariser: 0 } });
    /* La lecture historique Prisma est conservée ci-dessous pour la migration, mais n'est plus la source de la liste. */
    const where = {
        ...scope,
        ...(statut ? { statut: statut } : {}),
        ...(modeleId ? { modeleId } : {}),
        ...(activite !== undefined ? { typeActivite: activite } : {}),
        ...(search
            ? {
                OR: [
                    { numero: { contains: search, mode: "insensitive" } },
                    { marque: { contains: search, mode: "insensitive" } },
                    { cooperative: { name: { contains: search, mode: "insensitive" } } },
                    { equipe: { some: { chauffeur: { nom: { contains: search, mode: "insensitive" } } } } },
                ],
            }
            : {}),
        // papiers à régulariser : un des 4 papiers expiré ou manquant
        ...(papiersKo
            ? { OR: [{ documents: { some: { dateValidite: { lt: today() } } } }, ...DOC_TYPES.map((type) => ({ documents: { none: { type } } }))] }
            : {}),
    };
    const orderBy = sort === "statut" ? { statut: "asc" } : sort === "modele" ? { modele: { name: "asc" } } : sort === "recent" ? { createdAt: "desc" } : { numero: "asc" };
    const since30 = new Date(today().getTime() - 30 * 86400000);
    const [rows, total, counts] = await Promise.all([
        prisma.vehicule.findMany({
            where,
            orderBy,
            skip,
            take,
            include: {
                cooperative: { select: { id: true, name: true } },
                modele: { select: { id: true, name: true } },
                proprietaire: { select: { id: true, nom: true } },
                documents: { select: { type: true, dateValidite: true } },
                photos: { where: { principale: true }, select: { fichier: true }, take: 1 },
                equipe: { where: { role: "TITULAIRE" }, include: { chauffeur: { select: { nom: true, prenom: true } } }, take: 1 },
                departures: {
                    where: { date: { gte: today() }, statut: { not: "ANNULE" } },
                    orderBy: [{ date: "asc" }, { heure: "asc" }],
                    take: 1,
                    include: { ligne: { include: { destination: { select: { name: true } } } } },
                },
                _count: { select: { departures: { where: { date: { gte: since30, lt: today() }, statut: { not: "ANNULE" } } } } },
            },
        }),
        prisma.vehicule.count({ where }),
        prisma.vehicule.groupBy({ by: ["statut"], where: { ...scope, ...(activite !== undefined ? { typeActivite: activite } : {}) }, _count: { _all: true } }), // tuiles : périmètre de l'activité choisie
    ]);
    const items = rows.map((v) => {
        const p = papiers(v.documents);
        const next = v.departures[0];
        const tit = v.equipe[0];
        return {
            id: v.id,
            numero: v.numero,
            cooperative: v.cooperative,
            marque: v.marque,
            modele: v.modele,
            placeMax: v.placeMax,
            statut: v.statut,
            typeActivite: v.typeActivite,
            proprietaire: v.proprietaire,
            photo: v.photos[0]?.fichier ?? null,
            titulaire: tit ? (tit.chauffeur ? `${tit.chauffeur.nom} ${tit.chauffeur.prenom ?? ""}`.trim() : tit.nom) : null,
            papiers: p.list,
            papiersOk: p.ok,
            prochainDepart: next ? { date: dayKey(next.date), heure: next.heure, destination: next.ligne.destination.name } : null,
            departs30j: v._count.departures,
        };
    });
    const parStatut = Object.fromEntries(counts.map((c) => [c.statut, c._count._all]));
    const papiersAregulariser = await prisma.vehicule.count({
        where: { ...scope, ...(activite !== undefined ? { typeActivite: activite } : {}), OR: [{ documents: { some: { dateValidite: { lt: today() } } } }, ...DOC_TYPES.map((type) => ({ documents: { none: { type } } }))] },
    });
    res.json({ items, total, page, pageSize, synthese: { total: counts.reduce((s, c) => s + c._count._all, 0), parStatut, papiersAregulariser } });
}));
/* ------------------------------------------------------------------ */
/* Fiche                                                                */
/* ------------------------------------------------------------------ */
vehiculesV2Router.get("/vehicules/:id", ah(async (req, res) => {
    const parseRows = await findAllParse("CppTransportVehicule", { objectId: String(req.params.id) });
    const parseVehicle = parseRows[0];
    if (parseVehicle) {
        const scope = coopScope(req);
        const pointerId = parseVehicle.cooperative && typeof parseVehicle.cooperative === "object" ? parseVehicle.cooperative.objectId : undefined;
        if (scope.cooperativeId && pointerId !== scope.cooperativeId)
            throw new HttpError(404, "Véhicule introuvable.");
        const parseCoop = pointerId ? (await findAllParse("CppCooperative", { objectId: pointerId }))[0] : undefined;
        const ownerId = parseOwnerId(parseVehicle.proprietaireId ?? parseVehicle.proprietaire);
        const parseOwner = ownerId ? (await findAllParse("CppProprietaire", { objectId: ownerId }))[0] : undefined;
        const cooperative = { id: pointerId ?? "", name: String(parseCoop?.name ?? parseVehicle.cooperative?.name ?? "Non renseignée") };
        const statut = statutParse(parseVehicle.status ?? parseVehicle.statut);
        const parseDocs = await findAllParse("CppVehiculeDocument", { vehiculeId: parseVehicle.objectId });
        const dateValue = (value) => value && typeof value === "object" && "iso" in value ? String(value.iso ?? "") : value ?? null;
        const papiersParse = DOC_TYPES.map((type) => {
            const d = parseDocs.filter((x) => x.type === type).sort((a, b) => Number(b.version ?? 0) - Number(a.version ?? 0))[0];
            const dateValidite = dateValue(d?.dateValidite);
            return { type, dateValidite, etat: docState(dateValidite ? new Date(String(dateValidite)) : undefined) };
        });
        const recensementsParse = (Array.isArray(parseVehicle.recensements) ? parseVehicle.recensements : [])
            .map((r) => ({ ...r, date: dateValue(r.date), createdAt: dateValue(r.createdAt) }))
            .sort((a, b) => String(b.date ?? "").localeCompare(String(a.date ?? "")));
        const equipeParse = Array.isArray(parseVehicle.equipe) ? parseVehicle.equipe : [];
        const chauffeurIds = equipeParse.map((m) => String(m.chauffeurId ?? "")).filter(Boolean);
        const chauffeursParse = chauffeurIds.length
            ? await findAllParse("CppChauffeur").then((rows) => rows.filter((c) => chauffeurIds.includes(c.objectId)))
            : [];
        return res.json({
            id: parseVehicle.objectId,
            numero: String(parseVehicle.numero ?? "—"),
            statut,
            placeMax: Number(parseVehicle.placeMax ?? 0),
            cooperative,
            proprietaire: parseOwner ? { id: parseOwner.objectId, nom: String(parseOwner.nom ?? ""), telephone: typeof parseOwner.telephone === "string" ? parseOwner.telephone : null } : null,
            caracteristiques: {
                marque: parseVehicle.marque ?? null,
                modeleCommercial: parseVehicle.modele ?? null,
                annee: null,
                couleur: null,
                energie: null,
                numeroChassis: null,
                kilometrage: null,
                dateMiseEnService: null,
                clim: false,
                classe: "STANDARD",
                confortPlus: false,
                typeActivite: parseVehicleActivity(parseVehicle),
            },
            versement: { entite: "COOPERATIVE", organisationId: null, gares: [] },
            modele: null,
            papiers: papiersParse,
            papiersOk: papiersParse.every((p) => p.etat === "OK" || p.etat === "EXPIRE_BIENTOT"),
            photos: Array.isArray(parseVehicle.photos) ? parseVehicle.photos : [],
            equipe: equipeParse.map((m) => parseEquipeResponse(m, chauffeursParse.find((c) => c.objectId === String(m.chauffeurId ?? "")))),
            dernierRecensement: recensementsParse[0] ?? null,
            prochainsDeparts: [],
            createdAt: String(parseVehicle.createdAt ?? new Date().toISOString()),
        });
    }
    const v = await prisma.vehicule.findFirst({
        where: { id: String(req.params.id), ...coopScope(req) },
        include: {
            cooperative: { select: { id: true, name: true } },
            proprietaire: { select: { id: true, nom: true, telephone: true } },
            modele: { include: { transportType: { select: { name: true } } } },
            documents: { select: { type: true, dateValidite: true } },
            photos: { orderBy: [{ principale: "desc" }, { createdAt: "desc" }] },
            equipe: { include: { chauffeur: { select: { id: true, nom: true, prenom: true, telephone: true, categoriePermis: true } } }, orderBy: { role: "asc" } },
            recensements: { orderBy: { date: "desc" }, take: 1 },
        },
    });
    if (!v)
        throw new HttpError(404, "Véhicule introuvable.");
    const next = await prisma.planningDeparture.findMany({
        where: { vehiculeId: v.id, date: { gte: today() }, statut: { not: "ANNULE" } },
        orderBy: [{ date: "asc" }, { heure: "asc" }],
        take: 3,
        include: { ligne: { include: { origine: true, destination: true } }, chauffeur: { select: { nom: true, prenom: true } } },
    });
    const p = papiers(v.documents);
    const isAdmin = req.user.role === "ADMIN";
    res.json({
        id: v.id,
        numero: v.numero,
        statut: v.statut,
        placeMax: v.placeMax,
        cooperative: v.cooperative,
        proprietaire: v.proprietaire,
        caracteristiques: {
            marque: v.marque,
            modeleCommercial: v.modeleCommercial,
            annee: v.annee,
            couleur: v.couleur,
            energie: v.energie,
            numeroChassis: v.numeroChassis,
            kilometrage: v.kilometrage,
            dateMiseEnService: v.dateMiseEnService,
            clim: v.clim,
            classe: v.classe,
            confortPlus: v.confortPlus,
            typeActivite: v.typeActivite,
        },
        versement: {
            entite: v.entiteVersement,
            organisationId: v.organisationVersementId,
            gares: (await prisma.rattachement.findMany({ where: { cooperativeId: v.cooperativeId, organisation: { type: "GARE", actif: true } }, select: { organisation: { select: { id: true, nom: true, sigle: true } } } })).map((r) => r.organisation),
        },
        modele: v.modele && {
            id: v.modele.id,
            name: v.modele.name,
            transportType: v.modele.transportType.name,
            capacite: v.modele.capacite,
            rangees: v.modele.rangees,
            placesParRangee: v.modele.placesParRangee,
            avant: v.modele.avant,
            placesPremium: v.modele.placesPremium,
        },
        papiers: p.list,
        papiersOk: p.ok,
        photos: v.photos,
        equipe: v.equipe,
        dernierRecensement: v.recensements[0] ?? null,
        prochainsDeparts: next,
        createdAt: v.createdAt,
        ...(isAdmin ? { imei: v.imei, wallet: v.wallet } : {}),
    });
}));
const STATUT_LABEL = { DISPONIBLE: "Disponible", EN_SERVICE: "En service", MAINTENANCE: "Maintenance", HORS_SERVICE: "Hors service" };
const updateSchema = z.object({
    statut: z.enum(["DISPONIBLE", "EN_SERVICE", "MAINTENANCE", "HORS_SERVICE"]).optional(),
    placeMax: z.coerce.number().int().min(1).max(80).optional(),
    modeleId: z.string().nullable().optional(),
    proprietaireId: z.string().nullable().optional(),
    marque: z.string().trim().max(60).nullable().optional(),
    modeleCommercial: z.string().trim().max(60).nullable().optional(),
    annee: z.coerce.number().int().min(1950).max(new Date().getFullYear() + 1).nullable().optional(),
    couleur: z.string().trim().max(40).nullable().optional(),
    energie: z.enum(["Diesel", "Essence", "Hybride", "Électrique", "GPL"]).nullable().optional(),
    numeroChassis: z.string().trim().max(40).nullable().optional(),
    kilometrage: z.coerce.number().int().min(0).max(5_000_000).nullable().optional(),
    dateMiseEnService: z.coerce.date().nullable().optional(),
    clim: z.boolean().optional(),
    classe: z.enum(["ECONOMIQUE", "STANDARD", "VIP"]).optional(),
    confortPlus: z.boolean().optional(),
    typeActivite: activiteSchema.nullable().optional(),
    entiteVersement: z.enum(["COOPERATIVE", "GARE"]).optional(),
    organisationVersementId: z.string().nullable().optional(),
    motif: z.string().trim().max(200).optional(), // motif du changement de statut (journal)
});
vehiculesV2Router.put("/vehicules/:id", canEdit, ah(async (req, res) => {
    const { motif, ...data } = updateSchema.parse(req.body);
    // Les véhicules affichés par l'interface viennent de Parse. Leur objectId
    // n'existe donc pas dans la table Prisma `vehicule`.
    const parseId = String(req.params.id);
    const parseVehicles = await findAllParse("CppTransportVehicule", { objectId: parseId });
    const parseVehicle = parseVehicles[0];
    if (parseVehicle) {
        const scope = coopScope(req);
        const cooperativeId = typeof parseVehicle.cooperative === "object" ? parseVehicle.cooperative?.objectId : parseVehicle.cooperative;
        if (scope.cooperativeId && String(cooperativeId ?? "") !== String(scope.cooperativeId)) {
            throw new HttpError(404, "Véhicule introuvable.");
        }
        const patch = {};
        if (data.statut) {
            patch.status = data.statut === "DISPONIBLE" ? "Disponible" : data.statut.replace("_", " ");
        }
        if (data.placeMax !== undefined)
            patch.placeMax = data.placeMax;
        if (data.marque !== undefined)
            patch.marque = data.marque;
        if (data.modeleCommercial !== undefined)
            patch.modele = data.modeleCommercial;
        if (data.annee !== undefined)
            patch.annee = data.annee;
        if (data.couleur !== undefined)
            patch.couleur = data.couleur;
        if (data.energie !== undefined)
            patch.energie = data.energie;
        if (data.numeroChassis !== undefined)
            patch.numeroChassis = data.numeroChassis;
        if (data.kilometrage !== undefined)
            patch.kilometrage = data.kilometrage;
        if (data.clim !== undefined)
            patch.clim = data.clim;
        if (data.confortPlus !== undefined)
            patch.confortPlus = data.confortPlus;
        if (data.typeActivite !== undefined) {
            // Compatibilité avec les anciennes données Parse (`type`) et le nouveau champ.
            patch.typeActivite = data.typeActivite;
            patch.type = data.typeActivite;
        }
        if (data.proprietaireId !== undefined) {
            if (data.proprietaireId) {
                const owners = await findAllParse("CppProprietaire", { objectId: data.proprietaireId });
                const owner = owners[0];
                const ownerCoopId = owner?.cooperative && typeof owner.cooperative === "object" ? owner.cooperative.objectId : owner?.cooperativeId;
                if (!owner || (ownerCoopId && String(ownerCoopId) !== String(scope.cooperativeId ?? cooperativeId))) {
                    throw new HttpError(400, "Ce propriétaire n'appartient pas à la coopérative.");
                }
            }
            patch.proprietaireId = data.proprietaireId;
        }
        if (Object.keys(patch).length)
            await updateParse("CppTransportVehicule", parseId, patch);
        return res.json({ ok: true });
    }
    const v = await findVehicule(req);
    if (data.proprietaireId) {
        const p = await prisma.proprietaire.findFirst({ where: { id: data.proprietaireId, cooperativeId: v.cooperativeId } });
        if (!p)
            throw new HttpError(400, "Ce propriétaire n'appartient pas à la coopérative.");
    }
    if (data.modeleId) {
        if (!(await prisma.vehicleModel.findUnique({ where: { id: data.modeleId } })))
            throw new HttpError(400, "Modèle de véhicule introuvable.");
    }
    if (data.entiteVersement === "GARE") {
        // la gare choisie doit être une organisation de type GARE à laquelle la coopérative est rattachée
        const r = data.organisationVersementId
            ? await prisma.rattachement.findFirst({ where: { cooperativeId: v.cooperativeId, organisationId: data.organisationVersementId, organisation: { type: "GARE", actif: true } } })
            : null;
        if (!r)
            throw new HttpError(400, "Choisissez la gare de rattachement qui effectuera les versements de ce véhicule.");
    }
    else if (data.entiteVersement === "COOPERATIVE")
        data.organisationVersementId = null;
    await prisma.vehicule.update({ where: { id: v.id }, data });
    if (data.statut && data.statut !== v.statut) {
        await logEvent(req, v.id, "STATUT", `Statut : ${STATUT_LABEL[v.statut]} → ${STATUT_LABEL[data.statut]}${motif ? ` (${motif})` : ""}`);
    }
    const champs = Object.keys(data).filter((k) => k !== "statut");
    if (champs.length)
        await logEvent(req, v.id, "CARACTERISTIQUES", `Caractéristiques modifiées : ${champs.join(", ")}`);
    res.json({ ok: true });
}));
/* ------------------------------------------------------------------ */
/* Équipe                                                               */
/* ------------------------------------------------------------------ */
const equipeSchema = z
    .object({
    role: z.enum(["TITULAIRE", "SUPPLEANT", "AIDE"]),
    chauffeurId: z.string().nullable().optional(),
    nom: z.string().trim().max(80).nullable().optional(),
    telephone: z.string().trim().max(30).nullable().optional(),
    depuis: z.coerce.date().optional(),
})
    .refine((e) => (e.role === "AIDE" ? !!e.nom : !!e.chauffeurId), { message: "Choisissez un chauffeur (ou indiquez le nom de l'aide)." });
vehiculesV2Router.post("/vehicules/:id/equipe", canEdit, ah(async (req, res) => {
    const e = equipeSchema.parse(req.body);
    const parseVehicle = await findParseVehicleForRequest(req);
    if (parseVehicle) {
        const equipe = Array.isArray(parseVehicle.equipe) ? [...parseVehicle.equipe] : [];
        let chauffeur;
        let label = e.nom ?? "";
        if (e.chauffeurId) {
            chauffeur = await parseChauffeurForVehicle(req, parseVehicle, e.chauffeurId);
            label = `${chauffeur.nom ?? ""} ${chauffeur.prenom ?? ""}`.trim();
            if (equipe.some((m) => String(m.chauffeurId ?? "") === chauffeur.objectId)) {
                throw new HttpError(409, `${label} fait déjà partie de l'équipe.`);
            }
            if (e.role === "TITULAIRE" && equipe.some((m) => m.role === "TITULAIRE")) {
                throw new HttpError(409, "Ce véhicule a déjà un chauffeur titulaire : retirez-le d'abord.");
            }
        }
        else if (e.role === "TITULAIRE" && equipe.some((m) => m.role === "TITULAIRE")) {
            throw new HttpError(409, "Ce véhicule a déjà un chauffeur titulaire : retirez-le d'abord.");
        }
        const created = {
            id: randomUUID(),
            role: e.role,
            chauffeurId: chauffeur?.objectId ?? null,
            nom: chauffeur ? null : e.nom ?? null,
            telephone: chauffeur ? null : e.telephone ?? null,
            depuis: (e.depuis ?? new Date()).toISOString(),
        };
        await updateParse("CppTransportVehicule", parseVehicle.objectId, { equipe: [...equipe, created] });
        return res.status(201).json(parseEquipeResponse(created, chauffeur));
    }
    const v = await findVehicule(req);
    let label = e.nom ?? "";
    if (e.chauffeurId) {
        const c = await prisma.chauffeur.findFirst({ where: { id: e.chauffeurId, cooperativeId: v.cooperativeId } });
        if (!c)
            throw new HttpError(400, "Chauffeur introuvable dans la coopérative.");
        label = `${c.nom} ${c.prenom ?? ""}`.trim();
        if (await prisma.vehiculeEquipe.findFirst({ where: { vehiculeId: v.id, chauffeurId: c.id } }))
            throw new HttpError(409, `${label} fait déjà partie de l'équipe.`);
        if (e.role === "TITULAIRE") {
            const ailleurs = await prisma.vehiculeEquipe.findFirst({ where: { chauffeurId: c.id, role: "TITULAIRE" }, include: { vehicule: { select: { numero: true } } } });
            if (ailleurs)
                throw new HttpError(409, `${label} est déjà titulaire du véhicule ${ailleurs.vehicule.numero}.`);
        }
    }
    if (e.role === "TITULAIRE" && (await prisma.vehiculeEquipe.findFirst({ where: { vehiculeId: v.id, role: "TITULAIRE" } }))) {
        throw new HttpError(409, "Ce véhicule a déjà un chauffeur titulaire : retirez-le d'abord.");
    }
    const created = await prisma.vehiculeEquipe.create({ data: { vehiculeId: v.id, role: e.role, chauffeurId: e.chauffeurId ?? null, nom: e.chauffeurId ? null : e.nom, telephone: e.telephone ?? null, depuis: e.depuis } });
    await logEvent(req, v.id, "EQUIPE", `${label} ajouté(e) à l'équipe (${e.role.toLowerCase()})`);
    res.status(201).json(created);
}));
vehiculesV2Router.delete("/vehicules/:id/equipe/:eid", canEdit, ah(async (req, res) => {
    const parseVehicle = await findParseVehicleForRequest(req);
    if (parseVehicle) {
        const equipe = Array.isArray(parseVehicle.equipe) ? [...parseVehicle.equipe] : [];
        const index = equipe.findIndex((m) => parseEquipeId(m) === String(req.params.eid));
        if (index < 0)
            throw new HttpError(404, "Membre d'équipe introuvable.");
        equipe.splice(index, 1);
        await updateParse("CppTransportVehicule", parseVehicle.objectId, { equipe });
        return res.json({ ok: true });
    }
    const v = await findVehicule(req);
    const e = await prisma.vehiculeEquipe.findFirst({ where: { id: String(req.params.eid), vehiculeId: v.id }, include: { chauffeur: true } });
    if (!e)
        throw new HttpError(404, "Membre d'équipe introuvable.");
    await prisma.vehiculeEquipe.delete({ where: { id: e.id } });
    await logEvent(req, v.id, "EQUIPE", `${e.chauffeur ? e.chauffeur.nom : e.nom} retiré(e) de l'équipe`);
    res.json({ ok: true });
}));
/* ------------------------------------------------------------------ */
/* Photos                                                               */
/* ------------------------------------------------------------------ */
const photoSchema = z.object({
    type: z.enum(["AVANT", "ARRIERE", "COTE_GAUCHE", "COTE_DROIT", "INTERIEUR", "AUTRE"]),
    legende: z.string().trim().max(120).optional(),
    principale: z.enum(["true", "false"]).optional(),
});
async function dropFile(name) {
    if (name && SAFE_NAME.test(name))
        await unlink(path.join(UPLOAD_DIR, name)).catch(() => undefined);
}
vehiculesV2Router.post("/vehicules/:id/photos", canEdit, upload.single("fichier"), ah(async (req, res) => {
    try {
        if (!req.file)
            throw new HttpError(400, "Aucun fichier reçu.");
        if (!req.file.mimetype.startsWith("image/"))
            throw new HttpError(400, "Une photo doit être une image (JPEG, PNG ou WebP).");
        const b = photoSchema.parse(req.body);
        const parseRows = await findAllParse("CppTransportVehicule", { objectId: String(req.params.id) });
        const parseVehicle = parseRows[0];
        if (parseVehicle) {
            const scope = coopScope(req);
            const pointerId = parseVehicle.cooperative && typeof parseVehicle.cooperative === "object" ? parseVehicle.cooperative.objectId : undefined;
            if (scope.cooperativeId && pointerId !== scope.cooperativeId)
                throw new HttpError(404, "VÃ©hicule introuvable.");
            const anciennes = Array.isArray(parseVehicle.photos) ? parseVehicle.photos : [];
            const principale = anciennes.length === 0 || b.principale === "true";
            const photos = anciennes.map((p) => principale ? { ...p, principale: false } : p);
            const photo = { id: `${parseVehicle.objectId}-${Date.now()}`, type: b.type, legende: b.legende ?? null, principale, fichier: req.file.filename, createdAt: new Date().toISOString() };
            photos.push(photo);
            await updateParse("CppTransportVehicule", parseVehicle.objectId, { photos });
            return res.status(201).json(photo);
        }
        const v = await findVehicule(req);
        if (!req.file)
            throw new HttpError(400, "Aucun fichier reçu.");
        if (!req.file.mimetype.startsWith("image/"))
            throw new HttpError(400, "Une photo doit être une image (JPEG, PNG ou WebP).");
        const first = (await prisma.vehiculePhoto.count({ where: { vehiculeId: v.id } })) === 0;
        const principale = first || b.principale === "true";
        const photo = await prisma.$transaction(async (tx) => {
            if (principale)
                await tx.vehiculePhoto.updateMany({ where: { vehiculeId: v.id }, data: { principale: false } });
            return tx.vehiculePhoto.create({ data: { vehiculeId: v.id, type: b.type, legende: b.legende ?? null, principale, fichier: req.file.filename, auteurId: req.user.id } });
        });
        await logEvent(req, v.id, "PHOTO", `Photo ajoutée (${b.type.toLowerCase().replace("_", " ")})`);
        res.status(201).json(photo);
    }
    catch (e) {
        await dropFile(req.file?.filename);
        throw e;
    }
}));
vehiculesV2Router.put("/vehicules/:id/photos/:pid/principale", canEdit, ah(async (req, res) => {
    const v = await findVehicule(req);
    const p = await prisma.vehiculePhoto.findFirst({ where: { id: String(req.params.pid), vehiculeId: v.id } });
    if (!p)
        throw new HttpError(404, "Photo introuvable.");
    await prisma.$transaction([
        prisma.vehiculePhoto.updateMany({ where: { vehiculeId: v.id }, data: { principale: false } }),
        prisma.vehiculePhoto.update({ where: { id: p.id }, data: { principale: true } }),
    ]);
    res.json({ ok: true });
}));
vehiculesV2Router.delete("/vehicules/:id/photos/:pid", canEdit, ah(async (req, res) => {
    const v = await findVehicule(req);
    const p = await prisma.vehiculePhoto.findFirst({ where: { id: String(req.params.pid), vehiculeId: v.id } });
    if (!p)
        throw new HttpError(404, "Photo introuvable.");
    await prisma.vehiculePhoto.delete({ where: { id: p.id } });
    await dropFile(p.fichier);
    await logEvent(req, v.id, "PHOTO", "Photo supprimée");
    res.json({ ok: true });
}));
/** Fichiers : servis uniquement si la photo ou le document appartient à la coopérative de l'utilisateur. */
vehiculesV2Router.get("/files/:name", ah(async (req, res) => {
    const name = String(req.params.name);
    if (!SAFE_NAME.test(name))
        throw new HttpError(404, "Fichier introuvable.");
    if (isParseAuthConfigured()) {
        const docs = await findAllParse("CppVehiculeDocument", { fichier: name });
        const scope = coopScope(req);
        let authorised = false;
        for (const doc of docs) {
            const vehicleId = parsePointerId(doc.vehiculeId ?? doc.vehicule);
            if (!vehicleId)
                continue;
            const vehicle = (await findAllParse("CppTransportVehicule", { objectId: vehicleId }))[0];
            const cooperativeId = parsePointerId(vehicle?.cooperative ?? vehicle?.cooperativeId);
            if (vehicle && (!scope.cooperativeId || cooperativeId === scope.cooperativeId)) {
                authorised = true;
                break;
            }
        }
        if (!authorised)
            throw new HttpError(404, "Fichier introuvable.");
        res.setHeader("Cache-Control", "private, max-age=3600");
        res.setHeader("X-Content-Type-Options", "nosniff");
        return res.sendFile(name, { root: UPLOAD_DIR });
    }
    const scope = coopScope(req);
    const [photo, doc] = await Promise.all([
        prisma.vehiculePhoto.findFirst({ where: { fichier: name, vehicule: scope }, select: { id: true } }),
        prisma.documentVersion.findFirst({ where: { fichier: name, vehicule: scope }, select: { id: true } }),
    ]);
    if (!photo && !doc)
        throw new HttpError(404, "Fichier introuvable.");
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.setHeader("X-Content-Type-Options", "nosniff");
    // root : le contrôle des « dotfiles » ne porte que sur le nom (le chemin du projet peut contenir « .claude »)
    res.sendFile(name, { root: UPLOAD_DIR });
}));
/* ------------------------------------------------------------------ */
/* Recensements                                                         */
/* ------------------------------------------------------------------ */
const recensementSchema = z.object({
    date: z.coerce.date(),
    lieu: z.string().trim().max(80).nullable().optional(),
    kilometrage: z.coerce.number().int().min(0).nullable().optional(),
    etatGeneral: z.enum(["BON", "MOYEN", "MAUVAIS"]),
    controles: z.array(z.object({ point: z.string().max(60), ok: z.boolean() })).max(30).default([]),
    observations: z.string().trim().max(1000).nullable().optional(),
});
vehiculesV2Router.get("/vehicules/:id/recensements", ah(async (req, res) => {
    const parseRows = await findAllParse("CppTransportVehicule", { objectId: String(req.params.id) });
    if (parseRows[0]) {
        const scope = coopScope(req);
        const pointer = parseRows[0].cooperative && typeof parseRows[0].cooperative === "object" ? parseRows[0].cooperative.objectId : undefined;
        if (scope.cooperativeId && pointer !== scope.cooperativeId)
            throw new HttpError(404, "Véhicule introuvable.");
        // Aucun recensement Parse n'est encore associé à cette fiche historique.
        const recensements = Array.isArray(parseRows[0].recensements) ? parseRows[0].recensements : [];
        return res.json(recensements.map((r) => ({ ...r, date: typeof r.date === "string" ? r.date : r.date?.iso ?? null, createdAt: typeof r.createdAt === "string" ? r.createdAt : r.createdAt?.iso ?? null })));
    }
    const v = await findVehicule(req);
    res.json(await prisma.vehiculeRecensement.findMany({ where: { vehiculeId: v.id }, orderBy: { date: "desc" } }));
}));
vehiculesV2Router.post("/vehicules/:id/recensements", requireRole("ADMIN", "COOPERATIVE", "AGENT"), ah(async (req, res) => {
    let v;
    const r = recensementSchema.parse(req.body);
    if (r.date > new Date())
        throw new HttpError(400, "La date du recensement ne peut pas être dans le futur.");
    const parseRows = await findAllParse("CppTransportVehicule", { objectId: String(req.params.id) });
    const parseVehicle = parseRows[0];
    if (parseVehicle) {
        const scope = coopScope(req);
        const pointer = parseVehicle.cooperative && typeof parseVehicle.cooperative === "object" ? parseVehicle.cooperative.objectId : undefined;
        if (scope.cooperativeId && pointer !== scope.cooperativeId)
            throw new HttpError(404, "VÃ©hicule introuvable.");
        const recensements = Array.isArray(parseVehicle.recensements) ? parseVehicle.recensements : [];
        const created = { id: `${parseVehicle.objectId}-rec-${Date.now()}`, ...r, agentId: req.user.id, agentNom: req.user.displayName, createdAt: new Date().toISOString() };
        await updateParse("CppTransportVehicule", parseVehicle.objectId, { recensements: [created, ...recensements], ...(r.kilometrage != null && Number(r.kilometrage) > Number(parseVehicle.kilometrage ?? 0) ? { kilometrage: r.kilometrage } : {}) });
        return res.status(201).json(created);
    }
    v = await findVehicule(req);
    const created = await prisma.vehiculeRecensement.create({ data: { ...r, vehiculeId: v.id, agentId: req.user.id, agentNom: await auteur(req) } });
    if (r.kilometrage && (!v.kilometrage || r.kilometrage > v.kilometrage))
        await prisma.vehicule.update({ where: { id: v.id }, data: { kilometrage: r.kilometrage } });
    await logEvent(req, v.id, "RECENSEMENT", `Recensement : état ${r.etatGeneral.toLowerCase()}${r.lieu ? ` à ${r.lieu}` : ""}`);
    res.status(201).json(created);
}));
/* ------------------------------------------------------------------ */
/* Documents versionnés                                                 */
/* ------------------------------------------------------------------ */
vehiculesV2Router.get("/vehicules/:id/documents", ah(async (req, res) => {
    const parseRows = await findAllParse("CppTransportVehicule", { objectId: String(req.params.id) });
    if (parseRows[0]) {
        const scope = coopScope(req);
        const pointer = parseRows[0].cooperative && typeof parseRows[0].cooperative === "object" ? parseRows[0].cooperative.objectId : undefined;
        if (scope.cooperativeId && pointer !== scope.cooperativeId)
            throw new HttpError(404, "Véhicule introuvable.");
        const docs = await findAllParse("CppVehiculeDocument", { vehiculeId: String(req.params.id) });
        const dateValue = (value) => value && typeof value === "object" && "iso" in value ? String(value.iso ?? "") : value ?? null;
        const versions = docs.sort((a, b) => Number(b.version ?? 0) - Number(a.version ?? 0));
        return res.json([...DOC_TYPES, "AUTRE"].map((type) => {
            const vs = versions.filter((x) => x.type === type).map((x) => ({ ...x, id: x.objectId, dateEmission: dateValue(x.dateEmission), dateDebut: dateValue(x.dateDebut), dateValidite: dateValue(x.dateValidite), createdAt: dateValue(x.createdAt) }));
            return { type, courante: vs[0] ?? null, etat: type === "AUTRE" ? null : docState(vs[0]?.dateValidite ? new Date(String(vs[0].dateValidite)) : undefined), versions: vs };
        }));
    }
    const v = await findVehicule(req);
    const versions = await prisma.documentVersion.findMany({ where: { vehiculeId: v.id }, orderBy: [{ type: "asc" }, { version: "desc" }] });
    const types = [...DOC_TYPES, "AUTRE"];
    res.json(types.map((type) => {
        const vs = versions.filter((x) => x.type === type);
        return { type, courante: vs[0] ?? null, etat: type === "AUTRE" ? null : docState(vs[0]?.dateValidite ?? undefined), versions: vs };
    }));
}));
const docSchema = z
    .object({
    type: z.enum(["ASSURANCE", "LICENCE", "CARTE_GRISE", "VISITE_TECHNIQUE", "AUTRE"]),
    libelle: z.string().trim().max(80).optional(),
    numero: z.string().trim().max(60).optional(),
    origine: z.string().trim().max(120).optional(),
    dateEmission: z.coerce.date().optional(),
    dateDebut: z.coerce.date().optional(),
    dateValidite: z.coerce.date().optional(),
    commentaire: z.string().trim().max(500).optional(),
})
    .refine((d) => d.type === "AUTRE" || !!d.dateValidite, { message: "La date de fin de validité est obligatoire pour ce document.", path: ["dateValidite"] })
    .refine((d) => d.type !== "AUTRE" || !!d.libelle, { message: "Indiquez le nom du document.", path: ["libelle"] })
    .refine((d) => !d.dateDebut || !d.dateValidite || d.dateValidite > d.dateDebut, { message: "La fin de validité doit être après le début.", path: ["dateValidite"] });
/** Champs multipart vides → undefined. */
const clean = (b) => Object.fromEntries(Object.entries(b).filter(([, v]) => v !== "" && v != null));
vehiculesV2Router.post("/vehicules/:id/documents", canEdit, upload.single("fichier"), ah(async (req, res) => {
    try {
        const parseRows = await findAllParse("CppTransportVehicule", { objectId: String(req.params.id) });
        if (parseRows[0]) {
            const v = parseRows[0];
            const scope = coopScope(req);
            const pointer = v.cooperativeId ?? (v.cooperative && typeof v.cooperative === "object" ? v.cooperative.objectId : undefined);
            if (scope.cooperativeId && pointer !== scope.cooperativeId)
                throw new HttpError(404, "Véhicule introuvable.");
            const d = docSchema.parse(clean(req.body ?? {}));
            const docs = await findAllParse("CppVehiculeDocument", { vehiculeId: v.objectId, type: d.type });
            const version = Math.max(0, ...docs.map((x) => Number(x.version) || 0)) + 1;
            const created = await createParse("CppVehiculeDocument", { ...d, vehiculeId: v.objectId, version, fichier: req.file?.filename ?? null, auteurId: req.user.id, auteurNom: req.user.displayName ?? req.user.username ?? null });
            return res.status(201).json({ ...created, id: created.objectId });
        }
        const v = await findVehicule(req);
        const d = docSchema.parse(clean(req.body ?? {}));
        const auteurNom = await auteur(req);
        const created = await prisma.$transaction(async (tx) => {
            const last = await tx.documentVersion.aggregate({ where: { vehiculeId: v.id, type: d.type }, _max: { version: true } });
            const doc = await tx.documentVersion.create({
                data: { ...d, vehiculeId: v.id, version: (last._max.version ?? 0) + 1, fichier: req.file?.filename ?? null, auteurId: req.user.id, auteurNom },
            });
            // Papier en cours (utilisé par la V1 et le planning)
            if (d.type !== "AUTRE") {
                const cur = { numero: d.numero ?? null, dateDebut: d.dateDebut ?? null, dateValidite: d.dateValidite, fichierUrl: req.file ? `/api/v2/files/${req.file.filename}` : null };
                await tx.documentVehicule.upsert({
                    where: { vehiculeId_type: { vehiculeId: v.id, type: d.type } },
                    create: { vehiculeId: v.id, type: d.type, ...cur },
                    update: cur,
                });
            }
            return doc;
        });
        await logEvent(req, v.id, "DOCUMENT", `${d.type === "AUTRE" ? d.libelle : d.type.replace("_", " ").toLowerCase()} : version ${created.version} ajoutée`);
        res.status(201).json(created);
    }
    catch (e) {
        await dropFile(req.file?.filename);
        throw e;
    }
}));
/* ------------------------------------------------------------------ */
/* Planning, statistiques, journal                                      */
/* ------------------------------------------------------------------ */
vehiculesV2Router.get("/vehicules/:id/departures", ah(async (req, res) => {
    const v = await findVehicule(req);
    const { skip, take, page, pageSize } = pagination(req);
    const periode = String(req.query.periode ?? "tout");
    const where = {
        vehiculeId: v.id,
        ...(periode === "avenir" ? { date: { gte: today() } } : periode === "passe" ? { date: { lt: today() } } : {}),
    };
    const [items, total] = await Promise.all([
        prisma.planningDeparture.findMany({
            where,
            orderBy: periode === "avenir" ? [{ date: "asc" }, { heure: "asc" }] : [{ date: "desc" }, { heure: "desc" }],
            skip,
            take,
            include: { ligne: { include: { origine: true, destination: true } }, chauffeur: { select: { nom: true, prenom: true } } },
        }),
        prisma.planningDeparture.count({ where }),
    ]);
    res.json({ items, total, page, pageSize });
}));
vehiculesV2Router.get("/vehicules/:id/stats", ah(async (req, res) => {
    const v = await findVehicule(req);
    const months = Math.min(24, Math.max(1, Number(req.query.months) || 12));
    const t = today();
    const from = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - months + 1, 1));
    const deps = await prisma.planningDeparture.findMany({
        where: { vehiculeId: v.id, date: { gte: from, lt: t }, statut: { not: "ANNULE" } },
        select: { date: true, heure: true, ligne: { select: { id: true, color: true, distanceKm: true, destination: { select: { name: true } } } } },
    });
    const parMois = [];
    for (let i = 0; i < months; i++) {
        const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + i, 1));
        parMois.push({ mois: d.toISOString().slice(0, 7), departs: 0 });
    }
    const dest = new Map();
    const jours = new Set();
    const parJourSemaine = [0, 0, 0, 0, 0, 0, 0]; // lun..dim
    for (const d of deps) {
        const m = parMois.find((x) => x.mois === dayKey(d.date).slice(0, 7));
        if (m)
            m.departs++;
        const cur = dest.get(d.ligne.id) ?? { destination: d.ligne.destination.name, color: d.ligne.color, departs: 0, km: 0 };
        cur.departs++;
        cur.km += d.ligne.distanceKm;
        dest.set(d.ligne.id, cur);
        jours.add(dayKey(d.date));
        parJourSemaine[(d.date.getUTCDay() + 6) % 7]++;
    }
    const nbJours = Math.round((t.getTime() - from.getTime()) / 86400000);
    res.json({
        periode: { debut: dayKey(from), fin: dayKey(new Date(t.getTime() - 86400000)), jours: nbJours },
        totaux: {
            departs: deps.length,
            joursActifs: jours.size,
            tauxActivite: nbJours ? Math.round((jours.size / nbJours) * 100) : 0,
            placesOffertes: deps.length * v.placeMax,
            kmParcourus: [...dest.values()].reduce((s, x) => s + x.km, 0),
        },
        parMois,
        parDestination: [...dest.values()].sort((a, b) => b.departs - a.departs),
        parJourSemaine,
    });
}));
vehiculesV2Router.get("/vehicules/:id/events", ah(async (req, res) => {
    const parseRows = await findAllParse("CppTransportVehicule", { objectId: String(req.params.id) });
    if (parseRows[0]) {
        const scope = coopScope(req);
        const pointer = parseRows[0].cooperative && typeof parseRows[0].cooperative === "object" ? parseRows[0].cooperative.objectId : undefined;
        if (scope.cooperativeId && pointer !== scope.cooperativeId)
            throw new HttpError(404, "Véhicule introuvable.");
        return res.json([]);
    }
    const v = await findVehicule(req);
    res.json(await prisma.vehiculeEvent.findMany({ where: { vehiculeId: v.id }, orderBy: { createdAt: "desc" }, take: 200 }));
}));
