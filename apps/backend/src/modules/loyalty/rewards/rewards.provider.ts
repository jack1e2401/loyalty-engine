import { randomBytes } from "node:crypto";
import { PROVIDER_KEY_MOCK_EXTERNAL, PROVIDER_KEY_NATIVE } from "./rewards.types.js";

export type MockProviderMode =
  | "SUCCESS"
  | "CONFIRMED_FAILURE"
  | "TIMEOUT_AFTER_SUCCESS"
  | "TIMEOUT_BEFORE_COMMIT"
  | "UNRESOLVABLE";

export interface ProviderIssueInput {
  operationId: string;
  merchantId: number;
  customerId: number;
  externalOfferId: string;
  validityDays: number;
  now: Date;
}

export type ProviderIssueResult =
  | {
      outcome: "ISSUED";
      providerVoucherId: string;
      code: string;
      issuedAt: Date;
      expiresAt: Date;
    }
  | {
      outcome: "CONFIRMED_FAILURE";
      errorCode: string;
      errorMessage: string;
    }
  | {
      outcome: "AMBIGUOUS";
      errorCode: string;
      errorMessage: string;
    };

export type ProviderIssueStatusResult =
  | {
      status: "ISSUED";
      providerVoucherId: string;
      code: string;
      issuedAt: Date;
      expiresAt: Date;
    }
  | {
      status: "FAILED";
      errorCode: string;
      errorMessage: string;
    }
  | {
      status: "NOT_FOUND";
    }
  | {
      status: "UNKNOWN";
      errorCode: string;
      errorMessage: string;
    };

export interface ProviderRedeemInput {
  operationId: string;
  merchantId: number;
  providerVoucherId: string;
  orderId: string;
  now: Date;
}

export type ProviderRedeemResult =
  | { outcome: "REDEEMED"; usedAt: Date }
  | { outcome: "CONFIRMED_FAILURE"; errorCode: string; errorMessage: string }
  | { outcome: "AMBIGUOUS"; errorCode: string; errorMessage: string };

export type ProviderRedeemStatusResult =
  | { status: "REDEEMED"; usedAt: Date }
  | { status: "FAILED"; errorCode: string; errorMessage: string }
  | { status: "NOT_FOUND" }
  | { status: "UNKNOWN"; errorCode: string; errorMessage: string };

export interface ProviderCancelInput {
  operationId: string;
  merchantId: number;
  providerVoucherId: string;
  reason: string;
  now: Date;
}

export type ProviderCancelResult =
  | { outcome: "CANCELLED"; cancelledAt: Date }
  | { outcome: "CONFIRMED_FAILURE"; errorCode: string; errorMessage: string }
  | { outcome: "AMBIGUOUS"; errorCode: string; errorMessage: string };

export type ProviderCancelStatusResult =
  | { status: "CANCELLED"; cancelledAt: Date }
  | { status: "FAILED"; errorCode: string; errorMessage: string }
  | { status: "NOT_FOUND" }
  | { status: "UNKNOWN"; errorCode: string; errorMessage: string };

export interface VoucherProviderPort {
  readonly providerKey: string;
  readonly supportsCancel: boolean;
  issue(input: ProviderIssueInput): Promise<ProviderIssueResult>;
  getIssueStatus(operationId: string): Promise<ProviderIssueStatusResult>;
  redeem(input: ProviderRedeemInput): Promise<ProviderRedeemResult>;
  getRedeemStatus(operationId: string): Promise<ProviderRedeemStatusResult>;
  cancel(input: ProviderCancelInput): Promise<ProviderCancelResult>;
  getCancelStatus(operationId: string): Promise<ProviderCancelStatusResult>;
}

const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

export function generateNativeVoucherCode(length = 12): string {
  const bytes = randomBytes(length);
  let code = "VCH-";
  for (let i = 0; i < length; i += 1) {
    code += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length];
  }
  return code;
}

export function computeExpiresAt(issuedAt: Date, validityDays: number): Date {
  return new Date(issuedAt.getTime() + validityDays * 86_400_000);
}

