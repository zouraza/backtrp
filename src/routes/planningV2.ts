/**
 * Planning V2 — modèles de planning mensuels (docs/PLANNING-V2.md).
 * N'altère pas la V1 : produit les mêmes PlanningDeparture, visibles dans le calendrier existant.
 */
import { Router, type Request } from "express";
import { z } from "zod";
import type { Jour, Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { coopForWrite, coopScope, HttpError, requireAuth, requireRole } from "../auth.js";
import { ah, dayKey, parseDay } from "../util.js";
import { jourOf } from "./planning.js";
import { createParse, deleteParse, findAllParse, isParseAuthConfigured, updateParse, type ParseObject } from "../parse.js";

export const planningV2Router = Router();
planningV2Router.use(requireAuth);
planningV2Router.use((_req, res, next) => {
  if (!isParseAuthConfigured()) return res.status(503).json({ error: "Parse Server n'est pas configuré pour le planning." });
  next();
});

const JOURS = ["LUN", "MAR", "MER", "JEU", "VEN", "SAM", "DIM"] as const;
const HEURE = /^([01]\d|2[0-3]):[0-5]\d$/;
const PARSE_VEHICLE_MODEL = "CppModeleVehicule";
const PARSE_TRANSPORT_TYPE = "CppTypeTransport";
const PARSE_PLANNING_MODEL = "CppModelePlanning";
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

function parseId(value: unknown) {
  return value && typeof value === "object" ? String((value as { objectId?: unknown }).objectId ?? "") : String(value ?? "");
}

async function parsePlanningDto(model: ParseVehicleModel) {
  const routes = Array.isArray(model.routes) ? model.routes : [];
  const [lines, vehicleModels, cities] = await Promise.all([
    findAllParse<ParseVehicleModel>("CppLigneTaxibrousse"),
    findAllParse<ParseVehicleModel>(PARSE_VEHICLE_MODEL),
    findAllParse<ParseVehicleModel>("CppVille"),
  ]);
  const lineById = new Map(lines.flatMap((line) => [[line.objectId, line], [String(line.prismaId ?? ""), line]] as [string, ParseVehicleModel][]));
  const modelById = new Map(vehicleModels.map((vehicleModel) => [vehicleModel.objectId, vehicleModel]));
  const cityById = new Map(cities.flatMap((city) => [[city.objectId, city], [String(city.prismaId ?? ""), city]] as [string, ParseVehicleModel][]));
  return {
    id: model.objectId,
    nom: String(model.nom ?? model.name ?? ""),
    description: model.description ?? null,
    actif: model.actif !== false,
    updatedAt: model.updatedAt ?? model.createdAt,
    departsParSemaine: routes.reduce((sum: number, route: any) => sum + Object.values(route.grille ?? {}).reduce((n: number, hours: any) => n + (Array.isArray(hours) ? hours.length : 0), 0), 0),
    placesParSemaine: routes.reduce((sum: number, route: any) => sum + Object.values(route.grille ?? {}).reduce((n: number, hours: any) => n + (Array.isArray(hours) ? hours.length : 0), 0) * Number(modelById.get(parseId(route.vehicleModelId))?.capacite ?? 0), 0),
    routes: routes.map((route: any, index: number) => {
      const line = lineById.get(parseId(route.ligneId));
      const vehicleModel = modelById.get(parseId(route.vehicleModelId));
      const originId = parseId(line?.villeDepart ?? line?.origine ?? line?.villeDepartId ?? line?.origineId);
      const destinationId = parseId(line?.villeArrivee ?? line?.destination ?? line?.villeArriveeId ?? line?.destinationId);
      const origin = cityById.get(originId);
      const destination = cityById.get(destinationId);
      return {
        id: String(route.id ?? `${model.objectId}-route-${index}`),
        ligne: {
          id: parseId(route.ligneId),
          distanceKm: Number(line?.distanceKm ?? 0),
          color: line?.couleur ?? line?.color ?? null,
          origine: { id: originId, name: String(line?.villeDepartNom ?? origin?.name ?? origin?.nom ?? ""), code: String(origin?.code ?? "") },
          destination: { id: destinationId, name: String(line?.villeArriveeNom ?? destination?.name ?? destination?.nom ?? ""), code: String(destination?.code ?? "") },
        },
        vehicleModel: vehicleModel ? {
          id: vehicleModel.objectId,
          name: String(vehicleModel.name ?? vehicleModel.nom ?? ""),
          capacite: Number(vehicleModel.capacite ?? 0),
          rangees: Number(vehicleModel.rangees ?? 0),
          placesParRangee: Array.isArray(vehicleModel.placesParRangee) ? vehicleModel.placesParRangee : [],
          avant: vehicleModel.avant ?? null,
          placesPremium: Array.isArray(vehicleModel.placesPremium) ? vehicleModel.placesPremium : [],
        } : { id: parseId(route.vehicleModelId), name: "", capacite: 0, rangees: 0, placesParRangee: [], avant: null, placesPremium: [] },
        grille: Object.fromEntries(JOURS.map((jour) => [jour, Array.isArray(route.grille?.[jour]) ? route.grille[jour] : []])),
      };
    }),
  };
}

async function assertParsePlanningRefs(req: Request, input: ModelInput) {
  const cooperativeId = req.user?.cooperativeId ?? "";
  const [lines, models] = await Promise.all([
    findAllParse<ParseVehicleModel>("CppLigneTaxibrousse"),
    findAllParse<ParseVehicleModel>(PARSE_VEHICLE_MODEL),
  ]);
  const lineIds = new Set(lines.filter((line) => !cooperativeId || parseId(line.cooperativeId ?? line.cooperative) === cooperativeId).map((line) => line.objectId));
  if (input.routes.some((route) => !lineIds.has(route.ligneId))) throw new HttpError(400, "Une des destinations n'appartient pas à la coopérative.");
  const modelIds = new Set(models.map((model) => model.objectId));
  if (input.routes.some((route) => !modelIds.has(route.vehicleModelId))) throw new HttpError(400, "Modèle de véhicule introuvable.");
}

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
    if (isParseAuthConfigured()) {
      const rows = await findAllParse<ParseVehicleModel>(PARSE_PLANNING_MODEL);
      const visible = req.user?.role === "ADMIN" ? rows : rows.filter((row) => parseId(row.cooperativeId ?? row.cooperative) === req.user?.cooperativeId);
      return res.json(await Promise.all(visible.sort((a, b) => String(a.nom ?? "").localeCompare(String(b.nom ?? ""))).map(parsePlanningDto)));
    }
    const rows = await prisma.planningModel.findMany({ where: coopScope(req), include: modelInclude, orderBy: [{ actif: "desc" }, { nom: "asc" }] });
    res.json(rows.map(toDto));
  }),
);

