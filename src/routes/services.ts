/**
 * Services partenaires (docs/SERVICES.md) — carburant, assurance, banque, santé, administratif, loisirs…
 * - super admin : partenaires (photo, règlement, conditions, pièces d'adhésion), opérations, comptes partenaires, rapport ;
 * - partenaire : validation des adhésions, traitement des demandes (échanges, notes, justificatifs, documents) ;
 * - coopérative : adhésion guidée (lecture, pièces, signature par code), demandes, paiement en ligne ou en caisse de gare.
 */
import { Router, type Request } from "express";
import { createHash, randomInt } from "node:crypto";
import { unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { lieuSchema, resoudreLieu } from "./locaux.js";
import { Prisma } from "@prisma/client";
import type { CibleService, CommissionMode, DocumentType, OperationService, Role } from "@prisma/client";
import { prisma } from "../db.js";
import { coopScope, HttpError, requireAuth, requireRole } from "../auth.js";
import { ah, parseDay } from "../util.js";
import { SAFE_NAME, UPLOAD_DIR, upload, uploadPlusieurs } from "../uploads.js";
import { motDePasseTemporaire } from "./organisations.js";
import { etatPieces, pieceInclude, resoudreReferences, verifierValeurs, type Champ } from "./servicesPieces.js";
import { creneaux, inscrireRendezVous } from "./rendezvous.js";
import { emettre } from "./membres.js";
import { commandeDepuisDemande, suivreDemande } from "./materiel.js";
import { activiteSchema, NOM_ACTIVITE, partenairePourActivites } from "../activites.js";
import { createParse, findAllParse, isParseAuthConfigured, updateParse, type ParseObject } from "../parse.js";
import { persistAdelyaCooperative } from "../adelya.js";

/** Opérations générées par le back office (le quitus, créé à la clôture du départ) : ni demandées ni traitées à la main. */
const OPERATIONS_BACK_OFFICE = ["QUITUS"];
import type { LigneType } from "@prisma/client";

const statutAdhesionParse = (value: unknown) => {
  const key = String(value ?? "").trim().toUpperCase().normalize("NFD").replace(/[\\u0300-\\u036f]/g, "").replace(/[\\s-]+/g, "_");
  const aliases: Record<string, string> = {
    ACTIF: "ACTIVE",
    EN_ATTENTE: "EN_ATTENTE_SIGNATURE",
    EN_ATTENTE_SIGNATURE: "EN_ATTENTE_SIGNATURE",
    EN_ATTENTE_VALIDATION: "EN_ATTENTE_VALIDATION",
    REJETE: "REJETEE",
    SUSPENDU: "SUSPENDUE",
    RESILIE: "RESILIEE",
  };
  return aliases[key] ?? (['BROUILLON', 'EN_ATTENTE_SIGNATURE', 'EN_ATTENTE_VALIDATION', 'ACTIVE', 'REJETEE', 'SUSPENDUE', 'RESILIEE'].includes(key) ? key : "BROUILLON");
};

const parseDateValue = (value: unknown) => {
  if (value && typeof value === "object" && "iso" in value) return String((value as { iso?: unknown }).iso ?? "");
  return value ?? null;
};

/** Parse peut stocker une relation comme texte ou pointeur Parse. */
const parseRefValues = (value: unknown) => {
  if (typeof value === "string" || typeof value === "number") return [String(value)];
  if (value && typeof value === "object") {
    const ref = value as { objectId?: unknown };
    return typeof ref.objectId === "string" ? [ref.objectId] : [];
  }
  return [];
};

const statutAdhesionObjet = (value: Record<string, any>) => {
  const statut = statutAdhesionParse(value.statut);
  // Certaines anciennes adhésions Parse ont enregistré signeLe sans mettre à
  // jour statut. Une adhésion signée non validée doit être présentée au partenaire.
  if (["BROUILLON", "EN_ATTENTE_SIGNATURE"].includes(statut) && value.valideeLe) return "ACTIVE";
  if (["BROUILLON", "EN_ATTENTE_SIGNATURE"].includes(statut) && value.signeLe && !value.valideeLe) return "EN_ATTENTE_VALIDATION";
  return statut;
};

export const servicesRouter = Router();
servicesRouter.use(requireAuth);

const SECRET = process.env.JWT_SECRET ?? "dev-secret";
const CODE_VALIDITE_MIN = 10;
const MAX_TENTATIVES = 5;
const CATEGORIES = ["CARBURANT", "ASSURANCE", "BANQUE", "SANTE", "ADMINISTRATIF", "LOISIRS", "COLIS", "RH", "CONTROLE_TECHNIQUE", "AUTRE"] as const;
const CIBLES = ["COOPERATIVE", "CHAUFFEUR", "PROPRIETAIRE", "VEHICULE", "MEMBRE"] as const;
const DOC_SUIVIS: DocumentType[] = ["ASSURANCE", "LICENCE", "CARTE_GRISE", "VISITE_TECHNIQUE"];
const optStr = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v === undefined ? undefined : v ? v : null));
type Fichiers = Record<string, Express.Multer.File[]> | undefined;

/* ================================================================== */
/* Outils                                                               */
/* ================================================================== */

interface Acteur {
  role: Role;
  nom: string;
  cooperativeId: string | null;
  partenaireId: string | null;
  organisationId: string | null;
}

async function acteur(req: Request): Promise<Acteur> {
  // L'authentification utilise désormais Parse : req.user.id est l'objectId
  // Parse et ne peut donc plus être recherché dans prisma.user.
  const u = req.user!;
  return {
    role: u.role,
    nom: u.displayName ?? u.username,
    cooperativeId: u.cooperativeId,
    partenaireId: u.partenaireId,
    organisationId: u.organisationId,
  };
}

/** Partenaire de l'utilisateur (rôle PARTENAIRE) ou partenaire demandé (admin). */
async function partenaireGere(req: Request, partenaireId: string) {
  const a = await acteur(req);
  if (a.role === "ADMIN") return a;
  if (a.role === "PARTENAIRE" && a.partenaireId) {
    if (a.partenaireId === partenaireId) return a;
  }
  throw new HttpError(404, "Partenaire introuvable.");
}

/**
 * Gestionnaire d'une demande : le partenaire, le super admin, ou l'organisation intermédiaire agréée
 * de l'accord de distribution (elle établit les contrats pour le partenaire).
 */
async function gestionnaireDemande(req: Request, d: { partenaireId: string; operation: { accord: { mandataireId: string | null; mandataire?: { nom: string; sigle: string | null } | null } | null } }) {
  const a = await acteur(req);
  if (a.role === "ORGANISATION" && a.organisationId && d.operation.accord?.mandataireId === a.organisationId) return { ...a, nom: `${a.nom} (intermédiaire agréé)` };
  return partenaireGere(req, d.partenaireId);
}

const etape = (libelle: string, auteurNom: string) => ({ date: new Date().toISOString(), libelle, auteur: auteurNom });
const hashCode = (adhesionId: string, code: string) => createHash("sha256").update(`${SECRET}|${adhesionId}|${code}`).digest("hex");
const masquer = (d: string | null) => (!d ? null : d.includes("@") ? d.replace(/^(.{2}).*(@.*)$/, "$1***$2") : d.replace(/.(?=.{3})/g, "•"));
async function supprimerFichier(name?: string | null) {
  if (name && SAFE_NAME.test(name)) await unlink(path.join(UPLOAD_DIR, name)).catch(() => undefined);
}
const tousFichiers = (f: Fichiers | Express.Multer.File[] | undefined) => (Array.isArray(f) ? f : Object.values(f ?? {}).flat());

/** Date de fin d'une prestation : date de réalisation + durée de l'opération (null sans durée). */
export function finPrestation(realisee: Date, op: { dureeValeur: number | null; dureeUnite: "JOURS" | "MOIS" | "ANNEES" | null }) {
  if (!op.dureeValeur || !op.dureeUnite) return null;
  const d = new Date(realisee);
  if (op.dureeUnite === "JOURS") d.setUTCDate(d.getUTCDate() + op.dureeValeur);
  else d.setUTCMonth(d.getUTCMonth() + op.dureeValeur * (op.dureeUnite === "ANNEES" ? 12 : 1));
  return d;
}
const DUREE_TXT = { JOURS: "jour(s)", MOIS: "mois", ANNEES: "an(s)" } as const;
const jourMg = (d: Date) => d.toLocaleDateString("fr-FR", { timeZone: "Indian/Antananarivo", day: "numeric", month: "long", year: "numeric" });

/**
 * Assurance voyageur : à la validation de la demande d'activation (demande de publication), l'option est publiée
 * dans les options de voyage de la coopérative (prix public = prix du partenaire + parts coopérative, gare, CPP).
 */
async function publierOptionVoyage(tx: Prisma.TransactionClient, cooperativeId: string, op: { id: string; optionVoyage: Prisma.JsonValue }, partenaire: { id: string; nom: string }, mandataireId: string | null, commissionCoopPar: "PARTENAIRE" | "MANDATAIRE" = "MANDATAIRE") {
  const c = optionVoyageSchema.parse(op.optionVoyage);
  const prix = c.prixPartenaire + c.partCooperative + c.partGare + c.partCpp;
  const repartition = { partenaireId: partenaire.id, mandataireId, commissionCoopPar, partenaire: c.prixPartenaire, cooperative: c.partCooperative, gare: c.partGare, cpp: c.partCpp };
  const description = `${partenaire.nom}${c.garanties ? ` — ${c.garanties}` : ""}`.slice(0, 500);
  await tx.optionVoyage.upsert({
    where: { cooperativeId_code: { cooperativeId, code: c.code } },
    create: { cooperativeId, code: c.code, libelle: c.libelle, type: "ASSURANCE", prix, description, operationId: op.id, repartition, actif: true },
    update: { libelle: c.libelle, type: "ASSURANCE", prix, description, operationId: op.id, repartition, actif: true },
  });
}

export function commission(mode: CommissionMode, valeur: number, montant: number) {
  return mode === "POURCENTAGE" ? Math.round((montant * valeur) / 100) : Math.round(valeur);
}

function disponible(op: Pick<OperationService, "actif" | "dateDebut" | "dateFin">, jour = new Date()) {
  return op.actif && (!op.dateDebut || op.dateDebut <= jour) && (!op.dateFin || op.dateFin >= jour);
}

async function resoudreCible(cooperativeId: string, cible: CibleService, refId: string) {
  if (cible === "COOPERATIVE") {
    if (refId !== cooperativeId) throw new HttpError(400, "La cible doit être votre coopérative.");
    return (await prisma.cooperative.findUniqueOrThrow({ where: { id: cooperativeId } })).name;
  }
  if (cible === "CHAUFFEUR") {
    const c = await prisma.chauffeur.findFirst({ where: { id: refId, cooperativeId } });
    if (!c) throw new HttpError(400, "Chauffeur introuvable dans la coopérative.");
    return `${c.nom} ${c.prenom ?? ""}`.trim();
  }
  if (cible === "PROPRIETAIRE") {
    const p = await prisma.proprietaire.findFirst({ where: { id: refId, cooperativeId } });
    if (!p) throw new HttpError(400, "Propriétaire introuvable dans la coopérative.");
    return p.nom;
  }
  if (cible === "MEMBRE") {
    const m = await prisma.membreBureau.findFirst({ where: { id: refId, cooperativeId } });
    if (!m) throw new HttpError(400, "Membre de bureau introuvable dans la coopérative.");
    return `${m.nom} ${m.prenom ?? ""}`.trim();
  }
  const v = await prisma.vehicule.findFirst({ where: { id: refId, cooperativeId } });
  if (!v) throw new HttpError(400, "Véhicule introuvable dans la coopérative.");
  return v.numero;
}

/** Carte CPP EPASS active du bénéficiaire (null si aucune). */
export async function epassActive(cible: CibleService, refId: string) {
  if (cible === "COOPERATIVE") return null;
  return prisma.carteEpass.findFirst({ where: { titulaireType: cible, titulaireId: refId, statut: "ACTIVE", expireLe: { gte: new Date() } } });
}

type PieceAdhesion = { nom: string; description?: string | null; obligatoire: boolean };
const nomPiece = (value: unknown) => String(value ?? "").trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").toUpperCase();
const piecesDe = (p: { piecesAdhesion: unknown }) => {
  const value = p.piecesAdhesion;
  if (Array.isArray(value)) return value as PieceAdhesion[];
  if (value && typeof value === "object" && Array.isArray((value as { items?: unknown }).items)) return (value as { items: PieceAdhesion[] }).items;
  return [];
};

/* ================================================================== */
/* Fichiers (photos, pièces, pièces jointes) avec contrôle d'accès      */
/* ================================================================== */

servicesRouter.get(
  "/fichiers/:name",
  ah(async (req, res) => {
    const name = String(req.params.name);
    if (!SAFE_NAME.test(name)) throw new HttpError(404, "Fichier introuvable.");
    const a = await acteur(req);
    let autorise = !!(await prisma.partenaire.findFirst({ where: { OR: [{ photo: name }, { logo: name }] }, select: { id: true } })); // photo, logo : visibles de tous
    if (!autorise) autorise = !!(await prisma.pieceOperation.findUnique({ where: { modeleFichier: name }, select: { id: true } })); // modèle à télécharger
    if (!autorise) {
      const dp = await prisma.demandePiece.findUnique({ where: { fichier: name }, include: { demande: { select: { cooperativeId: true, partenaireId: true } } } });
      if (dp) autorise = a.role === "ADMIN" || dp.demande.cooperativeId === a.cooperativeId || dp.demande.partenaireId === a.partenaireId;
    }
    if (!autorise) {
      const piece = await prisma.adhesionPiece.findUnique({ where: { fichier: name }, include: { adhesion: true } });
      if (piece) autorise = a.role === "ADMIN" || piece.adhesion.cooperativeId === a.cooperativeId || piece.adhesion.partenaireId === a.partenaireId;
    }
    if (!autorise) {
      const msgs = await prisma.demandeMessage.findMany({ where: { fichiers: { array_contains: [{ fichier: name }] } }, include: { demande: true }, take: 1 });
      const m = msgs[0];
      if (m) autorise = a.role === "ADMIN" || m.demande.partenaireId === a.partenaireId || (!m.interne && m.demande.cooperativeId === a.cooperativeId);
    }
    if (!autorise) throw new HttpError(404, "Fichier introuvable.");
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.sendFile(name, { root: UPLOAD_DIR });
  }),
);

/* ================================================================== */
/* Partenaires : catalogue et paramétrage                               */
/* ================================================================== */

const partenaireInclude = (cooperativeId: string | null, admin: boolean) =>
  ({
    operations: {
      where: admin ? {} : { actif: true },
      include: {
        typeDocument: { select: { id: true, code: true, libelle: true } },
        pieces: { include: pieceInclude, orderBy: { ordre: "asc" } },
        accord: { select: { id: true, libelle: true, actif: true, organisationId: true, organisation: { select: { nom: true, sigle: true } }, mandataireId: true, agrementStatut: true, mandataire: { select: { nom: true, sigle: true } } } },
        beneficiaireOrganisation: { select: { id: true, nom: true, sigle: true } },
      },
      orderBy: [{ type: "asc" }, { libelle: "asc" }],
    },
    offres: { where: admin ? {} : { actif: true }, include: { operations: { select: { id: true } }, pointsVente: { select: { id: true, nom: true, ville: true } } }, orderBy: { createdAt: "desc" } },
    pointsVente: { where: admin ? {} : { actif: true }, include: { operations: { select: { id: true, libelle: true } } }, orderBy: { nom: "asc" } },
    adhesions: { where: { cooperativeId: cooperativeId ?? "__aucune__" }, include: { pieces: true, membres: { where: { actif: true }, select: { cible: true, refId: true, operationId: true } } } },
    _count: { select: { adhesions: { where: { statut: "ACTIVE" } }, demandes: true } },
  }) satisfies Prisma.PartenaireInclude;

