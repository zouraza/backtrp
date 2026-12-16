import { createParse, deleteParse, findAllParse, updateParse } from "./parse.js";
export async function listApiClientsParse() {
    return findAllParse("CppApiClient").then((rows) => rows.filter((x) => x.nom));
}
export async function findApiClientParse(id) {
    const rows = await findAllParse("CppApiClient", { legacyId: id });
    return rows[0] ?? (await findAllParse("CppApiClient", { objectId: id }))[0] ?? null;
}
async function objet(classe, legacyId) {
    return (await findAllParse(classe, { legacyId }))[0]
        ?? (await findAllParse(classe, { objectId: legacyId }))[0]
        ?? null;
}
export async function syncApiClientCreate(data) {
    return createParse("CppApiClient", data);
}
export async function syncApiClientUpdate(legacyId, data) {
    const row = await objet("CppApiClient", legacyId);
    if (row)
        return updateParse("CppApiClient", row.objectId, data);
    return createParse("CppApiClient", { legacyId, ...data });
}
export async function syncApiClientDelete(legacyId) {
    const row = await objet("CppApiClient", legacyId);
    if (row)
        await deleteParse("CppApiClient", row.objectId);
}
export async function syncApiAppel(data) {
    return createParse("CppApiAppel", data);
}
export async function syncFactureCreate(data) {
    return createParse("CppFactureApi", data);
}
export async function syncFactureUpdate(legacyId, data) {
    const row = await objet("CppFactureApi", legacyId);
    if (row)
        return updateParse("CppFactureApi", row.objectId, data);
    return createParse("CppFactureApi", { legacyId, ...data });
}
