/**
 * API publique des tiers : clés, limites d'usage, journal des appels, usage et coût facturable (docs/API-TIERS.md).
 */
import { createHash, randomBytes } from "node:crypto";
import { prisma } from "./db.js";
import { HttpError } from "./auth.js";
export const hashCle = (cle) => createHash("sha256").update(cle).digest("hex");
export function nouvelleCle() {
    const prefixe = randomBytes(4).toString("hex");
    return { prefixe, cle: `cpp_${prefixe}_${randomBytes(24).toString("hex")}` };
}
/* ------------------------------------------------------------------ */
/* Périodes                                                             */
/* ------------------------------------------------------------------ */
export const moisCourant = () => new Date().toISOString().slice(0, 7);
/** Bornes d'un mois AAAA-MM : [du, au[ en UTC. */
export function bornesMois(mois) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mois))
        throw new HttpError(400, "Mois au format AAAA-MM.");
    const [a, m] = mois.split("-").map(Number);
    return { du: new Date(Date.UTC(a, m - 1, 1)), au: new Date(Date.UTC(a, m, 1)) };
}
/** Période libre ?du=AAAA-MM-JJ&au=AAAA-MM-JJ (au inclus) ; par défaut le mois en cours. */
export function bornesPeriode(du, au) {
    const jour = /^\d{4}-\d{2}-\d{2}$/;
    if (typeof du === "string" && jour.test(du)) {
        const d = new Date(`${du}T00:00:00Z`);
        const f = typeof au === "string" && jour.test(au) ? new Date(`${au}T00:00:00Z`) : new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
        if (f < d)
            throw new HttpError(400, "La fin de période précède le début.");
        if (f.getTime() - d.getTime() > 400 * 86400000)
            throw new HttpError(400, "Période limitée à 400 jours.");
        return { du: d, au: new Date(f.getTime() + 86400000) };
    }
    return bornesMois(moisCourant());
}
const vide = () => ({ appels: 0, erreurs: 0, reservations: 0, annulees: 0, ca: 0 });
/** Usage par tiers sur [du, au[ : appels journalisés, réservations confirmées (montant) et annulées. */
export async function usageParTiers(du, au, clientId) {
    const w = clientId ? { clientId } : {};
    const [appels, erreurs, resas] = await Promise.all([
        prisma.apiAppel.groupBy({ by: ["clientId"], where: { ...w, date: { gte: du, lt: au } }, _count: { _all: true } }),
        prisma.apiAppel.groupBy({ by: ["clientId"], where: { ...w, date: { gte: du, lt: au }, statut: { gte: 400 } }, _count: { _all: true } }),
        prisma.reservation.groupBy({
            by: ["apiClientId", "statut"],
            where: { canal: "API", apiClientId: clientId ?? { not: null }, createdAt: { gte: du, lt: au } },
            _count: { _all: true },
            _sum: { montantTotal: true },
        }),
    ]);
    const m = new Map();
    const get = (id) => m.get(id) ?? (m.set(id, vide()), m.get(id));
    for (const a of appels)
        get(a.clientId).appels = a._count._all;
    for (const e of erreurs)
        get(e.clientId).erreurs = e._count._all;
    for (const r of resas) {
        const u = get(r.apiClientId);
        if (r.statut === "CONFIRMEE") {
            u.reservations += r._count._all;
            u.ca += r._sum.montantTotal ?? 0;
        }
        else
            u.annulees += r._count._all;
    }
    return { get: (id) => m.get(id) ?? vide() };
}
/**
 * Coût facturable d'un tiers pour un mois : forfait + appels au-delà de l'inclus (prix pour 1 000 appels)
 * + prix par réservation confirmée + commission (% du montant des réservations confirmées).
 */
export function calculerCout(t, u) {
    const appelsFacturables = Math.max(0, u.appels - t.appelsInclus);
    const lignes = [
        { code: "FORFAIT", libelle: "Forfait mensuel", quantite: t.forfaitMensuel ? 1 : 0, prixUnitaire: t.forfaitMensuel, montant: t.forfaitMensuel },
        { code: "APPELS", libelle: `Appels au-delà des ${t.appelsInclus.toLocaleString("fr-FR")} inclus (prix pour 1 000)`, quantite: appelsFacturables, prixUnitaire: t.prixMilleAppels, montant: Math.ceil((appelsFacturables * t.prixMilleAppels) / 1000) },
        { code: "RESERVATIONS", libelle: "Réservations confirmées", quantite: u.reservations, prixUnitaire: t.prixReservation, montant: u.reservations * t.prixReservation },
        { code: "COMMISSION", libelle: `Commission ${t.commissionPct.toLocaleString("fr-FR")} % des ventes`, quantite: u.ca, prixUnitaire: t.commissionPct, montant: Math.round((u.ca * t.commissionPct) / 100) },
    ].filter((l) => l.montant > 0 || l.quantite > 0);
    const total = lignes.reduce((s, l) => s + l.montant, 0);
    return { lignes, total, variable: total - t.forfaitMensuel };
}
/** Projection fin de mois (mois en cours) : forfait + part variable extrapolée au nombre de jours du mois. */
export function projection(t, u, mois) {
    const { du, au } = bornesMois(mois);
    const now = Date.now();
    if (now >= au.getTime() || now < du.getTime())
        return calculerCout(t, u).total;
    const ecoules = Math.max(1, (now - du.getTime()) / 86400000);
    const total = (au.getTime() - du.getTime()) / 86400000;
    const f = total / ecoules;
    return calculerCout(t, { ...u, appels: Math.round(u.appels * f), reservations: Math.round(u.reservations * f), ca: Math.round(u.ca * f) }).total;
}
/* ------------------------------------------------------------------ */
/* Limites d'usage                                                      */
/* ------------------------------------------------------------------ */
const fenetres = new Map();
/** Limite par minute (mémoire du serveur) : renvoie le nombre d'appels restants, ou lève 429. */
export function limiterMinute(clientId, limite) {
    const minute = Math.floor(Date.now() / 60000);
    const f = fenetres.get(clientId);
    const n = f && f.minute === minute ? f.n + 1 : 1;
    fenetres.set(clientId, { minute, n });
    if (n > limite)
        throw new HttpError(429, `Limite de ${limite} appels par minute atteinte : réessayez dans une minute.`);
    return limite - n;
}
export const ipNormalisee = (ip) => (ip ?? "").replace(/^::ffff:/, "");
