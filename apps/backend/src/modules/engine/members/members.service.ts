import { HttpError } from "../../../lib/http-error.js";
import { engineMembersRepository } from "./members.repository.js";
import type { IdentifyMemberInput } from "./members.validation.js";

export const engineMembersService = {
  async identifyMember(merchantId: number, input: IdentifyMemberInput) {
    return engineMembersRepository.identifyMember(merchantId, input);
  },

  async listMembers(merchantId: number, filter: { email?: string; phone?: string }) {
    return engineMembersRepository.findMembers(merchantId, filter);
  },

  async getMemberById(merchantId: number, memberId: number) {
    const member = await engineMembersRepository.findById(merchantId, memberId);
    if (!member) throw new HttpError(404, "MEMBER_NOT_FOUND");
    return member;
  },
};
