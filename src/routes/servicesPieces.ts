/**
 * Services partenaires — pièces jointes paramétrées par opération, formulaires du partenaire,
 * pré-remplissage, pièces fournies avec une demande, réponses récupérables (gestion documentaire),
 * offres cashback et cagnotte des cartes (docs/SERVICES.md).
 */
import { Router, type Request } from "express";
import { unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { Prisma, type CibleService } from "@prisma/client";
import { prisma } from "../db.js";
import { findAllParse, type ParseObject } from "../parse.js";
import { HttpError, requireAuth, requireRole } from "../auth.js";
import { ah } from "../util.js";
import { SAFE_NAME, UPLOAD_DIR, upload } from "../uploads.js";

export const piecesRouter = Router();
piecesRouter.use(requireAuth);

async function acteur(req: Request) {
  // La session est issue de Parse : son id est un objectId Parse, pas un id Prisma.
  const u = req.user!;
  return { role: u.role, nom: u.displayName ?? u.username, cooperativeId: u.cooperativeId, partenaireId: u.partenaireId };
}
async function gere(req: Request, partenaireId: string) {
  const a = await acteur(req);
  if (a.role === "ADMIN" || (a.role === "PARTENAIRE" && a.partenaireId === partenaireId)) return a;
  throw new HttpError(404, "Partenaire introuvable.");
}
const drop = (n?: string | null) => (n && SAFE_NAME.test(n) ? unlink(path.join(UPLOAD_DIR, n)).catch(() => undefined) : undefined);

/* ------------------------------------------------------------------ */
/* Formulaires du partenaire                                            */
/* ------------------------------------------------------------------ */

export const SOURCES: Record<string, string> = {
  "cooperative.nom": "Coopérative — raison sociale",
  "cooperative.sigle": "Coopérative — sigle",
  "cooperative.nif": "Coopérative — NIF",
  "cooperative.stat": "Coopérative — STAT",
  "cooperative.adresse": "Coopérative — adresse",
  "cooperative.telephone": "Coopérative — téléphone",
  "cooperative.email": "Coopérative — email",
  "cooperative.responsable": "Coopérative — responsable légal",
  "cooperative.responsableTelephone": "Coopérative — téléphone du responsable",
  "vehicule.immatriculation": "Véhicule — immatriculation",
  "vehicule.marque": "Véhicule — marque",
  "vehicule.energie": "Véhicule — énergie",
  "vehicule.places": "Véhicule — places",
  "proprietaire.nom": "Propriétaire — nom",
  "proprietaire.cin": "Propriétaire — CIN",
  "proprietaire.telephone": "Propriétaire — téléphone",
  "proprietaire.adresse": "Propriétaire — adresse",
  "date.jour": "Date du jour",
};

const champSchema = z.object({
  cle: z.string().trim().regex(/^[a-z][a-zA-Z0-9_]{1,40}$/, "Clé de champ : lettres et chiffres, commence par une minuscule."),
  libelle: z.string().trim().min(2).max(120),
  type: z.enum(["TEXTE", "ZONE", "NOMBRE", "DATE", "CHOIX", "CASE", "REFERENCE"]),
  reference: z.enum(["VEHICULE", "CHAUFFEUR", "PROPRIETAIRE", "MEMBRE", "ORGANISATION"]).nullable().optional(), // champ REFERENCE : élément de la coopérative
  obligatoire: z.boolean().default(false),
  options: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
  source: z.string().refine((s) => s in SOURCES, "Source de pré-remplissage inconnue.").nullable().optional(),
  aide: z.string().trim().max(200).nullable().optional(),
});
const formulaireSchema = z
  .object({
    code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{2,30}$/, "Code : lettres, chiffres, _ et -."),
    titre: z.string().trim().min(3).max(120),
    description: z.string().trim().max(1000).nullable().optional(),
    champs: z.array(champSchema).min(1, "Ajoutez au moins un champ.").max(60),
    actif: z.boolean().default(true),
  })
  .superRefine((f, ctx) => {
    const cles = f.champs.map((c) => c.cle);
    if (new Set(cles).size !== cles.length) ctx.addIssue({ code: "custom", message: "Deux champs ont la même clé.", path: ["champs"] });
    for (const c of f.champs) if (c.type === "CHOIX" && !c.options?.length) ctx.addIssue({ code: "custom", message: `Le champ « ${c.libelle} » doit proposer des choix.`, path: ["champs"] });
    for (const c of f.champs) if (c.type === "REFERENCE" && !c.reference) ctx.addIssue({ code: "custom", message: `Le champ « ${c.libelle} » : choisissez l'élément de la base (véhicule, personne, organisation).`, path: ["champs"] });
  });
export type Champ = z.infer<typeof champSchema>;

piecesRouter.get(
  "/sources-preremplissage",
  ah(async (_req, res) => {
    res.json(Object.entries(SOURCES).map(([cle, libelle]) => ({ cle, libelle })));
  }),
);

