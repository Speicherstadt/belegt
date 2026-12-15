CREATE TABLE "verlaengerungen" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"dokument_id" uuid NOT NULL,
	"bis" date,
	"unbefristet" boolean DEFAULT false NOT NULL,
	"erstellt_am" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "verlaengerungen_eins" CHECK (not ("verlaengerungen"."unbefristet" and "verlaengerungen"."bis" is not null))
);
--> statement-breakpoint
ALTER TABLE "verlaengerungen" ADD CONSTRAINT "verlaengerungen_dokument_id_dokumente_id_fk" FOREIGN KEY ("dokument_id") REFERENCES "public"."dokumente"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "verlaengerungen_dokument" ON "verlaengerungen" USING btree ("dokument_id","erstellt_am");--> statement-breakpoint
SELECT set_config('belegt.actor', 'system:migration', true);--> statement-breakpoint
-- Jede Verlängerung ist ab dem Einfügen fest; ändern und aufheben sind neue Zeilen, es gilt die neueste
SELECT belegt_seal_table('verlaengerungen');--> statement-breakpoint
-- Bis wann die neueste Verlängerung eines Dokuments reicht: der Tag, 'infinity' bei „bis auf Weiteres“, NULL ohne
-- Verlängerung oder nach dem Aufheben. Eine Stelle für den Trigger auf loeschungen und die Abfragen der App.
CREATE FUNCTION belegt_verlaengert_bis(dokument uuid) RETURNS date
LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN v.unbefristet THEN 'infinity'::date ELSE v.bis END
    FROM verlaengerungen v
   WHERE v.dokument_id = dokument
   ORDER BY v.erstellt_am DESC, v.id DESC
   LIMIT 1
$$;--> statement-breakpoint
-- Eine Verlängerung verlängert nur: Sie braucht eine Einordnung mit Frist und einen Tag nach deren Ende. Verkürzen
-- kann sie die Frist nie, weil belegt_loeschung_pruefen die Frist der Einordnung unabhängig von ihr prüft; Aufheben
-- nimmt nur die Verlängerung zurück. Die Sperre je Dokument ordnet Verlängerung und Löschung, die gleichzeitig laufen
-- (READ COMMITTED sähe sonst jeweils die offene Zeile der anderen nicht). Den Zeitpunkt setzt der Trigger selbst, mit
-- der Uhr statt dem Beginn der Transaktion: So gilt auch von zwei Zeilen einer Transaktion die spätere.
CREATE FUNCTION belegt_verlaengerung_pruefen() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  e einordnungen;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('belegt_aufbewahrung:' || NEW.dokument_id::text, 0));
  NEW.erstellt_am := clock_timestamp();
  IF EXISTS (SELECT 1 FROM loeschungen l WHERE l.dokument_id = NEW.dokument_id AND l.bestaetigt_am IS NOT NULL) THEN
    RAISE EXCEPTION 'Das Dokument ist gelöscht' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.bis IS NULL AND NOT NEW.unbefristet THEN
    RETURN NEW;
  END IF;
  SELECT * INTO e FROM einordnungen WHERE dokument_id = NEW.dokument_id ORDER BY erstellt_am DESC, id DESC LIMIT 1;
  IF e.id IS NULL THEN
    RAISE EXCEPTION 'Das Dokument ist nicht eingeordnet und hat keine Frist' USING ERRCODE = 'check_violation';
  END IF;
  IF e.art = 'frei' THEN
    RAISE EXCEPTION 'Frei Abgelegtes hat keine Frist, die sich verlängern ließe; ordne es zuerst mit Frist ein' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.bis <= e.frist_bis THEN
    RAISE EXCEPTION 'Die Verlängerung muss nach dem Fristende am % liegen', e.frist_bis USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER verlaengerungen_pruefen BEFORE INSERT ON verlaengerungen FOR EACH ROW EXECUTE FUNCTION belegt_verlaengerung_pruefen();--> statement-breakpoint
-- Löschen erst nach der Verlängerung, bei Antrag und Bestätigung (Tag in Deutschland), zusätzlich zu
-- belegt_loeschung_pruefen: Beide Trigger müssen zustimmen, deshalb gilt immer das spätere Ende.
CREATE FUNCTION belegt_loeschung_verlaengerung() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  bis date;
  heute date := (now() AT TIME ZONE 'Europe/Berlin')::date;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('belegt_aufbewahrung:' || NEW.dokument_id::text, 0));
  bis := belegt_verlaengert_bis(NEW.dokument_id);
  IF bis = 'infinity' THEN
    RAISE EXCEPTION 'Das Dokument wird bis auf Weiteres aufbewahrt' USING ERRCODE = 'check_violation';
  END IF;
  IF bis >= heute THEN
    RAISE EXCEPTION 'Die Aufbewahrung ist verlängert bis %', bis USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER loeschungen_verlaengerung BEFORE INSERT OR UPDATE ON loeschungen FOR EACH ROW EXECUTE FUNCTION belegt_loeschung_verlaengerung();
