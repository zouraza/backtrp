-- CreateEnum
CREATE TYPE "QuitusStatut" AS ENUM ('A_CONTROLER', 'VALIDE', 'REFUSE');

-- CreateEnum
CREATE TYPE "VersementStatut" AS ENUM ('A_VERSER', 'VERSE');

-- AlterTable
ALTER TABLE "Manifest" ADD COLUMN     "contenu" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "creePar" TEXT,
ADD COLUMN     "departureId" TEXT,
ADD COLUMN     "jeton" TEXT;

-- AlterTable
ALTER TABLE "PlanningDeparture" ADD COLUMN     "annuleMotif" TEXT,
ADD COLUMN     "annulePar" TEXT,
ADD COLUMN     "clotureLe" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Quitus" ADD COLUMN     "cooperativeId" TEXT,
ADD COLUMN     "demandeId" TEXT,
ADD COLUMN     "jeton" TEXT,
ADD COLUMN     "motifRefus" TEXT,
ADD COLUMN     "statut" "QuitusStatut" NOT NULL DEFAULT 'A_CONTROLER',
ADD COLUMN     "valideLe" TIMESTAMP(3),
ADD COLUMN     "validePar" TEXT,
ADD COLUMN     "vehiculeId" TEXT;

-- AlterTable
ALTER TABLE "Reservation" ADD COLUMN     "arretDescenteId" TEXT,
ADD COLUMN     "arretMonteeId" TEXT;

-- AlterTable
ALTER TABLE "ReservationPassager" ADD COLUMN     "cin" TEXT,
ADD COLUMN     "prenom" TEXT,
ADD COLUMN     "telephone" TEXT;

-- CreateTable
CREATE TABLE "DemandeVersement" (
    "id" TEXT NOT NULL,
    "numero" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "departureId" TEXT NOT NULL,
    "manifestId" TEXT,
    "vehiculeId" TEXT NOT NULL,
    "modeleId" TEXT,
    "modeleNom" TEXT,
    "payeur" TEXT NOT NULL,
    "nbPassagers" INTEGER NOT NULL,
    "recette" INTEGER NOT NULL,
    "repartition" JSONB NOT NULL,
    "statut" "VersementStatut" NOT NULL DEFAULT 'A_VERSER',
    "reference" TEXT,
    "versePar" TEXT,
    "verseLe" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DemandeVersement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DemandeVersement_numero_key" ON "DemandeVersement"("numero");

-- CreateIndex
CREATE UNIQUE INDEX "DemandeVersement_departureId_key" ON "DemandeVersement"("departureId");

-- CreateIndex
CREATE UNIQUE INDEX "DemandeVersement_manifestId_key" ON "DemandeVersement"("manifestId");

-- CreateIndex
CREATE INDEX "DemandeVersement_cooperativeId_statut_idx" ON "DemandeVersement"("cooperativeId", "statut");

-- CreateIndex
CREATE UNIQUE INDEX "Manifest_departureId_key" ON "Manifest"("departureId");

-- CreateIndex
CREATE UNIQUE INDEX "Manifest_jeton_key" ON "Manifest"("jeton");

-- CreateIndex
CREATE UNIQUE INDEX "Quitus_demandeId_key" ON "Quitus"("demandeId");

-- CreateIndex
CREATE UNIQUE INDEX "Quitus_jeton_key" ON "Quitus"("jeton");

-- AddForeignKey
ALTER TABLE "Manifest" ADD CONSTRAINT "Manifest_departureId_fkey" FOREIGN KEY ("departureId") REFERENCES "PlanningDeparture"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quitus" ADD CONSTRAINT "Quitus_demandeId_fkey" FOREIGN KEY ("demandeId") REFERENCES "DemandeService"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reservation" ADD CONSTRAINT "Reservation_arretMonteeId_fkey" FOREIGN KEY ("arretMonteeId") REFERENCES "Arret"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reservation" ADD CONSTRAINT "Reservation_arretDescenteId_fkey" FOREIGN KEY ("arretDescenteId") REFERENCES "Arret"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DemandeVersement" ADD CONSTRAINT "DemandeVersement_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DemandeVersement" ADD CONSTRAINT "DemandeVersement_departureId_fkey" FOREIGN KEY ("departureId") REFERENCES "PlanningDeparture"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DemandeVersement" ADD CONSTRAINT "DemandeVersement_manifestId_fkey" FOREIGN KEY ("manifestId") REFERENCES "Manifest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

