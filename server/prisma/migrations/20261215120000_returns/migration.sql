-- CreateTable
CREATE TABLE `ReturnPlan` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `fingerprint` CHAR(64) NOT NULL,
    `date` CHAR(10) NOT NULL,
    `description` VARCHAR(120) NOT NULL,
    `source` VARCHAR(80) NOT NULL,
    `destination` VARCHAR(80) NOT NULL,
    `amount` INTEGER NOT NULL,
    `expected` INTEGER NOT NULL,
    `due` CHAR(10) NOT NULL,
    `notify` BOOLEAN NOT NULL DEFAULT true,

    UNIQUE INDEX `ReturnPlan_fingerprint_key`(`fingerprint`),
    INDEX `ReturnPlan_notify_due_idx`(`notify`, `due`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ReturnReceipt` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `fingerprint` CHAR(64) NOT NULL,
    `date` CHAR(10) NOT NULL,
    `description` VARCHAR(120) NOT NULL,
    `destination` VARCHAR(80) NOT NULL,
    `amount` INTEGER NOT NULL,

    UNIQUE INDEX `ReturnReceipt_fingerprint_key`(`fingerprint`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ReturnAllocation` (
    `planId` INTEGER NOT NULL,
    `receiptId` INTEGER NOT NULL,
    `amount` INTEGER NOT NULL,

    INDEX `ReturnAllocation_planId_idx`(`planId`),
    PRIMARY KEY (`receiptId`, `planId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ReturnAllocation` ADD CONSTRAINT `ReturnAllocation_planId_fkey` FOREIGN KEY (`planId`) REFERENCES `ReturnPlan`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ReturnAllocation` ADD CONSTRAINT `ReturnAllocation_receiptId_fkey` FOREIGN KEY (`receiptId`) REFERENCES `ReturnReceipt`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
