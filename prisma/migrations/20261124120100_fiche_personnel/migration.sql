-- CreateEnum
CREATE TYPE "SensPassage" AS ENUM ('ENTREE', 'SORTIE', 'CONTROLE');


-- DropForeignKey
ALTER TABLE "CarteEpass" DROP CONSTRAINT "CarteEpass_cooperativeId_fkey";

-- DropForeignKey
ALTER TABLE "MembreDocument" DROP CONSTRAINT "MembreDocument_cooperativeId_fkey";

-- AlterTable
ALTER TABLE "CarteEpass" ADD COLUMN     "organisationId" TEXT,
ADD COLUMN     "partenaireId" TEXT,
ALTER COLUMN "cooperativeId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "MembreDocument" ADD COLUMN     "organisationId" TEXT,
ADD COLUMN     "partenaireId" TEXT,
ALTER COLUMN "cooperativeId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "ModeleEquipe" ADD COLUMN     "besoins" JSONB NOT NULL DEFAULT '[]';

-- AlterTable
ALTER TABLE "Personnel" ADD COLUMN     "adresse" TEXT,
ADD COLUMN     "cin" TEXT,
ADD COLUMN     "contactUrgence" TEXT,
ADD COLUMN     "dateEntree" TIMESTAMP(3),
ADD COLUMN     "dateNaissance" TIMESTAMP(3),
ADD COLUMN     "equipe" TEXT,
ADD COLUMN     "matricule" TEXT,
ADD COLUMN     "note" TEXT,
ADD COLUMN     "photo" TEXT,
ADD COLUMN     "typeContrat" TEXT;

-- CreateTable
CREATE TABLE "PassageBadge" (
    "id" TEXT NOT NULL,
    "carteId" TEXT NOT NULL,
    "titulaireType" "TitulaireEpass" NOT NULL,
    "titulaireId" TEXT NOT NULL,
    "titulaireNom" TEXT NOT NULL,
    "sens" "SensPassage" NOT NULL,
    "lieuPartenaireId" TEXT,
    "lieuOrganisationId" TEXT,
    "lieuNom" TEXT NOT NULL,
    "auteurNom" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PassageBadge_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PassageBadge_titulaireType_titulaireId_createdAt_idx" ON "PassageBadge"("titulaireType", "titulaireId", "createdAt");

-- CreateIndex
CREATE INDEX "PassageBadge_lieuOrganisationId_createdAt_idx" ON "PassageBadge"("lieuOrganisationId", "createdAt");

-- CreateIndex
CREATE INDEX "PassageBadge_lieuPartenaireId_createdAt_idx" ON "PassageBadge"("lieuPartenaireId", "createdAt");

-- AddForeignKey
ALTER TABLE "CarteEpass" ADD CONSTRAINT "CarteEpass_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MembreDocument" ADD CONSTRAINT "MembreDocument_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PassageBadge" ADD CONSTRAINT "PassageBadge_carteId_fkey" FOREIGN KEY ("carteId") REFERENCES "CarteEpass"("id") ON DELETE CASCADE ON UPDATE CASCADE;

