/**
 * Import du référentiel de la gare routière d'Amoronankona (manifestes d'octobre 2026) :
 * villes, gares et arrêts, coopératives (rattachées à la gare), trajets au départ d'Amoronankona
 * en ALLER SEULEMENT (la coopérative active le retour ou le demande à la gare), véhicules et chauffeurs.
 *
 * 1. python -I prisma/scripts/referentiel/convertir_xlsx.py <classeur.xlsx> prisma/scripts/referentiel/data/referentiel-amoronankona.json
 * 2. npx tsx prisma/scripts/referentiel/import-referentiel.ts [fichier.json]
 *
 * Idempotent : les éléments déjà importés (codes du référentiel) sont mis à jour ou laissés tels quels,
 * jamais dupliqués. Les données existantes sont rapprochées (villes par nom, gares par nom ou alias).
 * Rapport des anomalies : prisma/scripts/referentiel/data/rapport-import.json (exclu de Git).
 */
import "dotenv/config";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { prisma } from "../../../src/db.js";
import { libelleCourtLigne } from "../../../src/payLibelles.js";

const ICI = path.dirname(fileURLToPath(import.meta.url));
const FICHIER = process.argv[2] ?? path.join(ICI, "data", "referentiel-amoronankona.json");
type Ligne = Record<string, string | number | null>;
const ref = JSON.parse(readFileSync(FICHIER, "utf8")) as Record<"villes" | "arrets" | "cooperatives" | "destinations" | "vehicules" | "chauffeurs", Ligne[]>;

const s = (v: unknown) => (v == null ? null : String(v).trim() || null);
const n = (v: unknown) => (v == null || v === "" ? null : Number(v));
const norm = (v: string) => v.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const arrondi = (v: number) => Math.round(v / 100) * 100;
/** « Gare routière de Ambositra » → « Gare routière d'Ambositra ». */
const elision = (v: string) => v.replace(/\bde ([AEIOUYÀÂÉÈÊÎÏÔÛ])/g, "d'$1");

const rapport = {
  villes: { creees: 0, rapprochees: [] as string[], codesModifies: [] as string[], homonymes: [] as string[] },
  arrets: { crees: 0, rapproches: [] as string[], sansGps: [] as string[] },
  cooperatives: { creees: 0, misesAJour: 0, ignorees: [] as string[] },
  lignes: { creees: 0, existantes: 0, prixAjustes: [] as string[], sansPrix: [] as string[] },
  chauffeurs: { crees: 0, existants: 0, ignores: 0 },
  vehicules: { crees: 0, misAJour: 0, conflits: [] as string[], immatriculationsAVerifier: [] as string[], immatriculationsCorrigees: [] as string[], equipesCreees: 0 },
};

/** Distance routière estimée : distance à vol d'oiseau × 1,3. */
function distanceEstimee(a: { lat: number | null; lng: number | null }, b: { lat: number | null; lng: number | null }) {
  if (a.lat == null || a.lng == null || b.lat == null || b.lng == null) return null;
  const r = Math.PI / 180;
  const d = 2 * 6371 * Math.asin(Math.sqrt(Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lng - a.lng) * r) / 2) ** 2));
  return Math.round(d * 1.3);
}

/** Immatriculation au format de la plateforme : « 1234 TBA ». Retourne aussi si elle est à vérifier. */
function immatriculation(brut: string) {
  const compact = brut.toUpperCase().replace(/[^A-Z0-9]/g, "");
  // Corrections de saisie fréquentes : « V » ajouté devant, lettre O au lieu du chiffre 0
  const corrige = compact.replace(/^V(?=\d{4}[A-Z]{2,3}$)/, "").replace(/^O(?=\d{3}[A-Z]{2,3}$)/, "0");
  const m = corrige.match(/^(\d{4})([A-Z]{2,3})$/);
  return m ? { numero: `${m[1]} ${m[2]}`, compact, douteuse: false, corrigee: corrige !== compact } : { numero: compact, compact, douteuse: true, corrigee: false };
}