servicesRouter.get(
  "/partenaires",
  ah(async (req, res) => {
    // Le catalogue dépend de la session et des données Parse récemment migrées.
    // Éviter qu'un ancien 304 conserve une liste vide dans le navigateur.
    res.setHeader("Cache-Control", "no-store");
    const a = await acteur(req);
    const admin = a.role === "ADMIN";
    if (!["ADMIN", "COOPERATIVE", "PARTENAIRE"].includes(a.role)) throw new HttpError(403, "Accès refusé.");
    type ParseServiceRow = ParseObject & Record<string, any>;
    const [partenaires, operations, adhesions, cooperatives] = await Promise.all([
      findAllParse<ParseServiceRow>("Partenaire", a.role === "COOPERATIVE" ? { actif: true } : {}),
      findAllParse<ParseServiceRow>("OperationService", admin ? {} : { actif: true }),
      a.role === "COOPERATIVE" ? findAllParse<ParseServiceRow>("AdhesionService") : Promise.resolve([] as ParseServiceRow[]),
      a.role === "COOPERATIVE" ? findAllParse<ParseServiceRow>("CppCooperative") : Promise.resolve([] as ParseServiceRow[]),
    ]);
    const cooperative = cooperatives.find((c) => parseRefValues(a.cooperativeId).includes(c.objectId));
    const cooperativeKeys = new Set([...parseRefValues(a.cooperativeId), ...parseRefValues(cooperative?.objectId)]);
    const activitesCoop = Array.isArray(cooperative?.typesLignes) ? cooperative.typesLignes : [];
    const parts = partenaires
      .filter((p) => admin || a.role !== "PARTENAIRE" || p.objectId === a.partenaireId)
      .filter((p) => admin || p.actif !== false)
      // Une coopérative sans typesLignes encore renseignés dans Parse ne doit
      // pas perdre tout le catalogue pendant la migration des anciennes données.
      .filter((p) => a.role !== "COOPERATIVE" || activitesCoop.length === 0 || partenairePourActivites({ typesActivite: Array.isArray(p.typesActivite) ? p.typesActivite : [] }, activitesCoop))
      .sort((x, y) => String(x.categorie ?? "").localeCompare(String(y.categorie ?? "")) || String(x.nom ?? "").localeCompare(String(y.nom ?? "")));
    const jour = new Date();
    const visible = (o: ParseServiceRow) => {
      if (a.role !== "COOPERATIVE") return true;
      if (OPERATIONS_BACK_OFFICE.includes(String(o.code ?? ""))) return false;
      return !(o.activiteActivee && activitesCoop.includes(o.activiteActivee));
    };
    res.json(
      parts.map((p) => {
        const partnerKeys = new Set(parseRefValues(p.objectId));
        const partnerOperations = operations.filter((o) => partnerKeys.has(String(o.partenaireId)) && visible(o));
        const adh = adhesions
          .filter((x) => parseRefValues(x.partenaireId).some((id) => partnerKeys.has(id)) && parseRefValues(x.cooperativeId).some((id) => cooperativeKeys.has(id)))
          .sort((x, y) => {
            const priorite = (value: unknown) => ({ ACTIVE: 0, EN_ATTENTE_VALIDATION: 1, EN_ATTENTE_SIGNATURE: 2, BROUILLON: 3, REJETEE: 4, RESILIEE: 5 }[statutAdhesionParse(value)] ?? 9);
            return priorite(x.statut) - priorite(y.statut);
          })[0];
        // Utiliser le statut calculé à partir de la signature pour éviter de
        // renvoyer la coopérative vers l'assistant de signature alors que son
        // adhésion est déjà active dans Parse.
        const statutAdhesion = adh ? statutAdhesionObjet(adh) : null;
        const operationsMapped = partnerOperations.map((o) => ({
          ...o,
          id: o.objectId,
          partenaireId: p.objectId,
          dateDebut: o.dateDebut ?? null,
          dateFin: o.dateFin ?? null,
          typeDocument: null,
          disponible: disponible({ actif: o.actif !== false, dateDebut: o.dateDebut ? new Date(o.dateDebut) : null, dateFin: o.dateFin ? new Date(o.dateFin) : null }, jour),
          pointVenteIds: [],
          noteInterne: admin ? o.noteInterne : undefined,
        }));
        return {
          ...p,
          id: p.objectId,
          piecesAdhesion: Array.isArray(p.piecesAdhesion) ? p.piecesAdhesion : Array.isArray(p.piecesAdhesion?.items) ? p.piecesAdhesion.items : [],
          operations: operationsMapped,
          pointsVente: [],
          offres: [],
          _count: { adhesions: statutAdhesion === "ACTIVE" ? 1 : 0, demandes: 0 },
          adhesion: adh
            ? { id: adh.objectId, statut: statutAdhesion, conditionsVersion: adh.conditionsVersion, conditionsAJour: adh.conditionsVersion === p.conditionsVersion, signeLe: parseDateValue(adh.signeLe) as string | null, valideeLe: parseDateValue(adh.valideeLe) as string | null, motifRejet: adh.motifRejet ?? null, pieces: Array.isArray(adh.pieces) ? adh.pieces : [], membres: Array.isArray(adh.membres) ? adh.membres : [] }
            : null,
        };
      }),
    );
  }),
);

const pieceSchema = z.object({ nom: z.string().trim().min(2).max(80), description: optStr(200), obligatoire: z.boolean().default(true) });
const partenaireSchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_]{2,30}$/, "Code partenaire : lettres majuscules, chiffres et _."),
  nom: z.string().trim().min(2).max(100),
  categorie: z.enum(CATEGORIES),
  description: optStr(1000),
  contact: optStr(120),
  couleur: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#d61f26"),
  conditionsGenerales: z.string().trim().min(20, "Les conditions générales sont trop courtes."),
  reglement: optStr(10000),
  piecesAdhesion: z.array(pieceSchema).max(15).default([]),
  validationAdhesion: z.boolean().default(true),
  siteExterne: z.string().trim().url("Adresse du site invalide.").nullable().optional().or(z.literal("").transform(() => null)),
  typesActivite: z.array(activiteSchema).max(5).default([]).transform((v) => [...new Set(v)]), // vide = toutes les activités
  actif: z.boolean().default(true),
});

servicesRouter.post(
  "/partenaires",
  requireRole("ADMIN"),
  ah(async (req, res) => {
    const data = partenaireSchema.parse(req.body);
    res.status(201).json(await prisma.partenaire.create({ data: { ...data, piecesAdhesion: data.piecesAdhesion } }));
  }),
);

servicesRouter.put(
  "/partenaires/:id",
  requireRole("ADMIN"),
  ah(async (req, res) => {
    const p = await prisma.partenaire.findUnique({ where: { id: String(req.params.id) } });
    if (!p) throw new HttpError(404, "Partenaire introuvable.");
    const data = partenaireSchema.parse(req.body);
    const nouvelleVersion = data.conditionsGenerales !== p.conditionsGenerales || (data.reglement ?? null) !== (p.reglement ?? null);
    res.json(await prisma.partenaire.update({ where: { id: p.id }, data: { ...data, conditionsVersion: nouvelleVersion ? p.conditionsVersion + 1 : p.conditionsVersion } }));
  }),
);

/** Logo du partenaire (super admin ou le partenaire lui-même). */
servicesRouter.post(
  "/partenaires/:id/logo",
  requireRole("ADMIN", "PARTENAIRE"),
  upload.single("fichier"),
  ah(async (req, res) => {
    try {
      const p = await prisma.partenaire.findUnique({ where: { id: String(req.params.id) } });
      if (!p) throw new HttpError(404, "Partenaire introuvable.");
      await partenaireGere(req, p.id);
      if (!req.file?.mimetype.startsWith("image/")) throw new HttpError(400, "Le logo doit être une image (JPEG, PNG ou WebP).");
      await prisma.partenaire.update({ where: { id: p.id }, data: { logo: req.file.filename } });
      await supprimerFichier(p.logo);
      res.json({ logo: req.file.filename });
    } catch (e) {
      await supprimerFichier(req.file?.filename);
      throw e;
    }
  }),
);

servicesRouter.post(
  "/partenaires/:id/photo",
  requireRole("ADMIN"),
  upload.single("fichier"),
  ah(async (req, res) => {
    try {
      const p = await prisma.partenaire.findUnique({ where: { id: String(req.params.id) } });
      if (!p) throw new HttpError(404, "Partenaire introuvable.");
      if (!req.file?.mimetype.startsWith("image/")) throw new HttpError(400, "La photo doit être une image (JPEG, PNG ou WebP).");
      await prisma.partenaire.update({ where: { id: p.id }, data: { photo: req.file.filename } });
      await supprimerFichier(p.photo);
      res.json({ photo: req.file.filename });
    } catch (e) {
      await supprimerFichier(req.file?.filename);
      throw e;
    }
  }),
);

/** Compte utilisateur d'un partenaire (mot de passe temporaire affiché une fois). */
servicesRouter.post(
  "/partenaires/:id/utilisateurs",
  requireRole("ADMIN"),
  ah(async (req, res) => {
    const partenaireId = String(req.params.id);
    const p = (await findAllParse<ParseObject & { nom?: string }>("Partenaire", { objectId: partenaireId }))[0];
    if (!p) throw new HttpError(404, "Partenaire introuvable.");
    const { username } = z.object({ username: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,40}$/, "Identifiant : 3 à 40 caractères (lettres, chiffres, . _ -).") }).parse(req.body);
    const motDePasse = motDePasseTemporaire();
    const u = await createParse<ParseObject & { username?: string }>("_User", {
      username,
      password: motDePasse,
      fullName: p.nom ?? partenaireId,
      displayName: p.nom ?? partenaireId,
      role: "PARTENAIRE",
      partenaireId,
      actif: true,
      mustChangePassword: true,
    });
    res.status(201).json({ id: u.objectId, username: u.username ?? username, motDePasseTemporaire: motDePasse });
  }),
);

servicesRouter.get(
  "/partenaires/:id/utilisateurs",
  requireRole("ADMIN"),
  ah(async (req, res) => {
    const partenaireId = String(req.params.id);
    const partenaire = (await findAllParse<ParseObject>("Partenaire", { objectId: partenaireId }))[0];
    if (!partenaire) throw new HttpError(404, "Partenaire introuvable dans Parse.");
    const users = await findAllParse<ParseObject & { username?: string; role?: string; partenaireId?: string; actif?: boolean; mustChangePassword?: boolean; createdAt?: string }>("_User", { partenaireId: partenaire.objectId });
    res.json(users.filter((u) => u.role === "PARTENAIRE").map((u) => ({ id: u.objectId, username: u.username ?? "", mustChangePassword: u.mustChangePassword === true, createdAt: u.createdAt ?? null })));
  }),
);

const modeSchema = z.enum(["POURCENTAGE", "MONTANT_FIXE"]);
/** Assurance voyageur vendue en option du billet : prix du partenaire + parts ajoutées (coopérative, gare, CPP). */
export const optionVoyageSchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{2,30}$/),
  libelle: z.string().trim().min(3).max(80),
  garanties: z.string().trim().max(1000).nullable().optional(),
  prixPartenaire: z.coerce.number().int().min(0),
  partCooperative: z.coerce.number().int().min(0).default(0),
  partGare: z.coerce.number().int().min(0).default(0),
  partCpp: z.coerce.number().int().min(0).default(0),
});
export type OptionVoyageConfig = z.infer<typeof optionVoyageSchema>;
const operationSchema = z
  .object({
    code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{2,30}$/, "Code opération : lettres majuscules, chiffres, - et _."),
    libelle: z.string().trim().min(3).max(100),
    type: z.enum(["SOUSCRIPTION", "RESILIATION", "DEMANDE", "DECLARATION", "RENDEZ_VOUS"]),
    typeDemande: optStr(80),
    cible: z.enum(CIBLES),
    periodicite: z.enum(["UNIQUE", "MENSUELLE", "TRIMESTRIELLE", "ANNUELLE"]).default("UNIQUE"),
    quantiteVariable: z.boolean().default(false),
    unite: optStr(60),
    tarifUsageMode: modeSchema.nullable().optional(),
    tarifUsage: z.coerce.number().min(0).nullable().optional(),
    uniteUsage: optStr(60),
    sensUsage: z.enum(["COUT", "REVENU"]).nullable().optional(),
    lienExterne: z.string().trim().url("Lien externe invalide.").nullable().optional().or(z.literal("").transform(() => null)),
    obligatoire: z.boolean().default(false),
    gratuit: z.boolean().default(false),
    prixVariable: z.boolean().default(false),
    prix: z.coerce.number().int().min(0).default(0),
    comCppMode: modeSchema.default("POURCENTAGE"),
    comCpp: z.coerce.number().min(0).default(0),
    comCoopMode: modeSchema.default("POURCENTAGE"),
    comCoop: z.coerce.number().min(0).default(0),
    comIntermediaireMode: modeSchema.default("POURCENTAGE"),
    comIntermediaire: z.coerce.number().min(0).default(0),
    dateDebut: z.string().nullable().optional(),
    dateFin: z.string().nullable().optional(),
    conditionsCommerciales: optStr(2000),
    noteInterne: optStr(2000),
    piecesRequises: z.array(z.string().trim().min(2).max(80)).max(20).default([]),
    typeDocumentId: z.string().nullable().optional(),
    delaiJours: z.coerce.number().int().min(0).max(365).default(0),
    dureeValeur: z.coerce.number().int().min(1).max(3650).nullable().optional(),
    dureeUnite: z.enum(["JOURS", "MOIS", "ANNEES"]).nullable().optional(),
    modeCalcul: z.enum(["DEDUITES", "AJOUTEES"]).default("DEDUITES"),
    prixReference: z.coerce.number().int().min(1).nullable().optional(),
    accordId: z.string().nullable().optional().transform((v) => v || null),
    beneficiaireOrganisationId: z.string().nullable().optional().transform((v) => v || null),
    modesPaiement: z.array(z.enum(["EN_LIGNE", "CAISSE_GARE", "POINT_VENTE"])).min(1, "Choisissez au moins un mode de paiement.").default(["EN_LIGNE", "CAISSE_GARE", "POINT_VENTE"]),
    livraison: z.boolean().default(false),
    optionVoyage: optionVoyageSchema.nullable().optional(),
    prerequisId: z.string().nullable().optional().transform((v) => v || null),
    epassAction: z.enum(["EMISSION", "PERTE"]).nullable().optional().transform((v) => v ?? null),
    activiteActivee: activiteSchema.nullable().optional().transform((v) => v ?? null),
    tousPointsVente: z.boolean().default(true), // disponible dans tous les points de vente ; sinon ceux de pointVenteIds
    pointVenteIds: z.array(z.string()).max(500).optional(), // absent : points de vente inchangés
    articleMaterielId: z.string().nullable().optional().transform((v) => v || null), // matériel fourni : la demande crée une commande de matériel
    actif: z.boolean().default(true),
  })
  .transform((o) => ({ ...o, dateDebut: o.dateDebut ? parseDay(o.dateDebut) : null, dateFin: o.dateFin ? parseDay(o.dateFin) : null, typeDocumentId: o.typeDocumentId || null }))
  .superRefine((o, ctx) => {
    if (o.dateDebut && o.dateFin && o.dateFin < o.dateDebut) ctx.addIssue({ code: "custom", message: "La date de fin d'activation précède la date de début.", path: ["dateFin"] });
    if ((o.type === "DEMANDE" || o.type === "RENDEZ_VOUS") && !o.typeDemande) ctx.addIssue({ code: "custom", message: "Précisez le type de demande.", path: ["typeDemande"] });
    if (o.obligatoire && o.type !== "DECLARATION") ctx.addIssue({ code: "custom", message: "Seule une déclaration peut être obligatoire.", path: ["obligatoire"] });
    // Déclaration périodique (cotisations…) ou ponctuelle (sinistre, accident, décès…)
    if (o.type === "DECLARATION" && o.obligatoire && o.periodicite === "UNIQUE") ctx.addIssue({ code: "custom", message: "Une déclaration obligatoire doit avoir une périodicité (mensuelle, trimestrielle ou annuelle).", path: ["periodicite"] });
    if (!o.gratuit && !o.prixVariable && o.prix <= 0) ctx.addIssue({ code: "custom", message: "Indiquez un prix, ou cochez « gratuit » ou « montant variable ».", path: ["prix"] });
    if (o.quantiteVariable && (o.gratuit || o.prixVariable)) ctx.addIssue({ code: "custom", message: "Une commande à la quantité a un prix unitaire fixe.", path: ["quantiteVariable"] });
    if (o.tarifUsage != null && (!o.uniteUsage || !o.sensUsage || !o.tarifUsageMode)) ctx.addIssue({ code: "custom", message: "Tarif à l'usage : précisez le mode, l'unité (ticket, SMS, colis…) et s'il est payé ou gagné par la coopérative.", path: ["tarifUsage"] });
    if (o.tarifUsageMode === "POURCENTAGE" && (o.tarifUsage ?? 0) > 100) ctx.addIssue({ code: "custom", message: "Un pourcentage ne peut pas dépasser 100 %.", path: ["tarifUsage"] });
    const pct = [o.comCppMode === "POURCENTAGE" ? o.comCpp : 0, o.comCoopMode === "POURCENTAGE" ? o.comCoop : 0, o.comIntermediaireMode === "POURCENTAGE" ? o.comIntermediaire : 0].reduce((s, v) => s + v, 0);
    if (pct > 100) ctx.addIssue({ code: "custom", message: "Les commissions en pourcentage dépassent 100 %.", path: ["comCpp"] });
    if (!o.gratuit && !o.prixVariable && o.modeCalcul === "DEDUITES") {
      const total = commission(o.comCppMode, o.comCpp, o.prix) + commission(o.comCoopMode, o.comCoop, o.prix) + commission(o.comIntermediaireMode, o.comIntermediaire, o.prix);
      if (total > o.prix) ctx.addIssue({ code: "custom", message: "Les commissions dépassent le prix de l'opération.", path: ["comCpp"] });
    }
    if (o.prixReference != null && o.prixReference <= o.prix) ctx.addIssue({ code: "custom", message: "Le prix barré doit être supérieur au prix de l'offre.", path: ["prixReference"] });
    if (o.activiteActivee && (o.type !== "SOUSCRIPTION" || o.cible !== "COOPERATIVE")) ctx.addIssue({ code: "custom", message: "L'activation d'une activité se fait par une souscription de la coopérative.", path: ["activiteActivee"] });
    if (o.epassAction && !["CHAUFFEUR", "VEHICULE", "PROPRIETAIRE", "MEMBRE"].includes(o.cible)) ctx.addIssue({ code: "custom", message: "Une carte CPP EPASS concerne un chauffeur, un véhicule, un propriétaire ou un membre de bureau.", path: ["epassAction"] });
    if (o.epassAction === "EMISSION" && !["DEMANDE", "SOUSCRIPTION"].includes(o.type)) ctx.addIssue({ code: "custom", message: "L'émission de carte se fait par une demande.", path: ["epassAction"] });
    if (o.epassAction === "PERTE" && o.type !== "DECLARATION") ctx.addIssue({ code: "custom", message: "La perte de carte se fait par une déclaration.", path: ["epassAction"] });
    if (o.optionVoyage && (o.type !== "SOUSCRIPTION" || o.cible !== "COOPERATIVE")) ctx.addIssue({ code: "custom", message: "Une assurance voyageur s'active par une souscription de la coopérative.", path: ["optionVoyage"] });
  });

