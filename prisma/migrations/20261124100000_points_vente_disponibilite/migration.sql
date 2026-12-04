-- AlterTable
ALTER TABLE "ModeleEquipe" ADD COLUMN     "pointVenteId" TEXT;

-- AlterTable
ALTER TABLE "ModelePrestation" ADD COLUMN     "pointVenteId" TEXT;

-- AlterTable
ALTER TABLE "OffrePartenaire" ADD COLUMN     "tousPointsVente" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "OperationService" ADD COLUMN     "tousPointsVente" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "Personnel" ADD COLUMN     "pointVenteId" TEXT;

-- AlterTable
ALTER TABLE "TacheEquipe" ADD COLUMN     "pointVenteId" TEXT;

-- CreateTable
CREATE TABLE "_offrePointsVente" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,

    CONSTRAINT "_offrePointsVente_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateIndex
CREATE INDEX "_offrePointsVente_B_index" ON "_offrePointsVente"("B");

-- AddForeignKey
ALTER TABLE "Personnel" ADD CONSTRAINT "Personnel_pointVenteId_fkey" FOREIGN KEY ("pointVenteId") REFERENCES "PointVente"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModeleEquipe" ADD CONSTRAINT "ModeleEquipe_pointVenteId_fkey" FOREIGN KEY ("pointVenteId") REFERENCES "PointVente"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TacheEquipe" ADD CONSTRAINT "TacheEquipe_pointVenteId_fkey" FOREIGN KEY ("pointVenteId") REFERENCES "PointVente"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModelePrestation" ADD CONSTRAINT "ModelePrestation_pointVenteId_fkey" FOREIGN KEY ("pointVenteId") REFERENCES "PointVente"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_offrePointsVente" ADD CONSTRAINT "_offrePointsVente_A_fkey" FOREIGN KEY ("A") REFERENCES "OffrePartenaire"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_offrePointsVente" ADD CONSTRAINT "_offrePointsVente_B_fkey" FOREIGN KEY ("B") REFERENCES "PointVente"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Données : une opération reliée à une partie seulement des points de vente actifs de son partenaire
-- reste limitée à ces points de vente ; les autres sont disponibles partout.
UPDATE "OperationService" o SET "tousPointsVente" = false
WHERE EXISTS (SELECT 1 FROM "_OperationServiceToPointVente" l WHERE l."A" = o.id)
  AND (SELECT count(*) FROM "_OperationServiceToPointVente" l JOIN "PointVente" p ON p.id = l."B" WHERE l."A" = o.id AND p.actif)
    < (SELECT count(*) FROM "PointVente" p WHERE p."partenaireId" = o."partenaireId" AND p.actif);
