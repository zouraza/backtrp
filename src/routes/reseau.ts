/**
 * Réseau : villes (référentiel commun), arrêts (communs ou propres à une coopérative),
 * lignes de la coopérative avec sens aller / retour et zones tarifaires (docs/RESEAU.md).
 */
import { libelleCourtLigne } from "../payLibelles.js";
import { Router, type Request } from "express";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { coopForWrite, coopScope, HttpError, requireAuth, requireRole } from "../auth.js";
import { ah, searchParam } from "../util.js";
import { activiteSchema } from "../activites.js";
import { activiteParam } from "../activites.js";
import { createParse, deleteParse, findAllParse, isParseAuthConfigured, updateParse, type ParseObject } from "../parse.js";

export const reseauRouter = Router();
reseauRouter.use(requireAuth);

const lat = z.coerce.number().min(-90).max(90);
const lng = z.coerce.number().min(-180).max(180);
const optStr = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v ? v : null));

/* ------------------------------------------------------------------ */
/* Villes — lecture pour tous, écriture réservée à l'admin               */
/* ------------------------------------------------------------------ */

const villeSchema = z.object({
  name: z.string().trim().min(2, "Nom de ville obligatoire.").max(60),
  code: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "Code ville : 3 lettres (ex. TNR)."),
  region: optStr(60),
  lat: lat.nullable().optional(),
  lng: lng.nullable().optional(),
  actif: z.boolean().default(true),
});

reseauRouter.get(
  "/villes",
  ah(async (req, res) => {
    const search = searchParam(req);
    if (process.env.PARSE_APP_ID && process.env.PARSE_API_KEY_REST) {
      type ParseVille = ParseObject & Record<string, any>;
      const [rows, arrets] = await Promise.all([
        findAllParse<ParseVille>("CppVille"),
        findAllParse<ParseObject & Record<string, any>>("CppBusArret"),
      ]);
      const text = search?.toLocaleLowerCase();
      const count = new Map<string, number>();
      for (const a of arrets) {
        const cityId = a.cityId && typeof a.cityId === "object" ? String(a.cityId.objectId ?? "") : String(a.cityId ?? "");
        if (cityId) count.set(cityId, (count.get(cityId) ?? 0) + 1);
      }
      return res.json(rows
        .filter((v) => !text || [v.name, v.code, v.region].some((x) => String(x ?? "").toLocaleLowerCase().includes(text)))
        .sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? "")))
        .map((v) => ({ ...v, id: v.objectId, _count: { arrets: count.get(v.objectId) ?? 0, reseauDeparts: 0, reseauArrivees: 0 } })));
    }
    const villes = await prisma.city.findMany({
      where: search ? { OR: [{ name: { contains: search, mode: "insensitive" } }, { code: { contains: search, mode: "insensitive" } }, { region: { contains: search, mode: "insensitive" } }] } : {},
      orderBy: { name: "asc" },
      include: { _count: { select: { arrets: true, reseauDeparts: true, reseauArrivees: true } } },
    });
    res.json(villes);
  }),
);

reseauRouter.post(
  "/villes",
  requireRole("ADMIN"),
  ah(async (req, res) => {
    res.status(201).json(await prisma.city.create({ data: villeSchema.parse(req.body) }));
  }),
);

reseauRouter.put(
  "/villes/:id",
  requireRole("ADMIN"),
  ah(async (req, res) => {
    const id = String(req.params.id);
    if (!(await prisma.city.findUnique({ where: { id } }))) throw new HttpError(404, "Ville introuvable.");
    res.json(await prisma.city.update({ where: { id }, data: villeSchema.parse(req.body) }));
  }),
);

reseauRouter.delete(
  "/villes/:id",
  requireRole("ADMIN"),
  ah(async (req, res) => {
    const id = String(req.params.id);
    const c = await prisma.city.findUnique({ where: { id }, include: { _count: { select: { arrets: true, origins: true, destinations: true, reseauDeparts: true, reseauArrivees: true } } } });
    if (!c) throw new HttpError(404, "Ville introuvable.");
    const used = Object.values(c._count).reduce((s, n) => s + n, 0);
    if (used) throw new HttpError(409, "Cette ville est utilisée (arrêts ou lignes) : désactivez-la plutôt que de la supprimer.");
    await prisma.city.delete({ where: { id } });
    res.json({ ok: true });
  }),
);

/* ------------------------------------------------------------------ */
/* Arrêts — communs (admin) ou propres à une coopérative                */
/* ------------------------------------------------------------------ */

/** Arrêts visibles : communs + ceux de la coopérative (tout pour l'admin). */
function arretsVisibles(req: Request): Prisma.ArretWhereInput {
  const u = req.user!;
  if (u.role === "ADMIN") return {};
  return { OR: [{ cooperativeId: null }, { cooperativeId: u.cooperativeId ?? "__aucune__" }] };
}

