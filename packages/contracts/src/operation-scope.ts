/** Je distingue le site où l'on travaille de l'entreprise, déterminée uniquement par l'installation authentifiée. */
export interface OperationScopeInput {
  /** Facultatif seulement pour un ancien client d'une installation à un unique site actif. */
  siteId?: string;
  zoneId?: string;
}

/** La lecture globale est volontaire ; elle n'autorise aucune mutation entre sites. */
export interface StockReadScopeInput extends OperationScopeInput {
  scopeMode?: "SITE" | "ALL_SITES";
}
