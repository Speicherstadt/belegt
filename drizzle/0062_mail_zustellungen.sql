SELECT set_config('belegt.actor', 'system:migration', true);--> statement-breakpoint
-- „Cc“ an der versiegelten Tabelle mails: Alte Zeilen behalten NULL (unbekannt) und ihr Siegel, neue versiegeln die
-- Spalte mit einem neuen Format (README des GoBD-Kerns, „Schema einer versiegelten Tabelle ändern“)
SELECT belegt_migration_begin();--> statement-breakpoint
ALTER TABLE "mails" ADD COLUMN "kopie" text[];--> statement-breakpoint
SELECT belegt_seal_format('mails');--> statement-breakpoint
SELECT belegt_migration_check();--> statement-breakpoint
CREATE TABLE "mail_zustellungen" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"dokument_id" uuid NOT NULL,
	"umschlag_von" text NOT NULL,
	"umschlag_an" text[] NOT NULL,
	"zugestellt_am" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mail_zustellungen_empfaenger" CHECK (cardinality("mail_zustellungen"."umschlag_an") > 0)
);
--> statement-breakpoint
ALTER TABLE "mail_zustellungen" ADD CONSTRAINT "mail_zustellungen_dokument_id_dokumente_id_fk" FOREIGN KEY ("dokument_id") REFERENCES "public"."dokumente"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mail_zustellungen_dokument" ON "mail_zustellungen" USING btree ("dokument_id","zugestellt_am");--> statement-breakpoint
-- Jede Zustellung ist ab dem Einfügen fest; eine weitere ist eine neue Zeile
SELECT belegt_seal_table('mail_zustellungen');--> statement-breakpoint
-- An ein gelöschtes Dokument kommt keine Zustellung mehr: Das Journal antwortet dann mit 451, und beim nächsten Versuch
-- entsteht ein neues Dokument. Dieselbe Sperre wie bei Löschung und Verlängerung (0061), die beide vor dem Audit-Log
-- nehmen; so ordnet sie gleichzeitige Transaktionen, ohne dass sie sich gegenseitig blockieren.
CREATE FUNCTION belegt_mail_zustellung_pruefen() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('belegt_aufbewahrung:' || NEW.dokument_id::text, 0));
  IF EXISTS (SELECT 1 FROM loeschungen l WHERE l.dokument_id = NEW.dokument_id AND l.bestaetigt_am IS NOT NULL) THEN
    RAISE EXCEPTION 'Das Dokument ist gelöscht' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER mail_zustellungen_pruefen BEFORE INSERT ON mail_zustellungen FOR EACH ROW EXECUTE FUNCTION belegt_mail_zustellung_pruefen();
