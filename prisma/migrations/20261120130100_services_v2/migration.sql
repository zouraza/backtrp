-- CreateEnum
CREATE TYPE "ModePaiementService" AS ENUM ('EN_LIGNE', 'CAISSE_GARE');

-- CreateEnum
CREATE TYPE "AuteurRole" AS ENUM ('COOPERATIVE', 'PARTENAIRE', 'ADMIN');

-- CreateEnum
CREATE TYPE "CibleDocument" AS ENUM ('VEHICULE', 'CHAUFFEUR', 'PROPRIETAIRE', 'COOPERATIVE');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.



-- AlterEnum
BEGIN;
CREATE TYPE "PartenaireCategorie_new" AS ENUM ('CARBURANT', 'ASSURANCE', 'BANQUE', 'SANTE', 'ADMINISTRATIF', 'LOISIRS', 'AUTRE');
-- Remappage des anciennes catégories : RELAIS → AUTRE ; PROTECTION_SOCIALE et COLLECTIVITE → ADMINISTRATIF
ALTER TABLE "Partenaire" ALTER COLUMN "categorie" TYPE "PartenaireCategorie_new" USING (
  CASE "categorie"::text
    WHEN 'RELAIS' THEN 'AUTRE'
    WHEN 'PROTECTION_SOCIALE' THEN 'ADMINISTRATIF'
    WHEN 'COLLECTIVITE' THEN 'ADMINISTRATIF'
    ELSE "categorie"::text
  END
)::"PartenaireCategorie_new";
ALTER TYPE "PartenaireCategorie" RENAME TO "PartenaireCategorie_old";
ALTER TYPE "PartenaireCategorie_new" RENAME TO "PartenaireCategorie";
DROP TYPE "public"."PartenaireCategorie_old";
COMMIT;

-- AlterEnum

-- AlterTable
ALTER TABLE "AdhesionService" ADD COLUMN     "motifRejet" TEXT,
ADD COLUMN     "valideeLe" TIMESTAMP(3),
ADD COLUMN     "valideePar" TEXT,
ALTER COLUMN "statut" SET DEFAULT 'BROUILLON',
ALTER COLUMN "canal" DROP NOT NULL,
ALTER COLUMN "destinataire" DROP NOT NULL;

-- AlterTable
ALTER TABLE "DemandeService" ADD COLUMN     "caisseId" TEXT,
ADD COLUMN     "documentProduitId" TEXT,
ADD COLUMN     "modePaiement" "ModePaiementService";

-- AlterTable
ALTER TABLE "OperationService" ADD COLUMN     "typeDocumentId" TEXT;

-- AlterTable
ALTER TABLE "Partenaire" ADD COLUMN     "photo" TEXT,
ADD COLUMN     "piecesAdhesion" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "reglement" TEXT,
ADD COLUMN     "validationAdhesion" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "partenaireId" TEXT;

-- CreateTable
CREATE TABLE "AdhesionPiece" (
    "id" TEXT NOT NULL,
    "adhesionId" TEXT NOT NULL,
    "nom" TEXT NOT NULL,
    "fichier" TEXT NOT NULL,
    "original" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdhesionPiece_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OffrePartenaire" (
    "id" TEXT NOT NULL,
    "partenaireId" TEXT NOT NULL,
    "titre" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "conditions" TEXT,
    "dateDebut" TIMESTAMP(3),
    "dateFin" TIMESTAMP(3),
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OffrePartenaire_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DemandeMessage" (
    "id" TEXT NOT NULL,
    "demandeId" TEXT NOT NULL,
    "auteurRole" "AuteurRole" NOT NULL,
    "auteurNom" TEXT NOT NULL,
    "texte" TEXT NOT NULL,
    "interne" BOOLEAN NOT NULL DEFAULT false,
    "fichiers" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DemandeMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TypeDocument" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "libelle" TEXT NOT NULL,
    "cible" "CibleDocument" NOT NULL,
    "typeVehicule" "DocumentTypeV2",
    "dureeValiditeMois" INTEGER,
    "obligatoire" BOOLEAN NOT NULL DEFAULT false,
    "description" TEXT,

    CONSTRAINT "TypeDocument_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AdhesionPiece_fichier_key" ON "AdhesionPiece"("fichier");

-- CreateIndex
CREATE INDEX "AdhesionPiece_adhesionId_idx" ON "AdhesionPiece"("adhesionId");

-- CreateIndex
CREATE INDEX "DemandeMessage_demandeId_createdAt_idx" ON "DemandeMessage"("demandeId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "TypeDocument_code_key" ON "TypeDocument"("code");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_partenaireId_fkey" FOREIGN KEY ("partenaireId") REFERENCES "Partenaire"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OperationService" ADD CONSTRAINT "OperationService_typeDocumentId_fkey" FOREIGN KEY ("typeDocumentId") REFERENCES "TypeDocument"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DemandeService" ADD CONSTRAINT "DemandeService_caisseId_fkey" FOREIGN KEY ("caisseId") REFERENCES "Organisation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdhesionPiece" ADD CONSTRAINT "AdhesionPiece_adhesionId_fkey" FOREIGN KEY ("adhesionId") REFERENCES "AdhesionService"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OffrePartenaire" ADD CONSTRAINT "OffrePartenaire_partenaireId_fkey" FOREIGN KEY ("partenaireId") REFERENCES "Partenaire"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DemandeMessage" ADD CONSTRAINT "DemandeMessage_demandeId_fkey" FOREIGN KEY ("demandeId") REFERENCES "DemandeService"("id") ON DELETE CASCADE ON UPDATE CASCADE;

