import { FixedDecimal } from "../../../lib/decimal.js";
import { HttpError } from "../../../lib/http-error.js";
import { prisma } from "../../../lib/prisma.js";
import { Prisma } from "../../../generated/prisma/client.js";
import type {
  ActivationMode,
  EarnRuleCondition,
  EarnRuleEffectType,
  ExpirationMode,
  LoyaltyProgramConfig,
  QualificationMode,
  QualificationSource,
} from "./program.types.js";
import { areProgramConfigsEqual, parseProgramConfig } from "./program.validation.js";

const versionInclude = {
  tiers: { orderBy: { sortOrder: "asc" as const } },
  earnRules: { orderBy: { sortOrder: "asc" as const } },
} as const;

type LoadedVersion = Prisma.LoyaltyPolicyVersionGetPayload<{
  include: typeof versionInclude;
}>;

export interface ProgramViewDto {
  programId: number;
  activePolicy: {
    version: number;
    activatedAt: string;
    config: LoyaltyProgramConfig;
  };
  pendingConfig: LoyaltyProgramConfig | null;
  activationMode: ActivationMode;
  tierMemberCounts: Record<string, number>;
}

export interface PolicyVersionSummaryDto {
  version: number;
  activatedAt: string;
  qualificationMode: QualificationMode;
  expirationMode: ExpirationMode;
  seasonEnabled: boolean;
  tierCount: number;
  ruleCount: number;
}

export interface PolicyVersionDetailDto {
  version: number;
  activatedAt: string;
  config: LoyaltyProgramConfig;
}

function formatDecimal(value: Prisma.Decimal | string | number): string {
  return FixedDecimal.parse(value.toString()).toString();
}

export function versionToConfig(version: LoadedVersion): LoyaltyProgramConfig {
  return {
    earn: {
      base: {
        amountPerPoint: formatDecimal(version.amountPerPoint),
      },
      cap: version.earnCap !== null ? formatDecimal(version.earnCap) : null,
      rules: version.earnRules.map((rule) => ({
        code: rule.code,
        name: rule.name,
        conditions: rule.conditions as unknown as EarnRuleCondition[],
        effect: {
          type: rule.effectType as EarnRuleEffectType,
          value: formatDecimal(rule.effectValue),
        },
      })),
    },
    expiration: {
      mode: version.expirationMode as ExpirationMode,
      expiryDays: version.expiryDays,
    },
    qualification: {
      mode: version.qualificationMode as QualificationMode,
      sources: version.qualificationSources as unknown as QualificationSource[],
    },
    tiers: version.tiers.map((tier) => ({
      code: tier.code,
      name: tier.name,
      threshold: formatDecimal(tier.threshold),
      multiplier: formatDecimal(tier.multiplier),
      color: tier.color,
      icon: tier.icon,
    })),
    season: {
      enabled: version.seasonEnabled,
      durationMonths: version.seasonDurationMonths,
      resetMapping: (version.seasonResetMapping as Record<string, string> | null) ?? null,
    },
  };
}

function toProgramViewDto(
  programId: number,
  activeVersion: LoadedVersion,
  pendingConfig: Prisma.JsonValue | null,
  tierMemberCounts: Record<string, number>,
): ProgramViewDto {
  const activeConfig = versionToConfig(activeVersion);
  return {
    programId,
    activePolicy: {
      version: activeVersion.version,
      activatedAt: activeVersion.activatedAt.toISOString(),
      config: activeConfig,
    },
    pendingConfig: (pendingConfig as LoyaltyProgramConfig | null) ?? null,
    activationMode: activeConfig.season.enabled ? "SEASONAL_RESET" : "APPLY_NOW",
    tierMemberCounts,
  };
}

