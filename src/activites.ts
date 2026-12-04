/**
 * Types d'activité (taxi-brousse, taxi-be, bus du personnel, navette…) : liste commune, activités actives
 * d'une coopérative (activées par souscription auprès de son entité de rattachement) et filtres.
 * Documentation : docs/ACTIVITES.md.
 */
import type { LigneType, Prisma } from "@prisma/client";
import type { Request } from "express";
import { z } from "zod";
import { prisma } from "./db.js";
import { findAllParse, type ParseObject } from "./parse.js";

export const ACTIVITES = ["TAXI_BROUSSE", "TAXI_BE", "BUS_PERSONNEL", "NAVETTE", "AUTRE"] as const satisfies readonly LigneType[];
export const activiteSchema = z.enum(ACTIVITES);
export const NOM_ACTIVITE: Record<LigneType, string> = { TAXI_BROUSSE: "Taxi-brousse", TAXI_BE: "Taxi-be", BUS_PERSONNEL: "Bus du personnel", NAVETTE: "Navette", AUTRE: "Autre" };

/** Normalise les anciennes valeurs Parse (ex. TAXIBROUSSE) vers le code officiel. */
export function normaliserActivite(value: unknown): LigneType | null {
  const raw = String(value ?? "").trim().toUpperCase().replace(/[ -]+/g, "_");
  const canonical = raw === "TAXIBROUSSE" ? "TAXI_BROUSSE" : raw === "TAXIBE" ? "TAXI_BE" : raw === "BUSPERSONNEL" ? "BUS_PERSONNEL" : raw;
  return (ACTIVITES as readonly string[]).includes(canonical) ? canonical as LigneType : null;
}

/** Parse stocke parfois typesLignes en String JSON (schéma historique). */
export function typesLignesParse(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value !== "string" || !value.trim()) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

/** Activité demandée en paramètre (?activite=…), ou undefined. */
export function activiteParam(v: unknown): LigneType | undefined {
  return typeof v === "string" && (ACTIVITES as readonly string[]).includes(v) ? (v as LigneType) : undefined;
}

/** Activités proposées dans les filtres : celles de la coopérative pour un compte coopérative, toutes sinon. */
export async function activitesVisibles(req: Request): Promise<LigneType[]> {
  const coop = req.user?.cooperativeId;
  if (!coop || req.user!.role === "ADMIN") return [...ACTIVITES];
  const rows = await findAllParse<ParseObject & { typesLignes?: unknown[] }>("CppCooperative", { objectId: coop });
  const types = typesLignesParse(rows[0]?.typesLignes);
  return types.filter((type): type is LigneType => (ACTIVITES as readonly string[]).includes(String(type)));
}

/**
 * Départs d'une activité : véhicule affecté de cette activité, ou ligne (planning) dont le trajet correspond
 * à une ligne du réseau de cette activité (même coopérative, dans un sens ou dans l'autre).
 */
export async function filtreDepartsActivite(activite: LigneType, cooperativeId?: string): Promise<Prisma.PlanningDepartureWhereInput> {
  const reseau = await prisma.ligneReseau.findMany({ where: { type: activite, ...(cooperativeId ? { cooperativeId } : {}) }, select: { cooperativeId: true, villeDepartId: true, villeArriveeId: true } });
  const lignes = reseau.length
    ? await prisma.ligne.findMany({
        where: { OR: reseau.flatMap((r) => [{ cooperativeId: r.cooperativeId, origineId: r.villeDepartId, destinationId: r.villeArriveeId }, { cooperativeId: r.cooperativeId, origineId: r.villeArriveeId, destinationId: r.villeDepartId }]) },
        select: { id: true },
      })
    : [];
  return { OR: [{ vehicule: { typeActivite: activite } }, { vehiculeId: null, ligneId: { in: lignes.map((l) => l.id) } }] };
}

/** Partenaire proposé à une coopérative : sans activité précisée, ou au moins une activité en commun. */
export const partenairePourActivites = (p: { typesActivite: LigneType[] }, activites: LigneType[]) => p.typesActivite.length === 0 || p.typesActivite.some((t) => activites.includes(t));
