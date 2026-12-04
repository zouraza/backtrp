-- Nouvelles valeurs d'énumération (migration séparée)
ALTER TYPE "CibleDocument" ADD VALUE 'MEMBRE';
ALTER TYPE "CibleService" ADD VALUE 'MEMBRE';
ALTER TYPE "ModePaiementService" ADD VALUE 'POINT_VENTE';
ALTER TYPE "PartenaireCategorie" ADD VALUE 'COLIS';
ALTER TYPE "PartenaireCategorie" ADD VALUE 'RH';
