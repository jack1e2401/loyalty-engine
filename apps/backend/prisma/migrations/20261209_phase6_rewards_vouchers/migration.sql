-- Phase 6: Rewards & Voucher Engine (Reward, RewardRedemption, Voucher, VoucherProviderOperation)

-- CreateTable
CREATE TABLE `Reward` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `merchantId` INTEGER NOT NULL,
    `status` ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
    `name` VARCHAR(191) NOT NULL,
    `description` TEXT NULL,
    `pointCost` DECIMAL(38, 12) NOT NULL,
    `type` ENUM('FIXED_AMOUNT', 'PERCENTAGE') NOT NULL,
    `value` DECIMAL(38, 12) NOT NULL,
    `currency` VARCHAR(3) NULL,
    `minOrderAmount` DECIMAL(38, 12) NULL,
    `maxDiscountAmount` DECIMAL(38, 12) NULL,
    `validityDays` INTEGER NOT NULL,
    `stockTotal` INTEGER NULL,
    `issuedCount` INTEGER NOT NULL DEFAULT 0,
    `providerKey` VARCHAR(64) NOT NULL,
    `externalOfferId` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `Reward_merchantId_status_idx`(`merchantId`, `status`),
    INDEX `Reward_merchantId_providerKey_idx`(`merchantId`, `providerKey`),
    UNIQUE INDEX `Reward_merchantId_id_key`(`merchantId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `RewardRedemption` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `merchantId` INTEGER NOT NULL,
    `customerId` INTEGER NOT NULL,
    `rewardId` INTEGER NOT NULL,
    `idempotencyKey` VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    `requestHash` CHAR(64) NOT NULL,
    `externalOperationId` VARCHAR(128) NOT NULL,
    `state` ENUM('PENDING', 'COMPLETED', 'FAILED', 'MANUAL_REVIEW') NOT NULL,
    `providerKey` VARCHAR(64) NOT NULL,
    `externalOfferId` VARCHAR(191) NULL,
    `pointCostSnapshot` DECIMAL(38, 12) NOT NULL,
    `typeSnapshot` ENUM('FIXED_AMOUNT', 'PERCENTAGE') NOT NULL,
    `valueSnapshot` DECIMAL(38, 12) NOT NULL,
    `currencySnapshot` VARCHAR(3) NULL,
    `minOrderAmountSnapshot` DECIMAL(38, 12) NULL,
    `maxDiscountAmountSnapshot` DECIMAL(38, 12) NULL,
    `validityDaysSnapshot` INTEGER NOT NULL,
    `rewardNameSnapshot` VARCHAR(191) NOT NULL,
    `burnLedgerId` INTEGER NOT NULL,
    `reverseLedgerId` INTEGER NULL,
    `attemptCount` INTEGER NOT NULL DEFAULT 0,
    `leaseUntil` DATETIME(3) NULL,
    `lastErrorCode` VARCHAR(100) NULL,
    `lastErrorMessage` VARCHAR(255) NULL,
    `resultMetadata` JSON NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    `completedAt` DATETIME(3) NULL,

    UNIQUE INDEX `RewardRedemption_externalOperationId_key`(`externalOperationId`),
    UNIQUE INDEX `RewardRedemption_burnLedgerId_key`(`burnLedgerId`),
    UNIQUE INDEX `RewardRedemption_reverseLedgerId_key`(`reverseLedgerId`),
    INDEX `RewardRedemption_merchantId_customerId_createdAt_idx`(`merchantId`, `customerId`, `createdAt`),
    INDEX `RewardRedemption_state_leaseUntil_updatedAt_idx`(`state`, `leaseUntil`, `updatedAt`),
    INDEX `RewardRedemption_merchantId_rewardId_idx`(`merchantId`, `rewardId`),
    UNIQUE INDEX `RewardRedemption_merchantId_idempotencyKey_key`(`merchantId`, `idempotencyKey`),
    UNIQUE INDEX `RewardRedemption_merchantId_id_key`(`merchantId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Voucher` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `redemptionId` INTEGER NOT NULL,
    `merchantId` INTEGER NOT NULL,
    `customerId` INTEGER NOT NULL,
    `providerKey` VARCHAR(64) NOT NULL,
    `providerVoucherId` VARCHAR(128) NOT NULL,
    `code` VARCHAR(128) NOT NULL,
    `state` ENUM('ISSUED', 'USED', 'CANCELLED', 'EXPIRED') NOT NULL DEFAULT 'ISSUED',
    `type` ENUM('FIXED_AMOUNT', 'PERCENTAGE') NOT NULL,
    `value` DECIMAL(38, 12) NOT NULL,
    `currency` VARCHAR(3) NULL,
    `minOrderAmount` DECIMAL(38, 12) NULL,
    `maxDiscountAmount` DECIMAL(38, 12) NULL,
    `issuedAt` DATETIME(3) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `usedAt` DATETIME(3) NULL,
    `orderId` VARCHAR(128) NULL,
    `redeemIdempotencyKey` VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
    `redeemRequestHash` CHAR(64) NULL,
    `cancelledAt` DATETIME(3) NULL,
    `cancelReason` VARCHAR(255) NULL,
    `cancelReverseLedgerId` INTEGER NULL,
    `acceptedMerchantScope` JSON NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Voucher_redemptionId_key`(`redemptionId`),
    UNIQUE INDEX `Voucher_merchantId_redemptionId_key`(`merchantId`, `redemptionId`),
    UNIQUE INDEX `Voucher_cancelReverseLedgerId_key`(`cancelReverseLedgerId`),
    INDEX `Voucher_merchantId_customerId_state_idx`(`merchantId`, `customerId`, `state`),
    INDEX `Voucher_merchantId_state_expiresAt_idx`(`merchantId`, `state`, `expiresAt`),
    UNIQUE INDEX `Voucher_providerKey_providerVoucherId_key`(`providerKey`, `providerVoucherId`),
    UNIQUE INDEX `Voucher_merchantId_code_key`(`merchantId`, `code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `VoucherProviderOperation` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `voucherId` INTEGER NOT NULL,
    `merchantId` INTEGER NOT NULL,
    `operationType` ENUM('REDEEM', 'CANCEL') NOT NULL,
    `externalOperationId` VARCHAR(128) NOT NULL,
    `idempotencyKey` VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
    `requestHash` CHAR(64) NULL,
    `orderId` VARCHAR(128) NULL,
    `reason` VARCHAR(255) NULL,
    `state` ENUM('PENDING', 'COMPLETED', 'FAILED', 'MANUAL_REVIEW') NOT NULL DEFAULT 'PENDING',
    `attemptCount` INTEGER NOT NULL DEFAULT 0,
    `leaseUntil` DATETIME(3) NULL,
    `lastErrorCode` VARCHAR(100) NULL,
    `lastErrorMessage` VARCHAR(255) NULL,
    `resultMetadata` JSON NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    `completedAt` DATETIME(3) NULL,

    UNIQUE INDEX `VoucherProviderOperation_externalOperationId_key`(`externalOperationId`),
    INDEX `VoucherProviderOperation_voucherId_state_idx`(`voucherId`, `state`),
    INDEX `VoucherProviderOperation_state_leaseUntil_updatedAt_idx`(`state`, `leaseUntil`, `updatedAt`),
    UNIQUE INDEX `VoucherProviderOperation_merchantId_voucherId_operationType_id_key`(`merchantId`, `voucherId`, `operationType`, `idempotencyKey`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `Reward` ADD CONSTRAINT `Reward_merchantId_fkey` FOREIGN KEY (`merchantId`) REFERENCES `Merchant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `RewardRedemption` ADD CONSTRAINT `RewardRedemption_merchantId_fkey` FOREIGN KEY (`merchantId`) REFERENCES `Merchant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `RewardRedemption` ADD CONSTRAINT `RewardRedemption_merchantId_customerId_fkey` FOREIGN KEY (`merchantId`, `customerId`) REFERENCES `Customer`(`merchantId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `RewardRedemption` ADD CONSTRAINT `RewardRedemption_merchantId_rewardId_fkey` FOREIGN KEY (`merchantId`, `rewardId`) REFERENCES `Reward`(`merchantId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `RewardRedemption` ADD CONSTRAINT `RewardRedemption_burnLedgerId_fkey` FOREIGN KEY (`burnLedgerId`) REFERENCES `PointLedger`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `RewardRedemption` ADD CONSTRAINT `RewardRedemption_reverseLedgerId_fkey` FOREIGN KEY (`reverseLedgerId`) REFERENCES `PointLedger`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Voucher` ADD CONSTRAINT `Voucher_merchantId_redemptionId_fkey` FOREIGN KEY (`merchantId`, `redemptionId`) REFERENCES `RewardRedemption`(`merchantId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Voucher` ADD CONSTRAINT `Voucher_merchantId_fkey` FOREIGN KEY (`merchantId`) REFERENCES `Merchant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Voucher` ADD CONSTRAINT `Voucher_merchantId_customerId_fkey` FOREIGN KEY (`merchantId`, `customerId`) REFERENCES `Customer`(`merchantId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Voucher` ADD CONSTRAINT `Voucher_cancelReverseLedgerId_fkey` FOREIGN KEY (`cancelReverseLedgerId`) REFERENCES `PointLedger`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `VoucherProviderOperation` ADD CONSTRAINT `VoucherProviderOperation_voucherId_fkey` FOREIGN KEY (`voucherId`) REFERENCES `Voucher`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `VoucherProviderOperation` ADD CONSTRAINT `VoucherProviderOperation_merchantId_fkey` FOREIGN KEY (`merchantId`) REFERENCES `Merchant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