const telephone = (v: unknown) => {
  const t = s(v)?.replace(/[^0-9+]/g, "");
  return t && t.length >= 9 ? t : null;
};

async function villes() {
  const existantes = await prisma.city.findMany();
  const parCode = new Map<string, string>();
  const nomsPris = new Set(existantes.map((c) => c.name));
  for (const v of ref.villes) {
    const code = s(v["Code ville"])!;
    const nom = s(v["Ville"])!;
    const autre = s(v["Autre nom"]);
    const data = { region: s(v["Région"]), lat: n(v["Latitude"]), lng: n(v["Longitude"]) };
    let c = existantes.find((x) => x.code === code) ?? existantes.find((x) => [nom, autre].filter(Boolean).some((t) => norm(x.name) === norm(t!)));
    if (c) {
      const maj: Record<string, unknown> = {};
      const dejaVue = [...parCode.values()].includes(c.id); // même ville sous deux codes dans le référentiel
      if (dejaVue) rapport.villes.homonymes.push(`${nom} : codes ${[...parCode.entries()].filter(([, id]) => id === c!.id).map(([k]) => k).join(", ")} et ${code} pour la même ville — conservée sous ${c.code}`);
      if (!dejaVue && c.code !== code && !existantes.some((x) => x.code === code && x.id !== c!.id)) {
        maj.code = code;
        rapport.villes.codesModifies.push(`${c.name} : ${c.code} → ${code}`);
      }
      if (!c.region && data.region) maj.region = data.region;
      if (c.lat == null && data.lat != null) Object.assign(maj, { lat: data.lat, lng: data.lng });
      if (Object.keys(maj).length) c = await prisma.city.update({ where: { id: c.id }, data: maj });
      if (c.name !== nom) rapport.villes.rapprochees.push(`${nom} (${code}) = ${c.name}`);
    } else {
      let nomFinal = nom;
      if (nomsPris.has(nomFinal)) {
        nomFinal = `${nom} (${code})`;
        rapport.villes.homonymes.push(`${nom} : deux codes dans le référentiel, la seconde créée sous « ${nomFinal} » — à vérifier`);
      }
      c = await prisma.city.create({ data: { name: nomFinal, code, ...data } });
      existantes.push(c);
      rapport.villes.creees++;
    }
    nomsPris.add(c.name);
    parCode.set(code, c.id);
  }
  return parCode;
}

/** Gares existantes connues sous un autre nom. */
const ALIAS_ARRETS: Record<string, string> = {
  "TNR-AMO": "Gare routière d'Amoronankona",
  "TNR-FSK": "Gare routière d'Anosibe (Fasan'ny Karana)",
  "ATJ-G1": "Gare du Nord d'Antsirabe", // gare des taxis-brousse venant d'Antananarivo
};

async function arrets(villeParCode: Map<string, string>) {
  const parCode = new Map<string, string>();
  for (const a of ref.arrets) {
    const code = s(a["Code arrêt"])!;
    const cityId = villeParCode.get(s(a["Code ville"])!)!;
    const ville = await prisma.city.findUniqueOrThrow({ where: { id: cityId } });
    const communs = await prisma.arret.findMany({ where: { cityId, cooperativeId: null } });
    const nom = elision(s(a["Nom de l'arrêt"])!);
    let x =
      communs.find((c) => c.code === code) ??
      communs.find((c) => ALIAS_ARRETS[code] && c.nom === ALIAS_ARRETS[code]) ??
      communs.find((c) => norm(c.nom) === norm(nom)) ??
      (code.endsWith("-G1") ? (communs.filter((c) => c.type === "GARE_ROUTIERE").length === 1 ? communs.find((c) => c.type === "GARE_ROUTIERE") : communs.length === 1 ? communs[0] : undefined) : undefined);
    if (x) {
      if (x.code !== code) x = await prisma.arret.update({ where: { id: x.id }, data: { code, ...(x.adresse ? {} : { adresse: s(a["Adresse"]) }) } });
      rapport.arrets.rapproches.push(`${code} = ${x.nom}`);
    } else {
      const lat = n(a["Latitude"]) ?? ville.lat;
      const lng = n(a["Longitude"]) ?? ville.lng;
      if (lat == null || lng == null) {
        rapport.arrets.sansGps.push(`${code} ${nom} : aucune position (ni gare ni ville) — non créé`);
        continue;
      }
      if (n(a["Latitude"]) == null) rapport.arrets.sansGps.push(`${code} ${nom} : position de la ville utilisée`);
      x = await prisma.arret.create({ data: { cityId, nom, code, type: "GARE_ROUTIERE", typesLignes: ["TAXI_BROUSSE"], lat, lng, adresse: s(a["Adresse"]) ?? ville.name } });
      rapport.arrets.crees++;
    }
    parCode.set(code, x.id);
  }
  return parCode;
}

