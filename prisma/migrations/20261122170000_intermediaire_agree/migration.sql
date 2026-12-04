-- CreateEnum
CREATE TYPE "AgrementStatut" AS ENUM ('EN_COURS', 'AGREE', 'SUSPENDU');

-- AlterTable
ALTER TABLE "AccordDistribution" ADD COLUMN     "agrementReference" TEXT,
ADD COLUMN     "agrementStatut" "AgrementStatut" NOT NULL DEFAULT 'EN_COURS',
ADD COLUMN     "mandataireId" TEXT;

-- AlterTable
ALTER TABLE "Organisation" ADD COLUMN     "maisonMereId" TEXT;

-- AddForeignKey
ALTER TABLE "Organisation" ADD CONSTRAINT "Organisation_maisonMereId_fkey" FOREIGN KEY ("maisonMereId") REFERENCES "Organisation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccordDistribution" ADD CONSTRAINT "AccordDistribution_mandataireId_fkey" FOREIGN KEY ("mandataireId") REFERENCES "Organisation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

