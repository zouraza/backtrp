/**
 * Gestion des documents V2 (docs/DOCUMENTS-V2.md) — un référentiel unique, une vue par profil :
 * - coopérative : conformité de la flotte, des personnes et de la coopérative, échéancier, documents de la coopérative ;
 * - partenaire : échéances des documents qu'il délivre chez ses adhérents (renouvellements), ses propres documents ;
 * - organisation : gare = papiers exigés au départ, régulateur = suivi réglementaire véhicules et chauffeurs,
 *   collectif = conformité des coopératives ; chacune gère aussi ses propres documents ;
 * - super admin : synthèse de toutes les entités et règles du référentiel.
 * Les fichiers des véhicules et des membres ne sont visibles que par leur coopérative et l'admin.
 */
import { Router, type Request } from "express";
import { unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { CibleDocument, OrganisationType, PartenaireCategorie, TypeDocument } from "@prisma/client";
import { prisma } from "../db.js";
import { HttpError, requireAuth, requireRole } from "../auth.js";
import { findAllParse, isParseAuthConfigured, type ParseObject } from "../parse.js";
import { ah } from "../util.js";
import { SAFE_NAME, UPLOAD_DIR, upload } from "../uploads.js";

export const documentsV2Router = Router();
documentsV2Router.use(requireAuth);

type Etat = "OK" | "EXPIRE_BIENTOT" | "EXPIRE" | "MANQUANT";
const GRAVITE: Record<Etat, number> = { EXPIRE: 0, MANQUANT: 1, EXPIRE_BIENTOT: 2, OK: 3 };
const SUIVIS = ["ASSURANCE", "LICENCE", "CARTE_GRISE", "VISITE_TECHNIQUE"];
const CIBLES_COOP: CibleDocument[] = ["VEHICULE", "CHAUFFEUR", "PROPRIETAIRE", "MEMBRE", "COOPERATIVE"];

export function etatDocument(dateValidite: Date | null | undefined, present: boolean, alerteJours: number, maintenant = new Date()): { etat: Etat; jours: number | null } {
  if (!present) return { etat: "MANQUANT", jours: null };
  if (!dateValidite) return { etat: "OK", jours: null };
  const jours = Math.floor((dateValidite.getTime() - maintenant.getTime()) / 86400000);
  return { etat: jours < 0 ? "EXPIRE" : jours <= alerteJours ? "EXPIRE_BIENTOT" : "OK", jours };
}

interface Item {
  cle: string;
  cooperative: { id: string; name: string } | null;
  titulaireType: CibleDocument;
  titulaireId: string;
  titulaire: string;
  type: { id: string; code: string; libelle: string; obligatoire: boolean; exigeAuDepart: boolean };
  etat: Etat;
  jours: number | null;
  dateValidite: Date | null;
  numero: string | null;
  version: number | null;
  fichier: string | null;
  partenaires: { id: string; nom: string }[];
}

type TypeAvecOps = TypeDocument & { operations: { partenaire: { id: string; nom: string } }[] };

/** Documents attendus pour des coopératives : un élément par titulaire × type (les facultatifs seulement s'ils existent). */
async function construireItems(coopIds: string[], types: TypeAvecOps[]): Promise<Item[]> {
  if (!coopIds.length || !types.length) return [];
  const cibles = new Set(types.map((t) => t.cible));
  const coops = await prisma.cooperative.findMany({ where: { id: { in: coopIds } }, select: { id: true, name: true } });
  const coopNom = new Map(coops.map((c) => [c.id, c]));
  const items: Item[] = [];
  const partenairesDe = (t: TypeAvecOps) => [...new Map(t.operations.map((o) => [o.partenaire.id, o.partenaire])).values()];
  const push = (coopId: string, titulaireType: CibleDocument, titulaireId: string, titulaire: string, t: TypeAvecOps, doc: { dateValidite: Date | null; numero: string | null; version: number | null; fichier: string | null } | null) => {
    if (!doc && !t.obligatoire) return;
    const e = etatDocument(doc?.dateValidite, !!doc, t.alerteJours);
    items.push({
      cle: `${titulaireType}:${titulaireId}:${t.id}`, cooperative: coopNom.get(coopId) ?? null, titulaireType, titulaireId, titulaire,
      type: { id: t.id, code: t.code, libelle: t.libelle, obligatoire: t.obligatoire, exigeAuDepart: t.exigeAuDepart },
      etat: e.etat, jours: e.jours, dateValidite: doc?.dateValidite ?? null, numero: doc?.numero ?? null, version: doc?.version ?? null, fichier: doc?.fichier ?? null, partenaires: partenairesDe(t),
    });
  };

  if (cibles.has("VEHICULE")) {
    const vehicules = await prisma.vehicule.findMany({
      where: { cooperativeId: { in: coopIds }, statut: { not: "HORS_SERVICE" } },
      select: { id: true, numero: true, cooperativeId: true, documents: true, documentVersions: { orderBy: { version: "desc" } } },
      orderBy: { numero: "asc" },
    });
    for (const v of vehicules)
      for (const t of types.filter((x) => x.cible === "VEHICULE")) {
        const typeV = t.typeVehicule ?? "AUTRE";
        const version = v.documentVersions.find((d) => d.type === typeV && (typeV !== "AUTRE" || d.libelle === t.libelle));
        const papier = SUIVIS.includes(typeV) ? v.documents.find((d) => d.type === typeV) : undefined;
        const doc = version
          ? { dateValidite: version.dateValidite, numero: version.numero, version: version.version, fichier: version.fichier }
          : papier ? { dateValidite: papier.dateValidite, numero: papier.numero, version: null, fichier: papier.fichierUrl?.split("/").pop() ?? null } : null;
        push(v.cooperativeId, "VEHICULE", v.id, v.numero, t, doc);
      }
  }

  const membres: { cible: "CHAUFFEUR" | "PROPRIETAIRE" | "MEMBRE"; liste: { id: string; cooperativeId: string; nom: string }[] }[] = [];
  if (cibles.has("CHAUFFEUR")) membres.push({ cible: "CHAUFFEUR", liste: (await prisma.chauffeur.findMany({ where: { cooperativeId: { in: coopIds }, statut: "ACTIF" }, orderBy: { nom: "asc" } })).map((c) => ({ id: c.id, cooperativeId: c.cooperativeId, nom: `${c.prenom ?? ""} ${c.nom}`.trim() })) });
  if (cibles.has("PROPRIETAIRE")) membres.push({ cible: "PROPRIETAIRE", liste: (await prisma.proprietaire.findMany({ where: { cooperativeId: { in: coopIds } }, orderBy: { nom: "asc" } })).map((p) => ({ id: p.id, cooperativeId: p.cooperativeId, nom: p.nom })) });
  if (cibles.has("MEMBRE")) membres.push({ cible: "MEMBRE", liste: (await prisma.membreBureau.findMany({ where: { cooperativeId: { in: coopIds }, actif: true }, orderBy: { nom: "asc" } })).map((m) => ({ id: m.id, cooperativeId: m.cooperativeId, nom: `${m.prenom ?? ""} ${m.nom}`.trim() })) });
  if (membres.length) {
    const docs = await prisma.membreDocument.findMany({ where: { cooperativeId: { in: coopIds }, typeDocumentId: { not: null } }, orderBy: { version: "desc" } });
    for (const g of membres)
      for (const m of g.liste)
        for (const t of types.filter((x) => x.cible === g.cible)) {
          const d = docs.find((x) => x.titulaireType === g.cible && x.titulaireId === m.id && x.typeDocumentId === t.id);
          push(m.cooperativeId, g.cible, m.id, m.nom, t, d ? { dateValidite: d.dateValidite, numero: d.numero, version: d.version, fichier: d.fichier } : null);
        }
  }

  if (cibles.has("COOPERATIVE")) {
    const docs = await prisma.documentEntite.findMany({ where: { titulaireType: "COOPERATIVE", titulaireId: { in: coopIds } }, orderBy: { version: "desc" } });
    for (const c of coops)
      for (const t of types.filter((x) => x.cible === "COOPERATIVE")) {
        const d = docs.find((x) => x.titulaireId === c.id && x.typeDocumentId === t.id);
        push(c.id, "COOPERATIVE", c.id, c.name, t, d ? { dateValidite: d.dateValidite, numero: d.numero, version: d.version, fichier: d.fichier } : null);
      }
  }
  return items;
}

const typesInclude = { operations: { where: { actif: true }, select: { partenaire: { select: { id: true, nom: true } } } } } as const;

/** Périmètre de conformité selon le profil connecté. */
async function perimetre(req: Request) {
  const u = req.user!;
  const q = (k: string) => (typeof req.query[k] === "string" && req.query[k] ? String(req.query[k]) : undefined);
  if (u.role === "COOPERATIVE" || u.role === "AGENT" || (u.role === "ADMIN" && q("cooperativeId"))) {
    const coopId = u.role === "ADMIN" ? q("cooperativeId")! : u.cooperativeId;
    if (!coopId) throw new HttpError(403, "Aucune coopérative associée à ce compte.");
    const types = await prisma.typeDocument.findMany({ where: { cible: { in: CIBLES_COOP } }, include: typesInclude });
    return { profil: "COOPERATIVE", titre: "Conformité de la coopérative", description: "Papiers des véhicules, documents des chauffeurs, propriétaires, membres de bureau et de la coopérative.", coopIds: [coopId], types, fichiers: true };
  }
  const me = await prisma.user.findUnique({ where: { id: u.id }, select: { partenaireId: true, organisationId: true, organisation: { select: { type: true } } } });
  if (u.role === "PARTENAIRE" && me?.partenaireId) {
    const adh = await prisma.adhesionService.findMany({ where: { partenaireId: me.partenaireId, statut: "ACTIVE" }, select: { cooperativeId: true } });
    const types = await prisma.typeDocument.findMany({ where: { cible: { in: CIBLES_COOP }, operations: { some: { partenaireId: me.partenaireId } } }, include: typesInclude });
    return { profil: "PARTENAIRE", titre: "Échéances chez vos adhérents", description: "Documents que vous délivrez, chez les coopératives adhérentes : renouvellements à proposer.", coopIds: adh.map((a) => a.cooperativeId), types: types.map((t) => ({ ...t, obligatoire: true })), fichiers: false };
  }
  if (u.role === "ORGANISATION" && me?.organisationId) {
    const coopIds = (await prisma.rattachement.findMany({ where: { organisationId: me.organisationId }, select: { cooperativeId: true } })).map((r) => r.cooperativeId);
    const type = me.organisation!.type;
    if (type === "GARE") {
      let types = await prisma.typeDocument.findMany({ where: { cible: "VEHICULE", exigeAuDepart: true }, include: typesInclude });
      if (!types.length) types = await prisma.typeDocument.findMany({ where: { cible: "VEHICULE", obligatoire: true }, include: typesInclude });
      return { profil: "GARE", titre: "Papiers exigés au départ", description: "Véhicules des coopératives rattachées : un véhicule dont un papier exigé est expiré ou manquant ne doit pas partir.", coopIds, types: types.map((t) => ({ ...t, obligatoire: true })), fichiers: false };
    }
    if (type === "REGULATEUR") {
      const types = await prisma.typeDocument.findMany({ where: { cible: { in: ["VEHICULE", "CHAUFFEUR"] }, obligatoire: true }, include: typesInclude });
      return { profil: "REGULATEUR", titre: "Suivi réglementaire", description: "Documents obligatoires des véhicules et des chauffeurs des coopératives rattachées.", coopIds, types, fichiers: false };
    }
    const types = await prisma.typeDocument.findMany({ where: { cible: { in: ["COOPERATIVE", "VEHICULE"] }, obligatoire: true }, include: typesInclude });
    return { profil: "COLLECTIF", titre: "Conformité des coopératives", description: "Documents obligatoires des coopératives membres et de leur flotte.", coopIds, types, fichiers: false };
  }
  throw new HttpError(400, "Choisissez une coopérative.");
}

function kpi(items: Item[]) {
  const n = (e: Etat) => items.filter((i) => i.etat === e).length;
  const total = items.length;
  return { total, ok: n("OK"), bientot: n("EXPIRE_BIENTOT"), expire: n("EXPIRE"), manquant: n("MANQUANT"), taux: total ? Math.round((n("OK") / total) * 100) : 100 };
}

documentsV2Router.get(
  "/documents-v2/conformite",
  requireRole("ADMIN", "COOPERATIVE", "AGENT", "PARTENAIRE", "ORGANISATION"),
  ah(async (req, res) => {
    const p = await perimetre(req);
    const tous = await construireItems(p.coopIds, p.types);
    const cible = typeof req.query.cible === "string" && req.query.cible ? req.query.cible : undefined;
    const etat = typeof req.query.etat === "string" && req.query.etat ? req.query.etat : undefined;
    const coop = typeof req.query.coop === "string" && req.query.coop ? req.query.coop : undefined;
    const q = typeof req.query.q === "string" ? req.query.q.trim().toLowerCase() : "";
    const jours = Number(req.query.jours) || 0; // échéancier : documents qui expirent dans N jours (et expirés)
    let items = tous.filter(
      (i) =>
        (!cible || i.titulaireType === cible) &&
        (!coop || i.cooperative?.id === coop) &&
        (!etat || (etat === "ALERTES" ? i.etat !== "OK" : i.etat === etat)) &&
        (!jours || (i.jours !== null && i.jours <= jours)) &&
        (!q || [i.titulaire, i.type.libelle, i.cooperative?.name ?? "", i.numero ?? ""].some((x) => x.toLowerCase().includes(q))),
    );
    items = items.sort((a, b) => (jours ? (a.jours ?? 0) - (b.jours ?? 0) : GRAVITE[a.etat] - GRAVITE[b.etat] || (a.jours ?? 99999) - (b.jours ?? 99999)) || a.titulaire.localeCompare(b.titulaire));
    const page = Math.max(1, Number(req.query.page) || 1);
    const taille = Math.min(100, Math.max(5, Number(req.query.taille) || 25));
    const parCible: Record<string, ReturnType<typeof kpi>> = {};
    for (const c of new Set(tous.map((i) => i.titulaireType))) parCible[c] = kpi(tous.filter((i) => i.titulaireType === c));
    const parCooperative = [...new Map(tous.filter((i) => i.cooperative).map((i) => [i.cooperative!.id, i.cooperative!])).values()]
      .map((c) => {
        const k = kpi(tous.filter((i) => i.cooperative?.id === c.id));
        // véhicules bloqués : au moins un papier exigé expiré ou manquant
        const bloques = new Set(tous.filter((i) => i.cooperative?.id === c.id && i.titulaireType === "VEHICULE" && (i.etat === "EXPIRE" || i.etat === "MANQUANT")).map((i) => i.titulaireId)).size;
        return { cooperative: c, ...k, vehiculesNonConformes: bloques };
      })
      .sort((a, b) => a.taux - b.taux);
    res.json({
      profil: p.profil, titre: p.titre, description: p.description,
      kpi: kpi(tous), parCible, parCooperative,
      types: p.types.map((t) => ({ id: t.id, libelle: t.libelle, cible: t.cible })),
      total: items.length, page, taille,
      items: items.slice((page - 1) * taille, page * taille).map((i) => (p.fichiers ? i : { ...i, fichier: null, numero: null })),
    });
  }),
);

/* ================================================================== */
/* Documents propres : coopérative, partenaire, organisation            */
/* ================================================================== */

type Titulaire = { type: "COOPERATIVE" | "PARTENAIRE" | "ORGANISATION"; id: string; nom: string; orgType?: OrganisationType; categorie?: PartenaireCategorie };
type ParseCooperative = ParseObject & { name?: unknown; nom?: unknown; code?: unknown };

async function titulaireDe(req: Request): Promise<Titulaire> {
  const u = req.user!;
  const q = (k: string) => (typeof req.query[k] === "string" && req.query[k] ? String(req.query[k]) : typeof req.body?.[k] === "string" && req.body[k] ? String(req.body[k]) : undefined);
  let type: Titulaire["type"] | undefined;
  let id: string | undefined;
  if (u.role === "COOPERATIVE") { type = "COOPERATIVE"; id = u.cooperativeId ?? undefined; }
  else if (u.role === "PARTENAIRE" || u.role === "ORGANISATION") {
    const me = await prisma.user.findUnique({ where: { id: u.id }, select: { partenaireId: true, organisationId: true } });
    type = u.role;
    id = (u.role === "PARTENAIRE" ? me?.partenaireId : me?.organisationId) ?? undefined;
  } else if (u.role === "ADMIN") {
    type = q("titulaireType") as Titulaire["type"] | undefined;
    id = q("titulaireId");
    if (!type || !["COOPERATIVE", "PARTENAIRE", "ORGANISATION"].includes(type) || !id) throw new HttpError(400, "Choisissez la coopérative, le partenaire ou l'organisation.");
  } else throw new HttpError(403, "Accès refusé.");
  if (!id) throw new HttpError(403, "Aucune entité associée à ce compte.");
  if (type === "COOPERATIVE") {
    if (isParseAuthConfigured()) {
      const c = (await findAllParse<ParseCooperative>("CppCooperative", { objectId: id }))[0];
      if (!c) throw new HttpError(404, "Coopérative introuvable dans CppCooperative.");
      const nom = [c.name, c.nom, c.code].find((v): v is string => typeof v === "string" && v.trim().length > 0) ?? id;
      return { type, id, nom };
    }
    const c = await prisma.cooperative.findUnique({ where: { id } });
    if (!c) throw new HttpError(404, "Coopérative introuvable.");
    return { type, id, nom: c.name };
  }
  if (type === "PARTENAIRE") {
    const p = await prisma.partenaire.findUnique({ where: { id } });
    if (!p) throw new HttpError(404, "Partenaire introuvable.");
    return { type, id, nom: p.nom, categorie: p.categorie };
  }
  const o = await prisma.organisation.findUnique({ where: { id } });
  if (!o) throw new HttpError(404, "Organisation introuvable.");
  return { type, id, nom: o.nom, orgType: o.type };
}

/** Types applicables à une entité (cible + type d'organisation / catégorie de partenaire). */
async function typesApplicables(t: Titulaire) {
  const types = await prisma.typeDocument.findMany({ where: { cible: t.type }, orderBy: [{ obligatoire: "desc" }, { libelle: "asc" }] });
  return types.filter((x) => (t.type !== "ORGANISATION" || !x.typesOrganisation.length || x.typesOrganisation.includes(t.orgType!)) && (t.type !== "PARTENAIRE" || !x.categoriesPartenaire.length || x.categoriesPartenaire.includes(t.categorie!)));
}

documentsV2Router.get(
  "/documents-v2/mes-documents",
  requireRole("ADMIN", "COOPERATIVE", "PARTENAIRE", "ORGANISATION"),
  ah(async (req, res) => {
    const t = await titulaireDe(req);
    const [types, docs] = await Promise.all([typesApplicables(t), prisma.documentEntite.findMany({ where: { titulaireType: t.type, titulaireId: t.id }, orderBy: [{ libelle: "asc" }, { version: "desc" }] })]);
    const attendus = types.map((ty) => {
      const versions = docs.filter((d) => d.typeDocumentId === ty.id);
      const e = etatDocument(versions[0]?.dateValidite, !!versions[0], ty.alerteJours);
      return { type: ty, courant: versions[0] ?? null, etat: e.etat, jours: e.jours, versions };
    });
    const autres = docs.filter((d) => !d.typeDocumentId || !types.some((ty) => ty.id === d.typeDocumentId));
    const obligatoires = attendus.filter((a) => a.type.obligatoire);
    res.json({ titulaire: { type: t.type, id: t.id, nom: t.nom, orgType: t.orgType ?? null, categorie: t.categorie ?? null }, attendus, autres, taux: obligatoires.length ? Math.round((obligatoires.filter((a) => a.etat === "OK" || a.etat === "EXPIRE_BIENTOT").length / obligatoires.length) * 100) : 100 });
  }),
);

const optStr = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v ? v : null));

