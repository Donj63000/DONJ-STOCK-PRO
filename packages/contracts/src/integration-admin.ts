/** Les droits techniques restent explicites ; seul un nouveau secret est affiché une fois, sans stockage navigateur. */
export type IntegrationPermission = "health:read" | "stock:read" | "stock:write" | "stock:correct" | "sync:read";
export interface ManagedIntegrationKey { id: string; name: string; status: string; scopes: IntegrationPermission[]; expiresAt: string | null; revokedAt: string | null; createdAt: string }
export interface ManagedIntegrationClient { id: string; name: string; status: string; rateLimitPerMinute: number; dailyQuota: number | null; actorUserId: string; keys: ManagedIntegrationKey[] }
export interface CreateManagedIntegrationRequest { clientName: string; keyName: string; scopes: IntegrationPermission[]; rateLimitPerMinute: number; dailyQuota: number; expiresInDays: number; password: string; reason: string }
export interface ManagedIntegrationSecret { clientId: string; keyId: string; rawKey: string }