async function cooperatives(gareId: string) {
  const parCode = new Map<string, string>();
  const parNom = new Map<string, string>();
  for (const c of ref.cooperatives) {
    const code = s(c["Code coopérative"])!;
    const nom = s(c["Coopérative"])!;
    if (code === "C-INCONNUE") {
      rapport.cooperatives.ignorees.push(`${code} ${nom} : coopérative non renseignée dans les manifestes`);
      continue;
    }
    const data = {
      codeReferentiel: code,
      phone: s(c["Téléphone"]),
      facebookUrl: s(c["Page Facebook"])?.split(";")[0].trim() ?? null,
      siteWeb: s(c["Site web"])?.split(";")[0].trim() ?? null,
      address: s(c["Adresse / gare"]),
      description: s(c["Destinations principales"]) ? `Départs depuis la gare d'Amoronankona — destinations principales : ${s(c["Destinations principales"])}.` : null,
    };
    const ex = (await prisma.cooperative.findUnique({ where: { codeReferentiel: code } })) ?? (await prisma.cooperative.findFirst({ where: { name: { equals: nom, mode: "insensitive" } } }));
    let id: string;
    if (ex) {
      // n'écrase pas une information déjà saisie par la coopérative
      const maj = Object.fromEntries(Object.entries(data).filter(([k, v]) => v != null && (ex as Record<string, unknown>)[k] == null));
      if (Object.keys(maj).length) await prisma.cooperative.update({ where: { id: ex.id }, data: maj });
      id = ex.id;
      rapport.cooperatives.misesAJour++;
    } else {
      id = (await prisma.cooperative.create({ data: { name: nom, type: "Coopérative de transport", typesLignes: ["TAXI_BROUSSE"], ...data } })).id;
      rapport.cooperatives.creees++;
    }
    await prisma.rattachement.upsert({ where: { cooperativeId_organisationId: { cooperativeId: id, organisationId: gareId } }, create: { cooperativeId: id, organisationId: gareId }, update: {} });
    parCode.set(code, id);
    parNom.set(nom, id);
  }
  return { parCode, parNom };
}

const COULEURS = ["#d61f26", "#2563eb", "#059669", "#d97706", "#7c3aed", "#db2777", "#0891b2", "#65a30d"];

