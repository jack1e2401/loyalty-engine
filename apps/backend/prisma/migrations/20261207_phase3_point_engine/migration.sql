-- Phase 3: Point Engine (PointWallet, PointLedger, PointLot)
-- Adds tenant-isolated composite unique on Customer(merchantId, id) and PointWallet(merchantId, id).
-- Enforces case-sensitive collation (utf8mb4_bin) on PointLedger.idempotencyKey.

-- AlterTable: Customer composite unique for tenant-safe FK
CREATE UNIQUE INDEX `Customer_merchantId_id_key` ON `Customer`(`merchantId`, `id`);

-- CreateTable
CREATE TABLE `PointWallet` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `merchantId` INTEGER NOT NULL,
    `customerId` INTEGER NOT NULL,
    `balance` DECIMAL(38, 12) NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `PointWallet_customerId_key`(`customerId`),
    INDEX `PointWallet_merchantId_idx`(`merchantId`),
    UNIQUE INDEX `PointWallet_merchantId_id_key`(`merchantId`, `id`),
    UNIQUE INDEX `PointWallet_merchantId_customerId_key`(`merchantId`, `customerId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `PointLedger` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `merchantId` INTEGER NOT NULL,
    `walletId` INTEGER NOT NULL,
    `type` ENUM('EARN', 'BURN', 'REVERSE', 'ADJUST', 'EXPIRE') NOT NULL,
    `amount` DECIMAL(38, 12) NOT NULL,
    `balanceAfter` DECIMAL(38, 12) NOT NULL,
    `source` VARCHAR(100) NOT NULL,
    `referenceId` VARCHAR(191) NOT NULL,
    `idempotencyKey` VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    `requestHash` CHAR(64) NOT NULL,
    `reversalOfId` INTEGER NULL,
    `metadata` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `PointLedger_reversalOfId_key`(`reversalOfId`),
    INDEX `PointLedger_walletId_createdAt_id_idx`(`walletId`, `createdAt`, `id`),
    INDEX `PointLedger_merchantId_createdAt_id_idx`(`merchantId`, `createdAt`, `id`),
    UNIQUE INDEX `PointLedger_merchantId_idempotencyKey_key`(`merchantId`, `idempotencyKey`),
    UNIQUE INDEX `PointLedger_walletId_id_key`(`walletId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `PointLot` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `walletId` INTEGER NOT NULL,
    `earnLedgerId` INTEGER NOT NULL,
    `originalAmount` DECIMAL(38, 12) NOT NULL,
    `remainingAmount` DECIMAL(38, 12) NOT NULL,
    `earnedAt` DATETIME(3) NOT NULL,
    `expiresAt` DATETIME(3) NULL,

    UNIQUE INDEX `PointLot_earnLedgerId_key`(`earnLedgerId`),
    INDEX `PointLot_walletId_earnedAt_id_idx`(`walletId`, `earnedAt`, `id`),
    INDEX `PointLot_expiresAt_id_idx`(`expiresAt`, `id`),
    UNIQUE INDEX `PointLot_walletId_earnLedgerId_key`(`walletId`, `earnLedgerId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `PointWallet` ADD CONSTRAINT `PointWallet_merchantId_fkey` FOREIGN KEY (`merchantId`) REFERENCES `Merchant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `PointWallet` ADD CONSTRAINT `PointWallet_merchantId_customerId_fkey` FOREIGN KEY (`merchantId`, `customerId`) REFERENCES `Customer`(`merchantId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `PointLedger` ADD CONSTRAINT `PointLedger_merchantId_fkey` FOREIGN KEY (`merchantId`) REFERENCES `Merchant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `PointLedger` ADD CONSTRAINT `PointLedger_merchantId_walletId_fkey` FOREIGN KEY (`merchantId`, `walletId`) REFERENCES `PointWallet`(`merchantId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `PointLedger` ADD CONSTRAINT `PointLedger_reversalOfId_fkey` FOREIGN KEY (`reversalOfId`) REFERENCES `PointLedger`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `PointLot` ADD CONSTRAINT `PointLot_walletId_fkey` FOREIGN KEY (`walletId`) REFERENCES `PointWallet`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `PointLot` ADD CONSTRAINT `PointLot_walletId_earnLedgerId_fkey` FOREIGN KEY (`walletId`, `earnLedgerId`) REFERENCES `PointLedger`(`walletId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;
