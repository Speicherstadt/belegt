CREATE TABLE "quellen_gmail_mails" (
	"quelle_id" uuid NOT NULL,
	"gmail_id" text NOT NULL,
	"geholt" boolean DEFAULT false NOT NULL,
	"pruefen" boolean NOT NULL,
	"versuche" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "quellen_gmail_mails_quelle_id_gmail_id_pk" PRIMARY KEY("quelle_id","gmail_id")
);
--> statement-breakpoint
ALTER TABLE "firmenzugaenge" DROP CONSTRAINT "firmenzugaenge_anbieter";--> statement-breakpoint
ALTER TABLE "quellen" DROP CONSTRAINT "quellen_alle_ordner";--> statement-breakpoint
ALTER TABLE "quellen" DROP CONSTRAINT "quellen_art";--> statement-breakpoint
ALTER TABLE "quellen" DROP CONSTRAINT "quellen_oauth";--> statement-breakpoint
ALTER TABLE "quellen_ordner" ADD COLUMN "fehlende_uids" bigint[] DEFAULT '{}'::bigint[] NOT NULL;--> statement-breakpoint
ALTER TABLE "quellen" ADD COLUMN "fehlende_uids" bigint[] DEFAULT '{}'::bigint[] NOT NULL;--> statement-breakpoint
ALTER TABLE "quellen" ADD COLUMN "abruf_unfertig" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "quellen" ADD COLUMN "vollabgleich_am" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "quellen_gmail_mails" ADD CONSTRAINT "quellen_gmail_mails_quelle_id_quellen_id_fk" FOREIGN KEY ("quelle_id") REFERENCES "public"."quellen"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "quellen_gmail_mails_offen" ON "quellen_gmail_mails" USING btree ("quelle_id","versuche") WHERE not "quellen_gmail_mails"."geholt";--> statement-breakpoint
ALTER TABLE "firmenzugaenge" ADD CONSTRAINT "firmenzugaenge_anbieter" CHECK ("firmenzugaenge"."anbieter" in ('microsoft', 'google'));--> statement-breakpoint
ALTER TABLE "quellen" ADD CONSTRAINT "quellen_gmail_nur_lesend" CHECK ("quellen"."art" <> 'gmail' or "quellen"."aktion" = 'keine');--> statement-breakpoint
ALTER TABLE "quellen" ADD CONSTRAINT "quellen_alle_ordner" CHECK (not "quellen"."alle_ordner" or "quellen"."art" in ('imap', 'gmail'));--> statement-breakpoint
ALTER TABLE "quellen" ADD CONSTRAINT "quellen_art" CHECK ("quellen"."art" in ('imap', 'jmap', 'gmail'));--> statement-breakpoint
ALTER TABLE "quellen" ADD CONSTRAINT "quellen_oauth" CHECK (case when "quellen"."art" = 'gmail' then "quellen"."oauth" is not distinct from 'google' else "quellen"."oauth" is null or ("quellen"."oauth" in ('microsoft', 'google') and "quellen"."art" = 'imap') end);