async function lignes(coops: Map<string, string>, arretsParCode: Map<string, string>, villesParCode: Map<string, string>) {
  const tnr = await prisma.city.findUniqueOrThrow({ where: { id: villesParCode.get("TNR")! } });
  for (const [i, d] of ref.destinations.entries()) {
    const coopId = coops.get(s(d["Code coopérative"])!);
    if (!coopId) continue; // coopérative non renseignée
    const codeVille = s(d["Code ville d'arrivée"])!;
    const destination = s(d["Destination"])!;
    const depId = arretsParCode.get(s(d["Code arrêt de départ"])!);
    const arrId = arretsParCode.get(s(d["Code arrêt d'arrivée"])!);
    const villeId = villesParCode.get(codeVille);
    const std = n(d["Prix standard (Ar)"]);
    if (!depId || !arrId || !villeId) continue;
    if (std == null) {
      rapport.lignes.sansPrix.push(`${s(d["Coopérative"])} → ${destination}`);
      continue;
    }
    const code = `GRV-${codeVille}`;
    if (await prisma.ligneReseau.findUnique({ where: { cooperativeId_code: { cooperativeId: coopId, code } } })) {
      rapport.lignes.existantes++;
      continue;
    }
    // Prix par voyageur : standard arrondi ; minimum et maximum bornés (écarts dus aux erreurs de saisie)
    const standard = arrondi(std);
    let min = arrondi(n(d["Prix min (Ar)"]) ?? std);
    let max = arrondi(n(d["Prix max (Ar)"]) ?? std);
    const ajuste = min < standard * 0.5 || max > standard * 1.5 || min > standard || max < standard;
    min = Math.min(standard, Math.max(min, arrondi(standard * 0.5)));
    max = Math.max(standard, Math.min(max, arrondi(standard * 1.5)));
    if (ajuste) rapport.lignes.prixAjustes.push(`${s(d["Coopérative"])} → ${destination} : ${n(d["Prix min (Ar)"])}–${n(d["Prix max (Ar)"])} Ar ramené à ${min}–${max} Ar (standard ${standard} Ar)`);
    const ville = await prisma.city.findUniqueOrThrow({ where: { id: villeId } });
    const distanceKm = distanceEstimee(tnr, ville);
    await prisma.$transaction(async (tx) => {
      const l = await tx.ligneReseau.create({
        data: {
          cooperativeId: coopId, code, nom: `Antananarivo (Amoronankona) → ${destination}`.slice(0, 80), type: "TAXI_BROUSSE",
          couleur: COULEURS[i % COULEURS.length], villeDepartId: tnr.id, villeArriveeId: villeId, distanceKm,
          libelleCourt: libelleCourtLigne("Antananarivo", destination), retourActif: false, venteEnLigne: false,
        },
      });
      const z1 = await tx.zoneTarifaire.create({ data: { ligneId: l.id, nom: "Antananarivo", ordre: 1, tarifStandard: 0, tarifMin: 0, tarifMax: 0 } });
      const z2 = await tx.zoneTarifaire.create({ data: { ligneId: l.id, nom: destination.slice(0, 40), ordre: 2, tarifStandard: standard, tarifMin: min, tarifMax: max } });
      await tx.ligneArret.createMany({
        data: [
          { ligneId: l.id, sens: "ALLER", ordre: 1, arretId: depId, zoneId: z1.id, distanceKm: 0 },
          { ligneId: l.id, sens: "ALLER", ordre: 2, arretId: arrId, zoneId: z2.id, distanceKm },
        ],
      });
      await tx.tarifMatrice.create({ data: { ligneId: l.id, zoneDepartId: z1.id, zoneArriveeId: z2.id, prixEnfant: min, prixStandard: standard, prixHauteSaison: max } });
      // Ligne du planning (départs, manifestes) avec son produit tarifaire
      const produit = await tx.catalogProduct.create({ data: { name: `TANA - ${destination.toUpperCase()}`.slice(0, 80), code: `TNR → ${codeVille}`, price: standard } });
      await tx.ligne.create({ data: { cooperativeId: coopId, catalogProductId: produit.id, origineId: tnr.id, destinationId: villeId, distanceKm: distanceKm ?? 0, color: COULEURS[i % COULEURS.length] } });
    });
    rapport.lignes.creees++;
  }
}