async function checkDistribution(partenaireId: string, o: { accordId: string | null; beneficiaireOrganisationId: string | null; prerequisId?: string | null; articleMaterielId?: string | null }, id?: string) {
  if (o.articleMaterielId && !(await prisma.articleMateriel.findUnique({ where: { id: o.articleMaterielId } }))) throw new HttpError(400, "Article de matériel introuvable.");
  if (o.prerequisId) {
    const pr = await prisma.operationService.findFirst({ where: { id: o.prerequisId, partenaireId } });
    if (!pr || pr.id === id) throw new HttpError(400, "Opération préalable introuvable pour ce partenaire.");
    if (pr.type !== "SOUSCRIPTION" || pr.cible !== "COOPERATIVE") throw new HttpError(400, "L'opération préalable doit être une souscription de la coopérative.");
  }
  if (o.accordId && !(await prisma.accordDistribution.findFirst({ where: { id: o.accordId, partenaireId } }))) throw new HttpError(400, "Accord de distribution introuvable pour ce partenaire.");
  if (o.beneficiaireOrganisationId && !(await prisma.organisation.findUnique({ where: { id: o.beneficiaireOrganisationId } }))) throw new HttpError(400, "Organisation bénéficiaire introuvable.");
}

/** Points de vente d'une opération ou d'une offre : ceux du partenaire ; au moins un si la disponibilité est limitée. */
async function checkPointsVente(partenaireId: string, ids: string[], tous: boolean) {
  if (!tous && !ids.length) throw new HttpError(400, "Choisissez au moins un point de vente, ou rendez-la disponible dans tous les points de vente.");
  if (ids.length && (await prisma.pointVente.count({ where: { id: { in: ids }, partenaireId } })) !== new Set(ids).size) throw new HttpError(400, "Point de vente introuvable pour ce partenaire.");
}

/** Une opération est traitée dans un point de vente : partout, ou si le point de vente lui est relié. */
export const traiteeAuPointVente = (op: { id: string; tousPointsVente: boolean }, pv: { operations: { id: string }[] }) => op.tousPointsVente || pv.operations.some((o) => o.id === op.id);

async function checkTypeDocument(id: string | null, cible: CibleService) {
  if (!id) return;
  const t = await prisma.typeDocument.findUnique({ where: { id } });
  if (!t) throw new HttpError(400, "Type de document introuvable.");
  if (t.cible !== cible) throw new HttpError(400, `Ce type de document concerne : ${t.cible.toLowerCase()} ; l'opération vise : ${cible.toLowerCase()}.`);
}

servicesRouter.post(
  "/partenaires/:id/operations",
  requireRole("ADMIN"),
  ah(async (req, res) => {
    const partenaireId = String(req.params.id);
    if (!(await prisma.partenaire.findUnique({ where: { id: partenaireId } }))) throw new HttpError(404, "Partenaire introuvable.");
    const { pointVenteIds, ...o } = operationSchema.parse(req.body);
    await checkTypeDocument(o.typeDocumentId, o.cible);
    await checkDistribution(partenaireId, o);
    await checkPointsVente(partenaireId, pointVenteIds ?? [], o.tousPointsVente);
    res.status(201).json(await prisma.operationService.create({ data: { ...o, optionVoyage: o.optionVoyage ?? Prisma.DbNull, partenaireId, prix: o.gratuit ? 0 : o.prix, pointsVente: { connect: (pointVenteIds ?? []).map((id) => ({ id })) } } }));
  }),
);

servicesRouter.put(
  "/operations/:id",
  requireRole("ADMIN"),
  ah(async (req, res) => {
    const op = await prisma.operationService.findUnique({ where: { id: String(req.params.id) } });
    if (!op) throw new HttpError(404, "Opération introuvable.");
    const { pointVenteIds, ...o } = operationSchema.parse(req.body);
    await checkTypeDocument(o.typeDocumentId, o.cible);
    await checkDistribution(op.partenaireId, o, op.id);
    if (pointVenteIds) await checkPointsVente(op.partenaireId, pointVenteIds, o.tousPointsVente);
    else if (!o.tousPointsVente && !(await prisma.pointVente.count({ where: { operations: { some: { id: op.id } } } }))) throw new HttpError(400, "Choisissez au moins un point de vente, ou rendez l'opération disponible dans tous les points de vente.");
    res.json(await prisma.operationService.update({ where: { id: op.id }, data: { ...o, optionVoyage: o.optionVoyage ?? Prisma.DbNull, prix: o.gratuit ? 0 : o.prix, ...(pointVenteIds ? { pointsVente: { set: pointVenteIds.map((id) => ({ id })) } } : {}) } }));
  }),
);

/* ---------------- Offres du partenaire (admin ou partenaire) ---------------- */

async function checkOperationsOffre(partenaireId: string, ids: string[]) {
  if (ids.length && (await prisma.operationService.count({ where: { id: { in: ids }, partenaireId } })) !== new Set(ids).size) throw new HttpError(400, "Une opération de l'offre n'appartient pas à ce partenaire.");
}

const offreSchema = z
  .object({ titre: z.string().trim().min(3).max(100), description: z.string().trim().min(5).max(2000), conditions: optStr(2000), dateDebut: z.string().nullable().optional(), dateFin: z.string().nullable().optional(), actif: z.boolean().default(true), cashbackPourcent: z.coerce.number().min(0).max(100).nullable().optional(), produits: z.array(z.string().trim().min(2).max(40)).max(20).default([]), operationIds: z.array(z.string()).max(20).optional(), tousPointsVente: z.boolean().default(true), pointVenteIds: z.array(z.string()).max(500).optional(), noteInterne: z.string().trim().max(2000).nullable().optional().transform((v) => (v === undefined ? undefined : v || null)) })
  .transform((o) => ({ ...o, dateDebut: o.dateDebut ? parseDay(o.dateDebut) : null, dateFin: o.dateFin ? parseDay(o.dateFin) : null }))
  .refine((o) => !o.dateDebut || !o.dateFin || o.dateFin >= o.dateDebut, { message: "La date de fin précède la date de début.", path: ["dateFin"] });

servicesRouter.post(
  "/partenaires/:id/offres",
  requireRole("ADMIN", "PARTENAIRE"),
  ah(async (req, res) => {
    const pid = String(req.params.id);
    const acteurOffre = await partenaireGere(req, pid);
    const { operationIds, pointVenteIds, ...o } = offreSchema.parse(req.body);
    if (acteurOffre.role !== "ADMIN") delete o.noteInterne; // note interne : super admin uniquement
    await checkOperationsOffre(pid, operationIds ?? []);
    await checkPointsVente(pid, pointVenteIds ?? [], o.tousPointsVente);
    res.status(201).json(await prisma.offrePartenaire.create({ data: { ...o, partenaireId: pid, operations: { connect: (operationIds ?? []).map((id) => ({ id })) }, pointsVente: { connect: (pointVenteIds ?? []).map((id) => ({ id })) } } }));
  }),
);

servicesRouter.put(
  "/offres/:id",
  requireRole("ADMIN", "PARTENAIRE"),
  ah(async (req, res) => {
    const o = await prisma.offrePartenaire.findUnique({ where: { id: String(req.params.id) } });
    if (!o) throw new HttpError(404, "Offre introuvable.");
    const acteurOffre = await partenaireGere(req, o.partenaireId);
    const { operationIds, pointVenteIds, ...b } = offreSchema.parse(req.body);
    if (acteurOffre.role !== "ADMIN") delete b.noteInterne; // note interne : super admin uniquement
    await checkOperationsOffre(o.partenaireId, operationIds ?? []);
    if (pointVenteIds) await checkPointsVente(o.partenaireId, pointVenteIds, b.tousPointsVente);
    else if (!b.tousPointsVente && !(await prisma.pointVente.count({ where: { offres: { some: { id: o.id } } } }))) throw new HttpError(400, "Choisissez au moins un point de vente, ou rendez l'offre valable dans tous les points de vente.");
    res.json(await prisma.offrePartenaire.update({ where: { id: o.id }, data: { ...b, ...(operationIds ? { operations: { set: operationIds.map((id) => ({ id })) } } : {}), ...(pointVenteIds ? { pointsVente: { set: pointVenteIds.map((id) => ({ id })) } } : {}) } }));
  }),
);

/* ================================================================== */
/* Adhésion guidée : lecture → pièces → signature → validation          */
/* ================================================================== */

const adhesionInclude = {
  partenaire: { select: { id: true, code: true, nom: true, categorie: true, couleur: true, photo: true, conditionsVersion: true, piecesAdhesion: true, validationAdhesion: true } },
  cooperative: { select: { id: true, name: true } },
  pieces: { orderBy: { createdAt: "asc" } },
  membres: { where: { actif: true }, include: { operation: { select: { libelle: true } } }, orderBy: { depuis: "desc" } },
} satisfies Prisma.AdhesionServiceInclude;

function adhesionsWhere(a: Acteur, req: Request): Prisma.AdhesionServiceWhereInput {
  const pid = typeof req.query.partenaireId === "string" && req.query.partenaireId ? req.query.partenaireId : undefined;
  if (a.role === "ADMIN") return pid ? { partenaireId: pid } : {};
  if (a.role === "PARTENAIRE") return { partenaireId: a.partenaireId ?? "__aucun__" };
  if (a.role === "COOPERATIVE") return { cooperativeId: a.cooperativeId!, ...(pid ? { partenaireId: pid } : {}) };
  throw new HttpError(403, "Accès refusé.");
}

servicesRouter.get(
  "/adhesions",
  ah(async (req, res) => {
    const a = await acteur(req);
    type ParseServiceRow = ParseObject & Record<string, any>;
    const [adhesions, partenaires, cooperatives] = await Promise.all([
      findAllParse<ParseServiceRow>("AdhesionService"),
      findAllParse<ParseServiceRow>("Partenaire"),
      findAllParse<ParseServiceRow>("CppCooperative"),
    ]);
    const partenaireId = typeof req.query.partenaireId === "string" ? req.query.partenaireId : null;
    const partenaire = (id: unknown) => partenaires.find((p) => p.objectId === String(id) || String(p.prismaId ?? "") === String(id));
    const partenaireCorrespond = (id: unknown, cible: string) => {
      const p = partenaire(id);
      return String(id) === cible || p?.objectId === cible || String(p?.prismaId ?? "") === cible;
    };
    const cooperative = (id: unknown) => cooperatives.find((c) => c.objectId === String(id) || String(c.prismaId ?? "") === String(id));
    // Répare les anciennes adhésions qui ont enregistré signeLe mais conservé
    // BROUILLON/EN_ATTENTE_SIGNATURE dans Parse.
    await Promise.all(adhesions.map(async (x) => {
      const p = partenaire(x.partenaireId);
      const statutActuel = statutAdhesionParse(x.statut);
      const statutCorrige = p?.validationAdhesion === false ? "ACTIVE" : statutAdhesionObjet(x);
      if (x.objectId && statutCorrige !== statutActuel && statutCorrige !== "BROUILLON") {
        await updateParse("AdhesionService", x.objectId, { statut: statutCorrige });
        x.statut = statutCorrige;
      }
    }));
    const list = adhesions
      .filter((x) => a.role !== "COOPERATIVE" || String(x.cooperativeId) === String(a.cooperativeId))
      .filter((x) => a.role !== "PARTENAIRE" || partenaireCorrespond(x.partenaireId, String(a.partenaireId)))
      .filter((x) => !partenaireId || partenaireCorrespond(x.partenaireId, partenaireId))
      .sort((x, y) => String(y.createdAt ?? "").localeCompare(String(x.createdAt ?? "")))
      .map((x) => {
        const p = partenaire(x.partenaireId);
        const c = cooperative(x.cooperativeId);
        return {
          id: x.objectId,
          cooperativeId: x.cooperativeId,
          partenaireId: x.partenaireId,
          statut: statutAdhesionObjet(x),
          conditionsVersion: x.conditionsVersion ?? 1,
          conditionsAJour: x.conditionsVersion === p?.conditionsVersion,
          canal: x.canal ?? null,
          destinataire: masquer(typeof x.destinataire === "string" ? x.destinataire : null),
          signeLe: parseDateValue(x.signeLe),
          signePar: x.signePar ?? null,
          valideeLe: x.valideeLe ?? null,
          valideePar: x.valideePar ?? null,
          motifRejet: x.motifRejet ?? null,
          createdAt: x.createdAt,
          cooperative: { id: c?.objectId ?? String(x.cooperativeId), name: c?.name ?? String(x.cooperativeId) },
          partenaire: { id: p?.objectId ?? String(x.partenaireId), nom: p?.nom ?? String(x.partenaireId), code: p?.code ?? "", categorie: p?.categorie ?? "AUTRE", couleur: p?.couleur ?? "#d61f26", conditionsVersion: p?.conditionsVersion ?? 1, validationAdhesion: p?.validationAdhesion !== false },
          pieces: Array.isArray(x.pieces) ? x.pieces : [],
          membres: Array.isArray(x.membres) ? x.membres : [],
        };
      });
    res.json(list);
  }),
);

