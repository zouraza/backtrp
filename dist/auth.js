import jwt from "jsonwebtoken";
export const COOKIE_NAME = "cpp_session";
const secret = () => process.env.JWT_SECRET ?? "dev-secret";
const MAX_AGE_MS = 12 * 60 * 60 * 1000; // 12 h
/** Ouvre la session ; `heures` : durée fixée par la politique de sécurité de la coopérative (12 h par défaut). */
export function setSession(res, user, heures) {
    const maxAge = heures ? heures * 60 * 60 * 1000 : MAX_AGE_MS;
    const token = jwt.sign(user, secret(), { expiresIn: maxAge / 1000 });
    const httpsCookie = process.env.COOKIE_SECURE === "true"
        || process.env.NODE_ENV === "production"
        || /^https:\/\//i.test(process.env.WEB_ORIGIN ?? "");
    res.cookie(COOKIE_NAME, token, {
        httpOnly: true,
        sameSite: httpsCookie ? "none" : "lax",
        secure: httpsCookie,
        maxAge,
    });
}
export function clearSession(res) {
    res.clearCookie(COOKIE_NAME);
}
export function readSession(req, _res, next) {
    const token = req.cookies?.[COOKIE_NAME];
    if (token) {
        try {
            req.user = jwt.verify(token, secret());
        }
        catch {
            /* jeton invalide ou expiré : non authentifié */
        }
    }
    next();
}
export function requireAuth(req, res, next) {
    if (!req.user)
        return res.status(401).json({ error: "Session expirée. Veuillez vous reconnecter." });
    next();
}
export function requireRole(...roles) {
    return (req, res, next) => {
        if (!req.user)
            return res.status(401).json({ error: "Session expirée. Veuillez vous reconnecter." });
        const rawRole = String(req.user.role ?? "").trim().toUpperCase().replace(/^ROLE[_-]/, "");
        const role = ["ADMIN", "COOPERATIVE", "AGENT", "PROPRIETAIRE", "ORGANISATION", "PARTENAIRE"].includes(rawRole)
            ? rawRole
            : req.user.partenaireId ? "PARTENAIRE" : req.user.cooperativeId ? "COOPERATIVE" : req.user.organisationId ? "ORGANISATION" : "";
        if (!roles.includes(role))
            return res.status(403).json({ error: "Accès refusé." });
        // Compatibilité avec les anciennes sessions dont le rôle était mal normalisé.
        req.user.role = role;
        next();
    };
}
/**
 * Périmètre coopérative : un utilisateur non admin ne voit QUE sa coopérative.
 * Un admin peut cibler une coopérative via ?cooperativeId=… (sinon : toutes).
 */
export function coopScope(req) {
    const u = req.user;
    if (u.role === "ADMIN") {
        const q = req.query.cooperativeId;
        return typeof q === "string" && q ? { cooperativeId: q } : {};
    }
    if (!u.cooperativeId)
        throw new HttpError(403, "Aucune coopérative associée à ce compte.");
    return { cooperativeId: u.cooperativeId };
}
/** Coopérative cible pour une création. */
export function coopForWrite(req, bodyCoopId) {
    const u = req.user;
    if (u.role === "ADMIN") {
        if (!bodyCoopId)
            throw new HttpError(400, "cooperativeId est obligatoire.");
        return bodyCoopId;
    }
    if (!u.cooperativeId)
        throw new HttpError(403, "Aucune coopérative associée à ce compte.");
    return u.cooperativeId;
}
export class HttpError extends Error {
    status;
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}
