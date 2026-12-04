/**
 * Données de démonstration (fictives). Comptes de test :
 *   admin / admin1234        (ADMIN)
 *   coop.demo / demo1234     (COOPERATIVE — Coop Démo Taxi-Brousse)
 *   coop.autre / autre1234   (COOPERATIVE — Coop Autre, pour tester l'isolation)
 */
import "dotenv/config";
import bcrypt from "bcryptjs";
import { PrismaClient, type ArretType, type DocumentType } from "@prisma/client";

const prisma = new PrismaClient();

const CITIES = [
  ["Antananarivo", "TNR", -18.8792, 47.5079],
  ["Antsirabe", "ATB", -19.8659, 47.0333],
  ["Fianarantsoa", "FNR", -21.4527, 47.0857],
  ["Toamasina", "TMM", -18.1492, 49.4023],
  ["Mahajanga", "MJN", -15.7167, 46.3167],
  ["Toliara", "TLE", -23.35, 43.6667],
  ["Ambositra", "ATS", -20.5333, 47.25],
  ["Moramanga", "MRM", -18.9333, 48.2],
  ["Manakara", "WVK", -22.1333, 48.0167],
  ["Morondava", "MOQ", -20.2847, 44.3175],
  ["Behenjy", "BHJ", -19.2033, 47.493],
  ["Ambatolampy", "ABL", -19.3833, 47.4333],
] as const;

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

// [destination, distance km, prix Ar]
const LIGNES = [
  ["ATB", 170, 20000],
  ["FNR", 410, 45000],
  ["TMM", 350, 40000],
  ["MJN", 560, 55000],
  ["TLE", 930, 90000],
  ["ATS", 260, 30000],
  ["MRM", 115, 15000],
  ["WVK", 570, 60000],
  ["MOQ", 670, 70000],
] as const;

const COLORS = ["#dc2626", "#2563eb", "#16a34a", "#9333ea", "#ea580c", "#0891b2", "#ca8a04", "#db2777", "#4b5563"];
const DOCS: DocumentType[] = ["ASSURANCE", "LICENCE", "CARTE_GRISE", "VISITE_TECHNIQUE"];

const day = (offset: number) => new Date(Date.now() + offset * 86400000);