planningV2Router.get(
  "/planning-models/:id",
  ah(async (req, res) => {
    if (isParseAuthConfigured()) {
      const row = (await findAllParse<ParseVehicleModel>(PARSE_PLANNING_MODEL, { objectId: String(req.params.id) }))[0];
      if (!row || (req.user?.role !== "ADMIN" && parseId(row.cooperativeId ?? row.cooperative) !== req.user?.cooperativeId)) throw new HttpError(404, "Modèle de planning introuvable.");
      return res.json(await parsePlanningDto(row));
    }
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
    if (isParseAuthConfigured()) {
      await assertParsePlanningRefs(req, input);
      const cooperativeId = req.user?.cooperativeId ?? input.cooperativeId;
      if (!cooperativeId) throw new HttpError(400, "Coopérative introuvable.");
      const created = await createParse<ParseVehicleModel>(PARSE_PLANNING_MODEL, { cooperativeId, nom: input.nom, description: input.description ?? null, actif: input.actif, routes: input.routes.map((route, index) => ({ id: `${Date.now()}-${index}`, ligneId: route.ligneId, vehicleModelId: route.vehicleModelId, grille: route.grille })) });
      return res.status(201).json(await parsePlanningDto(created));
    }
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
    if (isParseAuthConfigured()) {
      const existing = (await findAllParse<ParseVehicleModel>(PARSE_PLANNING_MODEL, { objectId: String(req.params.id) }))[0];
      if (!existing || (req.user?.role !== "ADMIN" && parseId(existing.cooperativeId ?? existing.cooperative) !== req.user?.cooperativeId)) throw new HttpError(404, "Modèle de planning introuvable.");
      const input = modelSchema.parse(req.body);
      await assertParsePlanningRefs(req, input);
      const updated = await updateParse<ParseVehicleModel>(PARSE_PLANNING_MODEL, existing.objectId, { nom: input.nom, description: input.description ?? null, actif: input.actif, routes: input.routes.map((route, index) => ({ id: `${Date.now()}-${index}`, ligneId: route.ligneId, vehicleModelId: route.vehicleModelId, grille: route.grille })) });
      return res.json(await parsePlanningDto(updated));
    }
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
    if (isParseAuthConfigured()) {
      const existing = (await findAllParse<ParseVehicleModel>(PARSE_PLANNING_MODEL, { objectId: String(req.params.id) }))[0];
      if (!existing || (req.user?.role !== "ADMIN" && parseId(existing.cooperativeId ?? existing.cooperative) !== req.user?.cooperativeId)) throw new HttpError(404, "Modèle de planning introuvable.");
      await deleteParse(PARSE_PLANNING_MODEL, existing.objectId);
      return res.json({ ok: true });
    }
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
    if (isParseAuthConfigured()) {
      const model = (await findAllParse<ParseVehicleModel>(PARSE_PLANNING_MODEL, { objectId: String(req.params.id) }))[0];
      if (!model || (req.user?.role !== "ADMIN" && parseId(model.cooperativeId ?? model.cooperative) !== req.user?.cooperativeId)) throw new HttpError(404, "Modèle de planning introuvable.");
      if (model.actif === false) throw new HttpError(409, "Ce modèle est inactif : activez-le avant de l'appliquer.");
      const dto = await parsePlanningDto(model);
      const start = parseDay(`${month}-01`);
      const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0));
      const existingRows = await findAllParse<ParseVehicleModel>("CppPlanningDeparture");
      const dateValue = (value: unknown) => value && typeof value === "object" ? String((value as { iso?: unknown }).iso ?? "") : String(value ?? "");
      const ligneIds = dto.routes.map((route) => route.ligne.id);
      const existing = existingRows.filter((row) => parseId(row.cooperativeId ?? row.cooperative) === parseId(model.cooperativeId ?? model.cooperative) && ligneIds.includes(String(row.ligneId ?? "")) && dateValue(row.date) >= start.toISOString() && dateValue(row.date) <= end.toISOString());
      const taken = new Set(existing.filter((row) => row.statut !== "ANNULE").map((row) => `${row.ligneId}|${dateValue(row.date).slice(0, 10)}|${row.heure}`));
      const maxSlot = new Map<string, number>();
      for (const row of existing) {
        const key = `${row.ligneId}|${dateValue(row.date).slice(0, 10)}`;
        maxSlot.set(key, Math.max(maxSlot.get(key) ?? 0, Number(row.slot ?? 0)));
      }
      const fleetRows = await findAllParse<ParseVehicleModel>("CppTransportVehicule");
      const fleet = new Map<string, number>();
      for (const vehicle of fleetRows) {
        const modelId = parseId(vehicle.modele ?? vehicle.modeleId);
        const status = String(vehicle.status ?? vehicle.statut ?? "").toUpperCase();
        if (modelId && ["DISPONIBLE", "EN_SERVICE", "ACTIF"].includes(status)) fleet.set(modelId, (fleet.get(modelId) ?? 0) + 1);
      }
      const toCreate: Record<string, unknown>[] = [];
      const parDestination = dto.routes.map((route) => ({ ligne: `${route.ligne.origine.name} → ${route.ligne.destination.name}`, vehicleModel: route.vehicleModel.name, aCreer: 0, dejaPlanifies: 0, places: 0 }));
      const alertes: { date: string; vehicleModel: string; besoin: number; enEtat: number }[] = [];
      for (let i = 0; i < end.getUTCDate(); i++) {
        const date = new Date(start.getTime() + i * 86400000);
        const keyDate = dayKey(date);
        const jour = jourOf(date);
        const besoin = new Map<string, number>();
        dto.routes.forEach((route, index) => {
          for (const heure of route.grille[jour]) {
            besoin.set(route.vehicleModel.id, (besoin.get(route.vehicleModel.id) ?? 0) + 1);
            if (taken.has(`${route.ligne.id}|${keyDate}|${heure}`)) { parDestination[index].dejaPlanifies++; continue; }
            const slotKey = `${route.ligne.id}|${keyDate}`;
            const slot = (maxSlot.get(slotKey) ?? 0) + 1;
            maxSlot.set(slotKey, slot);
            parDestination[index].aCreer++;
            parDestination[index].places += route.vehicleModel.capacite;
            toCreate.push({ cooperativeId: parseId(model.cooperativeId ?? model.cooperative), ligneId: route.ligne.id, date, heure, slot, planningModelId: model.objectId, statut: "PREVU" });
          }
        });
        for (const [modelId, count] of besoin) {
          const enEtat = fleet.get(modelId) ?? 0;
          if (count > enEtat) alertes.push({ date: keyDate, vehicleModel: dto.routes.find((route) => route.vehicleModel.id === modelId)?.vehicleModel.name ?? "", besoin: count, enEtat });
        }
      }
      const summary = { modele: dto.nom, month, aCreer: toCreate.length, dejaPlanifies: parDestination.reduce((sum, item) => sum + item.dejaPlanifies, 0), placesOffertes: parDestination.reduce((sum, item) => sum + item.places, 0), parDestination, alertes };
      if (!confirm) return res.json({ ...summary, confirme: false });
      for (const departure of toCreate) await createParse("CppPlanningDeparture", departure);
      return res.status(201).json({ ...summary, crees: toCreate.length, confirme: true });
    }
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
