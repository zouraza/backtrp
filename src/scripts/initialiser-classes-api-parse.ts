import "dotenv/config";
import { createParse, findAllParse } from "../parse.js";

for (const classe of ["CppApiClient", "CppApiAppel", "CppFactureApi"]) {
  const rows = await findAllParse<Record<string, any>>(classe);
  if (!rows.length) await createParse(classe, { schemaVersion: 1, initialisation: true });
  console.log(`${classe}: prête`);
}
