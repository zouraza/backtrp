/**
 * Tiers de démonstration de l'API de réservation (idempotent) — passe par l'API :
 *  - « Voyage Facile » (site web, Coop Démo, payant : forfait + réservation + commission),
 *  - « Agence Tsara Dia » (agence, toutes coopératives, à la réservation),
 *  - « Appli Mada Brousse » (application mobile, gratuite, quota journalier).
 * Appels réels (villes, trajets, disponibilités, 2 réservations), historique d'appels synthétique sur 45 jours
 * et facture du mois précédent pour Voyage Facile. Tous les noms sont fictifs.
 * À lancer après add-demo-reservations.ts : npx tsx prisma/scripts/add-demo-api-tiers.ts
 */
import "dotenv/config";
import request from "supertest";
import { createApp } from "../../src/app.js";
import { prisma } from "../../src/db.js";

const app = createApp();
function ok(r: request.Response, what: string) {
  if (r.status >= 300) throw new Error(`${what} : ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

const ROUTES: [string, string, number][] = [
  ["GET", "/disponibilites", 60],
  ["GET", "/departs/:id/plan", 18],
  ["GET", "/villes", 6],
  ["GET", "/trajets", 6],
  ["POST", "/reservations", 3],
  ["GET", "/reservations/:numero", 5],
  ["POST", "/reservations/:numero/paiement", 2],
];

async function main() {
  const admin = request.agent(app);
  ok(await admin.post("/api/auth/login").send({ username: "admin", password: "admin1234" }), "connexion admin");
  const demo = await prisma.cooperative.findUniqueOrThrow({ where: { name: "Coop Démo Taxi-Brousse" } });

  const TIERS = [
    { nom: "Voyage Facile", type: "SITE_WEB", contactNom: "Service partenaires", contactEmail: "partenaires@voyage-facile.test", siteUrl: "https://voyage-facile.test", cooperativeIds: [demo.id], forfaitMensuel: 50000, appelsInclus: 5000, prixMilleAppels: 500, prixReservation: 1000, commissionPct: 2, modesPaiement: ["MOBILE_MONEY", "PAIEMENT_DIFFERE"], notes: "Tiers de démonstration (nom fictif).", volume: 140 },
    { nom: "Agence Tsara Dia", type: "AGENCE_VOYAGE", contactNom: "Responsable billetterie", contactEmail: "billetterie@tsaradia.test", cooperativeIds: [], prixReservation: 1500, limiteMinute: 60, notes: "Tiers de démonstration (nom fictif).", volume: 45 },
    { nom: "Appli Mada Brousse", type: "APPLICATION_MOBILE", contactEmail: "dev@madabrousse.test", cooperativeIds: [], quotaJour: 5000, notes: "Application gratuite en phase pilote (nom fictif).", volume: 220 },
  ] as const;

  const cles = new Map<string, string>();
  for (const { volume: _v, ...t } of TIERS) {
    const ex = await prisma.apiClient.findUnique({ where: { nom: t.nom } });
    if (ex) continue;
    const r = ok(await admin.post("/api/admin/api-clients").send(t), `tiers ${t.nom}`);
    cles.set(t.nom, r.cle);
  }

  // Appels réels et réservations de Voyage Facile (nouvelle clé si le tiers existait sans réservation)
  const vfId = (await prisma.apiClient.findUniqueOrThrow({ where: { nom: "Voyage Facile" } })).id;
  let vf = cles.get("Voyage Facile");
  if (!vf && !(await prisma.reservation.count({ where: { apiClientId: vfId } }))) vf = ok(await admin.post(`/api/admin/api-clients/${vfId}/regenerer`), "nouvelle clé").cle;
  if (vf) {
    const get = (p: string) => request(app).get(`/api/public/v1${p}`).set("X-API-Key", vf);
    await get("/moi");
    await get("/villes");
    await get("/trajets?depart=TNR");
    const deps = await prisma.planningDeparture.findMany({
      where: { cooperativeId: demo.id, statut: { in: ["PREVU", "AFFECTE"] }, date: { gte: new Date(Date.now() + 2 * 86400000) }, ligne: { destination: { name: "Fianarantsoa" } } },
      include: { _count: { select: { places: true } } },
      orderBy: { date: "asc" },
    });
    const libres = deps.filter((d) => d._count.places === 0).slice(0, 2);
    for (const [i, d] of libres.entries()) {
      await get(`/disponibilites?depart=TNR&arrivee=WFI&date=${d.date.toISOString().slice(0, 10)}`);
      await get(`/departs/${d.id}/plan`);
      const r = await request(app)
        .post("/api/public/v1/reservations")
        .set("X-API-Key", vf)
        .send({ departureId: d.id, client: { nom: `Client démo Voyage Facile ${i + 1}`, telephone: `+261 34 11 222 0${i}` }, passagers: [{ siege: 5 + i, nom: `Client démo Voyage Facile ${i + 1}` }], modeReglement: "MOBILE_MONEY" });
      if (r.status === 201 && i === 0) await request(app).post(`/api/public/v1/reservations/${r.body.numero}/paiement`).set("X-API-Key", vf).send({ reference: "MVOLA-DEMO-0001" });
    }
  }

  // Historique synthétique (45 jours), une seule fois par tiers
  for (const t of TIERS) {
    const c = await prisma.apiClient.findUniqueOrThrow({ where: { nom: t.nom } });
    if (await prisma.apiAppel.count({ where: { clientId: c.id, ip: "198.51.100.20" } })) continue;
    const lignes: { clientId: string; date: Date; methode: string; route: string; statut: number; dureeMs: number; ip: string; erreur: string | null }[] = [];
    for (let j = 45; j >= 1; j--) {
      const jour = Date.now() - j * 86400000;
      const n = Math.round(t.volume * (0.6 + Math.random() * 0.8) * (new Date(jour).getUTCDay() === 5 ? 1.6 : 1));
      for (let k = 0; k < n; k++) {
        let x = Math.random() * 100;
        const [methode, route] = ROUTES.find(([, , w]) => (x -= w) < 0) ?? ROUTES[0];
        const e = Math.random();
        const statut = e < 0.03 ? 400 : e < 0.045 ? 404 : e < 0.055 ? (methode === "POST" ? 409 : 429) : route === "/reservations" ? 201 : 200;
        const erreur = statut === 400 ? "Date au format AAAA-MM-JJ." : statut === 404 ? "Départ introuvable ou sans véhicule ni modèle de véhicule prévu." : statut === 409 ? "Siège déjà réservé." : statut === 429 ? "Limite de 60 appels par minute atteinte : réessayez dans une minute." : null;
        lignes.push({ clientId: c.id, date: new Date(jour + Math.floor(Math.random() * 86400000 * 0.9)), methode, route, statut, dureeMs: Math.round(20 + Math.random() * (route === "/reservations" ? 260 : 120)), ip: "198.51.100.20", erreur });
      }
    }
    for (let i = 0; i < lignes.length; i += 2000) await prisma.apiAppel.createMany({ data: lignes.slice(i, i + 2000) });
    await prisma.apiClient.update({ where: { id: c.id }, data: { appels: { increment: lignes.length }, dernierAppel: new Date() } });
  }

  // Facture du mois précédent (Voyage Facile)
  const d = new Date();
  const prec = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
  const vfc = await prisma.apiClient.findUniqueOrThrow({ where: { nom: "Voyage Facile" } });
  if (!(await prisma.factureApi.findFirst({ where: { clientId: vfc.id, periode: prec } }))) ok(await admin.post("/api/admin/api/factures").send({ clientId: vfc.id, mois: prec }), "facture");

  console.log(`Tiers de l'API prêts : ${TIERS.map((t) => t.nom).join(", ")}${cles.size ? " (clés générées, non affichées : utilisez « Nouvelle clé » dans la fiche pour en obtenir une)" : ""}.`);
}

main().finally(() => prisma.$disconnect());
