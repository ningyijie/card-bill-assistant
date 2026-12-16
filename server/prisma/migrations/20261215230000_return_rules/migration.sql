-- CreateTable
CREATE TABLE `ReturnRule` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `keyword` VARCHAR(80) NOT NULL,
    `normalized` VARCHAR(320) NOT NULL,
    `days` INTEGER NOT NULL,
    `destination` VARCHAR(80) NOT NULL,
    `billFrom` CHAR(10) NULL,

    UNIQUE INDEX `ReturnRule_normalized_key`(`normalized`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ReturnBillMatch` (
    `key` CHAR(64) NOT NULL,
    `planId` INTEGER NULL,

    UNIQUE INDEX `ReturnBillMatch_planId_key`(`planId`),
    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ReturnBillMatch` ADD CONSTRAINT `ReturnBillMatch_planId_fkey` FOREIGN KEY (`planId`) REFERENCES `ReturnPlan`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
