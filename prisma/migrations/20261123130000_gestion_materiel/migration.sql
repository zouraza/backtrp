-- CreateEnum
CREATE TYPE "CategorieMateriel" AS ENUM ('TPE', 'TABLETTE', 'ECRAN', 'IMPRIMANTE', 'BORNE', 'ROUTEUR', 'LECTEUR_CARTE', 'ACCESSOIRE', 'AUTRE');

-- CreateEnum
CREATE TYPE "StatutMateriel" AS ENUM ('EN_STOCK', 'INSTALLE', 'EN_REPARATION', 'HORS_SERVICE', 'PERDU');

-- CreateEnum
CREATE TYPE "EmplacementMateriel" AS ENUM ('STOCK', 'ORGANISATION', 'VEHICULE', 'POINT_VENTE_COOP', 'POINT_VENTE_PARTENAIRE');

-- CreateEnum
CREATE TYPE "ProprieteMateriel" AS ENUM ('CPP', 'ORGANISATION', 'COOPERATIVE', 'PARTENAIRE');

-- CreateEnum
CREATE TYPE "TypeMouvementMateriel" AS ENUM ('ENTREE', 'SORTIE', 'INSTALLATION', 'TRANSFERT', 'RETOUR', 'REPARATION', 'REBUT', 'PERTE');

-- CreateEnum
CREATE TYPE "StatutCommandeMateriel" AS ENUM ('DEMANDEE', 'VALIDEE', 'LIVREE', 'REFUSEE', 'ANNULEE');

-- CreateEnum
CREATE TYPE "ModeCommandeMateriel" AS ENUM ('VENTE', 'LOCATION', 'MISE_A_DISPOSITION');

-- CreateEnum
CREATE TYPE "DemandeurMateriel" AS ENUM ('COOPERATIVE', 'PARTENAIRE', 'ORGANISATION', 'CPP');

-- AlterTable
ALTER TABLE "OperationService" ADD COLUMN     "articleMaterielId" TEXT;