async function maAdhesion(req: Request): Promise<any> {
  const id = String(req.params.id);
  const cooperativeId = coopScope(req).cooperativeId!;
  let adh: any;
  // Le catalogue renvoie parfois prismaId pour compatibilité. Prioriser Parse
  // permet alors de ne pas réintroduire une pièce uniquement dans Prisma.
  if (isParseAuthConfigured()) {
    const rows = (await findAllParse<ParseObject & Record<string, any>>("AdhesionService", { objectId: id }))
      .concat(await findAllParse<ParseObject & Record<string, any>>("AdhesionService", { prismaId: id }));
    const parsed = rows.find((x) => String(x.cooperativeId) === String(cooperativeId));
    if (parsed) {
      const partenaires = await findAllParse<ParseObject & Record<string, any>>("Partenaire", { objectId: String(parsed.partenaireId) });
      const partenaire = partenaires[0];
      if (partenaire) adh = { ...parsed, id: parsed.objectId, statut: statutAdhesionParse(parsed.statut), partenaire: { ...partenaire, piecesAdhesion: partenaire.piecesAdhesion ?? [], validationAdhesion: partenaire.validationAdhesion !== false }, pieces: Array.isArray(parsed.pieces) ? parsed.pieces : [], membres: Array.isArray(parsed.membres) ? parsed.membres : [] };
    }
  }
  if (!adh) adh = await prisma.adhesionService.findFirst({ where: { id, ...coopScope(req) }, include: { partenaire: true, pieces: true } });
  if (!adh) {
    const rows = await findAllParse<ParseObject & Record<string, any>>("AdhesionService", { objectId: id, cooperativeId });
    const parsed = rows[0];
    if (parsed) {
      const partenaires = await findAllParse<ParseObject & Record<string, any>>("Partenaire", { objectId: String(parsed.partenaireId) });
      const partenaire = partenaires[0];
      if (partenaire) adh = { ...parsed, id: parsed.objectId, statut: statutAdhesionParse(parsed.statut), partenaire: { ...partenaire, piecesAdhesion: partenaire.piecesAdhesion ?? [], validationAdhesion: partenaire.validationAdhesion !== false }, pieces: Array.isArray(parsed.pieces) ? parsed.pieces : [], membres: Array.isArray(parsed.membres) ? parsed.membres : [] };
    }
  }
  if (!adh) throw new HttpError(404, "Adhésion introuvable.");
  return adh;
}

/** Ajoute le rattachement Parse lorsque l'adhésion validée est portée par une organisation. */
async function rattacherCooperativeParse(cooperativeId: string, partenaireId: string) {
  const [cooperatives, accords] = await Promise.all([
    findAllParse<ParseObject & Record<string, any>>("CppCooperative"),
    findAllParse<ParseObject & Record<string, any>>("AccordDistribution", { partenaireId, actif: true }),
  ]);
  const cooperative = cooperatives.find((c) => c.objectId === cooperativeId || String(c.prismaId ?? "") === cooperativeId);
  const accord = accords.find((a) => typeof a.organisationId === "string" && a.organisationId);
  if (!cooperative || !accord) return null;
  const rattachements = await findAllParse<ParseObject & Record<string, any>>("Rattachement", { cooperativeId: cooperative.objectId, organisationId: accord.organisationId });
  if (rattachements[0]) return rattachements[0];
  return createParse("Rattachement", { cooperativeId: cooperative.objectId, organisationId: accord.organisationId, depuis: new Date() });
}

/** Étape 1 : la coopérative ouvre (ou reprend) son dossier d'adhésion. */
servicesRouter.post(
  "/adhesions",
  requireRole("COOPERATIVE"),
  ah(async (req, res) => {
    const cooperativeId = coopScope(req).cooperativeId!;
    const { partenaireId } = z.object({ partenaireId: z.string() }).parse(req.body);
    // Le catalogue est servi par Parse : ses identifiants peuvent donc être
    // des objectId Parse. Les anciennes tables Prisma utilisent encore les
    // identifiants stockés dans prismaId.
    type ParseServiceRow = ParseObject & Record<string, any>;
    const [partenaires, adhesions] = await Promise.all([
      findAllParse<ParseServiceRow>("Partenaire"),
      findAllParse<ParseServiceRow>("AdhesionService", { cooperativeId }),
    ]);
    const p = partenaires.find((partenaire) => partenaire.objectId === partenaireId || String(partenaire.prismaId ?? "") === partenaireId);
    const partenaireParseId = p?.objectId;
    const existing = adhesions.find((x) => String(x.partenaireId) === partenaireParseId || String(x.partenaireId) === partenaireId);
    const statut = statutAdhesionParse(existing?.statut);
    if (!p) throw new HttpError(404, "Partenaire introuvable.");
    const data = { cooperativeId, partenaireId: partenaireParseId!, statut: "BROUILLON", conditionsVersion: p.conditionsVersion, motifRejet: null, resilieLe: null };
    if (existing?.statut === "ACTIVE" && existing.conditionsVersion === p.conditionsVersion) throw new HttpError(409, "Votre coopérative adhère déjà à ce service.");
    if (existing?.statut === "EN_ATTENTE_VALIDATION") throw new HttpError(409, "Votre adhésion est en cours de validation par le partenaire.");
    const adh = existing
      ? await updateParse<ParseServiceRow>("AdhesionService", existing.objectId, data)
      : await createParse<ParseServiceRow>("AdhesionService", data);
    res.status(existing ? 200 : 201).json({ id: adh.objectId, statut: statutAdhesionParse(adh.statut) });
  }),
);

/** Étape 2 : dépôt des pièces demandées par le partenaire. */
servicesRouter.post(
  "/adhesions/:id/pieces",
  requireRole("COOPERATIVE"),
  upload.single("fichier"),
  ah(async (req, res) => {
    try {
      const adh = await maAdhesion(req);
      if (!["BROUILLON", "EN_ATTENTE_SIGNATURE"].includes(adh.statut)) throw new HttpError(409, "Les pièces ne peuvent plus être modifiées à ce stade.");
      const { nom } = z.object({ nom: z.string().trim().min(1) }).parse(req.body);
      if (!piecesDe(adh.partenaire).some((p) => nomPiece(p.nom) === nomPiece(nom))) throw new HttpError(400, "Cette pièce n'est pas demandée par le partenaire.");
      if (!req.file) throw new HttpError(400, "Aucun fichier reçu.");
      const ancienne = adh.pieces.find((p: any) => p.nom === nom);
      const piece = { prismaId: ancienne?.prismaId ?? ancienne?.id, nom, fichier: req.file.filename, original: req.file.originalname.slice(0, 120), createdAt: new Date() };
      if (adh.objectId) {
        // Les adhésions migrées sont lues depuis Parse par /partenaires. Écrire
        // uniquement dans Prisma les rend invisibles au bouton de signature.
        const pieces = (Array.isArray(adh.pieces) ? adh.pieces : []).filter((p: any) => p.nom !== nom);
        const saved = await updateParse("AdhesionService", adh.objectId, { pieces: [...pieces, piece] });
        if (ancienne?.fichier) await supprimerFichier(ancienne.fichier);
        res.status(201).json({ ...piece, adhesionId: adh.objectId, pieces: saved.pieces });
      } else {
        const created = await prisma.adhesionPiece.create({ data: { adhesionId: adh.id, nom, fichier: req.file.filename, original: req.file.originalname.slice(0, 120) } });
        if (ancienne) {
          await prisma.adhesionPiece.delete({ where: { id: ancienne.id } });
          await supprimerFichier(ancienne.fichier);
        }
        res.status(201).json(created);
      }
    } catch (e) {
      await supprimerFichier(req.file?.filename);
      throw e;
    }
  }),
);

/** Étape 3 : acceptation du règlement et des conditions, envoi du code de signature (SMS ou email — envoi simulé). */
const signatureSchema = z
  .object({
    canal: z.enum(["SMS", "EMAIL"]),
    destinataire: z.string().trim().min(5).max(120),
    accepte: z.literal(true, { message: "Vous devez accepter le règlement et les conditions générales du partenaire." }),
  })
  .refine((a) => (a.canal === "EMAIL" ? /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a.destinataire) : /^\+?[0-9 ]{9,16}$/.test(a.destinataire)), { message: "Numéro de téléphone ou adresse email invalide.", path: ["destinataire"] });

async function envoyerCode(adhesionId: string, parse = false) {
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const data = { codeHash: hashCode(adhesionId, code), codeExpire: new Date(Date.now() + CODE_VALIDITE_MIN * 60_000), tentatives: 0 };
  if (parse) await updateParse("AdhesionService", adhesionId, data);
  else await prisma.adhesionService.update({ where: { id: adhesionId }, data });
  // Aucun fournisseur SMS / email n'est branché : envoi simulé, code renvoyé hors production
  return process.env.NODE_ENV === "production" ? {} : { codeDemo: code };
}

servicesRouter.post(
  "/adhesions/:id/signature",
  requireRole("COOPERATIVE"),
  ah(async (req, res) => {
    const adh = await maAdhesion(req);
    const s = signatureSchema.parse(req.body);
    const resignature = adh.statut === "ACTIVE";
    if (!resignature && !["BROUILLON", "EN_ATTENTE_SIGNATURE"].includes(adh.statut)) throw new HttpError(409, "Cette adhésion n'est pas à signer.");
    if (!resignature) {
       const manquantes = piecesDe(adh.partenaire).filter((p: PieceAdhesion) => p.obligatoire && !adh.pieces.some((x: any) => x.nom === p.nom)).map((p: PieceAdhesion) => p.nom);
      if (manquantes.length) throw new HttpError(400, `Pièces à fournir avant la signature : ${manquantes.join(", ")}.`);
    }
    const signatureData = { canal: s.canal, destinataire: s.destinataire, conditionsVersion: adh.partenaire.conditionsVersion, ...(resignature ? {} : { statut: "EN_ATTENTE_SIGNATURE" }) };
    if (adh.objectId) await updateParse("AdhesionService", adh.objectId, signatureData);
    else await prisma.adhesionService.update({ where: { id: adh.id }, data: signatureData as any });
    res.json({ adhesionId: adh.id, canal: s.canal, destinataire: masquer(s.destinataire), validiteMinutes: CODE_VALIDITE_MIN, envoiSimule: true, ...(await envoyerCode(adh.id, Boolean(adh.objectId))) });
  }),
);

servicesRouter.post(
  "/adhesions/:id/renvoyer",
  requireRole("COOPERATIVE"),
  ah(async (req, res) => {
    const adh = await maAdhesion(req);
    if (!adh.codeHash) throw new HttpError(404, "Aucune signature en attente.");
    res.json({ destinataire: masquer(adh.destinataire), envoiSimule: true, ...(await envoyerCode(adh.id, Boolean(adh.objectId))) });
  }),
);

servicesRouter.post(
  "/adhesions/:id/signer",
  requireRole("COOPERATIVE"),
  ah(async (req, res) => {
    const adh = await maAdhesion(req);
    if (!adh.codeHash) throw new HttpError(404, "Aucune signature en attente.");
    const { code } = z.object({ code: z.string().trim().regex(/^\d{6}$/, "Le code comporte 6 chiffres.") }).parse(req.body);
    if (adh.tentatives >= MAX_TENTATIVES) throw new HttpError(429, "Trop de tentatives : demandez un nouveau code.");
    if (!adh.codeExpire || adh.codeExpire < new Date()) throw new HttpError(410, "Code expiré : demandez un nouveau code.");
    if (hashCode(adh.id, code) !== adh.codeHash) {
      if (adh.objectId) await updateParse("AdhesionService", adh.objectId, { tentatives: { __op: "Increment", amount: 1 } });
      else await prisma.adhesionService.update({ where: { id: adh.id }, data: { tentatives: { increment: 1 } } });
      throw new HttpError(400, `Code incorrect (${MAX_TENTATIVES - adh.tentatives - 1} essai(s) restant(s)).`);
    }
    const a = await acteur(req);
    const statut = adh.statut === "ACTIVE" ? "ACTIVE" : adh.partenaire.validationAdhesion ? "EN_ATTENTE_VALIDATION" : "ACTIVE";
    const signedData = { statut, signeLe: new Date(), signePar: a.nom, codeHash: null, codeExpire: null, tentatives: 0, ...(statut === "ACTIVE" && adh.statut !== "ACTIVE" ? { valideeLe: new Date(), valideePar: "Validation automatique" } : {}) };
    const signed = adh.objectId
      ? await updateParse("AdhesionService", adh.objectId, signedData)
      : await prisma.adhesionService.update({ where: { id: adh.id }, data: signedData as any });
    res.json({ ok: true, statut: signed.statut, signeLe: signed.signeLe });
  }),
);

/** Étape 4 : validation (ou rejet) de l'adhésion par le partenaire ou CPP. */
servicesRouter.put(
  "/adhesions/:id/decision",
  requireRole("ADMIN", "PARTENAIRE"),
  ah(async (req, res) => {
    const { decision, motif } = z.object({ decision: z.enum(["VALIDER", "REJETER"]), motif: optStr(500) }).parse(req.body);
    if (decision === "REJETER" && !motif) throw new HttpError(400, "Indiquez le motif du rejet.");
    let adh: any = await prisma.adhesionService.findUnique({ where: { id: String(req.params.id) } });
    if (!adh) {
      const rows = await findAllParse<ParseObject & Record<string, any>>("AdhesionService", { objectId: String(req.params.id) });
      adh = rows[0];
      if (adh) {
        if (statutAdhesionObjet(adh) !== "EN_ATTENTE_VALIDATION") throw new HttpError(409, "Cette adhésion n'est pas en attente de validation.");
        const a = req.user!.role === "ADMIN" ? { nom: req.user!.displayName } : await partenaireGere(req, String(adh.partenaireId));
        const partenaireRows = await findAllParse<ParseObject & Record<string, any>>("Partenaire");
        const partenaire = partenaireRows.find((p) => p.objectId === String(adh.partenaireId) || String(p.prismaId ?? "") === String(adh.partenaireId));
        const partenaireEstCppCredit = [partenaire?.code, partenaire?.nom]
          .some((value) => String(value ?? "").trim().toUpperCase().replace(/[\s_]+/g, "-") === "CPP-CREDIT");
        if (decision === "VALIDER" && partenaireEstCppCredit) {
          const cooperatives = await findAllParse<ParseObject & Record<string, any>>("CppCooperative");
          const cooperative = cooperatives.find((c) => c.objectId === String(adh.cooperativeId) || String(c.prismaId ?? "") === String(adh.cooperativeId));
          if (!cooperative) throw new HttpError(404, "Coopérative Parse introuvable pour CPP-CREDIT.");
          const credits = await findAllParse<ParseObject & Record<string, any>>("CppSmsCredit", { cooperativeId: cooperative.objectId });
          let credit = credits[0];
          let idAdelya = typeof credit?.idAdelya === "string" ? credit.idAdelya : null;
          if (!idAdelya) {
            const membre = await persistAdelyaCooperative(String(cooperative.name ?? cooperative.nom ?? cooperative.raisonSociale ?? cooperative.objectId));
            idAdelya = membre.idAdelya;
            credit = credit
              ? await updateParse("CppSmsCredit", credit.objectId, { cooperativeId: cooperative.objectId, idAdelya, solde: Number(credit.solde ?? credit.credits ?? 0) })
              : await createParse("CppSmsCredit", { cooperativeId: cooperative.objectId, idAdelya, solde: 0 });
          }
        }
        const data = decision === "VALIDER" ? { statut: "ACTIVE", valideeLe: new Date(), valideePar: a.nom, motifRejet: null } : { statut: "REJETEE", motifRejet: motif };
        const updated = await updateParse("AdhesionService", adh.objectId, data);
        if (decision === "VALIDER") await rattacherCooperativeParse(String(adh.cooperativeId), String(adh.partenaireId));
        return res.json({ id: updated.objectId, statut: updated.statut, valideeLe: updated.valideeLe ?? null, motifRejet: updated.motifRejet ?? null });
      }
    }
    if (!adh) throw new HttpError(404, "Adhésion introuvable.");
    const a = await partenaireGere(req, adh.partenaireId);
    if (adh.statut !== "EN_ATTENTE_VALIDATION") throw new HttpError(409, "Cette adhésion n'est pas en attente de validation.");
    res.json(
      await prisma.adhesionService.update({
        where: { id: adh.id },
        data: decision === "VALIDER" ? { statut: "ACTIVE", valideeLe: new Date(), valideePar: a.nom, motifRejet: null } : { statut: "REJETEE", motifRejet: motif },
        select: { id: true, statut: true, valideeLe: true, motifRejet: true },
      }),
    );
  }),
);

