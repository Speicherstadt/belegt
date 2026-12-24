CREATE TABLE "firmenzugaenge" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"anbieter" text NOT NULL,
	"mandant" text NOT NULL,
	"client_id" text NOT NULL,
	"ciphertext" "bytea" NOT NULL,
	"erstellt_am" timestamp with time zone DEFAULT now() NOT NULL,
	"abgeglichen_am" timestamp with time zone DEFAULT now() NOT NULL,
	"letzter_fehler" text,
	CONSTRAINT "firmenzugaenge_anbieter_unique" UNIQUE("anbieter"),
	CONSTRAINT "firmenzugaenge_anbieter" CHECK ("firmenzugaenge"."anbieter" = 'microsoft')
);
--> statement-breakpoint
CREATE TABLE "firmenpostfaecher" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"zugang_id" uuid NOT NULL,
	"externe_id" text NOT NULL,
	"adresse" text NOT NULL,
	"name" text NOT NULL,
	"gefunden_am" timestamp with time zone DEFAULT now() NOT NULL,
	"verschwunden_am" timestamp with time zone,
	"gesehen" boolean NOT NULL,
	CONSTRAINT "firmenpostfaecher_externe_id" UNIQUE("zugang_id","externe_id")
);
--> statement-breakpoint
ALTER TABLE "quellen" ALTER COLUMN "ciphertext" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "quellen" ADD COLUMN "firmenpostfach_id" uuid;--> statement-breakpoint
ALTER TABLE "firmenpostfaecher" ADD CONSTRAINT "firmenpostfaecher_zugang_id_firmenzugaenge_id_fk" FOREIGN KEY ("zugang_id") REFERENCES "public"."firmenzugaenge"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quellen" ADD CONSTRAINT "quellen_firmenpostfach_id_firmenpostfaecher_id_fk" FOREIGN KEY ("firmenpostfach_id") REFERENCES "public"."firmenpostfaecher"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quellen" ADD CONSTRAINT "quellen_geheimnis" CHECK (case when "quellen"."ciphertext" is null then "quellen"."firmenpostfach_id" is not null or not "quellen"."aktiv" else "quellen"."firmenpostfach_id" is null end);--> statement-breakpoint
SELECT set_config('belegt.actor', 'system:migration', true);--> statement-breakpoint
SELECT belegt_audit_table('firmenzugaenge', 'ciphertext');--> statement-breakpoint
-- Wer es ist, steht nur in der Tabelle: Die Liste nennt auch Personen, deren Postfach nie archiviert wird
SELECT belegt_audit_table('firmenpostfaecher', 'externe_id', 'name', 'adresse');
