-- CreateEnum
CREATE TYPE "PieceType" AS ENUM ('DOCUMENT', 'MODELE', 'FORMULAIRE');

-- CreateEnum
CREATE TYPE "CagnotteSens" AS ENUM ('CREDIT', 'DEBIT');

-- AlterTable
ALTER TABLE "OffrePartenaire" ADD COLUMN     "cashbackPourcent" DOUBLE PRECISION,
ADD COLUMN     "produits" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "Partenaire" ADD COLUMN     "logo" TEXT;

-- CreateTable
CREATE TABLE "FormulairePartenaire" (
    "id" TEXT NOT NULL,
    "partenaireId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "titre" TEXT NOT NULL,
    "description" TEXT,
    "champs" JSONB NOT NULL,
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FormulairePartenaire_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PieceOperation" (
    "id" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "ordre" INTEGER NOT NULL DEFAULT 0,
    "libelle" TEXT NOT NULL,
    "description" TEXT,
    "type" "PieceType" NOT NULL DEFAULT 'DOCUMENT',
    "obligatoire" BOOLEAN NOT NULL DEFAULT true,
    "typeDocumentId" TEXT,
    "modeleFichier" TEXT,
    "modeleOriginal" TEXT,
    "formulaireId" TEXT,
    "signatureRequise" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "PieceOperation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DemandePiece" (
    "id" TEXT NOT NULL,
    "demandeId" TEXT NOT NULL,
    "pieceId" TEXT,
    "libelle" TEXT NOT NULL,
    "type" "PieceType" NOT NULL,
    "fichier" TEXT,
    "original" TEXT,
    "valeurs" JSONB,
    "auteurNom" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DemandePiece_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CagnotteMouvement" (
    "id" TEXT NOT NULL,
    "partenaireId" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "membreServiceId" TEXT NOT NULL,
    "sens" "CagnotteSens" NOT NULL,
    "montant" INTEGER NOT NULL,
    "achatMontant" INTEGER,
    "produit" TEXT,
    "offreId" TEXT,
    "pointVenteId" TEXT,
    "libelle" TEXT NOT NULL,
    "auteurNom" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CagnotteMouvement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FormulairePartenaire_partenaireId_code_key" ON "FormulairePartenaire"("partenaireId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "PieceOperation_modeleFichier_key" ON "PieceOperation"("modeleFichier");

-- CreateIndex
CREATE UNIQUE INDEX "DemandePiece_fichier_key" ON "DemandePiece"("fichier");

-- CreateIndex
CREATE UNIQUE INDEX "DemandePiece_demandeId_pieceId_key" ON "DemandePiece"("demandeId", "pieceId");

-- CreateIndex
CREATE INDEX "CagnotteMouvement_membreServiceId_idx" ON "CagnotteMouvement"("membreServiceId");

-- CreateIndex
CREATE INDEX "CagnotteMouvement_cooperativeId_idx" ON "CagnotteMouvement"("cooperativeId");

-- AddForeignKey
ALTER TABLE "FormulairePartenaire" ADD CONSTRAINT "FormulairePartenaire_partenaireId_fkey" FOREIGN KEY ("partenaireId") REFERENCES "Partenaire"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PieceOperation" ADD CONSTRAINT "PieceOperation_operationId_fkey" FOREIGN KEY ("operationId") REFERENCES "OperationService"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PieceOperation" ADD CONSTRAINT "PieceOperation_typeDocumentId_fkey" FOREIGN KEY ("typeDocumentId") REFERENCES "TypeDocument"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PieceOperation" ADD CONSTRAINT "PieceOperation_formulaireId_fkey" FOREIGN KEY ("formulaireId") REFERENCES "FormulairePartenaire"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DemandePiece" ADD CONSTRAINT "DemandePiece_demandeId_fkey" FOREIGN KEY ("demandeId") REFERENCES "DemandeService"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DemandePiece" ADD CONSTRAINT "DemandePiece_pieceId_fkey" FOREIGN KEY ("pieceId") REFERENCES "PieceOperation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CagnotteMouvement" ADD CONSTRAINT "CagnotteMouvement_partenaireId_fkey" FOREIGN KEY ("partenaireId") REFERENCES "Partenaire"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CagnotteMouvement" ADD CONSTRAINT "CagnotteMouvement_membreServiceId_fkey" FOREIGN KEY ("membreServiceId") REFERENCES "MembreService"("id") ON DELETE CASCADE ON UPDATE CASCADE;

