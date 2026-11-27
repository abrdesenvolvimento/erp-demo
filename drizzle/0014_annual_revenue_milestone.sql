-- Gerada com drizzle-kit em escopo restrito às duas novas tabelas.
-- Defaults normalizados para CURRENT_TIMESTAMP(3), exigido pelo MySQL/TiDB.
CREATE TABLE `annualRevenueMilestoneReceipts` (
  `milestoneKey` varchar(64) NOT NULL,
  `userId` varchar(64) NOT NULL,
  `claimToken` varchar(36),
  `leaseUntil` timestamp(3) NULL,
  `acknowledgedAt` timestamp(3) NULL,
  `createdAt` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT `annual_revenue_receipt_user_idx` UNIQUE(`milestoneKey`,`userId`)
);
--> statement-breakpoint
CREATE TABLE `annualRevenueMilestones` (
  `milestoneKey` varchar(64) NOT NULL,
  `year` int NOT NULL,
  `targetAmount` decimal(18,2) NOT NULL,
  `status` enum('ARMED','REACHED') NOT NULL DEFAULT 'ARMED',
  `observedTotal` decimal(18,2),
  `breakdownJson` text,
  `reachedAt` timestamp(3) NULL,
  `createdAt` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT `annualRevenueMilestones_milestoneKey` PRIMARY KEY(`milestoneKey`)
);
--> statement-breakpoint
-- Configuração real; não registra alcance nem confirmação.
INSERT IGNORE INTO `annualRevenueMilestones` (`milestoneKey`, `year`, `targetAmount`, `status`)
VALUES ('revenue-2026-companies-1-2-million', 2026, '1000000.00', 'ARMED');
