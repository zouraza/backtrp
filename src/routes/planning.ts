import { indisposBloquantes, instant, motifIndispo } from "./equipes.js";
import { Router } from "express";
import { z } from "zod";
import type { Jour, Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { coopForWrite, coopScope, HttpError, requireAuth, requireRole } from "../auth.js";
import { ah, dayKey, parseDay } from "../util.js";
import { docState } from "./vehicules.js";
import { activiteParam, filtreDepartsActivite } from "../activites.js";
import { findAllParse, isParseAuthConfigured, updateParse, type ParseObject } from "../parse.js";

export const planningRouter = Router();
planningRouter.use(requireAuth);

const JOURS: Jour[] = ["DIM", "LUN", "MAR", "MER", "JEU", "VEN", "SAM"]; // index = getUTCDay()
const WEEKEND: Jour[] = ["SAM", "DIM"];
const MAX_RANGE_DAYS = 92;

export const jourOf = (d: Date): Jour => JOURS[d.getUTCDay()];
export const isWeekend = (d: Date) => WEEKEND.includes(jourOf(d));

/* ------------------------------------------------------------------ */
/* Modèles d'itinéraire                                                */
/* ------------------------------------------------------------------ */

const templateInclude = {
  ligne: { include: { origine: true, destination: true } },
  modele: { select: { id: true, name: true, capacite: true } },
} satisfies Prisma.ItineraryTemplateInclude;

const templateSchema = z
  .object({
    cooperativeId: z.string().optional(),
    ligneId: z.string().min(1, "La ligne est obligatoire."),
    modeleId: z.string().nullable().optional(),
    heure: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Heure au format HH:MM.")
      .nullable()
      .optional()
      .or(z.literal("").transform(() => null)),
    quotaSemaine: z.coerce.number().int().min(0).max(50),
    quotaWeekend: z.coerce.number().int().min(0).max(50).default(0),
    jours: z.array(z.enum(["LUN", "MAR", "MER", "JEU", "VEN", "SAM", "DIM"])).min(1, "Choisissez au moins un jour de départ."),
  })
  // Défaut n°4 de l'existant : quota week-end sur un modèle qui ne roule pas le week-end
  .refine((t) => t.quotaWeekend === 0 || t.jours.some((j) => WEEKEND.includes(j)), {
    message: "Quota week-end > 0 : cochez samedi ou dimanche.",
    path: ["quotaWeekend"],
  })
  .refine((t) => t.quotaSemaine > 0 || t.quotaWeekend > 0, { message: "Indiquez au moins un départ (semaine ou week-end).", path: ["quotaSemaine"] })
  .refine((t) => t.quotaSemaine === 0 || t.jours.some((j) => !WEEKEND.includes(j)), {
    message: "Quota semaine > 0 : cochez au moins un jour de semaine.",
    path: ["quotaSemaine"],
  });

async function assertLigne(cooperativeId: string, ligneId: string) {
  const l = await prisma.ligne.findFirst({ where: { id: ligneId, cooperativeId } });
  if (!l) throw new HttpError(400, "Cette ligne n'appartient pas à la coopérative.");
}

planningRouter.get(
  "/templates",
  ah(async (req, res) => {
    res.json(
      await prisma.itineraryTemplate.findMany({
        where: coopScope(req),
        include: templateInclude,
        orderBy: { ligne: { destination: { name: "asc" } } },
      }),
    );
  }),
);

planningRouter.post(
  "/templates",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const { cooperativeId: bodyCoop, ...data } = templateSchema.parse(req.body);
    const cooperativeId = coopForWrite(req, bodyCoop);
    await assertLigne(cooperativeId, data.ligneId);
    const exists = await prisma.itineraryTemplate.findUnique({ where: { cooperativeId_ligneId: { cooperativeId, ligneId: data.ligneId } } });
    if (exists) throw new HttpError(409, "Un modèle existe déjà pour cette ligne : modifiez-le.");
    res.status(201).json(await prisma.itineraryTemplate.create({ data: { ...data, cooperativeId }, include: templateInclude }));
  }),
);

