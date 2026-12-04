-- CreateEnum
CREATE TYPE "CibleIndispo" AS ENUM ('PERSONNE', 'VEHICULE', 'TOUS');

-- DropForeignKey
ALTER TABLE "MembreAgenda" DROP CONSTRAINT "MembreAgenda_cooperativeId_fkey";

-- AlterTable
ALTER TABLE "DemandeService" ADD COLUMN     "creneauDemande" TIMESTAMP(3),
ADD COLUMN     "modelePrestationId" TEXT,
ADD COLUMN     "rdvDebut" TIMESTAMP(3),
ADD COLUMN     "rdvFin" TIMESTAMP(3),
ADD COLUMN     "rdvLieu" TEXT;

-- AlterTable
ALTER TABLE "MembreAgenda" ADD COLUMN     "demandeId" TEXT,
ADD COLUMN     "organisationId" TEXT,
ADD COLUMN     "partenaireId" TEXT,
ADD COLUMN     "typeIndispoId" TEXT,
ALTER COLUMN "cooperativeId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "TypeIndisponibilite" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "libelle" TEXT NOT NULL,
    "cible" "CibleIndispo" NOT NULL,
    "couleur" TEXT NOT NULL DEFAULT '#6b7280',
    "bloquant" BOOLEAN NOT NULL DEFAULT true,
    "cooperativeId" TEXT,
    "partenaireId" TEXT,
    "organisationId" TEXT,
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TypeIndisponibilite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Personnel" (
    "id" TEXT NOT NULL,
    "partenaireId" TEXT,
    "organisationId" TEXT,
    "nom" TEXT NOT NULL,
    "prenom" TEXT,
    "fonction" TEXT NOT NULL,
    "telephone" TEXT,
    "email" TEXT,
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Personnel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ModeleEquipe" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT,
    "partenaireId" TEXT,
    "organisationId" TEXT,
    "nom" TEXT NOT NULL,
    "couleur" TEXT NOT NULL DEFAULT '#2563eb',
    "description" TEXT,
    "membres" JSONB NOT NULL DEFAULT '[]',
    "creneaux" JSONB NOT NULL DEFAULT '[]',
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ModeleEquipe_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TacheEquipe" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT,
    "partenaireId" TEXT,
    "organisationId" TEXT,
    "modeleId" TEXT,
    "date" DATE NOT NULL,
    "debut" TEXT NOT NULL,
    "fin" TEXT NOT NULL,
    "libelle" TEXT NOT NULL,
    "effectif" INTEGER NOT NULL DEFAULT 1,
    "lieu" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TacheEquipe_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AffectationEquipe" (
    "id" TEXT NOT NULL,
    "tacheId" TEXT NOT NULL,
    "titulaireType" "TitulaireEpass" NOT NULL,
    "titulaireId" TEXT NOT NULL,
    "nom" TEXT NOT NULL,
    "auteurNom" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AffectationEquipe_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ModelePrestation" (
    "id" TEXT NOT NULL,
    "partenaireId" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "nom" TEXT NOT NULL,
    "couleur" TEXT NOT NULL DEFAULT '#0f766e',
    "dureeMinutes" INTEGER NOT NULL DEFAULT 30,
    "capacite" INTEGER NOT NULL DEFAULT 1,
    "jours" "Jour"[],
    "heures" TEXT[],
    "lieu" TEXT,
    "dateDebut" TIMESTAMP(3),
    "dateFin" TIMESTAMP(3),
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ModelePrestation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Personnel_partenaireId_idx" ON "Personnel"("partenaireId");

-- CreateIndex
CREATE INDEX "Personnel_organisationId_idx" ON "Personnel"("organisationId");

-- CreateIndex
CREATE INDEX "TacheEquipe_cooperativeId_date_idx" ON "TacheEquipe"("cooperativeId", "date");

-- CreateIndex
CREATE INDEX "TacheEquipe_partenaireId_date_idx" ON "TacheEquipe"("partenaireId", "date");

-- CreateIndex
CREATE INDEX "TacheEquipe_organisationId_date_idx" ON "TacheEquipe"("organisationId", "date");

-- CreateIndex
CREATE INDEX "AffectationEquipe_titulaireType_titulaireId_idx" ON "AffectationEquipe"("titulaireType", "titulaireId");

-- CreateIndex
CREATE UNIQUE INDEX "AffectationEquipe_tacheId_titulaireType_titulaireId_key" ON "AffectationEquipe"("tacheId", "titulaireType", "titulaireId");

-- CreateIndex
CREATE INDEX "ModelePrestation_operationId_idx" ON "ModelePrestation"("operationId");

-- AddForeignKey
ALTER TABLE "MembreAgenda" ADD CONSTRAINT "MembreAgenda_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MembreAgenda" ADD CONSTRAINT "MembreAgenda_typeIndispoId_fkey" FOREIGN KEY ("typeIndispoId") REFERENCES "TypeIndisponibilite"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TacheEquipe" ADD CONSTRAINT "TacheEquipe_modeleId_fkey" FOREIGN KEY ("modeleId") REFERENCES "ModeleEquipe"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AffectationEquipe" ADD CONSTRAINT "AffectationEquipe_tacheId_fkey" FOREIGN KEY ("tacheId") REFERENCES "TacheEquipe"("id") ON DELETE CASCADE ON UPDATE CASCADE;

