/**
 * Comptes de démonstration des partenaires qui n'en avaient pas (idempotent) :
 * CNaPS, CUA, Mutuelle santé, COLIS — CPP Relais. Mot de passe fixe de démo, sans changement imposé.
 * Les services de la gare (GRV_SERVICES) n'ont pas de compte propre : ils sont traités par gare.grv.
 * À lancer après les autres scripts : npx tsx prisma/scripts/add-demo-comptes-partenaires.ts
 */
import "dotenv/config";
import bcrypt from "bcryptjs";
import { prisma } from "../../src/db.js";

const COMPTES = [
  ["cnaps", "cnaps1234", "CNAPS"],
  ["cua", "cua1234", "CUA"],
  ["mutuelle", "mutuelle1234", "MUTUELLE_SANTE"],
  ["colis", "colis1234", "CPP_RELAIS"],
] as const;

async function main() {
  for (const [username, pwd, code] of COMPTES) {
    const p = await prisma.partenaire.findUnique({ where: { code } });
    if (!p) {
      console.log(`Partenaire ${code} absent : compte ${username} non créé.`);
      continue;
    }
    if (await prisma.user.findUnique({ where: { username } })) {
      console.log(`Compte ${username} déjà présent.`);
      continue;
    }
    await prisma.user.create({ data: { username, displayName: p.nom, role: "PARTENAIRE", partenaireId: p.id, passwordHash: await bcrypt.hash(pwd, 10) } });
    console.log(`Compte ${username} créé pour ${p.nom}.`);
  }
}

main().finally(() => prisma.$disconnect());
