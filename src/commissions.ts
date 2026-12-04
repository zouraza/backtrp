/**
 * Moteur de commissions : consolide, pour une coopérative,
 *  - les commissions SYSTÈME (organisations de rattachement, vente en ligne, réseau CPP),
 *  - les commissions COOPÉRATIVE (coopérative, guichet, revendeur de gare),
 * toutes définies par le super admin CPP, puis simule les versements (docs/ORGANISATIONS.md, docs/RESERVATIONS.md).
 */
import type { CanalVente, CommissionMode, CommissionType, OrganisationType } from "@prisma/client";
import { prisma } from "./db.js";
import { HttpError } from "./auth.js";

/** Canal d'une vente : en gare, en ligne, ou réservation venue du réseau CPP connecté. */
export type CanalSimu = "GARE" | "EN_LIGNE" | "RESEAU_CPP";

export interface CommissionConsolidee {
  cle: string; // « CANAL:GUICHET » ou « ORG:<organisationId> »
  source: "CPP" | "ORGANISATION";
  categorie: "SYSTEME" | "COOPERATIVE";
  type: CommissionType | null;
  organisation: { id: string; nom: string; sigle: string | null; type: OrganisationType } | null;
  libelle: string;
  mode: CommissionMode;
  valeur: number;
  canal: CanalVente;
  actif: boolean;
  obligatoire: boolean;
  deduiteRecette: boolean;
  /** Réseau CPP facultatif non activé par la coopérative : affichée mais non appliquée. */
  enAttenteActivation: boolean;
  specifique: boolean; // commission d'organisation propre à cette coopérative (sinon : valeur par défaut)
}

export const LIBELLE_CANAL: Record<CommissionType, string> = {
  GUICHET: "Commission guichet",
  REVENDEUR_GARE: "Commission revendeur de gare (Panera)",
  COOPERATIVE: "Commission de la coopérative",
  EN_LIGNE: "Commission vente en ligne",
  RESEAU_CPP: "Commission réseau CPP",
};

export const TYPES_SYSTEME: CommissionType[] = ["EN_LIGNE", "RESEAU_CPP"];
export const categorieDe = (t: CommissionType): "SYSTEME" | "COOPERATIVE" => (TYPES_SYSTEME.includes(t) ? "SYSTEME" : "COOPERATIVE");

export async function commissionsConsolidees(cooperativeId: string): Promise<CommissionConsolidee[]> {
  const [coop, canaux, rattachements] = await Promise.all([
    prisma.cooperative.findUnique({ where: { id: cooperativeId }, select: { reseauCppActive: true } }),
    prisma.commission.findMany({ where: { cooperativeId }, orderBy: { type: "asc" } }),
    prisma.rattachement.findMany({
      where: { cooperativeId, organisation: { actif: true } },
      include: {
        organisation: {
          include: { commissions: { where: { OR: [{ cooperativeId }, { cooperativeId: null }] } } },
        },
      },
      orderBy: { organisation: { type: "asc" } },
    }),
  ]);
  const orgs: CommissionConsolidee[] = [];
  for (const r of rattachements) {
    const o = r.organisation;
    const c = o.commissions.find((x) => x.cooperativeId === cooperativeId) ?? o.commissions.find((x) => x.cooperativeId === null);
    if (!c) continue;
    orgs.push({
      cle: `ORG:${o.id}`,
      source: "ORGANISATION",
      categorie: "SYSTEME",
      type: null,
      organisation: { id: o.id, nom: o.nom, sigle: o.sigle, type: o.type },
      libelle: c.libelle,
      mode: c.mode,
      valeur: c.valeur,
      canal: c.canal,
      actif: c.actif,
      obligatoire: c.obligatoire,
      deduiteRecette: true,
      enAttenteActivation: false,
      specifique: c.cooperativeId === cooperativeId,
    });
  }
  return [
    ...orgs,
    ...canaux.map((c) => {
      const attente = c.type === "RESEAU_CPP" && !c.obligatoire && !coop?.reseauCppActive;
      return {
        cle: `CANAL:${c.type}`,
        source: "CPP" as const,
        categorie: categorieDe(c.type),
        type: c.type,
        organisation: null,
        libelle: LIBELLE_CANAL[c.type],
        mode: c.mode,
        valeur: c.valeur,
        canal: c.canal,
        actif: c.actif && !attente,
        obligatoire: c.obligatoire,
        deduiteRecette: categorieDe(c.type) === "SYSTEME" ? true : c.deduiteRecette,
        enAttenteActivation: attente,
        specifique: true,
      };
    }),
  ];
}