planningRouter.put(
  "/templates/:id",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const existing = await prisma.itineraryTemplate.findFirst({ where: { id: String(req.params.id), ...coopScope(req) } });
    if (!existing) throw new HttpError(404, "Modèle introuvable.");
    const { cooperativeId: _ignored, ...data } = templateSchema.parse(req.body);
    await assertLigne(existing.cooperativeId, data.ligneId);
    res.json(await prisma.itineraryTemplate.update({ where: { id: existing.id }, data, include: templateInclude }));
  }),
);

planningRouter.delete(
  "/templates/:id",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const existing = await prisma.itineraryTemplate.findFirst({ where: { id: String(req.params.id), ...coopScope(req) } });
    if (!existing) throw new HttpError(404, "Modèle introuvable.");
    await prisma.itineraryTemplate.delete({ where: { id: existing.id } }); // départs déjà générés conservés (templateId → null)
    res.json({ ok: true });
  }),
);

/* ------------------------------------------------------------------ */
/* Génération : aperçu puis confirmation (défaut n°5)                   */
/* ------------------------------------------------------------------ */

const generateSchema = z.object({
  templateIds: z.array(z.string()).min(1, "Sélectionnez au moins un modèle."),
  dateDebut: z.string(),
  dateFin: z.string(),
  confirm: z.boolean().default(false),
});

planningRouter.post(
  "/generate",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const body = generateSchema.parse(req.body);
    const start = parseDay(body.dateDebut);
    const end = parseDay(body.dateFin);
    if (end < start) throw new HttpError(400, "La date de fin précède la date de début.");
    const nbDays = Math.round((end.getTime() - start.getTime()) / 86400000) + 1;
    if (nbDays > MAX_RANGE_DAYS) throw new HttpError(400, `Période limitée à ${MAX_RANGE_DAYS} jours.`);

    const templates = await prisma.itineraryTemplate.findMany({
      where: { id: { in: body.templateIds }, ...coopScope(req) },
      include: templateInclude,
    });
    if (templates.length !== body.templateIds.length) throw new HttpError(404, "Modèle introuvable.");

    const existing = await prisma.planningDeparture.findMany({
      where: { ligneId: { in: templates.map((t) => t.ligneId) }, date: { gte: start, lte: end } },
      select: { cooperativeId: true, ligneId: true, date: true, slot: true },
    });
    const taken = new Set(existing.map((e) => `${e.cooperativeId}|${e.ligneId}|${dayKey(e.date)}|${e.slot}`));

    const toCreate: Prisma.PlanningDepartureCreateManyInput[] = [];
    const parTemplate = templates.map((t) => ({
      templateId: t.id,
      ligne: `${t.ligne.origine.name} → ${t.ligne.destination.name}`,
      aCreer: 0,
      dejaPlanifies: 0,
    }));

    for (let i = 0; i < nbDays; i++) {
      const d = new Date(start.getTime() + i * 86400000);
      templates.forEach((t, ti) => {
        if (!t.jours.includes(jourOf(d))) return;
        const quota = isWeekend(d) ? t.quotaWeekend : t.quotaSemaine;
        for (let slot = 1; slot <= quota; slot++) {
          if (taken.has(`${t.cooperativeId}|${t.ligneId}|${dayKey(d)}|${slot}`)) {
            parTemplate[ti].dejaPlanifies++;
            continue;
          }
          parTemplate[ti].aCreer++;
          toCreate.push({ cooperativeId: t.cooperativeId, templateId: t.id, ligneId: t.ligneId, date: d, heure: t.heure, slot });
        }
      });
    }

    const summary = {
      periode: { debut: body.dateDebut, fin: body.dateFin, jours: nbDays },
      aCreer: toCreate.length,
      dejaPlanifies: parTemplate.reduce((s, p) => s + p.dejaPlanifies, 0),
      parTemplate,
    };

    if (!body.confirm) return res.json({ ...summary, confirme: false });
    const { count } = await prisma.planningDeparture.createMany({ data: toCreate, skipDuplicates: true });
    res.status(201).json({ ...summary, crees: count, confirme: true });
  }),
);

