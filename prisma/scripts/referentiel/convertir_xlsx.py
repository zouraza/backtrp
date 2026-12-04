"""
Convertit le classeur « référentiel CPP Transport » (villes, arrêts, coopératives, destinations,
véhicules, chauffeurs) en JSON pour import-referentiel.ts.

Usage : python -I convertir_xlsx.py <classeur.xlsx> <sortie.json>

Le JSON contient des données personnelles (téléphones des chauffeurs) : il est écrit dans
prisma/scripts/referentiel/data/, dossier exclu de Git.
"""
import datetime
import json
import sys

import openpyxl

ONGLETS = {
    "Villes": "villes",
    "Arrêts": "arrets",
    "Coopératives": "cooperatives",
    "Destinations": "destinations",
    "Véhicules": "vehicules",
    "Chauffeurs": "chauffeurs",
}


def valeur(v):
    if isinstance(v, (datetime.date, datetime.datetime)):
        return v.isoformat()[:10]
    if isinstance(v, str):
        v = v.strip()
        return v or None
    return v


def main(source: str, sortie: str) -> None:
    wb = openpyxl.load_workbook(source, read_only=True, data_only=True)
    out = {}
    for onglet, cle in ONGLETS.items():
        if onglet not in wb.sheetnames:
            raise SystemExit(f"Onglet manquant : {onglet}")
        lignes = list(wb[onglet].iter_rows(values_only=True))
        entetes = [str(h).strip() if h is not None else None for h in lignes[0]]
        out[cle] = [
            {h: valeur(v) for h, v in zip(entetes, ligne) if h}
            for ligne in lignes[1:]
            if any(v is not None for v in ligne)
        ]
    with open(sortie, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False)
    print(", ".join(f"{k} : {len(v)}" for k, v in out.items()))


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    main(sys.argv[1], sys.argv[2])
