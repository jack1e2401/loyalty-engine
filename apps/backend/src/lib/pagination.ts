import { HttpError } from "./http-error.js";

export interface PaginationParams {
  page: number;
  limit: number;
  skip: number;
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

function readPositiveIntQuery(value: unknown, fieldDefault: number, max?: number): number {
  if (value === undefined) return fieldDefault;
  if (typeof value !== "string" || !/^\d+$/.test(value.trim())) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  const parsed = Number(value.trim());
  if (!Number.isSafeInteger(parsed) || parsed < 1 || (max !== undefined && parsed > max)) {
    throw new HttpError(400, "INVALID_INPUT");
  }
  return parsed;
}

export function readPaginationQuery(query: Record<string, unknown>): PaginationParams {
  const page = readPositiveIntQuery(query.page, DEFAULT_PAGE);
  const limit = readPositiveIntQuery(query.limit, DEFAULT_LIMIT, MAX_LIMIT);
  return {
    page,
    limit,
    skip: (page - 1) * limit,
  };
}

export function buildPaginationMeta(page: number, limit: number, total: number): PaginationMeta {
  return {
    page,
    limit,
    total,
    totalPages: total === 0 ? 0 : Math.ceil(total / limit),
  };
}
