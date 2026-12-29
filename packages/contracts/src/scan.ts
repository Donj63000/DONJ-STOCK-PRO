/**
 * Commentaire pedagogique :
 * Ce fichier concerne les contrats API partages entre backend et frontend.
 * Le fichier garde une responsabilite limitee pour que le projet reste maintenable.
 * Je commente ce code pour rendre l intention lisible et eviter les modifications futures dangereuses.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import type { StockPalletDetails } from "./pallet";
import type { RackContentsResponse, RackMapLocation } from "./storage-location";
import type { ReceivingPositionDto } from "./receipt";

export type ScanResolvedKind = "PALLET" | "LOCATION" | "RACK" | "POSITION" | "PRODUCT";

export interface ScanResolveRequest {
  code: string;
  siteId?: string;
}

export type ScanResolveResponse = (
  | {kind:"PRODUCT";code:string;product:{id:string;reference:string;name:string;unitId:string;unitLabel:string;archivedAt:string|null}}
  | {kind:"POSITION";code:string;position:ReceivingPositionDto}
  | {
      kind: "PALLET";
      code: string;
      pallet: StockPalletDetails;
      /** Photo de la travée au moment de la lecture, sans réservation de la palette. */
      sourceAccess?: {
        status: "CLEAR" | "OBSTRUCTED" | "RESTRICTED" | "CHANGED";
        blockingPallets: ReadonlyArray<{ palletCode: string; locationCode: string | null }>;
      };
    }
  | {
      kind: "LOCATION";
      code: string;
      location: RackMapLocation;
    }
  | {
      kind: "RACK";
      code: string;
      rack: RackContentsResponse;
    }) & { resolvedFrom?: { aliasId: string; codeKind: "ALIAS" | "GS1_SSCC" | "GS1_GTIN"; value: string } };
