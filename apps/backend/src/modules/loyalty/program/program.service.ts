import { HttpError } from "../../../lib/http-error.js";
import { evaluateEarnPreview } from "./program.evaluator.js";
import {
  loyaltyProgramRepository,
  type PolicyVersionDetailDto,
  type PolicyVersionSummaryDto,
  type ProgramViewDto,
} from "./program.repository.js";
import type { LoyaltyProgramConfig, PreviewBreakdown, PreviewInput } from "./program.types.js";
import { parseProgramConfig } from "./program.validation.js";

export const loyaltyProgramService = {
  async getProgram(merchantId: number): Promise<ProgramViewDto> {
    const program = await loyaltyProgramRepository.findByMerchantId(merchantId);
    if (!program) throw new HttpError(404, "PROGRAM_NOT_CONFIGURED");
    return program;
  },

  async upsertProgram(
    merchantId: number,
    config: LoyaltyProgramConfig,
  ): Promise<{ program: ProgramViewDto; created: boolean }> {
    return loyaltyProgramRepository.upsertProgram(merchantId, config);
  },

  async cancelPending(merchantId: number): Promise<ProgramViewDto> {
    return loyaltyProgramRepository.clearPending(merchantId);
  },

  async applyPending(merchantId: number): Promise<ProgramViewDto> {
    return loyaltyProgramRepository.applyPending(merchantId);
  },

  async preview(merchantId: number, input: PreviewInput): Promise<PreviewBreakdown> {
    const program = await loyaltyProgramRepository.findByMerchantId(merchantId);
    if (!program) throw new HttpError(404, "PROGRAM_NOT_CONFIGURED");

    if (input.policySource === "PENDING") {
      if (program.pendingConfig === null) {
        throw new HttpError(409, "NO_PENDING_CONFIG");
      }
      const validatedPending = parseProgramConfig(program.pendingConfig);
      return evaluateEarnPreview(validatedPending, input, null);
    }

    return evaluateEarnPreview(program.activePolicy.config, input, program.activePolicy.version);
  },

  async listVersions(merchantId: number): Promise<PolicyVersionSummaryDto[]> {
    return loyaltyProgramRepository.listVersions(merchantId);
  },

  async getVersion(merchantId: number, versionNumber: number): Promise<PolicyVersionDetailDto> {
    return loyaltyProgramRepository.findVersion(merchantId, versionNumber);
  },
};
