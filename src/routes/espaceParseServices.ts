import { Router } from "express";
import { requireAuth, requireRole } from "../auth.js";
import { ah } from "../util.js";
import { findAllParse, type ParseObject } from "../parse.js";

type Row = ParseObject & Record<string, any>;
const idOf = (value: unknown) => value && typeof value === "object"
  ? String((value as { objectId?: unknown }).objectId ?? "")
  : String(value ?? "");
const same = (value: unknown, id: string) => idOf(value) === id || String(value ?? "") === id;

export const espaceParseServicesRouter = Router();
espaceParseServicesRouter.use(requireAuth, requireRole("ADMIN", "PARTENAIRE", "ORGANISATION"));

espaceParseServicesRouter.get("/espace/services", ah(async (req, res) => {
  const user = req.user!;
  const partnerId = typeof req.query.partenaireId === "string"
    ? req.query.partenaireId : user.partenaireId ? String(user.partenaireId) : "";
  const organisationId = typeof req.query.organisationId === "string"
    ? req.query.organisationId : user.organisationId ? String(user.organisationId) : "";
  const operations = await findAllParse<Row>("OperationService");

  if (partnerId) {
    const [partenaires, adhesions] = await Promise.all([
      findAllParse<Row>("Partenaire", { prismaId: partnerId }),
      findAllParse<Row>("AdhesionService"),
    ]);
    const ops = operations
      .filter((o) => same(o.partenaireId, partnerId))
      .sort((a, b) => String(a.type ?? "").localeCompare(String(b.type ?? "")) || String(a.libelle ?? "").localeCompare(String(b.libelle ?? "")));
    const members = adhesions
      .filter((a) => same(a.partenaireId, partnerId))
      .flatMap((a) => Array.isArray(a.membres) ? a.membres : []);
    return res.json({
      type: "PARTENAIRE",
      partenaire: partenaires[0] ? { id: partenaires[0].prismaId ?? partenaires[0].objectId, nom: partenaires[0].nom } : null,
      operations: ops.map((o) => ({ ...o, noteInterne: undefined, demandes: 0, ca: 0, membresActifs: members.filter((m: Row) => same(m.operationId, o.prismaId ?? o.objectId) && m.actif !== false).length })),
      offres: [],
    });
  }

  const intermediaire = operations
    .filter((o) => o.actif !== false && Number(o.comIntermediaire ?? 0) > 0)
    .sort((a, b) => String(a.libelle ?? "").localeCompare(String(b.libelle ?? "")))
    .map((o) => ({ ...o, noteInterne: undefined, partenaire: null }));
  return res.json({ type: "ORGANISATION", commissions: [], intermediaire, prestations: null, organisationId });
}));