/** Coopératives proposées dans le filtre réseau : la source est Parse. */
reseauRouter.get(
  "/cooperatives",
  requireRole("ADMIN"),
  ah(async (_req, res) => {
    const [cooperatives, lignes] = await Promise.all([
      findAllParse<ParseObject & Record<string, any>>("CppCooperative"),
      findAllParse<ParseObject & Record<string, any>>("CppLigneTaxibrousse"),
    ]);
    const idOf = (value: unknown) => value && typeof value === "object" ? String((value as { objectId?: unknown }).objectId ?? "") : String(value ?? "");
    const counts = new Map<string, number>();
    for (const ligne of lignes) {
      const id = idOf(ligne.cooperativeId ?? ligne.cooperative);
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    res.json(cooperatives
      .map((c) => ({ id: c.objectId, name: String(c.name ?? c.nom ?? c.sigle ?? c.objectId), sigle: c.sigle ?? null, _count: { lignesReseau: counts.get(c.objectId) ?? 0 } }))
      .sort((a, b) => a.name.localeCompare(b.name)));
  }),
);

/** Les sessions Parse peuvent contenir l’objectId Parse de la coopérative. */
async function resolveNetworkCooperativeId(id: string): Promise<string> {
  if (await prisma.cooperative.findUnique({ where: { id }, select: { id: true } })) return id;
  const row = (await findAllParse<ParseObject & { prismaId?: string; codeReferentiel?: string; name?: string; sigle?: string }>("CppCooperative", { objectId: id }))[0];
  if (!row) throw new HttpError(404, "Coopérative Parse introuvable.");
  const byPrismaId = row.prismaId ? await prisma.cooperative.findUnique({ where: { id: row.prismaId }, select: { id: true } }) : null;
  const byReference = row.codeReferentiel ? await prisma.cooperative.findUnique({ where: { codeReferentiel: row.codeReferentiel }, select: { id: true } }) : null;
  const byName = row.name ? await prisma.cooperative.findUnique({ where: { name: row.name }, select: { id: true } }) : null;
  const bySigle = row.sigle ? await prisma.cooperative.findFirst({ where: { sigle: row.sigle }, select: { id: true } }) : null;
  const resolved = byPrismaId ?? byReference ?? byName ?? bySigle;
  if (resolved) {
    if (row.prismaId !== resolved.id) await updateParse("CppCooperative", id, { prismaId: resolved.id });
    return resolved.id;
  }
  throw new HttpError(404, "Coopérative introuvable dans le référentiel réseau.");
}

const arretSchema = z.object({
  cityId: z.string().min(1, "Choisissez une ville."),
  nom: z.string().trim().min(2, "Nom de l'arrêt obligatoire.").max(80),
  code: optStr(20),
  type: z.enum(["GARE_ROUTIERE", "ARRET", "PARKING", "POINT_DE_VENTE"]).default("ARRET"),
  typesLignes: z.array(activiteSchema).max(5).optional(),
  lat,
  lng,
  adresse: optStr(160),
  actif: z.boolean().default(true),
  commun: z.boolean().optional(), // admin uniquement : arrêt commun à tout le réseau
});

type ParseArret = ParseObject & Record<string, any>;

const parseTypesLignes = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === "string") {
    try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed.map(String) : []; } catch { return []; }
  }
  return [];
};

async function findParseArret(id: string) {
  const byObjectId = (await findAllParse<ParseArret>("CppBusArret", { objectId: id }))[0];
  if (byObjectId) return byObjectId;
  return (await findAllParse<ParseArret>("CppBusArret", { prismaId: id }))[0];
}

async function parseArretDto(a: ParseArret, passageCount = 0) {
  const cityRef = a.cityId && typeof a.cityId === "object" ? String(a.cityId.objectId ?? "") : String(a.cityId ?? "");
  const city = { id: cityRef, name: String(a.cityName ?? ""), code: String(a.cityCode ?? "") };
  return {
    id: a.objectId, prismaId: a.prismaId ?? null, cityId: String(a.cityId ?? city.id), city,
    nom: a.nom ?? "", code: a.code ?? null, type: a.type ?? "ARRET", typesLignes: parseTypesLignes(a.typesLignes),
    lat: Number(a.lat ?? 0), lng: Number(a.lng ?? 0), adresse: a.adresse ?? null, actif: a.actif !== false,
    cooperativeId: a.cooperativeId ?? null, commun: !a.cooperativeId, modifiable: true,
    _count: { passages: passageCount },
  };
}

reseauRouter.get(
  "/arrets",
  ah(async (req, res) => {
    const search = searchParam(req);
    const villeId = typeof req.query.villeId === "string" && req.query.villeId ? req.query.villeId : undefined;
    const activite = activiteParam(req.query.activite);
    const parseWhere = req.user!.role === "ADMIN" ? {} : { cooperativeId: req.user!.cooperativeId ?? "__aucune__" };
    const parseRows = await findAllParse<ParseArret>("CppBusArret", parseWhere);
    if (isParseAuthConfigured()) {
      const lines = await findAllParse<ParseObject & Record<string, any>>("CppLigneTaxibrousse");
      const countFor = (id: string, prismaId?: string) => lines.reduce((n, line) => n + [...(Array.isArray(line.aller) ? line.aller : []), ...(Array.isArray(line.retour) ? line.retour : [])].filter((p: any) => String(p?.arretId ?? "") === id || String(p?.arretId ?? "") === String(prismaId ?? "")).length, 0);
      const filtered = parseRows.filter((a) => (!villeId || String(a.cityId) === villeId) && (!activite || parseTypesLignes(a.typesLignes).includes(activite)) && (!search || `${a.nom ?? ""} ${a.code ?? ""}`.toLocaleLowerCase().includes(search.toLocaleLowerCase())));
      return res.json(await Promise.all(filtered.map((a) => parseArretDto(a, countFor(String(a.objectId), a.prismaId)))));
    }
    const arrets = await prisma.arret.findMany({
      where: {
        AND: [
          arretsVisibles(req),
          villeId ? { cityId: villeId } : {},
          activite ? { typesLignes: { has: activite } } : {},
          search ? { OR: [{ nom: { contains: search, mode: "insensitive" } }, { code: { contains: search, mode: "insensitive" } }] } : {},
        ],
      },
      include: { city: { select: { id: true, name: true, code: true } }, _count: { select: { passages: true } } },
      orderBy: [{ city: { name: "asc" } }, { nom: "asc" }],
    });
    const coop = req.user!.cooperativeId;
    res.json(arrets.map((a) => ({ ...a, commun: a.cooperativeId === null, modifiable: req.user!.role === "ADMIN" || (!!coop && a.cooperativeId === coop) })));
  }),
);

