/**
 * Données de test indépendantes de l'état de la démo : l'assurance du véhicule 1003 TBA est
 * forcée « expirée » pendant les tests qui en ont besoin, puis remise à sa valeur d'origine.
 */
import { prisma } from "./db.js";
export async function assuranceExpiree1003() {
    const v = await prisma.vehicule.findUniqueOrThrow({ where: { numero: "1003 TBA" } });
    const avant = await prisma.documentVehicule.findUniqueOrThrow({ where: { vehiculeId_type: { vehiculeId: v.id, type: "ASSURANCE" } } });
    await prisma.documentVehicule.update({ where: { id: avant.id }, data: { dateValidite: new Date(Date.now() - 5 * 86400000) } });
    return async () => {
        await prisma.documentVehicule.update({ where: { id: avant.id }, data: { dateValidite: avant.dateValidite } });
    };
}
