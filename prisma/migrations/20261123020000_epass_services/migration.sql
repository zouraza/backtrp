-- CreateEnum
CREATE TYPE "EpassAction" AS ENUM ('EMISSION', 'PERTE');

-- AlterTable
ALTER TABLE "OperationService" ADD COLUMN     "epassAction" "EpassAction";

