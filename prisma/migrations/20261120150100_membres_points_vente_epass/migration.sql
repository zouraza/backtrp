-- CreateEnum
CREATE TYPE "FonctionChauffeur" AS ENUM ('CHAUFFEUR', 'RECEVEUR');

-- CreateEnum
CREATE TYPE "FonctionBureau" AS ENUM ('GUICHETIER', 'ADMIN_COOP', 'BAGAGISTE', 'REVENDEUR_PANERA', 'AUTRE');

-- CreateEnum
CREATE TYPE "UsageSens" AS ENUM ('COUT', 'REVENU');

-- CreateEnum
CREATE TYPE "TitulaireEpass" AS ENUM ('VEHICULE', 'PROPRIETAIRE', 'CHAUFFEUR', 'MEMBRE');

-- CreateEnum
CREATE TYPE "EpassStatut" AS ENUM ('ACTIVE', 'SUSPENDUE', 'PERDUE', 'REMPLACEE');

-- AlterEnum

-- AlterEnum

-- AlterEnum

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.



-- AlterTable
ALTER TABLE "Chauffeur" ADD COLUMN     "adresse" TEXT,
ADD COLUMN     "cin" TEXT,
ADD COLUMN     "dateEmbauche" TIMESTAMP(3),
ADD COLUMN     "fonction" "FonctionChauffeur" NOT NULL DEFAULT 'CHAUFFEUR',
ADD COLUMN     "photo" TEXT;

-- AlterTable
ALTER TABLE "DemandeService" ADD COLUMN     "pointVenteId" TEXT,
ADD COLUMN     "quantite" INTEGER;

-- AlterTable
ALTER TABLE "OperationService" ADD COLUMN     "lienExterne" TEXT,
ADD COLUMN     "quantiteVariable" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "sensUsage" "UsageSens",
ADD COLUMN     "tarifUsage" DOUBLE PRECISION,
ADD COLUMN     "tarifUsageMode" "CommissionMode",
ADD COLUMN     "unite" TEXT,
ADD COLUMN     "uniteUsage" TEXT;

-- AlterTable
ALTER TABLE "Partenaire" ADD COLUMN     "siteExterne" TEXT;

-- AlterTable
ALTER TABLE "Proprietaire" ADD COLUMN     "adresse" TEXT;

-- CreateTable
CREATE TABLE "PointVente" (
    "id" TEXT NOT NULL,
    "partenaireId" TEXT NOT NULL,
    "nom" TEXT NOT NULL,
    "adresse" TEXT,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "horaires" TEXT,
    "telephone" TEXT,
    "tpeCppPay" BOOLEAN NOT NULL DEFAULT false,
    "tpeNumero" TEXT,
    "boutiqueCppPay" TEXT,
    "groupeAdelya" TEXT,
    "epassObligatoire" BOOLEAN NOT NULL DEFAULT false,
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PointVente_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MembreBureau" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "nom" TEXT NOT NULL,
    "prenom" TEXT,
    "fonction" "FonctionBureau" NOT NULL,
    "telephone" TEXT,
    "email" TEXT,
    "cin" TEXT,
    "adresse" TEXT,
    "photo" TEXT,
    "lieuTravailId" TEXT,
    "dateEntree" TIMESTAMP(3),
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MembreBureau_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CarteEpass" (
    "id" TEXT NOT NULL,
    "numero" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "titulaireType" "TitulaireEpass" NOT NULL,
    "titulaireId" TEXT NOT NULL,
    "titulaireNom" TEXT NOT NULL,
    "statut" "EpassStatut" NOT NULL DEFAULT 'ACTIVE',
    "emiseLe" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expireLe" TIMESTAMP(3) NOT NULL,
    "motif" TEXT,

    CONSTRAINT "CarteEpass_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MembreDocument" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "titulaireType" "TitulaireEpass" NOT NULL,
    "titulaireId" TEXT NOT NULL,
    "typeDocumentId" TEXT,
    "libelle" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "numero" TEXT,
    "dateValidite" TIMESTAMP(3),
    "fichier" TEXT,
    "auteurNom" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MembreDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "_OperationServiceToPointVente" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,

    CONSTRAINT "_OperationServiceToPointVente_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateIndex
CREATE UNIQUE INDEX "PointVente_partenaireId_nom_key" ON "PointVente"("partenaireId", "nom");

-- CreateIndex
CREATE INDEX "MembreBureau_cooperativeId_idx" ON "MembreBureau"("cooperativeId");

-- CreateIndex
CREATE UNIQUE INDEX "CarteEpass_numero_key" ON "CarteEpass"("numero");

-- CreateIndex
CREATE INDEX "CarteEpass_cooperativeId_titulaireType_titulaireId_idx" ON "CarteEpass"("cooperativeId", "titulaireType", "titulaireId");

-- CreateIndex
CREATE UNIQUE INDEX "MembreDocument_fichier_key" ON "MembreDocument"("fichier");

-- CreateIndex
CREATE INDEX "MembreDocument_cooperativeId_titulaireType_titulaireId_idx" ON "MembreDocument"("cooperativeId", "titulaireType", "titulaireId");

-- CreateIndex
CREATE INDEX "_OperationServiceToPointVente_B_index" ON "_OperationServiceToPointVente"("B");

-- AddForeignKey
ALTER TABLE "DemandeService" ADD CONSTRAINT "DemandeService_pointVenteId_fkey" FOREIGN KEY ("pointVenteId") REFERENCES "PointVente"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PointVente" ADD CONSTRAINT "PointVente_partenaireId_fkey" FOREIGN KEY ("partenaireId") REFERENCES "Partenaire"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MembreBureau" ADD CONSTRAINT "MembreBureau_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MembreBureau" ADD CONSTRAINT "MembreBureau_lieuTravailId_fkey" FOREIGN KEY ("lieuTravailId") REFERENCES "Arret"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CarteEpass" ADD CONSTRAINT "CarteEpass_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MembreDocument" ADD CONSTRAINT "MembreDocument_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MembreDocument" ADD CONSTRAINT "MembreDocument_typeDocumentId_fkey" FOREIGN KEY ("typeDocumentId") REFERENCES "TypeDocument"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_OperationServiceToPointVente" ADD CONSTRAINT "_OperationServiceToPointVente_A_fkey" FOREIGN KEY ("A") REFERENCES "OperationService"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_OperationServiceToPointVente" ADD CONSTRAINT "_OperationServiceToPointVente_B_fkey" FOREIGN KEY ("B") REFERENCES "PointVente"("id") ON DELETE CASCADE ON UPDATE CASCADE;