export class NativeVoucherProvider implements VoucherProviderPort {
  readonly providerKey = PROVIDER_KEY_NATIVE;
  readonly supportsCancel = true;

  async issue(): Promise<ProviderIssueResult> {
    throw new Error("NativeVoucherProvider.issue is handled atomically inside DB transaction");
  }
  async getIssueStatus(): Promise<ProviderIssueStatusResult> {
    return { status: "NOT_FOUND" };
  }
  async redeem(): Promise<ProviderRedeemResult> {
    throw new Error("NativeVoucherProvider.redeem is handled atomically inside DB transaction");
  }
  async getRedeemStatus(): Promise<ProviderRedeemStatusResult> {
    return { status: "NOT_FOUND" };
  }
  async cancel(): Promise<ProviderCancelResult> {
    throw new Error("NativeVoucherProvider.cancel is handled atomically inside DB transaction");
  }
  async getCancelStatus(): Promise<ProviderCancelStatusResult> {
    return { status: "NOT_FOUND" };
  }
}

interface MockIssuedRecord {
  providerVoucherId: string;
  code: string;
  issuedAt: Date;
  expiresAt: Date;
}

export class MockExternalVoucherProvider implements VoucherProviderPort {
  readonly providerKey = PROVIDER_KEY_MOCK_EXTERNAL;
  supportsCancel = true;

  private issueMode: MockProviderMode = "SUCCESS";
  private redeemMode: MockProviderMode = "SUCCESS";
  private cancelMode: MockProviderMode = "SUCCESS";

  private readonly issueRecords = new Map<string, MockIssuedRecord>();
  private readonly issueFailed = new Set<string>();
  private readonly issueTimeoutBeforeCommitSeen = new Set<string>();

  private readonly redeemRecords = new Map<string, Date>();
  private readonly redeemFailed = new Set<string>();
  private readonly redeemTimeoutBeforeCommitSeen = new Set<string>();

  private readonly cancelRecords = new Map<string, Date>();
  private readonly cancelFailed = new Set<string>();
  private readonly cancelTimeoutBeforeCommitSeen = new Set<string>();

  setModes(modes: {
    issueMode?: MockProviderMode;
    redeemMode?: MockProviderMode;
    cancelMode?: MockProviderMode;
    supportsCancel?: boolean;
  }): void {
    if (modes.issueMode !== undefined) this.issueMode = modes.issueMode;
    if (modes.redeemMode !== undefined) this.redeemMode = modes.redeemMode;
    if (modes.cancelMode !== undefined) this.cancelMode = modes.cancelMode;
    if (modes.supportsCancel !== undefined) this.supportsCancel = modes.supportsCancel;
  }

  reset(): void {
    this.supportsCancel = true;
    this.issueMode = "SUCCESS";
    this.redeemMode = "SUCCESS";
    this.cancelMode = "SUCCESS";
    this.issueRecords.clear();
    this.issueFailed.clear();
    this.issueTimeoutBeforeCommitSeen.clear();
    this.redeemRecords.clear();
    this.redeemFailed.clear();
    this.redeemTimeoutBeforeCommitSeen.clear();
    this.cancelRecords.clear();
    this.cancelFailed.clear();
    this.cancelTimeoutBeforeCommitSeen.clear();
  }