piecesRouter.get(
  "/partenaires/:id/formulaires",
  ah(async (req, res) => {
    const a = await acteur(req);
    const pid = String(req.params.id);
    if (a.role === "PARTENAIRE" && a.partenaireId !== pid) throw new HttpError(404, "Partenaire introuvable.");
    type FormulaireParse = ParseObject & {
      prismaId?: string;
      partenaireId?: string;
      code?: string;
      titre?: string;
      description?: string | null;
      champs?: unknown;
      actif?: boolean;
      createdAtPrisma?: string;
    };
    const formulaires = await findAllParse<FormulaireParse>("FormulairePartenaire", {
      partenaireId: pid,
      ...(a.role === "COOPERATIVE" ? { actif: true } : {}),
    });
    res.json(
      formulaires
        .sort((x, y) => String(x.titre ?? "").localeCompare(String(y.titre ?? "")))
        .map((f) => ({
          ...f,
          // Les routes PieceOperation utilisent encore l'ancien identifiant Prisma.
          id: f.prismaId ?? f.objectId,
          parseObjectId: f.objectId,
          _count: { pieces: 0 },
        })),
    );
  }),
);

piecesRouter.post(
  "/partenaires/:id/formulaires",
  requireRole("ADMIN", "PARTENAIRE"),
  ah(async (req, res) => {
    const pid = String(req.params.id);
    await gere(req, pid);
    const f = formulaireSchema.parse(req.body);
    res.status(201).json(await prisma.formulairePartenaire.create({ data: { ...f, champs: f.champs as Prisma.InputJsonValue, partenaireId: pid } }));
  }),
);

piecesRouter.put(
  "/formulaires/:id",
  requireRole("ADMIN", "PARTENAIRE"),
  ah(async (req, res) => {
    const f0 = await prisma.formulairePartenaire.findUnique({ where: { id: String(req.params.id) } });
    if (!f0) throw new HttpError(404, "Formulaire introuvable.");
    await gere(req, f0.partenaireId);
    const f = formulaireSchema.parse(req.body);
    res.json(await prisma.formulairePartenaire.update({ where: { id: f0.id }, data: { ...f, champs: f.champs as Prisma.InputJsonValue } }));
  }),
);

/* ------------------------------------------------------------------ */
/* Pièces demandées par une opération                                   */
/* ------------------------------------------------------------------ */

export const pieceInclude = {
  typeDocument: { select: { id: true, code: true, libelle: true } },
  formulaire: { select: { id: true, code: true, titre: true, description: true, champs: true } },
} satisfies Prisma.PieceOperationInclude;

piecesRouter.get(
  "/operations/:id/pieces",
  ah(async (req, res) => {
    const op = await prisma.operationService.findUnique({ where: { id: String(req.params.id) } });
    if (!op) throw new HttpError(404, "Opération introuvable.");
    const a = await acteur(req);
    if (a.role === "PARTENAIRE" && a.partenaireId !== op.partenaireId) throw new HttpError(404, "Opération introuvable.");
    res.json(await prisma.pieceOperation.findMany({ where: { operationId: op.id }, include: pieceInclude, orderBy: { ordre: "asc" } }));
  }),
);

const piecesSchema = z.object({
  pieces: z
    .array(
      z
        .object({
          id: z.string().optional(),
          libelle: z.string().trim().min(2, "Nom de la pièce obligatoire.").max(120),
          description: z.string().trim().max(300).nullable().optional(),
          type: z.enum(["DOCUMENT", "MODELE", "FORMULAIRE"]),
          obligatoire: z.boolean().default(true),
          typeDocumentId: z.string().nullable().optional(),
          formulaireId: z.string().nullable().optional(),
          signatureRequise: z.boolean().default(false),
        })
        .refine((p) => p.type !== "FORMULAIRE" || !!p.formulaireId, { message: "Choisissez le formulaire à remplir.", path: ["formulaireId"] }),
    )
    .max(30),
});

