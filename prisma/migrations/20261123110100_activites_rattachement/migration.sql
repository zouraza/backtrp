-- AlterTable
ALTER TABLE "OperationService" ADD COLUMN     "activiteActivee" "LigneType";

-- AlterTable
ALTER TABLE "Organisation" ADD COLUMN     "typesActivite" "LigneType"[] DEFAULT ARRAY[]::"LigneType"[];

-- AlterTable
ALTER TABLE "Partenaire" ADD COLUMN     "typesActivite" "LigneType"[] DEFAULT ARRAY[]::"LigneType"[];