servicesRouter.post(
  "/adhesions/:id/resilier",
  requireRole("COOPERATIVE", "ADMIN"),
  ah(async (req, res) => {
    const adh = await prisma.adhesionService.findFirst({ where: { id: String(req.params.id), ...coopScope(req) } });
    if (!adh) throw new HttpError(404, "Adhésion introuvable.");
    await prisma.$transaction([
      prisma.adhesionService.update({ where: { id: adh.id }, data: { statut: "RESILIEE", resilieLe: new Date() } }),
      prisma.membreService.updateMany({ where: { adhesionId: adh.id, actif: true }, data: { actif: false, jusquA: new Date() } }),
    ]);
    res.json({ ok: true });
  }),
);

/* ================================================================== */
/* Demandes                                                             */
/* ================================================================== */

servicesRouter.get(
  "/cibles",
  requireRole("COOPERATIVE"),
  ah(async (req, res) => {
    const cooperativeId = coopScope(req).cooperativeId!;
    const [coop, chauffeurs, proprietaires, vehicules, bureau, cartes, gares] = await Promise.all([
      prisma.cooperative.findUniqueOrThrow({ where: { id: cooperativeId }, select: { id: true, name: true } }),
      prisma.chauffeur.findMany({ where: { cooperativeId, statut: "ACTIF" }, select: { id: true, nom: true, prenom: true }, orderBy: { nom: "asc" } }),
      prisma.proprietaire.findMany({ where: { cooperativeId }, select: { id: true, nom: true }, orderBy: { nom: "asc" } }),
      prisma.vehicule.findMany({ where: { cooperativeId }, select: { id: true, numero: true }, orderBy: { numero: "asc" } }),
      prisma.membreBureau.findMany({ where: { cooperativeId, actif: true }, select: { id: true, nom: true, prenom: true }, orderBy: { nom: "asc" } }),
      prisma.carteEpass.findMany({ where: { cooperativeId, statut: "ACTIVE", expireLe: { gte: new Date() } }, select: { titulaireId: true } }),
      prisma.organisation.findMany({ where: { type: "GARE", actif: true }, select: { id: true, nom: true, sigle: true, rattachements: { where: { cooperativeId }, select: { id: true } } }, orderBy: { nom: "asc" } }),
    ]);
    const avecCarte = new Set(cartes.map((c) => c.titulaireId));
    const e = (id: string) => avecCarte.has(id);
    res.json({
      COOPERATIVE: [{ id: coop.id, libelle: coop.name, epass: true }],
      CHAUFFEUR: chauffeurs.map((c) => ({ id: c.id, libelle: `${c.nom} ${c.prenom ?? ""}`.trim(), epass: e(c.id) })),
      PROPRIETAIRE: proprietaires.map((p) => ({ id: p.id, libelle: p.nom, epass: e(p.id) })),
      VEHICULE: vehicules.map((v) => ({ id: v.id, libelle: v.numero, epass: e(v.id) })),
      MEMBRE: bureau.map((m) => ({ id: m.id, libelle: `${m.nom} ${m.prenom ?? ""}`.trim(), epass: e(m.id) })),
      caisses: gares.map((g) => ({ id: g.id, libelle: g.sigle ? `${g.nom} (${g.sigle})` : g.nom, rattachee: g.rattachements.length > 0 })),
    });
  }),
);

const demandeSchema = z.object({
  operationId: z.string(),
  refId: z.string(),
  periode: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Période au format AAAA-MM.").nullable().optional(),
  montant: z.coerce.number().int().min(0).nullable().optional(),
  piecesFournies: z.array(z.string()).default([]),
  commentaire: optStr(1000),
  modePaiement: z.enum(["EN_LIGNE", "CAISSE_GARE", "POINT_VENTE"]).nullable().optional(),
  caisseId: z.string().nullable().optional(),
  pointVenteId: z.string().nullable().optional(),
  quantite: z.coerce.number().int().min(1).max(10000).nullable().optional(),
  formulaires: z.array(z.object({ pieceId: z.string(), valeurs: z.record(z.string(), z.unknown()) })).max(30).default([]),
  creneau: z.string().datetime({ offset: true }).nullable().optional(), // rendez-vous : créneau choisi
  livraisonLieu: z.enum(["GARE", "POINT_VENTE"]).nullable().optional(),
  livraisonId: z.string().nullable().optional(), // gare (organisation) ou point de vente du partenaire
});

servicesRouter.post(
  "/demandes",
  requireRole("COOPERATIVE"),
  ah(async (req, res) => {
    const cooperativeId = coopScope(req).cooperativeId!;
    const d = demandeSchema.parse(req.body);
    const op = await prisma.operationService.findUnique({ where: { id: d.operationId }, include: { partenaire: true, accord: true } });
    if (!op || !op.partenaire.actif) throw new HttpError(404, "Opération introuvable.");
    if (OPERATIONS_BACK_OFFICE.includes(op.code)) throw new HttpError(409, "Le quitus est demandé automatiquement à l'ATT à la clôture du départ (menu Départs).");
    if (op.locationLocal) throw new HttpError(409, "La location d'un local se demande avec « Demander un local » (type de local, local souhaité) : la gare l'accepte ou la refuse.");
    const coopActivites = (await prisma.cooperative.findUniqueOrThrow({ where: { id: cooperativeId }, select: { typesLignes: true } })).typesLignes;
    if (!partenairePourActivites(op.partenaire, coopActivites)) throw new HttpError(404, "Opération introuvable.");
    if (op.activiteActivee && coopActivites.includes(op.activiteActivee)) throw new HttpError(409, `L'activité ${NOM_ACTIVITE[op.activiteActivee]} est déjà active pour votre coopérative.`);
    const orgsCoop = (await prisma.rattachement.findMany({ where: { cooperativeId }, select: { organisationId: true } })).map((r) => r.organisationId);
    if (op.accord && (!op.accord.actif || !orgsCoop.includes(op.accord.organisationId))) throw new HttpError(404, "Opération introuvable.");
    if (!disponible(op)) throw new HttpError(409, "Cette opération n'est pas ouverte à cette date.");
    const adh = await prisma.adhesionService.findUnique({ where: { cooperativeId_partenaireId: { cooperativeId, partenaireId: op.partenaireId } } });
    if (!adh || adh.statut !== "ACTIVE") throw new HttpError(409, `Votre coopérative doit d'abord adhérer au service ${op.partenaire.nom} (adhésion signée et validée).`);
    if (adh.conditionsVersion !== op.partenaire.conditionsVersion) throw new HttpError(409, "Les conditions du partenaire ont changé : signez la nouvelle version avant toute demande.");
    // Souscription préalable de la coopérative (ex. « proposer les offres ARO à ses membres ») ;
    // pour une résiliation, elle désigne la souscription à résilier.
    if (op.prerequisId && op.type !== "RESILIATION") {
      const pr = await prisma.membreService.findFirst({ where: { adhesionId: adh.id, operationId: op.prerequisId, cible: "COOPERATIVE", refId: cooperativeId, actif: true }, include: { operation: { select: { libelle: true } } } });
      if (!pr) {
        const lib = (await prisma.operationService.findUnique({ where: { id: op.prerequisId }, select: { libelle: true } }))?.libelle ?? "souscription de la coopérative";
        throw new HttpError(409, `Votre coopérative doit d'abord souscrire « ${lib} » auprès de ${op.partenaire.nom}.`);
      }
    }

    // Pièces paramétrées : les formulaires obligatoires sont remplis à la demande ; les fichiers se joignent ensuite
    const piecesOp = await prisma.pieceOperation.findMany({ where: { operationId: op.id }, include: pieceInclude });
    const formulairesRemplis: { pieceId: string; libelle: string; valeurs: Prisma.InputJsonValue }[] = [];
    for (const p of piecesOp.filter((x) => x.type === "FORMULAIRE" && x.formulaire)) {
      const f = d.formulaires.find((x) => x.pieceId === p.id);
      if (!f) {
        if (p.obligatoire) throw new HttpError(400, `Remplissez le formulaire « ${p.formulaire!.titre} ».`);
        continue;
      }
      const champs = p.formulaire!.champs as unknown as Champ[];
      formulairesRemplis.push({ pieceId: p.id, libelle: p.libelle, valeurs: verifierValeurs(champs, await resoudreReferences(cooperativeId, champs, f.valeurs, p.formulaire!.titre), p.formulaire!.titre) });
    }
    // Rendez-vous : créneau du planning de prestation (s'il existe) avec une place libre
    let creneauDemande: Date | null = null;
    let modelePrestationId: string | null = null;
    let pointVenteRdv: string | null = null; // point de vente du créneau choisi
    if (op.type === "RENDEZ_VOUS") {
      const proposes = await prisma.modelePrestation.count({ where: { operationId: op.id, actif: true } });
      if (proposes && !d.creneau) throw new HttpError(400, "Choisissez un créneau de rendez-vous.");
      if (d.creneau) {
        const c = new Date(d.creneau);
        if (c.getTime() < Date.now()) throw new HttpError(400, "Ce créneau est passé.");
        if (proposes) {
          const jour = new Date(`${new Date(c.getTime() + 3 * 3600000).toISOString().slice(0, 10)}T00:00:00Z`);
          const slot = (await creneaux(op.id, jour, jour, d.pointVenteId ?? undefined)).find((x) => new Date(x.debut).getTime() === c.getTime());
          if (!slot) throw new HttpError(400, "Ce créneau n'est pas proposé par le prestataire.");
          if (slot.libres < 1) throw new HttpError(409, "Ce créneau est complet : choisissez-en un autre.");
          modelePrestationId = slot.modeleId;
          pointVenteRdv = slot.pointVente?.id ?? null;
        }
        creneauDemande = c;
      }
    }
    const manquantes = piecesOp.length ? [] : op.piecesRequises.filter((p) => !d.piecesFournies.includes(p));
    if (manquantes.length) throw new HttpError(400, `Pièces manquantes : ${manquantes.join(", ")}.`);
    const libelleCible = await resoudreCible(cooperativeId, op.cible, d.refId);
    // Carte CPP EPASS : une seule carte en service par titulaire ; la perte concerne une carte en service
    const carteEnService = op.epassAction ? await prisma.carteEpass.findFirst({ where: { titulaireType: op.cible as "VEHICULE", titulaireId: d.refId, statut: { in: ["ACTIVE", "SUSPENDUE"] } } }) : null;
    if (op.epassAction === "EMISSION") {
      if (carteEnService) throw new HttpError(409, `${libelleCible} a déjà une carte CPP EPASS (${carteEnService.numero}) : déclarez sa perte pour en commander une nouvelle.`);
      const enCoursCarte = await prisma.demandeService.findFirst({ where: { cooperativeId, refId: d.refId, statut: { in: ["SOUMISE", "EN_COURS"] }, operation: { epassAction: "EMISSION" } } });
      if (enCoursCarte) throw new HttpError(409, `Une commande de carte est déjà en cours pour ${libelleCible} (${enCoursCarte.numero}).`);
    }
    if (op.epassAction === "PERTE" && !carteEnService) throw new HttpError(409, `${libelleCible} n'a pas de carte CPP EPASS en service.`);

    const membre = await prisma.membreService.findFirst({ where: { adhesionId: adh.id, cible: op.cible, refId: d.refId, actif: true, ...(op.type === "RESILIATION" && op.prerequisId ? { operationId: op.prerequisId } : {}) } });
    const dejaSouscrit = op.type === "SOUSCRIPTION" ? await prisma.membreService.findFirst({ where: { adhesionId: adh.id, operationId: op.id, cible: op.cible, refId: d.refId, actif: true } }) : null;
    if (dejaSouscrit) throw new HttpError(409, `${libelleCible} a déjà souscrit « ${op.libelle} ».`);
    if (op.type === "RESILIATION" && !membre) throw new HttpError(409, `${libelleCible} n'est pas adhérent(e) : rien à résilier.`);
    // Demande, déclaration, rendez-vous : réservés aux membres inscrits (souscription validée chez le partenaire)
    if (["DEMANDE", "DECLARATION", "RENDEZ_VOUS"].includes(op.type) && !membre && !(op.cible === "COOPERATIVE" && op.prerequisId)) {
      const souscriptions = await prisma.operationService.findMany({ where: { partenaireId: op.partenaireId, type: "SOUSCRIPTION", cible: op.cible, activiteActivee: null }, select: { libelle: true } });
      if (souscriptions.length) throw new HttpError(409, `${libelleCible} n'est pas inscrit(e) au service ${op.partenaire.nom} : souscrivez d'abord (${souscriptions.map((x) => x.libelle).join(" ou ")}).`);
    }
    const declarationPeriodique = op.type === "DECLARATION" && op.periodicite !== "UNIQUE";
    if (declarationPeriodique) {
      if (!d.periode) throw new HttpError(400, "Indiquez la période déclarée (AAAA-MM).");
      const doublon = await prisma.demandeService.findFirst({ where: { operationId: op.id, cooperativeId, refId: d.refId, periode: d.periode, statut: { notIn: ["REJETEE", "ANNULEE"] } } });
      if (doublon) throw new HttpError(409, `Déclaration ${d.periode} déjà déposée (${doublon.numero}).`);
    }
    if (op.quantiteVariable && !d.quantite) throw new HttpError(400, `Indiquez la quantité commandée${op.unite ? ` (${op.unite})` : ""}.`);
    // Une commande à la quantité (ex. rouleaux d'étiquettes) peut être renouvelée même si la précédente est en cours.
    // Déclaration ponctuelle (sinistre, accident, décès) : plusieurs événements possibles pour un même véhicule
    const enCours = op.quantiteVariable || (op.type === "DECLARATION" && !declarationPeriodique)
      ? null
      : await prisma.demandeService.findFirst({ where: { operationId: op.id, cooperativeId, refId: d.refId, statut: { in: ["SOUMISE", "EN_COURS"] }, ...(op.type === "DECLARATION" ? { periode: d.periode } : {}) } });
    if (enCours) throw new HttpError(409, `Une demande identique est déjà en cours (${enCours.numero}).`);

    let montant = op.gratuit ? 0 : op.prix;
    if (op.prixVariable && !op.gratuit) {
      if (d.montant == null || d.montant <= 0) throw new HttpError(400, "Indiquez le montant de l'opération.");
      montant = d.montant;
    }
    if (op.quantiteVariable) {
      if (!d.quantite) throw new HttpError(400, `Indiquez la quantité commandée${op.unite ? ` (${op.unite})` : ""}.`);
      montant = op.prix * d.quantite;
    }
    // Point de vente du partenaire : il doit traiter cette opération ; carte CPP EPASS exigée selon le lieu
    let pointVenteId: string | null = null;
    if (d.modePaiement === "POINT_VENTE" || (d.pointVenteId && montant === 0)) {
      const pv = d.pointVenteId ? await prisma.pointVente.findFirst({ where: { id: d.pointVenteId, partenaireId: op.partenaireId, actif: true }, include: { operations: { select: { id: true } } } }) : null;
      if (!pv) throw new HttpError(400, "Choisissez un point de vente du partenaire.");
      if (!traiteeAuPointVente(op, pv)) throw new HttpError(400, `Le point de vente « ${pv.nom} » ne traite pas cette opération.`);
      if (pv.epassObligatoire && !(await epassActive(op.cible, d.refId))) throw new HttpError(409, `Carte CPP EPASS obligatoire au point de vente « ${pv.nom} » : ${libelleCible} n'a pas de carte active.`);
      pointVenteId = pv.id;
    }
    if (!pointVenteId && pointVenteRdv) pointVenteId = pointVenteRdv; // rendez-vous dans un point de vente
    // Mode de paiement : en ligne (CPP PAY), en caisse (gare ou bureau de l'intermédiaire) ou au point de vente
    let caisseId: string | null = null;
    if (montant > 0) {
      if (!d.modePaiement) throw new HttpError(400, "Choisissez le mode de paiement.");
      if (!op.modesPaiement.includes(d.modePaiement)) throw new HttpError(400, "Ce mode de paiement n'est pas proposé pour cette offre.");
      if (d.modePaiement === "CAISSE_GARE") {
        const caisse = d.caisseId ? await prisma.organisation.findFirst({ where: { id: d.caisseId, actif: true, OR: [{ type: "GARE" }, ...(op.beneficiaireOrganisationId ? [{ id: op.beneficiaireOrganisationId }] : [])] } }) : null;
        if (!caisse) throw new HttpError(400, "Choisissez la caisse (gare ou bureau) où payer.");
        caisseId = caisse.id;
      }
    }
    // Livraison du document : à une gare ou à un point de vente du partenaire
    let livraison: { livraisonLieu: "GARE" | "POINT_VENTE"; livraisonOrganisationId: string | null; livraisonPointVenteId: string | null } | null = null;
    if (op.livraison) {
      if (!d.livraisonLieu || !d.livraisonId) throw new HttpError(400, "Choisissez le lieu de livraison : une gare ou une agence du partenaire.");
      if (d.livraisonLieu === "GARE") {
        if (!(await prisma.organisation.findFirst({ where: { id: d.livraisonId, type: "GARE", actif: true } }))) throw new HttpError(400, "Gare de livraison introuvable.");
        livraison = { livraisonLieu: "GARE", livraisonOrganisationId: d.livraisonId, livraisonPointVenteId: null };
      } else {
        if (!(await prisma.pointVente.findFirst({ where: { id: d.livraisonId, partenaireId: op.partenaireId, actif: true } }))) throw new HttpError(400, "Agence de livraison introuvable.");
        livraison = { livraisonLieu: "POINT_VENTE", livraisonOrganisationId: null, livraisonPointVenteId: d.livraisonId };
      }
    }
    // Intermédiaire : organisation désignée sur l'offre, sinon l'organisation de l'accord, sinon la gare de rattachement
    const intermediaireOrgId =
      op.comIntermediaire <= 0
        ? null
        : (op.beneficiaireOrganisationId ?? op.accord?.organisationId ?? (await prisma.rattachement.findFirst({ where: { cooperativeId, organisation: { type: "GARE", actif: true } }, select: { organisationId: true } }))?.organisationId ?? null);
    const base = montant; // prix du partenaire
    const comCpp = commission(op.comCppMode, op.comCpp, base);
    const comCoop = commission(op.comCoopMode, op.comCoop, base);
    const comIntermediaire = intermediaireOrgId ? commission(op.comIntermediaireMode, op.comIntermediaire, base) : 0;
    const totalCom = comCpp + comCoop + comIntermediaire;
    if (op.modeCalcul === "DEDUITES" && base > 0 && totalCom > base) throw new HttpError(400, "Montant trop faible au regard des commissions fixes de l'opération.");
    // Commissions ajoutées : la coopérative paie le prix du partenaire + les commissions
    montant = op.modeCalcul === "AJOUTEES" ? base + totalCom : base;
    const netPartenaire = op.modeCalcul === "AJOUTEES" ? base : base - totalCom;
    const a = await acteur(req);
    const jour = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const demande = await prisma.demandeService.create({
      data: {
        numero: `SRV-${jour}-${String(randomInt(0, 100000)).padStart(5, "0")}`,
        cooperativeId,
        partenaireId: op.partenaireId,
        operationId: op.id,
        cible: op.cible,
        refId: d.refId,
        libelleCible,
        periode: declarationPeriodique ? d.periode : null,
        piecesFournies: d.piecesFournies,
        commentaire: d.commentaire ?? null,
        montant,
        comCpp,
        comCoop,
        comIntermediaire,
        intermediaireId: comIntermediaire > 0 ? intermediaireOrgId : null,
        netPartenaire,
        ...(livraison ?? {}),
        paiementStatut: montant > 0 ? "A_PAYER" : "GRATUIT",
        modePaiement: montant > 0 ? d.modePaiement : null,
        caisseId,
        pointVenteId,
        quantite: op.quantiteVariable ? d.quantite : null,
        creneauDemande,
        modelePrestationId,
        etapes: [etape(creneauDemande ? `Rendez-vous demandé le ${creneauDemande.toLocaleString("fr-FR", { timeZone: "Indian/Antananarivo", dateStyle: "medium", timeStyle: "short" })}` : "Demande soumise", a.nom)],
        pieces: { create: formulairesRemplis.map((f) => ({ pieceId: f.pieceId, libelle: f.libelle, type: "FORMULAIRE" as const, valeurs: f.valeurs, auteurNom: a.nom })) },
      },
    });
    // Perte déclarée : la carte est désactivée tout de suite (elle ne doit plus servir)
    if (op.epassAction === "PERTE" && carteEnService) {
      await prisma.carteEpass.update({ where: { id: carteEnService.id }, data: { statut: "PERDUE", motif: `Perte déclarée (${demande.numero})` } });
      await prisma.demandeService.update({ where: { id: demande.id }, data: { etapes: [...(demande.etapes as object[]), etape(`Carte ${carteEnService.numero} déclarée perdue et désactivée`, a.nom)] } });
    }
    // Matériel fourni (tablette, TPE…) : commande de matériel suivie par CPP (Gestion du matériel)
    const cmd = await commandeDepuisDemande(demande, op, a.nom);
    if (cmd) await prisma.demandeService.update({ where: { id: demande.id }, data: { etapes: [...(demande.etapes as object[]), etape(`Commande de matériel ${cmd.numero} enregistrée`, a.nom)] } });
    res.status(201).json(demande);
  }),
);