async function editableArret(req: Request) {
  const a = await prisma.arret.findFirst({ where: { id: String(req.params.id), ...arretsVisibles(req) } });
  if (!a) throw new HttpError(404, "Arrêt introuvable.");
  if (req.user!.role !== "ADMIN" && a.cooperativeId !== req.user!.cooperativeId) throw new HttpError(403, "Arrêt commun au réseau : seul l'administrateur peut le modifier.");
  return a;
}

reseauRouter.post(
  "/arrets",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const { commun, ...data } = arretSchema.parse(req.body);
    const city = await prisma.city.findUnique({ where: { id: data.cityId }, select: { name: true } });
    if (!city) throw new HttpError(400, "Ville introuvable.");
    const cooperativeId = req.user!.role === "ADMIN" ? (commun === false ? coopForWrite(req, req.body.cooperativeId) : null) : req.user!.cooperativeId;
    const created = await createParse<ParseArret>("CppBusArret", { ...data, typesLignes: JSON.stringify(data.typesLignes ?? []), cityName: city.name, cooperativeId });
    res.status(201).json(await parseArretDto(created));
  }),
);

reseauRouter.put(
  "/arrets/:id",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const { commun: _c, ...data } = arretSchema.parse(req.body);
    const parseArret = await findParseArret(String(req.params.id));
    if (parseArret) {
      const city = await prisma.city.findUnique({ where: { id: data.cityId }, select: { name: true } });
      if (!city) throw new HttpError(400, "Ville introuvable.");
      if (req.user!.role !== "ADMIN" && parseArret.cooperativeId !== req.user!.cooperativeId) throw new HttpError(403, "Arrêt commun au réseau : seul l'administrateur peut le modifier.");
      const updated = await updateParse<ParseArret>("CppBusArret", parseArret.objectId, { ...data, typesLignes: JSON.stringify(data.typesLignes ?? []), cityName: city.name });
      return res.json(await parseArretDto(updated));
    }
    const a = await editableArret(req);
    res.json(await prisma.arret.update({ where: { id: a.id }, data }));
  }),
);

reseauRouter.delete(
  "/arrets/:id",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const parseArret = await findParseArret(String(req.params.id));
    if (parseArret) {
      if (req.user!.role !== "ADMIN" && parseArret.cooperativeId !== req.user!.cooperativeId) throw new HttpError(403, "Arrêt commun au réseau : seul l'administrateur peut le supprimer.");
      await deleteParse("CppBusArret", parseArret.objectId);
      return res.json({ ok: true });
    }
    const a = await editableArret(req);
    if (await prisma.ligneArret.count({ where: { arretId: a.id } })) throw new HttpError(409, "Cet arrêt est desservi par une ligne : retirez-le de la ligne ou désactivez-le.");
    await prisma.arret.delete({ where: { id: a.id } });
    res.json({ ok: true });
  }),
);

/* ------------------------------------------------------------------ */
/* Lignes : aller / retour, zones tarifaires                            */
/* ------------------------------------------------------------------ */

const ligneInclude = {
  cooperative: { select: { id: true, name: true } },
  villeDepart: { select: { id: true, name: true, code: true } },
  villeArrivee: { select: { id: true, name: true, code: true } },
  zones: { orderBy: { ordre: "asc" } },
  arrets: {
    orderBy: [{ sens: "asc" }, { ordre: "asc" }],
    include: { arret: { include: { city: { select: { id: true, name: true, code: true } } } } },
  },
  matrice: true,
  payProduits: { select: { statut: true, publieLe: true, version: true } },
} satisfies Prisma.LigneReseauInclude;

type LigneRow = Prisma.LigneReseauGetPayload<{ include: typeof ligneInclude }>;

function toDto(l: LigneRow) {
  const sens = (s: "ALLER" | "RETOUR") =>
    l.arrets
      .filter((a) => a.sens === s)
      .map((a) => ({ arretId: a.arretId, arret: a.arret, ordre: a.ordre, distanceKm: a.distanceKm, tempsMinutes: a.tempsMinutes, zoneNom: l.zones.find((z) => z.id === a.zoneId)?.nom ?? null }));
  const { arrets: _a, payProduits, ...rest } = l;
  const publies = payProduits.filter((p) => p.statut === "PUBLIE");
  const dernier = publies.reduce<Date | null>((d, p) => (!d || p.publieLe > d ? p.publieLe : d), null);
  return {
    ...rest,
    aller: sens("ALLER"),
    retour: sens("RETOUR"),
    publication: { produitsPublies: publies.length, publieLe: dernier, modifieDepuis: !!dernier && l.updatedAt > dernier },
  };
}

