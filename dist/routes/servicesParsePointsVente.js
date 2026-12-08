import { Router } from "express";
import { HttpError, requireAuth, requireRole } from "../auth.js";
import { ah } from "../util.js";
import { findAllParse } from "../parse.js";
const idOf = (value) => value && typeof value === "object"
    ? String(value.objectId ?? "")
    : String(value ?? "");
const same = (value, id) => idOf(value) === id || String(value ?? "") === id;
export const servicesParsePointsVenteRouter = Router();
servicesParsePointsVenteRouter.use(requireAuth, requireRole("ADMIN", "COOPERATIVE", "PARTENAIRE"));
servicesParsePointsVenteRouter.get("/partenaires/:id/points-vente/villes", ah(async (req, res) => {
    const partnerId = String(req.params.id);
    const user = req.user;
    if (user.role === "PARTENAIRE" && !same(user.partenaireId, partnerId))
        throw new HttpError(404, "Partenaire introuvable.");
    const points = await findAllParse("CppPointVente");
    const compte = new Map();
    for (const point of points) {
        if (!same(point.partenaireId ?? point.partenaire, partnerId))
            continue;
        if (user.role === "COOPERATIVE" && point.actif === false)
            continue;
        const ville = typeof point.ville === "string" && point.ville.trim() ? point.ville.trim() : null;
        const key = ville ?? "__aucune__";
        compte.set(key, (compte.get(key) ?? 0) + 1);
    }
    return res.json([...compte.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([ville, nombre]) => ({ ville: ville === "__aucune__" ? null : ville, nombre })));
}));
servicesParsePointsVenteRouter.get("/partenaires/:id/points-vente", ah(async (req, res) => {
    const partnerId = String(req.params.id);
    const user = req.user;
    if (user.role === "PARTENAIRE" && !same(user.partenaireId, partnerId))
        throw new HttpError(404, "Partenaire introuvable.");
    const [points, operations] = await Promise.all([
        findAllParse("CppPointVente"),
        findAllParse("OperationService"),
    ]);
    const ville = typeof req.query.ville === "string" && req.query.ville ? req.query.ville : undefined;
    const q = typeof req.query.q === "string" ? req.query.q.trim().toLocaleLowerCase() : "";
    const partnerPoints = points
        .filter((p) => same(p.partenaireId ?? p.partenaire, partnerId))
        .filter((p) => ville === undefined || (ville === "__aucune__" ? !p.ville : p.ville === ville))
        .filter((p) => !q || [p.nom, p.adresse].some((v) => String(v ?? "").toLocaleLowerCase().includes(q)))
        .filter((p) => user.role !== "COOPERATIVE" || p.actif !== false)
        .sort((a, b) => String(a.ville ?? "").localeCompare(String(b.ville ?? "")) || String(a.nom ?? "").localeCompare(String(b.nom ?? "")));
    const allOperations = operations
        .filter((o) => same(o.partenaireId ?? o.partenaire, partnerId) && o.tousPointsVente === true && (user.role !== "COOPERATIVE" || o.actif !== false))
        .map((o) => ({ id: o.prismaId ?? o.objectId, libelle: o.libelle }));
    const allIds = new Set(allOperations.map((o) => o.id));
    return res.json(partnerPoints.map((p) => {
        const linkedIds = Array.isArray(p.operationIds) ? p.operationIds.map(String) : [];
        const linked = operations
            .filter((o) => linkedIds.includes(String(o.objectId)) || linkedIds.includes(String(o.prismaId)))
            .map((o) => ({ id: o.prismaId ?? o.objectId, libelle: o.libelle }));
        return {
            ...p,
            id: p.prismaId ?? p.objectId,
            operationsReliees: linked,
            operations: [...allOperations, ...linked.filter((o) => !allIds.has(o.id))],
        };
    }));
}));