/* ------------------------------------------------------------------ */
/* Calendrier mensuel                                                   */
/* ------------------------------------------------------------------ */

planningRouter.get(
  "/month",
  ah(async (req, res) => {
    const month = String(req.query.month ?? "");
    if (!/^\d{4}-\d{2}$/.test(month)) throw new HttpError(400, "Paramètre month attendu au format AAAA-MM.");
    const start = parseDay(`${month}-01`);
    const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0));
    const ligneId = typeof req.query.ligneId === "string" && req.query.ligneId ? req.query.ligneId : undefined;
    const activite = activiteParam(req.query.activite);
    if (isParseAuthConfigured()) {
      type ParseDeparture = ParseObject & Record<string, any>;
      const idOf = (value: unknown) => value && typeof value === "object" ? String((value as { objectId?: unknown }).objectId ?? "") : String(value ?? "");
      const isoDate = (value: unknown) => value && typeof value === "object" ? String((value as { iso?: unknown }).iso ?? "") : String(value ?? "");
      const cooperativeId = req.user?.cooperativeId ?? "";
      const departures = await findAllParse<ParseDeparture>("CppPlanningDeparture");
      const rows = departures.filter((row) => idOf(row.cooperativeId ?? row.cooperative) === cooperativeId && row.statut !== "ANNULE" && (!ligneId || idOf(row.ligneId) === ligneId) && isoDate(row.date) >= start.toISOString() && isoDate(row.date) <= end.toISOString());
      const days: Record<string, { prevus: number; affectes: number; lignes: Record<string, number> }> = {};
      const vehicles = new Set<string>();
      for (const row of rows) {
        const key = isoDate(row.date).slice(0, 10);
        days[key] ??= { prevus: 0, affectes: 0, lignes: {} };
        days[key].prevus += 1;
        if (row.vehiculeId) { days[key].affectes += 1; vehicles.add(idOf(row.vehiculeId)); }
        const lineId = idOf(row.ligneId);
        days[key].lignes[lineId] = (days[key].lignes[lineId] ?? 0) + 1;
      }
      const fleetRows = await findAllParse<ParseDeparture>("CppTransportVehicule");
      const flotte = fleetRows.filter((vehicle) => idOf(vehicle.cooperative ?? vehicle.cooperativeId) === cooperativeId && String(vehicle.status ?? vehicle.statut ?? "").toUpperCase() !== "HORS_SERVICE").length;
      return res.json({ month, totals: { departs: rows.length, affectes: rows.filter((row) => row.vehiculeId).length, vehiculesUtilises: vehicles.size, flotte, destinations: new Set(rows.map((row) => idOf(row.ligneId))).size }, days });
    }
    const where: Prisma.PlanningDepartureWhereInput = {
      ...coopScope(req),
      date: { gte: start, lte: end },
      statut: { not: "ANNULE" },
      ...(ligneId ? { ligneId } : {}),
      ...(activite ? await filtreDepartsActivite(activite, coopScope(req).cooperativeId) : {}),
    };

    const [groups, vehiculesDistinct, flotte] = await Promise.all([
      prisma.planningDeparture.groupBy({
        by: ["date", "ligneId"],
        where,
        _count: { _all: true, vehiculeId: true },
      }),
      prisma.planningDeparture.findMany({ where: { ...where, vehiculeId: { not: null } }, distinct: ["vehiculeId"], select: { vehiculeId: true } }),
      prisma.vehicule.count({ where: { ...coopScope(req), statut: { not: "HORS_SERVICE" } } }),
    ]);

    const days: Record<string, { prevus: number; affectes: number; lignes: Record<string, number> }> = {};
    for (const g of groups) {
      const k = dayKey(g.date);
      days[k] ??= { prevus: 0, affectes: 0, lignes: {} };
      days[k].prevus += g._count._all;
      days[k].affectes += g._count.vehiculeId;
      days[k].lignes[g.ligneId] = g._count._all;
    }
    const totals = {
      departs: groups.reduce((s, g) => s + g._count._all, 0),
      affectes: groups.reduce((s, g) => s + g._count.vehiculeId, 0),
      vehiculesUtilises: vehiculesDistinct.length,
      flotte,
      destinations: new Set(groups.map((g) => g.ligneId)).size,
    };
    res.json({ month, totals, days });
  }),
);