const passageSchema = z.object({
  arretId: z.string().min(1),
  distanceKm: z.coerce.number().min(0).max(3000).nullable().optional(),
  tempsMinutes: z.coerce.number().int().min(0).max(3000).nullable().optional(),
  zoneNom: z.string().nullable().optional(),
});

const zoneSchema = z
  .object({
    id: z.string().optional(),
    nom: z.string().trim().min(1, "Nom de zone obligatoire.").max(40),
    couleur: optStr(9),
    tarifStandard: z.coerce.number().int().min(0),
    tarifMin: z.coerce.number().int().min(0),
    tarifMax: z.coerce.number().int().min(0),
  })
  .refine((z) => z.tarifMin <= z.tarifStandard && z.tarifStandard <= z.tarifMax, {
    message: "Pour chaque zone : tarif minimum ≤ tarif standard ≤ tarif maximum.",
    path: ["tarifStandard"],
  });

const ligneSchema = z
  .object({
    cooperativeId: z.string().optional(),
    code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{2,20}$/, "Code ligne : 2 à 20 caractères (lettres, chiffres, tirets)."),
    nom: z.string().trim().min(2, "Nom de ligne obligatoire.").max(80),
    type: activiteSchema,
    typeAutre: optStr(40),
    couleur: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#d61f26"),
    actif: z.boolean().default(true),
    villeDepartId: z.string().min(1, "Ville de départ obligatoire."),
    villeArriveeId: z.string().min(1, "Ville d'arrivée obligatoire."),
    distanceKm: z.coerce.number().int().min(0).max(3000).nullable().optional(),
    dureeMinutes: z.coerce.number().int().min(0).max(3000).nullable().optional(),
    libelleCourt: z
      .string()
      .trim()
      .max(24, "Libellé court : 24 caractères maximum.")
      .refine((v) => /^[ -~]*$/.test(v), "Libellé court : caractères simples uniquement (sans accent).")
      .optional(),
    supplementPremium: z.coerce.number().int().min(0).max(1_000_000).default(0),
    zones: z.array(zoneSchema).max(30).default([]),
    aller: z.array(passageSchema).min(2, "Le sens aller doit comporter au moins 2 arrêts."),
    // Ligne exploitée en aller seulement tant que le retour n'est pas activé
    retourActif: z.boolean().default(true),
    retour: z.array(passageSchema).default([]),
  })
  .superRefine((l, ctx) => {
    if (l.type === "AUTRE" && !l.typeAutre) ctx.addIssue({ code: "custom", message: "Précisez le type de ligne.", path: ["typeAutre"] });
    if (l.retourActif && l.retour.length < 2) ctx.addIssue({ code: "custom", message: "Le sens retour doit comporter au moins 2 arrêts.", path: ["retour"] });
    if (!l.retourActif) l.retour = [];
    const noms = l.zones.map((z) => z.nom.toLowerCase());
    if (new Set(noms).size !== noms.length) ctx.addIssue({ code: "custom", message: "Deux zones portent le même nom.", path: ["zones"] });
    for (const sens of ["aller", "retour"] as const) {
      const ids = l[sens].map((p) => p.arretId);
      if (new Set(ids).size !== ids.length) ctx.addIssue({ code: "custom", message: `Un arrêt apparaît deux fois dans le sens ${sens}.`, path: [sens] });
      for (const p of l[sens]) {
        if (p.zoneNom && !l.zones.some((z) => z.nom === p.zoneNom)) ctx.addIssue({ code: "custom", message: `Zone « ${p.zoneNom} » inconnue.`, path: [sens] });
      }
      const dist = l[sens].map((p) => p.distanceKm).filter((d): d is number => d != null);
      if (dist.some((d, i) => i > 0 && d < dist[i - 1])) ctx.addIssue({ code: "custom", message: `Sens ${sens} : les distances doivent croître d'un arrêt au suivant.`, path: [sens] });
    }
  });

type LigneInput = z.infer<typeof ligneSchema>;

/** Vérifie arrêts visibles + cohérence des villes aux extrémités. */
async function checkArrets(req: Request, l: LigneInput, cooperativeId?: string) {
  const ids = [...new Set([...l.aller, ...l.retour].map((p) => p.arretId))];
  const scope = req.user!.role === "ADMIN" ? {} : { OR: [{ cooperativeId: null }, { cooperativeId: cooperativeId ?? req.user!.cooperativeId ?? "__aucune__" }] };
  const arrets = await prisma.arret.findMany({ where: { id: { in: ids }, ...scope }, select: { id: true, cityId: true, nom: true } });
  if (arrets.length !== ids.length) throw new HttpError(400, "Un des arrêts est introuvable ou n'est pas accessible à la coopérative.");
  const city = (id: string) => arrets.find((a) => a.id === id)!.cityId;
  const [a0, aN] = [l.aller[0].arretId, l.aller[l.aller.length - 1].arretId];
  const [r0, rN] = [l.retour[0]?.arretId, l.retour[l.retour.length - 1]?.arretId];
  if (city(a0) !== l.villeDepartId) throw new HttpError(400, "Sens aller : le premier arrêt doit être dans la ville de départ.");
  if (city(aN) !== l.villeArriveeId) throw new HttpError(400, "Sens aller : le dernier arrêt doit être dans la ville d'arrivée.");
  if (l.retourActif && city(r0) !== l.villeArriveeId) throw new HttpError(400, "Sens retour : le premier arrêt doit être dans la ville d'arrivée.");
  if (l.retourActif && city(rN) !== l.villeDepartId) throw new HttpError(400, "Sens retour : le dernier arrêt doit être dans la ville de départ.");
}

