-- CreateEnum
CREATE TYPE "TypeTiersApi" AS ENUM ('SITE_WEB', 'APPLICATION_MOBILE', 'AGENCE_VOYAGE', 'AGREGATEUR', 'HOTEL', 'AUTRE');

-- CreateEnum
CREATE TYPE "FactureApiStatut" AS ENUM ('EMISE', 'PAYEE', 'ANNULEE');

-- AlterTable
ALTER TABLE "ApiClient" ADD COLUMN     "appelsInclus" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "commissionPct" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN     "contactEmail" TEXT,
ADD COLUMN     "contactNom" TEXT,
ADD COLUMN     "contactTelephone" TEXT,
ADD COLUMN     "forfaitMensuel" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "ipAutorisees" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "limiteMinute" INTEGER NOT NULL DEFAULT 120,
ADD COLUMN     "modesPaiement" "ModeReglement"[] DEFAULT ARRAY[]::"ModeReglement"[],
ADD COLUMN     "motifSuspension" TEXT,
ADD COLUMN     "notes" TEXT,
ADD COLUMN     "prixMilleAppels" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "prixReservation" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "quotaJour" INTEGER,
ADD COLUMN     "siteUrl" TEXT,
ADD COLUMN     "type" "TypeTiersApi" NOT NULL DEFAULT 'SITE_WEB';

-- CreateTable
CREATE TABLE "ApiAppel" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "methode" TEXT NOT NULL,
    "route" TEXT NOT NULL,
    "statut" INTEGER NOT NULL,
    "dureeMs" INTEGER NOT NULL,
    "ip" TEXT,
    "erreur" TEXT,

    CONSTRAINT "ApiAppel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FactureApi" (
    "id" TEXT NOT NULL,
    "numero" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "periode" TEXT NOT NULL,
    "lignes" JSONB NOT NULL,
    "montant" INTEGER NOT NULL,
    "statut" "FactureApiStatut" NOT NULL DEFAULT 'EMISE',
    "emiseLe" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "echeance" TIMESTAMP(3),
    "payeeLe" TIMESTAMP(3),
    "reference" TEXT,
    "creePar" TEXT,

    CONSTRAINT "FactureApi_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ApiAppel_clientId_date_idx" ON "ApiAppel"("clientId", "date");

-- CreateIndex
CREATE INDEX "ApiAppel_date_idx" ON "ApiAppel"("date");

-- CreateIndex
CREATE UNIQUE INDEX "FactureApi_numero_key" ON "FactureApi"("numero");

-- CreateIndex
CREATE UNIQUE INDEX "FactureApi_clientId_periode_key" ON "FactureApi"("clientId", "periode");

-- AddForeignKey
ALTER TABLE "ApiAppel" ADD CONSTRAINT "ApiAppel_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "ApiClient"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FactureApi" ADD CONSTRAINT "FactureApi_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "ApiClient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

