/**
 * Planning V2 — modèles de planning mensuels (docs/PLANNING-V2.md).
 * N'altère pas la V1 : produit les mêmes PlanningDeparture, visibles dans le calendrier existant.
 */
import { Router } from "express";
import { z } from "zod";
import type { Jour, Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { coopForWrite, coopScope, HttpError, requireAuth, requireRole } from "../auth.js";
import { ah, dayKey, parseDay } from "../util.js";
import { jourOf } from "./planning.js";
import { createParse, findAllParse, isParseAuthConfigured, updateParse, type ParseObject } from "../parse.js";

export const planningV2Router = Router();
planningV2Router.use(requireAuth);

const JOURS = ["LUN", "MAR", "MER", "JEU", "VEN", "SAM", "DIM"] as const;
const HEURE = /^([01]\d|2[0-3]):[0-5]\d$/;
const PARSE_VEHICLE_MODEL = "CppModeleVehicule";
const PARSE_TRANSPORT_TYPE = "CppTypeTransport";
type ParseVehicleModel = ParseObject & Record<string, any>;

/* ------------------------------------------------------------------ */
/* Modèles de véhicule + schéma des sièges + nombre dans la flotte      */
/* ------------------------------------------------------------------ */

async function fleetByModel(where: { cooperativeId?: string }) {
  const rows = await prisma.vehicule.groupBy({
    by: ["modeleId", "statut"],
    where: { ...where, modeleId: { not: null } },
    _count: { _all: true },
  });
  const out = new Map<string, { total: number; enEtat: number }>();
  for (const r of rows) {
    const cur = out.get(r.modeleId!) ?? { total: 0, enEtat: 0 };
    cur.total += r._count._all;
    if (r.statut === "DISPONIBLE" || r.statut === "EN_SERVICE") cur.enEtat += r._count._all;
    out.set(r.modeleId!, cur);
  }
  return out;
}

planningV2Router.get(
  "/vehicle-models",
  ah(async (req, res) => {
    if (isParseAuthConfigured()) {
      const [models, vehicles] = await Promise.all([
        findAllParse<ParseVehicleModel>(PARSE_VEHICLE_MODEL),
        findAllParse<ParseVehicleModel>("CppTransportVehicule"),
      ]);
      const fleet = new Map<string, { total: number; enEtat: number }>();
      for (const vehicle of vehicles) {
        const modelId = vehicle.modele && typeof vehicle.modele === "object"
          ? String(vehicle.modele.objectId ?? "")
          : String(vehicle.modeleId ?? vehicle.modele ?? "");
        if (!modelId) continue;
        const current = fleet.get(modelId) ?? { total: 0, enEtat: 0 };
        current.total += 1;
        const status = String(vehicle.status ?? vehicle.statut ?? "").toUpperCase();
        if (["DISPONIBLE", "EN_SERVICE", "ACTIF"].includes(status)) current.enEtat += 1;
        fleet.set(modelId, current);
      }
      return res.json(models.sort((a, b) => String(a.name ?? a.nom ?? "").localeCompare(String(b.name ?? b.nom ?? ""))).map((m) => ({
        id: m.objectId,
        name: String(m.name ?? m.nom ?? ""),
        transportType: String(m.transportTypeName ?? m.transportType?.name ?? m.typeNom ?? ""),
        capacite: Number(m.capacite ?? 0),
        rangees: Number(m.rangees ?? 0),
        placesParRangee: Array.isArray(m.placesParRangee) ? m.placesParRangee.map(Number) : [],
        avant: m.avant ?? null,
        placesPremium: Array.isArray(m.placesPremium) ? m.placesPremium.map(Number) : [],
        flotte: fleet.get(m.objectId) ?? { total: 0, enEtat: 0 },
      })));
    }
    const [models, fleet] = await Promise.all([
      prisma.vehicleModel.findMany({ include: { transportType: { select: { name: true } } }, orderBy: { name: "asc" } }),
      fleetByModel(coopScope(req)),
    ]);
    res.json(
      models.map((m) => ({
        id: m.id,
        name: m.name,
        transportType: m.transportType.name,
        capacite: m.capacite,
        rangees: m.rangees,
        placesParRangee: m.placesParRangee,
        avant: m.avant,
        placesPremium: m.placesPremium,
        flotte: fleet.get(m.id) ?? { total: 0, enEtat: 0 },
      })),
    );
  }),
);

planningV2Router.get(
  "/vehicle-model-types",
  ah(async (_req, res) => {
    if (isParseAuthConfigured()) {
      const types = await findAllParse<ParseVehicleModel>(PARSE_TRANSPORT_TYPE);
      return res.json(types.sort((a, b) => String(a.name ?? a.nom ?? "").localeCompare(String(b.name ?? b.nom ?? ""))).map((type) => ({ id: type.objectId, name: String(type.name ?? type.nom ?? "") })));
    }
    res.json(await prisma.transportType.findMany({ orderBy: { name: "asc" } }));
  }),
);

planningV2Router.post(
  "/vehicle-model-types",
  requireRole("ADMIN"),
  ah(async (req, res) => {
    const { name } = z.object({ name: z.string().trim().min(2, "Le type est obligatoire.").max(60) }).parse(req.body);
    if (!isParseAuthConfigured()) throw new HttpError(503, "Parse n'est pas configuré.");
    const existing = (await findAllParse<ParseVehicleModel>(PARSE_TRANSPORT_TYPE)).find((type) => String(type.name ?? type.nom ?? "").toLowerCase() === name.toLowerCase());
    if (existing) throw new HttpError(409, "Ce type de transport existe déjà.");
    const created = await createParse<ParseVehicleModel>(PARSE_TRANSPORT_TYPE, { name });
    return res.status(201).json({ id: created.objectId, name });
  }),
);

const vehicleModelSchema = z.object({
  name: z.string().trim().min(2, "Le nom du modèle est obligatoire.").max(80),
  transportTypeId: z.string().min(1, "Choisissez un type de transport."),
  rangees: z.coerce.number().int().min(1).max(20),
  placesParRangee: z.array(z.coerce.number().int().min(1).max(20)).min(1).max(20),
  avant: z.string().trim().max(120).nullable().optional(),
}).superRefine((value, ctx) => {
  if (value.placesParRangee.length !== value.rangees) {
    ctx.addIssue({ code: "custom", path: ["placesParRangee"], message: "Le nombre de rangées ne correspond pas aux places saisies." });
  }
});

planningV2Router.post(
  "/vehicle-models",
  requireRole("ADMIN"),
  ah(async (req, res) => {
    const input = vehicleModelSchema.parse(req.body);
    if (isParseAuthConfigured()) {
      const type = (await findAllParse<ParseVehicleModel>(PARSE_TRANSPORT_TYPE, { objectId: input.transportTypeId }))[0];
      if (!type) throw new HttpError(400, "Type de transport introuvable.");
      const capacite = input.placesParRangee.reduce((total, places) => total + places, 0);
      const model = await createParse<ParseVehicleModel>(PARSE_VEHICLE_MODEL, {
        name: input.name,
        transportTypeId: type.objectId,
        transportTypeName: String(type.name ?? type.nom ?? ""),
        rangees: input.rangees,
        placesParRangee: input.placesParRangee,
        capacite,
        avant: input.avant || null,
        placesPremium: [],
      });
      return res.status(201).json({ id: model.objectId, name: input.name, transportType: String(type.name ?? type.nom ?? ""), capacite, rangees: input.rangees, placesParRangee: input.placesParRangee, avant: input.avant || null, placesPremium: [], flotte: { total: 0, enEtat: 0 } });
    }
    const transportType = await prisma.transportType.findUnique({ where: { id: input.transportTypeId } });
    if (!transportType) throw new HttpError(400, "Type de transport introuvable.");
    const capacite = input.placesParRangee.reduce((total, places) => total + places, 0);
    const model = await prisma.vehicleModel.create({
      data: {
        name: input.name,
        transportTypeId: input.transportTypeId,
        rangees: input.rangees,
        placesParRangee: input.placesParRangee,
        capacite,
        avant: input.avant || null,
        placesPremium: [],
      },
      include: { transportType: { select: { name: true } } },
    });
    res.status(201).json({
      id: model.id,
      name: model.name,
      transportType: model.transportType.name,
      capacite: model.capacite,
      rangees: model.rangees,
      placesParRangee: model.placesParRangee,
      avant: model.avant,
      placesPremium: model.placesPremium,
      flotte: { total: 0, enEtat: 0 },
    });
  }),
);

/** Places « premium » d'un modèle (supplément tarifaire par ligne) : définies par le super admin CPP. */
planningV2Router.put(
  "/vehicle-models/:id/premium",
  requireRole("ADMIN"),
  ah(async (req, res) => {
    if (isParseAuthConfigured()) {
      const m = (await findAllParse<ParseVehicleModel>(PARSE_VEHICLE_MODEL, { objectId: String(req.params.id) }))[0];
      if (!m) throw new HttpError(404, "Modèle de véhicule introuvable.");
      const { placesPremium } = z.object({ placesPremium: z.array(z.coerce.number().int()).max(80) }).parse(req.body);
      const capacite = Number(m.capacite ?? 0);
      if (placesPremium.some((n) => n < 1 || n > capacite)) throw new HttpError(400, `Les sièges vont de 1 à ${capacite}.`);
      return res.json(await updateParse(PARSE_VEHICLE_MODEL, m.objectId, { placesPremium: [...new Set(placesPremium)].sort((a, b) => a - b) }));
    }
    const m = await prisma.vehicleModel.findUnique({ where: { id: String(req.params.id) } });
    if (!m) throw new HttpError(404, "Modèle de véhicule introuvable.");
    const { placesPremium } = z.object({ placesPremium: z.array(z.coerce.number().int()).max(80) }).parse(req.body);
    if (placesPremium.some((n) => n < 1 || n > m.capacite)) throw new HttpError(400, `Les sièges vont de 1 à ${m.capacite}.`);
    res.json(await prisma.vehicleModel.update({ where: { id: m.id }, data: { placesPremium: [...new Set(placesPremium)].sort((a, b) => a - b) } }));
  }),
);

/* ------------------------------------------------------------------ */
/* CRUD des modèles de planning                                         */
/* ------------------------------------------------------------------ */

const modelInclude = {
  routes: {
    include: {
      ligne: { include: { origine: true, destination: true } },
      vehicleModel: { select: { id: true, name: true, capacite: true, rangees: true, placesParRangee: true, avant: true, placesPremium: true } },
      slots: { orderBy: [{ jour: "asc" }, { heure: "asc" }] },
    },
    orderBy: { ligne: { destination: { name: "asc" } } },
  },
} satisfies Prisma.PlanningModelInclude;

type ModelRow = Prisma.PlanningModelGetPayload<{ include: typeof modelInclude }>;

function toDto(m: ModelRow) {
  return {
    id: m.id,
    nom: m.nom,
    description: m.description,
    actif: m.actif,
    updatedAt: m.updatedAt,
    departsParSemaine: m.routes.reduce((s, r) => s + r.slots.length, 0),
    placesParSemaine: m.routes.reduce((s, r) => s + r.slots.length * r.vehicleModel.capacite, 0),
    routes: m.routes.map((r) => ({
      id: r.id,
      ligne: r.ligne,
      vehicleModel: r.vehicleModel,
      // grille hebdomadaire : { LUN: ["06:00","08:30"], … }
      grille: Object.fromEntries(JOURS.map((j) => [j, r.slots.filter((s) => s.jour === j).map((s) => s.heure).sort()])) as Record<Jour, string[]>,
    })),
  };
}

const grilleSchema = z.object(
  Object.fromEntries(JOURS.map((j) => [j, z.array(z.string().regex(HEURE, "Heure au format HH:MM.")).default([])])) as Record<
    (typeof JOURS)[number],
    z.ZodDefault<z.ZodArray<z.ZodString>>
  >,
);

const routeSchema = z
  .object({
    ligneId: z.string().min(1, "Choisissez une destination."),
    vehicleModelId: z.string().min(1, "Choisissez un modèle de véhicule."),
    grille: grilleSchema,
  })
  .superRefine((r, ctx) => {
    let total = 0;
    for (const j of JOURS) {
      const h = r.grille[j];
      total += h.length;
      if (new Set(h).size !== h.length) ctx.addIssue({ code: "custom", message: `Heure en double le ${j.toLowerCase()}.`, path: ["grille", j] });
    }
    if (total === 0) ctx.addIssue({ code: "custom", message: "Ajoutez au moins un départ dans la semaine pour chaque destination.", path: ["grille"] });
  });

const modelSchema = z
  .object({
    cooperativeId: z.string().optional(),
    nom: z.string().trim().min(2, "Le nom du modèle est obligatoire.").max(80),
    description: z.string().trim().max(300).nullable().optional(),
    actif: z.boolean().default(true),
    routes: z.array(routeSchema).min(1, "Ajoutez au moins une destination."),
  })
  .superRefine((m, ctx) => {
    const ids = m.routes.map((r) => r.ligneId);
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: "custom", message: "Une destination ne peut figurer qu'une fois dans le modèle.", path: ["routes"] });
  });

