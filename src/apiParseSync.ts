import { createParse, deleteParse, findAllParse, updateParse, type ParseObject } from "./parse.js";

type Row = ParseObject & { legacyId?: string };

export type ApiClientParse = Row & {
  nom: string; prefixe: string; cooperativeIds: string[]; actif: boolean; appels: number;
  dernierAppel?: string | Date | null; creePar?: string | null; createdAt?: string | Date;
  type: string; contactNom?: string | null; contactEmail?: string | null; contactTelephone?: string | null;
  siteUrl?: string | null; notes?: string | null; motifSuspension?: string | null;
  quotaJour?: number | null; limiteMinute: number; ipAutorisees: string[]; modesPaiement: string[];
  forfaitMensuel: number; appelsInclus: number; prixMilleAppels: number; prixReservation: number; commissionPct: number;
};

export async function listApiClientsParse() {
  return findAllParse<ApiClientParse>("CppApiClient").then((rows) => rows.filter((x) => x.nom));
}

export async function findApiClientParse(id: string) {
  const rows = await findAllParse<ApiClientParse>("CppApiClient", { legacyId: id });
  return rows[0] ?? (await findAllParse<ApiClientParse>("CppApiClient", { objectId: id }))[0] ?? null;
}

async function objet(classe: string, legacyId: string) {
  return (await findAllParse<Row>(classe, { legacyId }))[0]
    ?? (await findAllParse<Row>(classe, { objectId: legacyId }))[0]
    ?? null;
}

export async function syncApiClientCreate(data: Record<string, unknown>) {
  return createParse("CppApiClient", data);
}

export async function syncApiClientUpdate(legacyId: string, data: Record<string, unknown>) {
  const row = await objet("CppApiClient", legacyId);
  if (row) return updateParse("CppApiClient", row.objectId, data);
  return createParse("CppApiClient", { legacyId, ...data });
}

export async function syncApiClientDelete(legacyId: string) {
  const row = await objet("CppApiClient", legacyId);
  if (row) await deleteParse("CppApiClient", row.objectId);
}

export async function syncApiAppel(data: Record<string, unknown>) {
  return createParse("CppApiAppel", data);
}

export async function syncFactureCreate(data: Record<string, unknown>) {
  return createParse("CppFactureApi", data);
}

export async function syncFactureUpdate(legacyId: string, data: Record<string, unknown>) {
  const row = await objet("CppFactureApi", legacyId);
  if (row) return updateParse("CppFactureApi", row.objectId, data);
  return createParse("CppFactureApi", { legacyId, ...data });
}
