-- CreateEnum
CREATE TYPE "OrganisationType" AS ENUM ('GARE', 'REGULATEUR', 'COLLECTIF', 'AUTRE');

-- AlterEnum
ALTER TYPE "Role" ADD VALUE 'ORGANISATION';

-- AlterTable
ALTER TABLE "ModeleVersement" ADD COLUMN     "deductions" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "organisationId" TEXT;

-- CreateTable
CREATE TABLE "Organisation" (
    "id" TEXT NOT NULL,
    "nom" TEXT NOT NULL,
    "sigle" TEXT,
    "type" "OrganisationType" NOT NULL,
    "description" TEXT,
    "telephone" TEXT,
    "email" TEXT,
    "arretId" TEXT,
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Organisation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Rattachement" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "depuis" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Rattachement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommissionOrganisation" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "cooperativeId" TEXT,
    "libelle" TEXT NOT NULL,
    "mode" "CommissionMode" NOT NULL,
    "valeur" DOUBLE PRECISION NOT NULL,
    "canal" "CanalVente" NOT NULL DEFAULT 'TOUS',
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "modifiePar" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommissionOrganisation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Organisation_nom_key" ON "Organisation"("nom");

-- CreateIndex
CREATE UNIQUE INDEX "Rattachement_cooperativeId_organisationId_key" ON "Rattachement"("cooperativeId", "organisationId");

-- CreateIndex
CREATE INDEX "CommissionOrganisation_organisationId_idx" ON "CommissionOrganisation"("organisationId");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Organisation" ADD CONSTRAINT "Organisation_arretId_fkey" FOREIGN KEY ("arretId") REFERENCES "Arret"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Rattachement" ADD CONSTRAINT "Rattachement_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Rattachement" ADD CONSTRAINT "Rattachement_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommissionOrganisation" ADD CONSTRAINT "CommissionOrganisation_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommissionOrganisation" ADD CONSTRAINT "CommissionOrganisation_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE SET NULL ON UPDATE CASCADE;