async function computeTierMemberCounts(
  db: Prisma.TransactionClient | typeof prisma,
  programId: number,
  activeVersion: LoadedVersion,
): Promise<Record<string, number>> {
  if (activeVersion.qualificationMode === "NONE" || activeVersion.tiers.length === 0) {
    return {};
  }
  const counts: Record<string, number> = {};
  const codeById = new Map<number, string>();
  for (const tier of activeVersion.tiers) {
    counts[tier.code] = 0;
    codeById.set(tier.id, tier.code);
  }
  const grouped = await db.loyaltyMembership.groupBy({
    by: ["tierId"],
    where: { programId, tierId: { not: null } },
    _count: { _all: true },
  });
  for (const row of grouped) {
    if (row.tierId === null) continue;
    const code = codeById.get(row.tierId);
    if (code !== undefined) {
      counts[code] = row._count._all;
    }
  }
  return counts;
}

async function createVersionInTx(
  tx: Prisma.TransactionClient,
  programId: number,
  versionNumber: number,
  config: LoyaltyProgramConfig,
): Promise<LoadedVersion> {
  return tx.loyaltyPolicyVersion.create({
    data: {
      programId,
      version: versionNumber,
      amountPerPoint: config.earn.base.amountPerPoint,
      earnCap: config.earn.cap,
      expirationMode: config.expiration.mode,
      expiryDays: config.expiration.expiryDays,
      qualificationMode: config.qualification.mode,
      qualificationSources: config.qualification.sources as unknown as Prisma.InputJsonValue,
      seasonEnabled: config.season.enabled,
      seasonDurationMonths: config.season.durationMonths,
      seasonResetMapping:
        config.season.resetMapping !== null
          ? (config.season.resetMapping as unknown as Prisma.InputJsonValue)
          : Prisma.JsonNull,
      tiers: {
        create: config.tiers.map((tier, index) => ({
          code: tier.code,
          name: tier.name,
          threshold: tier.threshold,
          multiplier: tier.multiplier,
          color: tier.color,
          icon: tier.icon,
          sortOrder: index,
        })),
      },
      earnRules: {
        create: config.earn.rules.map((rule, index) => ({
          code: rule.code,
          name: rule.name,
          sortOrder: index,
          conditions: rule.conditions as unknown as Prisma.InputJsonValue,
          effectType: rule.effect.type,
          effectValue: rule.effect.value,
        })),
      },
    },
    include: versionInclude,
  });
}

async function getInUseTierCodesInTx(
  tx: Prisma.TransactionClient,
  programId: number,
  activeVersion: LoadedVersion,
): Promise<string[]> {
  const usedRows = await tx.loyaltyMembership.findMany({
    where: { programId, tierId: { not: null } },
    select: { tierId: true },
    distinct: ["tierId"],
  });
  const usedIds = new Set(usedRows.map((r) => r.tierId).filter((id): id is number => id !== null));
  return activeVersion.tiers.filter((t) => usedIds.has(t.id)).map((t) => t.code);
}

export async function findActiveProgramPolicyInTx(
  tx: Prisma.TransactionClient,
  merchantId: number,
): Promise<{
  programId: number;
  version: number;
  expirationMode: ExpirationMode;
  expiryDays: number | null;
  config: LoyaltyProgramConfig;
} | null> {
  const program = await tx.loyaltyProgram.findUnique({
    where: { merchantId },
    include: {
      activeVersion: { include: versionInclude },
    },
  });
  if (!program || !program.activeVersion) return null;
  return {
    programId: program.id,
    version: program.activeVersion.version,
    expirationMode: program.activeVersion.expirationMode as ExpirationMode,
    expiryDays: program.activeVersion.expiryDays,
    config: versionToConfig(program.activeVersion),
  };
}

