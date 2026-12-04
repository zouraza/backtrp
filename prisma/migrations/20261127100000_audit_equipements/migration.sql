-- CreateEnum
CREATE TYPE "ResultatControle" AS ENUM ('CONFORME', 'ANOMALIE', 'ABSENT');

-- AlterTable
ALTER TABLE "EquipementGare" ADD COLUMN     "dateAchat" TIMESTAMP(3),
ADD COLUMN     "modele" TEXT;

-- CreateTable
CREATE TABLE "AuditParc" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "agentNom" TEXT,
    "intitule" TEXT NOT NULL,
    "commentaire" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditParc_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ControleEquipement" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "equipementId" TEXT NOT NULL,
    "auditId" TEXT,
    "date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "agentNom" TEXT,
    "resultat" "ResultatControle" NOT NULL,
    "etatConstate" "EtatEquipement",
    "batteriePct" INTEGER,
    "accessoires" TEXT,
    "commentaire" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ControleEquipement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AuditParc_organisationId_date_idx" ON "AuditParc"("organisationId", "date");

-- CreateIndex
CREATE INDEX "ControleEquipement_equipementId_date_idx" ON "ControleEquipement"("equipementId", "date");

-- CreateIndex
CREATE INDEX "ControleEquipement_organisationId_date_idx" ON "ControleEquipement"("organisationId", "date");

-- AddForeignKey
ALTER TABLE "ControleEquipement" ADD CONSTRAINT "ControleEquipement_equipementId_fkey" FOREIGN KEY ("equipementId") REFERENCES "EquipementGare"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ControleEquipement" ADD CONSTRAINT "ControleEquipement_auditId_fkey" FOREIGN KEY ("auditId") REFERENCES "AuditParc"("id") ON DELETE CASCADE ON UPDATE CASCADE;

