import { Router } from "express";
import { z } from "zod";
import { clearSession, HttpError, requireAuth, setSession } from "../auth.js";
import { ah } from "../util.js";
import { isParseAuthConfigured, loginWithParse, updateParse } from "../parse.js";

export const authRouter = Router();

const loginSchema = z.object({ username: z.string().trim().min(1), password: z.string().min(1) });

/** Reprend un ancien compte Prisma lors de sa première connexion après le passage à Parse. */
authRouter.post(
  "/login",
  ah(async (req, res) => {
    const { username, password } = loginSchema.parse(req.body);
    if (!isParseAuthConfigured()) throw new HttpError(503, "Parse Server n'est pas configuré.");
    const user = await loginWithParse(username, password);
    setSession(res, user, user.sessionHeures);
    res.json({ user: toMe(user) });
  }),
);

authRouter.post("/logout", (_req, res) => {
  clearSession(res);
  res.json({ ok: true });
});

authRouter.get(
  "/me",
  requireAuth,
  ah(async (req, res) => {
    res.json({ user: toMe(req.user!) });
  }),
);

const pwdSchema = z.object({ currentPassword: z.string().min(1), newPassword: z.string().min(8) });

authRouter.post(
  "/password",
  requireAuth,
  ah(async (req, res) => {
    const { currentPassword, newPassword } = pwdSchema.parse(req.body);
    if (!isParseAuthConfigured()) throw new HttpError(503, "Parse Server n'est pas configuré.");
    const verified = await loginWithParse(req.user!.username, currentPassword);
    if (verified.id !== req.user!.id) throw new HttpError(401, "Mot de passe actuel incorrect.");
    await updateParse("_User", req.user!.id, { password: newPassword, mustChangePassword: false });
    // Le cookie de session contient aussi le profil courant : il faut le
    // rafraîchir pour que /auth/me et le modal voient immédiatement la valeur false.
    setSession(res, { ...verified, mustChangePassword: false }, verified.sessionHeures);
    res.json({ ok: true });
  }),
);

function toMe(u: {
  id: string;
  username: string;
  role: string;
  displayName: string | null;
  cooperativeId: string | null;
  mustChangePassword: boolean;
  cooperativeName: string | null;
  organisationId: string | null;
  organisationNom: string | null;
  organisationType: string | null;
  partenaireId: string | null;
  partenaireNom: string | null;
}) {
  return {
    id: u.id,
    username: u.username,
    displayName: u.displayName ?? u.username,
    role: u.role,
    cooperativeId: u.cooperativeId,
    cooperativeName: u.cooperativeName,
    organisationId: u.organisationId,
    organisationNom: u.organisationNom,
    organisationType: u.organisationType,
    partenaireId: u.partenaireId,
    partenaireNom: u.partenaireNom,
    mustChangePassword: u.mustChangePassword,
  };
}