async function writeLigne(tx: Prisma.TransactionClient, ligneId: string, l: LigneInput) {
  await tx.ligneArret.deleteMany({ where: { ligneId } });
  // Zones : conservées par identifiant (la matrice tarifaire et les produits CPP PAY y sont rattachés)
  const keep = l.zones.map((z) => z.id).filter((id): id is string => !!id);
  await tx.zoneTarifaire.deleteMany({ where: { ligneId, id: { notIn: keep } } });
  // noms temporaires pour éviter les collisions d'unicité lors d'un renommage croisé
  for (const id of keep) await tx.zoneTarifaire.updateMany({ where: { id, ligneId }, data: { nom: `__tmp_${id}` } });
  const zones = new Map<string, string>();
  for (const [i, { id, ...z }] of l.zones.entries()) {
    const owned = id ? await tx.zoneTarifaire.findFirst({ where: { id, ligneId } }) : null;
    const saved = owned
      ? await tx.zoneTarifaire.update({ where: { id: owned.id }, data: { ...z, ordre: i + 1 } })
      : await tx.zoneTarifaire.create({ data: { ...z, ligneId, ordre: i + 1 } });
    zones.set(z.nom, saved.id);
  }
  for (const sens of ["ALLER", "RETOUR"] as const) {
    const list = sens === "ALLER" ? l.aller : l.retour;
    await tx.ligneArret.createMany({
      data: list.map((p, i) => ({
        ligneId,
        sens,
        ordre: i + 1,
        arretId: p.arretId,
        distanceKm: p.distanceKm ?? null,
        tempsMinutes: p.tempsMinutes ?? null,
        zoneId: p.zoneNom ? zones.get(p.zoneNom)! : null,
      })),
    });
  }
}

async function libelleCourtDe(l: LigneInput) {
  if (l.libelleCourt) return l.libelleCourt.toUpperCase();
  const villes = await prisma.city.findMany({ where: { id: { in: [l.villeDepartId, l.villeArriveeId] } }, select: { id: true, name: true } });
  const nom = (id: string) => villes.find((v) => v.id === id)?.name ?? "?";
  return libelleCourtLigne(nom(l.villeDepartId), nom(l.villeArriveeId));
}

const lignePayload = (l: LigneInput) => ({
  supplementPremium: l.supplementPremium,
  code: l.code,
  nom: l.nom,
  type: l.type,
  typeAutre: l.type === "AUTRE" ? l.typeAutre : null,
  couleur: l.couleur,
  actif: l.actif,
  villeDepartId: l.villeDepartId,
  villeArriveeId: l.villeArriveeId,
  distanceKm: l.distanceKm ?? null,
  dureeMinutes: l.dureeMinutes ?? null,
  retourActif: l.retourActif,
});