/**
 * Une commission s'applique-t-elle à ce canal ?
 * La commission réseau CPP ne porte que sur les réservations venues du réseau CPP connecté, à la place
 * de la commission vente en ligne ; ces réservations suivent sinon les règles de la vente en ligne.
 */
export function s_applique(c: Pick<CommissionConsolidee, "actif" | "canal"> & { type?: CommissionType | null }, canal: CanalSimu) {
  if (!c.actif) return false;
  if (c.type === "RESEAU_CPP") return canal === "RESEAU_CPP";
  if (c.type === "EN_LIGNE" && canal === "RESEAU_CPP") return false; // le réseau CPP remplace la commission vente en ligne
  const k = canal === "RESEAU_CPP" ? "EN_LIGNE" : canal;
  return c.canal === "TOUS" || c.canal === k;
}

export function montant(c: Pick<CommissionConsolidee, "actif" | "canal" | "mode" | "valeur"> & { type?: CommissionType | null }, recette: number, canal: CanalSimu, departs = 1) {
  if (!s_applique(c, canal)) return 0;
  return c.mode === "POURCENTAGE" ? Math.round((recette * c.valeur) / 100) : Math.round(c.valeur * departs);
}

/** Plafond : la somme des pourcentages actifs, toutes sources confondues, ne dépasse pas 100 % par canal. */
export function verifierPlafond(list: (Pick<CommissionConsolidee, "actif" | "canal" | "mode" | "valeur"> & { type?: CommissionType | null })[], contexte = "") {
  const lib = { GARE: "en gare", EN_LIGNE: "en ligne", RESEAU_CPP: "par le réseau CPP" };
  for (const canal of ["GARE", "EN_LIGNE", "RESEAU_CPP"] as const) {
    const total = list.filter((c) => c.mode === "POURCENTAGE" && s_applique(c, canal)).reduce((s, c) => s + c.valeur, 0);
    if (total > 100 + 1e-9) {
      throw new HttpError(400, `Les commissions en pourcentage atteindraient ${Math.round(total * 100) / 100} % pour la vente ${lib[canal]}${contexte} : le total ne peut pas dépasser 100 %.`);
    }
  }
}

const nom = (c: CommissionConsolidee) => (c.organisation ? `${c.organisation.sigle ?? c.organisation.nom} — ${c.libelle}` : c.libelle);

/** Simule la répartition d'une recette : commissions déduites selon le modèle de versement, net au bénéficiaire. */
export function simuler(list: CommissionConsolidee[], deductions: string[], recette: number, canal: CanalSimu) {
  const lignes = list.filter((c) => s_applique(c, canal)).map((c) => ({ cle: c.cle, libelle: nom(c), montant: montant(c, recette, canal), deduite: deductions.includes(c.cle) }));
  const deduit = lignes.filter((l) => l.deduite).reduce((s, l) => s + l.montant, 0);
  return { recette, canal, lignes, totalDeduit: deduit, totalNonDeduit: lignes.filter((l) => !l.deduite).reduce((s, l) => s + l.montant, 0), net: recette - deduit };
}

export interface ParamsVersement {
  partChauffeurMode: CommissionMode;
  partChauffeurValeur: number;
  versementChauffeurActif: boolean;
  versementProprietaireActif: boolean;
}

