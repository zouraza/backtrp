-- CreateEnum
CREATE TYPE "DemandeRetourStatut" AS ENUM ('SOUMISE', 'ACCEPTEE', 'REFUSEE');

-- AlterTable
ALTER TABLE "Chauffeur" ADD COLUMN     "codeReferentiel" TEXT;

-- AlterTable
ALTER TABLE "Cooperative" ADD COLUMN     "codeReferentiel" TEXT;

-- AlterTable
ALTER TABLE "LigneReseau" ADD COLUMN     "retourActif" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "DemandeRetour" (
    "id" TEXT NOT NULL,
    "ligneId" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "statut" "DemandeRetourStatut" NOT NULL DEFAULT 'SOUMISE',
    "message" TEXT,
    "reponse" TEXT,
    "demandePar" TEXT,
    "traitePar" TEXT,
    "traiteLe" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DemandeRetour_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DemandeRetour_organisationId_statut_idx" ON "DemandeRetour"("organisationId", "statut");

-- CreateIndex
CREATE INDEX "DemandeRetour_cooperativeId_idx" ON "DemandeRetour"("cooperativeId");

-- CreateIndex
CREATE UNIQUE INDEX "Chauffeur_codeReferentiel_key" ON "Chauffeur"("codeReferentiel");

-- CreateIndex
CREATE UNIQUE INDEX "Cooperative_codeReferentiel_key" ON "Cooperative"("codeReferentiel");

-- AddForeignKey
ALTER TABLE "DemandeRetour" ADD CONSTRAINT "DemandeRetour_ligneId_fkey" FOREIGN KEY ("ligneId") REFERENCES "LigneReseau"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DemandeRetour" ADD CONSTRAINT "DemandeRetour_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DemandeRetour" ADD CONSTRAINT "DemandeRetour_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

