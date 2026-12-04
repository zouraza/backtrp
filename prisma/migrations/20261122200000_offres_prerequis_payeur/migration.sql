-- CreateEnum
CREATE TYPE "PayeurCommission" AS ENUM ('PARTENAIRE', 'MANDATAIRE');

-- AlterTable
ALTER TABLE "AccordDistribution" ADD COLUMN     "commissionCoopPar" "PayeurCommission" NOT NULL DEFAULT 'MANDATAIRE';

-- AlterTable
ALTER TABLE "OperationService" ADD COLUMN     "prerequisId" TEXT;

-- CreateTable
CREATE TABLE "_offreOperations" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,

    CONSTRAINT "_offreOperations_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateIndex
CREATE INDEX "_offreOperations_B_index" ON "_offreOperations"("B");

-- AddForeignKey
ALTER TABLE "OperationService" ADD CONSTRAINT "OperationService_prerequisId_fkey" FOREIGN KEY ("prerequisId") REFERENCES "OperationService"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_offreOperations" ADD CONSTRAINT "_offreOperations_A_fkey" FOREIGN KEY ("A") REFERENCES "OffrePartenaire"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_offreOperations" ADD CONSTRAINT "_offreOperations_B_fkey" FOREIGN KEY ("B") REFERENCES "OperationService"("id") ON DELETE CASCADE ON UPDATE CASCADE;

