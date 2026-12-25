CREATE TABLE "versionspruefung_einstellungen" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"an" boolean DEFAULT false NOT NULL,
	"geaendert_am" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "versionspruefung_einstellungen_eine_zeile" CHECK ("versionspruefung_einstellungen"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "versionspruefung" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"versucht_am" timestamp with time zone NOT NULL,
	"geprueft_am" timestamp with time zone,
	"neueste" text,
	CONSTRAINT "versionspruefung_eine_zeile" CHECK ("versionspruefung"."id" = 1)
);
--> statement-breakpoint
-- Ein- und Ausschalten steht mit Person im Audit-Log
SELECT belegt_audit_table('versionspruefung_einstellungen');