reseauRouter.get(
  "/lignes",
  ah(async (req, res) => {
    const search = searchParam(req);
    const type = typeof req.query.type === "string" && req.query.type ? req.query.type : undefined;
    const parseWhere = req.user!.role === "ADMIN" ? {} : { cooperativeId: req.user!.cooperativeId ?? "__aucune__" };
    const selectedCooperativeId = req.user!.role === "ADMIN" && typeof req.query.cooperativeId === "string" ? req.query.cooperativeId : undefined;
    const allParseRows = await findAllParse<ParseObject & Record<string, any>>("CppLigneTaxibrousse", parseWhere);
    const parseRows = selectedCooperativeId
      ? allParseRows.filter((row) => {
        const value = row.cooperativeId ?? row.cooperative;
        const id = value && typeof value === "object" ? String((value as { objectId?: unknown }).objectId ?? "") : String(value ?? "");
        return id === selectedCooperativeId;
      })
      : allParseRows;
    const [parseArrets, parseVilles, parseCooperatives] = await Promise.all([
      findAllParse<ParseObject & Record<string, any>>("CppBusArret"),
      findAllParse<ParseObject & Record<string, any>>("CppVille"),
      findAllParse<ParseObject & Record<string, any>>("CppCooperative"),
    ]);
    const indexByIds = (rows: Array<ParseObject & Record<string, any>>) => {
      const index = new Map<string, ParseObject & Record<string, any>>();
      for (const row of rows) {
        if (row.objectId) index.set(String(row.objectId), row);
        if (row.prismaId) index.set(String(row.prismaId), row);
      }
      return index;
    };
    const arretsById = indexByIds(parseArrets);
    const villesById = indexByIds(parseVilles);
    const cooperativesById = indexByIds(parseCooperatives);
    const pointerId = (value: unknown) => value && typeof value === "object" && typeof (value as { objectId?: unknown }).objectId === "string"
      ? String((value as { objectId: string }).objectId)
      : undefined;
    const villeDto = (value: unknown, fallbackId?: unknown) => {
      const city = villesById.get(pointerId(value) ?? String(fallbackId ?? ""));
      return { id: String(city?.prismaId ?? city?.objectId ?? fallbackId ?? ""), name: city?.name ?? "", code: city?.code ?? "" };
    };
    const passageDto = (value: any, ordre: number) => {
      const arret = value?.arret && typeof value.arret === "object"
        ? value.arret
        : arretsById.get(String(value?.arretId ?? ""));
      const city = arret ? villesById.get(String(arret.cityId ?? "")) : undefined;
      return {
        arretId: String(value?.arretId ?? arret?.prismaId ?? arret?.objectId ?? ""),
        arret: {
          id: String(arret?.prismaId ?? arret?.objectId ?? value?.arretId ?? ""),
          nom: arret?.nom ?? "",
          lat: Number(arret?.lat ?? 0),
          lng: Number(arret?.lng ?? 0),
          type: arret?.type ?? "ARRET",
          city: { id: String(city?.prismaId ?? city?.objectId ?? arret?.cityId ?? ""), name: city?.name ?? arret?.cityName ?? "", code: city?.code ?? "" },
        },
        ordre: value?.ordre ?? ordre,
        distanceKm: value?.distanceKm ?? null,
        tempsMinutes: value?.tempsMinutes ?? null,
        zoneNom: value?.zoneNom ?? null,
      };
    };
    const parseItems = parseRows
      .filter((x) => (!type || x.type === type) && (!search || `${x.code ?? ""} ${x.nom ?? ""}`.toLocaleLowerCase().includes(search.toLocaleLowerCase())))
      .map((x) => ({
        id: x.objectId,
        cooperativeId: x.cooperativeId ?? null,
        cooperative: { id: String(x.cooperativeId ?? ""), name: cooperativesById.get(String(x.cooperativeId ?? ""))?.name ?? "" },
        code: x.code ?? "",
        nom: x.nom ?? "",
        type: x.type ?? "TAXI_BROUSSE",
        typeAutre: x.typeAutre ?? null,
        couleur: x.couleur ?? "#d61f26",
        actif: x.actif !== false,
        villeDepartId: x.villeDepartId ?? "",
        villeArriveeId: x.villeArriveeId ?? "",
        villeDepart: villeDto(x.villeDepart, x.villeDepartId),
        villeArrivee: villeDto(x.villeArrivee, x.villeArriveeId),
        distanceKm: x.distanceKm ?? null,
        dureeMinutes: x.dureeMinutes ?? null,
        libelleCourt: x.libelleCourt ?? "",
        supplementPremium: x.supplementPremium ?? 0,
        retourActif: x.retourActif === true,
        zones: Array.isArray(x.zones) ? x.zones.map((z: any, i: number) => ({ ...z, id: z.id ?? `${x.objectId}-z${i}` })) : [],
        aller: Array.isArray(x.aller) ? x.aller.map(passageDto) : [],
        retour: Array.isArray(x.retour) ? x.retour.map(passageDto) : [],
        matrice: Array.isArray(x.matrice) ? x.matrice : [],
        publication: { produitsPublies: 0, publieLe: null, modifieDepuis: false },
      }));
    if (parseItems.length > 0) return res.json(parseItems);
    const rows = await prisma.ligneReseau.findMany({
      where: {
        ...coopScope(req),
        ...(type ? { type: type as never } : {}),
        ...(search ? { OR: [{ nom: { contains: search, mode: "insensitive" } }, { code: { contains: search, mode: "insensitive" } }] } : {}),
      },
      include: ligneInclude,
      orderBy: [{ type: "asc" }, { code: "asc" }],
    });
    res.json(rows.map(toDto));
  }),
);

reseauRouter.get(
  "/lignes/:id",
  ah(async (req, res) => {
    const l = await prisma.ligneReseau.findFirst({ where: { id: String(req.params.id), ...coopScope(req) }, include: ligneInclude });
    if (l) return res.json(toDto(l));
    const row = (await findAllParse<ParseObject & Record<string, any>>("CppLigneTaxibrousse", { objectId: String(req.params.id) }))[0];
    if (!row) throw new HttpError(404, "Ligne introuvable.");
    if (req.user!.role !== "ADMIN" && row.cooperativeId !== req.user!.cooperativeId) throw new HttpError(404, "Ligne introuvable.");
    const pointerId = (v: unknown) => v && typeof v === "object" && typeof (v as { objectId?: unknown }).objectId === "string" ? (v as { objectId: string }).objectId : undefined;
    const ville = async (value: unknown, fallback?: string) => {
      const id = pointerId(value);
      const c = id ? (await findAllParse<ParseObject & Record<string, any>>("CppVille", { objectId: id }))[0] : undefined;
      return { id: fallback ?? id ?? "", name: c?.name ?? "" };
    };
    const [villeDepart, villeArrivee, cooperative] = await Promise.all([
      ville(row.villeDepart, row.villeDepartId),
      ville(row.villeArrivee, row.villeArriveeId),
      findAllParse<ParseObject & Record<string, any>>("CppCooperative", { objectId: String(row.cooperativeId) }).then((x) => x[0]),
    ]);
    res.json({
      id: row.objectId,
      cooperativeId: row.cooperativeId,
      cooperative: { id: String(row.cooperativeId), name: cooperative?.name ?? "" },
      code: row.code ?? "",
      nom: row.nom ?? "",
      type: row.type ?? "TAXI_BROUSSE",
      typeAutre: row.typeAutre ?? null,
      couleur: row.couleur ?? "#d61f26",
      actif: row.actif !== false,
      villeDepartId: row.villeDepartId ?? villeDepart.id,
      villeArriveeId: row.villeArriveeId ?? villeArrivee.id,
      villeDepart,
      villeArrivee,
      distanceKm: row.distanceKm ?? null,
      dureeMinutes: row.dureeMinutes ?? null,
      libelleCourt: row.libelleCourt ?? "",
      supplementPremium: row.supplementPremium ?? 0,
      retourActif: row.retourActif === true,
      zones: Array.isArray(row.zones) ? row.zones : [],
      aller: Array.isArray(row.aller) ? row.aller : [],
      retour: Array.isArray(row.retour) ? row.retour : [],
      matrice: Array.isArray(row.matrice) ? row.matrice : [],
      publication: { produitsPublies: 0, publieLe: null, modifieDepuis: false },
    });
  }),
);

