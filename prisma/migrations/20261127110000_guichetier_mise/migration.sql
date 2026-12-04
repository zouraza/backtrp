-- AlterTable
ALTER TABLE "MiseADisposition" ADD COLUMN     "guichetierId" TEXT;

-- CreateIndex
CREATE INDEX "MiseADisposition_guichetierId_sortieLe_idx" ON "MiseADisposition"("guichetierId", "sortieLe");

-- AddForeignKey
ALTER TABLE "MiseADisposition" ADD CONSTRAINT "MiseADisposition_guichetierId_fkey" FOREIGN KEY ("guichetierId") REFERENCES "MembreBureau"("id") ON DELETE SET NULL ON UPDATE CASCADE;

