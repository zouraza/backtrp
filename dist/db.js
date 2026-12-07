import { PrismaClient } from "@prisma/client";
// Prisma reste disponible pour les anciens modules, mais n'est plus initialisé
// au démarrage. La connexion Parse peut donc démarrer sans Prisma généré.
let client;
function getClient() {
    return (client ??= new PrismaClient());
}
export const prisma = new Proxy({}, {
    get(_target, property) {
        const value = getClient()[property];
        return typeof value === "function" ? value.bind(getClient()) : value;
    },
});
