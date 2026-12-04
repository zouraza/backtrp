-- CreateEnum
CREATE TYPE "ClasseVehicule" AS ENUM ('ECONOMIQUE', 'STANDARD', 'VIP');

-- CreateEnum
CREATE TYPE "EntiteVersement" AS ENUM ('COOPERATIVE', 'GARE');

-- CreateEnum
CREATE TYPE "AgendaType" AS ENUM ('INDISPONIBILITE', 'RENDEZ_VOUS');

-- CreateEnum
CREATE TYPE "OptionVoyageType" AS ENUM ('BAGAGE', 'DEPOT_ARRIVEE', 'RAMASSAGE', 'REPAS', 'AUTRE');

-- CreateEnum
CREATE TYPE "ReservationStatut" AS ENUM ('CONFIRMEE', 'ANNULEE');

-- CreateEnum
CREATE TYPE "CanalReservation" AS ENUM ('GUICHET', 'EN_LIGNE', 'RESEAU_CPP', 'API');

-- CreateEnum
CREATE TYPE "ModeReglement" AS ENUM ('PAIEMENT_DIFFERE', 'ESPECES', 'MOBILE_MONEY', 'VIREMENT', 'BON_ACHAT');

-- CreateEnum
CREATE TYPE "ReglementStatut" AS ENUM ('EN_ATTENTE', 'PAYE', 'REMBOURSE');

-- AlterTable
ALTER TABLE "Chauffeur" ADD COLUMN     "paiementMode" "ModePaiement",
ADD COLUMN     "paiementNumero" TEXT,
ADD COLUMN     "paiementOperateur" TEXT,
ADD COLUMN     "paiementTitulaire" TEXT;

-- AlterTable
ALTER TABLE "Commission" ADD COLUMN     "deduiteRecette" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "obligatoire" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "CommissionOrganisation" ADD COLUMN     "obligatoire" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "Cooperative" ADD COLUMN     "facebookUrl" TEXT,
ADD COLUMN     "mdpLongueurMin" INTEGER NOT NULL DEFAULT 8,
ADD COLUMN     "paiementMode" "ModePaiement",
ADD COLUMN     "paiementNumero" TEXT,
ADD COLUMN     "paiementOperateur" TEXT,
ADD COLUMN     "paiementTitulaire" TEXT,
ADD COLUMN     "reseauCppActive" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "reseauCppActiveLe" TIMESTAMP(3),
ADD COLUMN     "reseauCppActivePar" TEXT,
ADD COLUMN     "reservationDelaiHeures" INTEGER NOT NULL DEFAULT 24,
ADD COLUMN     "reservationModesPaiement" "ModeReglement"[] DEFAULT ARRAY['ESPECES', 'MOBILE_MONEY', 'PAIEMENT_DIFFERE']::"ModeReglement"[],
ADD COLUMN     "sessionHeures" INTEGER NOT NULL DEFAULT 12;

-- AlterTable
ALTER TABLE "LigneReseau" ADD COLUMN     "libelleCourt" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "supplementPremium" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "ModeleVersement" ADD COLUMN     "partChauffeurMode" "CommissionMode" NOT NULL DEFAULT 'POURCENTAGE',
ADD COLUMN     "partChauffeurValeur" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN     "versementChauffeurActif" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "versementProprietaireActif" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Proprietaire" ADD COLUMN     "paiementMode" "ModePaiement",
ADD COLUMN     "paiementNumero" TEXT,
ADD COLUMN     "paiementOperateur" TEXT,
ADD COLUMN     "paiementTitulaire" TEXT;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "actif" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "derniereConnexion" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "VehicleModel" ADD COLUMN     "placesPremium" INTEGER[] DEFAULT ARRAY[]::INTEGER[];

-- AlterTable
ALTER TABLE "Vehicule" ADD COLUMN     "classe" "ClasseVehicule" NOT NULL DEFAULT 'STANDARD',
ADD COLUMN     "clim" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "confortPlus" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "entiteVersement" "EntiteVersement" NOT NULL DEFAULT 'COOPERATIVE',
ADD COLUMN     "organisationVersementId" TEXT;

