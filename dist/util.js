/** Enveloppe async : les erreurs remontent au gestionnaire global. */
export const ah = (fn) => (req, res, next) => fn(req, res, next).catch(next);
export function pagination(req) {
    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 20));
    return { page, pageSize, skip: (page - 1) * pageSize, take: pageSize };
}
export function searchParam(req) {
    const s = req.query.search;
    return typeof s === "string" && s.trim() ? s.trim() : undefined;
}
/** "2026-11-19" → Date UTC minuit (colonnes @db.Date). */
export function parseDay(s) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s))
        throw new Error(`Date invalide : ${s}`);
    return new Date(`${s}T00:00:00.000Z`);
}
export function dayKey(d) {
    return d.toISOString().slice(0, 10);
}