async function chauffeurs(coopsParNom: Map<string, string>) {
  const parCode = new Map<string, { id: string; cooperativeId: string }>();
  for (const c of ref.chauffeurs) {
    const code = s(c["ID chauffeur"])!;
    const coopId = coopsParNom.get(s(c["Coopérative principale"]) ?? "");
    const ex = await prisma.chauffeur.findUnique({ where: { codeReferentiel: code } });
    if (ex) {
      parCode.set(code, { id: ex.id, cooperativeId: ex.cooperativeId });
      rapport.chauffeurs.existants++;
      continue;
    }
    if (!coopId) {
      rapport.chauffeurs.ignores++;
      continue;
    }
    const x = await prisma.chauffeur.create({ data: { cooperativeId: coopId, codeReferentiel: code, nom: s(c["Nom"])!, telephone: telephone(c["Téléphone"]) } });
    parCode.set(code, { id: x.id, cooperativeId: coopId });
    rapport.chauffeurs.crees++;
  }
  return parCode;
}

async function vehicules(coops: Map<string, string>, chauffeursParCode: Map<string, { id: string; cooperativeId: string }>) {
  for (const v of ref.vehicules) {
    const brut = s(v["Immatriculation"])!;
    const { numero, compact, douteuse, corrigee } = immatriculation(brut);
    const coopId = coops.get(s(v["Code coopérative"])!);
    if (!coopId) continue;
    if (douteuse) rapport.vehicules.immatriculationsAVerifier.push(`${brut} : format inattendu, enregistrée telle quelle`);
    if (corrigee) rapport.vehicules.immatriculationsCorrigees.push(`${brut} → ${numero}`);
    const places = Math.max(1, Math.min(80, n(v["Places (max observé)"]) ?? 15));
    let ex = await prisma.vehicule.findUnique({ where: { numero } });
    // Véhicule importé avant la correction de son immatriculation : renommé
    if (!ex && corrigee) {
      const ancien = await prisma.vehicule.findUnique({ where: { numero: compact } });
      if (ancien && ancien.cooperativeId === coopId) ex = await prisma.vehicule.update({ where: { id: ancien.id }, data: { numero } });
    }
    let id: string;
    if (ex) {
      if (ex.cooperativeId !== coopId) {
        rapport.vehicules.conflits.push(`${numero} : déjà enregistré dans une autre coopérative — non modifié`);
        continue;
      }
      id = ex.id;
      rapport.vehicules.misAJour++;
    } else {
      id = (await prisma.vehicule.create({ data: { cooperativeId: coopId, numero, placeMax: places, typeActivite: "TAXI_BROUSSE" } })).id;
      rapport.vehicules.crees++;
    }
    // Équipe : chauffeur principal (titulaire) et second chauffeur (suppléant), si le véhicule n'en a pas encore
    if (await prisma.vehiculeEquipe.count({ where: { vehiculeId: id } })) continue;
    const membres = [
      { role: "TITULAIRE" as const, code: s(v["ID chauffeur principal"]), nom: s(v["Chauffeur principal"]), tel: telephone(v["Téléphone chauffeur principal"]) },
      { role: "SUPPLEANT" as const, code: s(v["ID chauffeur 2"]), nom: s(v["Chauffeur 2"]), tel: telephone(v["Téléphone chauffeur 2"]) },
    ].filter((m) => m.code || m.nom);
    for (const m of membres) {
      const ch = m.code ? chauffeursParCode.get(m.code) : undefined;
      // chauffeur d'une autre coopérative : nom et téléphone seulement
      await prisma.vehiculeEquipe.create({ data: { vehiculeId: id, role: m.role, ...(ch && ch.cooperativeId === coopId ? { chauffeurId: ch.id } : { nom: m.nom, telephone: m.tel }) } });
      rapport.vehicules.equipesCreees++;
    }
  }
}

/**
 * Activité : le référentiel d'Amoronankona ne concerne que le taxi-brousse. Coopératives, lignes, gares et
 * véhicules importés y sont affectés ; les autres arrêts reçoivent l'activité des lignes qui les desservent.
 */