reseauRouter.post(
  "/lignes",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const l = ligneSchema.parse(req.body);
    const cooperativeId = coopForWrite(req, l.cooperativeId);
    const villeDepart = (await findAllParse<ParseObject>("CppVille", { prismaId: l.villeDepartId }))[0];
    const villeArrivee = (await findAllParse<ParseObject>("CppVille", { prismaId: l.villeArriveeId }))[0];
    if (!villeDepart || !villeArrivee) throw new HttpError(400, "Ville de départ ou d'arrivée introuvable dans Parse.");
    const court = await libelleCourtDe(l);
    const created = await createParse<ParseObject>("CppLigneTaxibrousse", {
      ...lignePayload(l),
      cooperativeId,
      libelleCourt: court,
      villeDepart: { __type: "Pointer", className: "CppVille", objectId: villeDepart.objectId },
      villeArrivee: { __type: "Pointer", className: "CppVille", objectId: villeArrivee.objectId },
      zones: l.zones,
      aller: l.aller,
      retour: l.retour,
    });
    res.status(201).json({ id: created.objectId, ...l, libelleCourt: court, cooperativeId, villeDepart: { id: l.villeDepartId, name: villeDepart.name ?? "" }, villeArrivee: { id: l.villeArriveeId, name: villeArrivee.name ?? "" }, zones: l.zones.map((z, i) => ({ ...z, id: z.id ?? `${created.objectId}-z${i}` })), aller: l.aller, retour: l.retour, publication: { produitsPublies: 0, publieLe: null, modifieDepuis: false } });
  }),
);

reseauRouter.put(
  "/lignes/:id",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const existing = await prisma.ligneReseau.findFirst({ where: { id: String(req.params.id), ...coopScope(req) } });
    if (!existing) throw new HttpError(404, "Ligne introuvable.");
    const l = ligneSchema.parse(req.body);
    await checkArrets(req, l);
    const court = await libelleCourtDe(l);
    await prisma.$transaction(async (tx) => {
      await tx.ligneReseau.update({ where: { id: existing.id }, data: { ...lignePayload(l), libelleCourt: court } });
      await writeLigne(tx, existing.id, l);
    });
    res.json(toDto(await prisma.ligneReseau.findUniqueOrThrow({ where: { id: existing.id }, include: ligneInclude })));
  }),
);

reseauRouter.delete(
  "/lignes/:id",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const existing = await prisma.ligneReseau.findFirst({ where: { id: String(req.params.id), ...coopScope(req) } });
    if (!existing) throw new HttpError(404, "Ligne introuvable.");
    await prisma.ligneReseau.delete({ where: { id: existing.id } });
    res.json({ ok: true });
  }),
);

/* ------------------------------------------------------------------ */
/* Retour : activation par la coopérative ou demande à la gare           */
/* ------------------------------------------------------------------ */

/**
 * Active le retour d'une ligne exploitée en aller seulement : arrêts de l'aller dans l'ordre inverse
 * (distances et temps recalculés depuis la ville d'arrivée), mêmes zones, tarifs de la matrice repris en sens inverse.
 */
export async function activerRetour(tx: Prisma.TransactionClient, ligneId: string) {
  const l = await tx.ligneReseau.findUniqueOrThrow({ where: { id: ligneId }, include: { arrets: { where: { sens: "ALLER" }, orderBy: { ordre: "asc" } }, matrice: true } });
  if (l.retourActif) throw new HttpError(409, "Le retour de cette ligne est déjà actif.");
  if (l.arrets.length < 2) throw new HttpError(409, "Le sens aller doit comporter au moins 2 arrêts.");
  const dernier = l.arrets[l.arrets.length - 1];
  const inverse = [...l.arrets].reverse();
  await tx.ligneArret.deleteMany({ where: { ligneId, sens: "RETOUR" } });
  await tx.ligneArret.createMany({
    data: inverse.map((a, i) => ({
      ligneId, sens: "RETOUR" as const, ordre: i + 1, arretId: a.arretId, zoneId: a.zoneId,
      distanceKm: a.distanceKm != null && dernier.distanceKm != null ? dernier.distanceKm - a.distanceKm : null,
      tempsMinutes: a.tempsMinutes != null && dernier.tempsMinutes != null ? dernier.tempsMinutes - a.tempsMinutes : null,
    })),
  });
  for (const m of l.matrice) {
    const existe = l.matrice.some((x) => x.zoneDepartId === m.zoneArriveeId && x.zoneArriveeId === m.zoneDepartId);
    if (!existe && m.zoneDepartId !== m.zoneArriveeId)
      await tx.tarifMatrice.create({ data: { ligneId, zoneDepartId: m.zoneArriveeId, zoneArriveeId: m.zoneDepartId, prixEnfant: m.prixEnfant, prixStandard: m.prixStandard, prixHauteSaison: m.prixHauteSaison } });
  }
  return tx.ligneReseau.update({ where: { id: ligneId }, data: { retourActif: true } });
}