/* ------------------------------------------------------------------ */
/* Journée : départs + ressources disponibles                           */
/* ------------------------------------------------------------------ */

const departureInclude = {
  ligne: { include: { origine: true, destination: true } },
  vehicule: { select: { id: true, numero: true, placeMax: true } },
  chauffeur: { select: { id: true, nom: true, prenom: true } },
  template: { select: { modele: { select: { capacite: true } } } },
  planningModel: { select: { routes: { select: { ligneId: true, vehicleModel: { select: { capacite: true } } } } } },
  manifeste: { select: { id: true, numero: true } },
  _count: { select: { places: true } },
} satisfies Prisma.PlanningDepartureInclude;

type DepRow = Prisma.PlanningDepartureGetPayload<{ include: typeof departureInclude }>;
/** Capacité (véhicule affecté, sinon modèle prévu) et places réservées. */
function avecRemplissage({ template, planningModel, _count, ...d }: DepRow) {
  const capacite = d.vehicule?.placeMax ?? planningModel?.routes.find((r) => r.ligneId === d.ligneId)?.vehicleModel.capacite ?? template?.modele?.capacite ?? null;
  return { ...d, capacite, reserves: _count.places, taux: capacite ? Math.round((_count.places / capacite) * 100) : null };
}

planningRouter.get(
  "/day",
  ah(async (req, res) => {
    const date = parseDay(String(req.query.date ?? ""));
    const activite = activiteParam(req.query.activite);
    if (isParseAuthConfigured()) {
      type ParseRow = ParseObject & Record<string, any>;
      const idOf = (value: unknown) => value && typeof value === "object" ? String((value as { objectId?: unknown }).objectId ?? "") : String(value ?? "");
      const isoDate = (value: unknown) => value && typeof value === "object" ? String((value as { iso?: unknown }).iso ?? "") : String(value ?? "");
      const cooperativeId = req.user?.cooperativeId ?? "";
      const [departures, lines, cities, vehicles, chauffeurs] = await Promise.all([
        findAllParse<ParseRow>("CppPlanningDeparture"),
        findAllParse<ParseRow>("CppLigneTaxibrousse"),
        findAllParse<ParseRow>("CppVille"),
        findAllParse<ParseRow>("CppTransportVehicule"),
        findAllParse<ParseRow>("CppChauffeur"),
      ]);
      const cityById = new Map(cities.flatMap((city) => [[city.objectId, city], [String(city.prismaId ?? ""), city]] as [string, ParseRow][]));
      const lineById = new Map(lines.flatMap((line) => [[line.objectId, line], [String(line.prismaId ?? ""), line]] as [string, ParseRow][]));
      const vehicleById = new Map(vehicles.map((vehicle) => [vehicle.objectId, vehicle]));
      const chauffeurById = new Map(chauffeurs.map((chauffeur) => [chauffeur.objectId, chauffeur]));
      const result = departures
        .filter((row) => idOf(row.cooperativeId ?? row.cooperative) === cooperativeId && row.statut !== "ANNULE" && isoDate(row.date).slice(0, 10) === String(req.query.date))
        .sort((a, b) => String(a.heure ?? "").localeCompare(String(b.heure ?? "")))
        .map((row) => {
          const line = lineById.get(idOf(row.ligneId));
          const originId = idOf(line?.villeDepart ?? line?.origine ?? line?.villeDepartId ?? line?.origineId);
          const destinationId = idOf(line?.villeArrivee ?? line?.destination ?? line?.villeArriveeId ?? line?.destinationId);
          const origin = cityById.get(originId);
          const destination = cityById.get(destinationId);
          const vehicle = vehicleById.get(idOf(row.vehiculeId));
          const chauffeur = chauffeurById.get(idOf(row.chauffeurId));
          return {
            id: row.objectId,
            date: isoDate(row.date),
            heure: row.heure ?? null,
            slot: Number(row.slot ?? 1),
            statut: row.statut ?? "PREVU",
            ligne: { id: idOf(row.ligneId), distanceKm: Number(line?.distanceKm ?? 0), color: line?.couleur ?? line?.color ?? null, origine: { id: originId, name: String(line?.villeDepartNom ?? origin?.name ?? origin?.nom ?? ""), code: String(origin?.code ?? "") }, destination: { id: destinationId, name: String(line?.villeArriveeNom ?? destination?.name ?? destination?.nom ?? ""), code: String(destination?.code ?? "") } },
            vehicule: vehicle ? { id: vehicle.objectId, numero: String(vehicle.numero ?? ""), placeMax: Number(vehicle.placeMax ?? 0) } : null,
            chauffeur: chauffeur ? { id: chauffeur.objectId, nom: String(chauffeur.nom ?? ""), prenom: chauffeur.prenom ?? null } : null,
            capacite: vehicle ? Number(vehicle.placeMax ?? 0) : null,
            reserves: 0,
            taux: null,
            manifeste: null,
          };
        });
      return res.json(result);
    }
    const departures = await prisma.planningDeparture.findMany({
      where: { ...coopScope(req), date, ...(activite ? await filtreDepartsActivite(activite, coopScope(req).cooperativeId) : {}) },
      include: departureInclude,
      orderBy: [{ heure: { sort: "asc", nulls: "last" } }, { ligne: { destination: { name: "asc" } } }, { slot: "asc" }],
    });
    res.json(departures.map(avecRemplissage));
  }),
);

