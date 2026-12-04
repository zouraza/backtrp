import { Router } from "express";
import { z } from "zod";
import { prisma } from "../db.js";
import { findAllParse, updateParse, type ParseObject } from "../parse.js";
import { HttpError, requireRole } from "../auth.js";
import { ah } from "../util.js";

export const cooperativeRouter = Router();
type ParseCooperative = ParseObject & Record<string, unknown>;

function cooperativeDto(coop: ParseCooperative) {
  return {
    id: coop.objectId,
    name: typeof coop.name === "string" ? coop.name : "",
    type: typeof coop.type === "string" ? coop.type : null,
    address: typeof coop.address === "string" ? coop.address : null,
    phone: typeof coop.phone === "string" ? coop.phone : null,
    email: typeof coop.email === "string" ? coop.email : null,
    logoUrl: typeof coop.logoUrl === "string" ? coop.logoUrl : null,
  };
}

/** Profil de la coopérative : la source est la classe Parse CppCooperative. */
cooperativeRouter.get(
  "/",
  requireRole("COOPERATIVE", "AGENT", "PROPRIETAIRE"),
  ah(async (req, res) => {
    const cooperativeId = req.user!.cooperativeId;
    const coop = cooperativeId ? (await findAllParse<ParseCooperative>("CppCooperative", { objectId: cooperativeId }))[0] : undefined;
    if (!coop) throw new HttpError(404, "Coopérative introuvable.");
    res.json(cooperativeDto(coop));
  }),
);

const updateSchema = z.object({
  address: z.string().trim().max(200).nullable().optional(),
  phone: z.string().trim().max(30).nullable().optional(),
  email: z.string().trim().email("Email invalide.").nullable().optional().or(z.literal("").transform(() => null)),
  logoUrl: z.string().url().nullable().optional(),
});

cooperativeRouter.put(
  "/",
  requireRole("COOPERATIVE"),
  ah(async (req, res) => {
    const data = updateSchema.parse(req.body);
    const cooperativeId = req.user!.cooperativeId;
    if (!cooperativeId) throw new HttpError(403, "Aucune coopérative associée à ce compte.");
    const existing = (await findAllParse<ParseCooperative>("CppCooperative", { objectId: cooperativeId }))[0];
    if (!existing) throw new HttpError(404, "Coopérative introuvable.");
    const coop = await updateParse<ParseCooperative>("CppCooperative", cooperativeId, data as Record<string, unknown>);
    res.json(cooperativeDto({ ...existing, ...coop }));
  }),
);

/** Les membres sont lus depuis Parse (_User + liaison CppUserCooperative). */
cooperativeRouter.get(
  "/members",
  requireRole("COOPERATIVE"),
  ah(async (req, res) => {
    const cooperativeId = req.user!.cooperativeId!;
    const [users, links] = await Promise.all([
      findAllParse<ParseCooperative>("_User"),
      findAllParse<ParseCooperative>("CppUserCooperative", { cooperativeId }),
    ]);
    const linkedUserIds = new Set(links.map((link) => {
      const user = link.user;
      return typeof user === "object" && user ? String((user as { objectId?: string }).objectId ?? "") : String(user ?? "");
    }));
    const members = users
      .filter((user) => {
        const directCooperativeId = typeof user.cooperativeId === "string" ? user.cooperativeId : "";
        const role = String(user.role ?? user.Role ?? "").toUpperCase();
        return role === "COOPERATIVE" && (directCooperativeId === cooperativeId || linkedUserIds.has(user.objectId));
      })
      .sort((a, b) => String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")))
      .map((user) => ({
        id: user.objectId,
        username: user.username ?? "",
        displayName: user.displayName ?? user.fullName ?? user.username ?? "",
        role: user.role ?? user.Role ?? "COOPERATIVE",
        createdAt: user.createdAt ?? null,
      }));
    res.json(members);
  }),
);