async function nomActeur(req: Request) {
  const u = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { displayName: true, username: true, organisationId: true } });
  return { nom: u?.displayName ?? u?.username ?? null, organisationId: u?.organisationId ?? null };
}

/** La coopérative active elle-même le retour (elle le publie ensuite dans le catalogue). */
reseauRouter.post(
  "/lignes/:id/retour",
  requireRole("ADMIN", "COOPERATIVE"),
  ah(async (req, res) => {
    const l = await prisma.ligneReseau.findFirst({ where: { id: String(req.params.id), ...coopScope(req) } });
    if (!l) throw new HttpError(404, "Ligne introuvable.");
    await prisma.$transaction(async (tx) => {
      await activerRetour(tx, l.id);
      await tx.demandeRetour.updateMany({ where: { ligneId: l.id, statut: "SOUMISE" }, data: { statut: "ACCEPTEE", reponse: "Retour activé par la coopérative.", traiteLe: new Date() } });
    });
    res.json(toDto(await prisma.ligneReseau.findUniqueOrThrow({ where: { id: l.id }, include: ligneInclude })));
  }),
);

const demandeRetourInclude = {
  ligne: { select: { id: true, code: true, nom: true, retourActif: true, villeDepart: { select: { name: true } }, villeArrivee: { select: { name: true } } } },
  cooperative: { select: { id: true, name: true } },
  organisation: { select: { id: true, nom: true, sigle: true } },
} satisfies Prisma.DemandeRetourInclude;

/** Demande d'ouverture du retour adressée à la gare de rattachement de la coopérative. */
reseauRouter.post(
  "/lignes/:id/demande-retour",
  requireRole("COOPERATIVE"),
  ah(async (req, res) => {
    const l = await prisma.ligneReseau.findFirst({ where: { id: String(req.params.id), ...coopScope(req) } });
    if (!l) throw new HttpError(404, "Ligne introuvable.");
    if (l.retourActif) throw new HttpError(409, "Le retour de cette ligne est déjà actif.");
    const { message } = z.object({ message: optStr(500) }).parse(req.body ?? {});
    const gare = await prisma.rattachement.findFirst({ where: { cooperativeId: l.cooperativeId, organisation: { type: "GARE", actif: true } }, select: { organisationId: true } });
    if (!gare) throw new HttpError(409, "Votre coopérative n'est rattachée à aucune gare : activez le retour vous-même.");
    if (await prisma.demandeRetour.findFirst({ where: { ligneId: l.id, statut: "SOUMISE" } })) throw new HttpError(409, "Une demande est déjà en attente pour cette ligne.");
    const a = await nomActeur(req);
    res.status(201).json(await prisma.demandeRetour.create({ data: { ligneId: l.id, cooperativeId: l.cooperativeId, organisationId: gare.organisationId, message, demandePar: a.nom }, include: demandeRetourInclude }));
  }),
);

/** Demandes d'ouverture du retour : celles de la coopérative, ou reçues par la gare (espace Mes services). */
reseauRouter.get(
  "/demandes-retour",
  requireRole("ADMIN", "COOPERATIVE", "ORGANISATION"),
  ah(async (req, res) => {
    const u = req.user!;
    const a = await nomActeur(req);
    const statut = typeof req.query.statut === "string" && ["SOUMISE", "ACCEPTEE", "REFUSEE"].includes(req.query.statut) ? (req.query.statut as "SOUMISE") : undefined;
    const where: Prisma.DemandeRetourWhereInput = {
      ...(u.role === "COOPERATIVE" ? { cooperativeId: u.cooperativeId ?? "__aucune__" } : u.role === "ORGANISATION" ? { organisationId: a.organisationId ?? "__aucune__" } : {}),
      ...(statut ? { statut } : {}),
    };
    res.json(await prisma.demandeRetour.findMany({ where, include: demandeRetourInclude, orderBy: [{ statut: "asc" }, { createdAt: "desc" }], take: 200 }));
  }),
);

/** Décision de la gare : acceptée, le retour est activé ; refusée, avec un motif. */
reseauRouter.put(
  "/demandes-retour/:id",
  requireRole("ADMIN", "ORGANISATION"),
  ah(async (req, res) => {
    const a = await nomActeur(req);
    const d = await prisma.demandeRetour.findFirst({ where: { id: String(req.params.id), ...(req.user!.role === "ORGANISATION" ? { organisationId: a.organisationId ?? "__aucune__" } : {}) } });
    if (!d) throw new HttpError(404, "Demande introuvable.");
    if (d.statut !== "SOUMISE") throw new HttpError(409, "Cette demande a déjà été traitée.");
    const b = z.object({ decision: z.enum(["ACCEPTEE", "REFUSEE"]), reponse: optStr(500) }).parse(req.body);
    if (b.decision === "REFUSEE" && !b.reponse) throw new HttpError(400, "Indiquez le motif du refus.");
    await prisma.$transaction(async (tx) => {
      if (b.decision === "ACCEPTEE") {
        const l = await tx.ligneReseau.findUniqueOrThrow({ where: { id: d.ligneId } });
        if (!l.retourActif) await activerRetour(tx, d.ligneId);
      }
      await tx.demandeRetour.update({ where: { id: d.id }, data: { statut: b.decision, reponse: b.reponse, traitePar: a.nom, traiteLe: new Date() } });
    });
    res.json(await prisma.demandeRetour.findUniqueOrThrow({ where: { id: d.id }, include: demandeRetourInclude }));
  }),
);
