-- Der Text neuer Mails liegt getrennt in mail_texts, weder versiegelt noch im Audit-Log. In der versiegelten Zeile in
-- mails steht nur eine Prüfsumme, und mit der bestätigten Löschung verschwindet der Text aus der Datenbank. Bestehende
-- Mails behalten Text, Siegel und Einträge; keine Zeile wird umgeschrieben.
SELECT set_config('belegt.actor', 'system:migration', true);--> statement-breakpoint
CREATE TABLE "mail_texts" (
	"dokument_id" uuid PRIMARY KEY NOT NULL,
	"text" text NOT NULL,
	"salt" "bytea" NOT NULL,
	CONSTRAINT "mail_texts_salt" CHECK (octet_length("mail_texts"."salt") = 32)
);
--> statement-breakpoint
ALTER TABLE "mail_texts" ADD CONSTRAINT "mail_texts_dokument_id_dokumente_id_fk" FOREIGN KEY ("dokument_id") REFERENCES "public"."dokumente"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
SELECT belegt_migration_begin();--> statement-breakpoint
ALTER TABLE "mails" ALTER COLUMN "text" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "mails" ADD COLUMN "text_sha256" text;--> statement-breakpoint
ALTER TABLE "mails" ADD CONSTRAINT "mails_text" CHECK (num_nonnulls("mails"."text", "mails"."text_sha256") = 1);--> statement-breakpoint
SELECT belegt_seal_format('mails');--> statement-breakpoint
SELECT belegt_migration_check();--> statement-breakpoint
-- Der Zufallswert hat eine feste Länge, so ist eindeutig, wo der Text beginnt
CREATE FUNCTION belegt_mail_text_checksum(salt bytea, body text) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT encode(sha256(salt || convert_to(body, 'UTF8')), 'hex')
$$;--> statement-breakpoint
-- Verlegt den Text beim Einfügen, vor Audit-Log und Siegel: So kommt er dort auch bei SQL von Hand nicht hinein. Mit den
-- Rechten des Eigentümers, damit die App mail_texts nur lesen darf (server/db/rollen.ts).
CREATE FUNCTION belegt_mail_text_separate() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  -- Zwei zufällige UUIDs (244 zufällige Bits); mehr Zufall gibt es ohne Erweiterung nicht in einem Aufruf
  salt bytea := uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid());
BEGIN
  IF NEW.text IS NULL THEN
    RAISE EXCEPTION 'Eine Mail braucht ihren Text; hat sie keinen, ist er leer' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.text_sha256 IS NOT NULL THEN
    RAISE EXCEPTION 'Die Prüfsumme über den Text einer Mail rechnet die Datenbank' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO "public".mail_texts (dokument_id, text, salt) VALUES (NEW.dokument_id, NEW.text, salt);
  NEW.text_sha256 := "public".belegt_mail_text_checksum(salt, NEW.text);
  NEW.text := NULL;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER mails_text_separate BEFORE INSERT ON mails FOR EACH ROW EXECUTE FUNCTION belegt_mail_text_separate();--> statement-breakpoint
-- Beim Commit, denn die Zeile in mails entsteht erst nach ihrem Text. Fängt Zeilen ab, die nicht der Trigger oben schrieb
CREATE FUNCTION belegt_mail_text_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "public".mail_texts t WHERE t.dokument_id = NEW.dokument_id)
     AND NOT EXISTS (
       SELECT 1 FROM "public".mails m
        WHERE m.dokument_id = NEW.dokument_id AND m.text_sha256 = "public".belegt_mail_text_checksum(NEW.salt, NEW.text)
          AND NOT EXISTS (SELECT 1 FROM "public".loeschungen l WHERE l.dokument_id = m.dokument_id AND l.bestaetigt_am IS NOT NULL)) THEN
    RAISE EXCEPTION 'Der Text passt zu keiner archivierten Mail' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER mail_texts_check AFTER INSERT ON mail_texts DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION belegt_mail_text_check();--> statement-breakpoint
CREATE TRIGGER mail_texts_append_only BEFORE UPDATE ON mail_texts FOR EACH ROW EXECUTE FUNCTION belegt_append_only();--> statement-breakpoint
CREATE TRIGGER mail_texts_no_truncate BEFORE TRUNCATE ON mail_texts FOR EACH STATEMENT EXECUTE FUNCTION belegt_reject_truncate();--> statement-breakpoint
CREATE FUNCTION belegt_mail_text_keep() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "public".loeschungen l WHERE l.dokument_id = OLD.dokument_id AND l.bestaetigt_am IS NOT NULL) THEN
    RAISE EXCEPTION 'Der Text einer Mail verschwindet nur mit der bestätigten Löschung' USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END;
