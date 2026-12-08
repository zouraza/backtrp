import { Router } from "express";
import { requireAuth, requireRole } from "../auth.js";
import { ah } from "../util.js";
import { findAllParse } from "../parse.js";
export const espaceParseDashboardRouter = Router();
espaceParseDashboardRouter.use(requireAuth, requireRole("ADMIN", "PARTENAIRE", "ORGANISATION"));
const idOf = (value) => value && typeof value === "object"
    ? String(value.objectId ?? "")
    : String(value ?? "");
const matches = (value, id) => idOf(value) === id || String(value ?? "") === id;
async function read(className) {
    return findAllParse(className);
}
espaceParseDashboardRouter.get("/espace/tableau-de-bord", ah(async (req, res) => {
    const user = req.user;
    const now = new Date();
    const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1));
    const serie = Array.from({ length: 12 }, (_, i) => ({
        mois: new Date(Date.UTC(since.getUTCFullYear(), since.getUTCMonth() + i, 1)).toISOString().slice(0, 7),
        ca: 0, encaisse: 0, transactions: 0, nouveauxMembres: 0,
    }));
    const partnerId = user.partenaireId ? String(user.partenaireId) : "";
    const organisationId = user.organisationId ? String(user.organisationId) : "";
    const [operations, adhesions, cooperatives, vehicles, drivers] = await Promise.all([
        read("OperationService"), read("AdhesionService"), read("CppCooperative"),
        read("CppTransportVehicule"), read("CppChauffeur"),
    ]);
    if (user.role === "PARTENAIRE" && partnerId) {
        const ops = operations.filter((x) => matches(x.partenaireId, partnerId));
        const ads = adhesions.filter((x) => matches(x.partenaireId, partnerId));
        // La migration Parse stocke les membres directement dans AdhesionService.membres.
        const ms = ads.flatMap((a) => (Array.isArray(a.membres) ? a.membres : []));
        // Les demandes de service n'ont pas encore de classe Parse dédiée dans les migrations.
        const ds = [];
        const active = ms.filter((x) => x.actif !== false);
        const byType = {};
        const byTarget = {};
        for (const op of ops.filter((x) => x.actif !== false))
            byType[String(op.type ?? "AUTRE")] = (byType[String(op.type ?? "AUTRE")] ?? 0) + 1;
        for (const member of active)
            byTarget[String(member.cible ?? "AUTRE")] = (byTarget[String(member.cible ?? "AUTRE")] ?? 0) + 1;
        for (const d of ds) {
            const date = new Date(String(d.createdAt ?? d.date ?? ""));
            const s = serie.find((x) => x.mois === date.toISOString().slice(0, 7));
            if (!s)
                continue;
            const amount = Number(d.montant ?? 0);
            s.ca += amount;
            s.transactions++;
            if (["PAYE", "REVERSE"].includes(String(d.paiementStatut)))
                s.encaisse += amount;
        }
        return res.json({ type: "PARTENAIRE", kpi: {
                operations: ops.filter((x) => x.actif !== false).length, offres: 0, parType: byType,
                membresActifs: active.length, nouveauxMembres: active.filter((x) => new Date(String(x.depuis ?? x.createdAt)) >= month).length,
                parCible: byTarget, cooperatives: ads.filter((x) => x.statut === "ACTIVE").length,
                nouvellesCooperatives: ads.filter((x) => x.statut === "ACTIVE" && new Date(String(x.valideeLe ?? x.signeLe ?? x.createdAt)) >= month).length,
                caMois: serie.at(-1).ca, ca12: serie.reduce((n, x) => n + x.ca, 0), netMois: serie.at(-1).encaisse,
                aEncaisser: ds.filter((x) => x.paiementStatut === "A_PAYER").reduce((n, x) => n + Number(x.montant ?? 0), 0),
                transactionsMois: serie.at(-1).transactions, enAttente: 0, aTerminer: 0, echeances30j: 0,
            }, serie, top: [] });
    }
    const coops = cooperatives.filter((x) => Array.isArray(x.organisationIds)
        ? x.organisationIds.map(String).includes(organisationId)
        : matches(x.organisationId, organisationId));
    const coopIds = new Set(coops.map((x) => x.objectId));
    const vs = vehicles.filter((x) => coopIds.has(idOf(x.cooperative ?? x.cooperativeId)));
    const cs = drivers.filter((x) => coopIds.has(idOf(x.cooperative ?? x.cooperativeId)) && x.statut === "ACTIF");
    return res.json({ type: "ORGANISATION", kpi: {
            operations: 0, offres: 0, parType: { COMMISSIONS: 0 }, membresActifs: coops.length,
            nouveauxMembres: 0, parCible: { COOPERATIVE: coops.length, VEHICULE: vs.length, CHAUFFEUR: cs.length },
            cooperatives: coops.length, nouvellesCooperatives: 0, vehiculesGare: vs.length,
            caMois: 0, ca12: 0, netMois: 0, aEncaisser: 0, transactionsMois: 0, enAttente: 0, aTerminer: 0, echeances30j: 0,
        }, serie, top: [] });
}));
