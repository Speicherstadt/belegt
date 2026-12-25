SELECT set_config('belegt.actor', 'system:migration', true);--> statement-breakpoint
-- Der Text neuer Mails liegt in inhalte wie der Text eines PDFs, nicht mehr in der versiegelten Zeile: Dort stünde er auch
-- in Siegel und Audit-Log, die sich nicht ändern lassen, und bliebe nach der bestätigten Löschung in der Datenbank.
-- belegt_inhalt_loeschen (0052) entfernt ihn mit der Bestätigung; belegt_suchtext (0067) liest beide Stellen.
SELECT belegt_migration_begin();--> statement-breakpoint
ALTER TABLE "mails" ALTER COLUMN "text" DROP NOT NULL;--> statement-breakpoint
-- NOT VALID: Alte Mails behalten ihren Text und ihr Siegel, die Regel gilt für jede neue Zeile
ALTER TABLE "mails" ADD CONSTRAINT "mails_text_getrennt" CHECK ("mails"."text" is null) NOT VALID;--> statement-breakpoint
SELECT belegt_migration_check();