/** Le partenaire (ou CPP) définit la liste des pièces d'une opération ; les modèles déjà déposés sont conservés. */
piecesRouter.put(
  "/operations/:id/pieces",
  requireRole("ADMIN", "PARTENAIRE"),
  ah(async (req, res) => {
    const op = await prisma.operationService.findUnique({ where: { id: String(req.params.id) } });
    if (!op) throw new HttpError(404, "Opération introuvable.");
    await gere(req, op.partenaireId);
    const { pieces } = piecesSchema.parse(req.body);
    const formIds = [...new Set(pieces.map((p) => p.formulaireId).filter((x): x is string => !!x))];
    if (formIds.length && (await prisma.formulairePartenaire.count({ where: { id: { in: formIds }, partenaireId: op.partenaireId } })) !== formIds.length) throw new HttpError(400, "Un formulaire n'appartient pas à ce partenaire.");
    const tdIds = [...new Set(pieces.map((p) => p.typeDocumentId).filter((x): x is string => !!x))];
    if (tdIds.length && (await prisma.typeDocument.count({ where: { id: { in: tdIds } } })) !== tdIds.length) throw new HttpError(400, "Type de document inconnu.");
    const existantes = await prisma.pieceOperation.findMany({ where: { operationId: op.id } });
    const garder = new Set(pieces.map((p) => p.id).filter(Boolean));
    const supprimees = existantes.filter((e) => !garder.has(e.id));
    await prisma.$transaction(async (tx) => {
      await tx.pieceOperation.deleteMany({ where: { id: { in: supprimees.map((s) => s.id) } } });
      for (const [ordre, { id, ...p }] of pieces.entries()) {
        const data = { ...p, ordre, typeDocumentId: p.typeDocumentId ?? null, formulaireId: p.type === "FORMULAIRE" ? p.formulaireId ?? null : null, signatureRequise: p.type === "FORMULAIRE" && p.signatureRequise };
        if (id && existantes.some((e) => e.id === id)) await tx.pieceOperation.update({ where: { id }, data });
        else await tx.pieceOperation.create({ data: { ...data, operationId: op.id } });
      }
      // ancien mécanisme (liste de noms) remplacé par les pièces paramétrées
      if (pieces.length) await tx.operationService.update({ where: { id: op.id }, data: { piecesRequises: [] } });
    });
    for (const s of supprimees) await drop(s.modeleFichier);
    res.json(await prisma.pieceOperation.findMany({ where: { operationId: op.id }, include: pieceInclude, orderBy: { ordre: "asc" } }));
  }),
);

/** Modèle à télécharger (contrat, spécimen de signature…) déposé par le partenaire. */
piecesRouter.post(
  "/pieces/:id/modele",
  requireRole("ADMIN", "PARTENAIRE"),
  upload.single("fichier"),
  ah(async (req, res) => {
    try {
      const p = await prisma.pieceOperation.findUnique({ where: { id: String(req.params.id) }, include: { operation: true } });
      if (!p) throw new HttpError(404, "Pièce introuvable.");
      await gere(req, p.operation.partenaireId);
      if (!req.file) throw new HttpError(400, "Joignez le fichier du modèle.");
      await prisma.pieceOperation.update({ where: { id: p.id }, data: { modeleFichier: req.file.filename, modeleOriginal: req.file.originalname.slice(0, 120) } });
      await drop(p.modeleFichier);
      res.json({ modeleFichier: req.file.filename });
    } catch (e) {
      await drop(req.file?.filename);
      throw e;
    }
  }),
);

/* ------------------------------------------------------------------ */
/* Pré-remplissage des formulaires                                      */
/* ------------------------------------------------------------------ */

export async function valeursSources(cooperativeId: string, cible: CibleService, refId: string | null) {
  const c = await prisma.cooperative.findUnique({ where: { id: cooperativeId } });
  const v: Record<string, string> = {
    "cooperative.nom": c?.name ?? "",
    "cooperative.sigle": c?.sigle ?? "",
    "cooperative.nif": c?.nif ?? "",
    "cooperative.stat": c?.stat ?? "",
    "cooperative.adresse": c?.address ?? "",
    "cooperative.telephone": c?.phone ?? "",
    "cooperative.email": c?.email ?? "",
    "cooperative.responsable": c?.responsableNom ?? "",
    "cooperative.responsableTelephone": c?.responsableTelephone ?? "",
    "date.jour": new Date().toISOString().slice(0, 10),
  };
  if (cible === "VEHICULE" && refId) {
    const veh = await prisma.vehicule.findFirst({ where: { id: refId, cooperativeId }, include: { proprietaire: true } });
    if (veh) {
      Object.assign(v, { "vehicule.immatriculation": veh.numero, "vehicule.marque": veh.marque ?? "", "vehicule.energie": veh.energie ?? "", "vehicule.places": String(veh.placeMax) });
      if (veh.proprietaire) Object.assign(v, { "proprietaire.nom": veh.proprietaire.nom, "proprietaire.cin": veh.proprietaire.cin ?? "", "proprietaire.telephone": veh.proprietaire.telephone ?? "", "proprietaire.adresse": veh.proprietaire.adresse ?? "" });
    }
  }
  if (cible === "PROPRIETAIRE" && refId) {
    const p = await prisma.proprietaire.findFirst({ where: { id: refId, cooperativeId } });
    if (p) Object.assign(v, { "proprietaire.nom": p.nom, "proprietaire.cin": p.cin ?? "", "proprietaire.telephone": p.telephone ?? "", "proprietaire.adresse": p.adresse ?? "" });
  }
  return v;
}

piecesRouter.get(
  "/operations/:id/preremplissage",
  requireRole("COOPERATIVE"),
  ah(async (req, res) => {
    const op = await prisma.operationService.findUnique({ where: { id: String(req.params.id) } });
    if (!op) throw new HttpError(404, "Opération introuvable.");
    const refId = typeof req.query.refId === "string" ? req.query.refId : null;
    res.json(await valeursSources(req.user!.cooperativeId!, op.cible, refId));
  }),
);