$$;--> statement-breakpoint
CREATE TRIGGER mail_texts_keep BEFORE DELETE ON mail_texts FOR EACH ROW EXECUTE FUNCTION belegt_mail_text_keep();--> statement-breakpoint
-- In der Transaktion der Bestätigung. Die Hash-Kette ist dann schon gesperrt (belegt_loeschung_pruefen, 0073)
CREATE FUNCTION belegt_mail_text_delete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  DELETE FROM "public".mail_texts WHERE dokument_id = NEW.dokument_id;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER loeschungen_mail_text AFTER INSERT OR UPDATE OF bestaetigt_am ON loeschungen FOR EACH ROW
  WHEN (NEW.bestaetigt_am IS NOT NULL) EXECUTE FUNCTION belegt_mail_text_delete();--> statement-breakpoint
-- Die eine Stelle, die den Text einer Mail liefert: alter und neuer gleich, ohne weitergeleitete Blindkopien und nicht
-- nach der bestätigten Löschung. LANGUAGE sql ohne SET, damit Postgres sie in die Abfrage einsetzt.
CREATE FUNCTION belegt_mail_bodies() RETURNS TABLE (dokument_id uuid, text text)
LANGUAGE sql STABLE AS $$
  SELECT m.dokument_id, belegt_mail_text(coalesce(m.text, t.text))
    FROM mails m LEFT JOIN mail_texts t ON t.dokument_id = m.dokument_id
   WHERE NOT EXISTS (SELECT 1 FROM loeschungen l WHERE l.dokument_id = m.dokument_id AND l.bestaetigt_am IS NOT NULL)
$$;--> statement-breakpoint
-- Ergänzt belegt_integrity_problems (gleiche Spalten): Dass die Prüfsumme in mails stimmt, prüft das Siegel; hier, dass
-- der Text zu ihr passt und nur mit einer bestätigten Löschung fehlt. Eine eigene Funktion, weil eine neue Version des
-- GoBD-Kerns belegt_integrity_problems ersetzt. Über belegt_integrity_rows wie dort: Scheitert die Abfrage, etwa an einem
-- unlesbaren Text oder einer fehlenden Spalte, geht sie jede Mail einzeln durch und meldet die, an denen es liegt.
CREATE FUNCTION belegt_mail_text_problems(max_rows integer DEFAULT 100)
RETURNS TABLE (art text, tabelle text, zeile text, seq bigint, befund text)
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT * FROM "public".belegt_integrity_rows($q$
  SELECT 'siegel'::text AS art, 'mails'::text AS tabelle, m.id::text AS zeile, NULL::bigint AS seq, b.befund
    FROM "public".seals s
    JOIN "public".mails m ON m.id = s.row_id
    LEFT JOIN "public".mail_texts t ON t.dokument_id = m.dokument_id
    LEFT JOIN "public".loeschungen l ON l.dokument_id = m.dokument_id AND l.bestaetigt_am IS NOT NULL
   CROSS JOIN LATERAL (SELECT CASE
     WHEN t.dokument_id IS NULL AND l.id IS NULL THEN 'Text der Mail fehlt ohne bestätigte Löschung'
     WHEN t.dokument_id IS NOT NULL AND l.id IS NOT NULL THEN 'Text der Mail ist trotz bestätigter Löschung noch da'
     -- NULL in Text oder Zufallswert ergibt keine Prüfsumme und passt damit auch nicht
     WHEN t.dokument_id IS NOT NULL AND "public".belegt_mail_text_checksum(t.salt, t.text) IS DISTINCT FROM m.text_sha256
       THEN 'Text der Mail passt nicht zur versiegelten Prüfsumme'
   END AS befund) b
   WHERE s.table_name = 'mails' AND ($2 IS NULL OR s.id = $2) AND m.text_sha256 IS NOT NULL AND b.befund IS NOT NULL
   ORDER BY s.id
   LIMIT $1$q$,
    $q$SELECT s.id AS schluessel, 'siegel' AS art, 'mails' AS tabelle, s.row_id::text AS zeile, NULL::bigint AS seq,
              'Prüfung des Textes der Mail scheitert' AS befund
         FROM "public".seals s WHERE s.table_name = 'mails' ORDER BY s.id$q$, max_rows)
