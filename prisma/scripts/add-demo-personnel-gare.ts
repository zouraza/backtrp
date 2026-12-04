/**
 * Personnel de la gare d'Amoronankona (idempotent, données fictives) :
 *  - équipes : 4 agents de parking, 9 caissiers, 3 agents comptables, 4 logistique, 10 ménage,
 *    15 sécurité civile, 12 agents de flux sur quai, 5 cadres opérationnels ; fiche salarié (matricule, contrat…) ;
 *  - pièces jointes attendues du personnel (CIN, contrat de travail, certificat médical, casier judiciaire) ;
 *  - carte CPP EPASS émise pour chaque personne (badgeage, présentation chez les partenaires) ;
 *  - un modèle d'équipe par équipe, gare ouverte de 4 h à 20 h (sécurité jusqu'à minuit), avec le besoin
 *    en personnes par heure : pointes de 7 h à 8 h (premiers départs) et de 14 h à 17 h (après-midi).
 * À lancer après add-demo-equipes.ts : npx tsx prisma/scripts/add-demo-personnel-gare.ts
 */
import "dotenv/config";
import type { Jour, Prisma } from "@prisma/client";
import { prisma } from "../../src/db.js";
import { emettrePersonnel } from "../../src/routes/membres.js";

const PRENOMS = ["Andry", "Hery", "Fanja", "Tiana", "Lova", "Mamy", "Haja", "Nirina", "Voahirana", "Rado", "Tahina", "Mialy", "Feno", "Zo", "Onja", "Fetra", "Njaka", "Hanitra", "Toky", "Sitraka", "Naina", "Volana", "Rija", "Soa", "Tsiry", "Bodo", "Liva", "Aina", "Fitia", "Miora"];
const NOMS = ["RAKOTO", "RABE", "RANDRIA", "RAZAFY", "RASOLO", "RAHARISON", "ANDRIAMANANA", "RAKOTONIRINA", "RANAIVO", "RAZAKA", "RAFANOMEZANA", "RATSIMBA", "RANDRIAMAMPIANINA", "RAMANANTSOA", "RABEMANANJARA", "RAJAONARISON", "RAVELOSON", "RAKOTOARISOA", "ANDRIANJAFY", "RASOAMANANA"];

const TOUS: Jour[] = ["LUN", "MAR", "MER", "JEU", "VEN", "SAM", "DIM"];
const OUVRES: Jour[] = ["LUN", "MAR", "MER", "JEU", "VEN"];
type C = { jours: Jour[]; debut: string; fin: string; tache: string; effectif: number };
/** Besoin par heure : valeur de base de 4 h à 20 h, pointes 7 h-8 h et 14 h-17 h, puis valeurs propres. */
const besoins = (base: number, pointeMatin: number, pointeAprem: number, autres: Record<number, number> = {}) => {
  const b: Record<number, number> = {};
  for (let h = 4; h <= 19; h++) b[h] = base;
  b[7] = pointeMatin; b[8] = Math.max(base, pointeMatin - 1);
  for (const h of [14, 15, 16]) b[h] = pointeAprem;
  Object.assign(b, autres);
  return Object.entries(b).filter(([, n]) => n > 0).map(([h, n]) => ({ heure: Number(h), effectif: n }));
};

