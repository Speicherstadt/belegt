-- Das Audit-Log hatte nur Indizes auf id und seq: Der Verlauf eines Dokuments und die Herkunft in den Workflows lasen
-- es ganz, die Integritätsprüfung ohne Statistik der Datenbank für jede versiegelte Zeile neu. Die Indizes ändern weder
-- Einträge noch Rechte.
-- Einträge früherer Migrationen derselben Transaktion schreiben den Kopf der Kette sonst erst beim Commit fort, und
-- solange das aussteht, legt Postgres keinen Index an
SET CONSTRAINTS "public".audit_log_chain_head IMMEDIATE;--> statement-breakpoint
SET CONSTRAINTS "public".audit_log_chain_head DEFERRED;--> statement-breakpoint
CREATE INDEX "audit_log_zeile" ON "audit_log" USING btree ("table_name","row_id");--> statement-breakpoint
CREATE INDEX "audit_log_dokument" ON "audit_log" USING btree ((coalesce("new_value","old_value") ->> 'dokument_id')) WHERE (coalesce("new_value","old_value") ->> 'dokument_id') IS NOT NULL;--> statement-breakpoint
CREATE INDEX "audit_log_siegel" ON "audit_log" USING btree (("new_value" ->> 'row_id')) WHERE "table_name" = 'seals';
