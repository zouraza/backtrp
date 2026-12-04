/**
 * Comptes de connexion des coopératives importées du référentiel (rôle COOPÉRATIVE).
 * Identifiant : « coop.<code> » (C-KOFIAM → coop.kofiam). Mot de passe temporaire, à changer à la première connexion.
 * Les identifiants et mots de passe sont écrits dans data/comptes-cooperatives.csv (dossier exclu de Git) :
 * à remettre à chaque coopérative puis à supprimer.
 * Idempotent : une coopérative qui a déjà un compte est ignorée.
 *
 * npx tsx prisma/scripts/referentiel/creer-comptes-cooperatives.ts
 */
import "dotenv/config";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";
import { prisma } from "../../../src/db.js";
import { motDePasseTemporaire } from "../../../src/routes/organisations.js";

const ICI = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  const coops = await prisma.cooperative.findMany({
    where: { codeReferentiel: { not: null } },
    select: { id: true, name: true, codeReferentiel: true, phone: true, users: { where: { role: "COOPERATIVE" }, select: { username: true } } },
    orderBy: { name: "asc" },
  });
  const lignes: string[] = ["Coopérative;Code;Identifiant;Mot de passe temporaire;Téléphone"];
  let crees = 0;
  for (const c of coops) {
    if (c.users.length) continue;
    let username = `coop.${c.codeReferentiel!.replace(/^C-/, "").toLowerCase().replace(/[^a-z0-9._-]/g, "")}`.slice(0, 40);
    if (await prisma.user.findUnique({ where: { username } })) username = `${username}.${c.id.slice(-4)}`;
    const motDePasse = motDePasseTemporaire();
    await prisma.user.create({ data: { username, displayName: c.name, role: "COOPERATIVE", cooperativeId: c.id, passwordHash: await bcrypt.hash(motDePasse, 10), mustChangePassword: true } });
    lignes.push([c.name, c.codeReferentiel, username, motDePasse, c.phone ?? ""].map((v) => `"${String(v).replace(/"/g, '""')}"`).join(";"));
    crees++;
  }
  if (crees) {
    const sortie = path.join(ICI, "data", "comptes-cooperatives.csv");
    writeFileSync(sortie, "﻿" + lignes.join("\r\n") + "\r\n", "utf8");
    console.log(`${crees} comptes créés. Identifiants et mots de passe temporaires : ${sortie}`);
  } else console.log("Toutes les coopératives importées ont déjà un compte.");
}

main().finally(() => prisma.$disconnect());
