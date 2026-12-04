-- AlterTable
ALTER TABLE "TypeDocument" ADD COLUMN     "alerteJours" INTEGER NOT NULL DEFAULT 30,
ADD COLUMN     "categoriesPartenaire" "PartenaireCategorie"[] DEFAULT ARRAY[]::"PartenaireCategorie"[],
ADD COLUMN     "exigeAuDepart" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "typesOrganisation" "OrganisationType"[] DEFAULT ARRAY[]::"OrganisationType"[];

-- CreateTable
CREATE TABLE "DocumentEntite" (
    "id" TEXT NOT NULL,
    "titulaireType" "CibleDocument" NOT NULL,
    "titulaireId" TEXT NOT NULL,
    "typeDocumentId" TEXT,
    "libelle" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "numero" TEXT,
    "dateDebut" TIMESTAMP(3),
    "dateValidite" TIMESTAMP(3),
    "fichier" TEXT,
    "commentaire" TEXT,
    "auteurNom" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentEntite_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DocumentEntite_fichier_key" ON "DocumentEntite"("fichier");

-- CreateIndex
CREATE INDEX "DocumentEntite_titulaireType_titulaireId_idx" ON "DocumentEntite"("titulaireType", "titulaireId");

-- AddForeignKey
ALTER TABLE "DocumentEntite" ADD CONSTRAINT "DocumentEntite_typeDocumentId_fkey" FOREIGN KEY ("typeDocumentId") REFERENCES "TypeDocument"("id") ON DELETE SET NULL ON UPDATE CASCADE;

