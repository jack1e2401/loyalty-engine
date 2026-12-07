import type { AuthenticatedUser } from "../modules/platform/auth/auth.types.js";

export const PERMISSION = {
  LOYALTY_PROGRAM_READ: "loyalty.program.read",
  LOYALTY_PROGRAM_WRITE: "loyalty.program.write",
  LOYALTY_PROGRAM_PREVIEW: "loyalty.program.preview",
  LOYALTY_PROGRAM_APPLY: "loyalty.program.apply",
  LOYALTY_PROGRAM_RESET: "loyalty.program.reset",
  LOYALTY_PROGRAM_HISTORY: "loyalty.program.history",
} as const;

export type Permission = (typeof PERMISSION)[keyof typeof PERMISSION];

const MERCHANT_MEMBER_PERMISSIONS = new Set<Permission>([
  PERMISSION.LOYALTY_PROGRAM_READ,
  PERMISSION.LOYALTY_PROGRAM_WRITE,
  PERMISSION.LOYALTY_PROGRAM_PREVIEW,
  PERMISSION.LOYALTY_PROGRAM_APPLY,
  PERMISSION.LOYALTY_PROGRAM_RESET,
  PERMISSION.LOYALTY_PROGRAM_HISTORY,
]);

export function getUserPermissions(user: Pick<AuthenticatedUser, "merchantId" | "merchantIsActive" | "isOwner">): Set<Permission> {
  if (user.merchantId === null || user.merchantIsActive !== true) {
    return new Set();
  }
  // Static role-to-permission map: both Owner and Staff have full Loyalty permissions in Phase 2.
  return new Set(MERCHANT_MEMBER_PERMISSIONS);
}

export function hasPermission(
  user: Pick<AuthenticatedUser, "merchantId" | "merchantIsActive" | "isOwner">,
  permission: Permission,
): boolean {
  return getUserPermissions(user).has(permission);
}
