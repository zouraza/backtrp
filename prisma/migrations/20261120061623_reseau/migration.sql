-- CreateEnum
CREATE TYPE "ArretType" AS ENUM ('GARE_ROUTIERE', 'ARRET', 'PARKING', 'POINT_DE_VENTE');

-- CreateEnum
CREATE TYPE "LigneType" AS ENUM ('TAXI_BROUSSE', 'TAXI_BE', 'BUS_PERSONNEL', 'AUTRE');

-- CreateEnum
CREATE TYPE "Sens" AS ENUM ('ALLER', 'RETOUR');

-- AlterTable
ALTER TABLE "City" ADD COLUMN     "actif" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "region" TEXT;

-- CreateTable
CREATE TABLE "Arret" (
    "id" TEXT NOT NULL,
    "cityId" TEXT NOT NULL,
    "nom" TEXT NOT NULL,
    "code" TEXT,
    "type" "ArretType" NOT NULL DEFAULT 'ARRET',
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "adresse" TEXT,
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "cooperativeId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Arret_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LigneReseau" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "nom" TEXT NOT NULL,
    "type" "LigneType" NOT NULL,
    "typeAutre" TEXT,
    "couleur" TEXT NOT NULL DEFAULT '#d61f26',
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "villeDepartId" TEXT NOT NULL,
    "villeArriveeId" TEXT NOT NULL,
    "distanceKm" INTEGER,
    "dureeMinutes" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LigneReseau_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ZoneTarifaire" (
    "id" TEXT NOT NULL,
    "ligneId" TEXT NOT NULL,
    "nom" TEXT NOT NULL,
    "ordre" INTEGER NOT NULL,
    "couleur" TEXT,
    "tarifStandard" INTEGER NOT NULL,
    "tarifMin" INTEGER NOT NULL,
    "tarifMax" INTEGER NOT NULL,

    CONSTRAINT "ZoneTarifaire_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LigneArret" (
    "id" TEXT NOT NULL,
    "ligneId" TEXT NOT NULL,
    "sens" "Sens" NOT NULL,
    "ordre" INTEGER NOT NULL,
    "arretId" TEXT NOT NULL,
    "distanceKm" DOUBLE PRECISION,
    "tempsMinutes" INTEGER,
    "zoneId" TEXT,

    CONSTRAINT "LigneArret_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Arret_cityId_idx" ON "Arret"("cityId");

-- CreateIndex
CREATE UNIQUE INDEX "Arret_cityId_nom_key" ON "Arret"("cityId", "nom");

-- CreateIndex
CREATE INDEX "LigneReseau_cooperativeId_idx" ON "LigneReseau"("cooperativeId");

-- CreateIndex
CREATE UNIQUE INDEX "LigneReseau_cooperativeId_code_key" ON "LigneReseau"("cooperativeId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "ZoneTarifaire_ligneId_nom_key" ON "ZoneTarifaire"("ligneId", "nom");

-- CreateIndex
CREATE UNIQUE INDEX "LigneArret_ligneId_sens_ordre_key" ON "LigneArret"("ligneId", "sens", "ordre");

-- CreateIndex
CREATE UNIQUE INDEX "LigneArret_ligneId_sens_arretId_key" ON "LigneArret"("ligneId", "sens", "arretId");

-- AddForeignKey
ALTER TABLE "Arret" ADD CONSTRAINT "Arret_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "City"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Arret" ADD CONSTRAINT "Arret_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LigneReseau" ADD CONSTRAINT "LigneReseau_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LigneReseau" ADD CONSTRAINT "LigneReseau_villeDepartId_fkey" FOREIGN KEY ("villeDepartId") REFERENCES "City"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LigneReseau" ADD CONSTRAINT "LigneReseau_villeArriveeId_fkey" FOREIGN KEY ("villeArriveeId") REFERENCES "City"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ZoneTarifaire" ADD CONSTRAINT "ZoneTarifaire_ligneId_fkey" FOREIGN KEY ("ligneId") REFERENCES "LigneReseau"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LigneArret" ADD CONSTRAINT "LigneArret_ligneId_fkey" FOREIGN KEY ("ligneId") REFERENCES "LigneReseau"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LigneArret" ADD CONSTRAINT "LigneArret_arretId_fkey" FOREIGN KEY ("arretId") REFERENCES "Arret"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LigneArret" ADD CONSTRAINT "LigneArret_zoneId_fkey" FOREIGN KEY ("zoneId") REFERENCES "ZoneTarifaire"("id") ON DELETE SET NULL ON UPDATE CASCADE;
