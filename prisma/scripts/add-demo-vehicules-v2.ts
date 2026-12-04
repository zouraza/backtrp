/**
 * Données de démonstration Véhicules V2 pour la Coop Démo (idempotent, ne réinitialise rien).
 * - caractéristiques, équipe (titulaire + aide), versions de documents (reprise des papiers actuels),
 *   recensements, historique de départs passés (4 mois) sur quelques véhicules, journal.
 */
import "dotenv/config";
import { PrismaClient, type DocumentType } from "@prisma/client";

const prisma = new PrismaClient();
const MARQUES = [["Mercedes-Benz", "Sprinter 515 CDI"], ["Toyota", "HiAce"], ["Mercedes-Benz", "Sprinter 313"], ["Hyundai", "H350"]] as const;
const COULEURS = ["Blanc", "Blanc / rouge", "Gris", "Bleu", "Crème"];
const ORIGINES: Record<string, string> = { ASSURANCE: "ARO Assurances", LICENCE: "ATT — Agence de Transport Terrestre", CARTE_GRISE: "Ministère des Transports", VISITE_TECHNIQUE: "Centre de visite technique d'Alarobia" };
const day = (offset: number) => {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return new Date(d.getTime() + offset * 86400000);
};

async function main() {
  const coop = await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } });
  if (await prisma.vehiculeEvent.findFirst({ where: { vehicule: { cooperativeId: coop.id }, type: "DEMO" } })) return console.log("Déjà présent.");

  const vehicules = await prisma.vehicule.findMany({ where: { cooperativeId: coop.id }, orderBy: { numero: "asc" }, include: { documents: true } });
  const chauffeurs = await prisma.chauffeur.findMany({ where: { cooperativeId: coop.id }, orderBy: { nom: "asc" } });
  const lignes = await prisma.ligne.findMany({ where: { cooperativeId: coop.id }, include: { destination: true } });
  const auteurNom = coop.name;

  for (const [i, v] of vehicules.entries()) {
    const [marque, modeleCommercial] = MARQUES[i % MARQUES.length];
    await prisma.vehicule.update({
      where: { id: v.id },
      data: { marque, modeleCommercial, annee: 2012 + (i % 10), couleur: COULEURS[i % COULEURS.length], energie: "Diesel", numeroChassis: `WDB9066${String(330000 + i * 137).padStart(6, "0")}`, kilometrage: 180000 + i * 12750, dateMiseEnService: day(-365 * (3 + (i % 6))) },
    });

    // Équipe : titulaire pour les 10 premiers véhicules, aide pour quelques-uns
    if (i < chauffeurs.length) await prisma.vehiculeEquipe.create({ data: { vehiculeId: v.id, role: "TITULAIRE", chauffeurId: chauffeurs[i].id, depuis: day(-200 + i) } });
    if (i < 3) await prisma.vehiculeEquipe.create({ data: { vehiculeId: v.id, role: "SUPPLEANT", chauffeurId: chauffeurs[(i + 5) % chauffeurs.length].id } });
    if (i % 4 === 0) await prisma.vehiculeEquipe.create({ data: { vehiculeId: v.id, role: "AIDE", nom: `RANDRIA ${i + 1}`, telephone: `+261 32 00 000 ${String(i).padStart(2, "0")}` } });

    // Versions de documents : reprise des papiers actuels (+ une version précédente expirée)
    for (const d of v.documents) {
      let version = 1;
      if (i < 5) {
        await prisma.documentVersion.create({
          data: { vehiculeId: v.id, type: d.type, version: version++, numero: `${d.numero}-A`, origine: ORIGINES[d.type], dateEmission: day(-700), dateDebut: day(-665), dateValidite: day(-300), commentaire: "Version précédente", auteurNom },
        });
      }
      await prisma.documentVersion.create({
        data: { vehiculeId: v.id, type: d.type as DocumentType, version, numero: d.numero, origine: ORIGINES[d.type], dateEmission: d.dateDebut ?? day(-300), dateDebut: d.dateDebut, dateValidite: d.dateValidite, auteurNom },
      });
    }

    // Recensements
    if (i < 8) {
      await prisma.vehiculeRecensement.create({
        data: {
          vehiculeId: v.id,
          date: day(-20 - i),
          lieu: "Gare routière d'Ambodivona",
          kilometrage: 180000 + i * 12750 - 900,
          etatGeneral: i === 6 ? "MAUVAIS" : i % 3 === 0 ? "MOYEN" : "BON",
          controles: [
            { point: "Pneus", ok: i !== 6 },
            { point: "Freins", ok: true },
            { point: "Éclairage", ok: i % 3 !== 0 },
            { point: "Extincteur", ok: true },
            { point: "Trousse de secours", ok: i !== 2 },
            { point: "Ceintures", ok: true },
          ],
          observations: i === 6 ? "Pneu arrière gauche lisse, à remplacer avant tout départ." : null,
          agentNom: "Agent de gare (démo)",
        },
      });
    }

    await prisma.vehiculeEvent.create({ data: { vehiculeId: v.id, type: "DEMO", message: "Fiche V2 initialisée (reprise des papiers existants)", auteurNom } });
  }

  // Historique : départs passés (≈4 mois) pour les 6 premiers véhicules disponibles
  const actifs = vehicules.filter((v) => v.statut === "DISPONIBLE").slice(0, 6);
  for (const [k, v] of actifs.entries()) {
    const ligne = lignes[k % 4];
    for (let off = -120; off < 0; off++) {
      // rythme différent par véhicule : environ 1 jour sur 2 à 1 jour sur 4
      if ((off + k * 7) % (2 + (k % 3)) !== 0) continue;
      const date = day(off);
      const existing = await prisma.planningDeparture.aggregate({ where: { cooperativeId: coop.id, ligneId: ligne.id, date }, _max: { slot: true } });
      await prisma.planningDeparture.create({
        data: { cooperativeId: coop.id, ligneId: ligne.id, date, heure: ["06:00", "07:00", "09:00", "14:00"][k % 4], slot: (existing._max.slot ?? 0) + 1, vehiculeId: v.id, chauffeurId: chauffeurs[k].id, statut: "PARTI" },
      });
    }
  }
  console.log(`Données V2 ajoutées pour ${vehicules.length} véhicules ; historique sur ${actifs.length} véhicules.`);
}

main().finally(() => prisma.$disconnect());
