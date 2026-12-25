CREATE TABLE "zugriffsprotokoll_einstellungen" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"an" boolean DEFAULT false NOT NULL,
	"tage" smallint DEFAULT 30 NOT NULL,
	"geaendert_am" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "zugriffsprotokoll_einstellungen_eine_zeile" CHECK ("zugriffsprotokoll_einstellungen"."id" = 1),
	CONSTRAINT "zugriffsprotokoll_einstellungen_tage" CHECK ("zugriffsprotokoll_einstellungen"."tage" between 1 and 3650)
);
--> statement-breakpoint
CREATE TABLE "zugriffe" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"zeit" timestamp with time zone DEFAULT now() NOT NULL,
	"art" text NOT NULL,
	"dokument_id" uuid NOT NULL,
	"user_id" text,
	"token_id" uuid,
	"weitergabe_id" uuid,
	CONSTRAINT "zugriffe_weitergabe" UNIQUE("weitergabe_id"),
	CONSTRAINT "zugriffe_wer" CHECK (num_nonnulls("zugriffe"."user_id", "zugriffe"."token_id", "zugriffe"."weitergabe_id") = 1),
	CONSTRAINT "zugriffe_art_workflow" CHECK (("zugriffe"."art" = 'workflow') = ("zugriffe"."weitergabe_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "zugriffe" ADD CONSTRAINT "zugriffe_dokument_id_dokumente_id_fk" FOREIGN KEY ("dokument_id") REFERENCES "public"."dokumente"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zugriffe" ADD CONSTRAINT "zugriffe_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zugriffe" ADD CONSTRAINT "zugriffe_token_id_api_tokens_id_fk" FOREIGN KEY ("token_id") REFERENCES "public"."api_tokens"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zugriffe" ADD CONSTRAINT "zugriffe_weitergabe_id_weitergaben_id_fk" FOREIGN KEY ("weitergabe_id") REFERENCES "public"."weitergaben"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "zugriffe_dokument" ON "zugriffe" USING btree ("dokument_id","zeit");--> statement-breakpoint
CREATE INDEX "zugriffe_zeit" ON "zugriffe" USING btree ("zeit");--> statement-breakpoint
SELECT set_config('belegt.actor', 'system:migration', true);--> statement-breakpoint
-- Ein- und Ausschalten und die Frist stehen mit Person im Audit-Log
SELECT belegt_audit_table('zugriffsprotokoll_einstellungen');--> statement-breakpoint
INSERT INTO "zugriffsprotokoll_einstellungen" ("id") VALUES (1);--> statement-breakpoint
-- Die Einträge selbst stehen nicht im Audit-Log: Sie sind personenbezogen und werden gelöscht. Ändern lässt sich keiner
CREATE TRIGGER "zugriffe_nicht_aendern" BEFORE UPDATE ON "zugriffe" FOR EACH ROW EXECUTE FUNCTION belegt_append_only();
