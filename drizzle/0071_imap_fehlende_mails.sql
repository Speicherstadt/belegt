CREATE TABLE "quellen_imap_fehlende" (
	"quelle_id" uuid NOT NULL,
	"ordner" text NOT NULL,
	"ordner_hash" text GENERATED ALWAYS AS (md5(ordner)) STORED NOT NULL,
	"uid_validity" bigint NOT NULL,
	"uid" bigint NOT NULL,
	"versuche" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "quellen_imap_fehlende_quelle_id_ordner_hash_uid_validity_uid_pk" PRIMARY KEY("quelle_id","ordner_hash","uid_validity","uid")
);
--> statement-breakpoint
-- Vorhandene Postfächer gelten als solche, aus denen schon etwas ankam: als Vorgabe statt per UPDATE, ohne Audit-Einträge
ALTER TABLE "quellen" ADD COLUMN "mail_angekommen" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "quellen" ALTER COLUMN "mail_angekommen" SET DEFAULT false;--> statement-breakpoint
ALTER TABLE "quellen_imap_fehlende" ADD CONSTRAINT "quellen_imap_fehlende_quelle_id_quellen_id_fk" FOREIGN KEY ("quelle_id") REFERENCES "public"."quellen"("id") ON DELETE cascade ON UPDATE no action;