/** Véhicules et chauffeurs affectables à une date (pas hors service, papiers valides, pas déjà pris ce jour-là). */
planningRouter.get(
  "/available",
  ah(async (req, res) => {
    const date = parseDay(String(req.query.date ?? ""));
    if (isParseAuthConfigured()) {
      type ParseRow = ParseObject & Record<string, any>;
      const idOf = (value: unknown) => value && typeof value === "object" ? String((value as { objectId?: unknown }).objectId ?? "") : String(value ?? "");
      const isoDate = (value: unknown) => value && typeof value === "object" ? String((value as { iso?: unknown }).iso ?? "") : String(value ?? "");
      const cooperativeId = req.user?.cooperativeId ?? "";
      const [vehicles, chauffeurs, departures] = await Promise.all([
        findAllParse<ParseRow>("CppTransportVehicule"),
        findAllParse<ParseRow>("CppChauffeur"),
        findAllParse<ParseRow>("CppPlanningDeparture"),
      ]);
      const busy = departures.filter((row) => idOf(row.cooperativeId ?? row.cooperative) === cooperativeId && row.statut !== "ANNULE" && isoDate(row.date).slice(0, 10) === String(req.query.date));
      const busyV = new Map(busy.filter((row) => row.vehiculeId).map((row) => [idOf(row.vehiculeId), row.objectId]));
      const busyC = new Map(busy.filter((row) => row.chauffeurId).map((row) => [idOf(row.chauffeurId), row.objectId]));
      return res.json({
        vehicules: vehicles.filter((vehicle) => idOf(vehicle.cooperative ?? vehicle.cooperativeId) === cooperativeId).map((vehicle) => {
          const id = vehicle.objectId;
          const status = String(vehicle.status ?? vehicle.statut ?? "DISPONIBLE").toUpperCase();
          const departureId = busyV.get(id) ?? null;
          const motif = status === "HORS_SERVICE" ? "Hors service" : status === "MAINTENANCE" ? "En maintenance" : departureId ? "Déjà affecté ce jour" : null;
          return { id, numero: String(vehicle.numero ?? ""), placeMax: Number(vehicle.placeMax ?? 0), statut: status, disponible: !motif, motif, departureId };
        }),
        chauffeurs: chauffeurs.filter((chauffeur) => idOf(chauffeur.cooperative ?? chauffeur.cooperativeId) === cooperativeId && String(chauffeur.statut ?? "ACTIF").toUpperCase() !== "INACTIF").map((chauffeur) => {
          const departureId = busyC.get(chauffeur.objectId) ?? null;
          return { id: chauffeur.objectId, nom: String(chauffeur.nom ?? ""), prenom: chauffeur.prenom ?? null, disponible: !departureId, motif: departureId ? "Déjà affecté ce jour" : null, departureId };
        }),
      });
    }
    const scope = coopScope(req);
    const [vehicules, chauffeurs, busy] = await Promise.all([
      prisma.vehicule.findMany({ where: { ...scope }, include: { documents: true }, orderBy: { numero: "asc" } }),
      prisma.chauffeur.findMany({ where: { ...scope, statut: "ACTIF" }, orderBy: [{ nom: "asc" }] }),
      prisma.planningDeparture.findMany({
        where: { ...scope, date, statut: { not: "ANNULE" } },
        select: { id: true, vehiculeId: true, chauffeurId: true },
      }),
    ]);
    const jour = date.toISOString().slice(0, 10);
    const agenda = await prisma.membreAgenda.findMany({
      where: { titulaireType: { in: ["VEHICULE", "CHAUFFEUR"] }, debut: { lt: instant(jour, "23:59") }, fin: { gt: instant(jour, "00:00") }, OR: [{ type: "INDISPONIBILITE", typeIndispo: { is: null } }, { type: "RENDEZ_VOUS" }, { typeIndispo: { bloquant: true } }] },
      include: { typeIndispo: { select: { libelle: true } } },
    });
    const indispo = new Map(agenda.map((a) => [`${a.titulaireType}:${a.titulaireId}`, motifIndispo(a)]));
    const busyV = new Map(busy.filter((b) => b.vehiculeId).map((b) => [b.vehiculeId!, b.id]));
    const busyC = new Map(busy.filter((b) => b.chauffeurId).map((b) => [b.chauffeurId!, b.id]));
    res.json({
      vehicules: vehicules.map((v) => {
        const motif = vehiculeBlocage(v, date) ?? (indispo.has(`VEHICULE:${v.id}`) ? `Indisponible : ${indispo.get(`VEHICULE:${v.id}`)}` : null);
        return { id: v.id, numero: v.numero, placeMax: v.placeMax, statut: v.statut, disponible: !motif && !busyV.has(v.id), motif: motif ?? (busyV.has(v.id) ? "Déjà affecté ce jour" : null), departureId: busyV.get(v.id) ?? null };
      }),
      chauffeurs: chauffeurs.map((c) => ({ id: c.id, nom: c.nom, prenom: c.prenom, disponible: !busyC.has(c.id) && !indispo.has(`CHAUFFEUR:${c.id}`), motif: indispo.get(`CHAUFFEUR:${c.id}`) ?? null, departureId: busyC.get(c.id) ?? null })),
    });
  }),
);

