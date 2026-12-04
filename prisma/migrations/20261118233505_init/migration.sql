-- CreateEnum
CREATE TYPE "Role" AS ENUM ('ADMIN', 'COOPERATIVE', 'AGENT', 'PROPRIETAIRE');

-- CreateEnum
CREATE TYPE "VehiculeStatut" AS ENUM ('DISPONIBLE', 'EN_SERVICE', 'MAINTENANCE', 'HORS_SERVICE');

-- CreateEnum
CREATE TYPE "DocumentType" AS ENUM ('ASSURANCE', 'LICENCE', 'CARTE_GRISE', 'VISITE_TECHNIQUE');

-- CreateEnum
CREATE TYPE "ProprietaireStatut" AS ENUM ('EN_ATTENTE', 'APPROUVE', 'REJETE');

-- CreateEnum
CREATE TYPE "ChauffeurStatut" AS ENUM ('ACTIF', 'INACTIF');

-- CreateEnum
CREATE TYPE "DepartureStatut" AS ENUM ('PREVU', 'AFFECTE', 'PARTI', 'ANNULE');

-- CreateEnum
CREATE TYPE "Jour" AS ENUM ('LUN', 'MAR', 'MER', 'JEU', 'VEN', 'SAM', 'DIM');

-- CreateTable
CREATE TABLE "Cooperative" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT,
    "address" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "logoUrl" TEXT,
    "catalogId" TEXT,
    "idAdelya" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Cooperative_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "role" "Role" NOT NULL,
    "displayName" TEXT,
    "mustChangePassword" BOOLEAN NOT NULL DEFAULT false,
    "cooperativeId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "City" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,

    CONSTRAINT "City_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TransportType" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "TransportType_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VehicleModel" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "transportTypeId" TEXT NOT NULL,
    "rangees" INTEGER NOT NULL,
    "placesParRangee" INTEGER[],
    "avant" TEXT,
    "capacite" INTEGER NOT NULL,

    CONSTRAINT "VehicleModel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Proprietaire" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "nom" TEXT NOT NULL,
    "email" TEXT,
    "telephone" TEXT,
    "cin" TEXT,
    "photoUrl" TEXT,
    "statut" "ProprietaireStatut" NOT NULL DEFAULT 'EN_ATTENTE',
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Proprietaire_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Vehicule" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "proprietaireId" TEXT,
    "numero" TEXT NOT NULL,
    "modeleId" TEXT,
    "placeMax" INTEGER NOT NULL,
    "statut" "VehiculeStatut" NOT NULL DEFAULT 'DISPONIBLE',
    "photoAvantUrl" TEXT,
    "photoArriereUrl" TEXT,
    "photoInterieurUrl" TEXT,
    "imei" TEXT,
    "wallet" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Vehicule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentVehicule" (
    "id" TEXT NOT NULL,
    "vehiculeId" TEXT NOT NULL,
    "type" "DocumentType" NOT NULL,
    "numero" TEXT,
    "dateDebut" TIMESTAMP(3),
    "dateValidite" TIMESTAMP(3) NOT NULL,
    "fichierUrl" TEXT,

    CONSTRAINT "DocumentVehicule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Chauffeur" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "nom" TEXT NOT NULL,
    "prenom" TEXT,
    "telephone" TEXT,
    "categoriePermis" TEXT,
    "numeroPermis" TEXT,
    "statut" "ChauffeurStatut" NOT NULL DEFAULT 'ACTIF',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Chauffeur_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CatalogProduct" (
    "id" TEXT NOT NULL,
    "payId" TEXT,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "price" INTEGER NOT NULL,
    "tvaRate" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "CatalogProduct_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Ligne" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "catalogProductId" TEXT NOT NULL,
    "origineId" TEXT NOT NULL,
    "destinationId" TEXT NOT NULL,
    "distanceKm" INTEGER NOT NULL,
    "color" TEXT,

    CONSTRAINT "Ligne_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ItineraryTemplate" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "ligneId" TEXT NOT NULL,
    "modeleId" TEXT,
    "heure" TEXT,
    "quotaSemaine" INTEGER NOT NULL,
    "quotaWeekend" INTEGER NOT NULL DEFAULT 0,
    "jours" "Jour"[],

    CONSTRAINT "ItineraryTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlanningDeparture" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "templateId" TEXT,
    "ligneId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "heure" TEXT,
    "slot" INTEGER NOT NULL DEFAULT 1,
    "vehiculeId" TEXT,
    "chauffeurId" TEXT,
    "statut" "DepartureStatut" NOT NULL DEFAULT 'PREVU',

    CONSTRAINT "PlanningDeparture_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Manifest" (
    "id" TEXT NOT NULL,
    "numero" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "vehiculeId" TEXT NOT NULL,
    "chauffeurId" TEXT NOT NULL,
    "ligneId" TEXT NOT NULL,
    "manifoldDay" DATE NOT NULL,
    "rotation" INTEGER NOT NULL DEFAULT 1,
    "departureDate" TIMESTAMP(3) NOT NULL,
    "passengerCount" INTEGER NOT NULL,
    "agentId" TEXT,

    CONSTRAINT "Manifest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Quitus" (
    "id" TEXT NOT NULL,
    "numero" TEXT NOT NULL,
    "manifestId" TEXT NOT NULL,
    "agentId" TEXT,
    "documentsChecked" JSONB NOT NULL,
    "physicalChecks" JSONB NOT NULL DEFAULT '[]',
    "customChecks" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Quitus_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Cooperative_name_key" ON "Cooperative"("name");

-- CreateIndex
CREATE UNIQUE INDEX "User_username_key" ON "User"("username");

-- CreateIndex
CREATE INDEX "User_cooperativeId_idx" ON "User"("cooperativeId");

-- CreateIndex
CREATE UNIQUE INDEX "City_name_key" ON "City"("name");

-- CreateIndex
CREATE UNIQUE INDEX "City_code_key" ON "City"("code");

-- CreateIndex
CREATE UNIQUE INDEX "TransportType_name_key" ON "TransportType"("name");

-- CreateIndex
CREATE UNIQUE INDEX "VehicleModel_name_key" ON "VehicleModel"("name");

-- CreateIndex
CREATE UNIQUE INDEX "Proprietaire_userId_key" ON "Proprietaire"("userId");

-- CreateIndex
CREATE INDEX "Proprietaire_cooperativeId_idx" ON "Proprietaire"("cooperativeId");

-- CreateIndex
CREATE UNIQUE INDEX "Vehicule_numero_key" ON "Vehicule"("numero");

-- CreateIndex
CREATE INDEX "Vehicule_cooperativeId_idx" ON "Vehicule"("cooperativeId");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentVehicule_vehiculeId_type_key" ON "DocumentVehicule"("vehiculeId", "type");

-- CreateIndex
CREATE INDEX "Chauffeur_cooperativeId_idx" ON "Chauffeur"("cooperativeId");

-- CreateIndex
CREATE UNIQUE INDEX "CatalogProduct_payId_key" ON "CatalogProduct"("payId");

-- CreateIndex
CREATE INDEX "Ligne_cooperativeId_idx" ON "Ligne"("cooperativeId");

-- CreateIndex
CREATE UNIQUE INDEX "Ligne_cooperativeId_catalogProductId_key" ON "Ligne"("cooperativeId", "catalogProductId");

-- CreateIndex
CREATE UNIQUE INDEX "ItineraryTemplate_cooperativeId_ligneId_key" ON "ItineraryTemplate"("cooperativeId", "ligneId");

-- CreateIndex
CREATE INDEX "PlanningDeparture_cooperativeId_date_idx" ON "PlanningDeparture"("cooperativeId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "PlanningDeparture_cooperativeId_ligneId_date_slot_key" ON "PlanningDeparture"("cooperativeId", "ligneId", "date", "slot");

-- CreateIndex
CREATE UNIQUE INDEX "Manifest_numero_key" ON "Manifest"("numero");

-- CreateIndex
CREATE INDEX "Manifest_cooperativeId_manifoldDay_idx" ON "Manifest"("cooperativeId", "manifoldDay");

-- CreateIndex
CREATE UNIQUE INDEX "Manifest_vehiculeId_manifoldDay_rotation_key" ON "Manifest"("vehiculeId", "manifoldDay", "rotation");

-- CreateIndex
CREATE UNIQUE INDEX "Quitus_numero_key" ON "Quitus"("numero");

-- CreateIndex
CREATE UNIQUE INDEX "Quitus_manifestId_key" ON "Quitus"("manifestId");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VehicleModel" ADD CONSTRAINT "VehicleModel_transportTypeId_fkey" FOREIGN KEY ("transportTypeId") REFERENCES "TransportType"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Proprietaire" ADD CONSTRAINT "Proprietaire_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Proprietaire" ADD CONSTRAINT "Proprietaire_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Vehicule" ADD CONSTRAINT "Vehicule_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Vehicule" ADD CONSTRAINT "Vehicule_proprietaireId_fkey" FOREIGN KEY ("proprietaireId") REFERENCES "Proprietaire"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Vehicule" ADD CONSTRAINT "Vehicule_modeleId_fkey" FOREIGN KEY ("modeleId") REFERENCES "VehicleModel"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentVehicule" ADD CONSTRAINT "DocumentVehicule_vehiculeId_fkey" FOREIGN KEY ("vehiculeId") REFERENCES "Vehicule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Chauffeur" ADD CONSTRAINT "Chauffeur_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Ligne" ADD CONSTRAINT "Ligne_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Ligne" ADD CONSTRAINT "Ligne_catalogProductId_fkey" FOREIGN KEY ("catalogProductId") REFERENCES "CatalogProduct"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Ligne" ADD CONSTRAINT "Ligne_origineId_fkey" FOREIGN KEY ("origineId") REFERENCES "City"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Ligne" ADD CONSTRAINT "Ligne_destinationId_fkey" FOREIGN KEY ("destinationId") REFERENCES "City"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ItineraryTemplate" ADD CONSTRAINT "ItineraryTemplate_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ItineraryTemplate" ADD CONSTRAINT "ItineraryTemplate_ligneId_fkey" FOREIGN KEY ("ligneId") REFERENCES "Ligne"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ItineraryTemplate" ADD CONSTRAINT "ItineraryTemplate_modeleId_fkey" FOREIGN KEY ("modeleId") REFERENCES "VehicleModel"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanningDeparture" ADD CONSTRAINT "PlanningDeparture_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanningDeparture" ADD CONSTRAINT "PlanningDeparture_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "ItineraryTemplate"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanningDeparture" ADD CONSTRAINT "PlanningDeparture_ligneId_fkey" FOREIGN KEY ("ligneId") REFERENCES "Ligne"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanningDeparture" ADD CONSTRAINT "PlanningDeparture_vehiculeId_fkey" FOREIGN KEY ("vehiculeId") REFERENCES "Vehicule"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanningDeparture" ADD CONSTRAINT "PlanningDeparture_chauffeurId_fkey" FOREIGN KEY ("chauffeurId") REFERENCES "Chauffeur"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Manifest" ADD CONSTRAINT "Manifest_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Manifest" ADD CONSTRAINT "Manifest_vehiculeId_fkey" FOREIGN KEY ("vehiculeId") REFERENCES "Vehicule"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Manifest" ADD CONSTRAINT "Manifest_chauffeurId_fkey" FOREIGN KEY ("chauffeurId") REFERENCES "Chauffeur"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Manifest" ADD CONSTRAINT "Manifest_ligneId_fkey" FOREIGN KEY ("ligneId") REFERENCES "Ligne"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quitus" ADD CONSTRAINT "Quitus_manifestId_fkey" FOREIGN KEY ("manifestId") REFERENCES "Manifest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