  async issue(input: ProviderIssueInput): Promise<ProviderIssueResult> {
    const existing = this.issueRecords.get(input.operationId);
    if (existing) {
      return { outcome: "ISSUED", ...existing };
    }
    if (this.issueFailed.has(input.operationId)) {
      return {
        outcome: "CONFIRMED_FAILURE",
        errorCode: "PROVIDER_OFFER_REJECTED",
        errorMessage: "Mock external provider rejected issue",
      };
    }

    if (this.issueMode === "CONFIRMED_FAILURE") {
      this.issueFailed.add(input.operationId);
      return {
        outcome: "CONFIRMED_FAILURE",
        errorCode: "PROVIDER_OFFER_REJECTED",
        errorMessage: "Mock external provider rejected issue",
      };
    }

    if (this.issueMode === "UNRESOLVABLE") {
      return {
        outcome: "AMBIGUOUS",
        errorCode: "PROVIDER_TIMEOUT",
        errorMessage: "Mock external provider unresolvable timeout",
      };
    }

    if (
      this.issueMode === "TIMEOUT_BEFORE_COMMIT" &&
      !this.issueTimeoutBeforeCommitSeen.has(input.operationId)
    ) {
      this.issueTimeoutBeforeCommitSeen.add(input.operationId);
      return {
        outcome: "AMBIGUOUS",
        errorCode: "PROVIDER_TIMEOUT",
        errorMessage: "Mock timeout before provider commit",
      };
    }

    const record: MockIssuedRecord = {
      providerVoucherId: `ext-vch-${input.operationId}`,
      code: `EXT-${input.operationId.slice(0, 12).toUpperCase()}`,
      issuedAt: input.now,
      expiresAt: computeExpiresAt(input.now, input.validityDays),
    };
    this.issueRecords.set(input.operationId, record);

    if (this.issueMode === "TIMEOUT_AFTER_SUCCESS") {
      return {
        outcome: "AMBIGUOUS",
        errorCode: "PROVIDER_TIMEOUT",
        errorMessage: "Mock timeout after provider commit",
      };
    }

    return { outcome: "ISSUED", ...record };
  }

  async getIssueStatus(operationId: string): Promise<ProviderIssueStatusResult> {
    const existing = this.issueRecords.get(operationId);
    if (existing) {
      return { status: "ISSUED", ...existing };
    }
    if (this.issueFailed.has(operationId)) {
      return {
        status: "FAILED",
        errorCode: "PROVIDER_OFFER_REJECTED",
        errorMessage: "Mock external provider rejected issue",
      };
    }
    if (this.issueMode === "UNRESOLVABLE") {
      return {
        status: "UNKNOWN",
        errorCode: "PROVIDER_UNKNOWN",
        errorMessage: "Mock provider status unresolvable",
      };
    }
    return { status: "NOT_FOUND" };
  }

  async redeem(input: ProviderRedeemInput): Promise<ProviderRedeemResult> {
    const existing = this.redeemRecords.get(input.operationId);
    if (existing) {
      return { outcome: "REDEEMED", usedAt: existing };
    }
    if (this.redeemFailed.has(input.operationId)) {
      return {
        outcome: "CONFIRMED_FAILURE",
        errorCode: "PROVIDER_REDEEM_REJECTED",
        errorMessage: "Mock external provider rejected redeem",
      };
    }
    if (this.redeemMode === "CONFIRMED_FAILURE") {
      this.redeemFailed.add(input.operationId);
      return {
        outcome: "CONFIRMED_FAILURE",
        errorCode: "PROVIDER_REDEEM_REJECTED",
        errorMessage: "Mock external provider rejected redeem",
      };
    }
    if (this.redeemMode === "UNRESOLVABLE") {
      return {
        outcome: "AMBIGUOUS",
        errorCode: "PROVIDER_TIMEOUT",
        errorMessage: "Mock redeem unresolvable timeout",
      };
    }
    if (
      this.redeemMode === "TIMEOUT_BEFORE_COMMIT" &&
      !this.redeemTimeoutBeforeCommitSeen.has(input.operationId)
    ) {
      this.redeemTimeoutBeforeCommitSeen.add(input.operationId);
      return {
        outcome: "AMBIGUOUS",
        errorCode: "PROVIDER_TIMEOUT",
        errorMessage: "Mock redeem timeout before commit",
      };
    }

    this.redeemRecords.set(input.operationId, input.now);
    if (this.redeemMode === "TIMEOUT_AFTER_SUCCESS") {
      return {
        outcome: "AMBIGUOUS",
        errorCode: "PROVIDER_TIMEOUT",
        errorMessage: "Mock redeem timeout after commit",
      };
    }
    return { outcome: "REDEEMED", usedAt: input.now };
  }

