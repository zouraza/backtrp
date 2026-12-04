/**
 * Garde-fou des nettoyages de tests : Prisma ignore un filtre `undefined` (`deleteMany({ where: { id: undefined } })`
 * supprime TOUTES les lignes). Si la préparation d'un test a échoué, l'identifiant est vide : on refuse le nettoyage.
 */
export function exiger<T>(valeur: T | undefined | null, nom: string): T {
  if (valeur === undefined || valeur === null || valeur === "") throw new Error(`Nettoyage annulé : « ${nom} » est vide (préparation du test incomplète).`);
  return valeur;
}