/** Valide les valeurs d'un formulaire (champs obligatoires, types). */
export function verifierValeurs(champs: Champ[], valeurs: Record<string, unknown>, titre: string) {
  const out: Record<string, string | number | boolean | null> = {};
  for (const c of champs) {
    const v = valeurs[c.cle];
    const vide = v === undefined || v === null || v === "" || v === false;
    if (c.obligatoire && vide) throw new HttpError(400, `${titre} : le champ « ${c.libelle} » est obligatoire.`);
    if (vide) {
      out[c.cle] = c.type === "CASE" ? false : null;
      continue;
    }
    if (c.type === "NOMBRE" && Number.isNaN(Number(v))) throw new HttpError(400, `${titre} : « ${c.libelle} » doit être un nombre.`);
    if (c.type === "DATE" && !/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw new HttpError(400, `${titre} : « ${c.libelle} » doit être une date.`);
    if (c.type === "CHOIX" && !c.options?.includes(String(v))) throw new HttpError(400, `${titre} : choix invalide pour « ${c.libelle} ».`);
    out[c.cle] = c.type === "NOMBRE" ? Number(v) : c.type === "CASE" ? Boolean(v) : String(v).slice(0, 2000);
    if (c.type === "REFERENCE" && typeof valeurs[`${c.cle}__id`] === "string") out[`${c.cle}__id`] = valeurs[`${c.cle}__id`] as string;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Éléments de la base (champs REFERENCE) et documents du dossier       */
/* ------------------------------------------------------------------ */

export type TypeReference = "VEHICULE" | "CHAUFFEUR" | "PROPRIETAIRE" | "MEMBRE" | "ORGANISATION";

/** Éléments de la coopérative proposés dans un champ « élément de la base » (id + libellé). */
export async function elementsReference(cooperativeId: string, type: TypeReference, q = "", ids?: string[]) {
  const nom = q ? { contains: q, mode: "insensitive" as const } : undefined;
  const parId = ids ? { id: { in: ids } } : {};
  switch (type) {
    case "VEHICULE":
      return (await prisma.vehicule.findMany({ where: { cooperativeId, ...parId, ...(nom ? { numero: nom } : {}) }, select: { id: true, numero: true, marque: true, placeMax: true }, orderBy: { numero: "asc" }, take: 300 }))
        .map((v) => ({ id: v.id, libelle: v.numero, detail: [v.marque, `${v.placeMax} places`].filter(Boolean).join(" · ") }));
    case "CHAUFFEUR":
      return (await prisma.chauffeur.findMany({ where: { cooperativeId, ...parId, ...(nom ? { OR: [{ nom }, { prenom: nom }] } : {}) }, select: { id: true, nom: true, prenom: true, fonction: true, telephone: true }, orderBy: { nom: "asc" }, take: 300 }))
        .map((c) => ({ id: c.id, libelle: [c.nom, c.prenom].filter(Boolean).join(" "), detail: c.fonction === "RECEVEUR" ? "Receveur" : "Chauffeur" }));
    case "PROPRIETAIRE":
      return (await prisma.proprietaire.findMany({ where: { cooperativeId, ...parId, ...(nom ? { nom } : {}) }, select: { id: true, nom: true, cin: true }, orderBy: { nom: "asc" }, take: 300 }))
        .map((p) => ({ id: p.id, libelle: p.nom, detail: p.cin ? `CIN ${p.cin}` : "" }));
    case "MEMBRE":
      return (await prisma.membreBureau.findMany({ where: { cooperativeId, ...parId, ...(nom ? { OR: [{ nom }, { prenom: nom }] } : {}) }, select: { id: true, nom: true, prenom: true, fonction: true }, orderBy: { nom: "asc" }, take: 300 }))
        .map((m) => ({ id: m.id, libelle: [m.nom, m.prenom].filter(Boolean).join(" "), detail: String(m.fonction).toLowerCase().replace(/_/g, " ") }));
    case "ORGANISATION":
      return (await prisma.rattachement.findMany({ where: { cooperativeId, ...(ids ? { organisationId: { in: ids } } : {}), ...(nom ? { organisation: { nom } } : {}) }, select: { organisation: { select: { id: true, nom: true, sigle: true, type: true } } } }))
        .map((r) => ({ id: r.organisation.id, libelle: r.organisation.nom, detail: r.organisation.sigle ?? "" }));
  }
}

/**
 * Champs « élément de la base » : l'identifiant choisi (cle__id) doit appartenir à la coopérative ;
 * la valeur lisible (libellé) est recalculée côté serveur.
 */
export async function resoudreReferences(cooperativeId: string, champs: Champ[], valeurs: Record<string, unknown>, titre: string) {
  const out = { ...valeurs };
  for (const c of champs.filter((x) => x.type === "REFERENCE" && x.reference)) {
    const id = out[`${c.cle}__id`];
    if (typeof id !== "string" || !id) {
      delete out[`${c.cle}__id`];
      out[c.cle] = null;
      continue;
    }
    const [el] = await elementsReference(cooperativeId, c.reference as TypeReference, "", [id]);
    if (!el) throw new HttpError(400, `${titre} : « ${c.libelle} » ne correspond à aucun élément de votre coopérative.`);
    out[c.cle] = el.libelle;
  }
  return out;
}

piecesRouter.get(
  "/references",
  requireRole("COOPERATIVE"),
  ah(async (req, res) => {
    const type = z.enum(["VEHICULE", "CHAUFFEUR", "PROPRIETAIRE", "MEMBRE", "ORGANISATION"]).parse(req.query.type);
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 60) : "";
    res.json(await elementsReference(req.user!.cooperativeId!, type, q));
  }),
);

interface DocDossier { source: "VEHICULE" | "MEMBRE" | "COOPERATIVE"; id: string; libelle: string; version: number; numero: string | null; dateValidite: Date | null; fichier: string | null; ajouteLe: Date }

/**
 * Dernière version du document d'un type donné dans le dossier de l'objet de la demande :
 * véhicule (papiers versionnés), chauffeur / propriétaire / membre (documents des membres), coopérative (documents V2).
 */
export async function documentDossier(cooperativeId: string, cible: CibleService, refId: string, typeDocumentId: string): Promise<DocDossier | null> {
  const td = await prisma.typeDocument.findUnique({ where: { id: typeDocumentId } });
  if (!td) return null;
  if (cible === "VEHICULE" && td.cible === "VEHICULE") {
    const v = await prisma.vehicule.findFirst({ where: { id: refId, cooperativeId }, select: { id: true } });
    if (!v) return null;
    if (td.typeVehicule && td.typeVehicule !== "AUTRE") {
      const x = await prisma.documentVersion.findFirst({ where: { vehiculeId: v.id, type: td.typeVehicule }, orderBy: { version: "desc" } });
      if (x) return { source: "VEHICULE", id: x.id, libelle: x.libelle ?? td.libelle, version: x.version, numero: x.numero, dateValidite: x.dateValidite, fichier: x.fichier, ajouteLe: x.createdAt };
    }
    const m = await prisma.membreDocument.findFirst({ where: { cooperativeId, titulaireType: "VEHICULE", titulaireId: v.id, typeDocumentId: td.id }, orderBy: { version: "desc" } });
    return m ? { source: "MEMBRE", id: m.id, libelle: m.libelle, version: m.version, numero: m.numero, dateValidite: m.dateValidite, fichier: m.fichier, ajouteLe: m.createdAt } : null;
  }
  if ((cible === "CHAUFFEUR" || cible === "PROPRIETAIRE" || cible === "MEMBRE") && td.cible === cible) {
    const m = await prisma.membreDocument.findFirst({ where: { cooperativeId, titulaireType: cible, titulaireId: refId, typeDocumentId: td.id }, orderBy: { version: "desc" } });
    return m ? { source: "MEMBRE", id: m.id, libelle: m.libelle, version: m.version, numero: m.numero, dateValidite: m.dateValidite, fichier: m.fichier, ajouteLe: m.createdAt } : null;
  }
  if (cible === "COOPERATIVE" && td.cible === "COOPERATIVE") {
    const e = await prisma.documentEntite.findFirst({ where: { titulaireType: "COOPERATIVE", titulaireId: cooperativeId, typeDocumentId: td.id }, orderBy: { version: "desc" } });
    return e ? { source: "COOPERATIVE", id: e.id, libelle: e.libelle, version: e.version, numero: e.numero, dateValidite: e.dateValidite, fichier: e.fichier, ajouteLe: e.createdAt } : null;
  }
  return null;
}

/** Vue publique : jamais le nom de fichier ; lien servi par la demande (toujours la dernière version). */
function dossierPublic(d: DocDossier | null, demandeId: string, pieceId: string) {
  if (!d) return null;
  return { libelle: d.libelle, version: d.version, numero: d.numero, dateValidite: d.dateValidite, ajouteLe: d.ajouteLe, disponible: !!d.fichier, url: d.fichier ? `/api/services/demandes/${demandeId}/pieces/${pieceId}/document` : null };
}

/** Avant l'envoi d'une demande : documents du dossier disponibles pour chaque pièce de l'opération. */
piecesRouter.get(
  "/operations/:id/dossier",
  requireRole("COOPERATIVE"),
  ah(async (req, res) => {
    const op = await prisma.operationService.findUnique({ where: { id: String(req.params.id) }, include: { pieces: true } });
    if (!op) throw new HttpError(404, "Opération introuvable.");
    const refId = typeof req.query.refId === "string" && req.query.refId ? req.query.refId : req.user!.cooperativeId!;
    const out: Record<string, { libelle: string; version: number; numero: string | null; dateValidite: Date | null; disponible: boolean }> = {};
    for (const p of op.pieces.filter((x) => x.type !== "FORMULAIRE" && x.typeDocumentId)) {
      const d = await documentDossier(req.user!.cooperativeId!, op.cible, refId, p.typeDocumentId!);
      if (d) out[p.id] = { libelle: d.libelle, version: d.version, numero: d.numero, dateValidite: d.dateValidite, disponible: !!d.fichier };
    }
    res.json(out);
  }),
);

/* ------------------------------------------------------------------ */
/* Pièces fournies avec une demande                                     */
/* ------------------------------------------------------------------ */

async function demandeDeLaCoop(req: Request) {
  const a = await acteur(req);
  const d = await prisma.demandeService.findFirst({ where: { id: String(req.params.id), ...(a.role === "ADMIN" ? {} : { cooperativeId: a.cooperativeId ?? "__aucune__" }) } });
  if (!d) throw new HttpError(404, "Demande introuvable.");
  if (!["SOUMISE", "EN_COURS"].includes(d.statut)) throw new HttpError(409, "Cette demande n'accepte plus de pièces.");
  const piece = await prisma.pieceOperation.findFirst({ where: { id: String(req.params.pieceId), operationId: d.operationId }, include: pieceInclude });
  if (!piece) throw new HttpError(404, "Pièce non demandée par cette opération.");
  return { a, d, piece };
}

piecesRouter.post(
  "/demandes/:id/pieces/:pieceId",
  requireRole("COOPERATIVE", "ADMIN"),
  upload.single("fichier"),
  ah(async (req, res) => {
    try {
      const { a, d, piece } = await demandeDeLaCoop(req);
      if (!req.file) throw new HttpError(400, "Joignez le fichier.");
      const ex = await prisma.demandePiece.findUnique({ where: { demandeId_pieceId: { demandeId: d.id, pieceId: piece.id } } });
      const data = { fichier: req.file.filename, original: req.file.originalname.slice(0, 120), auteurNom: a.nom, lienDossier: false };
      const r = ex ? await prisma.demandePiece.update({ where: { id: ex.id }, data }) : await prisma.demandePiece.create({ data: { ...data, demandeId: d.id, pieceId: piece.id, libelle: piece.libelle, type: piece.type } });
      await drop(ex?.fichier);
      res.status(201).json(r);
    } catch (e) {
      await drop(req.file?.filename);
      throw e;
    }
  }),
);

/** Pièce = document du dossier de l'objet : le partenaire verra toujours sa dernière version. */
piecesRouter.post(
  "/demandes/:id/pieces/:pieceId/dossier",
  requireRole("COOPERATIVE", "ADMIN"),
  ah(async (req, res) => {
    const { a, d, piece } = await demandeDeLaCoop(req);
    if (piece.type === "FORMULAIRE" || !piece.typeDocumentId) throw new HttpError(400, "Cette pièce n'est pas un document du dossier.");
    const doc = await documentDossier(d.cooperativeId, d.cible, d.refId, piece.typeDocumentId);
    if (!doc?.fichier) throw new HttpError(409, `Aucun document « ${piece.typeDocument?.libelle ?? piece.libelle} » avec fichier dans le dossier : joignez le fichier.`);
    const ex = await prisma.demandePiece.findUnique({ where: { demandeId_pieceId: { demandeId: d.id, pieceId: piece.id } } });
    const data = { lienDossier: true, fichier: null, original: null, auteurNom: a.nom };
    const r = ex ? await prisma.demandePiece.update({ where: { id: ex.id }, data }) : await prisma.demandePiece.create({ data: { ...data, demandeId: d.id, pieceId: piece.id, libelle: piece.libelle, type: piece.type } });
    await drop(ex?.fichier);
    res.status(201).json(r);
  }),
);

/** Document lié au dossier : servi à la coopérative, au partenaire (ou à l'intermédiaire agréé) et à CPP, toujours dans sa dernière version. */
piecesRouter.get(
  "/demandes/:id/pieces/:pieceId/document",
  ah(async (req, res) => {
    const u = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id }, select: { role: true, cooperativeId: true, partenaireId: true, organisationId: true } });
    const d = await prisma.demandeService.findUnique({ where: { id: String(req.params.id) }, include: { operation: { select: { accord: { select: { mandataireId: true } } } } } });
    const autorise = !!d && (u.role === "ADMIN" || d.cooperativeId === u.cooperativeId || d.partenaireId === u.partenaireId || (!!u.organisationId && d.operation.accord?.mandataireId === u.organisationId));
    if (!d || !autorise) throw new HttpError(404, "Document introuvable.");
    const dp = await prisma.demandePiece.findUnique({ where: { demandeId_pieceId: { demandeId: d.id, pieceId: String(req.params.pieceId) } }, include: { piece: true } });
    if (!dp?.lienDossier || !dp.piece?.typeDocumentId) throw new HttpError(404, "Document introuvable.");
    const doc = await documentDossier(d.cooperativeId, d.cible, d.refId, dp.piece.typeDocumentId);
    if (!doc?.fichier || !SAFE_NAME.test(doc.fichier)) throw new HttpError(404, "Le document n'a plus de fichier dans le dossier.");
    res.setHeader("Cache-Control", "private, no-store"); // toujours la dernière version
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.sendFile(doc.fichier, { root: UPLOAD_DIR });
  }),
);

