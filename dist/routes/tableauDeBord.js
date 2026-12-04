/** Tableau de bord alimenté par les classes Parse de production. */
import { Router } from "express";
import { findAllParse } from "../parse.js";
import { coopScope, requireAuth, requireRole } from "../auth.js";
import { ah } from "../util.js";
import { ACTIVITES } from "../activites.js";
import { normaliserActivite } from "../activites.js";
export const tableauDeBordRouter = Router();
tableauDeBordRouter.use(requireAuth);
const DOCS = ["ASSURANCE", "LICENCE", "CARTE_GRISE", "VISITE_TECHNIQUE"];
const CACHE_MS = 60_000;
let referenceCache = null;
const quitusCache = new Map();
const idOf = (row) => row.objectId;
const dateIso = (value) => {
    if (typeof value === "string")
        return value;
    if (value && typeof value === "object" && typeof value.iso === "string")
        return value.iso;
    return "";
};
async function loadDashboardData(dateReference) {
    const maintenant = dateReference
        ? new Date(`${dateReference}T12:00:00Z`)
        : new Date(Date.now() + 3 * 3600000);
    const joursQuitus = Array.from({ length: 7 }, (_, index) => {
        const jour = new Date(maintenant);
        jour.setUTCDate(jour.getUTCDate() - index);
        const dd = String(jour.getUTCDate()).padStart(2, "0");
        const mm = String(jour.getUTCMonth() + 1).padStart(2, "0");
        return `${dd}/${mm}/${jour.getUTCFullYear()}`;
    });
    // Les anciens CppQuitus stockent departureDate comme DD/MM/YYYY HH:mm.
    // Le filtre porte volontairement uniquement sur cette date de départ.
    const cleQuitus = joursQuitus.join("|");
    const maintenantMs = Date.now();
    let quitus = quitusCache.get(cleQuitus)?.expiresAt && quitusCache.get(cleQuitus).expiresAt > maintenantMs
        ? quitusCache.get(cleQuitus).value
        : undefined;
    if (!quitus) {
        const quitusCharge = await Promise.all(joursQuitus.map((jour) => findAllParse("CppQuitus", {
            departureDate: { $gte: `${jour} 00:00:00`, $lte: `${jour} 23:00:00` },
        }))).then((pages) => pages.flat());
        quitus = quitusCharge;
        quitusCache.set(cleQuitus, { expiresAt: maintenantMs + CACHE_MS, value: quitusCharge });
    }
    let reference = referenceCache && referenceCache.expiresAt > maintenantMs ? referenceCache.value : undefined;
    if (!reference) {
        const [cooperatives, lignes, vehicules, documents, chauffeurs, equipes, arrets, passages] = await Promise.all([
            findAllParse("CppCooperative"), findAllParse("CppLigneTaxibrousse"), findAllParse("CppTransportVehicule"),
            findAllParse("DocumentVehicule"), findAllParse("CppChauffeur"), findAllParse("VehiculeEquipe"),
            findAllParse("CppBusArret"), findAllParse("CppParamStation"),
        ]);
        reference = { cooperatives, lignes, vehicules, documents, chauffeurs, equipes, arrets, passages };
        referenceCache = { expiresAt: maintenantMs + CACHE_MS, value: reference };
    }
    return { ...reference, quitus: quitus };
}
function inScope(row, scope) {
    if (!scope.cooperativeId)
        return true;
    const cooperativePointer = row.cooperative && typeof row.cooperative === "object" ? row.cooperative : null;
    return row.cooperativeId === scope.cooperativeId || cooperativePointer?.objectId === scope.cooperativeId || cooperativePointer?.id === scope.cooperativeId;
}
function quitusInScope(q, scope, vehicules, cooperatives) {
    const cooperative = scope.cooperativeId ? cooperatives.find((c) => c.objectId === scope.cooperativeId) : undefined;
    const nomsCooperative = [scope.cooperativeName, cooperative?.name, cooperative?.nom, cooperative?.sigle]
        .filter((name) => typeof name === "string" && name.trim().length > 0)
        .map((name) => name.trim().toLowerCase());
    const memeCooperativeParNom = typeof q.koperativa === "string" && nomsCooperative.includes(q.koperativa.trim().toLowerCase());
    return memeCooperativeParNom || inScope(q, scope) || (!!scope.cooperativeId && vehicules.some((v) => (v.objectId === q.vehiculeId || v.numero === q.vehiculeNumero) && inScope(v, scope)));
}
function normaliserDateDepart(value) {
    const raw = dateIso(value).trim();
    // CppQuitus historique utilise DD/MM/YYYY HH:mm.
    const mg = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
    if (mg)
        return `${mg[3]}-${mg[2]}-${mg[1]}T${mg[4] ?? "00"}:${mg[5] ?? "00"}:${mg[6] ?? "00"}`;
    return raw;
}
const quitusDepartureDate = (q) => normaliserDateDepart(q.departureDate ?? q.date ?? q.depart);
const quitusPassengerCount = (q) => {
    if (typeof q.passengerCount === "number")
        return q.passengerCount;
    if (typeof q.nbPassagers === "number")
        return q.nbPassagers;
    return Array.isArray(q.passagers) ? q.passagers.length : 0;
};
function heureDuJour(value) {
    const match = value.match(/T(\d{2})/);
    if (match)
        return Number(match[1]);
    const hour = new Date(value).getHours();
    return Number.isFinite(hour) ? hour : null;
}
function chiffres(data, scope, activite, dateReference) {
    const a = activite === "NON_PRECISE" ? null : activite;
    const cooperatives = activite === "NON_PRECISE" ? [] : data.cooperatives.filter((c) => inScope(c, scope) && (!a || c.typesLignes?.includes(a)));
    const lignes = activite === "NON_PRECISE" ? [] : data.lignes.filter((l) => inScope(l, scope) && (!a || l.type === a));
    const vehicules = data.vehicules.filter((v) => {
        const typeActivite = normaliserActivite(v.typeActivite ?? v.type);
        return inScope(v, scope) && (activite === "NON_PRECISE" ? !typeActivite : !a || typeActivite === a);
    });
    const vehiculeIds = new Set(vehicules.map((v) => v.objectId));
    const chauffeurs = data.chauffeurs.filter((c) => inScope(c, scope) && c.statut === "ACTIF" && (!a || data.equipes.some((e) => e.chauffeurId === c.objectId && vehiculeIds.has(e.vehiculeId))));
    const ligneIds = new Set(lignes.map((l) => l.objectId));
    const arretIdsParLigne = new Set(data.passages.filter((p) => ligneIds.has(p.ligneId)).map((p) => p.arretId));
    const arrets = activite === "NON_PRECISE" ? [] : data.arrets.filter((arret) => arret.actif === true && (!a || arret.typesLignes?.includes(a)) && (!scope.cooperativeId || arret.cooperativeId === scope.cooperativeId || arretIdsParLigne.has(arret.objectId)));
    const docsByVehicle = new Map();
    for (const doc of data.documents)
        docsByVehicle.set(doc.vehiculeId, [...(docsByVehicle.get(doc.vehiculeId) ?? []), doc]);
    const dans30 = Date.now() + 30 * 86400000;
    const papiers = vehicules.filter((v) => v.statut !== "HORS_SERVICE").filter((v) => {
        const docs = docsByVehicle.get(v.objectId) ?? [];
        return DOCS.some((type) => !docs.some((d) => d.type === type)) || docs.some((d) => { const validite = dateIso(d.dateValidite); return validite !== "" && Date.parse(validite) < dans30; });
    });
    const today = dateReference ?? new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
    const quitusEligibles = data.quitus.filter((q) => quitusInScope(q, scope, vehicules, data.cooperatives) && q.statut !== "REFUSE" && (activite !== "NON_PRECISE" ? (!a || vehicules.some((v) => v.objectId === q.vehiculeId)) : false));
    const parJour = Array.from({ length: 7 }, (_, index) => {
        const date = new Date(`${today}T00:00:00Z`);
        date.setUTCDate(date.getUTCDate() - (6 - index));
        const jour = date.toISOString().slice(0, 10);
        return { jour, departs: 0, voyageurs: 0 };
    });
    const parJourIndex = new Map(parJour.map((x, index) => [x.jour, index]));
    for (const quitus of quitusEligibles) {
        const index = parJourIndex.get(quitusDepartureDate(quitus).slice(0, 10));
        if (index !== undefined) {
            parJour[index].departs++;
            parJour[index].voyageurs += quitusPassengerCount(quitus);
        }
    }
    const quitus7Jours = quitusEligibles.filter((q) => parJourIndex.has(quitusDepartureDate(q).slice(0, 10)));
    const totalVoyageurs = quitus7Jours.reduce((total, q) => total + quitusPassengerCount(q), 0);
    const vehiculesQuitus = new Set(quitus7Jours.map((q) => q.vehiculeId).filter((id) => typeof id === "string" && id.length > 0)).size;
    const departs = quitusEligibles.filter((q) => quitusDepartureDate(q).slice(0, 10) === today);
    const parHeure = Array.from({ length: 24 }, (_, heure) => ({ heure, departs: 0, voyageurs: 0 }));
    for (const depart of departs) {
        const heure = heureDuJour(quitusDepartureDate(depart));
        if (heure !== null && heure >= 0 && heure < 24) {
            parHeure[heure].departs++;
            parHeure[heure].voyageurs += quitusPassengerCount(depart);
        }
    }
    const destinationsMap = new Map();
    for (const quitus of departs) {
        const destination = String(quitus.destination ?? quitus.destinationNom ?? "Non renseignée").trim() || "Non renseignée";
        const ligne = destinationsMap.get(destination) ?? { vehicules: new Set(), departs: 0 };
        const vehicule = quitus.vehiculeId ?? quitus.vehiculeNumero;
        if (typeof vehicule === "string" && vehicule.trim())
            ligne.vehicules.add(vehicule.trim());
        ligne.departs++;
        destinationsMap.set(destination, ligne);
    }
    const destinations = [...destinationsMap.entries()]
        .map(([destination, ligne]) => ({ destination, vehicules: ligne.vehicules.size, departs: ligne.departs }))
        .sort((a, b) => b.vehicules - a.vehicules || b.departs - a.departs || a.destination.localeCompare(b.destination));
    return { cooperatives: cooperatives.length, lignes: lignes.length, allerSeul: lignes.filter((l) => l.retourActif === false).length, vehicules: vehicules.length, disponibles: vehicules.filter((v) => v.statut === "DISPONIBLE").length, horsService: vehicules.filter((v) => v.statut === "HORS_SERVICE" || v.statut === "MAINTENANCE").length, papiers: papiers.length, chauffeurs: chauffeurs.length, arrets: arrets.length, departs: departs.length, totalVoyageurs, vehiculesQuitus, parJour, parHeure, destinations };
}
tableauDeBordRouter.get("/tableau-de-bord", requireRole("ADMIN", "COOPERATIVE", "AGENT"), ah(async (req, res) => {
    const scope = { ...coopScope(req), cooperativeName: req.user?.cooperativeName };
    const q = typeof req.query.activite === "string" ? req.query.activite : "";
    const activite = ACTIVITES.includes(q) ? q : null;
    const dateQuery = typeof req.query.date === "string" ? req.query.date : "";
    const dateReference = /^\d{4}-\d{2}-\d{2}$/.test(dateQuery) ? dateQuery : undefined;
    const data = await loadDashboardData(dateReference);
    const [kpi, ...groupes] = [chiffres(data, scope, activite, dateReference), ...ACTIVITES.map((t) => chiffres(data, scope, t, dateReference)), chiffres(data, scope, "NON_PRECISE", dateReference)];
    const parActivite = [...ACTIVITES, "NON_PRECISE"].map((t, i) => ({ activite: t, ...groupes[i] })).filter((g) => g.cooperatives || g.lignes || g.vehicules || g.arrets);
    res.json({ activite, kpi, parActivite, parJour: kpi.parJour, parHeure: kpi.parHeure });
}));
