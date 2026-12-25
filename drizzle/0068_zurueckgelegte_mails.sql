CREATE TABLE "zuruecklegen_sperren" (
	"dokument_id" uuid PRIMARY KEY NOT NULL,
	"inhaber" uuid NOT NULL,
	"seit" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "zurueckgelegte_mails" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"dokument_id" uuid NOT NULL,
	"host" text NOT NULL,
	"benutzer" text NOT NULL,
	"ordner" text NOT NULL,
	"sha256" text NOT NULL,
	"sha256_postfach" text,
	"uid_validity" bigint,
	"uid" bigint,
	"jmap_id" text,
	"ergebnis" text DEFAULT 'laeuft' NOT NULL,
	"meldung" text,
	"blindkopien_bestaetigt" boolean DEFAULT false NOT NULL,
	"begonnen_am" timestamp with time zone DEFAULT now() NOT NULL,
	"beendet_am" timestamp with time zone,
	CONSTRAINT "zurueckgelegte_mails_ergebnis" CHECK ("zurueckgelegte_mails"."ergebnis" in ('laeuft', 'abgelegt', 'vorhanden', 'fehler')),
	CONSTRAINT "zurueckgelegte_mails_beendet" CHECK (("zurueckgelegte_mails"."ergebnis" = 'laeuft') = ("zurueckgelegte_mails"."beendet_am" is null))
);
--> statement-breakpoint
ALTER TABLE "zuruecklegen_sperren" ADD CONSTRAINT "zuruecklegen_sperren_dokument_id_dokumente_id_fk" FOREIGN KEY ("dokument_id") REFERENCES "public"."dokumente"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zurueckgelegte_mails" ADD CONSTRAINT "zurueckgelegte_mails_dokument_id_dokumente_id_fk" FOREIGN KEY ("dokument_id") REFERENCES "public"."dokumente"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "zurueckgelegte_mails_laeuft" ON "zurueckgelegte_mails" USING btree ("dokument_id") WHERE "zurueckgelegte_mails"."beendet_am" is null;--> statement-breakpoint
CREATE INDEX "zurueckgelegte_mails_dokument" ON "zurueckgelegte_mails" USING btree ("dokument_id");--> statement-breakpoint
CREATE INDEX "zurueckgelegte_mails_sha256" ON "zurueckgelegte_mails" USING btree ("sha256");--> statement-breakpoint
CREATE INDEX "zurueckgelegte_mails_sha256_postfach" ON "zurueckgelegte_mails" USING btree ("sha256_postfach");--> statement-breakpoint
CREATE INDEX "zurueckgelegte_mails_uid" ON "zurueckgelegte_mails" USING btree ("uid");--> statement-breakpoint
CREATE INDEX "zurueckgelegte_mails_jmap" ON "zurueckgelegte_mails" USING btree ("jmap_id");--> statement-breakpoint
SELECT set_config('belegt.actor', 'system:migration', true);--> statement-breakpoint
SELECT belegt_audit_table('zurueckgelegte_mails');--> statement-breakpoint
-- Ein beendeter Vorgang ist Protokoll: nicht mehr ändern. Löschen lässt sich keiner, auch kein laufender
CREATE TRIGGER zurueckgelegte_mails_fest BEFORE UPDATE ON zurueckgelegte_mails
  FOR EACH ROW WHEN (OLD.beendet_am IS NOT NULL) EXECUTE FUNCTION belegt_reject_locked();--> statement-breakpoint
CREATE TRIGGER zurueckgelegte_mails_bleibt BEFORE DELETE ON zurueckgelegte_mails
  FOR EACH ROW EXECUTE FUNCTION belegt_reject_locked();
