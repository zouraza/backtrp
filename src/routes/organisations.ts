/**
 * Organisations (gares, régulateurs, collectifs) et création des coopératives par le super admin.
 * Une organisation voit les coopératives qui lui sont rattachées et fixe sa propre commission.
 */
import { Router, type Request } from "express";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { prisma } from "../db.js";
import { HttpError, requireAuth, requireRole } from "../auth.js";
import { ah } from "../util.js";
import { commissionsConsolidees, verifierPlafond, type CommissionConsolidee } from "../commissions.js";
import { activiteSchema } from "../activites.js";
import { createParse, findAllParse, isParseAuthConfigured, updateParse, type ParseObject } from "../parse.js";

export const organisationsRouter = Router();
organisationsRouter.use(requireAuth);

const optStr = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v === undefined ? undefined : v ? v : null));

/** Mot de passe temporaire lisible (affiché une seule fois, changement obligatoire). */
export function motDePasseTemporaire() {
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = randomBytes(12);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("").replace(/(.{4})(?!$)/g, "$1-");
}

async function displayName(req: Request) {
  const u = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { displayName: true, username: true } });
  return u?.displayName ?? u?.username ?? null;
}

/** Organisation accessible : toutes pour l'admin, la sienne pour un utilisateur d'organisation. */
async function orgAccessible(req: Request, id: string) {
  const u = req.user!;
  if (u.role === "ADMIN") return id;
  if (u.role !== "ORGANISATION") throw new HttpError(403, "Accès refusé.");
  const me = await prisma.user.findUnique({ where: { id: u.id }, select: { organisationId: true } });
  if (!me?.organisationId || me.organisationId !== id) throw new HttpError(404, "Organisation introuvable.");
  return id;
}

/** Organisation de l'utilisateur connecté (rôle ORGANISATION). */
organisationsRouter.get(
  "/organisations/moi",
  requireRole("ORGANISATION"),
  ah(async (req, res) => {
    const me = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { organisationId: true } });
    if (!me?.organisationId) throw new HttpError(404, "Aucune organisation associée à ce compte.");
    res.json({ id: me.organisationId });
  }),
);

/* ------------------------------------------------------------------ */
/* Organisations (super admin)                                          */
/* ------------------------------------------------------------------ */

const orgSchema = z
  .object({
    nom: z.string().trim().min(2, "Nom obligatoire.").max(100),
    sigle: optStr(20),
    type: z.enum(["GARE", "REGULATEUR", "COLLECTIF", "AUTRE"]),
    description: optStr(500),
    telephone: optStr(30),
    email: z.string().trim().email("Email invalide.").nullable().optional().or(z.literal("").transform(() => null)),
    arretId: z.string().nullable().optional(),
    actif: z.boolean().default(true),
    maisonMereId: z.string().nullable().optional().transform((v) => v || null), // organisation qui la détient (ex. G2TP)
    typesActivite: z.array(activiteSchema).max(5).default([]).transform((v) => [...new Set(v)]), // activités dont elle est l'entité de rattachement
  })
  .refine((o) => o.type !== "GARE" || !!o.arretId, { message: "Une organisation de type gare doit être reliée à une gare (arrêt).", path: ["arretId"] });

organisationsRouter.get(
  "/organisations",
  requireRole("ADMIN"),
  ah(async (_req, res) => {
    if (isParseAuthConfigured()) {
      const [rows, coops, users] = await Promise.all([
        findAllParse<ParseObject & Record<string, any>>("Organisation"),
        findAllParse<ParseObject & Record<string, any>>("CppCooperative"),
        findAllParse<ParseObject & Record<string, any>>("_User", { role: "ORGANISATION" }),
      ]);
      const rattachements = new Map<string, number>();
      for (const coop of coops) for (const id of Array.isArray(coop.organisationIds) ? coop.organisationIds : []) rattachements.set(String(id), (rattachements.get(String(id)) ?? 0) + 1);
      return res.json(rows.map((o) => ({
        id: o.objectId,
        nom: String(o.nom ?? ""),
        sigle: typeof o.sigle === "string" ? o.sigle : null,
        type: o.type,
        description: typeof o.description === "string" ? o.description : null,
        telephone: typeof o.telephone === "string" ? o.telephone : null,
        email: typeof o.email === "string" ? o.email : null,
        arretId: typeof o.arretId === "string" ? o.arretId : null,
        arret: null,
        actif: o.actif !== false,
        commissions: [],
        _count: { rattachements: rattachements.get(o.objectId) ?? 0, users: users.filter((u) => u.organisationId === o.objectId).length },
      })).filter((o) => o.nom).sort((a, b) => a.nom.localeCompare(b.nom)));
    }
    await synchroniserOrganisationParse();
    res.json(
      await prisma.organisation.findMany({
        include: {
          arret: { select: { id: true, nom: true, city: { select: { name: true } } } },
          commissions: { where: { cooperativeId: null } },
          _count: { select: { rattachements: true, users: true } },
        },
        orderBy: [{ type: "asc" }, { nom: "asc" }],
      }),
    );
  }),
);

