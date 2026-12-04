-- CreateEnum
CREATE TYPE "EquipeRole" AS ENUM ('TITULAIRE', 'SUPPLEANT', 'AIDE');

-- CreateEnum
CREATE TYPE "PhotoType" AS ENUM ('AVANT', 'ARRIERE', 'COTE_GAUCHE', 'COTE_DROIT', 'INTERIEUR', 'AUTRE');

-- CreateEnum
CREATE TYPE "EtatGeneral" AS ENUM ('BON', 'MOYEN', 'MAUVAIS');

-- CreateEnum
CREATE TYPE "DocumentTypeV2" AS ENUM ('ASSURANCE', 'LICENCE', 'CARTE_GRISE', 'VISITE_TECHNIQUE', 'AUTRE');

-- AlterTable
ALTER TABLE "Vehicule" ADD COLUMN     "annee" INTEGER,
ADD COLUMN     "couleur" TEXT,
ADD COLUMN     "dateMiseEnService" TIMESTAMP(3),
ADD COLUMN     "energie" TEXT,
ADD COLUMN     "kilometrage" INTEGER,
ADD COLUMN     "marque" TEXT,
ADD COLUMN     "modeleCommercial" TEXT,
ADD COLUMN     "numeroChassis" TEXT;

-- CreateTable
CREATE TABLE "VehiculeEquipe" (
    "id" TEXT NOT NULL,
    "vehiculeId" TEXT NOT NULL,
    "role" "EquipeRole" NOT NULL,
    "chauffeurId" TEXT,
    "nom" TEXT,
    "telephone" TEXT,
    "depuis" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VehiculeEquipe_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VehiculePhoto" (
    "id" TEXT NOT NULL,
    "vehiculeId" TEXT NOT NULL,
    "type" "PhotoType" NOT NULL,
    "fichier" TEXT NOT NULL,
    "legende" TEXT,
    "principale" BOOLEAN NOT NULL DEFAULT false,
    "auteurId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VehiculePhoto_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VehiculeRecensement" (
    "id" TEXT NOT NULL,
    "vehiculeId" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "lieu" TEXT,
    "kilometrage" INTEGER,
    "etatGeneral" "EtatGeneral" NOT NULL,
    "controles" JSONB NOT NULL DEFAULT '[]',
    "observations" TEXT,
    "agentId" TEXT,
    "agentNom" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VehiculeRecensement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentVersion" (
    "id" TEXT NOT NULL,
    "vehiculeId" TEXT NOT NULL,
    "type" "DocumentTypeV2" NOT NULL,
    "libelle" TEXT,
    "version" INTEGER NOT NULL,
    "numero" TEXT,
    "origine" TEXT,
    "dateEmission" TIMESTAMP(3),
    "dateDebut" TIMESTAMP(3),
    "dateValidite" TIMESTAMP(3),
    "fichier" TEXT,
    "commentaire" TEXT,
    "auteurId" TEXT,
    "auteurNom" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VehiculeEvent" (
    "id" TEXT NOT NULL,
    "vehiculeId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "auteurNom" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VehiculeEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "VehiculeEquipe_vehiculeId_idx" ON "VehiculeEquipe"("vehiculeId");

-- CreateIndex
CREATE UNIQUE INDEX "VehiculePhoto_fichier_key" ON "VehiculePhoto"("fichier");

-- CreateIndex
CREATE INDEX "VehiculePhoto_vehiculeId_idx" ON "VehiculePhoto"("vehiculeId");

-- CreateIndex
CREATE INDEX "VehiculeRecensement_vehiculeId_date_idx" ON "VehiculeRecensement"("vehiculeId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentVersion_fichier_key" ON "DocumentVersion"("fichier");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentVersion_vehiculeId_type_version_key" ON "DocumentVersion"("vehiculeId", "type", "version");

-- CreateIndex
CREATE INDEX "VehiculeEvent_vehiculeId_createdAt_idx" ON "VehiculeEvent"("vehiculeId", "createdAt");

-- AddForeignKey
ALTER TABLE "VehiculeEquipe" ADD CONSTRAINT "VehiculeEquipe_vehiculeId_fkey" FOREIGN KEY ("vehiculeId") REFERENCES "Vehicule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VehiculeEquipe" ADD CONSTRAINT "VehiculeEquipe_chauffeurId_fkey" FOREIGN KEY ("chauffeurId") REFERENCES "Chauffeur"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VehiculePhoto" ADD CONSTRAINT "VehiculePhoto_vehiculeId_fkey" FOREIGN KEY ("vehiculeId") REFERENCES "Vehicule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VehiculeRecensement" ADD CONSTRAINT "VehiculeRecensement_vehiculeId_fkey" FOREIGN KEY ("vehiculeId") REFERENCES "Vehicule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentVersion" ADD CONSTRAINT "DocumentVersion_vehiculeId_fkey" FOREIGN KEY ("vehiculeId") REFERENCES "Vehicule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VehiculeEvent" ADD CONSTRAINT "VehiculeEvent_vehiculeId_fkey" FOREIGN KEY ("vehiculeId") REFERENCES "Vehicule"("id") ON DELETE CASCADE ON UPDATE CASCADE;
