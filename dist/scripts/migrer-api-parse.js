/**
 * Migre les données de Gestion des API de Prisma vers Parse.
 *
 * Classes créées dans Parse :
 *   CppApiClient, CppApiAppel, CppFactureApi
 *
 * La migration est idempotente : legacyId est utilisé pour éviter les doublons.
 * Les identifiants Prisma sont conservés afin de préserver les liens avec les
 * réservations existantes pendant la bascule des routes.
 */
import "dotenv/config";
import { prisma } from "../db.js";
import { createParse, findAllParse, updateParse } from "../parse.js";
async function objetsExistants(classe) {
    const rows = await findAllParse(classe);
    return new Map(rows.filter((x) => x.legacyId).map((x) => [x.legacyId, x]));
}
async function upsert(classe, legacyId, data, existants) {
    const courant = existants.get(legacyId);
    if (courant) {
        await updateParse(classe, courant.objectId, data);
        return courant.objectId;
    }
    const nouveau = await createParse(classe, { legacyId, ...data });
    existants.set(legacyId, nouveau);
    return nouveau.objectId;
}
async function main() {
    const [clients, appels, factures] = await Promise.all([
        prisma.apiClient.findMany(),
        prisma.apiAppel.findMany(),
        prisma.factureApi.findMany(),
    ]);
    const [pc, pa, pf] = await Promise.all([
        objetsExistants("CppApiClient"),
        objetsExistants("CppApiAppel"),
        objetsExistants("CppFactureApi"),
    ]);
    for (const c of clients) {
        await upsert("CppApiClient", c.id, {
            nom: c.nom,
            prefixe: c.prefixe,
            cleHash: c.cleHash,
            cooperativeIds: c.cooperativeIds,
            actif: c.actif,
            motifSuspension: c.motifSuspension,
            appels: c.appels,
            dernierAppel: c.dernierAppel,
            creePar: c.creePar,
            createdAt: c.createdAt,
            type: c.type,
            contactNom: c.contactNom,
            contactEmail: c.contactEmail,
            contactTelephone: c.contactTelephone,
            siteUrl: c.siteUrl,
            notes: c.notes,
            quotaJour: c.quotaJour,
            limiteMinute: c.limiteMinute,
            ipAutorisees: c.ipAutorisees,
            modesPaiement: c.modesPaiement,
            forfaitMensuel: c.forfaitMensuel,
            appelsInclus: c.appelsInclus,
            prixMilleAppels: c.prixMilleAppels,
            prixReservation: c.prixReservation,
            commissionPct: c.commissionPct,
        }, pc);
    }
    for (const a of appels) {
        await upsert("CppApiAppel", a.id, {
            clientId: a.clientId,
            date: a.date,
            methode: a.methode,
            route: a.route,
            statut: a.statut,
            dureeMs: a.dureeMs,
            ip: a.ip,
            erreur: a.erreur,
        }, pa);
    }
    for (const f of factures) {
        await upsert("CppFactureApi", f.id, {
            numero: f.numero,
            clientId: f.clientId,
            periode: f.periode,
            lignes: f.lignes,
            montant: f.montant,
            statut: f.statut,
            emiseLe: f.emiseLe,
            echeance: f.echeance,
            payeeLe: f.payeeLe,
            reference: f.reference,
            creePar: f.creePar,
        }, pf);
    }
    console.log(`Migration terminée : ${clients.length} tiers, ${appels.length} appels, ${factures.length} factures.`);
}
main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
}).finally(() => prisma.$disconnect());
