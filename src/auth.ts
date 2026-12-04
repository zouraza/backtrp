import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import type { Role } from "@prisma/client";

export const COOKIE_NAME = "cpp_session";
const secret = () => process.env.JWT_SECRET ?? "dev-secret";
const MAX_AGE_MS = 12 * 60 * 60 * 1000; // 12 h

export interface SessionUser {
  id: string;
  username: string;
  role: Role;
  cooperativeId: string | null;
  displayName: string;
  cooperativeName: string | null;
  organisationId: string | null;
  organisationNom: string | null;
  organisationType: string | null;
  partenaireId: string | null;
  partenaireNom: string | null;
  mustChangePassword: boolean;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: SessionUser;
    }
  }
}

/** Ouvre la session ; `heures` : durée fixée par la politique de sécurité de la coopérative (12 h par défaut). */
export function setSession(res: Response, user: SessionUser, heures?: number) {
  const maxAge = heures ? heures * 60 * 60 * 1000 : MAX_AGE_MS;
  const token = jwt.sign(user, secret(), { expiresIn: maxAge / 1000 });
  // Render ne définit pas toujours NODE_ENV. En production HTTPS, le frontend
  // cross-origin doit recevoir un cookie SameSite=None; Secure.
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

export function clearSession(res: Response) {
  res.clearCookie(COOKIE_NAME);
}

export function readSession(req: Request, _res: Response, next: NextFunction) {
  const token = req.cookies?.[COOKIE_NAME];
  if (token) {
    try {
      req.user = jwt.verify(token, secret()) as SessionUser;
    } catch {
      /* jeton invalide ou expiré : non authentifié */
    }
  }
  next();
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  if (!req.user) return res.status(401).json({ error: "Session expirée. Veuillez vous reconnecter." });
  next();
}

export function requireRole(...roles: Role[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) return res.status(401).json({ error: "Session expirée. Veuillez vous reconnecter." });
    const rawRole = String(req.user.role ?? "").trim().toUpperCase().replace(/^ROLE[_-]/, "");
    const role = ["ADMIN", "COOPERATIVE", "AGENT", "PROPRIETAIRE", "ORGANISATION", "PARTENAIRE"].includes(rawRole)
      ? rawRole
      : req.user.partenaireId ? "PARTENAIRE" : req.user.cooperativeId ? "COOPERATIVE" : req.user.organisationId ? "ORGANISATION" : "";
    if (!roles.includes(role as Role)) return res.status(403).json({ error: "Accès refusé." });
    // Compatibilité avec les anciennes sessions dont le rôle était mal normalisé.
    req.user.role = role as Role;
    next();
  };
}

/**
 * Périmètre coopérative : un utilisateur non admin ne voit QUE sa coopérative.
 * Un admin peut cibler une coopérative via ?cooperativeId=… (sinon : toutes).
 */
export function coopScope(req: Request): { cooperativeId?: string } {
  const u = req.user!;
  if (u.role === "ADMIN") {
    const q = req.query.cooperativeId;
    return typeof q === "string" && q ? { cooperativeId: q } : {};
  }
  if (!u.cooperativeId) throw new HttpError(403, "Aucune coopérative associée à ce compte.");
  return { cooperativeId: u.cooperativeId };
}

/** Coopérative cible pour une création. */
export function coopForWrite(req: Request, bodyCoopId?: string): string {
  const u = req.user!;
  if (u.role === "ADMIN") {
    if (!bodyCoopId) throw new HttpError(400, "cooperativeId est obligatoire.");
    return bodyCoopId;
  }
  if (!u.cooperativeId) throw new HttpError(403, "Aucune coopérative associée à ce compte.");
  return u.cooperativeId;
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
