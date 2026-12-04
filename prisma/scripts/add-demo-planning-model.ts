/** Ajoute le modèle de planning V2 de démonstration sans réinitialiser la base (idempotent). */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const semaine = ["LUN", "MAR", "MER", "JEU", "VEN"] as const;

async function main() {
  const demo = await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" }, include: { lignes: { include: { destination: true } } } });
  if (await prisma.planningModel.findFirst({ where: { cooperativeId: demo.id, nom: "Plan standard" } })) return console.log("Déjà présent.");
  const sprinter = await prisma.vehicleModel.findUniqueOrThrow({ where: { name: "Sprinter 18 places" } });
  const hiace = await prisma.vehicleModel.findUniqueOrThrow({ where: { name: "Hiace 14 places" } });
  const ligneVers = (code: string) => demo.lignes.find((l) => l.destination.code === code)!.id;
  await prisma.planningModel.create({
    data: {
      cooperativeId: demo.id,
      nom: "Plan standard",
      description: "Rythme habituel hors période de fêtes",
      routes: {
        create: [
          { ligneId: ligneVers("ATB"), vehicleModelId: sprinter.id, slots: { create: [...semaine.flatMap((jour) => ["06:00", "09:00", "14:00"].map((heure) => ({ jour, heure }))), ...(["SAM", "DIM"] as const).flatMap((jour) => ["07:00", "15:00"].map((heure) => ({ jour, heure })))] } },
          { ligneId: ligneVers("FNR"), vehicleModelId: sprinter.id, slots: { create: [...semaine.map((jour) => ({ jour, heure: "07:00" })), { jour: "VEN", heure: "18:00" }, { jour: "DIM", heure: "17:00" }] } },
          { ligneId: ligneVers("TMM"), vehicleModelId: hiace.id, slots: { create: (["LUN", "MER", "VEN"] as const).flatMap((jour) => ["06:30", "17:00"].map((heure) => ({ jour, heure }))) } },
        ],
      },
    },
  });
  console.log("Modèle « Plan standard » créé.");
}
main().finally(() => prisma.$disconnect());