async function checkMaisonMere(maisonMereId: string | null, id: string | null) {
  if (!maisonMereId) return;
  if (maisonMereId === id) throw new HttpError(400, "Une organisation ne peut pas se détenir elle-même.");
  if (!(await prisma.organisation.findUnique({ where: { id: maisonMereId } }))) throw new HttpError(400, "Organisation détentrice introuvable.");
}

type ParseArretOrganisation = ParseObject & {
  type?: string;
  cityId?: string;
  cityName?: string;
  nom?: string;
  code?: string;
  lat?: number;
  lng?: number;
  adresse?: string | null;
  actif?: boolean;
};

async function checkArret(arretId?: string | null) {
  if (!arretId) return null;
  const parseArret = (await findAllParse<ParseArretOrganisation>("CppBusArret", { objectId: arretId }))[0];
  if (!parseArret) throw new HttpError(400, "Gare introuvable dans CppBusArret.");
  const type = String(parseArret.type ?? "").trim().toUpperCase().replace(/[ _-]/g, "");
  if (type !== "GAREROUTIERE" && type !== "GARE") throw new HttpError(400, "L'arrêt choisi n'est pas une gare routière.");
  return parseArret;
}

/** Les anciens écrans Prisma ont encore besoin d'une ligne technique. Son id est
 * exactement l'objectId Parse : aucune liaison par prismaId n'est utilisée. */
async function ensurePrismaArret(parseArret: ParseArretOrganisation) {
  const cityId = String(parseArret.cityId ?? "");
  const city = (cityId ? await prisma.city.findUnique({ where: { id: cityId } }) : null)
    ?? (parseArret.cityName ? await prisma.city.findUnique({ where: { name: String(parseArret.cityName) } }) : null);
  if (!city) throw new HttpError(400, "La ville de la gare Parse est introuvable dans le référentiel réseau.");
  return prisma.arret.upsert({
    where: { id: parseArret.objectId },
    create: {
      id: parseArret.objectId,
      cityId: city.id,
      nom: String(parseArret.nom ?? "Gare"),
      code: parseArret.code ? String(parseArret.code) : null,
      type: "GARE_ROUTIERE",
      typesLignes: [],
      lat: Number(parseArret.lat ?? 0),
      lng: Number(parseArret.lng ?? 0),
      adresse: parseArret.adresse ? String(parseArret.adresse) : null,
      actif: parseArret.actif !== false,
    },
    update: {
      cityId: city.id,
      nom: String(parseArret.nom ?? "Gare"),
      code: parseArret.code ? String(parseArret.code) : null,
      type: "GARE_ROUTIERE",
      lat: Number(parseArret.lat ?? 0),
      lng: Number(parseArret.lng ?? 0),
      adresse: parseArret.adresse ? String(parseArret.adresse) : null,
      actif: parseArret.actif !== false,
    },
  });
}

export async function synchroniserOrganisationParse(objectId?: string) {
  const rows = await findAllParse<ParseObject & { nom?: string; sigle?: string | null; type?: string; arretId?: string | null; actif?: boolean; description?: string | null; telephone?: string | null; email?: string | null }>("Organisation", objectId ? { objectId } : {});
  const validTypes = new Set(["GARE", "REGULATEUR", "COLLECTIF", "AUTRE"]);
  for (const row of rows) {
    if (!row.objectId || !row.nom || !validTypes.has(String(row.type))) continue;
    const parseArret = String(row.type) === "GARE" && row.arretId ? await checkArret(String(row.arretId)) : null;
    const arret = parseArret ? await ensurePrismaArret(parseArret) : null;
    await prisma.organisation.upsert({
      where: { id: row.objectId },
      create: { id: row.objectId, nom: row.nom, sigle: row.sigle ?? null, type: String(row.type) as any, description: row.description ?? null, telephone: row.telephone ?? null, email: row.email ?? null, actif: row.actif !== false, arretId: arret?.id ?? null },
      update: { nom: row.nom, sigle: row.sigle ?? null, type: String(row.type) as any, description: row.description ?? null, telephone: row.telephone ?? null, email: row.email ?? null, actif: row.actif !== false, arretId: arret?.id ?? null },
    });
  }
}