const EQUIPES: { equipe: string; fonction: string; nombre: number; couleur: string; contrat?: string; fonctions?: string[]; creneaux: C[]; besoins: { heure: number; effectif: number }[] }[] = [
  { equipe: "Agents de flux sur quai", fonction: "Agent de flux sur quai", nombre: 12, couleur: "#2563eb",
    creneaux: [{ jours: TOUS, debut: "04:00", fin: "12:00", tache: "Flux voyageurs et quais — matin", effectif: 4 }, { jours: TOUS, debut: "12:00", fin: "20:00", tache: "Flux voyageurs et quais — après-midi", effectif: 4 }, { jours: TOUS, debut: "06:30", fin: "09:30", tache: "Renfort premiers départs", effectif: 3 }, { jours: TOUS, debut: "13:30", fin: "17:30", tache: "Renfort départs de l'après-midi", effectif: 2 }],
    besoins: besoins(4, 8, 7, { 6: 6, 17: 5, 20: 2 }) },
  { equipe: "Caisse", fonction: "Caissier", nombre: 9, couleur: "#059669",
    creneaux: [{ jours: TOUS, debut: "04:00", fin: "12:00", tache: "Caisse — matin", effectif: 3 }, { jours: TOUS, debut: "12:00", fin: "20:00", tache: "Caisse — après-midi", effectif: 3 }, { jours: TOUS, debut: "06:30", fin: "09:00", tache: "Renfort réservations du matin", effectif: 2 }],
    besoins: besoins(3, 5, 5) },
  { equipe: "Sécurité civile", fonction: "Agent de sécurité civile", nombre: 15, couleur: "#dc2626",
    creneaux: [{ jours: TOUS, debut: "04:00", fin: "12:00", tache: "Sécurité — matin", effectif: 5 }, { jours: TOUS, debut: "12:00", fin: "20:00", tache: "Sécurité — après-midi", effectif: 5 }, { jours: TOUS, debut: "20:00", fin: "23:59", tache: "Sécurité — soirée et fermeture", effectif: 3 }],
    besoins: besoins(5, 6, 6, { 20: 3, 21: 3, 22: 3, 23: 3 }) },
  { equipe: "Agents de parking", fonction: "Agent de parking", nombre: 4, couleur: "#d97706",
    creneaux: [{ jours: TOUS, debut: "04:00", fin: "12:00", tache: "Parking — matin", effectif: 2 }, { jours: TOUS, debut: "12:00", fin: "20:00", tache: "Parking — après-midi", effectif: 2 }],
    besoins: besoins(2, 3, 3) },
  { equipe: "Ménage", fonction: "Agent d'entretien", nombre: 10, couleur: "#7c3aed",
    creneaux: [{ jours: TOUS, debut: "04:00", fin: "08:00", tache: "Nettoyage avant les premiers départs", effectif: 4 }, { jours: TOUS, debut: "08:00", fin: "14:00", tache: "Entretien des quais et sanitaires", effectif: 3 }, { jours: TOUS, debut: "14:00", fin: "20:00", tache: "Entretien et fermeture", effectif: 3 }],
    besoins: besoins(3, 3, 3, { 4: 4, 5: 4, 6: 4 }) },
  { equipe: "Logistique", fonction: "Agent logistique", nombre: 4, couleur: "#0891b2",
    creneaux: [{ jours: TOUS, debut: "06:00", fin: "14:00", tache: "Logistique — matin", effectif: 2 }, { jours: TOUS, debut: "12:00", fin: "20:00", tache: "Logistique — après-midi", effectif: 2 }],
    besoins: besoins(0, 2, 2, { 6: 1, 9: 1, 10: 1, 11: 1, 12: 2, 13: 2, 17: 1, 18: 1, 19: 1 }) },
  { equipe: "Comptabilité", fonction: "Agent comptable", nombre: 3, couleur: "#4b5563",
    creneaux: [{ jours: OUVRES, debut: "08:00", fin: "17:00", tache: "Comptabilité et rapprochement des caisses", effectif: 3 }],
    besoins: [8, 9, 10, 11, 12, 13, 14, 15, 16].map((heure) => ({ heure, effectif: 2 })) },
  { equipe: "Cadre opérationnel", fonction: "Cadre opérationnel", nombre: 5, couleur: "#111827",
    fonctions: ["Chef de gare", "Responsable d'exploitation", "Responsable sécurité", "Responsable administratif et financier", "Superviseur de quai"],
    creneaux: [{ jours: TOUS, debut: "04:00", fin: "12:00", tache: "Permanence d'exploitation — matin", effectif: 1 }, { jours: TOUS, debut: "12:00", fin: "20:00", tache: "Permanence d'exploitation — après-midi", effectif: 1 }, { jours: OUVRES, debut: "08:00", fin: "17:00", tache: "Direction et encadrement", effectif: 2 }],
    besoins: besoins(1, 2, 2) },
];

const PIECES = [
  { code: "CIN_PERSONNEL", libelle: "Carte d'identité (personnel)", obligatoire: true, dureeValiditeMois: null },
  { code: "CONTRAT_PERSONNEL", libelle: "Contrat de travail", obligatoire: true, dureeValiditeMois: null },
  { code: "CERTIFICAT_MEDICAL_PERSONNEL", libelle: "Certificat médical d'aptitude", obligatoire: false, dureeValiditeMois: 12 },
  { code: "CASIER_PERSONNEL", libelle: "Extrait de casier judiciaire", obligatoire: false, dureeValiditeMois: 3 },
];

