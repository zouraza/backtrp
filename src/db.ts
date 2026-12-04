/**
 * Compatibilite de l'ancien acces Prisma, traduit vers Parse REST.
 * Parse cree automatiquement les classes au premier create avec la cle maitre.
 */
import { createParse, deleteParse, findAllParse, updateParse, type ParseObject } from "./parse.js";

type AnyRecord = Record<string, any>;
const CLASS_NAMES: Record<string, string> = {
  cooperative: "CppCooperative", city: "CppVille", arret: "CppBusArret",
  ligne: "CppLigneTaxibrousse", ligneReseau: "CppLigneTaxibrousse",
  proprietaire: "CppProprietaire", chauffeur: "CppChauffeur", membreBureau: "CppMembreBureau",
  vehicule: "CppTransportVehicule", vehicleModel: "CppModeleVehicule", transportType: "CppTypeTransport",
  typeDocument: "CppTypeDocument", membreDocument: "CppMembreDocument",
};
const className = (model: string) => CLASS_NAMES[model] ?? model.charAt(0).toUpperCase() + model.slice(1);
const scalar = (v: unknown) => v instanceof Date ? v.toISOString() : v && typeof v === "object" && (v as AnyRecord).__type === "Date" ? String((v as AnyRecord).iso) : v && typeof v === "object" && (v as AnyRecord).__type === "Pointer" ? (v as AnyRecord).objectId : v;
const fromParse = (row: AnyRecord): AnyRecord => ({ ...row, id: row.objectId });

function matches(value: unknown, condition: unknown): boolean {
  if (!condition || typeof condition !== "object" || Array.isArray(condition)) return scalar(value) === scalar(condition);
  const c = condition as AnyRecord;
  if ("equals" in c) return scalar(value) === scalar(c.equals);
  if ("in" in c) return c.in.some((x: unknown) => scalar(value) === scalar(x));
  if ("notIn" in c) return !c.notIn.some((x: unknown) => scalar(value) === scalar(x));
  if ("not" in c) return !matches(value, c.not);
  if ("contains" in c) return String(value ?? "").toLowerCase().includes(String(c.contains).toLowerCase());
  if ("startsWith" in c) return String(value ?? "").toLowerCase().startsWith(String(c.startsWith).toLowerCase());
  if ("gte" in c && !((scalar(value) as any) >= scalar(c.gte))) return false;
  if ("gt" in c && !((scalar(value) as any) > scalar(c.gt))) return false;
  if ("lte" in c && !((scalar(value) as any) <= scalar(c.lte))) return false;
  if ("lt" in c && !((scalar(value) as any) < scalar(c.lt))) return false;
  return true;
}
function matchesWhere(row: AnyRecord, where: AnyRecord = {}): boolean {
  if (where.OR && !where.OR.some((x: AnyRecord) => matchesWhere(row, x))) return false;
  if (where.AND && !where.AND.every((x: AnyRecord) => matchesWhere(row, x))) return false;
  return Object.entries(where).every(([key, condition]) => {
    if (key === "OR" || key === "AND" || key === "NOT") return true;
    if (condition && typeof condition === "object" && ("some" in condition || "every" in condition || "is" in condition)) return true;
    return matches(row[key], condition);
  });
}
function cleanData(data: AnyRecord): AnyRecord {
  const output: AnyRecord = {};
  for (const [key, value] of Object.entries(data ?? {})) {
    if (["connect", "connectOrCreate", "create", "update", "delete", "set", "disconnect"].includes(key) || key === "id") continue;
    if (value !== undefined) output[key] = value;
  }
  return output;
}
function sortRows(rows: AnyRecord[], orderBy: AnyRecord | AnyRecord[] | undefined) {
  const orders = Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : [];
  return [...rows].sort((a, b) => {
    for (const order of orders) { const key = Object.keys(order)[0]; const direction = order[key] === "desc" ? -1 : 1; if (a[key] < b[key]) return -direction; if (a[key] > b[key]) return direction; }
    return 0;
  });
}
function modelApi(model: string) {
  const klass = className(model);
  const api: AnyRecord = {
    async findMany(args: AnyRecord = {}) { const rows = (await findAllParse<ParseObject>(klass)).map(fromParse).filter((row) => matchesWhere(row, args.where)); const sorted = sortRows(rows, args.orderBy); const start = args.skip ?? 0; return args.take == null ? sorted.slice(start) : sorted.slice(start, start + args.take); },
    async findFirst(args: AnyRecord = {}) { return (await api.findMany({ ...args, take: 1 }))[0] ?? null; },
    async findUnique(args: AnyRecord = {}) { const id = args.where?.id ?? args.where?.objectId; return id ? (await findAllParse<ParseObject>(klass, { objectId: String(id) })).map(fromParse)[0] ?? null : api.findFirst(args); },
    async findUniqueOrThrow(args: AnyRecord = {}) { const row = await api.findUnique(args); if (!row) throw new Error(`${klass} introuvable`); return row; },
    async count(args: AnyRecord = {}) { return (await api.findMany({ where: args.where })).length; },
    async create(args: AnyRecord = {}) { return fromParse(await createParse<ParseObject>(klass, cleanData(args.data ?? {})) as AnyRecord); },
    async createMany(args: AnyRecord = {}) { for (const data of args.data ?? []) await createParse(klass, cleanData(data)); return { count: (args.data ?? []).length }; },
    async update(args: AnyRecord = {}) { const id = String(args.where?.id ?? args.where?.objectId); return fromParse(await updateParse<ParseObject>(klass, id, cleanData(args.data ?? {})) as AnyRecord); },
    async updateMany(args: AnyRecord = {}) { const rows = await api.findMany({ where: args.where }); for (const row of rows) await updateParse(klass, row.id, cleanData(args.data ?? {})); return { count: rows.length }; },
    async delete(args: AnyRecord = {}) { const id = String(args.where?.id ?? args.where?.objectId); await deleteParse(klass, id); return { id, objectId: id }; },
    async deleteMany(args: AnyRecord = {}) { const rows = await api.findMany({ where: args.where }); for (const row of rows) await deleteParse(klass, row.id); return { count: rows.length }; },
    async groupBy(args: AnyRecord = {}) { const rows = await api.findMany({ where: args.where }); const fields: string[] = args.by ?? []; const groups = new Map<string, AnyRecord>(); for (const row of rows) { const key = JSON.stringify(fields.map((f) => row[f])); const group = groups.get(key) ?? Object.fromEntries(fields.map((f) => [f, row[f]])); group._count = { ...(group._count ?? {}), _all: (group._count?._all ?? 0) + 1 }; groups.set(key, group); } return [...groups.values()]; },
  };
  return api;
}
const models = new Proxy<Record<string, AnyRecord>>({}, { get: (_target, property: string) => modelApi(property) });
export const prisma: any = new Proxy(models, { get: (target, property: string) => property === "$transaction" ? async (op: unknown) => Array.isArray(op) ? Promise.all(op) : (op as (tx: any) => unknown)(models) : property === "$disconnect" ? async () => undefined : target[property] });