organisationsRouter.post(
  "/organisations",
  requireRole("ADMIN"),
  ah(async (req, res) => {
    const data = orgSchema.parse(req.body);
    const parseArret = await checkArret(data.arretId);
    await checkMaisonMere(data.maisonMereId, req.params.id ? String(req.params.id) : null);
    const arret = data.type === "GARE" && parseArret ? await ensurePrismaArret(parseArret) : null;
    const created = await createParse<ParseObject>("Organisation", { ...data, arretId: data.type === "GARE" ? parseArret?.objectId : null });
    const mirror = await prisma.organisation.create({ data: { id: created.objectId, ...data, arretId: arret?.id ?? null } });
    res.status(201).json({ ...mirror, parseObjectId: created.objectId });
  }),
);

organisationsRouter.put(
  "/organisations/:id",
  requireRole("ADMIN"),
  ah(async (req, res) => {
    const id = String(req.params.id);
    const data = orgSchema.parse(req.body);
    const parseArret = await checkArret(data.arretId);
    await checkMaisonMere(data.maisonMereId, req.params.id ? String(req.params.id) : null);
    const arret = data.type === "GARE" && parseArret ? await ensurePrismaArret(parseArret) : null;
    const updated = await updateParse<ParseObject>("Organisation", id, { ...data, arretId: data.type === "GARE" ? parseArret?.objectId : null });
    const mirror = await prisma.organisation.update({ where: { id }, data: { ...data, arretId: arret?.id ?? null } });
    res.json({ ...mirror, parseObjectId: updated.objectId });
  }),
);

/** Compte utilisateur d'une organisation : mot de passe temporaire renvoyé une seule fois. */
organisationsRouter.post(
  "/organisations/:id/utilisateurs",
  requireRole("ADMIN"),
  ah(async (req, res) => {
    const id = String(req.params.id);
    if (!isParseAuthConfigured()) throw new HttpError(503, "Parse Server n'est pas configuré.");
    const org = (await findAllParse<ParseObject & { nom?: string; type?: string }>("Organisation", { objectId: id }))[0];
    if (!org) throw new HttpError(404, "Organisation introuvable.");
    const { username, displayName: dn } = z.object({ username: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,40}$/, "Identifiant : 3 à 40 caractères (lettres, chiffres, . _ -)."), displayName: optStr(80) }).parse(req.body);
    const motDePasse = motDePasseTemporaire();
    const parseUser = await createParse<ParseObject>("_User", {
        username,
        password: motDePasse,
        fullName: dn ?? String(org.nom ?? "Organisation"),
        displayName: dn ?? String(org.nom ?? "Organisation"),
        role: "ORGANISATION",
        organisationId: id,
        organisationNom: org.nom,
        organisationType: org.type,
        mustChangePassword: true,
        actif: true,
        active: true,
        isActive: true,
        disabled: false,
        isDisabled: false,
        blocked: false,
    });
    res.status(201).json({ id: parseUser.objectId, username, motDePasseTemporaire: motDePasse, parseObjectId: parseUser.objectId });
  }),
);

/* ------------------------------------------------------------------ */
/* Vue d'une organisation : coopératives rattachées, commissions         */
/* ------------------------------------------------------------------ */

organisationsRouter.get(
  "/organisations/:id",
  ah(async (req, res) => {
    const id = await orgAccessible(req, String(req.params.id));
    const org = await prisma.organisation.findUnique({
      where: { id },
      include: {
        arret: { select: { id: true, nom: true, lat: true, lng: true, city: { select: { name: true } } } },
        commissions: true,
        users: { select: { id: true, username: true, displayName: true, mustChangePassword: true } },
        rattachements: {
          include: {
            cooperative: {
              select: {
                id: true, name: true, sigle: true, typesLignes: true, venteEnLigneActive: true, phone: true,
                _count: { select: { vehicules: true, lignesReseau: true, payProduits: { where: { statut: "PUBLIE" } } } },
              },
            },
          },
          orderBy: { cooperative: { name: "asc" } },
        },
      },
    });
    if (!org) throw new HttpError(404, "Organisation introuvable.");
    const defaut = org.commissions.find((c) => c.cooperativeId === null) ?? null;
    res.json({
      ...org,
      users: req.user!.role === "ADMIN" ? org.users : undefined,
      commissionDefaut: defaut,
      cooperatives: org.rattachements.map((r) => ({
        ...r.cooperative,
        depuis: r.depuis,
        commission: org.commissions.find((c) => c.cooperativeId === r.cooperativeId) ?? null,
      })),
      rattachements: undefined,
      commissions: undefined,
    });
  }),
);

