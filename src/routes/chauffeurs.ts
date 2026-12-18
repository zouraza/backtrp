import { Router } from "express";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { coopForWrite, coopScope, HttpError, requireAuth, requireRole } from "../auth.js";
import { ah, pagination, searchParam } from "../util.js";
import { findAllParse, isParseAuthConfigured, type ParseObject } from "../parse.js";

export const chauffeursRouter = Router();
chauffeursRouter.use(requireAuth);

const schema = z.object({
  cooperativeId: z.string().optional(),
  nom: z.string().trim().min(1, "Le nom est obligatoire.").toUpperCase(),
  prenom: z.string().trim().nullable().optional(),
  telephone: z.string().trim().nullable().optional(),
  categoriePermis: z.string().trim().nullable().optional(),
  numeroPermis: z.string().trim().nullable().optional(),
  statut: z.enum(["ACTIF", "INACTIF"]).default("ACTIF"),
});

chauffeursRouter.get(
  "/",
  ah(async (req, res) => {
    const { skip, take, page, pageSize } = pagination(req);
    const search = searchParam(req);
    // Un administrateur peut cibler une coopérative avec ?cooperativeId=… ;
    // les autres rôles restent limités à leur propre coopérative.
    const cooperativeId = coopScope(req).cooperativeId;
    if (cooperativeId && isParseAuthConfigured()) {
      type ParseChauffeur = ParseObject & Record<string, any>;
      const rows = (await findAllParse<ParseChauffeur>("CppChauffeur"))
        .filter((c) => c.cooperativeId === cooperativeId || (c.cooperativeId && typeof c.cooperativeId === "object" && c.cooperativeId.objectId === cooperativeId))
        .filter((c) => !search || [c.nom, c.prenom, c.numeroPermis].some((v) => typeof v === "string" && v.toLocaleLowerCase().includes(search.toLocaleLowerCase())))
        .sort((a, b) => String(a.nom ?? "").localeCompare(String(b.nom ?? "")) || String(a.prenom ?? "").localeCompare(String(b.prenom ?? "")));
      const items = rows.slice(skip, skip + take).map((c) => ({ ...c, id: c.objectId, cooperativeId, statut: c.statut === "INACTIF" ? "INACTIF" : "ACTIF" }));
      return res.json({ items, total: rows.length, page, pageSize });
    }
    const where: Prisma.ChauffeurWhereInput = {
      ...coopScope(req),
      ...(search
        ? {
            OR: [
              { nom: { contains: search, mode: "insensitive" } },
              { prenom: { contains: search, mode: "insensitive" } },
              { numeroPermis: { contains: search, mode: "insensitive" } },
            ],
          }
        : {}),
    };
    const [items, total] = await Promise.all([
      prisma.chauffeur.findMany({ where, orderBy: [{ nom: "asc" }, { prenom: "asc" }], skip, take }),
      prisma.chauffeur.count({ where }),
    ]);
    res.json({ items, total, page, pageSize });
  }),
);

chauffeursRouter.post(
  "/",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const { cooperativeId: bodyCoop, ...data } = schema.parse(req.body);
    const c = await prisma.chauffeur.create({ data: { ...data, cooperativeId: coopForWrite(req, bodyCoop) } });
    res.status(201).json(c);
  }),
);

chauffeursRouter.put(
  "/:id",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const existing = await prisma.chauffeur.findFirst({ where: { id: String(req.params.id), ...coopScope(req) } });
    if (!existing) throw new HttpError(404, "Chauffeur introuvable.");
    const { cooperativeId: _ignored, ...data } = schema.partial().parse(req.body);
    res.json(await prisma.chauffeur.update({ where: { id: existing.id }, data }));
  }),
);

chauffeursRouter.delete(
  "/:id",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const existing = await prisma.chauffeur.findFirst({ where: { id: String(req.params.id), ...coopScope(req) } });
    if (!existing) throw new HttpError(404, "Chauffeur introuvable.");
    const used = await prisma.manifest.count({ where: { chauffeurId: existing.id } });
    if (used) throw new HttpError(409, "Ce chauffeur figure sur des manifestes : passez-le en « Inactif ».");
    await prisma.chauffeur.delete({ where: { id: existing.id } });
    res.json({ ok: true });
  }),
);