/** Période occupée par un départ : 4 h à partir de son heure, sinon la journée entière. */
function fenetre(date: Date, heure: string | null | undefined): [Date, Date] {
  const j = date.toISOString().slice(0, 10);
  if (!heure) return [instant(j, "00:00"), instant(j, "23:59")];
  const d = instant(j, heure);
  return [d, new Date(d.getTime() + 4 * 3600000)];
}

export function vehiculeBlocage(v: { statut: string; documents: { type: string; dateValidite: Date }[] }, date: Date): string | null {
  if (v.statut === "HORS_SERVICE") return "Hors service";
  if (v.statut === "MAINTENANCE") return "En maintenance";
  for (const type of ["ASSURANCE", "LICENCE", "CARTE_GRISE", "VISITE_TECHNIQUE"]) {
    const d = v.documents.find((x) => x.type === type);
    const st = docState(d?.dateValidite, date);
    if (st === "EXPIRE") return `${type.replace("_", " ").toLowerCase()} expirée`;
    if (st === "MANQUANT") return `${type.replace("_", " ").toLowerCase()} manquante`;
  }
  return null;
}

const assignSchema = z.object({
  vehiculeId: z.string().nullable().optional(),
  chauffeurId: z.string().nullable().optional(),
  heure: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Heure au format HH:MM.").nullable().optional().or(z.literal("").transform(() => null)),
  statut: z.enum(["PREVU", "AFFECTE", "PARTI", "ANNULE"]).optional(),
});