/** Fiche d'une coopérative vue par une organisation de rattachement (lecture seule). */
organisationsRouter.get(
  "/organisations/:id/cooperatives/:coopId",
  ah(async (req, res) => {
    const id = await orgAccessible(req, String(req.params.id));
    const coopId = String(req.params.coopId);
    if (!(await prisma.rattachement.findUnique({ where: { cooperativeId_organisationId: { cooperativeId: coopId, organisationId: id } } }))) {
      throw new HttpError(404, "Coopérative non rattachée à cette organisation.");
    }
    const [coop, lignes, commissions] = await Promise.all([
      prisma.cooperative.findUniqueOrThrow({
        where: { id: coopId },
        select: { id: true, name: true, sigle: true, address: true, phone: true, email: true, numeroAgrement: true, responsableNom: true, typesLignes: true, venteEnLigneActive: true, _count: { select: { vehicules: true, chauffeurs: true } } },
      }),
      prisma.ligneReseau.findMany({ where: { cooperativeId: coopId }, select: { id: true, code: true, nom: true, type: true, couleur: true, venteEnLigne: true, actif: true }, orderBy: { code: "asc" } }),
      commissionsConsolidees(coopId),
    ]);
    res.json({ ...coop, lignes, commissions });
  }),
);

const commissionSchema = z
  .object({
    libelle: z.string().trim().min(2).max(80),
    mode: z.enum(["POURCENTAGE", "MONTANT_FIXE"]),
    valeur: z.coerce.number().min(0),
    canal: z.enum(["GARE", "EN_LIGNE", "TOUS"]).default("TOUS"),
    actif: z.boolean().default(true),
    obligatoire: z.boolean().default(true),
  })
  .refine((c) => c.mode !== "POURCENTAGE" || c.valeur <= 100, { message: "Un pourcentage ne peut pas dépasser 100 %.", path: ["valeur"] });

/**
 * Commission de l'organisation : par défaut (cooperativeId absent) ou pour une coopérative rattachée.
 * `commission: null` supprime la commission correspondante.
 * Le plafond de 100 % est vérifié pour chaque coopérative concernée, toutes sources confondues.
 */
// Commissions système : définies uniquement par le super admin CPP
organisationsRouter.put(
  "/organisations/:id/commissions",
  requireRole("ADMIN"),
  ah(async (req, res) => {
    const id = await orgAccessible(req, String(req.params.id));
    const body = z.object({ cooperativeId: z.string().nullable().optional(), commission: commissionSchema.nullable() }).parse(req.body);
    const coopId = body.cooperativeId ?? null;
    const ratt = await prisma.rattachement.findMany({ where: { organisationId: id }, select: { cooperativeId: true } });
    if (coopId && !ratt.some((r) => r.cooperativeId === coopId)) throw new HttpError(400, "Cette coopérative n'est pas rattachée à l'organisation.");

    // Contrôle du plafond sur les coopératives impactées
    const impactees = coopId ? [coopId] : ratt.map((r) => r.cooperativeId);
    const specifiques = new Set((await prisma.commissionOrganisation.findMany({ where: { organisationId: id, cooperativeId: { not: null } }, select: { cooperativeId: true } })).map((c) => c.cooperativeId));
    const coops = await prisma.cooperative.findMany({ where: { id: { in: impactees } }, select: { id: true, name: true } });
    for (const c of coops) {
      if (!coopId && specifiques.has(c.id)) continue; // la valeur par défaut ne s'applique pas à cette coopérative
      const list: Pick<CommissionConsolidee, "actif" | "canal" | "mode" | "valeur">[] = (await commissionsConsolidees(c.id)).filter((x) => x.cle !== `ORG:${id}`);
      if (body.commission) list.push(body.commission);
      verifierPlafond(list, ` pour ${c.name}`);
    }

    const modifiePar = await displayName(req);
    const existing = await prisma.commissionOrganisation.findFirst({ where: { organisationId: id, cooperativeId: coopId } });
    if (!body.commission) {
      if (existing) await prisma.commissionOrganisation.delete({ where: { id: existing.id } });
      return res.json({ ok: true });
    }
    const data = { ...body.commission, modifiePar };
    res.json(existing ? await prisma.commissionOrganisation.update({ where: { id: existing.id }, data }) : await prisma.commissionOrganisation.create({ data: { ...data, organisationId: id, cooperativeId: coopId } }));
  }),
);

/* ------------------------------------------------------------------ */
/* Coopératives : création et rattachements (super admin)               */
/* ------------------------------------------------------------------ */

