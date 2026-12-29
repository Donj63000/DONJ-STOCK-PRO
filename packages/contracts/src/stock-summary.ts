/** Je transporte les quantités exactes en texte, par unité et site ; le lecteur peut vérifier chaque ensemble par ses palettes. */
import type { StockReadScopeInput } from "./operation-scope";
export type StockSummaryMetric = "physical" | "available" | "preparation" | "reserved" | "blocked" | "reservedBlocked" | "awaiting" | "temporary" | "transit" | "unknown" | "expired" | "expiring";
export type StockSummaryQuantities = Record<StockSummaryMetric, string>;
export interface StockSummaryGroup extends StockSummaryQuantities {
  productId: string; productReference: string; productName: string; unitId: string; unitLabel: string; siteId: string | null; siteName: string | null;
}
export interface StockSummaryQuery extends StockReadScopeInput { productId?: string; page?: number; pageSize?: number; }
export interface StockSummaryResponse { items: StockSummaryGroup[]; total: number; page: number; pageSize: number; calculatedAt: string; inventoryCoverage: "UNAVAILABLE" | "AVAILABLE"; unknownContentPalletCount: number; }
export interface StockSummaryLinesQuery extends StockSummaryQuery { metric: StockSummaryMetric; productId: string; unitId: string; groupSiteId: string; }
export interface StockSummaryLine { palletCode: string; status: string; locationCode: string | null; siteId: string | null; quantity: string; unitLabel: string; }
export interface StockSummaryLines { items: StockSummaryLine[]; total: number; page: number; pageSize: number; calculatedAt: string; }
export interface StockAlertPreferences { expiryDays: number; showDates: boolean; showBlocked: boolean; showMissions: boolean; }
export interface StockAlert { id: string; type: "EXPIRED" | "EXPIRING" | "BLOCKED" | "AWAITING" | "UNKNOWN" | "MISSION_RECOUNT" | "MISSION_RESTACK" | "INVENTORY_RECOUNT" | "INVENTORY_DISCREPANCY" | "INVENTORY_UNCOUNTED" | "ANOMALY_OPEN" | "TRANSFER_RECEIPT" | "TRANSFER_EXCEPTION"; title: string; quantity: string | null; unitLabel: string | null; productId: string | null; productReference: string | null; unitId: string | null; siteId: string | null; metric: StockSummaryMetric | null; missionCode: string | null; anomalyId?: string | null; inventorySessionId?: string | null; transferId?: string | null; }
export interface StockAlertsResponse { items: StockAlert[]; total: number; page: number; pageSize: number; calculatedAt: string; inventoryCoverage: "UNAVAILABLE" | "AVAILABLE"; }
