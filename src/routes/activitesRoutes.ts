/** Activités et services de la coopérative, alimentés par Parse. */
import { Router } from "express";
import { findAllParse, type ParseObject } from "../parse.js";
import { coopForWrite, HttpError, requireRole } from "../auth.js";
import { ah } from "../util.js";
import { ACTIVITES, activitesVisibles, NOM_ACTIVITE, typesLignesParse } from "../activites.js";

export const activitesRouter = Router();
type Row = ParseObject & Record<string, any>;

const parseRefValues = (value: unknown) => {
  if (typeof value === "string" || typeof value === "number") return [String(value)];
  if (value && typeof value === "object") {
    const ref = value as { objectId?: unknown };
    return typeof ref.objectId === "string" ? [ref.objectId] : [];
  }
  return [];
};

function adhesionStatut(a: Row | undefined) {
  const value = String(a?.statut ?? "").trim().toUpperCase().replace(/[\\s-]+/g, "_");
  const aliases: Record<string, string> = { ACTIF: "ACTIVE", EN_ATTENTE: "EN_ATTENTE_SIGNATURE", REJETE: "REJETEE", SUSPENDU: "SUSPENDUE", RESILIE: "RESILIEE" };
  const statut = aliases[value] ?? value;
  if (["BROUILLON", "EN_ATTENTE_SIGNATURE"].includes(statut) && a?.valideeLe) return "ACTIVE";
  if (["BROUILLON", "EN_ATTENTE_SIGNATURE"].includes(statut) && a?.signeLe && !a?.valideeLe) return "EN_ATTENTE_VALIDATION";
  return statut || "BROUILLON";
}

activitesRouter.get(
  "/activites",
  ah(async (req, res) => {
    const actives = await activitesVisibles(req);
    res.json({ actives: actives.map((a) => ({ code: a, nom: NOM_ACTIVITE[a] })), toutes: ACTIVITES.map((a) => ({ code: a, nom: NOM_ACTIVITE[a] })) });
  }),
);

/** Activités de la coopérative : la sienne, ou ?cooperativeId pour l'administrateur. */
activitesRouter.get(
  "/activites/cooperative",
  requireRole("COOPERATIVE", "ADMIN"),
  ah(async (req, res) => {
    const cooperativeId = coopForWrite(req, typeof req.query.cooperativeId === "string" ? req.query.cooperativeId : undefined);
    const [coop, rattachements, organisations, accords, partenaires, adhesions, operations, demandes] = await Promise.all([
      findAllParse<Row>("CppCooperative", { objectId: cooperativeId }).then((rows) => rows[0]),
      findAllParse<Row>("Rattachement", { cooperativeId }),
      findAllParse<Row>("Organisation"),
      findAllParse<Row>("AccordDistribution", { actif: true }),
      findAllParse<Row>("Partenaire", { actif: true }),
      findAllParse<Row>("AdhesionService", { cooperativeId }),
      findAllParse<Row>("OperationService", { actif: true }),
      findAllParse<Row>("DemandeService", { cooperativeId }),
    ]);
    if (!coop) throw new HttpError(404, "Coopérative introuvable.");

    const organisationIds = new Set(rattachements.map((r) => r.organisationId));
    const orgs = organisations.filter((o) => organisationIds.has(o.objectId) && o.actif !== false);
    const ids = new Set(orgs.map((o) => o.objectId));
    const partenaireForId = (partenaireId: string) => partenaires.find((p) => p.objectId === partenaireId);
    const adhesionFor = (partenaireId: string) => {
      const partenaire = partenaireForId(partenaireId);
      return adhesions
      .filter((x) => parseRefValues(x.partenaireId).some((id) => [partenaire?.objectId, partenaireId].filter(Boolean).map(String).includes(id)))
      .sort((a, b) => ({ ACTIVE: 0, EN_ATTENTE_VALIDATION: 1, EN_ATTENTE_SIGNATURE: 2 }[adhesionStatut(a)] ?? 3) - ({ ACTIVE: 0, EN_ATTENTE_VALIDATION: 1, EN_ATTENTE_SIGNATURE: 2 }[adhesionStatut(b)] ?? 3))[0];
    };
    const servicesRattachement = accords
      .filter((a) => ids.has(a.organisationId) && ids.has(a.mandataireId) && partenaireForId(String(a.partenaireId)))
      .map((a) => {
        const p = partenaireForId(String(a.partenaireId))!;
        const adhesion = adhesionFor(p.objectId);
        return { organisationId: a.organisationId, id: p.objectId, catalogueId: p.objectId, nom: p.nom, logo: p.logo ?? null, categorie: p.categorie, description: p.description, adhesion: adhesion ? adhesionStatut(adhesion) : null };
      });
    const servicesAdheres = adhesions
      .filter((a) => ["ACTIVE", "EN_ATTENTE_SIGNATURE", "EN_ATTENTE_VALIDATION", "SUSPENDUE"].includes(adhesionStatut(a)))
      .map((a) => partenaireForId(String(a.partenaireId)))
      .filter((p): p is Row => Boolean(p))
      .map((p) => ({ organisationId: null, id: p.objectId, catalogueId: p.objectId, nom: p.nom, logo: p.logo ?? null, categorie: p.categorie, description: p.description, adhesion: adhesionStatut(adhesionFor(p.objectId)) }));
    const statutPriorite: Record<string, number> = { ACTIVE: 0, EN_ATTENTE_VALIDATION: 1, EN_ATTENTE_SIGNATURE: 2, SUSPENDUE: 3 };
    const services = [
      ...servicesRattachement.map((service) => {
        const direct = servicesAdheres.find((x) => x.id === service.id);
        if (!direct) return service;
        return (statutPriorite[direct.adhesion ?? ""] ?? 9) < (statutPriorite[service.adhesion ?? ""] ?? 9) ? { ...service, adhesion: direct.adhesion } : service;
      }),
      ...servicesAdheres.filter((s) => !servicesRattachement.some((x) => x.id === s.id)),
    ];
    const serviceIds = new Set(services.map((s) => s.id));
    const visibleOperations = operations.filter((o) => serviceIds.has(o.partenaireId) && (!o.accordId || accords.some((a) => a.objectId === o.accordId && ids.has(a.organisationId))));
    const enCours = demandes.filter((d) => d.statut === "SOUMISE" || d.statut === "EN_COURS");
    const activites = ACTIVITES.filter((a) => a !== "AUTRE").map((a) => {
      const op = visibleOperations.find((o) => o.activiteActivee === a);
      const org = orgs.find((o) => !Array.isArray(o.typesActivite) || o.typesActivite.length === 0 || o.typesActivite.includes(a));
      const d = enCours.find((x) => {
        const operation = visibleOperations.find((o) => o.objectId === x.operationId);
        return operation?.activiteActivee === a;
      });
      return {
        code: a,
        nom: NOM_ACTIVITE[a],
        active: typesLignesParse(coop.typesLignes).includes(a),
        entite: org ? { id: org.objectId, nom: org.nom, sigle: org.sigle } : null,
        operation: op ? { id: op.objectId, libelle: op.libelle, prix: op.gratuit ? 0 : op.prix, partenaireId: op.partenaireId } : null,
        demande: d ? { numero: d.numero, statut: d.statut, partenaireId: d.partenaireId } : null,
      };
    });
    res.json({ organisations: orgs, services, activites });
  }),
);
