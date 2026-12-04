# Migrations de schéma Parse

Ce dossier contient les migrations de structure des classes Parse utilisées par CPP-Transport.

Depuis la racine du projet, après avoir configuré `PARSE_APP_ID`, `PARSE_MASTER_KEY`, `PARSE_API_KEY_REST`, `PARSE_QA`/`PARSE_URL_QA` et `DATABASE_URL`, lancer toutes les migrations avec :

```powershell
npm run migrate:parse
```

Le lanceur exécute les fichiers dans cet ordre : activités, locaux et points de vente, coopérative, ligne, véhicule, chauffeur, arrêts, relations ligne-arrêt, documents véhicule, équipe véhicule et départs.

La migration des locaux aligne les classes `PointVente`, `TypeLocal`, `Local`, `LocationLocal` et `PieceLocation`. Si une classe existe déjà, elle est mise à jour uniquement avec les colonnes manquantes ; aucun doublon n'est créé.

Chaque script peut aussi être lancé individuellement avec `npx tsx`, depuis la racine du projet.
