import { Prisma } from "../../../generated/prisma/client.js";
import { HttpError } from "../../../lib/http-error.js";
import { prisma } from "../../../lib/prisma.js";
import { getUniqueConstraintTarget } from "../../../lib/request-params.js";
import type { IdentifyMemberInput } from "./members.validation.js";

export interface EngineMemberDto {
  id: number;
  merchantId: number;
  email: string;
  phone: string | null;
  displayName: string | null;
  metadata: Prisma.JsonValue | null;
  createdAt: string;
  updatedAt: string;
}

const memberSelect = {
  id: true,
  merchantId: true,
  email: true,
  phone: true,
  displayName: true,
  metadata: true,
  createdAt: true,
  updatedAt: true,
} as const;

type SelectedMember = {
  id: number;
  merchantId: number;
  email: string;
  phone: string | null;
  displayName: string | null;
  metadata: Prisma.JsonValue | null;
  createdAt: Date;
  updatedAt: Date;
};

function toMemberDto(row: SelectedMember): EngineMemberDto {
  return {
    id: row.id,
    merchantId: row.merchantId,
    email: row.email,
    phone: row.phone,
    displayName: row.displayName,
    metadata: row.metadata,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function buildUpdateData(input: IdentifyMemberInput): Prisma.MerchantMembershipUpdateInput {
  const data: Prisma.MerchantMembershipUpdateInput = {};
  if (input.phone !== undefined) data.phone = input.phone;
  if (input.displayName !== undefined) data.displayName = input.displayName;
  if (input.metadata !== undefined) {
    data.metadata = input.metadata === null ? Prisma.JsonNull : input.metadata;
  }
  return data;
}

export const engineMembersRepository = {
  async identifyMember(
    merchantId: number,
    input: IdentifyMemberInput,
  ): Promise<{ member: EngineMemberDto; created: boolean }> {
    try {
      return await prisma.$transaction(async (tx) => {
        const existing = await tx.merchantMembership.findUnique({
          where: {
            merchantId_email: {
              merchantId,
              email: input.email,
            },
          },
          select: memberSelect,
        });

        if (!existing) {
          const created = await tx.merchantMembership.create({
            data: {
              merchantId,
              email: input.email,
              phone: input.phone ?? null,
              displayName: input.displayName ?? null,
              ...(input.metadata !== undefined
                ? { metadata: input.metadata === null ? Prisma.JsonNull : input.metadata }
                : {}),
            },
            select: memberSelect,
          });
          return { member: toMemberDto(created), created: true };
        }

        const updateData = buildUpdateData(input);
        if (Object.keys(updateData).length === 0) {
          return { member: toMemberDto(existing), created: false };
        }

        const updated = await tx.merchantMembership.update({
          where: { id: existing.id },
          data: updateData,
          select: memberSelect,
        });
        return { member: toMemberDto(updated), created: false };
      });
    } catch (error) {
      const target = getUniqueConstraintTarget(error);
      if (target !== null) {
        if (target.toLowerCase().includes("phone")) throw new HttpError(409, "MEMBER_PHONE_TAKEN");
        if (target.toLowerCase().includes("email")) throw new HttpError(409, "MEMBER_EMAIL_TAKEN");
        throw new HttpError(409, "MEMBER_CONFLICT");
      }
      throw error;
    }
  },

  async findMembers(merchantId: number, filter: { email?: string; phone?: string }): Promise<EngineMemberDto[]> {
    const rows = await prisma.merchantMembership.findMany({
      where: {
        merchantId,
        ...(filter.email ? { email: filter.email } : {}),
        ...(filter.phone ? { phone: filter.phone } : {}),
      },
      orderBy: { id: "desc" },
      take: 100,
      select: memberSelect,
    });
    return rows.map(toMemberDto);
  },

  async findById(merchantId: number, memberId: number): Promise<EngineMemberDto | null> {
    const row = await prisma.merchantMembership.findFirst({
      where: { id: memberId, merchantId },
      select: memberSelect,
    });
    return row ? toMemberDto(row) : null;
  },
};
