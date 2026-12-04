-- CreateEnum
CREATE TYPE "DureeUnite" AS ENUM ('JOURS', 'MOIS', 'ANNEES');

-- AlterTable
ALTER TABLE "DemandeService" ADD COLUMN     "dateFinPrestation" TIMESTAMP(3),
ADD COLUMN     "realiseeLe" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "OperationService" ADD COLUMN     "dureeUnite" "DureeUnite",
ADD COLUMN     "dureeValeur" INTEGER;

-- AlterTable
ALTER TABLE "Organisation" ADD COLUMN     "adresse" TEXT,
ADD COLUMN     "facebookUrl" TEXT,
ADD COLUMN     "logo" TEXT,
ADD COLUMN     "nif" TEXT,
ADD COLUMN     "paiementMode" "ModePaiement",
ADD COLUMN     "paiementNumero" TEXT,
ADD COLUMN     "paiementOperateur" TEXT,
ADD COLUMN     "paiementTitulaire" TEXT,
ADD COLUMN     "responsableNom" TEXT,
ADD COLUMN     "responsableTelephone" TEXT,
ADD COLUMN     "siteWeb" TEXT,
ADD COLUMN     "stat" TEXT;

-- AlterTable
ALTER TABLE "Partenaire" ADD COLUMN     "adresse" TEXT,
ADD COLUMN     "email" TEXT,
ADD COLUMN     "facebookUrl" TEXT,
ADD COLUMN     "nif" TEXT,
ADD COLUMN     "paiementMode" "ModePaiement",
ADD COLUMN     "paiementNumero" TEXT,
ADD COLUMN     "paiementOperateur" TEXT,
ADD COLUMN     "paiementTitulaire" TEXT,
ADD COLUMN     "responsableNom" TEXT,
ADD COLUMN     "responsableTelephone" TEXT,
ADD COLUMN     "siteWeb" TEXT,
ADD COLUMN     "stat" TEXT,
ADD COLUMN     "telephone" TEXT;