planningRouter.put(
  "/departures/:id",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    if (isParseAuthConfigured()) {
      type ParseRow = ParseObject & Record<string, any>;
      const idOf = (value: unknown) => value && typeof value === "object" ? String((value as { objectId?: unknown }).objectId ?? "") : String(value ?? "");
      const isoDate = (value: unknown) => value && typeof value === "object" ? String((value as { iso?: unknown }).iso ?? "") : String(value ?? "");
      const body = assignSchema.parse(req.body);
      const dep = (await findAllParse<ParseRow>("CppPlanningDeparture", { objectId: String(req.params.id) }))[0];
      const cooperativeId = req.user?.cooperativeId ?? "";
      if (!dep || idOf(dep.cooperativeId ?? dep.cooperative) !== cooperativeId) throw new HttpError(404, "Départ introuvable.");
      const [vehicles, chauffeurs, departures] = await Promise.all([
        findAllParse<ParseRow>("CppTransportVehicule"),
        findAllParse<ParseRow>("CppChauffeur"),
        findAllParse<ParseRow>("CppPlanningDeparture"),
      ]);
      if (body.vehiculeId) {
        const vehicle = vehicles.find((item) => item.objectId === body.vehiculeId && idOf(item.cooperative ?? item.cooperativeId) === cooperativeId);
        if (!vehicle) throw new HttpError(400, "Véhicule introuvable dans la coopérative.");
        const status = String(vehicle.status ?? vehicle.statut ?? "").toUpperCase();
        if (["HORS_SERVICE", "MAINTENANCE"].includes(status)) throw new HttpError(409, `${vehicle.numero ?? "Ce véhicule"} ne peut pas partir : ${status.toLowerCase()}.`);
        if (departures.some((item) => item.objectId !== dep.objectId && idOf(item.cooperativeId ?? item.cooperative) === cooperativeId && idOf(item.vehiculeId) === body.vehiculeId && isoDate(item.date).slice(0, 10) === isoDate(dep.date).slice(0, 10) && item.statut !== "ANNULE")) throw new HttpError(409, `${vehicle.numero ?? "Ce véhicule"} est déjà affecté à un autre départ ce jour-là.`);
      }
      if (body.chauffeurId) {
        const chauffeur = chauffeurs.find((item) => item.objectId === body.chauffeurId && idOf(item.cooperative ?? item.cooperativeId) === cooperativeId && String(item.statut ?? "ACTIF").toUpperCase() !== "INACTIF");
        if (!chauffeur) throw new HttpError(400, "Chauffeur introuvable ou inactif.");
        if (departures.some((item) => item.objectId !== dep.objectId && idOf(item.cooperativeId ?? item.cooperative) === cooperativeId && idOf(item.chauffeurId) === body.chauffeurId && isoDate(item.date).slice(0, 10) === isoDate(dep.date).slice(0, 10) && item.statut !== "ANNULE")) throw new HttpError(409, `${chauffeur.nom ?? "Ce chauffeur"} conduit déjà un autre départ ce jour-là.`);
      }
      const data = { ...body, statut: body.statut ?? ((body.vehiculeId ?? dep.vehiculeId) ? "AFFECTE" : "PREVU") };
      const updated = await updateParse("CppPlanningDeparture", dep.objectId, data);
      return res.json({ ...updated, capacite: null, reserves: 0, taux: null, manifeste: null });
    }
    const dep = await prisma.planningDeparture.findFirst({ where: { id: String(req.params.id), ...coopScope(req) } });
    if (!dep) throw new HttpError(404, "Départ introuvable.");
    const body = assignSchema.parse(req.body);
    const data: Prisma.PlanningDepartureUncheckedUpdateInput = { ...body };

    if (body.vehiculeId) {
      const v = await prisma.vehicule.findFirst({ where: { id: body.vehiculeId, cooperativeId: dep.cooperativeId }, include: { documents: true } });
      if (!v) throw new HttpError(400, "Véhicule introuvable dans la coopérative.");
      const motif = vehiculeBlocage(v, dep.date);
      if (motif) throw new HttpError(409, `${v.numero} ne peut pas partir : ${motif}.`);
      const ind = await indisposBloquantes("VEHICULE", v.id, ...fenetre(dep.date, body.heure ?? dep.heure));
      if (ind.length) throw new HttpError(409, `${v.numero} est indisponible : ${motifIndispo(ind[0])}.`);
      const clash = await prisma.planningDeparture.findFirst({ where: { vehiculeId: v.id, date: dep.date, id: { not: dep.id }, statut: { not: "ANNULE" } } });
      if (clash) throw new HttpError(409, `${v.numero} est déjà affecté à un autre départ ce jour-là.`);
    }
    if (body.chauffeurId) {
      const c = await prisma.chauffeur.findFirst({ where: { id: body.chauffeurId, cooperativeId: dep.cooperativeId, statut: "ACTIF" } });
      if (!c) throw new HttpError(400, "Chauffeur introuvable ou inactif.");
      const ind = await indisposBloquantes("CHAUFFEUR", c.id, ...fenetre(dep.date, body.heure ?? dep.heure));
      if (ind.length) throw new HttpError(409, `${c.nom} est indisponible : ${motifIndispo(ind[0])}.`);
      const clash = await prisma.planningDeparture.findFirst({ where: { chauffeurId: c.id, date: dep.date, id: { not: dep.id }, statut: { not: "ANNULE" } } });
      if (clash) throw new HttpError(409, `${c.nom} conduit déjà un autre départ ce jour-là.`);
    }
    if (body.statut === undefined && dep.statut !== "PARTI" && dep.statut !== "ANNULE") {
      const vehiculeId = body.vehiculeId !== undefined ? body.vehiculeId : dep.vehiculeId;
      data.statut = vehiculeId ? "AFFECTE" : "PREVU";
    }
    res.json(avecRemplissage(await prisma.planningDeparture.update({ where: { id: dep.id }, data, include: departureInclude })));
  }),
);

