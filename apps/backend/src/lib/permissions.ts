import type { AuthenticatedUser } from "../modules/platform/auth/auth.types.js";

export const PERMISSION = {
  LOYALTY_PROGRAM_READ: "loyalty.program.read",
  LOYALTY_PROGRAM_WRITE: "loyalty.program.write",
  LOYALTY_PROGRAM_PREVIEW: "loyalty.program.preview",
  LOYALTY_PROGRAM_APPLY: "loyalty.program.apply",
  LOYALTY_PROGRAM_RESET: "loyalty.program.reset",
  LOYALTY_PROGRAM_HISTORY: "loyalty.program.history",
  LOYALTY_POINTS_READ: "loyalty.points.read",
  LOYALTY_POINTS_ADJUST: "loyalty.points.adjust",
  LOYALTY_POINTS_REVERSE: "loyalty.points.reverse",
  LOYALTY_EVENTS_READ: "loyalty.events.read",
  LOYALTY_REWARDS_READ: "loyalty.rewards.read",
  LOYALTY_REWARDS_WRITE: "loyalty.rewards.write",
  LOYALTY_VOUCHERS_READ: "loyalty.vouchers.read",
  LOYALTY_VOUCHERS_CANCEL: "loyalty.vouchers.cancel",
  LOYALTY_MISSIONS_READ: "loyalty.missions.read",
  LOYALTY_MISSIONS_WRITE: "loyalty.missions.write",
} as const;

export type Permission = (typeof PERMISSION)[keyof typeof PERMISSION];

const MERCHANT_MEMBER_PERMISSIONS: readonly Permission[] = [
  PERMISSION.LOYALTY_PROGRAM_READ,
  PERMISSION.LOYALTY_PROGRAM_WRITE,
  PERMISSION.LOYALTY_PROGRAM_PREVIEW,
  PERMISSION.LOYALTY_PROGRAM_APPLY,
  PERMISSION.LOYALTY_PROGRAM_RESET,
  PERMISSION.LOYALTY_PROGRAM_HISTORY,
  PERMISSION.LOYALTY_POINTS_READ,
  PERMISSION.LOYALTY_EVENTS_READ,
  PERMISSION.LOYALTY_REWARDS_READ,
  PERMISSION.LOYALTY_VOUCHERS_READ,
  PERMISSION.LOYALTY_MISSIONS_READ,
];

const OWNER_ONLY_PERMISSIONS: readonly Permission[] = [
  PERMISSION.LOYALTY_POINTS_ADJUST,
  PERMISSION.LOYALTY_POINTS_REVERSE,
  PERMISSION.LOYALTY_REWARDS_WRITE,
  PERMISSION.LOYALTY_VOUCHERS_CANCEL,
  PERMISSION.LOYALTY_MISSIONS_WRITE,
];

export function getUserPermissions(user: Pick<AuthenticatedUser, "merchantId" | "merchantIsActive" | "isOwner">): Set<Permission> {
  if (user.merchantId === null || user.merchantIsActive !== true) {
    return new Set();
  }
  const granted = new Set<Permission>(MERCHANT_MEMBER_PERMISSIONS);
  if (user.isOwner) {
    for (const permission of OWNER_ONLY_PERMISSIONS) {
      granted.add(permission);
    }
  }
  return granted;
}

export function hasPermission(
  user: Pick<AuthenticatedUser, "merchantId" | "merchantIsActive" | "isOwner">,
  permission: Permission,
): boolean {
  return getUserPermissions(user).has(permission);
}
