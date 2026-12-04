-- CreateEnum
CREATE TYPE "PartenaireCategorie" AS ENUM ('RELAIS', 'CARBURANT', 'ASSURANCE', 'PROTECTION_SOCIALE', 'SANTE', 'COLLECTIVITE', 'AUTRE');

-- CreateEnum
CREATE TYPE "OperationType" AS ENUM ('SOUSCRIPTION', 'RESILIATION', 'DEMANDE', 'DECLARATION');

-- CreateEnum
CREATE TYPE "CibleService" AS ENUM ('COOPERATIVE', 'CHAUFFEUR', 'PROPRIETAIRE', 'VEHICULE');

-- CreateEnum
CREATE TYPE "Periodicite" AS ENUM ('UNIQUE', 'MENSUELLE', 'TRIMESTRIELLE', 'ANNUELLE');

-- CreateEnum
CREATE TYPE "AdhesionStatut" AS ENUM ('EN_ATTENTE_SIGNATURE', 'ACTIVE', 'SUSPENDUE', 'RESILIEE');

-- CreateEnum
CREATE TYPE "CanalSignature" AS ENUM ('SMS', 'EMAIL');

-- CreateEnum
CREATE TYPE "DemandeStatut" AS ENUM ('SOUMISE', 'EN_COURS', 'VALIDEE', 'REJETEE', 'ANNULEE');

-- CreateEnum
CREATE TYPE "PaiementStatut" AS ENUM ('GRATUIT', 'A_PAYER', 'PAYE', 'REVERSE');

-- CreateTable
CREATE TABLE "Partenaire" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "nom" TEXT NOT NULL,
    "categorie" "PartenaireCategorie" NOT NULL,
    "description" TEXT,
    "contact" TEXT,
    "couleur" TEXT NOT NULL DEFAULT '#d61f26',
    "conditionsGenerales" TEXT NOT NULL,
    "conditionsVersion" INTEGER NOT NULL DEFAULT 1,
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Partenaire_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OperationService" (
    "id" TEXT NOT NULL,
    "partenaireId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "libelle" TEXT NOT NULL,
    "type" "OperationType" NOT NULL,
    "typeDemande" TEXT,
    "cible" "CibleService" NOT NULL,
    "periodicite" "Periodicite" NOT NULL DEFAULT 'UNIQUE',
    "obligatoire" BOOLEAN NOT NULL DEFAULT false,
    "gratuit" BOOLEAN NOT NULL DEFAULT false,
    "prixVariable" BOOLEAN NOT NULL DEFAULT false,
    "prix" INTEGER NOT NULL DEFAULT 0,
    "comCppMode" "CommissionMode" NOT NULL DEFAULT 'POURCENTAGE',
    "comCpp" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "comCoopMode" "CommissionMode" NOT NULL DEFAULT 'POURCENTAGE',
    "comCoop" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "comIntermediaireMode" "CommissionMode" NOT NULL DEFAULT 'POURCENTAGE',
    "comIntermediaire" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "dateDebut" TIMESTAMP(3),
    "dateFin" TIMESTAMP(3),
    "conditionsCommerciales" TEXT,
    "piecesRequises" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "delaiJours" INTEGER NOT NULL DEFAULT 0,
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OperationService_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdhesionService" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "partenaireId" TEXT NOT NULL,
    "statut" "AdhesionStatut" NOT NULL DEFAULT 'EN_ATTENTE_SIGNATURE',
    "conditionsVersion" INTEGER NOT NULL,
    "canal" "CanalSignature" NOT NULL,
    "destinataire" TEXT NOT NULL,
    "codeHash" TEXT,
    "codeExpire" TIMESTAMP(3),
    "tentatives" INTEGER NOT NULL DEFAULT 0,
    "signeLe" TIMESTAMP(3),
    "signePar" TEXT,
    "resilieLe" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdhesionService_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MembreService" (
    "id" TEXT NOT NULL,
    "adhesionId" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "cible" "CibleService" NOT NULL,
    "refId" TEXT NOT NULL,
    "libelle" TEXT NOT NULL,
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "depuis" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "jusquA" TIMESTAMP(3),

    CONSTRAINT "MembreService_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DemandeService" (
    "id" TEXT NOT NULL,
    "numero" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "partenaireId" TEXT NOT NULL,
    "operationId" TEXT NOT NULL,
    "cible" "CibleService" NOT NULL,
    "refId" TEXT NOT NULL,
    "libelleCible" TEXT NOT NULL,
    "periode" TEXT,
    "piecesFournies" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "commentaire" TEXT,
    "statut" "DemandeStatut" NOT NULL DEFAULT 'SOUMISE',
    "motif" TEXT,
    "montant" INTEGER NOT NULL DEFAULT 0,
    "comCpp" INTEGER NOT NULL DEFAULT 0,
    "comCoop" INTEGER NOT NULL DEFAULT 0,
    "comIntermediaire" INTEGER NOT NULL DEFAULT 0,
    "intermediaireId" TEXT,
    "netPartenaire" INTEGER NOT NULL DEFAULT 0,
    "paiementStatut" "PaiementStatut" NOT NULL,
    "paiementReference" TEXT,
    "payeLe" TIMESTAMP(3),
    "reverseLe" TIMESTAMP(3),
    "etapes" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DemandeService_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Partenaire_code_key" ON "Partenaire"("code");

-- CreateIndex
CREATE UNIQUE INDEX "OperationService_partenaireId_code_key" ON "OperationService"("partenaireId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "AdhesionService_cooperativeId_partenaireId_key" ON "AdhesionService"("cooperativeId", "partenaireId");

-- CreateIndex
CREATE INDEX "MembreService_adhesionId_idx" ON "MembreService"("adhesionId");

-- CreateIndex
CREATE UNIQUE INDEX "DemandeService_numero_key" ON "DemandeService"("numero");

-- CreateIndex
CREATE INDEX "DemandeService_cooperativeId_createdAt_idx" ON "DemandeService"("cooperativeId", "createdAt");

-- CreateIndex
CREATE INDEX "DemandeService_partenaireId_statut_idx" ON "DemandeService"("partenaireId", "statut");

-- AddForeignKey
ALTER TABLE "OperationService" ADD CONSTRAINT "OperationService_partenaireId_fkey" FOREIGN KEY ("partenaireId") REFERENCES "Partenaire"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdhesionService" ADD CONSTRAINT "AdhesionService_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdhesionService" ADD CONSTRAINT "AdhesionService_partenaireId_fkey" FOREIGN KEY ("partenaireId") REFERENCES "Partenaire"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MembreService" ADD CONSTRAINT "MembreService_adhesionId_fkey" FOREIGN KEY ("adhesionId") REFERENCES "AdhesionService"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MembreService" ADD CONSTRAINT "MembreService_operationId_fkey" FOREIGN KEY ("operationId") REFERENCES "OperationService"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DemandeService" ADD CONSTRAINT "DemandeService_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DemandeService" ADD CONSTRAINT "DemandeService_partenaireId_fkey" FOREIGN KEY ("partenaireId") REFERENCES "Partenaire"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DemandeService" ADD CONSTRAINT "DemandeService_operationId_fkey" FOREIGN KEY ("operationId") REFERENCES "OperationService"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DemandeService" ADD CONSTRAINT "DemandeService_intermediaireId_fkey" FOREIGN KEY ("intermediaireId") REFERENCES "Organisation"("id") ON DELETE SET NULL ON UPDATE CASCADE;