const demandeInclude = {
  partenaire: { select: { id: true, code: true, nom: true, couleur: true, photo: true } },
  operation: { select: { id: true, code: true, libelle: true, type: true, typeDemande: true, delaiJours: true, dureeValeur: true, dureeUnite: true, typeDocument: { select: { id: true, code: true, libelle: true, typeVehicule: true } } } },
  cooperative: { select: { id: true, name: true } },
  intermediaire: { select: { id: true, nom: true, sigle: true } },
  caisse: { select: { id: true, nom: true, sigle: true } },
  pointVente: { select: { id: true, nom: true, tpeCppPay: true } },
  _count: { select: { messages: { where: { interne: false } } } }, // notes internes non comptées (invisibles pour la coopérative)
} satisfies Prisma.DemandeServiceInclude;

async function demandesWhere(req: Request): Promise<Prisma.DemandeServiceWhereInput> {
  const a = await acteur(req);
  if (a.role === "ADMIN") return {};
  if (a.role === "COOPERATIVE") return { cooperativeId: a.cooperativeId! };
  if (a.role === "PARTENAIRE") return { partenaireId: a.partenaireId ?? "__aucun__" };
  if (a.role === "ORGANISATION") {
    const org = a.organisationId ?? "__aucun__";
    return { OR: [{ caisseId: org }, { intermediaireId: org }, { operation: { accord: { mandataireId: org } } }] }; // caisse, intermédiation ou intermédiaire agréé
  }
  throw new HttpError(403, "Accès refusé.");
}

servicesRouter.get(
  "/demandes",
  ah(async (req, res) => {
    const q = req.query;
    const s = (k: string) => (typeof q[k] === "string" && q[k] ? (q[k] as string) : undefined);
    const where: Prisma.DemandeServiceWhereInput = {
      ...(await demandesWhere(req)),
      ...(s("partenaireId") ? { partenaireId: s("partenaireId") } : {}),
      ...(s("type") ? { operation: { type: s("type") as never } } : {}),
      ...(s("statut") ? { statut: s("statut") as never } : {}),
      ...(s("paiement") ? { paiementStatut: s("paiement") as never } : {}),
      ...(s("periode") ? { periode: s("periode") } : {}),
      ...(s("search") ? { OR: [{ numero: { contains: s("search"), mode: "insensitive" } }, { libelleCible: { contains: s("search"), mode: "insensitive" } }] } : {}),
    };
    res.json(await prisma.demandeService.findMany({ where, include: demandeInclude, orderBy: { createdAt: "desc" }, take: 500 }));
  }),
);

async function demandeAccessible(req: Request, id: string) {
  const d = await prisma.demandeService.findFirst({ where: { id, ...(await demandesWhere(req)) }, include: { ...demandeInclude, operation: { include: { typeDocument: true, accord: { include: { mandataire: { select: { nom: true, sigle: true } } } } } } } });
  if (!d) throw new HttpError(404, "Demande introuvable.");
  return d;
}

servicesRouter.get(
  "/demandes/:id",
  ah(async (req, res) => {
    const a = await acteur(req);
    const d = await demandeAccessible(req, String(req.params.id));
    const messages = await prisma.demandeMessage.findMany({
      where: { demandeId: d.id, ...(a.role === "COOPERATIVE" || a.role === "ORGANISATION" ? { interne: false } : {}) },
      orderBy: { createdAt: "asc" },
    });
    let document: { id: string; type: string; libelle: string | null; version: number; numero: string | null; dateValidite: Date | null; fichier: string | null; url: string | null } | null = null;
    if (d.documentProduitId && d.cible === "VEHICULE") {
      const x = await prisma.documentVersion.findUnique({ where: { id: d.documentProduitId } });
      if (x) document = { id: x.id, type: x.type, libelle: x.libelle, version: x.version, numero: x.numero, dateValidite: x.dateValidite, fichier: x.fichier, url: x.fichier ? `/api/v2/files/${x.fichier}` : null };
    } else if (d.documentProduitId) {
      const x = await prisma.membreDocument.findUnique({ where: { id: d.documentProduitId } });
      if (x) document = { id: x.id, type: "MEMBRE", libelle: x.libelle, version: x.version, numero: x.numero, dateValidite: x.dateValidite, fichier: x.fichier, url: x.fichier ? `/api/membres-fichiers/${x.fichier}` : null };
    }
    const pieces = await etatPieces(d.id, d.operationId);
    const peutTraiter = a.role === "ADMIN" || (a.role === "PARTENAIRE" && a.partenaireId === d.partenaireId) || (a.role === "ORGANISATION" && !!a.organisationId && d.operation.accord?.mandataireId === a.organisationId);
    // Note interne de l'opération : réservée au super admin
    const operation = { ...d.operation, noteInterne: a.role === "ADMIN" ? d.operation.noteInterne : undefined };
    res.json({ ...d, operation, messages, document, pieces: pieces.lignes, piecesManquantes: pieces.manquantes, peutTraiter, mandataire: d.operation.accord?.mandataire ?? null });
  }),
);

/** Échange sur une demande : message (coopérative, partenaire, CPP) ou note interne (partenaire, CPP), avec pièces jointes. */
servicesRouter.post(
  "/demandes/:id/messages",
  requireRole("COOPERATIVE", "PARTENAIRE", "ADMIN", "ORGANISATION"),
  uploadPlusieurs.array("fichiers", 5),
  ah(async (req, res) => {
    const fichiers = (req.files as Express.Multer.File[] | undefined) ?? [];
    try {
      const a = await acteur(req);
      const d = await demandeAccessible(req, String(req.params.id));
      const { texte, interne } = z.object({ texte: z.string().trim().min(1, "Message vide.").max(3000), interne: z.enum(["true", "false"]).optional() }).parse(req.body);
      const estInterne = interne === "true";
      if (estInterne && a.role === "COOPERATIVE") throw new HttpError(403, "Seuls le partenaire et CPP peuvent écrire une note interne.");
      if (a.role === "ORGANISATION" && d.operation.accord?.mandataireId !== a.organisationId) throw new HttpError(403, "Seul l'intermédiaire agréé échange sur cette demande.");
      const m = await prisma.demandeMessage.create({
        data: { demandeId: d.id, auteurRole: a.role === "COOPERATIVE" ? "COOPERATIVE" : a.role === "ADMIN" ? "ADMIN" : "PARTENAIRE", auteurNom: a.role === "ORGANISATION" ? `${a.nom} (intermédiaire agréé)` : a.nom, texte, interne: estInterne, fichiers: fichiers.map((f) => ({ nom: f.originalname.slice(0, 120), fichier: f.filename })) },
      });
      res.status(201).json(m);
    } catch (e) {
      for (const f of fichiers) await supprimerFichier(f.filename);
      throw e;
    }
  }),
);

servicesRouter.post(
  "/demandes/:id/annuler",
  requireRole("COOPERATIVE"),
  ah(async (req, res) => {
    const d = await prisma.demandeService.findFirst({ where: { id: String(req.params.id), ...coopScope(req) } });
    if (!d) throw new HttpError(404, "Demande introuvable.");
    if (d.statut !== "SOUMISE") throw new HttpError(409, "Seule une demande non encore prise en charge peut être annulée.");
    if (d.paiementStatut === "PAYE" || d.paiementStatut === "REVERSE") throw new HttpError(409, "Demande déjà payée : contactez CPP.");
    const etapes = [...(d.etapes as object[]), etape("Demande annulée par la coopérative", (await acteur(req)).nom)];
    const u = await prisma.demandeService.update({ where: { id: d.id }, data: { statut: "ANNULEE", etapes } });
    await suivreDemande(d.id, "ANNULEE");
    res.json(u);
  }),
);

/**
 * Traitement par le partenaire (ou CPP) : prise en charge, validation, rejet.
 * La validation peut joindre une confirmation et des justificatifs ; si l'opération produit un document
 * pour un véhicule (ex. renouvellement d'assurance), le fichier et sa date de validité sont obligatoires
 * et remplacent la version en vigueur du papier du véhicule.
 */
