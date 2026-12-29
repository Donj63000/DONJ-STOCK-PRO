/** Je consulte les ensembles du serveur avec le transport authentifié commun, sans calculer de total depuis une page locale. */
import type { StockAlertPreferences, StockAlertsResponse, StockSummaryLines, StockSummaryLinesQuery, StockSummaryQuery, StockSummaryResponse } from "@rack-stock-pro/contracts";
import { apiRequest } from "./apiClient";
function search(query:StockSummaryQuery):string{return new URLSearchParams(Object.entries(query).filter(([,value])=>value!==undefined).map(([key,value])=>[key,String(value)])).toString();}
export function getStockSummary(query:StockSummaryQuery):Promise<StockSummaryResponse>{return apiRequest(`/stock-summary?${search(query)}`);}
export function getStockSummaryLines(query:StockSummaryLinesQuery):Promise<StockSummaryLines>{return apiRequest(`/stock-summary/lines?${search(query)}`);}
export function getStockAlerts(query:StockSummaryQuery):Promise<StockAlertsResponse>{return apiRequest(`/stock-summary/alerts?${search(query)}`);}
export function getStockAlertPreferences():Promise<StockAlertPreferences>{return apiRequest("/stock-summary/preferences");}
export function saveStockAlertPreferences(value:StockAlertPreferences):Promise<StockAlertPreferences>{return apiRequest("/stock-summary/preferences",{method:"POST",body:JSON.stringify(value)});}
