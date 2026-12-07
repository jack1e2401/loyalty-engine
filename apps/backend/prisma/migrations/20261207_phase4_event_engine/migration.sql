-- Phase 4: Event Engine (LoyaltyEvent)
-- Enforces case-sensitive collation (utf8mb4_bin) on LoyaltyEvent.eventId and LoyaltyEvent.orderId.
-- Uses composite FK (merchantId, customerId) -> Customer(merchantId, id) ON DELETE RESTRICT.

-- CreateTable
CREATE TABLE `LoyaltyEvent` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `merchantId` INTEGER NOT NULL,
    `customerId` INTEGER NOT NULL,
    `eventId` VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    `type` ENUM('ORDER_PAID', 'ORDER_REFUNDED') NOT NULL,
    `orderId` VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    `payloadHash` CHAR(64) NOT NULL,
    `payload` JSON NOT NULL,
    `status` ENUM('PROCESSED', 'NO_OP') NOT NULL,
    `ledgerId` INTEGER NULL,
    `result` JSON NOT NULL,
    `occurredAt` DATETIME(3) NOT NULL,
    `receivedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `processedAt` DATETIME(3) NOT NULL,

    INDEX `LoyaltyEvent_merchantId_customerId_idx`(`merchantId`, `customerId`),
    UNIQUE INDEX `LoyaltyEvent_merchantId_eventId_key`(`merchantId`, `eventId`),
    UNIQUE INDEX `LoyaltyEvent_merchantId_type_orderId_key`(`merchantId`, `type`, `orderId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `LoyaltyEvent` ADD CONSTRAINT `LoyaltyEvent_merchantId_fkey` FOREIGN KEY (`merchantId`) REFERENCES `Merchant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `LoyaltyEvent` ADD CONSTRAINT `LoyaltyEvent_merchantId_customerId_fkey` FOREIGN KEY (`merchantId`, `customerId`) REFERENCES `Customer`(`merchantId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;
