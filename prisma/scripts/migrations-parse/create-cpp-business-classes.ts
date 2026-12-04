import path from "node:path";
import dotenv from "dotenv";

for (const candidate of [path.resolve(process.cwd(), "server/.env"), path.resolve(process.cwd(), ".env"), path.resolve(process.cwd(), "../.env")]) {
  dotenv.config({ path: candidate });
}

type ParseField = { type: "String" | "Number" | "Boolean" | "Date" | "Array" | "Object" | "Pointer"; targetClass?: string };
type ParseSchema = { className: string; fields?: Record<string, ParseField>; error?: string };

const appId = process.env.PARSE_APP_ID;
const restKey = process.env.PARSE_API_KEY_REST;
const masterKey = process.env.PARSE_MASTER_KEY;
const host = process.env.PARSE_QA === "yes" ? process.env.PARSE_URL_QA : process.env.PARSE_PROD_URL;
if (!appId || !restKey || !host || !masterKey) throw new Error("Configuration Parse incomplète.");

const baseUrl = `${host.replace(/\/$/, "")}/parse`;
const headers = {
  "Content-Type": "application/json",
  "X-Parse-Application-Id": appId,
  "X-Parse-REST-API-Key": restKey,
  "X-Parse-Master-Key": masterKey,
};

const s = (fields: string[]) => Object.fromEntries(fields.map((name) => [name, { type: "String" as const }]));
const n = (fields: string[]) => Object.fromEntries(fields.map((name) => [name, { type: "Number" as const }]));
const b = (fields: string[]) => Object.fromEntries(fields.map((name) => [name, { type: "Boolean" as const }]));
const d = (fields: string[]) => Object.fromEntries(fields.map((name) => [name, { type: "Date" as const }]));
const a = (fields: string[]) => Object.fromEntries(fields.map((name) => [name, { type: "Array" as const }]));
const o = (fields: string[]) => Object.fromEntries(fields.map((name) => [name, { type: "Object" as const }]));
const p = (fields: string[], targetClass: string) => Object.fromEntries(fields.map((name) => [name, { type: "Pointer" as const, targetClass }]));

