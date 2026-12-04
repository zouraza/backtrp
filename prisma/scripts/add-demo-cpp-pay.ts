/**
 * Démo « Coopérative V2 + CPP PAY » (idempotent). Passe par l'API pour appliquer les mêmes règles :
 * conditions v1 et commissions (admin), profil, versements, zone Tana + matrice, vente en ligne, publication.
 */
import "dotenv/config";
import request from "supertest";
import { createApp } from "../../src/app.js";
import { prisma } from "../../src/db.js";

const app = createApp();
async function login(username: string, password: string) {
  const agent = request.agent(app);
  const r = await agent.post("/api/auth/login").send({ username, password });
  if (r.status !== 200) throw new Error(`Connexion ${username} impossible`);
  return agent;
}
function ok(r: request.Response, what: string) {
  if (r.status >= 300) throw new Error(`${what} : ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

const CONDITIONS = `1. Objet — Les présentes conditions encadrent la vente en ligne, via CPP PAY et le réseau CPP, des billets des lignes publiées par la coopérative.
2. Tarifs — La coopérative est seule responsable des tarifs publiés (prix enfant, standard, haute saison) et de leur mise à jour.
3. Commissions — Les commissions (guichet, revendeur de gare, coopérative, vente en ligne, réseau CPP) sont fixées par CPP et consultables dans l'espace coopérative.
4. Exécution du transport — La coopérative s'engage à assurer les départs vendus ; en cas d'annulation, le voyageur est remboursé ou reporté.
5. Reversements — Les sommes encaissées en ligne sont reversées selon le modèle de versement de la coopérative, déduction faite des commissions.
6. Données — Les données des voyageurs sont utilisées uniquement pour l'exécution du transport.
(Texte de démonstration, à remplacer par la version validée juridiquement.)`;

async function main() {
  const coop = await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } });
  const admin = await login("admin", "admin1234");
  const demo = await login("coop.demo", "demo1234");

  // Conditions (admin) et catégories de vente
  if (!(await prisma.conditionsVente.count())) ok(await admin.post("/api/coop-v2/conditions").send({ titre: "Conditions de vente en ligne CPP PAY", contenu: CONDITIONS }), "conditions");
  const y = new Date().getFullYear();
  const cats = [
    { nom: "Standard", typePrix: "STANDARD", couleur: "#2563eb", ordre: 1 },
    { nom: "Enfant", typePrix: "ENFANT", couleur: "#16a34a", ordre: 2 },
    { nom: "Haute saison — fêtes de fin d'année", typePrix: "HAUTE_SAISON", couleur: "#dc2626", ordre: 3, dateDebut: `${y}-12-15`, dateFin: `${y + 1}-01-10` },
    { nom: "Haute saison — vacances d'août", typePrix: "HAUTE_SAISON", couleur: "#ea580c", ordre: 4, dateDebut: `${y + 1}-07-25`, dateFin: `${y + 1}-08-31` },
  ];
  for (const c of cats) if (!(await prisma.categorieVente.findUnique({ where: { nom: c.nom } }))) ok(await admin.post("/api/pay/categories").send(c), `catégorie ${c.nom}`);

  // Commissions (super admin)
  ok(
    await admin.put(`/api/coop-v2/commissions?cooperativeId=${coop.id}`).send({
      commissions: [
        { type: "GUICHET", mode: "POURCENTAGE", valeur: 3 },
        { type: "REVENDEUR_GARE", mode: "MONTANT_FIXE", valeur: 500 },
        { type: "COOPERATIVE", mode: "POURCENTAGE", valeur: 5 },
        { type: "EN_LIGNE", mode: "POURCENTAGE", valeur: 4 },
        { type: "RESEAU_CPP", mode: "POURCENTAGE", valeur: 2 },
      ],
    }),
    "commissions",
  );

  // Profil et modèles de versement (coopérative)
  ok(
    await demo.put("/api/coop-v2/profil").send({
      sigle: "CDTB", nif: "4000123456", stat: "49231 11 2015 0 00123", numeroAgrement: "ATT/AGR/2015/0457", dateCreation: "2015-03-12",
      responsableNom: "RAKOTOMALALA Hery", responsableTelephone: "+261 34 05 000 00", siteWeb: "https://exemple.mg",
      description: "Coopérative de démonstration : lignes nationales RN7, taxi-be urbain et navettes du personnel à Antananarivo.",
      typesLignes: ["TAXI_BROUSSE", "TAXI_BE", "BUS_PERSONNEL"],
    }),
    "profil",
  );
  if (!(await prisma.modeleVersement.count({ where: { cooperativeId: coop.id } }))) {
    for (const v of [
      { nom: "Propriétaires — MVola hebdomadaire", beneficiaire: "PROPRIETAIRE", mode: "MOBILE_MONEY", operateur: "MVola", frequence: "HEBDOMADAIRE", jour: 1, delaiJours: 0, minimum: 50000, parDefaut: true },
      { nom: "Chauffeurs — espèces par départ", beneficiaire: "CHAUFFEUR", mode: "ESPECES", frequence: "PAR_DEPART", parDefaut: true },
      { nom: "Coopérative — virement mensuel", beneficiaire: "COOPERATIVE", mode: "VIREMENT", operateur: "BNI Madagascar", frequence: "MENSUEL", jour: 5, delaiJours: 2, parDefaut: true },
    ])
      ok(await demo.post("/api/coop-v2/versements").send(v), `versement ${v.nom}`);
  }

  // Vente en ligne : acceptation des conditions
  const cond = await prisma.conditionsVente.findFirstOrThrow({ orderBy: { version: "desc" } });
  ok(await demo.post("/api/coop-v2/vente-en-ligne").send({ activer: true, accepte: true, version: cond.version }), "vente en ligne");

  // Ligne TB-TNR-FNR : zone Z0 Antananarivo + matrice
  const lignes = ok(await demo.get("/api/reseau/lignes"), "lignes") as { id: string; code: string; zones: { id: string; nom: string; couleur: string | null; tarifStandard: number; tarifMin: number; tarifMax: number }[]; aller: { arretId: string; distanceKm: number | null; tempsMinutes: number | null; zoneNom: string | null }[]; retour: typeof lignesAller; [k: string]: unknown }[];
  type P = { arretId: string; distanceKm: number | null; tempsMinutes: number | null; zoneNom: string | null };
  const lignesAller: P[] = [];
  const tb = lignes.find((l) => l.code === "TB-TNR-FNR")!;
  if (!tb.zones.some((z) => z.nom.startsWith("Z0")) || !tb.retour[0].zoneNom) {
    const tana = (p: P[], idx: number) =>
      p.map((x, i) => (i === idx ? { ...x, zoneNom: "Z0 Antananarivo" } : i === 0 && !x.zoneNom ? { ...x, zoneNom: "Z4 Fianarantsoa" } : x));
    const z0 = tb.zones.some((z) => z.nom.startsWith("Z0")) ? [] : [{ nom: "Z0 Antananarivo", couleur: "#4b5563", tarifStandard: 0, tarifMin: 0, tarifMax: 0 }];
    const body = {
      ...tb,
      villeDepartId: (tb.villeDepart as { id: string }).id,
      villeArriveeId: (tb.villeArrivee as { id: string }).id,
      zones: [...z0, ...tb.zones.map(({ id, nom, couleur, tarifStandard, tarifMin, tarifMax }) => ({ id, nom, couleur, tarifStandard, tarifMin, tarifMax }))],
      aller: tana(tb.aller.map(({ arretId, distanceKm, tempsMinutes, zoneNom }) => ({ arretId, distanceKm, tempsMinutes, zoneNom })), 0),
      retour: tana(tb.retour.map(({ arretId, distanceKm, tempsMinutes, zoneNom }) => ({ arretId, distanceKm, tempsMinutes, zoneNom })), tb.retour.length - 1),
    };
    ok(await demo.put(`/api/reseau/lignes/${tb.id}`).send(body), "zone Z0");
  }
  const tb2 = ok(await demo.get(`/api/reseau/lignes/${tb.id}`), "ligne") as { zones: { id: string; nom: string; ordre: number }[] };
  // Prix standard selon l'écart de zones (aller et retour symétriques), enfant -40 %, haute saison +25 %
  const STD = [0, 8000, 20000, 30000, 45000]; // depuis Z0
  const cellules = [];
  for (const zd of tb2.zones)
    for (const za of tb2.zones) {
      const ecart = Math.abs(za.ordre - zd.ordre);
      if (ecart === 0) continue;
      const a = Math.min(zd.ordre, za.ordre) - 1;
      const b = Math.max(zd.ordre, za.ordre) - 1;
      const std = Math.max(5000, STD[b] - STD[a]);
      cellules.push({ zoneDepartId: zd.id, zoneArriveeId: za.id, prixStandard: std, prixEnfant: Math.round((std * 0.6) / 500) * 500, prixHauteSaison: Math.round((std * 1.25) / 500) * 500 });
    }
  ok(await demo.put(`/api/reseau/lignes/${tb.id}/matrice`).send({ cellules }), "matrice TB");

  // Taxi-be : une seule zone → trajet intra-zone
  const tbe = lignes.find((l) => l.code === "TBE-119")!;
  ok(await demo.put(`/api/reseau/lignes/${tbe.id}/matrice`).send({ cellules: [{ zoneDepartId: tbe.zones[0].id, zoneArriveeId: tbe.zones[0].id, prixEnfant: 400, prixStandard: 600, prixHauteSaison: 800 }] }), "matrice TBE");

  for (const l of [tb, tbe]) {
    ok(await demo.post(`/api/reseau/lignes/${l.id}/vente-en-ligne`).send({ active: true }), `activation ${l.code}`);
    const r = ok(await demo.post(`/api/reseau/lignes/${l.id}/publier`).send({}), `publication ${l.code}`);
    console.log(`${l.code} : ${r.publies} produits publiés${r.ignores.length ? `, ${r.ignores.length} ignorés` : ""}`);
  }
  console.log("Démo CPP PAY prête.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
