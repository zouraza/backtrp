import { Router } from "express";
import { z } from "zod";
import { createParse, findAllParse, updateParse } from "../parse.js";
import { HttpError, requireRole } from "../auth.js";
import { ah } from "../util.js";
import { persistAdelyaCredit, showAdelyaCredit } from "../adelya.js";
import { sendCoreSms } from "../coreSms.js";
export const smsRouter = Router();
// Lecture du crédit SMS réservé à la coopérative connectée. Cette route est
// déclarée avant le middleware ADMIN : elle ne permet aucune modification.
smsRouter.get("/sms/credit", requireRole("COOPERATIVE"), ah(async (req, res) => {
    const cooperativeId = req.user?.cooperativeId;
    if (!cooperativeId)
        throw new HttpError(403, "Coopérative introuvable dans la session.");
    const credit = (await findAllParse("CppSmsCredit", { cooperativeId }))[0] ?? null;
    const idAdelya = typeof credit?.idAdelya === "string" ? credit.idAdelya : null;
    let nbCredit = Number(credit?.solde ?? credit?.credits ?? 0);
    if (idAdelya) {
        // Adelya est la source de vérité : le solde Parse est resynchronisé à
        // chaque consultation à partir du FidelityMember.nbCredit.
        const adelya = await showAdelyaCredit(idAdelya);
        nbCredit = adelya.credit;
        if (credit)
            await updateParse(CREDIT_CLASS, credit.objectId, { solde: nbCredit, nbCredit });
    }
    res.json({
        cooperativeId,
        idAdelya,
        nbCredit,
        solde: nbCredit,
        adherente: Boolean(credit),
    });
}));
smsRouter.use(requireRole("ADMIN"));
const CREDIT_CLASS = "CppSmsCredit";
const CAMPAIGN_CLASS = "CppSmsCampagne";
const creditsSchema = z.object({ cooperativeId: z.string().min(1), credits: z.coerce.number().int().min(1).max(10_000_000), idAdelya: z.string().trim().max(120).nullable().optional() });
const campagneSchema = z.object({ cooperativeId: z.string().min(1), nom: z.string().trim().min(2).max(120), message: z.string().trim().min(1).max(320), destinataires: z.array(z.string().trim().min(8).max(30)).min(1).max(100_000) });
async function creditFor(cooperativeId) { return (await findAllParse(CREDIT_CLASS, { cooperativeId }))[0] ?? null; }
smsRouter.get("/admin/sms/cooperatives", ah(async (_req, res) => {
    const [coops, credits, campagnes] = await Promise.all([findAllParse("CppCooperative"), findAllParse(CREDIT_CLASS), findAllParse(CAMPAIGN_CLASS)]);
    const creditByCoop = new Map(credits.map((c) => [c.cooperativeId, Number(c.solde ?? c.credits ?? 0)]));
    const countByCoop = new Map();
    for (const c of campagnes)
        countByCoop.set(c.cooperativeId, (countByCoop.get(c.cooperativeId) ?? 0) + 1);
    res.json(coops.sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? ""))).map((c) => {
        // L'identifiant utilisé par le formulaire doit provenir uniquement de
        // CppSmsCredit, avec la relation Parse cooperativeId = objectId Parse.
        const credit = credits.find((x) => String(x.cooperativeId ?? "") === String(c.objectId));
        return { id: c.objectId, name: c.name, idAdelya: typeof credit?.idAdelya === "string" ? credit.idAdelya : null, solde: creditByCoop.get(c.objectId) ?? 0, campagnes: countByCoop.get(c.objectId) ?? 0 };
    }));
}));
smsRouter.post("/admin/sms/credits", ah(async (req, res) => {
    const body = creditsSchema.parse(req.body);
    if (!(await findAllParse("CppCooperative", { objectId: body.cooperativeId }))[0])
        throw new HttpError(404, "Coopérative introuvable.");
    const cooperative = (await findAllParse("CppCooperative", { objectId: body.cooperativeId }))[0];
    if (!cooperative)
        throw new HttpError(404, "Cooperative introuvable.");
    const current = await creditFor(body.cooperativeId);
    const solde = Number(current?.solde ?? current?.credits ?? 0) + body.credits;
    const idAdelya = body.idAdelya ?? (typeof cooperative.idAdelya === "string" ? cooperative.idAdelya : null);
    if (!idAdelya)
        throw new HttpError(400, "L'identifiant Adelya de la coopérative est obligatoire.");
    await persistAdelyaCredit(idAdelya, body.credits);
    const creditData = { solde, idAdelya };
    const credit = current ? await updateParse(CREDIT_CLASS, current.objectId, creditData) : await createParse(CREDIT_CLASS, { cooperativeId: body.cooperativeId, ...creditData });
    res.status(201).json({ success: true, message: "Crédit ajouté avec succès dans Adelya et Parse.", credit });
}));
smsRouter.get("/admin/sms/campagnes", ah(async (_req, res) => {
    const [campagnes, coops] = await Promise.all([findAllParse(CAMPAIGN_CLASS), findAllParse("CppCooperative")]);
    const names = new Map(coops.map((c) => [c.objectId, c.name]));
    res.json(campagnes.sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? ""))).slice(0, 200).map((c) => ({ ...c, cooperative: names.get(c.cooperativeId) ?? c.cooperativeId })));
}));
smsRouter.post("/admin/sms/campagnes", ah(async (req, res) => {
    const body = campagneSchema.parse(req.body);
    const destinataires = [...new Set(body.destinataires.map((x) => x.replace(/[.()-]/g, "").replace(/\s+/g, "")))];
    if (!(await findAllParse("CppCooperative", { objectId: body.cooperativeId }))[0])
        throw new HttpError(404, "Coopérative introuvable.");
    const current = await creditFor(body.cooperativeId);
    const solde = Number(current?.solde ?? current?.credits ?? 0);
    if (solde < destinataires.length)
        throw new HttpError(409, `Crédit SMS insuffisant : ${destinataires.length} nécessaire(s), ${solde} disponible(s).`);
    const idAdelya = typeof current?.idAdelya === "string" ? current.idAdelya : null;
    if (!idAdelya)
        throw new HttpError(409, "Identifiant Adelya absent dans CppSmsCredit.");
    const adelya = await showAdelyaCredit(idAdelya);
    if (adelya.credit < destinataires.length)
        throw new HttpError(409, `Crédit Adelya insuffisant : ${destinataires.length} nécessaire(s), ${adelya.credit} disponible(s).`);
    const coreResponses = await Promise.all(destinataires.map(async (to) => ({ to, response: await sendCoreSms(to, body.message) })));
    const campagne = await createParse(CAMPAIGN_CLASS, { cooperativeId: body.cooperativeId, nom: body.nom, message: body.message, destinataires, nombreDestinataires: destinataires.length, creditsUtilises: destinataires.length, statut: "LANCEE", lanceeLe: new Date(), creeePar: req.user.id, coreResponses });
    if (!current)
        throw new HttpError(409, "Crédit SMS introuvable.");
    await updateParse(CREDIT_CLASS, current.objectId, { solde: solde - destinataires.length });
    res.status(201).json(campagne);
}));
