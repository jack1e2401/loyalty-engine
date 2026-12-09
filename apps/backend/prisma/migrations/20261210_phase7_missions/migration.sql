-- Phase 7: Mission Engine (LoyaltyEvent evolution + Mission + MissionProgress)

-- 1. Evolve LoyaltyEvent cleanly (backward-compatible)
ALTER TABLE `LoyaltyEvent`
    MODIFY COLUMN `type` ENUM('ORDER_PAID', 'ORDER_REFUNDED', 'CHECKIN', 'CUSTOM_EVENT') NOT NULL;

ALTER TABLE `LoyaltyEvent`
    ADD COLUMN `businessKey` VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL;

UPDATE `LoyaltyEvent`
SET `businessKey` = `orderId`
WHERE `businessKey` IS NULL;

ALTER TABLE `LoyaltyEvent`
    MODIFY COLUMN `businessKey` VARCHAR(191) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    MODIFY COLUMN `orderId` VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL;

DROP INDEX `LoyaltyEvent_merchantId_type_orderId_key` ON `LoyaltyEvent`;
CREATE UNIQUE INDEX `LoyaltyEvent_merchantId_type_businessKey_key` ON `LoyaltyEvent`(`merchantId`, `type`, `businessKey`);
CREATE INDEX `LoyaltyEvent_merchantId_orderId_idx` ON `LoyaltyEvent`(`merchantId`, `orderId`);

-- 2. Create Mission table
CREATE TABLE `Mission` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `merchantId` INTEGER NOT NULL,
    `status` ENUM('DRAFT', 'ACTIVE', 'PAUSED') NOT NULL DEFAULT 'DRAFT',
    `name` VARCHAR(191) NOT NULL,
    `description` TEXT NULL,
    `type` ENUM('ORDER_COUNT', 'SPEND_TOTAL', 'CHECKIN', 'CUSTOM_EVENT_COUNT') NOT NULL,
    `customEventName` VARCHAR(64) NULL,
    `target` DECIMAL(38, 12) NOT NULL,
    `rewardPoints` DECIMAL(38, 12) NOT NULL,
    `budgetTotal` DECIMAL(38, 12) NOT NULL,
    `budgetUsed` DECIMAL(38, 12) NOT NULL DEFAULT 0,
    `startsAt` DATETIME(3) NOT NULL,
    `endsAt` DATETIME(3) NOT NULL,
    `terms` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `Mission_merchantId_status_startsAt_endsAt_idx`(`merchantId`, `status`, `startsAt`, `endsAt`),
    INDEX `Mission_merchantId_type_status_idx`(`merchantId`, `type`, `status`),
    UNIQUE INDEX `Mission_merchantId_id_key`(`merchantId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 3. Create MissionProgress table
CREATE TABLE `MissionProgress` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `merchantId` INTEGER NOT NULL,
    `missionId` INTEGER NOT NULL,
    `customerId` INTEGER NOT NULL,
    `progressValue` DECIMAL(38, 12) NOT NULL DEFAULT 0,
    `status` ENUM('IN_PROGRESS', 'COMPLETED', 'WAITING_BUDGET') NOT NULL DEFAULT 'IN_PROGRESS',
    `activeGrantLedgerId` INTEGER NULL,
    `completedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `MissionProgress_activeGrantLedgerId_key`(`activeGrantLedgerId`),
    INDEX `MissionProgress_merchantId_customerId_status_idx`(`merchantId`, `customerId`, `status`),
    INDEX `MissionProgress_merchantId_missionId_status_idx`(`merchantId`, `missionId`, `status`),
    UNIQUE INDEX `MissionProgress_merchantId_missionId_customerId_key`(`merchantId`, `missionId`, `customerId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `Mission` ADD CONSTRAINT `Mission_merchantId_fkey` FOREIGN KEY (`merchantId`) REFERENCES `Merchant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `MissionProgress` ADD CONSTRAINT `MissionProgress_merchantId_fkey` FOREIGN KEY (`merchantId`) REFERENCES `Merchant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `MissionProgress` ADD CONSTRAINT `MissionProgress_merchantId_missionId_fkey` FOREIGN KEY (`merchantId`, `missionId`) REFERENCES `Mission`(`merchantId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `MissionProgress` ADD CONSTRAINT `MissionProgress_merchantId_customerId_fkey` FOREIGN KEY (`merchantId`, `customerId`) REFERENCES `Customer`(`merchantId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `MissionProgress` ADD CONSTRAINT `MissionProgress_activeGrantLedgerId_fkey` FOREIGN KEY (`activeGrantLedgerId`) REFERENCES `PointLedger`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
