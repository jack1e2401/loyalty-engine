-- Phase 5: Tier Engine MVP (LoyaltyTierHistory + seasonal & qualification columns)

-- AlterTable
ALTER TABLE `LoyaltyProgram`
    ADD COLUMN `currentSeasonNumber` INTEGER NULL,
    ADD COLUMN `seasonStartedAt` DATETIME(3) NULL,
    ADD COLUMN `nextResetAt` DATETIME(3) NULL;

-- CreateIndex
CREATE INDEX `LoyaltyProgram_nextResetAt_idx` ON `LoyaltyProgram`(`nextResetAt`);

-- AlterTable
ALTER TABLE `LoyaltyMembership`
    ADD COLUMN `qualificationValue` DECIMAL(38, 12) NOT NULL DEFAULT 0,
    ADD COLUMN `tierChangedAt` DATETIME(3) NULL;

-- CreateTable
CREATE TABLE `LoyaltyTierHistory` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `membershipId` INTEGER NOT NULL,
    `previousTierId` INTEGER NULL,
    `newTierId` INTEGER NULL,
    `qualificationBefore` DECIMAL(38, 12) NOT NULL,
    `qualificationAfter` DECIMAL(38, 12) NOT NULL,
    `seasonNumber` INTEGER NULL,
    `previousSeasonNumber` INTEGER NULL,
    `reason` ENUM('ORDER_PAID', 'ORDER_REFUNDED', 'POLICY_APPLIED', 'SEASON_RESET') NOT NULL,
    `eventId` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `LoyaltyTierHistory_membershipId_createdAt_id_idx`(`membershipId`, `createdAt`, `id`),
    INDEX `LoyaltyTierHistory_eventId_idx`(`eventId`),
    INDEX `LoyaltyTierHistory_previousTierId_idx`(`previousTierId`),
    INDEX `LoyaltyTierHistory_newTierId_idx`(`newTierId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `LoyaltyTierHistory` ADD CONSTRAINT `LoyaltyTierHistory_membershipId_fkey` FOREIGN KEY (`membershipId`) REFERENCES `LoyaltyMembership`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `LoyaltyTierHistory` ADD CONSTRAINT `LoyaltyTierHistory_previousTierId_fkey` FOREIGN KEY (`previousTierId`) REFERENCES `LoyaltyTier`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `LoyaltyTierHistory` ADD CONSTRAINT `LoyaltyTierHistory_newTierId_fkey` FOREIGN KEY (`newTierId`) REFERENCES `LoyaltyTier`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `LoyaltyTierHistory` ADD CONSTRAINT `LoyaltyTierHistory_eventId_fkey` FOREIGN KEY (`eventId`) REFERENCES `LoyaltyEvent`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
