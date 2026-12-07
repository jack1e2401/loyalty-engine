import { HttpError } from "../../../lib/http-error.js";
import type { PaginationParams } from "../../../lib/pagination.js";
import { engineCustomersRepository } from "./customers.repository.js";
import type { CustomerLookupFilter, IdentifyCustomerInput } from "./customers.validation.js";

export const engineCustomersService = {
  async identifyCustomer(merchantId: number, input: IdentifyCustomerInput) {
    return engineCustomersRepository.identifyCustomer(merchantId, input);
  },

  async listCustomers(merchantId: number, filter: CustomerLookupFilter, pagination: PaginationParams) {
    return engineCustomersRepository.findCustomers(merchantId, filter, pagination);
  },

  async getCustomerById(merchantId: number, customerId: number) {
    const customer = await engineCustomersRepository.findById(merchantId, customerId);
    if (!customer) throw new HttpError(404, "CUSTOMER_NOT_FOUND");
    return customer;
  },

  async getCustomerMembership(merchantId: number, customerId: number) {
    const customer = await engineCustomersRepository.findById(merchantId, customerId);
    if (!customer) throw new HttpError(404, "CUSTOMER_NOT_FOUND");
    const membership = await engineCustomersRepository.findMembership(merchantId, customerId);
    return {
      enrolled: membership !== null,
      membership,
    };
  },

  async getCustomerMembershipByExternalId(merchantId: number, externalCustomerId: string) {
    const customer = await engineCustomersRepository.findByExternalId(merchantId, externalCustomerId);
    if (!customer) throw new HttpError(404, "CUSTOMER_NOT_FOUND");
    const membership = await engineCustomersRepository.findMembership(merchantId, customer.id);
    return {
      enrolled: membership !== null,
      membership,
    };
  },
};