documentsV2Router.post(
  "/documents-v2/mes-documents",
  requireRole("ADMIN", "COOPERATIVE", "PARTENAIRE", "ORGANISATION"),
  upload.single("fichier"),
  ah(async (req, res) => {
    const drop = (n?: string | null) => (n && SAFE_NAME.test(n) ? unlink(path.join(UPLOAD_DIR, n)).catch(() => undefined) : undefined);
    try {
      const t = await titulaireDe(req);
      const b = z
        .object({ typeDocumentId: optStr(40), libelle: optStr(100), numero: optStr(60), dateDebut: z.coerce.date().nullable().optional(), dateValidite: z.coerce.date().nullable().optional(), commentaire: optStr(500) })
        .parse(Object.fromEntries(Object.entries(req.body ?? {}).filter(([k, v]) => v !== "" && !["titulaireType", "titulaireId"].includes(k))));
      let libelle = b.libelle;
      if (b.typeDocumentId) {
        const ty = (await typesApplicables(t)).find((x) => x.id === b.typeDocumentId);
        if (!ty) throw new HttpError(400, "Ce type de document ne concerne pas votre entité.");
        libelle = ty.libelle;
        if (ty.dureeValiditeMois && !b.dateValidite) throw new HttpError(400, "Indiquez la date de fin de validité.");
      }
      if (!libelle) throw new HttpError(400, "Choisissez le type de document ou indiquez son nom.");
      if (!req.file) throw new HttpError(400, "Joignez le fichier du document (PDF ou image).");
      if (b.dateDebut && b.dateValidite && b.dateValidite <= b.dateDebut) throw new HttpError(400, "La fin de validité doit être après le début.");
      const u = await prisma.user.findUnique({ where: { id: req.user!.id }, select: { displayName: true, username: true } });
      const last = await prisma.documentEntite.aggregate({ where: { titulaireType: t.type, titulaireId: t.id, ...(b.typeDocumentId ? { typeDocumentId: b.typeDocumentId } : { libelle, typeDocumentId: null }) }, _max: { version: true } });
      res.status(201).json(
        await prisma.documentEntite.create({
          data: { titulaireType: t.type, titulaireId: t.id, typeDocumentId: b.typeDocumentId, libelle, version: (last._max.version ?? 0) + 1, numero: b.numero, dateDebut: b.dateDebut ?? null, dateValidite: b.dateValidite ?? null, fichier: req.file.filename, commentaire: b.commentaire, auteurNom: u?.displayName ?? u?.username ?? null },
        }),
      );
    } catch (e) {
      await drop(req.file?.filename);
      throw e;
    }
  }),
);