async function main() {
  const gare = await prisma.organisation.findUniqueOrThrow({ where: { nom: "Gare routière d'Amoronankona" } });
  for (const p of PIECES) {
    if (!(await prisma.typeDocument.findUnique({ where: { code: p.code } }))) await prisma.typeDocument.create({ data: { ...p, cible: "PERSONNEL", typesOrganisation: [] } });
  }

  // Personnel existant de la gare : rangé dans son équipe
  await prisma.personnel.updateMany({ where: { organisationId: gare.id, fonction: "Agent de quai", equipe: null }, data: { equipe: "Agents de flux sur quai", fonction: "Agent de flux sur quai" } });
  await prisma.personnel.updateMany({ where: { organisationId: gare.id, fonction: "Agent de sécurité", equipe: null }, data: { equipe: "Sécurité civile", fonction: "Agent de sécurité civile" } });

  let rang = await prisma.personnel.count({ where: { organisationId: gare.id } });
  let crees = 0;
  for (const e of EQUIPES) {
    const presents = await prisma.personnel.count({ where: { organisationId: gare.id, equipe: e.equipe } });
    for (let i = presents; i < e.nombre; i++) {
      rang++;
      const prenom = PRENOMS[(rang * 7) % PRENOMS.length];
      const nom = NOMS[(rang * 11) % NOMS.length];
      await prisma.personnel.create({
        data: {
          organisationId: gare.id, equipe: e.equipe, fonction: e.fonctions?.[i] ?? e.fonction, nom, prenom,
          matricule: `GRV-${String(rang).padStart(3, "0")}`, telephone: `034 ${String(10 + (rang % 89)).padStart(2, "0")} ${String(100 + rang * 7).slice(-3)} ${String(10 + (rang * 13) % 89).padStart(2, "0")}`,
          typeContrat: e.equipe === "Ménage" && i % 3 === 2 ? "CDD" : "CDI", dateEntree: new Date(Date.UTC(2018 + (rang % 8), rang % 12, 1 + (rang % 27))),
        },
      });
      crees++;
    }
  }
  // matricules des personnes créées avant
  for (const p of await prisma.personnel.findMany({ where: { organisationId: gare.id, matricule: null }, orderBy: { createdAt: "asc" } })) {
    rang++;
    await prisma.personnel.update({ where: { id: p.id }, data: { matricule: `GRV-${String(rang).padStart(3, "0")}`, typeContrat: p.typeContrat ?? "CDI" } });
  }

  // Cartes CPP EPASS
  let cartes = 0;
  for (const p of await prisma.personnel.findMany({ where: { organisationId: gare.id, actif: true } })) {
    if (await prisma.carteEpass.findFirst({ where: { titulaireType: "PERSONNEL", titulaireId: p.id, statut: { in: ["ACTIVE", "SUSPENDUE"] } } })) continue;
    await emettrePersonnel(p.id);
    cartes++;
  }

  // Modèles d'équipe avec besoins par heure (l'ancien modèle « Quai des départs » est remplacé par celui des agents de flux)
  await prisma.modeleEquipe.updateMany({ where: { organisationId: gare.id, nom: "Quai des départs" }, data: { actif: false, description: "Remplacé par le modèle « Agents de flux sur quai »." } });
  let modeles = 0;
  for (const e of EQUIPES) {
    const membres = (await prisma.personnel.findMany({ where: { organisationId: gare.id, equipe: e.equipe }, select: { id: true } })).map((p) => ({ type: "PERSONNEL", id: p.id }));
    const data = { couleur: e.couleur, description: `Équipe ${e.equipe.toLowerCase()} : ${e.nombre} personnes. Gare ouverte de 4 h à 20 h.`, membres, creneaux: e.creneaux as unknown as Prisma.InputJsonValue, besoins: e.besoins, actif: true };
    const ex = await prisma.modeleEquipe.findFirst({ where: { organisationId: gare.id, nom: e.equipe } });
    if (ex) await prisma.modeleEquipe.update({ where: { id: ex.id }, data });
    else { await prisma.modeleEquipe.create({ data: { ...data, organisationId: gare.id, nom: e.equipe } }); modeles++; }
  }
  const total = await prisma.personnel.count({ where: { organisationId: gare.id } });
  console.log(`Personnel de la gare : ${total} (${crees} créés) ; cartes émises : ${cartes} ; modèles d'équipe créés : ${modeles}.`);
}

main().then(() => prisma.$disconnect()).catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
