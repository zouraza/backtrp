/**
 * Compatibilite de l'ancien acces Prisma, traduit vers Parse REST.
 * Parse cree automatiquement les classes au premier create avec la cle maitre.
 */
import { createParse, deleteParse, findAllParse, updateParse, type ParseObject } from "./parse.js";

type AnyRecord = Record<string, any>;
type ModelApi = {
  [operation: string]: any;
  findMany<T = any>(args?: AnyRecord): Promise<T[]>;
  findFirst<T = any>(args?: AnyRecord): Promise<T | null>;
  findUnique<T = any>(args?: AnyRecord): Promise<T | null>;
  findUniqueOrThrow<T = any>(args?: AnyRecord): Promise<T>;
  findFirstOrThrow<T = any>(args?: AnyRecord): Promise<T>;
  count(args?: AnyRecord): Promise<number>;
  create<T = any>(args?: AnyRecord): Promise<T>;
  createMany(args?: AnyRecord): Promise<{ count: number }>;
  update<T = any>(args?: AnyRecord): Promise<T>;
  updateMany(args?: AnyRecord): Promise<{ count: number }>;
  upsert<T = any>(args?: AnyRecord): Promise<T>;
  delete<T = any>(args?: AnyRecord): Promise<T>;
  deleteMany(args?: AnyRecord): Promise<{ count: number }>;
  groupBy<T = any>(args?: AnyRecord): Promise<T[]>;
  aggregate(args?: AnyRecord): Promise<AnyRecord>;
};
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
function modelApi(model: string): ModelApi {
  const klass = className(model);
  const api: ModelApi = {
    async findMany<T = any>(args: AnyRecord = {}) { const rows = (await findAllParse<ParseObject>(klass)).map(fromParse).filter((row) => matchesWhere(row, args.where)); const sorted = sortRows(rows, args.orderBy); const start = args.skip ?? 0; return (args.take == null ? sorted.slice(start) : sorted.slice(start, start + args.take)) as T[]; },
    async findFirst<T = any>(args: AnyRecord = {}) { return (await api.findMany<T>({ ...args, take: 1 }))[0] ?? null; },
    async findUnique<T = any>(args: AnyRecord = {}) { const id = args.where?.id ?? args.where?.objectId; return id ? (await findAllParse<ParseObject>(klass, { objectId: String(id) })).map(fromParse)[0] as T ?? null : api.findFirst<T>(args); },
    async findUniqueOrThrow<T = any>(args: AnyRecord = {}) { const row = await api.findUnique<T>(args); if (!row) throw new Error(`${klass} introuvable`); return row; },
    async findFirstOrThrow<T = any>(args: AnyRecord = {}) { const row = await api.findFirst<T>(args); if (!row) throw new Error(`${klass} introuvable`); return row; },
    async count(args: AnyRecord = {}) { return (await api.findMany({ where: args.where })).length; },
    async create<T = any>(args: AnyRecord = {}) { return fromParse(await createParse<ParseObject>(klass, cleanData(args.data ?? {})) as AnyRecord) as T; },
    async createMany(args: AnyRecord = {}) { for (const data of args.data ?? []) await createParse(klass, cleanData(data)); return { count: (args.data ?? []).length }; },
    async update<T = any>(args: AnyRecord = {}) { const id = String(args.where?.id ?? args.where?.objectId); return fromParse(await updateParse<ParseObject>(klass, id, cleanData(args.data ?? {})) as AnyRecord) as T; },
    async updateMany(args: AnyRecord = {}) { const rows = await api.findMany({ where: args.where }); for (const row of rows) await updateParse(klass, row.id, cleanData(args.data ?? {})); return { count: rows.length }; },
    async upsert<T = any>(args: AnyRecord = {}) { const existing = await api.findFirst(args); if (existing?.id) return api.update<T>({ where: { id: existing.id }, data: args.update ?? {} }); return api.create<T>({ data: args.create ?? {} }); },
    async delete<T = any>(args: AnyRecord = {}) { const id = String(args.where?.id ?? args.where?.objectId); await deleteParse(klass, id); return { id, objectId: id } as T; },
    async deleteMany(args: AnyRecord = {}) { const rows = await api.findMany({ where: args.where }); for (const row of rows) await deleteParse(klass, row.id); return { count: rows.length }; },
    async groupBy<T = any>(args: AnyRecord = {}) { const rows = await api.findMany({ where: args.where }); const fields: string[] = args.by ?? []; const groups = new Map<string, AnyRecord>(); for (const row of rows) { const key = JSON.stringify(fields.map((f) => row[f])); const group = groups.get(key) ?? Object.fromEntries(fields.map((f) => [f, row[f]])); group._count = { ...(group._count ?? {}), _all: (group._count?._all ?? 0) + 1 }; groups.set(key, group); } return [...groups.values()] as T[]; },
    async aggregate(args: AnyRecord = {}) { const rows = await api.findMany({ where: args.where }); const result: AnyRecord = {}; if (args._count) result._count = rows.length; for (const key of ["_sum", "_avg", "_min", "_max"]) if (args[key]) result[key] = Object.fromEntries(Object.keys(args[key]).map((field) => [field, null])); return result; },
  };
  return api;
}
const models = new Proxy<Record<string, ModelApi>>({}, { get: (_target, property: string) => modelApi(property) });
type ParseTransaction = {
  <T>(op: (tx: any) => Promise<T> | T): Promise<T>;
  (op: unknown[]): Promise<unknown[]>;
};
export const prisma: Record<string, ModelApi> & { $transaction: ParseTransaction; $disconnect: () => Promise<void> } = new Proxy(models, { get: (target, property: string) => property === "$transaction" ? async (op: unknown) => Array.isArray(op) ? Promise.all(op) : (op as (tx: any) => unknown)(models) : property === "$disconnect" ? async () => undefined : target[property] }) as Record<string, ModelApi> & { $transaction: ParseTransaction; $disconnect: () => Promise<void> };
