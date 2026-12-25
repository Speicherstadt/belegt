-- Einordnen, Verlängern und Löschen eines Dokuments nacheinander: Was über das Löschen entscheidet, prüfen die Trigger
-- erst unter der Sperre der Hash-Kette (belegt_audit_chain). Ohne sie sah eine Bestätigung eine Sperre, Einordnung oder
-- Verlängerung nicht, die schon geschrieben war und nur noch auf die Kette wartete (etwa hinter einer
-- Sammelbearbeitung): Beides gelang, und die Datei war trotz Sperre oder laufender Frist weg. Aus READ COMMITTED folgt,
-- dass jede Anweisung nach der Sperre den dann festgeschriebenen Stand liest.
--
-- Reihenfolge gegen Deadlocks, für alle Trigger und die App: zuerst die Sperren der Dateien (belegt_datei), dann die
-- Hash-Kette, zuletzt die Sperre je Dokument für seine abgeleiteten Inhalte (belegt_inhalt). Die Hash-Kette sperrt
-- ohnehin jede dieser Tabellen bis zum Ende der Transaktion, nur bisher erst nach der Prüfung. Die eigene Sperre
-- belegt_aufbewahrung entfällt damit. Bestehende Zeilen ändert diese Migration nicht.
CREATE FUNCTION belegt_kette_sperren() RETURNS void
LANGUAGE sql AS $$
  SELECT pg_advisory_xact_lock(hashtext('belegt.audit_chain'))
$$;--> statement-breakpoint
-- Dokumente unter einer offenen Sperre: Es zählt jeder Tag, den je eine ihrer Einordnungen als Entstehung nannte, nicht
-- nur der neueste. Sonst nähme eine Datumsänderung ein Dokument aus dem gesperrten Zeitraum. Eine Stelle für den
-- Trigger auf loeschungen und die Listen und Zahlen der App; LANGUAGE sql, damit Postgres sie in die Abfrage einsetzt.
CREATE FUNCTION belegt_gesperrte_dokumente() RETURNS SETOF uuid
LANGUAGE sql STABLE AS $$
  SELECT x.dokument_id
    FROM sperren s JOIN einordnungen x ON x.entstanden BETWEEN s.von AND s.bis
   WHERE s.aufgehoben_am IS NULL
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION belegt_loeschung_pruefen() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  e einordnungen;
  heute date := (now() AT TIME ZONE 'Europe/Berlin')::date;
  nur_frei boolean;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.dokument_id IS DISTINCT FROM OLD.dokument_id OR NEW.beantragt_von IS DISTINCT FROM OLD.beantragt_von
     OR NEW.beantragt_am IS DISTINCT FROM OLD.beantragt_am OR NEW.id IS DISTINCT FROM OLD.id) THEN
    RAISE EXCEPTION 'Der Antrag lässt sich nur bestätigen oder zurückziehen' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM belegt_kette_sperren();
  SELECT * INTO e FROM einordnungen WHERE dokument_id = NEW.dokument_id ORDER BY erstellt_am DESC, id DESC LIMIT 1;
  IF e.id IS NULL THEN
    RAISE EXCEPTION 'Das Dokument ist nicht eingeordnet und hat keine Frist' USING ERRCODE = 'check_violation';
  END IF;
  IF e.art <> 'frei' AND e.frist_bis >= heute THEN
    RAISE EXCEPTION 'Die Frist läuft noch bis %', e.frist_bis USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM sperren s WHERE s.aufgehoben_am IS NULL AND e.entstanden BETWEEN s.von AND s.bis) THEN
    RAISE EXCEPTION 'Das Dokument liegt unter einer Sperre' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM belegt_gesperrte_dokumente() g(id) WHERE g.id = NEW.dokument_id) THEN
    RAISE EXCEPTION 'Das Dokument lag früher in einem gesperrten Zeitraum und lässt sich erst löschen, wenn die Sperre aufgehoben ist' USING ERRCODE = 'check_violation';
  END IF;
  nur_frei := NOT EXISTS (SELECT 1 FROM einordnungen x WHERE x.dokument_id = NEW.dokument_id AND x.art <> 'frei');
  IF NEW.bestaetigt_am IS NOT NULL AND NOT nur_frei AND (TG_OP = 'INSERT' OR NEW.bestaetigt_von = NEW.beantragt_von) THEN
    RAISE EXCEPTION 'Die Löschung bestätigt eine zweite Person' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION belegt_loeschung_verlaengerung() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  bis date;
  heute date := (now() AT TIME ZONE 'Europe/Berlin')::date;