const classes: ParseSchema[] = [
  {
    className: "FormulairePartenaire",
    fields: {
      ...s(["prismaId", "partenaireId", "code", "titre", "description"]),
      ...o(["champs"]),
      ...b(["actif"]),
      ...d(["createdAtPrisma"]),
    },
  },
  {
    className: "CppArticleMateriel",
    fields: {
      ...s(["prismaId", "reference", "designation", "categorie", "description", "unite", "image", "createdBy"]),
      ...n(["prixUnitaire", "stockMin"]),
      ...b(["actif"]),
      ...d(["createdAtPrisma", "updatedAtPrisma"]),
    },
  },
  {
    className: "CppMateriel",
    fields: {
      ...s(["prismaId", "numeroSerie", "statut", "emplacement", "lieu", "propriete", "notes"]),
      ...p(["article"], "CppArticleMateriel"),
      ...p(["organisation"], "Organisation"),
      ...p(["cooperative"], "CppCooperative"),
      ...p(["vehicule"], "CppTransportVehicule"),
      ...p(["arret"], "CppBusArret"),
      ...p(["pointVente"], "CppPointVente"),
      ...p(["partenaire"], "Partenaire"),
      ...d(["installeLe", "garantieJusquA", "createdAtPrisma", "updatedAtPrisma"]),
    },
  },
  {
    className: "CppCarteEpass",
    fields: {
      ...s(["prismaId", "numero", "titulaireType", "titulaireId", "titulaireNom", "statut", "motif"]),
      ...p(["cooperative"], "CppCooperative"),
      ...p(["partenaire"], "Partenaire"),
      ...p(["organisation"], "Organisation"),
      ...d(["emiseLe", "expireLe", "createdAtPrisma"]),
    },
  },
  {
    className: "CppApiClient",
    fields: {
      ...s(["prismaId", "nom", "prefixe", "cleHash", "motifSuspension", "creePar", "type", "contactNom", "contactEmail", "contactTelephone", "siteUrl", "notes"]),
      ...a(["cooperativeIds", "ipAutorisees", "modesPaiement"]),
      ...n(["appels", "quotaJour", "limiteMinute", "forfaitMensuel", "appelsInclus", "prixMilleAppels", "prixReservation", "commissionPct"]),
      ...b(["actif"]),
      ...d(["dernierAppel", "createdAtPrisma"]),
    },
  },
  {
    className: "CppApiAppel",
    fields: {
      ...s(["prismaId", "methode", "route", "ip", "erreur"]),
      ...p(["client"], "CppApiClient"),
      ...n(["statut", "dureeMs"]),
      ...d(["date"]),
    },
  },
  {
    className: "CppFactureApi",
    fields: {
      ...s(["prismaId", "numero", "periode", "statut", "reference", "creePar"]),
      ...p(["client"], "CppApiClient"),
      ...o(["lignes"]),
      ...n(["montant"]),
      ...d(["emiseLe", "echeance", "payeeLe"]),
    },
  },
  {
    className: "CppCommission",
    fields: {
      ...s(["prismaId", "type", "mode", "canal", "modifiePar"]),
      ...p(["cooperative"], "CppCooperative"),
      ...n(["valeur"]),
      ...b(["actif", "obligatoire", "deduiteRecette"]),
      ...d(["updatedAtPrisma"]),
    },
  },
  {
    className: "CppPersonnel",
    fields: {
      ...s(["prismaId", "nom", "prenom", "fonction", "equipe", "matricule", "telephone", "email", "cin", "adresse", "photo", "typeContrat", "contactUrgence", "note"]),
      ...p(["partenaire"], "Partenaire"),
      ...p(["organisation"], "Organisation"),
      ...p(["pointVente"], "CppPointVente"),
      ...b(["actif"]),
      ...d(["dateNaissance", "dateEntree", "createdAtPrisma"]),
    },
  },
  {
    className: "CppPointVente",
    fields: {
      ...s(["prismaId", "lieu", "reseauServices", "nom", "adresse", "ville", "horaires", "telephone", "tpeNumero", "boutiqueCppPay", "groupeAdelya"]),
      ...p(["partenaire"], "Partenaire"),
      ...p(["cooperative"], "CppCooperative"),
      ...p(["organisation", "gare"], "Organisation"),
      ...p(["local"], "CppLocal"),
      ...p(["hote"], "CppPointVente"),
      ...n(["lat", "lng"]),
      ...b(["reseauCpp", "tpeCppPay", "epassObligatoire", "actif"]),
      ...d(["createdAtPrisma"]),
    },
  },
  {
    className: "CppLocal",
    fields: {
      ...s(["prismaId", "numero", "zone", "niveau", "statut", "description", "note", "typeLocalId"]),
      ...p(["organisation"], "Organisation"),
      ...n(["surface", "loyerMensuel"]),
      ...d(["createdAtPrisma"]),
    },
  },
  {
    className: "CppModelVersement",
    fields: {
      ...s(["prismaId", "nom", "beneficiaire", "mode", "operateur", "frequence", "commentaire", "partChauffeurMode"]),
      ...p(["cooperative"], "CppCooperative"),
      ...n(["jour", "delaiJours", "minimum", "partChauffeurValeur"]),
      ...a(["deductions"]),
      ...b(["parDefaut", "actif", "versementChauffeurActif", "versementProprietaireActif"]),
      ...d(["createdAtPrisma"]),
    },
  },
];

async function ensureSchema(definition: ParseSchema) {
  const url = `${baseUrl}/schemas/${encodeURIComponent(definition.className)}`;
  const currentResponse = await fetch(url, { headers });
  const current = await currentResponse.json().catch(() => ({})) as ParseSchema;
  const missing = currentResponse.status === 404 || (currentResponse.status === 400 && (current.error ?? "").toLowerCase().includes("does not exist"));
  if (!missing && !currentResponse.ok) throw new Error(`Lecture Parse ${definition.className} ${currentResponse.status}: ${current.error ?? "erreur inconnue"}`);

  const fields = { ...(current.fields ?? {}), ...(definition.fields ?? {}) };
  const payload = { className: definition.className, fields };
  const response = await fetch(missing ? `${baseUrl}/schemas` : url, {
    method: missing ? "POST" : "PUT",
    headers,
    body: JSON.stringify(payload),
  });
  const body = await response.json().catch(() => ({})) as { error?: string };
  if (!response.ok) throw new Error(`${missing ? "Création" : "Mise à jour"} Parse ${definition.className} ${response.status}: ${body.error ?? "erreur inconnue"}`);
  console.log(`${missing ? "Classe créée" : "Classe mise à jour"} : ${definition.className} (${Object.keys(definition.fields ?? {}).length} champs déclarés).`);
}

for (const definition of classes) await ensureSchema(definition);
console.log(`Terminé : ${classes.length} classes Parse préparées.`);