async function main() {
  // Nettoyage (ordre des dépendances)
  await prisma.quitus.deleteMany();
  await prisma.manifest.deleteMany();
  await prisma.planningDeparture.deleteMany();
  await prisma.planningModel.deleteMany();
  await prisma.itineraryTemplate.deleteMany();
  await prisma.ligne.deleteMany();
  await prisma.catalogProduct.deleteMany();
  await prisma.documentVehicule.deleteMany();
  await prisma.vehicule.deleteMany();
  await prisma.chauffeur.deleteMany();
  await prisma.proprietaire.deleteMany();
  await prisma.user.deleteMany();
  await prisma.cooperative.deleteMany();
  await prisma.vehicleModel.deleteMany();
  await prisma.transportType.deleteMany();
  await prisma.city.deleteMany();

  const cities = new Map<string, string>();
  for (const [name, code, lat, lng] of CITIES) {
    const c = await prisma.city.create({ data: { name, code, lat, lng } });
    cities.set(code, c.id);
  }

  for (const [cityCode, nom, type, lat, lng] of ARRETS) {
    await prisma.arret.upsert({
      where: { cityId_nom: { cityId: cities.get(cityCode)!, nom } },
      create: { cityId: cities.get(cityCode)!, nom, type, lat, lng },
      update: { type, lat, lng },
    });
  }

  const national = await prisma.transportType.create({ data: { name: "National" } });
  await prisma.transportType.create({ data: { name: "Régional" } });
  const sprinter = await prisma.vehicleModel.create({
    data: { name: "Sprinter 18 places", transportTypeId: national.id, rangees: 5, placesParRangee: [3, 4, 4, 4, 3], avant: "Chauffeur + 2", capacite: 18 },
  });
  const hiace = await prisma.vehicleModel.create({
    data: { name: "Hiace 14 places", transportTypeId: national.id, rangees: 4, placesParRangee: [3, 3, 4, 4], avant: "Chauffeur + 1", capacite: 14 },
  });

  const products = [];
  for (const [dest, , price] of LIGNES) {
    const destName = CITIES.find((c) => c[1] === dest)![0].toUpperCase();
    products.push(
      await prisma.catalogProduct.create({ data: { name: `TANA - ${destName}`, code: `TNR → ${dest}`, price } }),
    );
  }

  const hash = (p: string) => bcrypt.hash(p, 10);
  await prisma.user.create({ data: { username: "admin", passwordHash: await hash("admin1234"), role: "ADMIN", displayName: "Administrateur CPP" } });

  for (const [coopName, username, pwd, nbVeh, prefix] of [
    ["Coop Démo Taxi-Brousse", "coop.demo", "demo1234", 20, "TBA"],
    ["Coop Autre", "coop.autre", "autre1234", 5, "TBB"],
  ] as const) {
    const coop = await prisma.cooperative.create({
      data: { name: coopName, type: "Taxi-brousse", address: "Gare routière d'Antananarivo", phone: "+261 34 00 000 00", email: `${username}@exemple.mg` },
    });
    await prisma.user.create({ data: { username, passwordHash: await hash(pwd), role: "COOPERATIVE", displayName: coopName, cooperativeId: coop.id } });

    const proprio = await prisma.proprietaire.create({
      data: { cooperativeId: coop.id, nom: "RAKOTO Jean", telephone: "+261 33 11 111 11", cin: "101 011 000 001", statut: "APPROUVE" },
    });

    for (let i = 1; i <= nbVeh; i++) {
      const model = i % 3 === 0 ? hiace : sprinter;
      const statut = i === 7 ? "HORS_SERVICE" : i === 12 ? "MAINTENANCE" : "DISPONIBLE";
      await prisma.vehicule.create({
        data: {
          cooperativeId: coop.id,
          numero: `${String(1000 + i)} ${prefix}`,
          modeleId: model.id,
          placeMax: model.capacite,
          typeActivite: "TAXI_BROUSSE", // activité (regroupement du tableau de bord)
          statut,
          proprietaireId: i % 2 ? proprio.id : null,
          imei: `35${String(100000000000 + i)}`,
          documents: {
            create: DOCS.map((type, k) => ({
              type,
              numero: `${type.slice(0, 3)}-${i}`,
              dateDebut: day(-300),
              // quelques documents expirés / bientôt expirés pour la démo
              dateValidite: day(i === 3 && k === 0 ? -5 : i === 5 && k === 3 ? 12 : 200 + i),
            })),
          },
        },
      });
    }

    const prenoms = ["Jean", "Hery", "Fidy", "Tojo", "Rado", "Mamy", "Haja", "Lova", "Solo", "Nirina"];
    for (let i = 0; i < (nbVeh > 10 ? 10 : 3); i++) {
      await prisma.chauffeur.create({
        data: { cooperativeId: coop.id, nom: `RAZAFY ${i + 1}`, prenom: prenoms[i], telephone: `+261 34 22 222 ${String(i).padStart(2, "0")}`, categoriePermis: "D", numeroPermis: `P-${prefix}-${i + 1}` },
      });
    }

    for (const [idx, [dest, km]] of LIGNES.entries()) {
      if (prefix === "TBB" && idx > 2) break;
      const ligne = await prisma.ligne.create({
        data: {
          cooperativeId: coop.id,
          catalogProductId: products[idx].id,
          origineId: cities.get("TNR")!,
          destinationId: cities.get(dest)!,
          distanceKm: km,
          color: COLORS[idx],
        },
      });
      // Modèles d'itinéraire pour les 4 premières lignes de la coopérative démo
      if (prefix === "TBA" && idx < 4) {
        const heures = ["06:00", "07:00", "17:00", "16:00"];
        await prisma.itineraryTemplate.create({
          data: {
            cooperativeId: coop.id,
            ligneId: ligne.id,
            modeleId: sprinter.id,
            heure: heures[idx],
            quotaSemaine: [3, 2, 2, 1][idx],
            quotaWeekend: [2, 1, 0, 0][idx],
            jours: idx === 2 ? ["LUN", "MER", "VEN"] : idx === 3 ? ["MAR", "JEU"] : ["LUN", "MAR", "MER", "JEU", "VEN", "SAM", "DIM"],
          },
        });
      }
    }
  }

  // Planning V2 : un modèle mensuel de démonstration
  const demo = await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" }, include: { lignes: { include: { destination: true } } } });
  const ligneVers = (code: string) => demo.lignes.find((l) => l.destination.code === code)!.id;
  const semaine = ["LUN", "MAR", "MER", "JEU", "VEN"] as const;
  await prisma.planningModel.create({
    data: {
      cooperativeId: demo.id,
      nom: "Plan standard",
      description: "Rythme habituel hors période de fêtes",
      routes: {
        create: [
          {
            ligneId: ligneVers("ATB"),
            vehicleModelId: sprinter.id,
            slots: { create: [...semaine.flatMap((jour) => ["06:00", "09:00", "14:00"].map((heure) => ({ jour, heure }))), ...(["SAM", "DIM"] as const).flatMap((jour) => ["07:00", "15:00"].map((heure) => ({ jour, heure })))] },
          },
          {
            ligneId: ligneVers("FNR"),
            vehicleModelId: sprinter.id,
            slots: { create: [...semaine.map((jour) => ({ jour, heure: "07:00" })), { jour: "VEN", heure: "18:00" }, { jour: "DIM", heure: "17:00" }] },
          },
          {
            ligneId: ligneVers("TMM"),
            vehicleModelId: hiace.id,
            slots: { create: (["LUN", "MER", "VEN"] as const).flatMap((jour) => ["06:30", "17:00"].map((heure) => ({ jour, heure }))) },
          },
        ],
      },
    },
  });

  console.log("Seed terminé.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
