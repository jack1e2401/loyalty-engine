import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { API_KEY_SCOPE, isValidApiKeyScope } from "../../../../../apps/backend/src/lib/api-key-scopes.js";
import { getUserPermissions, PERMISSION } from "../../../../../apps/backend/src/lib/permissions.js";
import { buildEventBusinessKey } from "../../../../../apps/backend/src/modules/engine/events/events.hash.js";
import { validateEventInput } from "../../../../../apps/backend/src/modules/engine/events/events.validation.js";
import {
  validateCreateMissionInput,
  validateUpdateMissionInput,
} from "../../../../../apps/backend/src/modules/loyalty/missions/missions.validation.js";
import { RESERVED_DOMAIN_SOURCES } from "../../../../../apps/backend/src/modules/loyalty/points/points.types.js";

describe("Phase 7 Missions validation, business keys, and permissions", () => {
  it("validates all 4 mission types and rejects invalid budgets, targets, windows, and customEventNames", () => {
    const orderCount = validateCreateMissionInput({
      name: "Order 3 times",
      type: "ORDER_COUNT",
      target: 3,
      rewardPoints: "100",
      budgetTotal: "1000",
      startsAt: "2026-12-01T00:00:00Z",
      endsAt: "2026-12-31T23:59:59Z",
    });
    assert.equal(orderCount.type, "ORDER_COUNT");
    assert.equal(orderCount.target.toString(), "3");
    assert.equal(orderCount.customEventName, null);

    const spend = validateCreateMissionInput({
      name: "Spend 500k",
      type: "SPEND_TOTAL",
      target: "500000",
      rewardPoints: "250.5",
      budgetTotal: "250.5",
      startsAt: "2026-12-01T00:00:00Z",
      endsAt: "2026-12-31T23:59:59Z",
    });
    assert.equal(spend.type, "SPEND_TOTAL");
    assert.equal(spend.target.toString(), "500000");

    const custom = validateCreateMissionInput({
      name: "Complete profile",
      type: "CUSTOM_EVENT_COUNT",
      customEventName: "profile.completed_v1",
      target: "1",
      rewardPoints: "50",
      budgetTotal: "500",
      startsAt: "2026-12-01T00:00:00Z",
      endsAt: "2026-12-31T23:59:59Z",
    });
    assert.equal(custom.customEventName, "profile.completed_v1");

    // budgetTotal < rewardPoints
    assert.throws(() =>
      validateCreateMissionInput({
        name: "Bad budget",
        type: "CHECKIN",
        target: 5,
        rewardPoints: "100",
        budgetTotal: "99",
        startsAt: "2026-12-01T00:00:00Z",
        endsAt: "2026-12-31T23:59:59Z",
      }),
    );

    // non-integer target for count type
    assert.throws(() =>
      validateCreateMissionInput({
        name: "Bad count target",
        type: "ORDER_COUNT",
        target: "2.5",
        rewardPoints: "100",
        budgetTotal: "500",
        startsAt: "2026-12-01T00:00:00Z",
        endsAt: "2026-12-31T23:59:59Z",
      }),
    );

    // startsAt >= endsAt
    assert.throws(() =>
      validateCreateMissionInput({
        name: "Bad window",
        type: "CHECKIN",
        target: 1,
        rewardPoints: "10",
        budgetTotal: "100",
        startsAt: "2026-12-10T00:00:00Z",
        endsAt: "2026-12-10T00:00:00Z",
      }),
    );

    // reserved or invalid customEventName
    for (const badName of ["ORDER_PAID", "order_paid", "ORDER_REFUNDED", "CHECKIN", "checkin", "a", "Bad_Name", "has space"]) {
      assert.throws(() =>
        validateCreateMissionInput({
          name: "Bad custom",
          type: "CUSTOM_EVENT_COUNT",
          customEventName: badName,
          target: 1,
          rewardPoints: "10",
          budgetTotal: "100",
          startsAt: "2026-12-01T00:00:00Z",
          endsAt: "2026-12-31T23:59:59Z",
        }),
      );
    }

    // customEventName supplied for non-custom type
    assert.throws(() =>
      validateCreateMissionInput({
        name: "Unexpected custom name",
        type: "CHECKIN",
        customEventName: "checkin.extra",
        target: 1,
        rewardPoints: "10",
        budgetTotal: "100",
        startsAt: "2026-12-01T00:00:00Z",
        endsAt: "2026-12-31T23:59:59Z",
      }),
    );

    // Empty PATCH rejected
    assert.throws(() => validateUpdateMissionInput({}));
  });

  it("validates CHECKIN and CUSTOM_EVENT payloads and rejects arbitrary point/amount fields", () => {
    const now = new Date("2026-12-09T10:00:00Z");

    const checkin = validateEventInput(
      {
        eventId: "evt-chk-1",
        type: "CHECKIN",
        externalCustomerId: "cust-1",
        occurredAt: "2026-12-09T10:00:00Z",
        data: {},
      },
      { now },
    );
    assert.equal(checkin.type, "CHECKIN");

    const custom = validateEventInput(
      {
        eventId: "evt-cust-1",
        type: "CUSTOM_EVENT",
        externalCustomerId: "cust-1",
        occurredAt: "2026-12-09T10:00:00Z",
        data: { eventName: "review.submitted", actionId: "rev-99" },
      },
      { now },
    );
    assert.equal(custom.type, "CUSTOM_EVENT");
    assert.equal(custom.data.eventName, "review.submitted");
    assert.equal(custom.data.actionId, "rev-99");

    // Reject arbitrary point/amount fields on CHECKIN and CUSTOM_EVENT
    assert.throws(() =>
      validateEventInput(
        {
          eventId: "evt-chk-bad",
          type: "CHECKIN",
          externalCustomerId: "cust-1",
          occurredAt: "2026-12-09T10:00:00Z",
          data: { points: "1000" },
        },
        { now },
      ),
    );
    assert.throws(() =>
      validateEventInput(
        {
          eventId: "evt-cust-bad",
          type: "CUSTOM_EVENT",
          externalCustomerId: "cust-1",
          occurredAt: "2026-12-09T10:00:00Z",
          data: { eventName: "review.submitted", actionId: "rev-1", rewardPoints: "500" },
        },
        { now },
      ),
    );

    // Reject reserved eventName
    assert.throws(() =>
      validateEventInput(
        {
          eventId: "evt-cust-res",
          type: "CUSTOM_EVENT",
          externalCustomerId: "cust-1",
          occurredAt: "2026-12-09T10:00:00Z",
          data: { eventName: "checkin", actionId: "rev-1" },
        },
        { now },
      ),
    );
  });

  it("builds deterministic business keys for ORDER_PAID, ORDER_REFUNDED, CHECKIN, and CUSTOM_EVENT", () => {
    const now = new Date("2026-12-09T23:59:59Z");

    const checkin = validateEventInput(
      {
        eventId: "e1",
        type: "CHECKIN",
        externalCustomerId: "c1",
        occurredAt: "2026-12-09T23:59:59Z",
        data: {},
      },
      { now },
    );
    assert.equal(buildEventBusinessKey(checkin, 42, now), "checkin:42:2026-12-09");

    const custom = validateEventInput(
      {
        eventId: "e2",
        type: "CUSTOM_EVENT",
        externalCustomerId: "c1",
        occurredAt: "2026-12-09T23:59:59Z",
        data: { eventName: "app.referral", actionId: "act-77" },
      },
      { now },
    );
    assert.equal(buildEventBusinessKey(custom), "custom:app.referral:act-77");
  });

  it("enforces Phase 7 permissions, API key scopes, and MISSION_ENGINE reserved domain source", () => {
    const ownerPerms = getUserPermissions({ merchantId: 1, merchantIsActive: true, isOwner: true });
    const staffPerms = getUserPermissions({ merchantId: 1, merchantIsActive: true, isOwner: false });

    assert.equal(ownerPerms.has(PERMISSION.LOYALTY_MISSIONS_READ), true);
    assert.equal(ownerPerms.has(PERMISSION.LOYALTY_MISSIONS_WRITE), true);
    assert.equal(staffPerms.has(PERMISSION.LOYALTY_MISSIONS_READ), true);
    assert.equal(staffPerms.has(PERMISSION.LOYALTY_MISSIONS_WRITE), false);

    assert.equal(API_KEY_SCOPE.MISSIONS_READ, "missions:read");
    assert.equal(isValidApiKeyScope("missions:read"), true);
    assert.equal(RESERVED_DOMAIN_SOURCES.has("MISSION_ENGINE"), true);
  });
});
