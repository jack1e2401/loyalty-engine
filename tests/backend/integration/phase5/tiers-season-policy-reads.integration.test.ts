import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { API_KEY_SCOPE } from "../../../../apps/backend/src/lib/api-key-scopes.js";
import { FixedDecimal } from "../../../../apps/backend/src/lib/decimal.js";
import { apiRequest, startIntegrationTestContext, type TestContext } from "../helpers/test-server.js";
import {
  assertCustomerWalletInvariants,
  configureTierProgram,
  createApiKey,
  login,
  postEvent,
  provisionMerchant,
  setupEventTenant,
  STANDARD_RESET_MAPPING,
  STANDARD_TIERS,
} from "./helpers.js";

describe("Phase 5 Tier Engine — Seasonal Reset, Policy Apply & Progress/History Reads (T19-T24, T26)", () => {
  let ctx: TestContext;
  let engineEventsService: (typeof import("../../../../apps/backend/src/modules/engine/events/events.service.js"))["engineEventsService"];
  let SeasonResetScheduler: (typeof import("../../../../apps/backend/src/modules/loyalty/tiers/tiers.scheduler.js"))["SeasonResetScheduler"];

  before(async () => {
    ctx = await startIntegrationTestContext();
    ({ engineEventsService } = await import("../../../../apps/backend/src/modules/engine/events/events.service.js"));
    ({ SeasonResetScheduler } = await import("../../../../apps/backend/src/modules/loyalty/tiers/tiers.scheduler.js"));
  });

  beforeEach(async () => {
    await ctx.resetDatabase();
  });

  after(async () => {
    await ctx.close();
  });

  it("T19, T20, T21, T22, T23: seasonal soft reset, pending policy activation, invalid mapping rejection, old-season refund & scheduler idempotency", async () => {
    const { merchant, ownerToken } = await setupEventTenant(ctx, "t19-season");

    // Create seasonal program (1 month duration)
    await configureTierProgram(ctx, ownerToken, {
      mode: "POINTS",
      sources: ["BASE"],
      season: {
        enabled: true,
        durationMonths: 1,
        resetMapping: STANDARD_RESET_MAPPING,
      },
    });

    const progAfterCreate = await apiRequest<{
      currentSeasonNumber: number | null;
      seasonStartedAt: string | null;
      nextResetAt: string | null;
      activationMode: string;
    }>(ctx.baseUrl, "/api/merchant/loyalty/program", {
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(progAfterCreate.status, 200);
    assert.equal(progAfterCreate.body!.currentSeasonNumber, 1);
    assert.ok(progAfterCreate.body!.seasonStartedAt);
    assert.ok(progAfterCreate.body!.nextResetAt);
    assert.equal(progAfterCreate.body!.activationMode, "SEASONAL_RESET");

    // Customer 1 earns 2500 pts -> PLATINUM; Customer 2 earns 0 (remains BRONZE, unchanged-code reset test)
    const t0 = new Date("2026-01-31T10:00:00.000Z");
    await ctx.prisma.loyaltyProgram.update({
      where: { merchantId: merchant.id },
      data: {
        seasonStartedAt: t0,
        nextResetAt: new Date("2026-02-28T10:00:00.000Z"),
      },
    });

    const paidPlat = await engineEventsService.processEvent(
      merchant.id,
      1,
      {
        eventId: "evt-s1-plat",
        type: "ORDER_PAID",
        externalCustomerId: "CUS-PLAT",
        occurredAt: t0,
        data: { orderId: "ORD-S1-PLAT", amount: FixedDecimal.parse("25000000"), currency: "VND" },
      },
      { now: () => t0 },
    );
    assert.equal(paidPlat.status, "PROCESSED");

    const paidBronze = await engineEventsService.processEvent(
      merchant.id,
      1,
      {
        eventId: "evt-s1-brz",
        type: "ORDER_PAID",
        externalCustomerId: "CUS-BRZ",
        occurredAt: t0,
        data: { orderId: "ORD-S1-BRZ", amount: FixedDecimal.parse("1000000"), currency: "VND" },
      },
      { now: () => t0 },
    );
    assert.equal(paidBronze.status, "PROCESSED");

    // T23: Invalid pending config where active seasonResetMapping target ("GOLD") is removed from pendingConfig.tiers -> rejected early on PUT
    const invalidPendingRes = await apiRequest(ctx.baseUrl, "/api/merchant/loyalty/program", {
      method: "PUT",
      headers: { authorization: `Bearer ${ownerToken}` },
      body: {
        earn: { base: { amountPerPoint: "10000" }, cap: null, rules: [] },
        expiration: { mode: "NEVER", expiryDays: null },
        qualification: { mode: "POINTS", sources: ["BASE"] },
        tiers: [
          { code: "BRONZE", name: "Bronze", threshold: "0", multiplier: "1", color: null, icon: null },
          { code: "PLATINUM", name: "Platinum", threshold: "2000", multiplier: "2", color: null, icon: null },
        ],
        season: {
          enabled: true,
          durationMonths: 2,
          resetMapping: { PLATINUM: "BRONZE", BRONZE: "BRONZE" },
        },
      },
    });
    assert.equal(invalidPendingRes.status, 409);

    // T22: Valid pending config (new GOLD threshold = 1500, duration = 2 months)
    const validPendingRes = await apiRequest(ctx.baseUrl, "/api/merchant/loyalty/program", {
      method: "PUT",
      headers: { authorization: `Bearer ${ownerToken}` },
      body: {
        earn: { base: { amountPerPoint: "10000" }, cap: null, rules: [] },
        expiration: { mode: "NEVER", expiryDays: null },
        qualification: { mode: "POINTS", sources: ["BASE"] },
        tiers: [
          { code: "BRONZE", name: "Bronze", threshold: "0", multiplier: "1", color: null, icon: null },
          { code: "SILVER", name: "Silver", threshold: "600", multiplier: "1.2", color: null, icon: null },
          { code: "GOLD", name: "Gold", threshold: "1500", multiplier: "1.5", color: null, icon: null },
          { code: "PLATINUM", name: "Platinum", threshold: "3000", multiplier: "2", color: null, icon: null },
        ],
        season: {
          enabled: true,
          durationMonths: 2,
          resetMapping: STANDARD_RESET_MAPPING,
        },
      },
    });
    assert.equal(validPendingRes.status, 200);

    // T19 + T20: Run SeasonResetScheduler at exact boundary 2026-02-28T10:00:00Z twice!
    const tReset = new Date("2026-02-28T10:00:00.000Z");
    const scheduler = new SeasonResetScheduler({
      enabled: false,
      intervalMs: 60_000,
      now: () => tReset,
    });
    const run1 = await scheduler.runOnce();
    assert.equal(run1.programsReset, 1);
    assert.equal(run1.membershipsUpdated, 2);

    // Duplicate tick is a no-op!
    const run2 = await scheduler.runOnce();
    assert.equal(run2.programsReset, 0);
    assert.equal(run2.membershipsUpdated, 0);

    // Verify program moved to v2, season 2, pending cleared, nextResetAt = 2026-04-28T10:00:00Z
    const progAfterReset = await apiRequest<{
      activePolicy: { version: number };
      pendingConfig: unknown;
      currentSeasonNumber: number;
      nextResetAt: string;
    }>(ctx.baseUrl, "/api/merchant/loyalty/program", {
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(progAfterReset.body!.activePolicy.version, 2);
    assert.equal(progAfterReset.body!.pendingConfig, null);
    assert.equal(progAfterReset.body!.currentSeasonNumber, 2);
    assert.equal(progAfterReset.body!.nextResetAt, "2026-04-28T10:00:00.000Z");

    // Verify CUS-PLAT reset to GOLD with new GOLD threshold 1500, wallet untouched (2500)!
    const cusPlat = await ctx.prisma.customer.findUniqueOrThrow({
      where: { merchantId_externalCustomerId: { merchantId: merchant.id, externalCustomerId: "CUS-PLAT" } },
    });
    const memPlat = await ctx.prisma.loyaltyMembership.findUniqueOrThrow({
      where: { customerId: cusPlat.id },
      include: { tier: true },
    });
    assert.equal(memPlat.tier?.code, "GOLD");
    assert.equal(FixedDecimal.parse(memPlat.qualificationValue.toString()).toString(), "1500");
    await assertCustomerWalletInvariants(ctx, merchant.id, cusPlat.id, "2500");

    // Verify CUS-BRZ (unchanged code BRONZE->BRONZE) still got a SEASON_RESET history entry!
    const cusBrz = await ctx.prisma.customer.findUniqueOrThrow({
      where: { merchantId_externalCustomerId: { merchantId: merchant.id, externalCustomerId: "CUS-BRZ" } },
    });
    const memBrz = await ctx.prisma.loyaltyMembership.findUniqueOrThrow({
      where: { customerId: cusBrz.id },
      include: { tier: true },
    });
    assert.equal(memBrz.tier?.code, "BRONZE");
    assert.equal(FixedDecimal.parse(memBrz.qualificationValue.toString()).toString(), "0");
    const brzResetHistory = await ctx.prisma.loyaltyTierHistory.findMany({
      where: { membershipId: memBrz.id, reason: "SEASON_RESET" },
    });
    assert.equal(brzResetHistory.length, 1);
    assert.equal(brzResetHistory[0]!.previousSeasonNumber, 1);
    assert.equal(brzResetHistory[0]!.seasonNumber, 2);

    // T21: Refund of season 1 order in season 2 reverses wallet points (-2500 -> 0) but does NOT reduce season 2 qualification (stays 1500, reason OLD_SEASON)!
    const oldRefund = await engineEventsService.processEvent(
      merchant.id,
      1,
      {
        eventId: "evt-s2-old-refund",
        type: "ORDER_REFUNDED",
        externalCustomerId: "CUS-PLAT",
        occurredAt: tReset,
        data: { orderId: "ORD-S1-PLAT", refundType: "FULL", refundAmount: FixedDecimal.parse("25000000"), currency: "VND" },
      },
      { now: () => tReset },
    );
    assert.equal(oldRefund.status, "PROCESSED");
    assert.deepEqual((oldRefund.result as { qualification: Record<string, unknown> }).qualification, {
      mode: "POINTS",
      delta: "0",
      valueAfter: "1500",
      seasonNumber: 2,
      tierBefore: "GOLD",
      tierAfter: "GOLD",
      policyVersion: 2,
      reason: "OLD_SEASON",
    });
    await assertCustomerWalletInvariants(ctx, merchant.id, cusPlat.id, "0");

    // T21: Replay of season 1 paid event returns exact original season 1 result!
    const replayS1 = await engineEventsService.processEvent(
      merchant.id,
      1,
      {
        eventId: "evt-s1-plat",
        type: "ORDER_PAID",
        externalCustomerId: "CUS-PLAT",
        occurredAt: t0,
        data: { orderId: "ORD-S1-PLAT", amount: FixedDecimal.parse("25000000"), currency: "VND" },
      },
      { now: () => tReset },
    );
    assert.deepEqual(replayS1, paidPlat);
  });

  it("T24 & T26: Non-season APPLY_NOW recalculates tiers without false same-code history, and progress/history reads enforce RBAC & tenant isolation", async () => {
    const { merchant, ownerToken, eventKey } = await setupEventTenant(ctx, "t24-apply");
    await configureTierProgram(ctx, ownerToken, {
      mode: "POINTS",
      sources: ["BASE"],
      tiers: STANDARD_TIERS,
    });

    // Customer A earns 800 pts -> SILVER (threshold 500)
    await postEvent(ctx, eventKey, {
      eventId: "evt-t24-a",
      type: "ORDER_PAID",
      externalCustomerId: "CUS-A",
      occurredAt: new Date(Date.now() - 60_000).toISOString(),
      data: { orderId: "ORD-T24-A", amount: "8000000", currency: "VND" },
    });

    // Customer B earns 1200 pts -> GOLD (threshold 1000)
    await postEvent(ctx, eventKey, {
      eventId: "evt-t24-b",
      type: "ORDER_PAID",
      externalCustomerId: "CUS-B",
      occurredAt: new Date(Date.now() - 50_000).toISOString(),
      data: { orderId: "ORD-T24-B", amount: "12000000", currency: "VND" },
    });

    // T24: Lower GOLD threshold from 1000 -> 700 and apply!
    // CUS-A (800) promotes SILVER -> GOLD (1 POLICY_APPLIED history row)
    // CUS-B (1200) stays GOLD -> GOLD (0 POLICY_APPLIED history rows, tierId remapped to v2 GOLD)
    await configureTierProgram(ctx, ownerToken, {
      mode: "POINTS",
      sources: ["BASE"],
      tiers: [
        { code: "BRONZE", name: "Bronze", threshold: "0", multiplier: "1", color: null, icon: null },
        { code: "SILVER", name: "Silver", threshold: "500", multiplier: "1.2", color: null, icon: null },
        { code: "GOLD", name: "Gold", threshold: "700", multiplier: "1.5", color: null, icon: null },
        { code: "PLATINUM", name: "Platinum", threshold: "2000", multiplier: "2", color: null, icon: null },
      ],
    });

    const cusA = await ctx.prisma.customer.findUniqueOrThrow({
      where: { merchantId_externalCustomerId: { merchantId: merchant.id, externalCustomerId: "CUS-A" } },
    });
    const cusB = await ctx.prisma.customer.findUniqueOrThrow({
      where: { merchantId_externalCustomerId: { merchantId: merchant.id, externalCustomerId: "CUS-B" } },
    });

    const memA = await ctx.prisma.loyaltyMembership.findUniqueOrThrow({
      where: { customerId: cusA.id },
      include: { tier: true },
    });
    const memB = await ctx.prisma.loyaltyMembership.findUniqueOrThrow({
      where: { customerId: cusB.id },
      include: { tier: true },
    });

    assert.equal(memA.tier?.code, "GOLD");
    assert.equal(memB.tier?.code, "GOLD");
    assert.equal(
      await ctx.prisma.loyaltyTierHistory.count({ where: { membershipId: memA.id, reason: "POLICY_APPLIED" } }),
      1,
    );
    assert.equal(
      await ctx.prisma.loyaltyTierHistory.count({ where: { membershipId: memB.id, reason: "POLICY_APPLIED" } }),
      0,
    );

    // T26: Membership list includes qualification progress; tier-history returns paginated transitions
    const listRes = await apiRequest<{
      memberships: Array<{
        id: number;
        customer: { externalCustomerId: string };
        qualification: {
          mode: string;
          value: string;
          unit: string | null;
          nextTier: { code: string; threshold: string } | null;
          remaining: string | null;
        };
      }>;
    }>(ctx.baseUrl, "/api/merchant/loyalty/memberships", {
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(listRes.status, 200);
    const listA = listRes.body!.memberships.find((m) => m.customer.externalCustomerId === "CUS-A")!;
    assert.deepEqual(listA.qualification, {
      mode: "POINTS",
      value: "800",
      unit: "POINTS",
      seasonNumber: null,
      nextResetAt: null,
      nextTier: { code: "PLATINUM", threshold: "2000" },
      remaining: "1200",
    });

    const histRes = await apiRequest<{
      history: Array<{ previousTierCode: string | null; newTierCode: string | null; reason: string }>;
      pagination: { total: number };
    }>(ctx.baseUrl, `/api/merchant/loyalty/memberships/${memA.id}/tier-history?page=1&limit=10`, {
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(histRes.status, 200);
    assert.equal(histRes.body!.pagination.total, 2); // ORDER_PAID (BRONZE->SILVER), POLICY_APPLIED (SILVER->GOLD)
    assert.equal(histRes.body!.history[0]!.reason, "POLICY_APPLIED");
    assert.equal(histRes.body!.history[1]!.reason, "ORDER_PAID");

    // Tenant isolation: Merchant B cannot read Merchant A's membership tier-history
    await provisionMerchant(ctx, "t26-other", "owner@t26-other.test");
    const otherToken = await login(ctx, "owner@t26-other.test");
    const foreignHistRes = await apiRequest(
      ctx.baseUrl,
      `/api/merchant/loyalty/memberships/${memA.id}/tier-history`,
      { headers: { authorization: `Bearer ${otherToken}` } },
    );
    assert.equal(foreignHistRes.status, 404);

    // Engine customer membership read also exposes qualification progress
    const readKey = await createApiKey(ctx, ownerToken, "Cust Read", [API_KEY_SCOPE.CUSTOMERS_READ]);
    const engineMemRes = await apiRequest<{
      membership: { qualification: { value: string; remaining: string } };
    }>(ctx.baseUrl, `/api/engine/v1/customers/by-external/CUS-A/membership`, {
      headers: { "x-api-key": readKey },
    });
    assert.equal(engineMemRes.status, 200);
    assert.equal(engineMemRes.body!.membership.qualification.value, "800");
    assert.equal(engineMemRes.body!.membership.qualification.remaining, "1200");
  });

  it("applyPending initializes currentSeasonNumber=1, seasonStartedAt, and nextResetAt when enabling season on 0-member program", async () => {
    const { ownerToken } = await setupEventTenant(ctx, "season-enable-apply");
    await configureTierProgram(ctx, ownerToken, {
      mode: "POINTS",
      sources: ["BASE"],
      season: { enabled: false, durationMonths: null, resetMapping: null },
    });

    const putSeasonRes = await apiRequest(ctx.baseUrl, "/api/merchant/loyalty/program", {
      method: "PUT",
      headers: { authorization: `Bearer ${ownerToken}` },
      body: {
        earn: { base: { amountPerPoint: "10000" }, cap: null, rules: [] },
        expiration: { mode: "NEVER", expiryDays: null },
        qualification: { mode: "POINTS", sources: ["BASE"] },
        tiers: STANDARD_TIERS,
        season: {
          enabled: true,
          durationMonths: 3,
          resetMapping: STANDARD_RESET_MAPPING,
        },
      },
    });
    assert.equal(putSeasonRes.status, 200);

    const applyRes = await apiRequest<{
      activationMode: string;
      currentSeasonNumber: number | null;
      seasonStartedAt: string | null;
      nextResetAt: string | null;
    }>(ctx.baseUrl, "/api/merchant/loyalty/program/apply", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    assert.equal(applyRes.status, 200);
    assert.equal(applyRes.body!.activationMode, "SEASONAL_RESET");
    assert.equal(applyRes.body!.currentSeasonNumber, 1);
    assert.ok(applyRes.body!.seasonStartedAt);
    assert.ok(applyRes.body!.nextResetAt);
  });
});