/** Fichier d'un document propre : visible par son titulaire et le super admin. */
documentsV2Router.get(
  "/documents-v2/fichiers/:name",
  ah(async (req, res) => {
    const name = String(req.params.name);
    const d = SAFE_NAME.test(name) ? await prisma.documentEntite.findUnique({ where: { fichier: name } }) : null;
    if (!d) throw new HttpError(404, "Fichier introuvable.");
    const u = req.user!;
    let ok = u.role === "ADMIN";
    if (!ok && d.titulaireType === "COOPERATIVE") ok = (u.role === "COOPERATIVE" || u.role === "AGENT") && u.cooperativeId === d.titulaireId;
    if (!ok && (d.titulaireType === "PARTENAIRE" || d.titulaireType === "ORGANISATION")) {
      const me = await prisma.user.findUnique({ where: { id: u.id }, select: { partenaireId: true, organisationId: true } });
      ok = d.titulaireType === "PARTENAIRE" ? me?.partenaireId === d.titulaireId : me?.organisationId === d.titulaireId;
    }
    if (!ok) throw new HttpError(404, "Fichier introuvable.");
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.sendFile(name, { root: UPLOAD_DIR });
  }),
);

/* ================================================================== */
/* Synthèse super admin                                                 */
/* ================================================================== */

