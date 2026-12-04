import { Router, type Request } from "express";
import ExcelJS from "exceljs";
import { findAllParse, type ParseObject } from "../parse.js";
import { ah } from "../util.js";

export const rapportsRouter = Router();
// Toute session authentifiée peut ouvrir le rapport. Le périmètre des données
// reste appliqué dans calculerRapport() : une coopérative ne voit que ses quitus.

type Row = ParseObject & Record<string, any>;
type Rapport = { from: string; to: string; totalVoyageurs: number; totalVehicules: number; series: { mois: string; voyageurs: number; vehicules: number; departs: number }[] };

function dateDepart(value: unknown) {
  const m = String(value ?? "").match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : String(value ?? "").slice(0, 10);
}

function finDuMois(annee: number, mois: number) {
  return new Date(Date.UTC(annee, mois, 0)).toISOString().slice(0, 10);
}

async function calculerRapport(req: Request): Promise<Rapport> {
  const aujourdHui = new Date().toISOString().slice(0, 10);
  const mode = req.query.mode === "range" || req.query.mode === "year" ? req.query.mode : "month";
  const mois = typeof req.query.mois === "string" && /^\d{4}-\d{2}$/.test(req.query.mois) ? req.query.mois : aujourdHui.slice(0, 7);
  const annee = typeof req.query.annee === "string" && /^\d{4}$/.test(req.query.annee) ? Number(req.query.annee) : Number(mois.slice(0, 4));
  const from = mode === "range" && typeof req.query.from === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from) ? req.query.from : mode === "year" ? `${annee}-01-01` : `${mois}-01`;
  const to = mode === "range" && typeof req.query.to === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to) ? req.query.to : mode === "year" ? `${annee}-12-31` : finDuMois(Number(mois.slice(0, 4)), Number(mois.slice(5, 7)));
  const [quitus, cooperatives] = await Promise.all([findAllParse<Row>("CppQuitus"), findAllParse<Row>("CppCooperative")]);
  const scope = { cooperativeId: req.user?.role === "COOPERATIVE" ? req.user.cooperativeId ?? undefined : undefined };
  const limiteCooperative = req.user?.role === "COOPERATIVE";
  let cooperativeName = req.user?.cooperativeName ?? "";
  if (scope.cooperativeId) cooperativeName = String(cooperatives.find((c) => c.objectId === scope.cooperativeId)?.name ?? cooperativeName);
  const lignes = quitus.filter((q) => {
    const date = dateDepart(q.departureDate);
    const qCooperative = q.cooperativeId ?? q.cooperative ?? q.koperativaId;
    const qCooperativePointer = qCooperative && typeof qCooperative === "object" ? qCooperative.objectId : undefined;
    const qCooperativeName = typeof q.koperativa === "string" ? q.koperativa : typeof q.cooperative === "string" ? q.cooperative : "";
    const memeCooperative = !limiteCooperative || qCooperativePointer === scope.cooperativeId || String(qCooperative ?? "") === String(scope.cooperativeId ?? "") || (!!cooperativeName && qCooperativeName.trim().toLowerCase() === cooperativeName.trim().toLowerCase());
    return memeCooperative && date >= from && date <= to;
  });
  const parMois = new Map<string, { voyageurs: number; vehicules: Set<string>; departs: number }>();
  for (const q of lignes) {
    const moisLigne = dateDepart(q.departureDate).slice(0, 7);
    const current = parMois.get(moisLigne) ?? { voyageurs: 0, vehicules: new Set<string>(), departs: 0 };
    current.voyageurs += Number(q.passengerCount ?? q.nbPassagers ?? 0);
    const vehicule = q.vehiculeId ?? q.vehiculeNumero;
    if (vehicule) current.vehicules.add(String(vehicule));
    current.departs++;
    parMois.set(moisLigne, current);
  }
  const series = [...parMois.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([moisLigne, value]) => ({ mois: moisLigne, voyageurs: value.voyageurs, vehicules: value.vehicules.size, departs: value.departs }));
  return { from, to, totalVoyageurs: lignes.reduce((sum, q) => sum + Number(q.passengerCount ?? q.nbPassagers ?? 0), 0), totalVehicules: new Set(lignes.map((q) => String(q.vehiculeId ?? q.vehiculeNumero ?? "")).filter(Boolean)).size, series };
}

// Nouvelle URL dédiée aux coopératives. L'ancienne route est conservée pour
// compatibilité avec les clients déjà déployés.
export const rapportJson = ah(async (req, res) => res.json(await calculerRapport(req)));
rapportsRouter.get("/rapport-cooperative", rapportJson);

export const rapportXlsx = ah(async (req, res) => {
  const rapport = await calculerRapport(req);
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("CppQuitus");
  sheet.addRow(["Rapport CppQuitus", `${rapport.from} au ${rapport.to}`]);
  sheet.addRow([]);
  sheet.addRow(["Période", "Voyageurs", "Véhicules distincts", "Départs"]);
  for (const ligne of rapport.series) sheet.addRow([ligne.mois, ligne.voyageurs, ligne.vehicules, ligne.departs]);
  sheet.addRow([]);
  sheet.addRow(["Total période", rapport.totalVoyageurs, rapport.totalVehicules]);
  sheet.columns = [{ width: 20 }, { width: 16 }, { width: 22 }, { width: 14 }];
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="rapport-cpp-quitus-${rapport.from}-${rapport.to}.xlsx"`);
  await workbook.xlsx.write(res);
  res.end();
});
rapportsRouter.get("/rapport-cooperative.xlsx", rapportXlsx);