const addSchema = z.object({
  cooperativeId: z.string().optional(),
  ligneId: z.string(),
  date: z.string(),
  heure: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional().or(z.literal("").transform(() => null)),
});

/** Ajout manuel d'un départ (hors modèle). */
planningRouter.post(
  "/departures",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const { cooperativeId: bodyCoop, ...b } = addSchema.parse(req.body);
    const cooperativeId = coopForWrite(req, bodyCoop);
    await assertLigne(cooperativeId, b.ligneId);
    const date = parseDay(b.date);
    const last = await prisma.planningDeparture.aggregate({ where: { cooperativeId, ligneId: b.ligneId, date }, _max: { slot: true } });
    const dep = await prisma.planningDeparture.create({
      data: { cooperativeId, ligneId: b.ligneId, date, heure: b.heure ?? null, slot: (last._max.slot ?? 0) + 1 },
      include: departureInclude,
    });
    res.status(201).json(avecRemplissage(dep));
  }),
);

planningRouter.delete(
  "/departures/:id",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const dep = await prisma.planningDeparture.findFirst({ where: { id: String(req.params.id), ...coopScope(req) } });
    if (!dep) throw new HttpError(404, "Départ introuvable.");
    if (dep.statut === "PARTI") throw new HttpError(409, "Ce départ a déjà eu lieu.");
    if (await prisma.reservation.count({ where: { departureId: dep.id } })) throw new HttpError(409, "Ce départ a des réservations : annulez-le (avec une raison) depuis « Gérer ».");
    await prisma.planningDeparture.delete({ where: { id: dep.id } });
    res.json({ ok: true });
  }),
);