async function affecterActivite() {
  const codesArrets = ref.arrets.map((a) => s(a["Code arrêt"])!);
  const coops = await prisma.cooperative.findMany({ where: { codeReferentiel: { not: null } }, select: { id: true, typesLignes: true } });
  for (const c of coops) if (!c.typesLignes.includes("TAXI_BROUSSE")) await prisma.cooperative.update({ where: { id: c.id }, data: { typesLignes: [...c.typesLignes, "TAXI_BROUSSE"] } });
  const ids = coops.map((c) => c.id);
  const lignes = await prisma.ligneReseau.updateMany({ where: { cooperativeId: { in: ids }, code: { startsWith: "GRV-" }, type: { not: "TAXI_BROUSSE" } }, data: { type: "TAXI_BROUSSE" } });
  const vehicules = await prisma.vehicule.updateMany({ where: { cooperativeId: { in: ids }, typeActivite: null }, data: { typeActivite: "TAXI_BROUSSE" } });
  let arrets = 0;
  for (const a of await prisma.arret.findMany({ select: { id: true, code: true, typesLignes: true, passages: { select: { ligne: { select: { type: true } } } } } })) {
    const types = new Set(a.typesLignes);
    if (a.code && codesArrets.includes(a.code)) types.add("TAXI_BROUSSE");
    for (const p of a.passages) types.add(p.ligne.type);
    if (types.size !== a.typesLignes.length) {
      await prisma.arret.update({ where: { id: a.id }, data: { typesLignes: [...types] } });
      arrets++;
    }
  }
  return { cooperatives: coops.length, lignes: lignes.count, vehicules: vehicules.count, arrets };
}

async function main() {
  const gare = await prisma.organisation.findUnique({ where: { nom: "Gare routière d'Amoronankona" } });
  if (!gare) throw new Error("Organisation « Gare routière d'Amoronankona » introuvable : lancez d'abord add-demo-organisations.ts.");
  const v = await villes();
  const a = await arrets(v);
  const { parCode, parNom } = await cooperatives(gare.id);
  await lignes(parCode, a, v);
  const ch = await chauffeurs(parNom);
  await vehicules(parCode, ch);
  const activite = await affecterActivite();
  const sortie = path.join(path.dirname(FICHIER), "rapport-import.json");
  writeFileSync(sortie, JSON.stringify(rapport, null, 2));
  console.log(
    [
      `Villes : ${rapport.villes.creees} créées, ${rapport.villes.codesModifies.length} codes mis à jour, ${rapport.villes.homonymes.length} homonyme(s)`,
      `Gares et arrêts : ${rapport.arrets.crees} créés, ${rapport.arrets.rapproches.length} rapprochés, ${rapport.arrets.sansGps.length} sans position propre`,
      `Coopératives : ${rapport.cooperatives.creees} créées, ${rapport.cooperatives.misesAJour} déjà présentes, rattachées à la gare`,
      `Lignes (aller seulement) : ${rapport.lignes.creees} créées, ${rapport.lignes.existantes} déjà présentes, ${rapport.lignes.prixAjustes.length} prix ajustés`,
      `Chauffeurs : ${rapport.chauffeurs.crees} créés, ${rapport.chauffeurs.existants} déjà présents, ${rapport.chauffeurs.ignores} ignorés`,
      `Véhicules : ${rapport.vehicules.crees} créés, ${rapport.vehicules.misAJour} déjà présents (ou même immatriculation saisie deux fois), ${rapport.vehicules.immatriculationsCorrigees.length} immatriculations corrigées, ${rapport.vehicules.conflits.length} conflits, ${rapport.vehicules.immatriculationsAVerifier.length} immatriculations à vérifier, ${rapport.vehicules.equipesCreees} membres d'équipe`,
      `Activité taxi-brousse : ${activite.cooperatives} coopératives, ${activite.lignes} lignes corrigées, ${activite.vehicules} véhicules affectés, ${activite.arrets} arrêts mis à jour`,
      `Rapport détaillé : ${sortie}`,
    ].join("\n"),
  );
}

main().finally(() => prisma.$disconnect());
