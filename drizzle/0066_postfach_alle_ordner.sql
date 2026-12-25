CREATE TABLE "quellen_ordner" (
	"quelle_id" uuid NOT NULL,
	"ordner" text NOT NULL,
	"ordner_hash" text GENERATED ALWAYS AS (md5(ordner)) STORED NOT NULL,
	"ausgenommen" boolean NOT NULL,
	"uid_validity" bigint,
	"letzte_uid" bigint DEFAULT 0 NOT NULL,
	"fehler" text,
	CONSTRAINT "quellen_ordner_quelle_id_ordner_hash_pk" PRIMARY KEY("quelle_id","ordner_hash")
);
--> statement-breakpoint
ALTER TABLE "quellen" ADD COLUMN "alle_ordner" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "quellen_ordner" ADD CONSTRAINT "quellen_ordner_quelle_id_quellen_id_fk" FOREIGN KEY ("quelle_id") REFERENCES "public"."quellen"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quellen" ADD CONSTRAINT "quellen_alle_ordner" CHECK (not "quellen"."alle_ordner" or "quellen"."art" = 'imap');