servicesRouter.put(
  "/demandes/:id/traitement",
  requireRole("ADMIN", "PARTENAIRE", "ORGANISATION"),
  uploadPlusieurs.fields([{ name: "justificatifs", maxCount: 5 }, { name: "document", maxCount: 1 }]),
  ah(async (req, res) => {
    const files = req.files as Fichiers;
    try {
      const d = await demandeAccessible(req, String(req.params.id));
      const a = await gestionnaireDemande(req, d);
      if (OPERATIONS_BACK_OFFICE.includes(d.operation.code)) throw new HttpError(409, "Le quitus se valide ou se refuse depuis son contrôle (papiers et contrôles visuels).");
      const b = z
        .object({
          statut: z.enum(["EN_COURS", "VALIDEE", "REJETEE"]),
          motif: optStr(500),
          confirmation: optStr(3000),
          docNumero: optStr(60),
          docDateDebut: z.string().nullable().optional(),
          docDateValidite: z.string().nullable().optional(),
          rdvDebut: z.string().nullable().optional(), // « AAAA-MM-JJTHH:MM » heure de Madagascar
          rdvDureeMinutes: z.coerce.number().int().min(5).max(1440).nullable().optional(),
          rdvLieu: optStr(120),
        })
        .parse(req.body);
      const permis: Record<string, string[]> = { SOUMISE: ["EN_COURS", "VALIDEE", "REJETEE"], EN_COURS: ["VALIDEE", "REJETEE"] };
      if (!permis[d.statut]?.includes(b.statut)) throw new HttpError(409, `Transition impossible : ${d.statut} → ${b.statut}.`);
      if (b.statut === "REJETEE" && !b.motif) throw new HttpError(400, "Indiquez le motif du rejet.");
      if (b.statut === "VALIDEE" && d.paiementStatut === "A_PAYER") throw new HttpError(409, "Paiement non reçu : enregistrez le paiement avant de valider.");
      if (b.statut === "VALIDEE") {
        const { manquantes } = await etatPieces(d.id, d.operationId);
        if (manquantes.length) throw new HttpError(409, `Pièces obligatoires manquantes : ${manquantes.join(", ")}.`);
      }

      const docFile = files?.document?.[0];
      const td = d.operation.typeDocument;
      const produitDocument = b.statut === "VALIDEE" && td && d.cible !== "COOPERATIVE";
      if (produitDocument && (!docFile || !b.docDateValidite)) throw new HttpError(400, `Joignez le nouveau document « ${td!.libelle} » et sa date de fin de validité.`);
      const dateValidite = b.docDateValidite ? parseDay(b.docDateValidite) : null;
      const dateDebut = b.docDateDebut ? parseDay(b.docDateDebut) : null;
      if (dateValidite && dateDebut && dateValidite <= dateDebut) throw new HttpError(400, "La fin de validité doit être après le début.");

      // Rendez-vous : date confirmée (créneau demandé par défaut), inscrite dans les indisponibilités
      let rdv: { debut: Date; fin: Date; lieu: string | null } | null = null;
      if (b.statut === "VALIDEE" && d.operation.type === "RENDEZ_VOUS") {
        const modele = d.modelePrestationId ? await prisma.modelePrestation.findUnique({ where: { id: d.modelePrestationId } }) : null;
        const debut = b.rdvDebut ? new Date(`${b.rdvDebut.length === 16 ? b.rdvDebut : b.rdvDebut.slice(0, 16)}:00+03:00`) : d.creneauDemande;
        if (!debut || Number.isNaN(debut.getTime())) throw new HttpError(400, "Indiquez la date et l'heure du rendez-vous.");
        const duree = b.rdvDureeMinutes ?? modele?.dureeMinutes ?? 60;
        rdv = { debut, fin: new Date(debut.getTime() + duree * 60000), lieu: b.rdvLieu ?? modele?.lieu ?? null };
      }
      const quandRdv = rdv ? rdv.debut.toLocaleString("fr-FR", { timeZone: "Indian/Antananarivo", dateStyle: "full", timeStyle: "short" }) : "";
      const libelle = { EN_COURS: "Prise en charge", VALIDEE: rdv ? `Rendez-vous confirmé le ${quandRdv}${rdv.lieu ? ` — ${rdv.lieu}` : ""}` : d.operation.activiteActivee ? `Demande validée : activité ${NOM_ACTIVITE[d.operation.activiteActivee]} activée` : "Demande validée", REJETEE: `Demande rejetée : ${b.motif}` }[b.statut];
      const justificatifs = files?.justificatifs ?? [];
      await prisma.$transaction(async (tx) => {
        let documentProduitId: string | null = null;
        if (produitDocument && d.cible !== "VEHICULE") {
          // Document d'un membre (chauffeur, propriétaire, membre de bureau)
          const titulaireType = d.cible as "CHAUFFEUR" | "PROPRIETAIRE" | "MEMBRE";
          const last = await tx.membreDocument.aggregate({ where: { titulaireType, titulaireId: d.refId, typeDocumentId: td!.id }, _max: { version: true } });
          const doc = await tx.membreDocument.create({
            data: { cooperativeId: d.cooperativeId, titulaireType, titulaireId: d.refId, typeDocumentId: td!.id, libelle: td!.libelle, version: (last._max.version ?? 0) + 1, numero: b.docNumero ?? null, dateValidite, fichier: docFile!.filename, auteurNom: `${a.nom} (demande ${d.numero})` },
          });
          documentProduitId = doc.id;
        } else if (produitDocument) {
          const typeV = td!.typeVehicule ?? "AUTRE";
          const last = await tx.documentVersion.aggregate({ where: { vehiculeId: d.refId, type: typeV }, _max: { version: true } });
          const doc = await tx.documentVersion.create({
            data: { vehiculeId: d.refId, type: typeV, libelle: typeV === "AUTRE" ? td!.libelle : null, version: (last._max.version ?? 0) + 1, numero: b.docNumero ?? null, origine: d.partenaire.nom, dateEmission: new Date(), dateDebut, dateValidite, fichier: docFile!.filename, commentaire: `Délivré via la demande ${d.numero}`, auteurNom: a.nom },
          });
          documentProduitId = doc.id;
          if (DOC_SUIVIS.includes(typeV as DocumentType)) {
            const cur = { numero: b.docNumero ?? null, dateDebut, dateValidite: dateValidite!, fichierUrl: `/api/v2/files/${docFile!.filename}` };
            await tx.documentVehicule.upsert({ where: { vehiculeId_type: { vehiculeId: d.refId, type: typeV as DocumentType } }, create: { vehiculeId: d.refId, type: typeV as DocumentType, ...cur }, update: cur });
          }
          await tx.vehiculeEvent.create({ data: { vehiculeId: d.refId, type: "DOCUMENT", message: `${td!.libelle} : nouvelle version délivrée par ${d.partenaire.nom} (demande ${d.numero})`, auteurNom: a.nom } });
        }
        const realisee = b.statut === "VALIDEE" && d.operation.type !== "RENDEZ_VOUS" ? new Date() : null;
        const finP = realisee ? finPrestation(realisee, d.operation) : null;
        const etapesSuite = [...(d.etapes as object[]), etape(libelle, a.nom), ...(finP ? [etape(`Prestation réalisée — fin de prestation le ${jourMg(finP)} (durée ${d.operation.dureeValeur} ${DUREE_TXT[d.operation.dureeUnite!]})`, a.nom)] : [])];
        await tx.demandeService.update({
          where: { id: d.id },
          data: { statut: b.statut, motif: b.motif ?? null, etapes: etapesSuite, ...(realisee ? { realiseeLe: realisee, dateFinPrestation: finP } : {}), ...(documentProduitId ? { documentProduitId } : {}), ...(rdv ? { rdvDebut: rdv.debut, rdvFin: rdv.fin, rdvLieu: rdv.lieu } : {}) },
        });
        if (rdv) await inscrireRendezVous(tx, d, `RDV ${d.partenaire.nom} — ${d.operation.libelle}`, rdv.debut, rdv.fin, rdv.lieu, a.nom);
        if (b.confirmation || justificatifs.length || (b.statut === "REJETEE" && b.motif)) {
          await tx.demandeMessage.create({
            data: {
              demandeId: d.id,
              auteurRole: a.role === "ADMIN" ? "ADMIN" : "PARTENAIRE",
              auteurNom: a.nom,
              texte: b.confirmation ?? (b.statut === "REJETEE" ? `Demande rejetée : ${b.motif}` : "Justificatifs joints."),
              fichiers: justificatifs.map((f) => ({ nom: f.originalname.slice(0, 120), fichier: f.filename })),
            },
          });
        }
        if (b.statut !== "VALIDEE") return;
        const adh = await tx.adhesionService.findUniqueOrThrow({ where: { cooperativeId_partenaireId: { cooperativeId: d.cooperativeId, partenaireId: d.partenaireId } } });
        if (d.operation.type === "SOUSCRIPTION" && d.operation.optionVoyage) await publierOptionVoyage(tx, d.cooperativeId, d.operation, d.partenaire, d.operation.accord?.mandataireId ?? null, d.operation.accord?.commissionCoopPar ?? "MANDATAIRE");
        if (d.operation.type === "RESILIATION" && d.cible === "COOPERATIVE") await tx.optionVoyage.updateMany({ where: { cooperativeId: d.cooperativeId, ...(d.operation.prerequisId ? { operationId: d.operation.prerequisId } : { operationId: { not: null }, repartition: { path: ["partenaireId"], equals: d.partenaireId } }) }, data: { actif: false } });
        if (d.operation.type === "SOUSCRIPTION" && d.operation.activiteActivee) {
          const c = await tx.cooperative.findUniqueOrThrow({ where: { id: d.cooperativeId }, select: { typesLignes: true } });
          if (!c.typesLignes.includes(d.operation.activiteActivee)) await tx.cooperative.update({ where: { id: d.cooperativeId }, data: { typesLignes: [...c.typesLignes, d.operation.activiteActivee] } });
        }
        if (d.operation.type === "SOUSCRIPTION") await tx.membreService.create({ data: { adhesionId: adh.id, operationId: d.operationId, cible: d.cible, refId: d.refId, libelle: d.libelleCible, jusquA: finP } });
        if (d.operation.type === "RESILIATION") await tx.membreService.updateMany({ where: { adhesionId: adh.id, cible: d.cible, refId: d.refId, actif: true, ...(d.operation.prerequisId ? { operationId: d.operation.prerequisId } : {}) }, data: { actif: false, jusquA: new Date() } });
      });
      // Commande de carte CPP EPASS validée : la carte est émise au titulaire
      if (b.statut === "VALIDEE" && d.operation.epassAction === "EMISSION") {
        const dejaCarte = await prisma.carteEpass.findFirst({ where: { titulaireType: d.cible as "VEHICULE", titulaireId: d.refId, statut: { in: ["ACTIVE", "SUSPENDUE"] } } });
        const carte = dejaCarte ?? (await emettre(d.cooperativeId, d.cible as "VEHICULE", d.refId));
        const apres = await prisma.demandeService.findUniqueOrThrow({ where: { id: d.id } });
        await prisma.demandeService.update({ where: { id: d.id }, data: { etapes: [...(apres.etapes as object[]), etape(dejaCarte ? `Carte déjà en service : ${carte.numero}` : `Carte CPP EPASS émise : ${carte.numero}`, a.nom)] } });
      }
      await suivreDemande(d.id, b.statut); // commande de matériel liée : validée ou annulée avec la demande
      res.json(await prisma.demandeService.findUnique({ where: { id: d.id }, include: demandeInclude }));
    } catch (e) {
      for (const f of tousFichiers(files)) await supprimerFichier(f.filename);
      throw e;
    }
  }),
);

/**
 * Prestation terminée (ex. contrôle technique passé au rendez-vous) : la date de fin de la prestation
 * est calculée à partir de la date de réalisation et de la durée de l'opération.
 */
servicesRouter.put(
  "/demandes/:id/terminer",
  requireRole("ADMIN", "PARTENAIRE", "ORGANISATION"),
  ah(async (req, res) => {
    const d = await demandeAccessible(req, String(req.params.id));
    const a = await gestionnaireDemande(req, d);
    const { date, commentaire } = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), commentaire: optStr(500) }).parse(req.body);
    if (d.statut !== "VALIDEE") throw new HttpError(409, "Seule une demande validée peut être marquée terminée.");
    if (d.realiseeLe) throw new HttpError(409, "La prestation est déjà terminée.");
    const realisee = date ? new Date(`${date}T12:00:00+03:00`) : d.rdvFin ?? new Date();
    if (realisee.getTime() > Date.now() + 86400000) throw new HttpError(400, "La date de réalisation ne peut pas être dans le futur.");
    if (d.rdvDebut && realisee.getTime() < d.rdvDebut.getTime() - 86400000) throw new HttpError(400, "La date de réalisation précède le rendez-vous.");
    const finP = finPrestation(realisee, d.operation);
    const libelle = `Prestation terminée le ${jourMg(realisee)}${finP ? ` — fin de prestation le ${jourMg(finP)} (durée ${d.operation.dureeValeur} ${DUREE_TXT[d.operation.dureeUnite!]})` : ""}${commentaire ? ` : ${commentaire}` : ""}`;
    res.json(
      await prisma.demandeService.update({
        where: { id: d.id },
        data: { realiseeLe: realisee, dateFinPrestation: finP, etapes: [...(d.etapes as object[]), etape(libelle, a.nom)] },
        include: demandeInclude,
      }),
    );
  }),
);

/** Paiement : reçu (CPP, partenaire, ou gare pour un paiement en caisse), puis commissions reversées (CPP). */
servicesRouter.put(
  "/demandes/:id/paiement",
  requireRole("ADMIN", "PARTENAIRE", "ORGANISATION"),
  ah(async (req, res) => {
    const a = await acteur(req);
    const d = await demandeAccessible(req, String(req.params.id));
    const { etape: e, reference } = z.object({ etape: z.enum(["PAYE", "REVERSE"]), reference: optStr(80) }).parse(req.body);
    if (a.role === "ORGANISATION" && (d.modePaiement !== "CAISSE_GARE" || d.caisseId !== a.organisationId)) throw new HttpError(403, "Cette demande n'est pas à encaisser dans votre gare.");
    if (e === "REVERSE" && a.role !== "ADMIN") throw new HttpError(403, "Le reversement des commissions est fait par CPP.");
    if (e === "PAYE") {
      if (d.paiementStatut !== "A_PAYER") throw new HttpError(409, "Cette demande n'est pas en attente de paiement.");
      if (d.statut === "REJETEE" || d.statut === "ANNULEE") throw new HttpError(409, "Demande rejetée ou annulée.");
      if (!reference) throw new HttpError(400, d.modePaiement === "CAISSE_GARE" ? "Indiquez le n° du reçu de caisse." : d.modePaiement === "POINT_VENTE" ? "Indiquez la référence de la transaction TPE CPP PAY." : "Indiquez la référence de la transaction (CPP PAY, Mobile Money…).");
    }
    if (e === "REVERSE" && (d.paiementStatut !== "PAYE" || d.statut !== "VALIDEE")) throw new HttpError(409, "Les commissions se reversent après paiement et validation de la demande.");
    const lieu = d.modePaiement === "CAISSE_GARE" ? ` en caisse ${d.caisse?.sigle ?? d.caisse?.nom ?? ""}`.trimEnd() : d.modePaiement === "POINT_VENTE" ? ` au point de vente ${d.pointVente?.nom ?? ""}`.trimEnd() : " en ligne";
    const libelle = e === "PAYE" ? `Paiement reçu${lieu} (réf. ${reference})` : "Commissions reversées (CPP, coopérative, intermédiaire) et net transmis au partenaire";
    res.json(
      await prisma.demandeService.update({
        where: { id: d.id },
        data: { paiementStatut: e, ...(e === "PAYE" ? { paiementReference: reference, payeLe: new Date() } : { reverseLe: new Date() }), etapes: [...(d.etapes as object[]), etape(libelle, a.nom)] },
        include: demandeInclude,
      }),
    );
  }),
);

/* ================================================================== */
/* Suivi : déclarations attendues, revenus, rapport                     */
/* ================================================================== */

servicesRouter.get(
  "/declarations/attendues",
  ah(async (req, res) => {
    const a = await acteur(req);
    const periode = typeof req.query.periode === "string" && /^\d{4}-\d{2}$/.test(req.query.periode) ? req.query.periode : new Date().toISOString().slice(0, 7);
    const where = { ...adhesionsWhere(a, req), statut: "ACTIVE" as const };
    const adhesions = await prisma.adhesionService.findMany({
      where,
      include: { cooperative: { select: { id: true, name: true } }, membres: { where: { actif: true } }, partenaire: { include: { operations: { where: { type: "DECLARATION", obligatoire: true, actif: true, periodicite: "MENSUELLE" } } } } },
    });
    const deposees = await prisma.demandeService.findMany({ where: { cooperativeId: { in: adhesions.map((x) => x.cooperativeId) }, periode, statut: { notIn: ["REJETEE", "ANNULEE"] } }, select: { operationId: true, cooperativeId: true, refId: true, numero: true, statut: true } });
    const lignes = [];
    for (const ad of adhesions) {
      for (const op of ad.partenaire.operations) {
        const cibles = op.cible === "COOPERATIVE" ? [{ refId: ad.cooperativeId, libelle: ad.cooperative.name }] : ad.membres.filter((m) => m.cible === op.cible).map((m) => ({ refId: m.refId, libelle: m.libelle }));
        for (const c of cibles) {
          const dep = deposees.find((x) => x.operationId === op.id && x.cooperativeId === ad.cooperativeId && x.refId === c.refId);
          lignes.push({ cooperative: ad.cooperative, partenaire: { id: ad.partenaireId, nom: ad.partenaire.nom, couleur: ad.partenaire.couleur }, operation: { id: op.id, libelle: op.libelle, cible: op.cible, prixVariable: op.prixVariable }, cible: c, deposee: dep ?? null });
        }
      }
    }
    res.json({ periode, lignes, manquantes: lignes.filter((l) => !l.deposee).length });
  }),
);

