import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireRole } from "../auth.js";
import { ah } from "../util.js";
import { findAllParse, updateParse } from "../parse.js";
export const espaceParseProfilRouter = Router();
espaceParseProfilRouter.use(requireAuth, requireRole("ADMIN", "PARTENAIRE", "ORGANISATION"));
const idOf = (value) => value && typeof value === "object"
    ? String(value.objectId ?? "")
    : String(value ?? "");
async function findEntity(className, id) {
    const rows = await findAllParse(className, { prismaId: id });
    return rows[0] ?? (await findAllParse(className, { objectId: id }))[0] ?? null;
}
async function accounts(field, id) {
    const rows = await findAllParse("_User", { [field]: id });
    return rows
        .filter((u) => idOf(u[field]) === id)
        .sort((a, b) => String(a.username ?? "").localeCompare(String(b.username ?? "")))
        .map((u) => ({
        id: u.objectId,
        username: u.username,
        displayName: u.fullName ?? u.displayName ?? u.username,
        actif: u.actif !== false,
        derniereConnexion: u.derniereConnexion ?? null,
        mustChangePassword: u.mustChangePassword === true,
    }));
}
const profilFields = [
    "description", "contact", "telephone", "email", "adresse", "siteWeb", "facebookUrl",
    "nif", "stat", "responsableNom", "responsableTelephone", "paiementMode",
    "paiementOperateur", "paiementNumero", "paiementTitulaire", "logo", "couleur",
    "typesActivite", "nom", "code", "categorie", "sigle", "type",
];
const profilUpdateSchema = z.object(Object.fromEntries(profilFields.map((field) => [field, z.unknown().optional()])));
function editableProfile(body) {
    const parsed = profilUpdateSchema.parse(body);
    return Object.fromEntries(Object.entries(parsed).filter(([, value]) => value !== undefined));
}
espaceParseProfilRouter.get("/espace/profil", ah(async (req, res) => {
    const user = req.user;
    const partnerId = typeof req.query.partenaireId === "string"
        ? req.query.partenaireId : user.partenaireId ? String(user.partenaireId) : "";
    const organisationId = typeof req.query.organisationId === "string"
        ? req.query.organisationId : user.organisationId ? String(user.organisationId) : "";
    if (partnerId) {
        const p = await findEntity("Partenaire", partnerId);
        if (!p)
            return res.status(404).json({ error: "Partenaire introuvable dans Parse." });
        return res.json({
            type: "PARTENAIRE", id: p.prismaId ?? p.objectId, nom: p.nom, code: p.code, categorie: p.categorie,
            couleur: p.couleur, logo: p.logo, typesActivite: p.typesActivite, arret: null,
            description: p.description, contact: p.contact, telephone: p.telephone, email: p.email,
            adresse: p.adresse, siteWeb: p.siteWeb ?? p.siteExterne, facebookUrl: p.facebookUrl,
            nif: p.nif, stat: p.stat, responsableNom: p.responsableNom,
            responsableTelephone: p.responsableTelephone, paiementMode: p.paiementMode,
            paiementOperateur: p.paiementOperateur, paiementNumero: p.paiementNumero,
            paiementTitulaire: p.paiementTitulaire, conditionsVersion: p.conditionsVersion,
            actif: p.actif !== false, createdAt: p.createdAt ?? p.createdAtPrisma,
            comptes: await accounts("partenaireId", partnerId),
        });
    }
    if (organisationId) {
        const o = await findEntity("Organisation", organisationId);
        const comptes = await accounts("organisationId", organisationId);
        return res.json({
            type: "ORGANISATION", id: o?.prismaId ?? o?.objectId ?? organisationId,
            nom: o?.nom ?? user.organisationNom ?? "Organisation",
            code: o?.sigle ?? o?.code ?? null, categorie: o?.type ?? user.organisationType ?? null,
            couleur: o?.couleur ?? "#111827", logo: o?.logo ?? null, typesActivite: o?.typesActivite ?? [],
            arret: null, description: o?.description ?? null, contact: o?.contact ?? null,
            telephone: o?.telephone ?? null, email: o?.email ?? null, adresse: o?.adresse ?? null,
            siteWeb: o?.siteWeb ?? null, facebookUrl: o?.facebookUrl ?? null, nif: o?.nif ?? null,
            stat: o?.stat ?? null, responsableNom: o?.responsableNom ?? null,
            responsableTelephone: o?.responsableTelephone ?? null, paiementMode: o?.paiementMode ?? null,
            paiementOperateur: o?.paiementOperateur ?? null, paiementNumero: o?.paiementNumero ?? null,
            paiementTitulaire: o?.paiementTitulaire ?? null, conditionsVersion: null,
            actif: o?.actif !== false, createdAt: o?.createdAt ?? o?.createdAtPrisma ?? null, comptes,
        });
    }
    return res.status(400).json({ error: "Cet utilisateur n'a pas d'espace partenaire ou organisation." });
}));
espaceParseProfilRouter.put("/espace/profil", ah(async (req, res) => {
    const user = req.user;
    const partnerId = typeof req.query.partenaireId === "string"
        ? req.query.partenaireId : user.partenaireId ? String(user.partenaireId) : "";
    const organisationId = typeof req.query.organisationId === "string"
        ? req.query.organisationId : user.organisationId ? String(user.organisationId) : "";
    const data = editableProfile(req.body);
    if (partnerId) {
        const entity = await findEntity("Partenaire", partnerId);
        if (!entity)
            return res.status(404).json({ error: "Partenaire introuvable dans Parse." });
        return res.json(await updateParse("Partenaire", entity.objectId, data));
    }
    if (organisationId) {
        const entity = await findEntity("Organisation", organisationId);
        if (!entity)
            return res.status(404).json({ error: "Organisation introuvable dans Parse." });
        return res.json(await updateParse("Organisation", entity.objectId, data));
    }
    return res.status(400).json({ error: "Cet utilisateur n'a pas d'espace partenaire ou organisation." });
}));
