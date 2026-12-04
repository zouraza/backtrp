/**
 * Données de démonstration « Réseau » (idempotent, ne réinitialise rien).
 * Coordonnées GPS approximatives, à valider sur le terrain.
 */
import "dotenv/config";
import { PrismaClient, type ArretType } from "@prisma/client";

const prisma = new PrismaClient();

const REGIONS: Record<string, string> = {
  TNR: "Analamanga", ATB: "Vakinankaratra", FNR: "Haute Matsiatra", TMM: "Atsinanana", MJN: "Boeny", TLE: "Atsimo-Andrefana",
  ATS: "Amoron'i Mania", MRM: "Alaotra-Mangoro", WVK: "Vatovavy", MOQ: "Menabe",
};

const NOUVELLES_VILLES = [
  ["Behenjy", "BHJ", -19.2033, 47.493, "Vakinankaratra"],
  ["Ambatolampy", "ABL", -19.3833, 47.4333, "Vakinankaratra"],
] as const;

// [code ville, nom, type, lat, lng]
const ARRETS: [string, string, ArretType, number, number][] = [
  ["TNR", "Gare routière d'Ambodivona", "GARE_ROUTIERE", -18.893, 47.53],
  ["TNR", "Gare routière d'Anosibe (Fasan'ny Karana)", "GARE_ROUTIERE", -18.93, 47.515],
  ["TNR", "Analakely", "ARRET", -18.907, 47.524],
  ["TNR", "Anosy", "ARRET", -18.918, 47.52],
  ["TNR", "67 Ha", "ARRET", -18.902, 47.511],
  ["TNR", "Ambohimanarina", "ARRET", -18.871, 47.505],
  ["TNR", "Ankorondrano", "ARRET", -18.887, 47.526],
  ["TNR", "Andraharo", "ARRET", -18.88, 47.513],
  ["TNR", "Zone industrielle d'Ivato", "PARKING", -18.8, 47.48],
  ["BHJ", "Behenjy centre", "ARRET", -19.2033, 47.493],
  ["ABL", "Gare d'Ambatolampy", "GARE_ROUTIERE", -19.3833, 47.4333],
  ["ATB", "Gare du Nord d'Antsirabe", "GARE_ROUTIERE", -19.859, 47.034],
  ["ATB", "Gare du Sud d'Antsirabe", "GARE_ROUTIERE", -19.876, 47.03],
  ["ATS", "Gare d'Ambositra", "GARE_ROUTIERE", -20.531, 47.244],
  ["FNR", "Gare routière de Fianarantsoa", "GARE_ROUTIERE", -21.448, 47.092],
];