const coopSchema = z.object({
  name: z.string().trim().min(3, "Nom de la coopérative obligatoire.").max(100),
  sigle: optStr(20),
  phone: optStr(30),
  email: z.string().trim().email("Email invalide.").nullable().optional().or(z.literal("").transform(() => null)),
  typesLignes: z.array(activiteSchema).default([]),
  organisationIds: z.array(z.string()).default([]),
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,40}$/, "Identifiant : 3 à 40 caractères (lettres, chiffres, . _ -)."),
});

async function checkOrgs(ids: string[]) {
  const uniques = [...new Set(ids)];
  if (!isParseAuthConfigured()) {
    const n = await prisma.organisation.count({ where: { id: { in: uniques } } });
    if (n !== uniques.length) throw new HttpError(400, "Organisation de rattachement introuvable.");
    return;
  }
  const rows = await findAllParse<ParseObject>("Organisation");
  if (rows.filter((row) => uniques.includes(row.objectId)).length !== uniques.length) throw new HttpError(400, "Organisation de rattachement introuvable dans Parse.");
}

organisationsRouter.post(
  "/cooperatives",
  requireRole("ADMIN"),
  ah(async (req, res) => {
    const d = coopSchema.parse(req.body);
    await checkOrgs(d.organisationIds);
    const motDePasse = motDePasseTemporaire();
    const coop = await createParse<ParseObject>("CppCooperative", {
      name: d.name,
      sigle: d.sigle ?? null,
      phone: d.phone ?? null,
      email: d.email ?? null,
      type: "Taxi-brousse",
      typesLignes: JSON.stringify([...new Set(d.typesLignes)]),
      organisationIds: [...new Set(d.organisationIds)],
      venteEnLigneActive: false,
    });
    await createParse<ParseObject>("_User", {
      username: d.username,
      password: motDePasse,
      displayName: d.name,
      fullName: d.name,
      role: "COOPERATIVE",
      cooperativeId: coop.objectId,
      cooperativeNom: d.name,
      mustChangePassword: true,
      actif: true,
      active: true,
      isActive: true,
      disabled: false,
      isDisabled: false,
      blocked: false,
    });
    res.status(201).json({ id: coop.objectId, name: d.name, username: d.username, motDePasseTemporaire: motDePasse, parseObjectId: coop.objectId });
  }),
);

organisationsRouter.put(
  "/cooperatives/:id/rattachements",
  requireRole("ADMIN"),
  ah(async (req, res) => {
    const cooperativeId = String(req.params.id);
    const { organisationIds } = z.object({ organisationIds: z.array(z.string()) }).parse(req.body);
    if (isParseAuthConfigured()) {
      const coop = (await findAllParse<ParseObject>("CppCooperative", { objectId: cooperativeId }))[0];
      if (!coop) throw new HttpError(404, "Coopérative introuvable dans Parse.");
      await checkOrgs(organisationIds);
      await updateParse("CppCooperative", cooperativeId, { organisationIds: [...new Set(organisationIds)] });
      return res.json({ ok: true, parseObjectId: cooperativeId });
    }
    if (!(await prisma.cooperative.findUnique({ where: { id: cooperativeId } }))) throw new HttpError(404, "Coopérative introuvable.");
    await checkOrgs(organisationIds);
    // Plafond : commissions CPP + commissions des organisations après changement
    const orgs = await prisma.organisation.findMany({ where: { id: { in: organisationIds }, actif: true }, include: { commissions: { where: { OR: [{ cooperativeId }, { cooperativeId: null }] } } } });
    const list: Pick<CommissionConsolidee, "actif" | "canal" | "mode" | "valeur">[] = (await commissionsConsolidees(cooperativeId)).filter((c) => c.source === "CPP");
    for (const o of orgs) {
      const c = o.commissions.find((x) => x.cooperativeId === cooperativeId) ?? o.commissions.find((x) => x.cooperativeId === null);
      if (c) list.push(c);
    }
    verifierPlafond(list);
    await prisma.$transaction([
      prisma.rattachement.deleteMany({ where: { cooperativeId, organisationId: { notIn: organisationIds } } }),
      prisma.commissionOrganisation.deleteMany({ where: { cooperativeId, organisationId: { notIn: organisationIds } } }),
      ...organisationIds.map((organisationId) =>
        prisma.rattachement.upsert({ where: { cooperativeId_organisationId: { cooperativeId, organisationId } }, create: { cooperativeId, organisationId }, update: {} }),
      ),
    ]);
    res.json({ ok: true });
  }),
);