export const loyaltyProgramRepository = {
  async findByMerchantId(merchantId: number): Promise<ProgramViewDto | null> {
    const program = await prisma.loyaltyProgram.findUnique({
      where: { merchantId },
      include: {
        activeVersion: { include: versionInclude },
      },
    });
    if (!program || !program.activeVersion) return null;
    const counts = await computeTierMemberCounts(prisma, program.id, program.activeVersion);
    return toProgramViewDto(program.id, program.activeVersion, program.pendingConfig, counts);
  },

  async upsertProgram(
    merchantId: number,
    config: LoyaltyProgramConfig,
  ): Promise<{ program: ProgramViewDto; created: boolean }> {
    const existing = await this.findByMerchantId(merchantId);
    if (!existing) {
      try {
        const program = await this.createWithV1(merchantId, config);
        return { program, created: true };
      } catch (error) {
        // Concurrent first-time PUT / can race on unique merchantId; fall back to saving pending.
        if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
          const program = await this.savePending(merchantId, config);
          return { program, created: false };
        }
        throw error;
      }
    }
    const program = await this.savePending(merchantId, config);
    return { program, created: false };
  },

  async createWithV1(merchantId: number, config: LoyaltyProgramConfig): Promise<ProgramViewDto> {
    return prisma.$transaction(async (tx) => {
      const program = await tx.loyaltyProgram.create({
        data: {
          merchantId,
          activeVersionId: null,
          pendingConfig: Prisma.JsonNull,
        },
      });
      const v1 = await createVersionInTx(tx, program.id, 1, config);
      await tx.loyaltyProgram.update({
        where: { id: program.id },
        data: { activeVersionId: v1.id },
      });
      const counts = await computeTierMemberCounts(tx, program.id, v1);
      return toProgramViewDto(program.id, v1, null, counts);
    });
  },

  async savePending(merchantId: number, config: LoyaltyProgramConfig): Promise<ProgramViewDto> {
    return prisma.$transaction(async (tx) => {
      const program = await tx.loyaltyProgram.findUnique({
        where: { merchantId },
        include: {
          activeVersion: { include: versionInclude },
          _count: { select: { memberships: true } },
        },
      });
      if (!program || !program.activeVersion) {
        throw new HttpError(404, "PROGRAM_NOT_CONFIGURED");
      }

      if (program._count.memberships > 0) {
        if (config.qualification.mode !== program.activeVersion.qualificationMode) {
          throw new HttpError(409, "QUALIFICATION_MODE_LOCKED");
        }
        if (config.season.enabled !== program.activeVersion.seasonEnabled) {
          throw new HttpError(409, "INVALID_ACTIVATION_MODE");
        }
      }

      const inUseCodes = await getInUseTierCodesInTx(tx, program.id, program.activeVersion);
      const nextCodes = new Set(config.tiers.map((t) => t.code));
      for (const code of inUseCodes) {
        if (!nextCodes.has(code)) {
          throw new HttpError(409, "TIER_IN_USE");
        }
      }

      const updated = await tx.loyaltyProgram.update({
        where: { id: program.id },
        data: { pendingConfig: config as unknown as Prisma.InputJsonValue },
      });
      const counts = await computeTierMemberCounts(tx, program.id, program.activeVersion);
      return toProgramViewDto(updated.id, program.activeVersion, updated.pendingConfig, counts);
    });
  },

  async clearPending(merchantId: number): Promise<ProgramViewDto> {
    const program = await prisma.loyaltyProgram.findUnique({
      where: { merchantId },
      include: { activeVersion: { include: versionInclude } },
    });
    if (!program || !program.activeVersion) {
      throw new HttpError(404, "PROGRAM_NOT_CONFIGURED");
    }
    const updated = await prisma.loyaltyProgram.update({
      where: { id: program.id },
      data: { pendingConfig: Prisma.JsonNull },
      include: { activeVersion: { include: versionInclude } },
    });
    const counts = await computeTierMemberCounts(prisma, updated.id, updated.activeVersion!);
    return toProgramViewDto(updated.id, updated.activeVersion!, updated.pendingConfig, counts);
  },

  async applyPending(merchantId: number): Promise<ProgramViewDto> {
    return prisma.$transaction(async (tx) => {
      const program = await tx.loyaltyProgram.findUnique({
        where: { merchantId },
        include: {
          activeVersion: { include: versionInclude },
          _count: { select: { memberships: true } },
        },
      });
      if (!program || !program.activeVersion) {
        throw new HttpError(404, "PROGRAM_NOT_CONFIGURED");
      }
      if (program.pendingConfig === null) {
        throw new HttpError(409, "NO_PENDING_CONFIG");
      }
      if (program.activeVersion.seasonEnabled) {
        throw new HttpError(409, "INVALID_ACTIVATION_MODE");
      }

      const pendingConfig = parseProgramConfig(program.pendingConfig);

      if (program._count.memberships > 0) {
        if (pendingConfig.qualification.mode !== program.activeVersion.qualificationMode) {
          throw new HttpError(409, "QUALIFICATION_MODE_LOCKED");
        }
        if (pendingConfig.season.enabled !== program.activeVersion.seasonEnabled) {
          throw new HttpError(409, "INVALID_ACTIVATION_MODE");
        }
      }

      const activeConfig = versionToConfig(program.activeVersion);
      if (areProgramConfigsEqual(activeConfig, pendingConfig)) {
        await tx.loyaltyProgram.update({
          where: { id: program.id },
          data: { pendingConfig: Prisma.JsonNull },
        });
        const counts = await computeTierMemberCounts(tx, program.id, program.activeVersion);
        return toProgramViewDto(program.id, program.activeVersion, null, counts);
      }

      const inUseCodes = await getInUseTierCodesInTx(tx, program.id, program.activeVersion);
      const nextCodes = new Set(pendingConfig.tiers.map((t) => t.code));
      for (const code of inUseCodes) {
        if (!nextCodes.has(code)) {
          throw new HttpError(409, "TIER_IN_USE");
        }
      }

      const latest = await tx.loyaltyPolicyVersion.findFirst({
        where: { programId: program.id },
        orderBy: { version: "desc" },
        select: { version: true },
      });
      const nextVersionNumber = (latest?.version ?? program.activeVersion.version) + 1;
      const newVersion = await createVersionInTx(tx, program.id, nextVersionNumber, pendingConfig);

      // Remap existing memberships from old version-specific tierId to new tierId by stable code.
      const newTierByCode = new Map(newVersion.tiers.map((t) => [t.code, t.id]));
      for (const oldTier of program.activeVersion.tiers) {
        const newTierId = newTierByCode.get(oldTier.code);
        if (newTierId !== undefined) {
          await tx.loyaltyMembership.updateMany({
            where: { programId: program.id, tierId: oldTier.id },
            data: { tierId: newTierId },
          });
        }
      }

      await tx.loyaltyProgram.update({
        where: { id: program.id },
        data: {
          activeVersionId: newVersion.id,
          pendingConfig: Prisma.JsonNull,
        },
      });

      const counts = await computeTierMemberCounts(tx, program.id, newVersion);
      return toProgramViewDto(program.id, newVersion, null, counts);
    });
  },

  async listVersions(merchantId: number): Promise<PolicyVersionSummaryDto[]> {
    const program = await prisma.loyaltyProgram.findUnique({
      where: { merchantId },
      select: { id: true },
    });
    if (!program) {
      throw new HttpError(404, "PROGRAM_NOT_CONFIGURED");
    }

    const versions = await prisma.loyaltyPolicyVersion.findMany({
      where: { programId: program.id },
      orderBy: { version: "desc" },
      include: {
        _count: {
          select: {
            tiers: true,
            earnRules: true,
          },
        },
      },
    });

    return versions.map((v) => ({
      version: v.version,
      activatedAt: v.activatedAt.toISOString(),
      qualificationMode: v.qualificationMode as QualificationMode,
      expirationMode: v.expirationMode as ExpirationMode,
      seasonEnabled: v.seasonEnabled,
      tierCount: v._count.tiers,
      ruleCount: v._count.earnRules,
    }));
  },

  async findVersion(merchantId: number, versionNumber: number): Promise<PolicyVersionDetailDto> {
    const program = await prisma.loyaltyProgram.findUnique({
      where: { merchantId },
      select: { id: true },
    });
    if (!program) {
      throw new HttpError(404, "PROGRAM_NOT_CONFIGURED");
    }

    const version = await prisma.loyaltyPolicyVersion.findUnique({
      where: {
        programId_version: {
          programId: program.id,
          version: versionNumber,
        },
      },
      include: versionInclude,
    });
    if (!version) {
      throw new HttpError(404, "NOT_FOUND");
    }

    return {
      version: version.version,
      activatedAt: version.activatedAt.toISOString(),
      config: versionToConfig(version),
    };
  },
};
