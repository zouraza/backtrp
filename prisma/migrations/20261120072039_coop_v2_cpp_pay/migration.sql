-- CreateEnum
CREATE TYPE "Beneficiaire" AS ENUM ('PROPRIETAIRE', 'COOPERATIVE', 'CHAUFFEUR');

-- CreateEnum
CREATE TYPE "ModePaiement" AS ENUM ('ESPECES', 'MOBILE_MONEY', 'VIREMENT');

-- CreateEnum
CREATE TYPE "Frequence" AS ENUM ('PAR_DEPART', 'JOURNALIER', 'HEBDOMADAIRE', 'MENSUEL');

-- CreateEnum
CREATE TYPE "CommissionType" AS ENUM ('GUICHET', 'REVENDEUR_GARE', 'COOPERATIVE', 'EN_LIGNE', 'RESEAU_CPP');

-- CreateEnum
CREATE TYPE "CommissionMode" AS ENUM ('POURCENTAGE', 'MONTANT_FIXE');

-- CreateEnum
CREATE TYPE "CanalVente" AS ENUM ('GARE', 'EN_LIGNE', 'TOUS');

-- CreateEnum
CREATE TYPE "TypePrix" AS ENUM ('ENFANT', 'STANDARD', 'HAUTE_SAISON');

-- CreateEnum
CREATE TYPE "PayStatut" AS ENUM ('PUBLIE', 'RETIRE');

-- AlterTable
ALTER TABLE "Cooperative" ADD COLUMN     "conditionsAccepteesLe" TIMESTAMP(3),
ADD COLUMN     "conditionsAccepteesPar" TEXT,
ADD COLUMN     "conditionsAccepteesVersion" INTEGER,
ADD COLUMN     "dateCreation" TIMESTAMP(3),
ADD COLUMN     "description" TEXT,
ADD COLUMN     "nif" TEXT,
ADD COLUMN     "numeroAgrement" TEXT,
ADD COLUMN     "responsableNom" TEXT,
ADD COLUMN     "responsableTelephone" TEXT,
ADD COLUMN     "sigle" TEXT,
ADD COLUMN     "siteWeb" TEXT,
ADD COLUMN     "stat" TEXT,
ADD COLUMN     "typesLignes" "LigneType"[],
ADD COLUMN     "venteEnLigneActive" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "LigneReseau" ADD COLUMN     "venteEnLigne" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "ModeleVersement" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "nom" TEXT NOT NULL,
    "beneficiaire" "Beneficiaire" NOT NULL,
    "mode" "ModePaiement" NOT NULL,
    "operateur" TEXT,
    "frequence" "Frequence" NOT NULL,
    "jour" INTEGER,
    "delaiJours" INTEGER NOT NULL DEFAULT 0,
    "minimum" INTEGER,
    "commentaire" TEXT,
    "parDefaut" BOOLEAN NOT NULL DEFAULT false,
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ModeleVersement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Commission" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "type" "CommissionType" NOT NULL,
    "mode" "CommissionMode" NOT NULL,
    "valeur" DOUBLE PRECISION NOT NULL,
    "canal" "CanalVente" NOT NULL,
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "modifiePar" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Commission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConditionsVente" (
    "id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "titre" TEXT NOT NULL,
    "contenu" TEXT NOT NULL,
    "publieLe" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publiePar" TEXT,

    CONSTRAINT "ConditionsVente_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TarifMatrice" (
    "id" TEXT NOT NULL,
    "ligneId" TEXT NOT NULL,
    "zoneDepartId" TEXT NOT NULL,
    "zoneArriveeId" TEXT NOT NULL,
    "prixEnfant" INTEGER NOT NULL,
    "prixStandard" INTEGER NOT NULL,
    "prixHauteSaison" INTEGER NOT NULL,

    CONSTRAINT "TarifMatrice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CategorieVente" (
    "id" TEXT NOT NULL,
    "nom" TEXT NOT NULL,
    "typePrix" "TypePrix" NOT NULL,
    "couleur" TEXT,
    "dateDebut" TIMESTAMP(3),
    "dateFin" TIMESTAMP(3),
    "ordre" INTEGER NOT NULL DEFAULT 0,
    "actif" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "CategorieVente_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayProduit" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "ligneId" TEXT NOT NULL,
    "gareDepartId" TEXT NOT NULL,
    "zoneDepartId" TEXT NOT NULL,
    "zoneArriveeId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "libelle" TEXT NOT NULL,
    "prixEnfant" INTEGER NOT NULL,
    "prixStandard" INTEGER NOT NULL,
    "prixHauteSaison" INTEGER NOT NULL,
    "statut" "PayStatut" NOT NULL DEFAULT 'PUBLIE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "publieLe" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayProduit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ModeleVersement_cooperativeId_nom_key" ON "ModeleVersement"("cooperativeId", "nom");

-- CreateIndex
CREATE UNIQUE INDEX "Commission_cooperativeId_type_key" ON "Commission"("cooperativeId", "type");

-- CreateIndex
CREATE UNIQUE INDEX "ConditionsVente_version_key" ON "ConditionsVente"("version");

-- CreateIndex
CREATE UNIQUE INDEX "TarifMatrice_ligneId_zoneDepartId_zoneArriveeId_key" ON "TarifMatrice"("ligneId", "zoneDepartId", "zoneArriveeId");

-- CreateIndex
CREATE UNIQUE INDEX "CategorieVente_nom_key" ON "CategorieVente"("nom");

-- CreateIndex
CREATE UNIQUE INDEX "PayProduit_code_key" ON "PayProduit"("code");

-- CreateIndex
CREATE INDEX "PayProduit_cooperativeId_statut_idx" ON "PayProduit"("cooperativeId", "statut");

-- CreateIndex
CREATE UNIQUE INDEX "PayProduit_ligneId_zoneDepartId_zoneArriveeId_key" ON "PayProduit"("ligneId", "zoneDepartId", "zoneArriveeId");

-- AddForeignKey
ALTER TABLE "ModeleVersement" ADD CONSTRAINT "ModeleVersement_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Commission" ADD CONSTRAINT "Commission_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TarifMatrice" ADD CONSTRAINT "TarifMatrice_ligneId_fkey" FOREIGN KEY ("ligneId") REFERENCES "LigneReseau"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TarifMatrice" ADD CONSTRAINT "TarifMatrice_zoneDepartId_fkey" FOREIGN KEY ("zoneDepartId") REFERENCES "ZoneTarifaire"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TarifMatrice" ADD CONSTRAINT "TarifMatrice_zoneArriveeId_fkey" FOREIGN KEY ("zoneArriveeId") REFERENCES "ZoneTarifaire"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayProduit" ADD CONSTRAINT "PayProduit_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayProduit" ADD CONSTRAINT "PayProduit_ligneId_fkey" FOREIGN KEY ("ligneId") REFERENCES "LigneReseau"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayProduit" ADD CONSTRAINT "PayProduit_gareDepartId_fkey" FOREIGN KEY ("gareDepartId") REFERENCES "Arret"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayProduit" ADD CONSTRAINT "PayProduit_zoneDepartId_fkey" FOREIGN KEY ("zoneDepartId") REFERENCES "ZoneTarifaire"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayProduit" ADD CONSTRAINT "PayProduit_zoneArriveeId_fkey" FOREIGN KEY ("zoneArriveeId") REFERENCES "ZoneTarifaire"("id") ON DELETE CASCADE ON UPDATE CASCADE;
