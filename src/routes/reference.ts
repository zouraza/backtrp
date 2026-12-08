import { Router } from "express";
import { prisma } from "../db.js";
import { coopScope, requireAuth } from "../auth.js";
import { ah } from "../util.js";
import { findAllParse, isParseAuthConfigured, type ParseObject } from "../parse.js";

/** Données de référence et lignes (lecture). */
export const referenceRouter = Router();
referenceRouter.use(requireAuth);

referenceRouter.get(
  "/cities",
  ah(async (_req, res) => {
    res.json(await prisma.city.findMany({ orderBy: { name: "asc" } }));
  }),
);

referenceRouter.get(
  "/vehicle-models",
  ah(async (_req, res) => {
    if (isParseAuthConfigured()) {
      type ParseModel = ParseObject & Record<string, any>;
      const models = await findAllParse<ParseModel>("CppModeleVehicule");
      return res.json(models
        .sort((a, b) => String(a.name ?? a.nom ?? "").localeCompare(String(b.name ?? b.nom ?? "")))
        .map((m) => ({ ...m, id: m.objectId, name: String(m.name ?? m.nom ?? "") })));
    }
    res.json(
      await prisma.vehicleModel.findMany({
        include: { transportType: { select: { name: true } } },
        orderBy: { name: "asc" },
      }),
    );
  }),
);

referenceRouter.get(
  "/lignes",
  ah(async (req, res) => {
    if (isParseAuthConfigured()) {
      type ParseLine = ParseObject & Record<string, any>;
      const pointerId = (value: unknown) => value && typeof value === "object" ? String((value as { objectId?: unknown }).objectId ?? "") : String(value ?? "");
      const cooperativeId = req.user?.cooperativeId ?? "";
      const rows = await findAllParse<ParseLine>("CppLigneTaxibrousse");
      const lines = rows.filter((line) => req.user?.role === "ADMIN" || pointerId(line.cooperativeId ?? line.cooperative) === cooperativeId);
      const cities = await findAllParse<ParseLine>("CppVille");
      const citiesById = new Map(cities.flatMap((city) => [[city.objectId, city], [String(city.prismaId ?? ""), city]] as [string, ParseLine][]));
      const city = (value: unknown, fallback?: unknown) => {
        const id = pointerId(value) || String(fallback ?? "");
        const row = citiesById.get(id);
        return { id: row?.objectId ?? id, name: String(row?.name ?? row?.nom ?? ""), code: String(row?.code ?? "") };
      };
      return res.json(lines.map((line) => ({
        id: line.objectId,
        distanceKm: Number(line.distanceKm ?? 0),
        color: line.couleur ?? line.color ?? null,
        origine: city(line.villeDepart ?? line.origine, line.villeDepartId ?? line.origineId),
        destination: city(line.villeArrivee ?? line.destination, line.villeArriveeId ?? line.destinationId),
      })));
    }
    res.json(
      await prisma.ligne.findMany({
        where: coopScope(req),
        include: {
          origine: true,
          destination: true,
          catalogProduct: { select: { id: true, name: true, code: true, price: true } },
        },
        orderBy: { destination: { name: "asc" } },
      }),
    );
  }),
);

referenceRouter.get(
  "/proprietaires",
  ah(async (req, res) => {
    res.json(
      await prisma.proprietaire.findMany({
        where: coopScope(req),
        select: {
          id: true,
          nom: true,
          email: true,
          telephone: true,
          cin: true,
          statut: true,
          _count: { select: { vehicules: true } },
        },
        orderBy: { nom: "asc" },
      }),
    );
  }),
);
