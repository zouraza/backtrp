-- Nouvelles valeurs d'énumération (séparées : PostgreSQL ne permet pas de les utiliser dans la même transaction)
ALTER TYPE "AdhesionStatut" ADD VALUE 'BROUILLON';
ALTER TYPE "AdhesionStatut" ADD VALUE 'EN_ATTENTE_VALIDATION';
ALTER TYPE "AdhesionStatut" ADD VALUE 'REJETEE';
ALTER TYPE "Role" ADD VALUE 'PARTENAIRE';
