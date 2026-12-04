-- CreateEnum
CREATE TYPE "ModeCalculCommission" AS ENUM ('DEDUITES', 'AJOUTEES');

-- CreateEnum
CREATE TYPE "LieuLivraison" AS ENUM ('GARE', 'POINT_VENTE');

-- AlterEnum

-- AlterTable
ALTER TABLE "DemandeService" ADD COLUMN     "livraisonLieu" "LieuLivraison",
ADD COLUMN     "livraisonOrganisationId" TEXT,
ADD COLUMN     "livraisonPointVenteId" TEXT;

-- AlterTable
ALTER TABLE "OperationService" ADD COLUMN     "accordId" TEXT,
ADD COLUMN     "beneficiaireOrganisationId" TEXT,
ADD COLUMN     "livraison" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "modeCalcul" "ModeCalculCommission" NOT NULL DEFAULT 'DEDUITES',
ADD COLUMN     "modesPaiement" "ModePaiementService"[] DEFAULT ARRAY['EN_LIGNE', 'CAISSE_GARE', 'POINT_VENTE']::"ModePaiementService"[],
ADD COLUMN     "optionVoyage" JSONB,
ADD COLUMN     "prixReference" INTEGER;

-- AlterTable
ALTER TABLE "OptionVoyage" ADD COLUMN     "operationId" TEXT,
ADD COLUMN     "repartition" JSONB;

-- AlterTable
ALTER TABLE "ReservationOption" ADD COLUMN     "repartition" JSONB;

-- CreateTable
CREATE TABLE "AccordDistribution" (
    "id" TEXT NOT NULL,
    "partenaireId" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "libelle" TEXT NOT NULL,
    "description" TEXT,
    "dateDebut" TIMESTAMP(3),
    "dateFin" TIMESTAMP(3),
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AccordDistribution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReglementCommission" (
    "id" TEXT NOT NULL,
    "partenaireId" TEXT NOT NULL,
    "mois" TEXT NOT NULL,
    "debiteur" TEXT NOT NULL,
    "creancier" TEXT NOT NULL,
    "montant" INTEGER NOT NULL,
    "reference" TEXT,
    "reglePar" TEXT,
    "regleLe" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReglementCommission_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AccordDistribution_partenaireId_organisationId_libelle_key" ON "AccordDistribution"("partenaireId", "organisationId", "libelle");

-- CreateIndex
CREATE UNIQUE INDEX "ReglementCommission_partenaireId_mois_debiteur_creancier_key" ON "ReglementCommission"("partenaireId", "mois", "debiteur", "creancier");

-- AddForeignKey
ALTER TABLE "OperationService" ADD CONSTRAINT "OperationService_accordId_fkey" FOREIGN KEY ("accordId") REFERENCES "AccordDistribution"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OperationService" ADD CONSTRAINT "OperationService_beneficiaireOrganisationId_fkey" FOREIGN KEY ("beneficiaireOrganisationId") REFERENCES "Organisation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccordDistribution" ADD CONSTRAINT "AccordDistribution_partenaireId_fkey" FOREIGN KEY ("partenaireId") REFERENCES "Partenaire"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccordDistribution" ADD CONSTRAINT "AccordDistribution_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