-- CreateTable
CREATE TABLE "ArticleMateriel" (
    "id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "libelle" TEXT NOT NULL,
    "categorie" "CategorieMateriel" NOT NULL,
    "marque" TEXT,
    "modele" TEXT,
    "description" TEXT,
    "suiviSerie" BOOLEAN NOT NULL DEFAULT true,
    "prixAchat" INTEGER,
    "prixVente" INTEGER,
    "prixLocationMois" INTEGER,
    "seuilAlerte" INTEGER NOT NULL DEFAULT 0,
    "vendeurId" TEXT,
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ArticleMateriel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Materiel" (
    "id" TEXT NOT NULL,
    "articleId" TEXT NOT NULL,
    "numeroSerie" TEXT NOT NULL,
    "statut" "StatutMateriel" NOT NULL DEFAULT 'EN_STOCK',
    "emplacement" "EmplacementMateriel" NOT NULL DEFAULT 'STOCK',
    "organisationId" TEXT,
    "cooperativeId" TEXT,
    "vehiculeId" TEXT,
    "arretId" TEXT,
    "pointVenteId" TEXT,
    "partenaireId" TEXT,
    "lieu" TEXT,
    "propriete" "ProprieteMateriel" NOT NULL DEFAULT 'CPP',
    "installeLe" TIMESTAMP(3),
    "garantieJusquA" TIMESTAMP(3),
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Materiel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MouvementMateriel" (
    "id" TEXT NOT NULL,
    "type" "TypeMouvementMateriel" NOT NULL,
    "articleId" TEXT NOT NULL,
    "materielId" TEXT,
    "quantite" INTEGER NOT NULL DEFAULT 1,
    "depuis" TEXT,
    "vers" TEXT,
    "commandeId" TEXT,
    "reference" TEXT,
    "motif" TEXT,
    "prixUnitaire" INTEGER,
    "auteur" TEXT,
    "date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MouvementMateriel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommandeMateriel" (
    "id" TEXT NOT NULL,
    "numero" TEXT NOT NULL,
    "statut" "StatutCommandeMateriel" NOT NULL DEFAULT 'DEMANDEE',
    "mode" "ModeCommandeMateriel" NOT NULL DEFAULT 'VENTE',
    "demandeur" "DemandeurMateriel" NOT NULL,
    "cooperativeId" TEXT,
    "partenaireId" TEXT,
    "organisationId" TEXT,
    "vendeurId" TEXT,
    "demandeServiceId" TEXT,
    "emplacement" "EmplacementMateriel" NOT NULL,
    "vehiculeId" TEXT,
    "arretId" TEXT,
    "pointVenteId" TEXT,
    "lieu" TEXT,
    "commentaire" TEXT,
    "montant" INTEGER NOT NULL DEFAULT 0,
    "motifRefus" TEXT,
    "creePar" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "valideeLe" TIMESTAMP(3),
    "livreeLe" TIMESTAMP(3),

    CONSTRAINT "CommandeMateriel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommandeMaterielLigne" (
    "id" TEXT NOT NULL,
    "commandeId" TEXT NOT NULL,
    "articleId" TEXT NOT NULL,
    "quantite" INTEGER NOT NULL,
    "prixUnitaire" INTEGER NOT NULL DEFAULT 0,
    "livree" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "CommandeMaterielLigne_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ArticleMateriel_reference_key" ON "ArticleMateriel"("reference");

-- CreateIndex
CREATE UNIQUE INDEX "Materiel_numeroSerie_key" ON "Materiel"("numeroSerie");

-- CreateIndex
CREATE INDEX "Materiel_cooperativeId_idx" ON "Materiel"("cooperativeId");

-- CreateIndex
CREATE INDEX "Materiel_partenaireId_idx" ON "Materiel"("partenaireId");

-- CreateIndex
CREATE INDEX "Materiel_organisationId_idx" ON "Materiel"("organisationId");

-- CreateIndex
CREATE INDEX "MouvementMateriel_articleId_date_idx" ON "MouvementMateriel"("articleId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "CommandeMateriel_numero_key" ON "CommandeMateriel"("numero");

-- CreateIndex
CREATE UNIQUE INDEX "CommandeMateriel_demandeServiceId_key" ON "CommandeMateriel"("demandeServiceId");

-- AddForeignKey
ALTER TABLE "OperationService" ADD CONSTRAINT "OperationService_articleMaterielId_fkey" FOREIGN KEY ("articleMaterielId") REFERENCES "ArticleMateriel"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArticleMateriel" ADD CONSTRAINT "ArticleMateriel_vendeurId_fkey" FOREIGN KEY ("vendeurId") REFERENCES "Organisation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Materiel" ADD CONSTRAINT "Materiel_articleId_fkey" FOREIGN KEY ("articleId") REFERENCES "ArticleMateriel"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Materiel" ADD CONSTRAINT "Materiel_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Materiel" ADD CONSTRAINT "Materiel_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Materiel" ADD CONSTRAINT "Materiel_vehiculeId_fkey" FOREIGN KEY ("vehiculeId") REFERENCES "Vehicule"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Materiel" ADD CONSTRAINT "Materiel_arretId_fkey" FOREIGN KEY ("arretId") REFERENCES "Arret"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Materiel" ADD CONSTRAINT "Materiel_pointVenteId_fkey" FOREIGN KEY ("pointVenteId") REFERENCES "PointVente"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Materiel" ADD CONSTRAINT "Materiel_partenaireId_fkey" FOREIGN KEY ("partenaireId") REFERENCES "Partenaire"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MouvementMateriel" ADD CONSTRAINT "MouvementMateriel_articleId_fkey" FOREIGN KEY ("articleId") REFERENCES "ArticleMateriel"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MouvementMateriel" ADD CONSTRAINT "MouvementMateriel_materielId_fkey" FOREIGN KEY ("materielId") REFERENCES "Materiel"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MouvementMateriel" ADD CONSTRAINT "MouvementMateriel_commandeId_fkey" FOREIGN KEY ("commandeId") REFERENCES "CommandeMateriel"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommandeMateriel" ADD CONSTRAINT "CommandeMateriel_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommandeMateriel" ADD CONSTRAINT "CommandeMateriel_partenaireId_fkey" FOREIGN KEY ("partenaireId") REFERENCES "Partenaire"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommandeMateriel" ADD CONSTRAINT "CommandeMateriel_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommandeMateriel" ADD CONSTRAINT "CommandeMateriel_vendeurId_fkey" FOREIGN KEY ("vendeurId") REFERENCES "Organisation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommandeMateriel" ADD CONSTRAINT "CommandeMateriel_demandeServiceId_fkey" FOREIGN KEY ("demandeServiceId") REFERENCES "DemandeService"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommandeMaterielLigne" ADD CONSTRAINT "CommandeMaterielLigne_commandeId_fkey" FOREIGN KEY ("commandeId") REFERENCES "CommandeMateriel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommandeMaterielLigne" ADD CONSTRAINT "CommandeMaterielLigne_articleId_fkey" FOREIGN KEY ("articleId") REFERENCES "ArticleMateriel"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

