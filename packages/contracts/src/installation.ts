/** Je décris l'installation indépendante et ses adresses sans imposer de nom d'entreprise. */
export interface InstallationZoneDto { id: string; code: string; name: string; }
export interface InstallationSiteDto { id: string; code: string; name: string; zones: InstallationZoneDto[]; }
export interface InstallationDto { outboundPolicyEnabled?: boolean; instanceId?: string; companyName: string | null; version: number; sites: InstallationSiteDto[]; }
export interface UpdateInstallationRequest { companyName: string; expectedVersion: number; }
export interface CreateInstallationPlaceRequest { code: string; name: string; }
