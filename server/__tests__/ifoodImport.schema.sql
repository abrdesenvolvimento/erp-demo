-- Fixture exclusivamente para banco isolado — não é migração de produção.
CREATE TABLE `companies` (
	`id` int AUTO_INCREMENT NOT NULL,
	`name` varchar(200) NOT NULL,
	`tradeName` varchar(200),
	`docNumber` varchar(20),
	`stateRegistration` varchar(30),
	`segment` varchar(100),
	`phone` varchar(20),
	`whatsapp` varchar(20),
	`logoUrl` text,
	`active` boolean NOT NULL DEFAULT true,
	`createdAt` timestamp DEFAULT (now()),
	`updatedAt` timestamp DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `companies_id` PRIMARY KEY(`id`)
);

CREATE TABLE `userCompanies` (
	`id` int AUTO_INCREMENT NOT NULL,
	`userId` varchar(64) NOT NULL,
	`companyId` int NOT NULL,
	`branchId` int,
	`role` enum('admin','operacional','consultor','garcom') NOT NULL DEFAULT 'operacional',
	`isDefault` boolean NOT NULL DEFAULT false,
	`createdAt` timestamp DEFAULT (now()),
	`updatedAt` timestamp DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `userCompanies_id` PRIMARY KEY(`id`),
	CONSTRAINT `uc_user_company_idx` UNIQUE(`userId`,`companyId`,`branchId`)
);

CREATE TABLE `users` (
	`id` varchar(64) NOT NULL,
	`name` text,
	`email` varchar(320),
	`loginMethod` varchar(64),
	`avatarUrl` text,
	`role` enum('user','admin','operacional','consultor','garcom') NOT NULL DEFAULT 'user',
	`blocked` boolean NOT NULL DEFAULT false,
	`createdAt` timestamp DEFAULT (now()),
	`lastSignedIn` timestamp DEFAULT (now()),
	CONSTRAINT `users_id` PRIMARY KEY(`id`)
);

CREATE TABLE `operatorSessions` (
	`id` varchar(64) NOT NULL,
	`userId` varchar(64) NOT NULL,
	`authenticatedAt` timestamp NOT NULL,
	`expiresAt` timestamp NOT NULL,
	`lastActivityAt` timestamp NOT NULL,
	`lockedAt` timestamp,
	`confirmedAt` timestamp,
	`revokedAt` timestamp,
	`userAgent` varchar(255),
	CONSTRAINT `operatorSessions_id` PRIMARY KEY(`id`)
);

CREATE TABLE `operatorPins` (
	`userId` varchar(64) NOT NULL,
	`pinHash` varchar(255) NOT NULL,
	`failedAttempts` int NOT NULL DEFAULT 0,
	`blockedUntil` timestamp,
	`updatedAt` timestamp DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `operatorPins_userId` PRIMARY KEY(`userId`)
);

CREATE TABLE `securityPolicies` (
	`companyId` int NOT NULL,
	`idleMinutes` int NOT NULL DEFAULT 5,
	`updatedBy` varchar(64) NOT NULL,
	`updatedAt` timestamp DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `securityPolicies_companyId` PRIMARY KEY(`companyId`)
);

CREATE TABLE `securityEvents` (
	`id` int AUTO_INCREMENT NOT NULL,
	`userId` varchar(64),
	`sessionId` varchar(64),
	`companyId` int,
	`event` varchar(50) NOT NULL,
	`details` text,
	`createdAt` timestamp DEFAULT (now()),
	CONSTRAINT `securityEvents_id` PRIMARY KEY(`id`)
);

CREATE TABLE `categories` (
	`id` int AUTO_INCREMENT NOT NULL,
	`companyId` int NOT NULL DEFAULT 1,
	`branchId` int NOT NULL DEFAULT 1,
	`name` varchar(100) NOT NULL,
	`active` boolean NOT NULL DEFAULT true,
	`createdAt` timestamp DEFAULT (now()),
	`updatedAt` timestamp DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `categories_id` PRIMARY KEY(`id`)
);

CREATE TABLE `products` (
	`id` int AUTO_INCREMENT NOT NULL,
	`companyId` int NOT NULL DEFAULT 1,
	`branchId` int NOT NULL DEFAULT 1,
	`name` varchar(200) NOT NULL,
	`categoryId` int NOT NULL,
	`subcategoryId` int,
	`subcategory` varchar(100),
	`ean` varchar(20),
	`uom` varchar(10) NOT NULL,
	`minStock` int DEFAULT 0,
	`currentStock` int DEFAULT 0,
	`avgCost` decimal(10,2) DEFAULT '0.00',
	`active` boolean NOT NULL DEFAULT true,
	`isComposite` boolean NOT NULL DEFAULT false,
	`notes` text,
	`expirationDate` timestamp,
	`productionDestination` enum('KITCHEN','BAR','BOTH','NONE') DEFAULT 'NONE',
	`availableInSalon` boolean NOT NULL DEFAULT false,
	`createdAt` timestamp DEFAULT (now()),
	`updatedAt` timestamp DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `products_id` PRIMARY KEY(`id`)
);

CREATE TABLE `productPrices` (
	`id` int AUTO_INCREMENT NOT NULL,
	`companyId` int NOT NULL DEFAULT 1,
	`branchId` int NOT NULL DEFAULT 1,
	`productId` int NOT NULL,
	`channelId` int NOT NULL,
	`price` decimal(10,2) NOT NULL,
	`effectiveFrom` timestamp DEFAULT (now()),
	`createdAt` timestamp DEFAULT (now()),
	`updatedAt` timestamp DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `productPrices_id` PRIMARY KEY(`id`),
	CONSTRAINT `product_channel_idx` UNIQUE(`productId`,`channelId`)
);

