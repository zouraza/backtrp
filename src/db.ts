import { PrismaClient } from "@prisma/client";

// Prisma reste disponible pour les anciens modules, mais n'est plus initialisé
// au démarrage. La connexion Parse peut donc démarrer sans Prisma généré.
let client: PrismaClient | undefined;

function getClient() {
  return (client ??= new PrismaClient());
}

export const prisma = new Proxy({} as PrismaClient, {
  get(_target, property) {
    const value = (getClient() as unknown as Record<PropertyKey, unknown>)[property];
    return typeof value === "function" ? value.bind(getClient()) : value;
  },
});