/**
 * Répartition d'un départ entre les acteurs (prix × nombre de personnes) :
 *  1. commissions système : toujours prélevées par la plateforme ;
 *  2. commissions coopérative : retenues sur la recette si « déduite de la recette », sinon réglées ensuite par le propriétaire ;
 *  3. part du chauffeur : versée directement par le système si le versement chauffeur est actif, sinon comprise dans le versement par défaut ;
 *  4. propriétaire : versé directement si le versement propriétaire est actif, sinon tout le net va à la coopérative qui le reverse.
 */
export function repartition(list: CommissionConsolidee[], p: ParamsVersement, prix: number, nbPersonnes: number, canal: CanalSimu, payeur: string) {
  const recette = prix * nbPersonnes;
  const systeme = list.filter((c) => c.categorie === "SYSTEME" && s_applique(c, canal)).map((c) => ({ cle: c.cle, libelle: nom(c), montant: montant(c, recette, canal) }));
  const coop = list.filter((c) => c.categorie === "COOPERATIVE" && s_applique(c, canal)).map((c) => ({ cle: c.cle, libelle: nom(c), montant: montant(c, recette, canal), deduite: c.deduiteRecette }));
  const totalSysteme = systeme.reduce((s, l) => s + l.montant, 0);
  const coopDeduite = coop.filter((l) => l.deduite).reduce((s, l) => s + l.montant, 0);
  const coopARegler = coop.filter((l) => !l.deduite).reduce((s, l) => s + l.montant, 0);
  const chauffeur = p.partChauffeurMode === "POURCENTAGE" ? Math.round((recette * p.partChauffeurValeur) / 100) : Math.round(p.partChauffeurValeur);
  const proprietaire = recette - totalSysteme - coopDeduite - chauffeur;

  const versements: { beneficiaire: "PLATEFORME" | "COOPERATIVE" | "CHAUFFEUR" | "PROPRIETAIRE"; montant: number; detail: string }[] = [
    { beneficiaire: "PLATEFORME", montant: totalSysteme, detail: "Commissions système prélevées à la source" },
  ];
  if (p.versementChauffeurActif) versements.push({ beneficiaire: "CHAUFFEUR", montant: chauffeur, detail: `Versé directement au chauffeur par ${payeur}` });
  if (p.versementProprietaireActif) {
    versements.push({ beneficiaire: "COOPERATIVE", montant: coopDeduite + (p.versementChauffeurActif ? 0 : chauffeur), detail: p.versementChauffeurActif ? "Commissions coopérative retenues" : "Commissions coopérative + part du chauffeur (payée par la coopérative)" });
    versements.push({ beneficiaire: "PROPRIETAIRE", montant: proprietaire, detail: `Versé directement au propriétaire par ${payeur}` });
  } else {
    versements.push({
      beneficiaire: "COOPERATIVE",
      montant: recette - totalSysteme - (p.versementChauffeurActif ? chauffeur : 0),
      detail: `Versement par défaut : la coopérative reverse ensuite ${proprietaire.toLocaleString("fr-FR")} Ar au propriétaire${p.versementChauffeurActif ? "" : ` et ${chauffeur.toLocaleString("fr-FR")} Ar au chauffeur`} par ses moyens`,
    });
  }
  return {
    prix,
    nbPersonnes,
    recette,
    canal,
    payeur,
    systeme: { lignes: systeme, total: totalSysteme },
    cooperative: { lignes: coop, totalDeduit: coopDeduite, aRegler: coopARegler, total: coopDeduite + coopARegler },
    gains: { cooperative: coopDeduite + coopARegler, chauffeur, proprietaire: proprietaire - coopARegler, proprietaireAvantReglement: proprietaire },
    versements,
    alerte: proprietaire < 0 ? "Les commissions et la part du chauffeur dépassent la recette." : null,
  };
}
