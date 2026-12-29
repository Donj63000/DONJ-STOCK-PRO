/** Je partage la configuration serveur entre l'assistant de démarrage et l'éditeur de racks. */
import type { InstallationDto, CreateInstallationPlaceRequest, UpdateInstallationRequest } from "@rack-stock-pro/contracts";
import { apiRequest } from "./apiClient";
export const getInstallation = ():Promise<InstallationDto> => apiRequest("/installation");
export const updateInstallation = (body:UpdateInstallationRequest):Promise<InstallationDto> => apiRequest("/installation",{method:"PUT",body:JSON.stringify(body)});
export const createInstallationSite = (body:CreateInstallationPlaceRequest):Promise<InstallationDto> => apiRequest("/installation/sites",{method:"POST",body:JSON.stringify(body)});
export const createInstallationZone = (siteId:string,body:CreateInstallationPlaceRequest):Promise<InstallationDto> => apiRequest(`/installation/sites/${encodeURIComponent(siteId)}/zones`,{method:"POST",body:JSON.stringify(body)});