piecesRouter.put(
  "/demandes/:id/pieces/:pieceId/valeurs",
  requireRole("COOPERATIVE", "ADMIN"),
  ah(async (req, res) => {
    const { a, d, piece } = await demandeDeLaCoop(req);
    if (piece.type !== "FORMULAIRE" || !piece.formulaire) throw new HttpError(400, "Cette pièce n'est pas un formulaire.");
    const champs = piece.formulaire.champs as unknown as Champ[];
    const brutes = await resoudreReferences(d.cooperativeId, champs, z.record(z.string(), z.unknown()).parse(req.body?.valeurs ?? {}), piece.formulaire.titre);
    const valeurs = verifierValeurs(champs, brutes, piece.formulaire.titre);
    const ex = await prisma.demandePiece.findUnique({ where: { demandeId_pieceId: { demandeId: d.id, pieceId: piece.id } } });
    res.json(
      ex
        ? await prisma.demandePiece.update({ where: { id: ex.id }, data: { valeurs, auteurNom: a.nom } })
        : await prisma.demandePiece.create({ data: { demandeId: d.id, pieceId: piece.id, libelle: piece.libelle, type: piece.type, valeurs, auteurNom: a.nom } }),
    );
  }),
);

/** État des pièces d'une demande : demandées / fournies / manquantes ; document du dossier proposé ou lié (dernière version). */
export async function etatPieces(demandeId: string, operationId: string) {
  const [pieces, fournies, demande] = await Promise.all([
    prisma.pieceOperation.findMany({ where: { operationId }, include: pieceInclude, orderBy: { ordre: "asc" } }),
    prisma.demandePiece.findMany({ where: { demandeId } }),
    prisma.demandeService.findUniqueOrThrow({ where: { id: demandeId }, select: { cooperativeId: true, cible: true, refId: true } }),
  ]);
  const lignes = [];
  for (const p of pieces) {
    const f = fournies.find((x) => x.pieceId === p.id) ?? null;
    const dossier = p.type !== "FORMULAIRE" && p.typeDocumentId ? await documentDossier(demande.cooperativeId, demande.cible, demande.refId, p.typeDocumentId) : null;
    const lie = !!f?.lienDossier;
    const complete = p.type === "FORMULAIRE" ? !!f?.valeurs && (!p.signatureRequise || !!f?.fichier) : lie ? !!dossier?.fichier : !!f?.fichier;
    lignes.push({ piece: p, fournie: f ? { ...f, document: lie ? dossierPublic(dossier, demandeId, p.id) : null } : null, dossier: dossierPublic(dossier, demandeId, p.id), complete });
  }
  return { lignes, manquantes: lignes.filter((l) => l.piece.obligatoire && !l.complete).map((l) => l.piece.libelle) };
}

