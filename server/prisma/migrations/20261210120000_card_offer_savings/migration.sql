CREATE TABLE `CardOfferSaving` (
    `offerId` INTEGER NOT NULL,
    `cardId` INTEGER NOT NULL,
    `month` CHAR(7) NOT NULL,
    `amount` DECIMAL(12,2) NOT NULL,

    INDEX `CardOfferSaving_cardId_idx` (`cardId`),
    INDEX `CardOfferSaving_month_idx` (`month`),
    PRIMARY KEY (`offerId`, `cardId`, `month`),
    CONSTRAINT `CardOfferSaving_offerId_fkey` FOREIGN KEY (`offerId`) REFERENCES `RewardOffer` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `CardOfferSaving_cardId_fkey` FOREIGN KEY (`cardId`) REFERENCES `Card` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
