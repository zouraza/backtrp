-- AlterTable
ALTER TABLE "PayProduit" ADD COLUMN     "description" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "libelleCourt" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "libelleCourtManuel" BOOLEAN NOT NULL DEFAULT false;