/* ------------------------------------------------------------------ */
/* Gestion documentaire du partenaire : réponses aux formulaires        */
/* ------------------------------------------------------------------ */

piecesRouter.get(
  "/partenaires/:id/formulaires-recus",
  requireRole("ADMIN", "PARTENAIRE"),
  ah(async (req, res) => {
    const pid = String(req.params.id);
    await gere(req, pid);
    const formulaireId = typeof req.query.formulaireId === "string" && req.query.formulaireId ? req.query.formulaireId : undefined;
    const items = await prisma.demandePiece.findMany({
      where: { type: "FORMULAIRE", valeurs: { not: Prisma.AnyNull }, demande: { partenaireId: pid }, ...(formulaireId ? { piece: { formulaireId } } : {}) },
      include: { piece: { select: { formulaire: { select: { id: true, titre: true, champs: true } } } }, demande: { select: { id: true, numero: true, statut: true, libelleCible: true, cooperative: { select: { name: true } }, operation: { select: { libelle: true } } } } },
      orderBy: { updatedAt: "desc" },
      take: 500,
    });
    res.json(items);
  }),
);

/* ------------------------------------------------------------------ */
/* Cagnotte des cartes (cashback)                                       */
/* ------------------------------------------------------------------ */

async function cartesWhere(req: Request, partenaireId: string): Promise<Prisma.MembreServiceWhereInput> {
  const a = await acteur(req);
  const base: Prisma.MembreServiceWhereInput = { adhesion: { partenaireId }, actif: true };
  if (a.role === "ADMIN") return base;
  if (a.role === "PARTENAIRE" && a.partenaireId === partenaireId) return base;
  if (a.role === "COOPERATIVE") return { ...base, adhesion: { partenaireId, cooperativeId: a.cooperativeId! } };
  throw new HttpError(404, "Partenaire introuvable.");
}

