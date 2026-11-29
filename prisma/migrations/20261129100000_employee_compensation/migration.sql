ALTER TABLE "employees"
    ADD COLUMN "disciplineEnabled" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "disciplineAmount" DECIMAL(14,2) NOT NULL DEFAULT 6000,
    ADD COLUMN "responsibilityEnabled" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "responsibilityAmount" DECIMAL(14,2) NOT NULL DEFAULT 2000,
    ADD COLUMN "seniorityEnabled" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "seniorityAmount" DECIMAL(14,2) NOT NULL DEFAULT 1000,
    ADD COLUMN "objectiveEnabled" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "payslips"
    ADD COLUMN "discipline" DECIMAL(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN "responsibility" DECIMAL(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN "seniority" DECIMAL(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN "objectiveSales" DECIMAL(16,2) NOT NULL DEFAULT 0,
    ADD COLUMN "objectiveRateBps" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "objectiveBonus" DECIMAL(14,2) NOT NULL DEFAULT 0,
    ADD COLUMN "objectiveVanName" TEXT;
