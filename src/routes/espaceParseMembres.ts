import { Router } from "express";
import { requireAuth, requireRole } from "../auth.js";
import { ah } from "../util.js";
import { findAllParse, type ParseObject } from "../parse.js";

type Row = ParseObject & Record<string, any>;
const idOf = (value: unknown) => value && typeof value === "object"
  ? String((value as { objectId?: unknown }).objectId ?? "")
  : String(value ?? "");
const same = (value: unknown, id: string) => idOf(value) === id || String(value ?? "") === id;
const dateOf = (value: unknown) => new Date(String(value ?? 0));

export const espaceParseMembresRouter = Router();
espaceParseMembresRouter.use(requireAuth, requireRole("ADMIN", "PARTENAIRE", "ORGANISATION"));

espaceParseMembresRouter.get("/espace/membres", ah(async (req, res) => {
  const user = req.user!;
  const partnerId = typeof req.query.partenaireId === "string" ? req.query.partenaireId : user.partenaireId ? String(user.partenaireId) : "";
  const organisationId = typeof req.query.organisationId === "string" ? req.query.organisationId : user.organisationId ? String(user.organisationId) : "";
  const type = typeof req.query.type === "string" ? req.query.type : "TOUS";
  const statut = typeof req.query.statut === "string" ? req.query.statut : "ACTIFS";
  const q = typeof req.query.q === "string" ? req.query.q.trim().toLocaleLowerCase() : "";
  const page = Math.max(1, Number(req.query.page) || 1);
  const taille = Math.min(100, Math.max(5, Number(req.query.taille) || 20));
  const skip = (page - 1) * taille;
  const month = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
  const isNew = (value: unknown) => dateOf(value) >= month;
  const active = (value: unknown) => value !== false && value !== "INACTIF";
  const statusOk = (value: unknown, createdAt: unknown) => statut === "TOUS" || statut === "ACTIFS" ? active(value) : statut === "INACTIFS" ? !active(value) : isNew(createdAt);

  if (partnerId) {
    const [adhesions, cooperatives, operations] = await Promise.all([
      findAllParse<Row>("AdhesionService"), findAllParse<Row>("CppCooperative"), findAllParse<Row>("OperationService"),
    ]);
    const coopById = new Map(cooperatives.flatMap((c) => [[c.objectId, c], [String(c.prismaId ?? ""), c]] as [string, Row][]));
    const opById = new Map(operations.flatMap((o) => [[o.objectId, o], [String(o.prismaId ?? ""), o]] as [string, Row][]));
    const lignes = adhesions
      .filter((a) => same(a.partenaireId, partnerId))
      .flatMap((a) => (Array.isArray(a.membres) ? a.membres : []).map((m: Row) => ({ m, a })))
      .filter(({ m }) => type === "TOUS" || type === "PERSONNE" ? (type === "TOUS" || ["CHAUFFEUR", "PROPRIETAIRE", "MEMBRE"].includes(String(m.cible))) : String(m.cible) === type)
      .filter(({ m }) => statusOk(m.actif, m.depuis))
      .filter(({ m }) => !q || [m.libelle, m.nom, m.prenom].some((v) => String(v ?? "").toLocaleLowerCase().includes(q)))
      .sort((a, b) => dateOf(b.m.depuis).getTime() - dateOf(a.m.depuis).getTime());
    const compteurs: Record<string, number> = {};
    for (const { m } of adhesions.filter((a) => same(a.partenaireId, partnerId)).flatMap((a) => Array.isArray(a.membres) ? a.membres : [])) {
      if (active(m.actif)) compteurs[String(m.cible)] = (compteurs[String(m.cible)] ?? 0) + 1;
    }
    return res.json({
      total: lignes.length, page, taille, compteurs,
      lignes: lignes.slice(skip, skip + taille).map(({ m, a }) => {
        const coop = coopById.get(String(a.cooperativeId));
        const op = opById.get(String(m.operationId));
        return { id: m.objectId ?? m.prismaId ?? `${a.objectId}-${m.refId ?? m.libelle}`, type: m.cible, libelle: m.libelle ?? `${m.prenom ?? ""} ${m.nom ?? ""}`.trim(), cooperative: coop ? { id: coop.prismaId ?? coop.objectId, name: coop.name } : null, offre: op?.libelle ?? null, depuis: m.depuis ?? null, jusquA: m.jusquA ?? null, actif: active(m.actif), nouveau: isNew(m.depuis) };
      }),
    });
  }

  const [cooperatives, vehicles, drivers] = await Promise.all([
    findAllParse<Row>("CppCooperative"), findAllParse<Row>("CppTransportVehicule"), findAllParse<Row>("CppChauffeur"),
  ]);
  const rattachees = cooperatives.filter((c) => Array.isArray(c.organisationIds) && c.organisationIds.some((id: unknown) => same(id, organisationId)));
  const coopIds = new Set(rattachees.flatMap((c) => [c.objectId, String(c.prismaId ?? "")]));
  const coopById = new Map(rattachees.flatMap((c) => [[c.objectId, c], [String(c.prismaId ?? ""), c]] as [string, Row][]));
  const rows: Row[] = type === "VEHICULE" ? vehicles.filter((v) => coopIds.has(idOf(v.cooperativeId ?? v.cooperative))).map((v) => ({ ...v, _type: "VEHICULE", _coop: coopById.get(idOf(v.cooperativeId ?? v.cooperative)) }))
    : type === "CHAUFFEUR" || type === "PERSONNE" ? drivers.filter((d) => coopIds.has(idOf(d.cooperativeId ?? d.cooperative))).map((d) => ({ ...d, _type: "CHAUFFEUR", _coop: coopById.get(idOf(d.cooperativeId ?? d.cooperative)) }))
    : rattachees.map((c) => ({ ...c, _type: "COOPERATIVE", _coop: null }));
  const filtered = rows.filter((r) => statusOk(r.actif ?? r.statut === "ACTIF", r.createdAt)).filter((r) => !q || [r.name, r.nom, r.prenom, r.numero, r.marque].some((v) => String(v ?? "").toLocaleLowerCase().includes(q)));
  return res.json({
    total: filtered.length, page, taille,
    compteurs: { COOPERATIVE: rattachees.length, VEHICULE: vehicles.filter((v) => coopIds.has(idOf(v.cooperativeId ?? v.cooperative))).length, CHAUFFEUR: drivers.filter((d) => coopIds.has(idOf(d.cooperativeId ?? d.cooperative))).length },
    lignes: filtered.slice(skip, skip + taille).map((r) => ({ id: r.prismaId ?? r.objectId, type: r._type, libelle: r._type === "COOPERATIVE" ? r.name : r._type === "VEHICULE" ? `${r.numero ?? ""}${r.marque ? ` · ${r.marque}` : ""}` : `${r.prenom ?? ""} ${r.nom ?? ""}`.trim(), cooperative: r._coop ? { id: r._coop.prismaId ?? r._coop.objectId, name: r._coop.name } : null, offre: r._type === "VEHICULE" ? "Véhicule" : r._type === "CHAUFFEUR" ? (r.fonction === "RECEVEUR" ? "Receveur" : "Chauffeur") : "Coopérative rattachée", depuis: r.createdAt ?? null, jusquA: null, actif: active(r.actif ?? r.statut === "ACTIF"), nouveau: isNew(r.createdAt) })),
  });
}));