type ModelInput = z.infer<typeof modelSchema>;

async function assertRefs(cooperativeId: string, input: ModelInput) {
  const ligneIds = input.routes.map((r) => r.ligneId);
  const n = await prisma.ligne.count({ where: { id: { in: ligneIds }, cooperativeId } });
  if (n !== ligneIds.length) throw new HttpError(400, "Une des destinations n'appartient pas à la coopérative.");
  const vmIds = [...new Set(input.routes.map((r) => r.vehicleModelId))];
  const vm = await prisma.vehicleModel.count({ where: { id: { in: vmIds } } });
  if (vm !== vmIds.length) throw new HttpError(400, "Modèle de véhicule introuvable.");
}

function routesCreate(input: ModelInput) {
  return {
    create: input.routes.map((r) => ({
      ligneId: r.ligneId,
      vehicleModelId: r.vehicleModelId,
      slots: { create: JOURS.flatMap((jour) => r.grille[jour].map((heure) => ({ jour, heure }))) },
    })),
  };
}

planningV2Router.get(
  "/planning-models",
  ah(async (req, res) => {
    const rows = await prisma.planningModel.findMany({ where: coopScope(req), include: modelInclude, orderBy: [{ actif: "desc" }, { nom: "asc" }] });
    res.json(rows.map(toDto));
  }),
);

