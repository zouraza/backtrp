import { defineConfig } from "vitest/config";
// Les tests d'intégration partagent la base de démo : les fichiers s'exécutent l'un après l'autre.
export default defineConfig({
    test: { fileParallelism: false },
});