  async getRedeemStatus(operationId: string): Promise<ProviderRedeemStatusResult> {
    const existing = this.redeemRecords.get(operationId);
    if (existing) return { status: "REDEEMED", usedAt: existing };
    if (this.redeemFailed.has(operationId)) {
      return {
        status: "FAILED",
        errorCode: "PROVIDER_REDEEM_REJECTED",
        errorMessage: "Mock external provider rejected redeem",
      };
    }
    if (this.redeemMode === "UNRESOLVABLE") {
      return {
        status: "UNKNOWN",
        errorCode: "PROVIDER_UNKNOWN",
        errorMessage: "Mock redeem status unresolvable",
      };
    }
    return { status: "NOT_FOUND" };
  }

  async cancel(input: ProviderCancelInput): Promise<ProviderCancelResult> {
    const existing = this.cancelRecords.get(input.operationId);
    if (existing) {
      return { outcome: "CANCELLED", cancelledAt: existing };
    }
    if (this.cancelFailed.has(input.operationId)) {
      return {
        outcome: "CONFIRMED_FAILURE",
        errorCode: "PROVIDER_CANCEL_REJECTED",
        errorMessage: "Mock external provider rejected cancel",
      };
    }
    if (this.cancelMode === "CONFIRMED_FAILURE") {
      this.cancelFailed.add(input.operationId);
      return {
        outcome: "CONFIRMED_FAILURE",
        errorCode: "PROVIDER_CANCEL_REJECTED",
        errorMessage: "Mock external provider rejected cancel",
      };
    }
    if (this.cancelMode === "UNRESOLVABLE") {
      return {
        outcome: "AMBIGUOUS",
        errorCode: "PROVIDER_TIMEOUT",
        errorMessage: "Mock cancel unresolvable timeout",
      };
    }
    if (
      this.cancelMode === "TIMEOUT_BEFORE_COMMIT" &&
      !this.cancelTimeoutBeforeCommitSeen.has(input.operationId)
    ) {
      this.cancelTimeoutBeforeCommitSeen.add(input.operationId);
      return {
        outcome: "AMBIGUOUS",
        errorCode: "PROVIDER_TIMEOUT",
        errorMessage: "Mock cancel timeout before commit",
      };
    }

    this.cancelRecords.set(input.operationId, input.now);
    if (this.cancelMode === "TIMEOUT_AFTER_SUCCESS") {
      return {
        outcome: "AMBIGUOUS",
        errorCode: "PROVIDER_TIMEOUT",
        errorMessage: "Mock cancel timeout after commit",
      };
    }
    return { outcome: "CANCELLED", cancelledAt: input.now };
  }

  async getCancelStatus(operationId: string): Promise<ProviderCancelStatusResult> {
    const existing = this.cancelRecords.get(operationId);
    if (existing) return { status: "CANCELLED", cancelledAt: existing };
    if (this.cancelFailed.has(operationId)) {
      return {
        status: "FAILED",
        errorCode: "PROVIDER_CANCEL_REJECTED",
        errorMessage: "Mock external provider rejected cancel",
      };
    }
    if (this.cancelMode === "UNRESOLVABLE") {
      return {
        status: "UNKNOWN",
        errorCode: "PROVIDER_UNKNOWN",
        errorMessage: "Mock cancel status unresolvable",
      };
    }
    return { status: "NOT_FOUND" };
  }
}

export const nativeVoucherProvider = new NativeVoucherProvider();
export const mockExternalVoucherProvider = new MockExternalVoucherProvider();

export function getVoucherProvider(providerKey: string): VoucherProviderPort | null {
  if (providerKey === PROVIDER_KEY_NATIVE) return nativeVoucherProvider;
  if (providerKey === PROVIDER_KEY_MOCK_EXTERNAL) return mockExternalVoucherProvider;
  return null;
}