planningV2Router.get(
  "/planning-models/:id",
  ah(async (req, res) => {
    const m = await prisma.planningModel.findFirst({ where: { id: String(req.params.id), ...coopScope(req) }, include: modelInclude });
    if (!m) throw new HttpError(404, "Modèle de planning introuvable.");
    res.json(toDto(m));
  }),
);

planningV2Router.post(
  "/planning-models",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const input = modelSchema.parse(req.body);
    const cooperativeId = coopForWrite(req, input.cooperativeId);
    await assertRefs(cooperativeId, input);
    const m = await prisma.planningModel.create({
      data: { cooperativeId, nom: input.nom, description: input.description ?? null, actif: input.actif, routes: routesCreate(input) },
      include: modelInclude,
    });
    res.status(201).json(toDto(m));
  }),
);

planningV2Router.put(
  "/planning-models/:id",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const existing = await prisma.planningModel.findFirst({ where: { id: String(req.params.id), ...coopScope(req) } });
    if (!existing) throw new HttpError(404, "Modèle de planning introuvable.");
    const input = modelSchema.parse(req.body);
    await assertRefs(existing.cooperativeId, input);
    const m = await prisma.$transaction(async (tx) => {
      await tx.planningModelRoute.deleteMany({ where: { planningModelId: existing.id } });
      return tx.planningModel.update({
        where: { id: existing.id },
        data: { nom: input.nom, description: input.description ?? null, actif: input.actif, routes: routesCreate(input) },
        include: modelInclude,
      });
    });
    res.json(toDto(m));
  }),
);