CREATE TABLE `productMovements` (
	`id` int AUTO_INCREMENT NOT NULL,
	`companyId` int NOT NULL DEFAULT 1,
	`branchId` int NOT NULL DEFAULT 1,
	`productId` int NOT NULL,
	`date` timestamp NOT NULL,
	`type` enum('ENTRADA','SAIDA','PERDA','ACERTO','ESTORNO') NOT NULL,
	`quantity` decimal(10,3) NOT NULL,
	`documentNumber` varchar(100),
	`userId` varchar(64) NOT NULL,
	`notes` text,
	`createdAt` timestamp DEFAULT (now()),
	CONSTRAINT `productMovements_id` PRIMARY KEY(`id`)
);

CREATE TABLE `sales` (
	`id` int AUTO_INCREMENT NOT NULL,
	`companyId` int NOT NULL DEFAULT 1,
	`branchId` int NOT NULL DEFAULT 1,
	`saleType` enum('BALCAO','DELIVERY','A_PRAZO','SALAO') NOT NULL,
	`saleDate` timestamp DEFAULT (now()),
	`customerId` int,
	`channelId` int,
	`platformOrderId` varchar(100),
	`deliveryPlatform` varchar(32),
	`subtotal` decimal(10,2) NOT NULL,
	`discountAmount` decimal(10,2) DEFAULT '0.00',
	`surchargeAmount` decimal(10,2) DEFAULT '0.00',
	`finalAmount` decimal(10,2) NOT NULL,
	`paymentMethod` varchar(50),
	`requiresAdminApproval` boolean DEFAULT false,
	`adminApprovedBy` varchar(64),
	`notes` text,
	`status` enum('ACTIVE','CANCELLED') NOT NULL DEFAULT 'ACTIVE',
	`cancelledAt` timestamp,
	`cancelledBy` varchar(64),
	`cancellationReason` text,
	`createdBy` varchar(64) NOT NULL,
	`createdAt` timestamp DEFAULT (now()),
	`revenueAccountId` int,
	CONSTRAINT `sales_id` PRIMARY KEY(`id`)
);

CREATE TABLE `saleItems` (
	`id` int AUTO_INCREMENT NOT NULL,
	`companyId` int NOT NULL DEFAULT 1,
	`branchId` int NOT NULL DEFAULT 1,
	`saleId` int NOT NULL,
	`productId` int NOT NULL,
	`quantity` int NOT NULL,
	`unitPrice` decimal(10,2) NOT NULL,
	`totalPrice` decimal(10,2) NOT NULL,
	`createdAt` timestamp DEFAULT (now()),
	CONSTRAINT `saleItems_id` PRIMARY KEY(`id`)
);

CREATE TABLE `ifoodProductMappings` (
	`id` int AUTO_INCREMENT NOT NULL,
	`ifoodSku` varchar(50) NOT NULL,
	`ifoodProductName` varchar(255),
	`correctEan` varchar(50),
	`productId` int,
	`quantityMultiplier` int NOT NULL DEFAULT 1,
	`situation` varchar(100),
	`active` boolean NOT NULL DEFAULT true,
	`companyId` int,
	`branchId` int,
	`createdBy` varchar(64),
	`updatedBy` varchar(64),
	`createdAt` timestamp DEFAULT (now()),
	`updatedAt` timestamp DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `ifoodProductMappings_id` PRIMARY KEY(`id`),
	CONSTRAINT `ifood_sku_idx` UNIQUE(`ifoodSku`)
);

CREATE TABLE `ifoodImportLogs` (
	`id` int AUTO_INCREMENT NOT NULL,
	`importedAt` timestamp DEFAULT (now()),
	`ordersFileName` varchar(255),
	`itemsFileName` varchar(255),
	`periodStart` timestamp,
	`periodEnd` timestamp,
	`totalOrders` int DEFAULT 0,
	`importedOrders` int DEFAULT 0,
	`skippedOrders` int DEFAULT 0,
	`ordersWithDivergence` int DEFAULT 0,
	`totalValue` decimal(12,2) DEFAULT '0',
	`status` enum('PROCESSING','SUCCESS','PARTIAL','ERROR') NOT NULL DEFAULT 'PROCESSING',
	`errorMessage` text,
	`createdBy` varchar(64),
	`companyId` int,
	`branchId` int,
	CONSTRAINT `ifoodImportLogs_id` PRIMARY KEY(`id`)
);

CREATE TABLE `ifoodImportedOrders` (
	`id` int AUTO_INCREMENT NOT NULL,
	`ifoodOrderId` varchar(64) NOT NULL,
	`ifoodOrderCode` varchar(20),
	`saleId` int,
	`importLogId` int,
	`orderDate` timestamp,
	`orderValue` decimal(10,2),
	`importedAt` timestamp DEFAULT (now()),
	`companyId` int,
	`branchId` int,
	CONSTRAINT `ifoodImportedOrders_id` PRIMARY KEY(`id`),
	CONSTRAINT `ifood_order_idx` UNIQUE(`ifoodOrderId`)
);

CREATE TABLE `ifoodPriceDivergences` (
	`id` int AUTO_INCREMENT NOT NULL,
	`importLogId` int,
	`ifoodOrderId` varchar(64),
	`productId` int,
	`ifoodProductName` varchar(255),
	`ifoodSku` varchar(50),
	`ifoodPrice` decimal(10,2),
	`abrwfPrice` decimal(10,2),
	`divergencePercent` decimal(5,2),
	`createdAt` timestamp DEFAULT (now()),
	`companyId` int,
	`branchId` int,
	CONSTRAINT `ifoodPriceDivergences_id` PRIMARY KEY(`id`)
);