-- CreateTable
CREATE TABLE "MembreAgenda" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "titulaireType" "TitulaireEpass" NOT NULL,
    "titulaireId" TEXT NOT NULL,
    "type" "AgendaType" NOT NULL,
    "titre" TEXT NOT NULL,
    "debut" TIMESTAMP(3) NOT NULL,
    "fin" TIMESTAMP(3) NOT NULL,
    "lieu" TEXT,
    "note" TEXT,
    "auteurNom" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MembreAgenda_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OptionVoyage" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "libelle" TEXT NOT NULL,
    "type" "OptionVoyageType" NOT NULL,
    "prix" INTEGER NOT NULL,
    "description" TEXT,
    "actif" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "OptionVoyage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Reservation" (
    "id" TEXT NOT NULL,
    "numero" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "departureId" TEXT NOT NULL,
    "ligneReseauId" TEXT,
    "date" DATE NOT NULL,
    "heure" TEXT,
    "villeDepartId" TEXT NOT NULL,
    "villeArriveeId" TEXT NOT NULL,
    "canal" "CanalReservation" NOT NULL,
    "source" TEXT,
    "apiClientId" TEXT,
    "clientNom" TEXT NOT NULL,
    "clientTelephone" TEXT NOT NULL,
    "clientEmail" TEXT,
    "statut" "ReservationStatut" NOT NULL DEFAULT 'CONFIRMEE',
    "modeReglement" "ModeReglement" NOT NULL,
    "reglementStatut" "ReglementStatut" NOT NULL DEFAULT 'EN_ATTENTE',
    "echeance" TIMESTAMP(3),
    "payeLe" TIMESTAMP(3),
    "reference" TEXT,
    "relances" INTEGER NOT NULL DEFAULT 0,
    "derniereRelance" TIMESTAMP(3),
    "hauteSaison" BOOLEAN NOT NULL DEFAULT false,
    "montantBillets" INTEGER NOT NULL,
    "montantOptions" INTEGER NOT NULL DEFAULT 0,
    "montantTotal" INTEGER NOT NULL,
    "creePar" TEXT,
    "annuleLe" TIMESTAMP(3),
    "annulePar" TEXT,
    "motifAnnulation" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Reservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReservationPassager" (
    "id" TEXT NOT NULL,
    "reservationId" TEXT NOT NULL,
    "departureId" TEXT,
    "siege" INTEGER NOT NULL,
    "nom" TEXT NOT NULL,
    "tarif" "TypePrix" NOT NULL,
    "premium" BOOLEAN NOT NULL DEFAULT false,
    "prix" INTEGER NOT NULL,

    CONSTRAINT "ReservationPassager_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReservationOption" (
    "id" TEXT NOT NULL,
    "reservationId" TEXT NOT NULL,
    "optionId" TEXT,
    "libelle" TEXT NOT NULL,
    "quantite" INTEGER NOT NULL,
    "prixUnitaire" INTEGER NOT NULL,
    "montant" INTEGER NOT NULL,

    CONSTRAINT "ReservationOption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApiClient" (
    "id" TEXT NOT NULL,
    "nom" TEXT NOT NULL,
    "prefixe" TEXT NOT NULL,
    "cleHash" TEXT NOT NULL,
    "cooperativeIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "appels" INTEGER NOT NULL DEFAULT 0,
    "dernierAppel" TIMESTAMP(3),
    "creePar" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApiClient_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MembreAgenda_titulaireType_titulaireId_debut_idx" ON "MembreAgenda"("titulaireType", "titulaireId", "debut");

-- CreateIndex
CREATE UNIQUE INDEX "OptionVoyage_cooperativeId_code_key" ON "OptionVoyage"("cooperativeId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "Reservation_numero_key" ON "Reservation"("numero");

-- CreateIndex
CREATE INDEX "Reservation_cooperativeId_date_idx" ON "Reservation"("cooperativeId", "date");

-- CreateIndex
CREATE INDEX "Reservation_departureId_idx" ON "Reservation"("departureId");

-- CreateIndex
CREATE UNIQUE INDEX "ReservationPassager_departureId_siege_key" ON "ReservationPassager"("departureId", "siege");

-- CreateIndex
CREATE UNIQUE INDEX "ApiClient_nom_key" ON "ApiClient"("nom");

-- CreateIndex
CREATE UNIQUE INDEX "ApiClient_prefixe_key" ON "ApiClient"("prefixe");

-- AddForeignKey
ALTER TABLE "Vehicule" ADD CONSTRAINT "Vehicule_organisationVersementId_fkey" FOREIGN KEY ("organisationVersementId") REFERENCES "Organisation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MembreAgenda" ADD CONSTRAINT "MembreAgenda_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OptionVoyage" ADD CONSTRAINT "OptionVoyage_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reservation" ADD CONSTRAINT "Reservation_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reservation" ADD CONSTRAINT "Reservation_departureId_fkey" FOREIGN KEY ("departureId") REFERENCES "PlanningDeparture"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reservation" ADD CONSTRAINT "Reservation_ligneReseauId_fkey" FOREIGN KEY ("ligneReseauId") REFERENCES "LigneReseau"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reservation" ADD CONSTRAINT "Reservation_villeDepartId_fkey" FOREIGN KEY ("villeDepartId") REFERENCES "City"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reservation" ADD CONSTRAINT "Reservation_villeArriveeId_fkey" FOREIGN KEY ("villeArriveeId") REFERENCES "City"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reservation" ADD CONSTRAINT "Reservation_apiClientId_fkey" FOREIGN KEY ("apiClientId") REFERENCES "ApiClient"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReservationPassager" ADD CONSTRAINT "ReservationPassager_reservationId_fkey" FOREIGN KEY ("reservationId") REFERENCES "Reservation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReservationPassager" ADD CONSTRAINT "ReservationPassager_departureId_fkey" FOREIGN KEY ("departureId") REFERENCES "PlanningDeparture"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReservationOption" ADD CONSTRAINT "ReservationOption_reservationId_fkey" FOREIGN KEY ("reservationId") REFERENCES "Reservation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReservationOption" ADD CONSTRAINT "ReservationOption_optionId_fkey" FOREIGN KEY ("optionId") REFERENCES "OptionVoyage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