async function main() {
  const coop = await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } });
  if (await prisma.ligneReseau.findFirst({ where: { cooperativeId: coop.id, code: "TB-TNR-FNR" } })) return console.log("Déjà présent.");

  for (const [code, region] of Object.entries(REGIONS)) await prisma.city.updateMany({ where: { code }, data: { region } });
  for (const [name, code, lat, lng, region] of NOUVELLES_VILLES) {
    await prisma.city.upsert({ where: { code }, create: { name, code, lat, lng, region }, update: {} });
  }
  const cities = new Map((await prisma.city.findMany()).map((c) => [c.code, c.id]));

  const arret = new Map<string, string>();
  for (const [ville, nom, type, lat, lng] of ARRETS) {
    const cityId = cities.get(ville)!;
    const a = await prisma.arret.upsert({ where: { cityId_nom: { cityId, nom } }, create: { cityId, nom, type, lat, lng }, update: {} });
    arret.set(nom, a.id);
  }
  const A = (nom: string) => arret.get(nom)!;

  // 1. Taxi-brousse Tana → Fianarantsoa (aller et retour par des gares différentes)
  await prisma.ligneReseau.create({
    data: {
      cooperativeId: coop.id, code: "TB-TNR-FNR", nom: "Antananarivo – Fianarantsoa (RN7)", type: "TAXI_BROUSSE", couleur: "#2563eb",
      villeDepartId: cities.get("TNR")!, villeArriveeId: cities.get("FNR")!, distanceKm: 410, dureeMinutes: 600,
      zones: {
        create: [
          { nom: "Z1 Ambatolampy", ordre: 1, couleur: "#16a34a", tarifStandard: 8000, tarifMin: 6000, tarifMax: 10000 },
          { nom: "Z2 Antsirabe", ordre: 2, couleur: "#ca8a04", tarifStandard: 20000, tarifMin: 18000, tarifMax: 25000 },
          { nom: "Z3 Ambositra", ordre: 3, couleur: "#ea580c", tarifStandard: 30000, tarifMin: 28000, tarifMax: 35000 },
          { nom: "Z4 Fianarantsoa", ordre: 4, couleur: "#dc2626", tarifStandard: 45000, tarifMin: 40000, tarifMax: 50000 },
        ],
      },
    },
  });
  const tb = await prisma.ligneReseau.findFirstOrThrow({ where: { cooperativeId: coop.id, code: "TB-TNR-FNR" }, include: { zones: true } });
  const Z = (n: string) => tb.zones.find((z) => z.nom.startsWith(n))!.id;
  const aller: [string, number, number, string | null][] = [
    ["Gare routière d'Anosibe (Fasan'ny Karana)", 0, 0, null],
    ["Behenjy centre", 45, 60, "Z1"],
    ["Gare d'Ambatolampy", 68, 90, "Z1"],
    ["Gare du Nord d'Antsirabe", 170, 210, "Z2"],
    ["Gare d'Ambositra", 260, 360, "Z3"],
    ["Gare routière de Fianarantsoa", 410, 600, "Z4"],
  ];
  const retour: [string, number, number, string | null][] = [
    ["Gare routière de Fianarantsoa", 0, 0, null],
    ["Gare d'Ambositra", 150, 240, "Z3"],
    ["Gare du Sud d'Antsirabe", 240, 390, "Z2"],
    ["Gare d'Ambatolampy", 342, 510, "Z1"],
    ["Gare routière d'Ambodivona", 412, 620, "Z1"],
  ];
  for (const [sens, list] of [["ALLER", aller], ["RETOUR", retour]] as const) {
    await prisma.ligneArret.createMany({
      data: list.map(([nom, km, min, z], i) => ({ ligneId: tb.id, sens, ordre: i + 1, arretId: A(nom), distanceKm: km, tempsMinutes: min, zoneId: z ? Z(z) : null })),
    });
  }

  // 2. Taxi-be urbain (Antananarivo)
  const tbe = await prisma.ligneReseau.create({
    data: {
      cooperativeId: coop.id, code: "TBE-119", nom: "Taxi-be 119 Analakely – Ambohimanarina", type: "TAXI_BE", couleur: "#16a34a",
      villeDepartId: cities.get("TNR")!, villeArriveeId: cities.get("TNR")!, distanceKm: 9, dureeMinutes: 45,
      zones: { create: [{ nom: "Zone urbaine", ordre: 1, tarifStandard: 600, tarifMin: 500, tarifMax: 800 }] },
      arrets: {
        create: [
          ...["Analakely", "Anosy", "67 Ha", "Ambohimanarina"].map((n, i) => ({ sens: "ALLER" as const, ordre: i + 1, arretId: A(n) })),
          ...["Ambohimanarina", "67 Ha", "Analakely"].map((n, i) => ({ sens: "RETOUR" as const, ordre: i + 1, arretId: A(n) })),
        ],
      },
    },
    include: { zones: true },
  });
  await prisma.ligneArret.updateMany({ where: { ligneId: tbe.id }, data: { zoneId: tbe.zones[0].id } });

  // 3. Bus du personnel (zone industrielle)
  const bus = await prisma.ligneReseau.create({
    data: {
      cooperativeId: coop.id, code: "BUS-ZI", nom: "Navette personnel Ankorondrano – Ivato ZI", type: "BUS_PERSONNEL", couleur: "#9333ea",
      villeDepartId: cities.get("TNR")!, villeArriveeId: cities.get("TNR")!, distanceKm: 14, dureeMinutes: 40,
      zones: { create: [{ nom: "Forfait", ordre: 1, tarifStandard: 1000, tarifMin: 1000, tarifMax: 1500 }] },
      arrets: {
        create: [
          ...["Ankorondrano", "Andraharo", "Zone industrielle d'Ivato"].map((n, i) => ({ sens: "ALLER" as const, ordre: i + 1, arretId: A(n) })),
          ...["Zone industrielle d'Ivato", "Andraharo", "Analakely"].map((n, i) => ({ sens: "RETOUR" as const, ordre: i + 1, arretId: A(n) })),
        ],
      },
    },
    include: { zones: true },
  });
  await prisma.ligneArret.updateMany({ where: { ligneId: bus.id }, data: { zoneId: bus.zones[0].id } });

  console.log(`Réseau de démo : ${NOUVELLES_VILLES.length} villes ajoutées, ${ARRETS.length} arrêts, 3 lignes.`);
}

main().finally(() => prisma.$disconnect());