documentsV2Router.get(
  "/documents-v2/synthese",
  requireRole("ADMIN"),
  ah(async (_req, res) => {
    const coops = await prisma.cooperative.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } });
    const typesCoop = await prisma.typeDocument.findMany({ where: { cible: { in: CIBLES_COOP } }, include: typesInclude });
    const items = await construireItems(coops.map((c) => c.id), typesCoop);
    const cooperatives = coops.map((c) => ({ cooperative: c, ...kpi(items.filter((i) => i.cooperative?.id === c.id)) })).sort((a, b) => a.taux - b.taux);
    const entites = [];
    for (const p of await prisma.partenaire.findMany({ where: { actif: true }, select: { id: true, nom: true, categorie: true }, orderBy: { nom: "asc" } })) entites.push({ type: "PARTENAIRE" as const, id: p.id, nom: p.nom, t: { type: "PARTENAIRE" as const, id: p.id, nom: p.nom, categorie: p.categorie } });
    for (const o of await prisma.organisation.findMany({ where: { actif: true }, select: { id: true, nom: true, type: true }, orderBy: { nom: "asc" } })) entites.push({ type: "ORGANISATION" as const, id: o.id, nom: o.nom, t: { type: "ORGANISATION" as const, id: o.id, nom: o.nom, orgType: o.type } });
    const docs = await prisma.documentEntite.findMany({ where: { titulaireType: { in: ["PARTENAIRE", "ORGANISATION"] } }, orderBy: { version: "desc" } });
    const autres = [];
    for (const e of entites) {
      const types = (await typesApplicables(e.t)).filter((x) => x.obligatoire);
      const etats = types.map((ty) => { const d = docs.find((x) => x.titulaireId === e.id && x.typeDocumentId === ty.id); return etatDocument(d?.dateValidite, !!d, ty.alerteJours).etat; });
      autres.push({ type: e.type, id: e.id, nom: e.nom, attendus: types.length, ok: etats.filter((x) => x === "OK").length, alertes: etats.filter((x) => x !== "OK").length, taux: types.length ? Math.round((etats.filter((x) => x === "OK").length / types.length) * 100) : 100 });
    }
    res.json({ global: kpi(items), cooperatives, entites: autres.sort((a, b) => a.taux - b.taux) });
  }),
);
