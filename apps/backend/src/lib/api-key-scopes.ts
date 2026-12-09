export const API_KEY_SCOPE = {
  CUSTOMERS_READ: "customers:read",
  CUSTOMERS_WRITE: "customers:write",
  PROGRAMS_READ: "programs:read",
  POINTS_READ: "points:read",
  POINTS_EARN: "points:earn",
  POINTS_BURN: "points:burn",
  POINTS_REVERSE: "points:reverse",
  TRANSACTIONS_READ: "transactions:read",
  TRANSACTIONS_EARN: "transactions:earn",
  TRANSACTIONS_REVERSE: "transactions:reverse",
  VOUCHERS_READ: "vouchers:read",
  VOUCHERS_WRITE: "vouchers:write",
  VOUCHERS_CONSUME: "vouchers:consume",
  REWARDS_READ: "rewards:read",
  EVENTS_READ: "events:read",
  EVENTS_WRITE: "events:write",
  MISSIONS_READ: "missions:read",
} as const;

export type ApiKeyScope = (typeof API_KEY_SCOPE)[keyof typeof API_KEY_SCOPE];

export const API_KEY_SCOPES: readonly ApiKeyScope[] = Object.values(API_KEY_SCOPE);

const scopeSet = new Set<string>(API_KEY_SCOPES);

export function isValidApiKeyScope(value: unknown): value is ApiKeyScope {
  return typeof value === "string" && scopeSet.has(value);
}

export function sanitizeApiKeyScopes(input: unknown): ApiKeyScope[] {
  if (!Array.isArray(input)) return [];
  const unique = new Set<ApiKeyScope>();
  for (const item of input) {
    if (isValidApiKeyScope(item)) unique.add(item);
  }
  return Array.from(unique);
}
