import path from "node:path";
import dotenv from "dotenv";

for (const file of [path.resolve(process.cwd(), ".env"), path.resolve(process.cwd(), "server/.env")]) {
  dotenv.config({ path: file });
}

import { findAllParse, updateParse, type ParseObject } from "../../../src/parse.js";

type Vehicle = ParseObject & { type?: unknown; typeActivite?: unknown };

function normaliser(value: unknown) {
  const raw = String(value ?? "").trim().toUpperCase().replace(/[ -]+/g, "_");
  if (raw === "TAXIBROUSSE" || raw === "TAXI_BROUSSE") return "TAXI_BROUSSE";
  if (raw === "TAXIBE" || raw === "TAXI_BE") return "TAXI_BE";
  if (raw === "BUSPERSONNEL" || raw === "BUS_PERSONNEL") return "BUS_PERSONNEL";
  if (raw === "NAVETTE" || raw === "AUTRE") return raw;
  return raw || null;
}

const vehicles = await findAllParse<Vehicle>("CppTransportVehicule");
let updated = 0;
for (const vehicle of vehicles) {
  const activite = normaliser(vehicle.typeActivite ?? vehicle.type);
  if (!activite || vehicle.type === activite && vehicle.typeActivite === activite) continue;
  await updateParse("CppTransportVehicule", vehicle.objectId, { type: activite, typeActivite: activite });
  updated++;
}

console.log(JSON.stringify({ total: vehicles.length, updated }, null, 2));