planningV2Router.delete(
  "/planning-models/:id",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const existing = await prisma.planningModel.findFirst({ where: { id: String(req.params.id), ...coopScope(req) } });
    if (!existing) throw new HttpError(404, "Modèle de planning introuvable.");
    await prisma.planningModel.delete({ where: { id: existing.id } }); // départs déjà créés conservés
    res.json({ ok: true });
  }),
);

/* ------------------------------------------------------------------ */
/* Application à un mois : aperçu puis confirmation                     */
/* ------------------------------------------------------------------ */

const applySchema = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Mois au format AAAA-MM."),
  confirm: z.boolean().default(false),
});

planningV2Router.post(
  "/planning-models/:id/apply",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const { month, confirm } = applySchema.parse(req.body);
    const model = await prisma.planningModel.findFirst({ where: { id: String(req.params.id), ...coopScope(req) }, include: modelInclude });
    if (!model) throw new HttpError(404, "Modèle de planning introuvable.");
    if (!model.actif) throw new HttpError(409, "Ce modèle est inactif : activez-le avant de l'appliquer.");

    const start = parseDay(`${month}-01`);
    const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0));
    const nbDays = end.getUTCDate();
    const cooperativeId = model.cooperativeId;
    const ligneIds = model.routes.map((r) => r.ligne.id);

    const [existing, fleet] = await Promise.all([
      prisma.planningDeparture.findMany({
        where: { cooperativeId, ligneId: { in: ligneIds }, date: { gte: start, lte: end } },
        select: { ligneId: true, date: true, heure: true, slot: true, statut: true },
      }),
      fleetByModel({ cooperativeId }),
    ]);
    const taken = new Set(existing.filter((e) => e.statut !== "ANNULE").map((e) => `${e.ligneId}|${dayKey(e.date)}|${e.heure}`));
    const maxSlot = new Map<string, number>();
    for (const e of existing) {
      const k = `${e.ligneId}|${dayKey(e.date)}`;
      maxSlot.set(k, Math.max(maxSlot.get(k) ?? 0, e.slot));
    }

    const toCreate: Prisma.PlanningDepartureCreateManyInput[] = [];
    const parDestination = model.routes.map((r) => ({
      ligne: `${r.ligne.origine.name} → ${r.ligne.destination.name}`,
      vehicleModel: r.vehicleModel.name,
      aCreer: 0,
      dejaPlanifies: 0,
      places: 0,
    }));
    const alertes: { date: string; vehicleModel: string; besoin: number; enEtat: number }[] = [];

    for (let i = 0; i < nbDays; i++) {
      const d = new Date(start.getTime() + i * 86400000);
      const k = dayKey(d);
      const jour = jourOf(d);
      const besoin = new Map<string, number>(); // vehicleModelId → nb départs ce jour
      model.routes.forEach((r, ri) => {
        for (const s of r.slots.filter((x) => x.jour === jour)) {
          besoin.set(r.vehicleModel.id, (besoin.get(r.vehicleModel.id) ?? 0) + 1);
          if (taken.has(`${r.ligne.id}|${k}|${s.heure}`)) {
            parDestination[ri].dejaPlanifies++;
            continue;
          }
          const sk = `${r.ligne.id}|${k}`;
          const slot = (maxSlot.get(sk) ?? 0) + 1;
          maxSlot.set(sk, slot);
          parDestination[ri].aCreer++;
          parDestination[ri].places += r.vehicleModel.capacite;
          toCreate.push({ cooperativeId, ligneId: r.ligne.id, date: d, heure: s.heure, slot, planningModelId: model.id });
        }
      });
      for (const [vmId, n] of besoin) {
        const enEtat = fleet.get(vmId)?.enEtat ?? 0;
        if (n > enEtat) alertes.push({ date: k, vehicleModel: model.routes.find((r) => r.vehicleModel.id === vmId)!.vehicleModel.name, besoin: n, enEtat });
      }
    }

    const summary = {
      modele: model.nom,
      month,
      aCreer: toCreate.length,
      dejaPlanifies: parDestination.reduce((s, p) => s + p.dejaPlanifies, 0),
      placesOffertes: parDestination.reduce((s, p) => s + p.places, 0),
      parDestination,
      alertes,
    };
    if (!confirm) return res.json({ ...summary, confirme: false });
    const { count } = await prisma.planningDeparture.createMany({ data: toCreate, skipDuplicates: true });
    res.status(201).json({ ...summary, crees: count, confirme: true });
  }),
);