servicesRouter.get(
  "/revenus",
  requireRole("COOPERATIVE", "ADMIN"),
  ah(async (req, res) => {
    const annee = Number(req.query.annee) || new Date().getFullYear();
    const pid = typeof req.query.partenaireId === "string" && req.query.partenaireId ? req.query.partenaireId : undefined;
    const demandes = await prisma.demandeService.findMany({
      where: { ...coopScope(req), ...(pid ? { partenaireId: pid } : {}), createdAt: { gte: new Date(Date.UTC(annee, 0, 1)), lt: new Date(Date.UTC(annee + 1, 0, 1)) }, statut: { notIn: ["REJETEE", "ANNULEE"] }, montant: { gt: 0 } },
      include: { partenaire: { select: { nom: true, couleur: true } } },
    });
    const mois = Array.from({ length: 12 }, (_, i) => ({ mois: `${annee}-${String(i + 1).padStart(2, "0")}`, acquis: 0, enAttente: 0 }));
    const parPartenaire = new Map<string, { partenaire: string; couleur: string; demandes: number; montant: number; commission: number }>();
    for (const d of demandes) {
      const m = mois[d.createdAt.getUTCMonth()];
      if (d.paiementStatut === "REVERSE") m.acquis += d.comCoop;
      else m.enAttente += d.comCoop;
      const p = parPartenaire.get(d.partenaireId) ?? { partenaire: d.partenaire.nom, couleur: d.partenaire.couleur, demandes: 0, montant: 0, commission: 0 };
      p.demandes++;
      p.montant += d.montant;
      p.commission += d.comCoop;
      parPartenaire.set(d.partenaireId, p);
    }
    res.json({
      annee,
      totaux: { acquis: mois.reduce((s, m) => s + m.acquis, 0), enAttente: mois.reduce((s, m) => s + m.enAttente, 0), montantServices: demandes.reduce((s, d) => s + d.montant, 0) },
      mois,
      parPartenaire: [...parPartenaire.values()].sort((a, b) => b.commission - a.commission),
    });
  }),
);

servicesRouter.get(
  "/rapport",
  requireRole("ADMIN", "PARTENAIRE"),
  ah(async (req, res) => {
    const a = await acteur(req);
    const from = typeof req.query.from === "string" && req.query.from ? parseDay(req.query.from) : new Date(Date.UTC(new Date().getFullYear(), 0, 1));
    const to = typeof req.query.to === "string" && req.query.to ? new Date(parseDay(req.query.to).getTime() + 86400000) : new Date(Date.now() + 86400000);
    const pid = a.role === "PARTENAIRE" ? a.partenaireId ?? "__aucun__" : typeof req.query.partenaireId === "string" && req.query.partenaireId ? req.query.partenaireId : undefined;
    const demandes = await prisma.demandeService.findMany({
      where: { createdAt: { gte: from, lt: to }, statut: { notIn: ["REJETEE", "ANNULEE"] }, ...(pid ? { partenaireId: pid } : {}) },
      include: { partenaire: { select: { id: true, nom: true, couleur: true } }, cooperative: { select: { id: true, name: true } }, intermediaire: { select: { nom: true, sigle: true } } },
    });
    type Agg = { demandes: number; montant: number; encaisse: number; aEncaisser: number; comCpp: number; comCoop: number; comIntermediaire: number; netPartenaire: number; reverse: number; aReverser: number };
    const vide = (): Agg => ({ demandes: 0, montant: 0, encaisse: 0, aEncaisser: 0, comCpp: 0, comCoop: 0, comIntermediaire: 0, netPartenaire: 0, reverse: 0, aReverser: 0 });
    const add = (x: Agg, d: (typeof demandes)[number]) => {
      x.demandes++;
      x.montant += d.montant;
      if (d.paiementStatut === "A_PAYER") x.aEncaisser += d.montant;
      if (d.paiementStatut === "PAYE" || d.paiementStatut === "REVERSE") x.encaisse += d.montant;
      x.comCpp += d.comCpp;
      x.comCoop += d.comCoop;
      x.comIntermediaire += d.comIntermediaire;
      x.netPartenaire += d.netPartenaire;
      if (d.paiementStatut === "REVERSE") x.reverse += d.comCoop + d.comIntermediaire + d.netPartenaire;
      if (d.paiementStatut === "PAYE") x.aReverser += d.comCoop + d.comIntermediaire + d.netPartenaire;
    };
    const total = vide();
    const parPartenaire = new Map<string, Agg & { nom: string; couleur: string }>();
    const parCoop = new Map<string, Agg & { nom: string }>();
    const parIntermediaire = new Map<string, { nom: string; commission: number }>();
    for (const d of demandes) {
      add(total, d);
      const p = parPartenaire.get(d.partenaireId) ?? { ...vide(), nom: d.partenaire.nom, couleur: d.partenaire.couleur };
      add(p, d);
      parPartenaire.set(d.partenaireId, p);
      const c = parCoop.get(d.cooperativeId) ?? { ...vide(), nom: d.cooperative.name };
      add(c, d);
      parCoop.set(d.cooperativeId, c);
      if (d.intermediaire && d.comIntermediaire) {
        const i = parIntermediaire.get(d.intermediaireId!) ?? { nom: d.intermediaire.sigle ?? d.intermediaire.nom, commission: 0 };
        i.commission += d.comIntermediaire;
        parIntermediaire.set(d.intermediaireId!, i);
      }
    }
    res.json({ periode: { from: from.toISOString().slice(0, 10), to: new Date(to.getTime() - 86400000).toISOString().slice(0, 10) }, total, parPartenaire: [...parPartenaire.values()], parCooperative: [...parCoop.values()], parIntermediaire: [...parIntermediaire.values()] });
  }),
);

/* ================================================================== */
/* Gestion des documents : types, partenaires qui les délivrent, flotte */
/* ================================================================== */

const typeDocSchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_]{2,40}$/),
  libelle: z.string().trim().min(2).max(100),
  cible: z.enum(["VEHICULE", "CHAUFFEUR", "PROPRIETAIRE", "COOPERATIVE", "MEMBRE", "PARTENAIRE", "ORGANISATION", "PERSONNEL"]),
  typesOrganisation: z.array(z.enum(["GARE", "REGULATEUR", "COLLECTIF", "AUTRE"])).optional(),
  categoriesPartenaire: z.array(z.enum(CATEGORIES)).optional(),
  alerteJours: z.coerce.number().int().min(1).max(365).optional(),
  exigeAuDepart: z.boolean().optional(),
  typeVehicule: z.enum(["ASSURANCE", "LICENCE", "CARTE_GRISE", "VISITE_TECHNIQUE", "AUTRE"]).nullable().optional(),
  dureeValiditeMois: z.coerce.number().int().min(1).max(240).nullable().optional(),
  obligatoire: z.boolean().default(false),
  description: optStr(500),
});

servicesRouter.get(
  "/types-documents",
  ah(async (_req, res) => {
    res.json(
      await prisma.typeDocument.findMany({
        include: { operations: { where: { actif: true, partenaire: { actif: true } }, select: { id: true, libelle: true, type: true, prix: true, gratuit: true, prixVariable: true, partenaire: { select: { id: true, nom: true, couleur: true, categorie: true } } } } },
        orderBy: [{ cible: "asc" }, { libelle: "asc" }],
      }),
    );
  }),
);

servicesRouter.post(
  "/types-documents",
  requireRole("ADMIN"),
  ah(async (req, res) => {
    res.status(201).json(await prisma.typeDocument.create({ data: typeDocSchema.parse(req.body) }));
  }),
);

servicesRouter.put(
  "/types-documents/:id",
  requireRole("ADMIN"),
  ah(async (req, res) => {
    const id = String(req.params.id);
    if (!(await prisma.typeDocument.findUnique({ where: { id } }))) throw new HttpError(404, "Type de document introuvable.");
    res.json(await prisma.typeDocument.update({ where: { id }, data: typeDocSchema.parse(req.body) }));
  }),
);

/** Documents de la flotte : papiers suivis et autres documents (dernière version), pour chaque véhicule. */
servicesRouter.get(
  "/documents/flotte",
  requireRole("COOPERATIVE", "ADMIN"),
  ah(async (req, res) => {
    const vehicules = await prisma.vehicule.findMany({
      where: coopScope(req),
      select: { id: true, numero: true, statut: true, documents: { select: { type: true, numero: true, dateValidite: true } }, documentVersions: { orderBy: { version: "desc" }, select: { type: true, libelle: true, version: true, numero: true, origine: true, dateValidite: true, fichier: true, createdAt: true } } },
      orderBy: { numero: "asc" },
    });
    res.json(
      vehicules.map((v) => {
        const derniers = new Map<string, (typeof v.documentVersions)[number]>();
        for (const d of v.documentVersions) {
          const k = d.type === "AUTRE" ? `AUTRE:${d.libelle}` : d.type;
          if (!derniers.has(k)) derniers.set(k, d);
        }
        return { id: v.id, numero: v.numero, statut: v.statut, papiers: v.documents, documents: [...derniers.values()] };
      }),
    );
  }),
);

/* ================================================================== */
/* Points de vente des partenaires (TPE CPP PAY, boutique, Adelya)      */
/* ================================================================== */

const pointVenteSchema = z.object({
  nom: z.string().trim().min(2).max(100),
  adresse: optStr(200),
  ville: optStr(80),
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
  horaires: optStr(120),
  telephone: optStr(30),
  tpeCppPay: z.boolean().default(false),
  tpeNumero: optStr(40),
  boutiqueCppPay: optStr(80),
  groupeAdelya: optStr(80),
  epassObligatoire: z.boolean().default(false),
  actif: z.boolean().default(true),
  operationIds: z.array(z.string()).default([]),
  ...lieuSchema,
});

async function savePointVente(partenaireId: string, id: string | null, body: unknown) {
  const { operationIds, lieu, gareId, hoteId, ...saisie } = pointVenteSchema.parse(body);
  const actuel = id ? await prisma.pointVente.findUnique({ where: { id }, select: { lieu: true } }) : null;
  // un local loué garde son lieu (géré par la gare) ; sinon adresse et position reprises de la gare ou du point du réseau CPP
  const data = actuel?.lieu === "LOCAL" ? saisie : { ...saisie, ...(await resoudreLieu({ lieu, gareId, hoteId }, id ?? undefined)) };
  if (data.tpeCppPay && !data.boutiqueCppPay) throw new HttpError(400, "Point de vente équipé d'un TPE CPP PAY : indiquez le nom de la boutique dans CPP PAY.");
  const n = await prisma.operationService.count({ where: { id: { in: operationIds }, partenaireId } });
  if (n !== new Set(operationIds).size) throw new HttpError(400, "Une opération n'appartient pas à ce partenaire.");
  const ops = { set: operationIds.map((x) => ({ id: x })) };
  return id
    ? prisma.pointVente.update({ where: { id }, data: { ...data, operations: ops }, include: { operations: { select: { id: true, libelle: true } } } })
    : prisma.pointVente.create({ data: { ...data, partenaireId, operations: { connect: operationIds.map((x) => ({ id: x })) } }, include: { operations: { select: { id: true, libelle: true } } } });
}

servicesRouter.get(
  "/partenaires/:id/points-vente",
  ah(async (req, res) => {
    const a = await acteur(req);
    const pid = String(req.params.id);
    if (!["ADMIN", "COOPERATIVE", "PARTENAIRE"].includes(a.role) || (a.role === "PARTENAIRE" && a.partenaireId !== pid)) throw new HttpError(404, "Partenaire introuvable.");
    const base: Prisma.PointVenteWhereInput = { partenaireId: pid, ...(a.role === "COOPERATIVE" ? { actif: true } : {}) };
    const ville = typeof req.query.ville === "string" && req.query.ville ? req.query.ville : undefined;
    const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
    const [pvs, partout] = await Promise.all([
      prisma.pointVente.findMany({
        where: { ...base, ...(ville ? { ville: ville === "__aucune__" ? null : ville } : {}), ...(q ? { OR: [{ nom: { contains: q, mode: "insensitive" } }, { adresse: { contains: q, mode: "insensitive" } }] } : {}) },
        include: { operations: { select: { id: true, libelle: true } } },
        orderBy: [{ ville: "asc" }, { nom: "asc" }],
      }),
      prisma.operationService.findMany({ where: { partenaireId: pid, tousPointsVente: true, ...(a.role === "COOPERATIVE" ? { actif: true } : {}) }, select: { id: true, libelle: true } }),
    ]);
    // opérations disponibles dans tous les points de vente + opérations reliées au point de vente
    res.json(pvs.map((pv) => ({ ...pv, operationsReliees: pv.operations, operations: [...partout, ...pv.operations.filter((o) => !partout.some((x) => x.id === o.id))] })));
  }),
);

/** Villes des points de vente d'un partenaire, avec leur nombre (filtre de l'onglet Points de vente). */
servicesRouter.get(
  "/partenaires/:id/points-vente/villes",
  ah(async (req, res) => {
    const a = await acteur(req);
    const pid = String(req.params.id);
    if (!["ADMIN", "COOPERATIVE", "PARTENAIRE"].includes(a.role) || (a.role === "PARTENAIRE" && a.partenaireId !== pid)) throw new HttpError(404, "Partenaire introuvable.");
    const villes = await prisma.pointVente.groupBy({ by: ["ville"], where: { partenaireId: pid, ...(a.role === "COOPERATIVE" ? { actif: true } : {}) }, _count: true, orderBy: { ville: "asc" } });
    res.json(villes.map((v) => ({ ville: v.ville, nombre: v._count })));
  }),
);

servicesRouter.post(
  "/partenaires/:id/points-vente",
  requireRole("ADMIN", "PARTENAIRE"),
  ah(async (req, res) => {
    const pid = String(req.params.id);
    await partenaireGere(req, pid);
    res.status(201).json(await savePointVente(pid, null, req.body));
  }),
);

servicesRouter.put(
  "/points-vente/:id",
  requireRole("ADMIN", "PARTENAIRE"),
  ah(async (req, res) => {
    const pv = await prisma.pointVente.findUnique({ where: { id: String(req.params.id) } });
    if (!pv || !pv.partenaireId) throw new HttpError(404, "Point de vente introuvable.");
    await partenaireGere(req, pv.partenaireId);
    res.json(await savePointVente(pv.partenaireId, pv.id, req.body));
  }),
);

/** Demandes rattachées à un point de vente (récupération des dossiers au TPE / au guichet). */
servicesRouter.get(
  "/points-vente/:id/demandes",
  requireRole("ADMIN", "PARTENAIRE"),
  ah(async (req, res) => {
    const pv = await prisma.pointVente.findUnique({ where: { id: String(req.params.id) } });
    if (!pv || !pv.partenaireId) throw new HttpError(404, "Point de vente introuvable.");
    await partenaireGere(req, pv.partenaireId);
    res.json(await prisma.demandeService.findMany({ where: { pointVenteId: pv.id }, include: demandeInclude, orderBy: { createdAt: "desc" }, take: 200 }));
  }),
);
