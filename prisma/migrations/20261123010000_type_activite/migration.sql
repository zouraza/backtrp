-- AlterTable
ALTER TABLE "Arret" ADD COLUMN     "typesLignes" "LigneType"[] DEFAULT ARRAY[]::"LigneType"[];

-- AlterTable
ALTER TABLE "Vehicule" ADD COLUMN     "typeActivite" "LigneType";