BEGIN
  PERFORM belegt_kette_sperren();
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
CREATE OR REPLACE FUNCTION belegt_verlaengerung_pruefen() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  e einordnungen;
BEGIN
  PERFORM belegt_kette_sperren();
  NEW.erstellt_am := greatest(clock_timestamp(),
    (SELECT max(x.erstellt_am) FROM verlaengerungen x WHERE x.dokument_id = NEW.dokument_id) + interval '1 microsecond');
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
-- Für Tags, Dokumenttyp, Korrespondent und eigene Felder
CREATE OR REPLACE FUNCTION belegt_nicht_nach_loeschung() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM belegt_kette_sperren();
  IF EXISTS (SELECT 1 FROM loeschungen l WHERE l.dokument_id = NEW.dokument_id AND l.bestaetigt_am IS NOT NULL) THEN
    RAISE EXCEPTION 'Das Dokument ist gelöscht' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
-- Es gilt die neueste Einordnung. Den Zeitpunkt setzt deshalb der Trigger, unter der Sperre und mit der Uhr statt mit
-- dem Beginn der Transaktion: Sonst galt nach einer langen Sammelbearbeitung die ältere Einordnung, obwohl ihre im
-- Audit-Log danach steht. Geht die Uhr zurück oder liegt eine ältere Zeile in der Zukunft, folgt die neue ihr knapp;
-- bei Verlängerungen ebenso.
CREATE FUNCTION belegt_einordnung_pruefen() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM belegt_kette_sperren();
  NEW.erstellt_am := greatest(clock_timestamp(),
    (SELECT max(x.erstellt_am) FROM einordnungen x WHERE x.dokument_id = NEW.dokument_id) + interval '1 microsecond');
  IF EXISTS (SELECT 1 FROM loeschungen l WHERE l.dokument_id = NEW.dokument_id AND l.bestaetigt_am IS NOT NULL) THEN
    RAISE EXCEPTION 'Das Dokument ist gelöscht' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
DROP TRIGGER einordnungen_nicht_nach_loeschung ON einordnungen;--> statement-breakpoint
CREATE TRIGGER einordnungen_pruefen BEFORE INSERT ON einordnungen FOR EACH ROW EXECUTE FUNCTION belegt_einordnung_pruefen();--> statement-breakpoint
CREATE OR REPLACE FUNCTION belegt_mail_zustellung_pruefen() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM belegt_kette_sperren();
  IF EXISTS (SELECT 1 FROM loeschungen l WHERE l.dokument_id = NEW.dokument_id AND l.bestaetigt_am IS NOT NULL) THEN
    RAISE EXCEPTION 'Das Dokument ist gelöscht' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
-- Notizen und Läufe von Workflows stehen im Audit-Log: Sie nahmen belegt_inhalt vor der Hash-Kette, die Löschung
-- umgekehrt. Trafen sie sich, brach Postgres eine der beiden ab
CREATE OR REPLACE FUNCTION belegt_notiz_nicht_nach_loeschung() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM belegt_kette_sperren();
  IF EXISTS (SELECT 1 FROM loeschungen l WHERE l.dokument_id = NEW.dokument_id AND l.bestaetigt_am IS NOT NULL) THEN
    RAISE EXCEPTION 'Das Dokument ist gelöscht' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION belegt_workflow_lauf_nicht_nach_loeschung() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM belegt_kette_sperren();
  IF NEW.ergebnis = 'ausgefuehrt'
     AND EXISTS (SELECT 1 FROM loeschungen l WHERE l.dokument_id = NEW.dokument_id AND l.bestaetigt_am IS NOT NULL) THEN
    RAISE EXCEPTION 'Das Dokument ist gelöscht' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
