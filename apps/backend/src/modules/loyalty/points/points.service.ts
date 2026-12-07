import { expireDueLotsBatch } from "./points.expiration.js";
import { adjustPoints, burnPoints, earnPoints } from "./points.mutations.js";
import {
  getMerchantPointLedger,
  getMerchantPointSummary,
  getPointBalance,
  getPointLedger,
  getPointLots,
} from "./points.queries.js";
import { reversePoints } from "./points.reversal.js";

export { resolvePositiveAdjustExpiryFromPolicy } from "./points.policy-bridge.js";

export const pointEngineService = {
  earn: earnPoints,
  burn: burnPoints,
  reverse: reversePoints,
  adjust: adjustPoints,
  expireDueLotsBatch,
  getBalance: getPointBalance,
  getLedger: getPointLedger,
  getLots: getPointLots,
  getMerchantLedger: getMerchantPointLedger,
  getMerchantSummary: getMerchantPointSummary,
};
