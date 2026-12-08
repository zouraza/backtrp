/** Exécute toutes les migrations de schéma Parse dans un ordre déterministe. */
if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log("Usage: npm run migrate:parse");
  console.log("Pré-requis: PARSE_* et DATABASE_URL doivent être configurés dans l'environnement de production.");
  process.exit(0);
}

process.argv.push("--apply");

const migrations = [
  "./align-activites-tables-parse.ts",
  "./migrate-services-parse.ts",
  "./align-locaux-tables-parse.ts",
  "./migrate-cpp-cooperative-to-parse.ts",
  "./migrate-villes-parse.ts",
  "./align-ligne-reseau-parse.ts",
  "./migrate-ligne-villes-pointers.ts",
  "./align-vehicule-parse.ts",
  "./align-chauffeur-parse.ts",
  "./align-membre-bureau-parse.ts",
  "./align-bus-arret-class-parse.ts",
  "./align-bus-arret-parse.ts",
  "./create-document-vehicule-parse.ts",
  "./create-vehicule-equipe-parse.ts",
  "./create-planning-departure-parse.ts",
  "./migrate-planning-data-parse.ts",
  "./migrate-planning-equipe-parse.ts",
] as const;

for (const migration of migrations) {
  console.log(`\n=== Migration Parse : ${migration} ===`);
  await import(migration);
}

console.log("\nToutes les migrations Parse sont terminées.");
