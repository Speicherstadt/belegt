SELECT set_config('belegt.actor', 'system:migration', true);--> statement-breakpoint
-- Herkunft an der versiegelten Tabelle mail_zustellungen: Alte Zeilen kommen alle aus dem SMTP-Umschlag, dem festen
-- Standardwert, und behalten ihr Siegel (README des GoBD-Kerns, „Schema einer versiegelten Tabelle ändern“)
SELECT belegt_migration_begin();--> statement-breakpoint
ALTER TABLE "mail_zustellungen" ADD COLUMN "herkunft" text DEFAULT 'umschlag' NOT NULL;--> statement-breakpoint
ALTER TABLE "mail_zustellungen" ADD CONSTRAINT "mail_zustellungen_herkunft" CHECK ("mail_zustellungen"."herkunft" in ('umschlag', 'journalbericht', 'unlesbarer_bericht'));--> statement-breakpoint
SELECT belegt_seal_format('mail_zustellungen');--> statement-breakpoint
SELECT belegt_migration_check();
