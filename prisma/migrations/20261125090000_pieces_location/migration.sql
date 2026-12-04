-- CreateEnum
CREATE TYPE "TypePieceLocation" AS ENUM ('CONTRAT_SIGNE', 'CIN', 'NIF_STAT', 'RCS', 'AUTORISATION', 'AUTRE');

-- AlterTable
ALTER TABLE "LocationLocal" ADD COLUMN     "codeClient" TEXT,
ADD COLUMN     "dureeMois" INTEGER,
ADD COLUMN     "nif" TEXT,
ADD COLUMN     "nomCommercial" TEXT,
ADD COLUMN     "occupantAdresse" TEXT,
ADD COLUMN     "preavisMois" INTEGER,
ADD COLUMN     "rcs" TEXT,
ADD COLUMN     "referenceContrat" TEXT,
ADD COLUMN     "renouvellementAuto" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "stat" TEXT;

-- CreateTable
CREATE TABLE "PieceLocation" (
    "id" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "type" "TypePieceLocation" NOT NULL,
    "libelle" TEXT NOT NULL,
    "fichier" TEXT NOT NULL,
    "nomFichier" TEXT NOT NULL,
    "auteurNom" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PieceLocation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PieceLocation_fichier_key" ON "PieceLocation"("fichier");

-- CreateIndex
CREATE INDEX "PieceLocation_locationId_idx" ON "PieceLocation"("locationId");

-- AddForeignKey
ALTER TABLE "PieceLocation" ADD CONSTRAINT "PieceLocation_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "LocationLocal"("id") ON DELETE CASCADE ON UPDATE CASCADE;

