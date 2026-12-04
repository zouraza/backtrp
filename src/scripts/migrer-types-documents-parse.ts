import dotenv from "dotenv";
import { prisma } from "../db.js";
import { createParse, findAllParse, type ParseObject } from "../parse.js";

dotenv.config();

type ParseType = ParseObject & Record<string, unknown>;

const prismaTypes = await prisma.typeDocument.findMany({ orderBy: [{ cible: "asc" }, { libelle: "asc" }] });
const types = prismaTypes.length ? prismaTypes : [
  { code: "PERMIS_CONDUIRE", libelle: "Permis de conduire", cible: "CHAUFFEUR", typesOrganisation: [], categoriesPartenaire: [], alerteJours: 30, exigeAuDepart: false, typeVehicule: null, dureeValiditeMois: 60, obligatoire: true, description: "Permis de conduire du chauffeur." },
  { code: "CERTIFICAT_MEDICAL", libelle: "Certificat médical", cible: "CHAUFFEUR", typesOrganisation: [], categoriesPartenaire: [], alerteJours: 30, exigeAuDepart: false, typeVehicule: null, dureeValiditeMois: 12, obligatoire: false, description: "Certificat médical du chauffeur." },
];
const existants = await findAllParse<ParseType>("CppTypeDocument");
const codes = new Set(existants.map((x) => String(x.code ?? "").toUpperCase()));
let crees = 0;

for (const type of types) {
  if (codes.has(type.code)) continue;
  await createParse("CppTypeDocument", {
    code: type.code,
    libelle: type.libelle,
    cible: type.cible,
    typesOrganisation: type.typesOrganisation ?? [],
    categoriesPartenaire: type.categoriesPartenaire ?? [],
    alerteJours: type.alerteJours,
    exigeAuDepart: type.exigeAuDepart,
    typeVehicule: type.typeVehicule,
    dureeValiditeMois: type.dureeValiditeMois,
    obligatoire: type.obligatoire,
    description: type.description,
  });
  crees++;
}

console.log(`CppTypeDocument : ${crees} créé(s), ${types.length - crees} déjà présent(s).`);
await prisma.$disconnect();
