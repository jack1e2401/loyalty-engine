import { HttpError } from "../../../lib/http-error.js";
import { prisma } from "../../../lib/prisma.js";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function resolveExpiryFromPolicyVersion(
  version: { expirationMode: string; expiryDays: number | null },
  now: Date = new Date(),
): Date | null {
  if (version.expirationMode === "NEVER") {
    return null;
  }
  if (version.expirationMode === "ROLLING") {
    if (version.expiryDays === null || version.expiryDays < 1) {
      throw new HttpError(409, "INVALID_LOYALTY_CONFIG");
    }
    return new Date(now.getTime() + version.expiryDays * MS_PER_DAY);
  }
  throw new HttpError(409, "INVALID_LOYALTY_CONFIG");
}

/**
 * Control Plane bridge: resolves default expiry for positive manual adjustments
 * from the merchant's active LoyaltyProgram policy BEFORE entering any wallet lock/tx.
 */
export async function resolvePositiveAdjustExpiryFromPolicy(
  merchantId: number,
  now: Date = new Date(),
): Promise<Date | null> {
  const program = await prisma.loyaltyProgram.findUnique({
    where: { merchantId },
    include: { activeVersion: true },
  });
  if (!program || !program.activeVersion) {
    throw new HttpError(409, "PROGRAM_NOT_CONFIGURED");
  }
  return resolveExpiryFromPolicyVersion(program.activeVersion, now);
}
