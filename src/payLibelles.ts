/**
 * Libellés des articles CPP PAY :
 * - libellé court : affichage caisse / écran de vente / ticket — 24 caractères max, majuscules, sans accent (ASCII) ;
 * - description : détail concaténé de l'article.
 */
import type { LigneType } from "@prisma/client";

export const LIBELLE_COURT_MAX = 24;

/** Libellé court d'une ligne : 10 caractères de la ville de départ « -> » 10 caractères de la ville d'arrivée. */
export function libelleCourtLigne(depart: string, arrivee: string) {
  return `${ascii(depart).slice(0, 10).trim()} -> ${ascii(arrivee).slice(0, 10).trim()}`;
}

const TYPE_ABBR: Record<LigneType, string> = { TAXI_BROUSSE: "TB", TAXI_BE: "TBE", BUS_PERSONNEL: "BUS", NAVETTE: "NAV", AUTRE: "AUT" };
const TYPE_NOM: Record<LigneType, string> = { TAXI_BROUSSE: "Taxi-brousse", TAXI_BE: "Taxi-be", BUS_PERSONNEL: "Bus du personnel", NAVETTE: "Navette", AUTRE: "Autre" };

/** Majuscules ASCII (accents retirés), espaces réduits. */
export function ascii(s: string) {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9 >./-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();
}

/** Nom d'arrêt raccourci : son code s'il existe, sinon le mot significatif (« Gare routière d'Ambodivona » → « AMBODIVONA »). */
function arretCourt(a: { nom: string; code: string | null }, max: number) {
  if (a.code) return ascii(a.code).slice(0, max);
  const mots = ascii(a.nom)
    .split(" ")
    .filter((m) => !["GARE", "ROUTIERE", "DE", "DU", "D", "LA", "LE", "L", "DES", "CENTRE", "ARRET"].includes(m));
  return (mots.sort((x, y) => y.length - x.length)[0] ?? ascii(a.nom)).slice(0, max);
}

interface ArretInfo {
  nom: string;
  code: string | null;
  city: { code: string; name: string };
}

/**
 * Entre deux villes : « TB TNR-FNR » ; dans la même ville (taxi-be, navette) : « TBE ANALAKELY-AMBOHIMAN ».
 * Le code de zone est ajouté si plusieurs articles de la ligne partagent les mêmes villes.
 */
export function libelleCourtAuto(type: LigneType, depart: ArretInfo, arrivee: ArretInfo, suffixe = "") {
  const abbr = TYPE_ABBR[type];
  const fin = suffixe ? ` ${ascii(suffixe)}` : "";
  let corps: string;
  if (depart.city.code !== arrivee.city.code) {
    corps = `${ascii(depart.city.code)}-${ascii(arrivee.city.code)}`;
  } else {
    const place = LIBELLE_COURT_MAX - abbr.length - 1 - fin.length - 1; // « ABBR » + espace + « A-B » + suffixe
    let a = arretCourt(depart, place);
    let b = arretCourt(arrivee, place);
    if (a.length + b.length > place) {
      // partage équitable, la place laissée libre par le plus court revient à l'autre
      const moitie = Math.floor(place / 2);
      if (a.length <= moitie) b = b.slice(0, place - a.length);
      else if (b.length <= moitie) a = a.slice(0, place - b.length);
      else {
        a = a.slice(0, place - moitie);
        b = b.slice(0, moitie);
      }
    }
    corps = `${a}-${b}`;
  }
  return `${abbr} ${corps}${fin}`.slice(0, LIBELLE_COURT_MAX).trim();
}

const duree = (min: number) => (min >= 60 ? `${Math.floor(min / 60)} h${min % 60 ? ` ${String(min % 60).padStart(2, "0")}` : ""}` : `${min} min`);

/** Détail concaténé : type · ligne · trajet · zones · distance · durée · coopérative. */
export function descriptionProduit(p: {
  type: LigneType;
  typeAutre: string | null;
  ligneCode: string;
  ligneNom: string;
  depart: ArretInfo;
  arrivee: ArretInfo;
  zoneDepart: string;
  zoneArrivee: string;
  distanceKm: number | null;
  dureeMinutes: number | null;
  cooperative: string;
}) {
  return [
    p.type === "AUTRE" && p.typeAutre ? p.typeAutre : TYPE_NOM[p.type],
    `Ligne ${p.ligneCode} ${p.ligneNom}`,
    `${p.depart.nom} (${p.depart.city.name}) → ${p.arrivee.nom} (${p.arrivee.city.name})`,
    p.zoneDepart === p.zoneArrivee ? `Zone ${p.zoneDepart}` : `Zones ${p.zoneDepart} → ${p.zoneArrivee}`,
    p.distanceKm != null && p.distanceKm > 0 ? `${Math.round(p.distanceKm)} km` : null,
    p.dureeMinutes != null && p.dureeMinutes > 0 ? `env. ${duree(p.dureeMinutes)}` : null,
    p.cooperative,
  ]
    .filter(Boolean)
    .join(" · ");
}