$$;--> statement-breakpoint
-- Volltext wie in 0067, mit dem Text aus belegt_mail_bodies. Der Trigger auf mails findet ihn: Er läuft nach dem Einfügen
CREATE OR REPLACE FUNCTION belegt_suchtext(did uuid) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO suchtexte (dokument_id, text)
  SELECT d.id, concat_ws(' ', d.dateiname, e.titel, e.korrespondent, m.von, m.betreff,
                         (SELECT b.text FROM belegt_mail_bodies() b WHERE b.dokument_id = d.id), pm.von, pm.betreff,
                         i.erechnung ->> 'nummer', i.erechnung ->> 'verkaeufer', i.text,
                         (SELECT string_agg(t.name, ' ') FROM dokument_tags dt JOIN tags t ON t.id = dt.tag_id
                           WHERE dt.dokument_id = d.id),
                         (SELECT ty.name FROM dokument_dokumenttypen dd JOIN dokumenttypen ty ON ty.id = dd.dokumenttyp_id
                           WHERE dd.dokument_id = d.id),
                         (SELECT k.name FROM dokument_korrespondenten dk JOIN korrespondenten k ON k.id = dk.korrespondent_id
                           WHERE dk.dokument_id = d.id),
                         (SELECT string_agg(fw.wert_text, ' ') FROM feldwerte fw WHERE fw.dokument_id = d.id))
    FROM dokumente d
    LEFT JOIN LATERAL (SELECT * FROM einordnungen x WHERE x.dokument_id = d.id ORDER BY x.erstellt_am DESC, x.id DESC LIMIT 1) e ON true
    LEFT JOIN mails m ON m.dokument_id = d.id
    LEFT JOIN mail_anhaenge a ON a.anhang_dokument_id = d.id
    LEFT JOIN mails pm ON pm.dokument_id = a.mail_dokument_id
    LEFT JOIN inhalte i ON i.dokument_id = d.id
   WHERE d.id = did
  ON CONFLICT (dokument_id) DO UPDATE SET text = excluded.text
$$;--> statement-breakpoint
-- Keine Statistik über Texte, die mit der Löschung verschwinden: ANALYZE hielte sonst Auszüge daraus fest. Kein Plan
-- braucht sie; die Suche vergleicht vektor mit einer Anfrage, die Postgres beim Planen nicht kennt.
ALTER TABLE mail_texts ALTER text SET STATISTICS 0, ALTER salt SET STATISTICS 0;--> statement-breakpoint
ALTER TABLE suchtexte ALTER text SET STATISTICS 0, ALTER vektor SET STATISTICS 0;--> statement-breakpoint
ALTER TABLE inhalte ALTER text SET STATISTICS 0, ALTER erechnung SET STATISTICS 0;--> statement-breakpoint
ALTER TABLE notizen ALTER text SET STATISTICS 0;--> statement-breakpoint
ALTER TABLE ki_vorschlaege ALTER vorschlag SET STATISTICS 0;--> statement-breakpoint
ALTER TABLE zuordnung_vorschlaege ALTER vorschlag SET STATISTICS 0;--> statement-breakpoint
ALTER TABLE klassifikator ALTER modell SET STATISTICS 0;--> statement-breakpoint
ALTER TABLE erechnung_pruefungen ALTER meldungen SET STATISTICS 0;--> statement-breakpoint
-- Die vorhandene Statistik bleibt dabei stehen. Den Typ auf denselben zu setzen entfernt sie, ohne die Tabelle
-- umzuschreiben; nur der Index notizen_volltext entsteht neu.
ALTER TABLE suchtexte ALTER vektor TYPE tsvector;--> statement-breakpoint
ALTER TABLE inhalte ALTER text TYPE text, ALTER erechnung TYPE jsonb;--> statement-breakpoint
ALTER TABLE notizen ALTER text TYPE text;--> statement-breakpoint
ALTER INDEX notizen_volltext ALTER COLUMN 1 SET STATISTICS 0;--> statement-breakpoint
ALTER TABLE ki_vorschlaege ALTER vorschlag TYPE jsonb;--> statement-breakpoint
ALTER TABLE zuordnung_vorschlaege ALTER vorschlag TYPE jsonb;--> statement-breakpoint
ALTER TABLE klassifikator ALTER modell TYPE jsonb;--> statement-breakpoint
ALTER TABLE erechnung_pruefungen ALTER meldungen TYPE jsonb;--> statement-breakpoint
-- suchtexte.text geht so nicht, weil vektor daraus entsteht; ab PostgreSQL 18 gibt es dafür eine Funktion. Vorher bleibt
-- die alte Statistik dieser Spalte stehen (docs/fristen.md).
DO $$ BEGIN
  IF to_regprocedure('pg_catalog.pg_clear_attribute_stats(text,text,text,boolean)') IS NOT NULL THEN
    PERFORM pg_clear_attribute_stats('public', 'suchtexte', 'text', false);
  END IF;
END $$;
