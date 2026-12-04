-- CreateEnum
CREATE TYPE "LieuPointVente" AS ENUM ('LIBRE', 'GARE', 'LOCAL', 'RESEAU_CPP');

-- CreateEnum
CREATE TYPE "StatutLocal" AS ENUM ('LIBRE', 'RESERVE', 'OCCUPE', 'INDISPONIBLE');

-- CreateEnum
CREATE TYPE "StatutLocation" AS ENUM ('DEMANDEE', 'ACCEPTEE', 'REFUSEE', 'ANNULEE', 'RESILIEE');

-- AlterTable
ALTER TABLE "OperationService" ADD COLUMN     "locationLocal" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "rubrique" TEXT;

-- AlterTable
ALTER TABLE "Organisation" ADD COLUMN     "niveaux" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "Partenaire" ADD COLUMN     "organisationId" TEXT;

-- AlterTable
ALTER TABLE "PointVente" ADD COLUMN     "cooperativeId" TEXT,
ADD COLUMN     "gareId" TEXT,
ADD COLUMN     "hoteId" TEXT,
ADD COLUMN     "lieu" "LieuPointVente" NOT NULL DEFAULT 'LIBRE',
ADD COLUMN     "localId" TEXT,
ADD COLUMN     "organisationId" TEXT,
ADD COLUMN     "reseauCpp" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "reseauServices" TEXT,
ALTER COLUMN "partenaireId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "TypeLocal" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "libelle" TEXT NOT NULL,
    "loyerMensuel" INTEGER NOT NULL DEFAULT 0,
    "description" TEXT,
    "couleur" TEXT NOT NULL DEFAULT '#0f7a3a',
    "ordre" INTEGER NOT NULL DEFAULT 0,
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TypeLocal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Local" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "typeLocalId" TEXT NOT NULL,
    "numero" TEXT NOT NULL,
    "zone" TEXT,
    "niveau" TEXT,
    "surface" DOUBLE PRECISION,
    "loyerMensuel" INTEGER,
    "statut" "StatutLocal" NOT NULL DEFAULT 'LIBRE',
    "description" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Local_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LocationLocal" (
    "id" TEXT NOT NULL,
    "numero" TEXT NOT NULL,
    "gareId" TEXT NOT NULL,
    "typeLocalId" TEXT NOT NULL,
    "localId" TEXT,
    "cooperativeId" TEXT,
    "partenaireId" TEXT,
    "organisationId" TEXT,
    "occupantNom" TEXT NOT NULL,
    "occupantContact" TEXT,
    "statut" "StatutLocation" NOT NULL DEFAULT 'DEMANDEE',
    "activite" TEXT,
    "message" TEXT,
    "dateDebut" TIMESTAMP(3),
    "dateFin" TIMESTAMP(3),
    "loyerMensuel" INTEGER,
    "motifRefus" TEXT,
    "source" TEXT,
    "historique" JSONB NOT NULL DEFAULT '[]',
    "pointVenteId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LocationLocal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TypeLocal_organisationId_code_key" ON "TypeLocal"("organisationId", "code");

-- CreateIndex
CREATE INDEX "Local_typeLocalId_idx" ON "Local"("typeLocalId");

-- CreateIndex
CREATE UNIQUE INDEX "Local_organisationId_numero_key" ON "Local"("organisationId", "numero");

-- CreateIndex
CREATE UNIQUE INDEX "LocationLocal_numero_key" ON "LocationLocal"("numero");

-- CreateIndex
CREATE INDEX "LocationLocal_gareId_statut_idx" ON "LocationLocal"("gareId", "statut");

-- CreateIndex
CREATE INDEX "LocationLocal_cooperativeId_idx" ON "LocationLocal"("cooperativeId");

-- CreateIndex
CREATE INDEX "LocationLocal_partenaireId_idx" ON "LocationLocal"("partenaireId");

-- CreateIndex
CREATE INDEX "LocationLocal_organisationId_idx" ON "LocationLocal"("organisationId");

-- CreateIndex
CREATE UNIQUE INDEX "Partenaire_organisationId_key" ON "Partenaire"("organisationId");

-- CreateIndex
CREATE UNIQUE INDEX "PointVente_localId_key" ON "PointVente"("localId");

-- AddForeignKey
ALTER TABLE "Partenaire" ADD CONSTRAINT "Partenaire_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PointVente" ADD CONSTRAINT "PointVente_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PointVente" ADD CONSTRAINT "PointVente_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PointVente" ADD CONSTRAINT "PointVente_gareId_fkey" FOREIGN KEY ("gareId") REFERENCES "Organisation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PointVente" ADD CONSTRAINT "PointVente_localId_fkey" FOREIGN KEY ("localId") REFERENCES "Local"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PointVente" ADD CONSTRAINT "PointVente_hoteId_fkey" FOREIGN KEY ("hoteId") REFERENCES "PointVente"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TypeLocal" ADD CONSTRAINT "TypeLocal_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Local" ADD CONSTRAINT "Local_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Local" ADD CONSTRAINT "Local_typeLocalId_fkey" FOREIGN KEY ("typeLocalId") REFERENCES "TypeLocal"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LocationLocal" ADD CONSTRAINT "LocationLocal_gareId_fkey" FOREIGN KEY ("gareId") REFERENCES "Organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LocationLocal" ADD CONSTRAINT "LocationLocal_typeLocalId_fkey" FOREIGN KEY ("typeLocalId") REFERENCES "TypeLocal"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LocationLocal" ADD CONSTRAINT "LocationLocal_localId_fkey" FOREIGN KEY ("localId") REFERENCES "Local"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LocationLocal" ADD CONSTRAINT "LocationLocal_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LocationLocal" ADD CONSTRAINT "LocationLocal_partenaireId_fkey" FOREIGN KEY ("partenaireId") REFERENCES "Partenaire"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LocationLocal" ADD CONSTRAINT "LocationLocal_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LocationLocal" ADD CONSTRAINT "LocationLocal_pointVenteId_fkey" FOREIGN KEY ("pointVenteId") REFERENCES "PointVente"("id") ON DELETE SET NULL ON UPDATE CASCADE;

