import { Router } from "express";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { coopForWrite, coopScope, HttpError, requireAuth, requireRole } from "../auth.js";
import { ah, pagination, searchParam } from "../util.js";

export const vehiculesRouter = Router();
vehiculesRouter.use(requireAuth);

const DOC_TYPES = ["ASSURANCE", "LICENCE", "CARTE_GRISE", "VISITE_TECHNIQUE"] as const;
const SOON_DAYS = 30;

export type DocState = "OK" | "EXPIRE_BIENTOT" | "EXPIRE" | "MANQUANT";

export function docState(dateValidite: Date | undefined, now = new Date()): DocState {
  if (!dateValidite) return "MANQUANT";
  const diff = dateValidite.getTime() - now.getTime();
  if (diff < 0) return "EXPIRE";
  if (diff < SOON_DAYS * 86400000) return "EXPIRE_BIENTOT";
  return "OK";
}

const baseInclude = {
  modele: { select: { id: true, name: true } },
  proprietaire: { select: { id: true, nom: true } },
  documents: true,
} satisfies Prisma.VehiculeInclude;

type VehiculeRow = Prisma.VehiculeGetPayload<{ include: typeof baseInclude }>;

/** DTO par rôle : imei / wallet uniquement pour l'admin (défaut n°8 de l'existant). */
function toDto(v: VehiculeRow, isAdmin: boolean) {
  const papiers = DOC_TYPES.map((type) => {
    const d = v.documents.find((x) => x.type === type);
    return {
      type,
      numero: d?.numero ?? null,
      dateDebut: d?.dateDebut ?? null,
      dateValidite: d?.dateValidite ?? null,
      fichierUrl: d?.fichierUrl ?? null,
      etat: docState(d?.dateValidite),
    };
  });
  return {
    id: v.id,
    cooperativeId: v.cooperativeId,
    numero: v.numero,
    modele: v.modele,
    proprietaire: v.proprietaire,
    placeMax: v.placeMax,
    statut: v.statut,
    photos: { avant: v.photoAvantUrl, arriere: v.photoArriereUrl, interieur: v.photoInterieurUrl },
    papiers,
    papiersOk: papiers.every((p) => p.etat === "OK" || p.etat === "EXPIRE_BIENTOT"),
    ...(isAdmin ? { imei: v.imei, wallet: v.wallet } : {}),
  };
}

vehiculesRouter.get(
  "/",
  ah(async (req, res) => {
    const { skip, take, page, pageSize } = pagination(req);
    const search = searchParam(req);
    const where: Prisma.VehiculeWhereInput = {
      ...coopScope(req),
      ...(search ? { numero: { contains: search, mode: "insensitive" } } : {}),
      ...(typeof req.query.statut === "string" && req.query.statut ? { statut: req.query.statut as never } : {}),
    };
    const [rows, total] = await Promise.all([
      prisma.vehicule.findMany({ where, include: baseInclude, orderBy: { numero: "asc" }, skip, take }),
      prisma.vehicule.count({ where }),
    ]);
    const isAdmin = req.user!.role === "ADMIN";
    res.json({ items: rows.map((v) => toDto(v, isAdmin)), total, page, pageSize });
  }),
);

vehiculesRouter.get(
  "/:id",
  ah(async (req, res) => {
    const v = await prisma.vehicule.findFirst({ where: { id: String(req.params.id), ...coopScope(req) }, include: baseInclude });
    if (!v) throw new HttpError(404, "Véhicule introuvable.");
    res.json(toDto(v, req.user!.role === "ADMIN"));
  }),
);

const docSchema = z.object({
  type: z.enum(DOC_TYPES),
  numero: z.string().trim().nullable().optional(),
  dateDebut: z.coerce.date().nullable().optional(),
  dateValidite: z.coerce.date(),
  fichierUrl: z.string().url().nullable().optional(),
});

const vehiculeSchema = z.object({
  cooperativeId: z.string().optional(),
  numero: z
    .string()
    .trim()
    .toUpperCase()
    .min(4, "Immatriculation trop courte."),
  modeleId: z.string().nullable().optional(),
  proprietaireId: z.string().nullable().optional(),
  placeMax: z.coerce.number().int().min(1).max(80),
  statut: z.enum(["DISPONIBLE", "EN_SERVICE", "MAINTENANCE", "HORS_SERVICE"]).default("DISPONIBLE"),
  photoAvantUrl: z.string().url().nullable().optional(),
  photoArriereUrl: z.string().url().nullable().optional(),
  photoInterieurUrl: z.string().url().nullable().optional(),
  documents: z.array(docSchema).optional(),
});

async function assertSameCoop(cooperativeId: string, proprietaireId?: string | null) {
  if (!proprietaireId) return;
  const p = await prisma.proprietaire.findFirst({ where: { id: proprietaireId, cooperativeId } });
  if (!p) throw new HttpError(400, "Ce propriétaire n'appartient pas à la coopérative.");
}

vehiculesRouter.post(
  "/",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const { documents, cooperativeId: bodyCoop, ...data } = vehiculeSchema.parse(req.body);
    const cooperativeId = coopForWrite(req, bodyCoop);
    await assertSameCoop(cooperativeId, data.proprietaireId);
    const v = await prisma.vehicule.create({
      data: { ...data, cooperativeId, documents: documents ? { create: documents } : undefined },
      include: baseInclude,
    });
    res.status(201).json(toDto(v, req.user!.role === "ADMIN"));
  }),
);

vehiculesRouter.put(
  "/:id",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const existing = await prisma.vehicule.findFirst({ where: { id: String(req.params.id), ...coopScope(req) } });
    if (!existing) throw new HttpError(404, "Véhicule introuvable.");
    const { documents, cooperativeId: _ignored, ...data } = vehiculeSchema.partial().parse(req.body);
    await assertSameCoop(existing.cooperativeId, data.proprietaireId);
    const v = await prisma.$transaction(async (tx) => {
      for (const d of documents ?? []) {
        await tx.documentVehicule.upsert({
          where: { vehiculeId_type: { vehiculeId: existing.id, type: d.type } },
          create: { ...d, vehiculeId: existing.id },
          update: d,
        });
      }
      return tx.vehicule.update({ where: { id: existing.id }, data, include: baseInclude });
    });
    res.json(toDto(v, req.user!.role === "ADMIN"));
  }),
);

vehiculesRouter.delete(
  "/:id",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const existing = await prisma.vehicule.findFirst({ where: { id: String(req.params.id), ...coopScope(req) } });
    if (!existing) throw new HttpError(404, "Véhicule introuvable.");
    const used = await prisma.manifest.count({ where: { vehiculeId: existing.id } });
    if (used) throw new HttpError(409, "Ce véhicule a des manifestes : passez-le en « Hors service » plutôt que de le supprimer.");
    await prisma.vehicule.delete({ where: { id: existing.id } });
    res.json({ ok: true });
  }),
);