piecesRouter.get(
  "/partenaires/:id/cagnotte",
  ah(async (req, res) => {
    const pid = String(req.params.id);
    const cartes = await prisma.membreService.findMany({
      where: await cartesWhere(req, pid),
      include: { operation: { select: { libelle: true } }, adhesion: { select: { cooperative: { select: { id: true, name: true } } } }, cagnotte: { orderBy: { createdAt: "desc" }, take: 20 } },
      orderBy: { libelle: "asc" },
    });
    const soldes = await prisma.cagnotteMouvement.groupBy({ by: ["membreServiceId", "sens"], where: { membreServiceId: { in: cartes.map((c) => c.id) } }, _sum: { montant: true } });
    const solde = (id: string) => soldes.filter((s) => s.membreServiceId === id).reduce((t, s) => t + (s.sens === "CREDIT" ? 1 : -1) * (s._sum.montant ?? 0), 0);
    res.json(cartes.map((c) => ({ id: c.id, libelle: c.libelle, cible: c.cible, operation: c.operation.libelle, cooperative: c.adhesion.cooperative, depuis: c.depuis, solde: solde(c.id), mouvements: c.cagnotte })));
  }),
);

async function carteDuPartenaire(req: Request, pid: string, membreServiceId: string) {
  const a = await gere(req, pid);
  const c = await prisma.membreService.findFirst({ where: { id: membreServiceId, actif: true, adhesion: { partenaireId: pid } }, include: { adhesion: true } });
  if (!c) throw new HttpError(404, "Carte introuvable.");
  return { a, c };
}

