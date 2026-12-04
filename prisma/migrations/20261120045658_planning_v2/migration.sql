-- AlterTable
ALTER TABLE "PlanningDeparture" ADD COLUMN     "planningModelId" TEXT;

-- CreateTable
CREATE TABLE "PlanningModel" (
    "id" TEXT NOT NULL,
    "cooperativeId" TEXT NOT NULL,
    "nom" TEXT NOT NULL,
    "description" TEXT,
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlanningModel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlanningModelRoute" (
    "id" TEXT NOT NULL,
    "planningModelId" TEXT NOT NULL,
    "ligneId" TEXT NOT NULL,
    "vehicleModelId" TEXT NOT NULL,

    CONSTRAINT "PlanningModelRoute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlanningModelSlot" (
    "id" TEXT NOT NULL,
    "routeId" TEXT NOT NULL,
    "jour" "Jour" NOT NULL,
    "heure" TEXT NOT NULL,

    CONSTRAINT "PlanningModelSlot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PlanningModel_cooperativeId_nom_key" ON "PlanningModel"("cooperativeId", "nom");

-- CreateIndex
CREATE UNIQUE INDEX "PlanningModelRoute_planningModelId_ligneId_key" ON "PlanningModelRoute"("planningModelId", "ligneId");

-- CreateIndex
CREATE UNIQUE INDEX "PlanningModelSlot_routeId_jour_heure_key" ON "PlanningModelSlot"("routeId", "jour", "heure");

-- AddForeignKey
ALTER TABLE "PlanningDeparture" ADD CONSTRAINT "PlanningDeparture_planningModelId_fkey" FOREIGN KEY ("planningModelId") REFERENCES "PlanningModel"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanningModel" ADD CONSTRAINT "PlanningModel_cooperativeId_fkey" FOREIGN KEY ("cooperativeId") REFERENCES "Cooperative"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanningModelRoute" ADD CONSTRAINT "PlanningModelRoute_planningModelId_fkey" FOREIGN KEY ("planningModelId") REFERENCES "PlanningModel"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanningModelRoute" ADD CONSTRAINT "PlanningModelRoute_ligneId_fkey" FOREIGN KEY ("ligneId") REFERENCES "Ligne"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanningModelRoute" ADD CONSTRAINT "PlanningModelRoute_vehicleModelId_fkey" FOREIGN KEY ("vehicleModelId") REFERENCES "VehicleModel"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanningModelSlot" ADD CONSTRAINT "PlanningModelSlot_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "PlanningModelRoute"("id") ON DELETE CASCADE ON UPDATE CASCADE;