/** Achat d'un produit en offre (lubrifiant, lave-glace…) : cashback crédité sur la cagnotte de la carte. */
piecesRouter.post(
  "/partenaires/:id/cagnotte/achats",
  requireRole("ADMIN", "PARTENAIRE"),
  ah(async (req, res) => {
    const pid = String(req.params.id);
    const b = z.object({ membreServiceId: z.string(), offreId: z.string(), produit: z.string().trim().max(60).optional(), montantAchat: z.coerce.number().int().min(1, "Montant de l'achat obligatoire.").max(100_000_000), pointVenteId: z.string().nullable().optional() }).parse(req.body);
    const { a, c } = await carteDuPartenaire(req, pid, b.membreServiceId);
    const o = await prisma.offrePartenaire.findFirst({ where: { id: b.offreId, partenaireId: pid, actif: true, cashbackPourcent: { gt: 0 } }, include: { pointsVente: { select: { id: true } } } });
    if (o && b.pointVenteId && !o.tousPointsVente && !o.pointsVente.some((x) => x.id === b.pointVenteId)) throw new HttpError(400, "Cette offre n'est pas valable dans ce point de vente.");
    if (!o) throw new HttpError(400, "Offre cashback introuvable.");
    const j = new Date();
    if ((o.dateDebut && o.dateDebut > j) || (o.dateFin && o.dateFin < j)) throw new HttpError(409, "Cette offre n'est pas en cours.");
    if (b.produit && o.produits.length && !o.produits.includes(b.produit)) throw new HttpError(400, "Ce produit n'est pas couvert par l'offre.");
    const montant = Math.round((b.montantAchat * (o.cashbackPourcent ?? 0)) / 100);
    res.status(201).json(
      await prisma.cagnotteMouvement.create({
        data: { partenaireId: pid, cooperativeId: c.adhesion.cooperativeId, membreServiceId: c.id, sens: "CREDIT", montant, achatMontant: b.montantAchat, produit: b.produit ?? null, offreId: o.id, pointVenteId: b.pointVenteId ?? null, libelle: `Cashback ${o.cashbackPourcent} % — ${o.titre}`, auteurNom: a.nom },
      }),
    );
  }),
);

/** Utilisation de la cagnotte pour un achat futur (dans la limite du solde). */
piecesRouter.post(
  "/partenaires/:id/cagnotte/utilisations",
  requireRole("ADMIN", "PARTENAIRE"),
  ah(async (req, res) => {
    const pid = String(req.params.id);
    const b = z.object({ membreServiceId: z.string(), montant: z.coerce.number().int().min(1), libelle: z.string().trim().min(2).max(120).default("Achat payé avec la cagnotte"), pointVenteId: z.string().nullable().optional() }).parse(req.body);
    const { a, c } = await carteDuPartenaire(req, pid, b.membreServiceId);
    const res2 = await prisma.$transaction(async (tx) => {
      const s = await tx.cagnotteMouvement.groupBy({ by: ["sens"], where: { membreServiceId: c.id }, _sum: { montant: true } });
      const solde = s.reduce((t, x) => t + (x.sens === "CREDIT" ? 1 : -1) * (x._sum.montant ?? 0), 0);
      if (b.montant > solde) throw new HttpError(409, `Solde de la cagnotte insuffisant (${solde.toLocaleString("fr-FR")} Ar).`);
      return tx.cagnotteMouvement.create({ data: { partenaireId: pid, cooperativeId: c.adhesion.cooperativeId, membreServiceId: c.id, sens: "DEBIT", montant: b.montant, pointVenteId: b.pointVenteId ?? null, libelle: b.libelle, auteurNom: a.nom } });
    });
    res.status(201).json(res2);
  }),
);
