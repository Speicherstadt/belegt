-- Siegel über Dokumente mit Formatversion: Umstellung aus @speicherstadt/gobd-kern 0.5 (umstellungSql({ praefix: "belegt" })),
-- einmal übernommen. Jedes alte Siegel behält seinen Hash, sein Text steht danach als Format 0 in seal_documents; neue
-- Siegel bekommen Format 1. Die Umstellung entfernt sealed_tables und legt alle Funktionen der Vorlage neu an, auch
-- belegt_integrity_problems aus 0057. Die Rechte der App vergibt server/db/rollen.ts nach jeder Migration neu.
-- Ab hier gehört das SQL Belegt; eine Änderung wird eine neue Migration.
SELECT set_config('belegt.actor', 'system:migration', true);
--> statement-breakpoint
CREATE TEMP TABLE belegt_umstellung () ON COMMIT DROP
--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('pg_temp.belegt_umstellung') IS NULL THEN
    RAISE EXCEPTION 'Die Umstellung braucht eine Transaktion um alle ihre Anweisungen' USING ERRCODE = 'no_active_sql_transaction';
  END IF;
END;
$$
--> statement-breakpoint
CREATE FUNCTION "public".belegt_migration_begin() RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  -- Wie in belegt_migration_check(): Einträge aus früheren Migrationen derselben Transaktion stünden sonst als Befund am
  -- Kopf in der Liste davor und gälten danach als verschwunden
  SET CONSTRAINTS "public".audit_log_chain_head IMMEDIATE;
  SET CONSTRAINTS "public".audit_log_chain_head DEFERRED;
  DROP TABLE IF EXISTS pg_temp.belegt_migration_befunde;
  CREATE TEMP TABLE belegt_migration_befunde ON COMMIT DROP AS SELECT * FROM "public".belegt_integrity_problems(NULL);
END;
$$
--> statement-breakpoint
CREATE FUNCTION "public".belegt_migration_check(befunde_beseitigen boolean DEFAULT false) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  b record;
BEGIN
  IF to_regclass('pg_temp.belegt_migration_befunde') IS NULL THEN
    RAISE EXCEPTION 'belegt_migration_check() ohne belegt_migration_begin() in derselben Transaktion' USING ERRCODE = 'check_violation';
  END IF;
  -- Den Kopf der Kette schreibt ein Trigger erst beim Commit fort. Hier vorziehen, sonst gälte jeder Eintrag, den die
  -- Migration ins Audit-Log schreibt (etwa ein neues Format), als Befund am Kopf; danach wieder wie zuvor.
  SET CONSTRAINTS "public".audit_log_chain_head IMMEDIATE;
  SET CONSTRAINTS "public".audit_log_chain_head DEFERRED;
  DROP TABLE IF EXISTS pg_temp.belegt_migration_danach;
  CREATE TEMP TABLE belegt_migration_danach ON COMMIT DROP AS SELECT * FROM "public".belegt_integrity_problems(NULL);
  SELECT count(*) OVER () AS anzahl, n.* INTO b
    FROM (SELECT * FROM pg_temp.belegt_migration_danach EXCEPT SELECT * FROM pg_temp.belegt_migration_befunde) n
   ORDER BY n.art, n.tabelle, n.zeile
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Die Migration erzeugt % neue Befunde, zuerst: % % %: %', b.anzahl, b.art, b.tabelle, coalesce(b.zeile, ''), b.befund
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT befunde_beseitigen THEN
    SELECT count(*) OVER () AS anzahl, n.* INTO b
      FROM (SELECT * FROM pg_temp.belegt_migration_befunde EXCEPT SELECT * FROM pg_temp.belegt_migration_danach) n
     ORDER BY n.art, n.tabelle, n.zeile
     LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'Die Migration lässt % Befunde verschwinden, zuerst: % % %: %', b.anzahl, b.art, b.tabelle, coalesce(b.zeile, ''), b.befund
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  DROP TABLE pg_temp.belegt_migration_danach;
  DROP TABLE pg_temp.belegt_migration_befunde;
END;
$$
--> statement-breakpoint
SET CONSTRAINTS "public".audit_log_chain_head IMMEDIATE
--> statement-breakpoint
SET CONSTRAINTS "public".audit_log_chain_head DEFERRED
--> statement-breakpoint
CREATE TEMP TABLE belegt_migration_befunde ON COMMIT DROP AS SELECT * FROM "public".belegt_integrity_problems(NULL)
--> statement-breakpoint
ALTER TABLE "public".seals ALTER COLUMN columns DROP NOT NULL
--> statement-breakpoint
ALTER TABLE "public".seals ADD COLUMN format integer NOT NULL DEFAULT 0
--> statement-breakpoint
ALTER TABLE "public".seals ALTER COLUMN format DROP DEFAULT
--> statement-breakpoint
CREATE TABLE "public".seal_formats (
  table_name text NOT NULL,
  format integer NOT NULL,
  builder text NOT NULL,
  content_paths jsonpath[] NOT NULL DEFAULT '{}',
  new_fields jsonb NOT NULL DEFAULT '[]',
  PRIMARY KEY (table_name, format),
  CONSTRAINT seal_formats_builder_prefix CHECK (starts_with(builder, 'belegt_'))
)
--> statement-breakpoint
CREATE TABLE "public".seal_documents (
  seal_id bigint PRIMARY KEY REFERENCES "public".seals (id),
  body text NOT NULL
)
--> statement-breakpoint
CREATE TABLE "public".seal_contents (
  sha256 text GENERATED ALWAYS AS (encode(sha256(content), 'hex')) STORED PRIMARY KEY,
  content bytea NOT NULL
)
--> statement-breakpoint
CREATE TRIGGER seal_formats_append_only BEFORE UPDATE OR DELETE ON "public".seal_formats
  FOR EACH ROW EXECUTE FUNCTION "public".belegt_append_only()
--> statement-breakpoint
CREATE TRIGGER seal_formats_no_truncate BEFORE TRUNCATE ON "public".seal_formats
  FOR EACH STATEMENT EXECUTE FUNCTION "public".belegt_reject_truncate()
--> statement-breakpoint
CREATE TRIGGER seal_documents_append_only BEFORE UPDATE OR DELETE ON "public".seal_documents
  FOR EACH ROW EXECUTE FUNCTION "public".belegt_append_only()
--> statement-breakpoint
CREATE TRIGGER seal_documents_no_truncate BEFORE TRUNCATE ON "public".seal_documents
  FOR EACH STATEMENT EXECUTE FUNCTION "public".belegt_reject_truncate()
--> statement-breakpoint
CREATE TRIGGER seal_contents_append_only BEFORE UPDATE OR DELETE ON "public".seal_contents
  FOR EACH ROW EXECUTE FUNCTION "public".belegt_append_only()
--> statement-breakpoint
CREATE TRIGGER seal_contents_no_truncate BEFORE TRUNCATE ON "public".seal_contents
  FOR EACH STATEMENT EXECUTE FUNCTION "public".belegt_reject_truncate()
--> statement-breakpoint
CREATE FUNCTION "public".belegt_seal_format_rules() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  naechstes integer := (SELECT max(f.format) + 1 FROM "public".seal_formats f WHERE f.table_name = NEW.table_name);
BEGIN
  IF NEW.format <> naechstes OR (naechstes IS NULL AND NEW.format NOT IN (0, 1)) THEN
    RAISE EXCEPTION 'Formate der Art % zählen fortlaufend, das nächste ist %', NEW.table_name, coalesce(naechstes, 1) USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT FROM unnest(NEW.content_paths::text[]) AS q WHERE q !~ '^\$(\."([^"\\]|\\.)*"|\[\*\])+$') THEN
    RAISE EXCEPTION 'Ein Verweis auf Inhalte ist ein Pfad aus Schlüsseln und [*], etwa $.anhaenge[*].datei' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$
--> statement-breakpoint
CREATE TRIGGER seal_formats_rules BEFORE INSERT ON "public".seal_formats
  FOR EACH ROW EXECUTE FUNCTION "public".belegt_seal_format_rules()
--> statement-breakpoint
CREATE TRIGGER seal_formats_audit AFTER INSERT OR UPDATE OR DELETE ON "public".seal_formats
  FOR EACH ROW EXECUTE FUNCTION "public".belegt_audit()
--> statement-breakpoint
DROP FUNCTION "public".belegt_seal_table(regclass, text)
--> statement-breakpoint
DROP FUNCTION "public".belegt_seal_digest(text, uuid, jsonb)
--> statement-breakpoint
DROP FUNCTION "public".belegt_columns(regclass)
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RAISE EXCEPTION '% darf nur ergänzt werden', TG_TABLE_NAME USING ERRCODE = 'check_violation';
END;
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_reject_truncate() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RAISE EXCEPTION '% darf nicht geleert werden: TRUNCATE umgeht die Sperre der Zeilen und das Audit-Log', TG_TABLE_NAME
    USING ERRCODE = 'check_violation';
END;
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_audit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET TimeZone = 'UTC' SET DateStyle = 'ISO, MDY' SET bytea_output = 'hex' SET IntervalStyle = 'postgres' SET extra_float_digits = 1 SET lc_monetary = 'C' SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  old_json jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  new_json jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
BEGIN
  IF TG_NARGS > 0 THEN
    old_json := old_json - TG_ARGV;
    new_json := new_json - TG_ARGV;
  END IF;
  INSERT INTO "public".audit_log (actor, table_name, row_id, action, old_value, new_value)
  VALUES (
    nullif(current_setting('belegt.actor', true), ''),
    TG_TABLE_NAME,
    coalesce(new_json ->> 'id', old_json ->> 'id'),
    TG_OP,
    old_json,
    new_json
  );
  RETURN NULL;
END;
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_audit_hash(prev bytea, r "public".audit_log) RETURNS bytea
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT sha256(prev || convert_to(jsonb_build_array(
    r.seq,
    to_char(r.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    r.actor,
    r.table_name,
    r.row_id,
    r.action,
    r.old_value,
    r.new_value
  )::text, 'UTF8'))
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_audit_genesis() RETURNS bytea
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$ SELECT decode(repeat('00', 32), 'hex') $$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_audit_chain() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  last "public".audit_log;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Änderungen mit Eintrag im Audit-Log nur unter READ COMMITTED, sonst verzweigt die Hash-Kette'
      USING ERRCODE = 'check_violation';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('belegt.audit_chain'));
  SELECT * INTO last FROM "public".audit_log ORDER BY seq DESC LIMIT 1;
  NEW.seq := coalesce(last.seq, 0) + 1;
  NEW.prev_hash := coalesce(last.row_hash, "public".belegt_audit_genesis());
  -- Zeitpunkt unter der Sperre und nicht aus dem Standardwert: now() ist der Beginn der Transaktion, eine früh geöffnete
  -- datierte damit vor ihren Vorgänger zurück, ein geänderter Standardwert ebenso. So steigt at mit seq, solange die Uhr
  -- des Servers nicht zurückspringt.
  -- https://www.postgresql.org/docs/16/functions-datetime.html#FUNCTIONS-DATETIME-CURRENT
  NEW.at := clock_timestamp();
  NEW.row_hash := "public".belegt_audit_hash(NEW.prev_hash, NEW);
  RETURN NEW;
END;
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_audit_table(tbl regclass, VARIADIC skip text[] DEFAULT '{}') RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  name text := (SELECT relname FROM pg_class WHERE oid = tbl);
  args text := (SELECT string_agg(quote_literal(s), ', ') FROM unnest(skip) AS s);
BEGIN
  EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %s FOR EACH ROW EXECUTE FUNCTION "public".belegt_audit(%s)',
    name || '_audit', tbl, coalesce(args, ''));
  EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %s FOR EACH STATEMENT EXECUTE FUNCTION "public".belegt_reject_truncate()',
    name || '_no_truncate', tbl);
END;
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_audit_chain_head() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.seq = (SELECT max(seq) FROM "public".audit_log) THEN
    UPDATE "public".audit_chain SET seq = NEW.seq, hash = NEW.row_hash WHERE id = 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Der Kopf der Kette im Audit-Log fehlt' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NULL;
END;
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_audit_chain_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND pg_trigger_depth() > 1 THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Der Kopf der Kette wird nur vom Audit-Log fortgeschrieben' USING ERRCODE = 'check_violation';
END;
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_sealed_relations() RETURNS TABLE (table_name text, relation regclass, locked_column text)
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT convert_from(rtrim(g.tgargs, '\x00'), 'UTF8'), g.tgrelid::regclass, max(a.attname::text)
    FROM pg_trigger g
    LEFT JOIN pg_attribute a ON a.attrelid = g.tgrelid AND a.attnum = g.tgattr[0]
   WHERE g.tgfoid = to_regproc('"public".belegt_seal') AND NOT g.tgisinternal AND g.tgnargs = 1
   GROUP BY 1, 2
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_seal_build(builder text, rid uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE
SET TimeZone = 'UTC' SET DateStyle = 'ISO, MDY' SET bytea_output = 'hex' SET IntervalStyle = 'postgres' SET extra_float_digits = 1 SET lc_monetary = 'C' SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  doc jsonb;
BEGIN
  EXECUTE format('SELECT "public".%I($1)', builder) INTO doc USING rid;
  RETURN doc;
END;
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_seal_path(VARIADIC keys text[]) RETURNS jsonpath
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT ('$' || string_agg('.' || to_json(k)::text, '' ORDER BY i))::jsonpath FROM unnest(keys) WITH ORDINALITY AS u(k, i)
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_seal_refs(body text, paths jsonpath[]) RETURNS SETOF text
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF cardinality(paths) > 0 AND pg_input_is_valid(body, 'jsonb') THEN
    RETURN QUERY SELECT DISTINCT r #>> '{}'
                   FROM unnest(paths) AS q CROSS JOIN LATERAL jsonb_path_query(body::jsonb, q, '{}', true) AS r
                  WHERE jsonb_typeof(r) = 'string';
  END IF;
END;
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_seal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  fmt "public".seal_formats;
  body text;
  feld text;
  seal bigint;
BEGIN
  SELECT * INTO fmt FROM "public".seal_formats f WHERE f.table_name = TG_ARGV[0] ORDER BY f.format DESC LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Für % ist kein Format angemeldet', coalesce(TG_ARGV[0], TG_TABLE_NAME) USING ERRCODE = 'check_violation';
  END IF;
  body := "public".belegt_seal_build(fmt.builder, NEW.id)::text;
  IF body IS NULL THEN
    RAISE EXCEPTION '% liefert kein Dokument für % %', fmt.builder, fmt.table_name, NEW.id USING ERRCODE = 'check_violation';
  END IF;
  IF cardinality(fmt.content_paths) > 0 THEN
    FOR feld IN SELECT a.attname FROM pg_attribute a
                 WHERE a.attrelid = TG_RELID AND a.attnum > 0 AND NOT a.attisdropped AND a.atttypid = 'bytea'::regtype LOOP
      EXECUTE format('INSERT INTO "public".seal_contents (content) SELECT ($1).%1$I WHERE encode(sha256(($1).%1$I), ''hex'') IN (SELECT "public".belegt_seal_refs($2, $3)) ON CONFLICT DO NOTHING', feld)
        USING NEW, body, fmt.content_paths;
    END LOOP;
    SELECT r INTO feld FROM "public".belegt_seal_refs(body, fmt.content_paths) r WHERE NOT EXISTS (SELECT 1 FROM "public".seal_contents c WHERE c.sha256 = r) LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'Das Dokument für % % verweist auf den Inhalt %, der nicht in seal_contents liegt', fmt.table_name, NEW.id, left(feld, 64)
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  -- Zeitpunkt beim Schreiben: now() ist der Beginn der Transaktion, eine früh geöffnete datierte damit zurück. Die Sperre
  -- der Kette hält schon der Eintrag der Zeile im Audit-Log: <präfix>_seal_table meldet die Tabelle auch dort an, und
  -- <art>_audit feuert nach dem Namen vor diesem Trigger. So steigt created_at mit id.
  -- https://www.postgresql.org/docs/16/trigger-definition.html
  INSERT INTO "public".seals (table_name, row_id, format, digest, created_at)
  VALUES (fmt.table_name, NEW.id, fmt.format, encode(sha256(convert_to(body, 'UTF8')), 'hex'), clock_timestamp())
  RETURNING id INTO seal;
  INSERT INTO "public".seal_documents (seal_id, body) VALUES (seal, body);
  RETURN NULL;
END;
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_pick(row_json jsonb, cols jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce(jsonb_object_agg(k, v), '{}'::jsonb) FROM jsonb_each(row_json) AS e(k, v) WHERE cols ? k
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_seal_hashed(body text, paths jsonpath[]) RETURNS text
LANGUAGE plpgsql STABLE
SET bytea_output = 'hex' SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  doc jsonb;
  v record;
  inhalt bytea;
BEGIN
  IF NOT pg_input_is_valid(body, 'jsonb') THEN
    RETURN NULL;
  END IF;
  doc := body::jsonb;
  IF jsonb_typeof(doc) <> 'object' THEN
    RETURN NULL;
  END IF;
  FOR v IN SELECT t.key AS tbl, f.key AS feld, f.value #>> '{}' AS sha256
             FROM jsonb_each(doc) AS t
            CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(t.value) = 'object' THEN t.value ELSE '{}'::jsonb END) AS f
            WHERE jsonb_typeof(f.value) = 'string' AND "public".belegt_seal_path(t.key, f.key)::text = ANY (paths::text[]) LOOP
    SELECT c.content INTO inhalt FROM "public".seal_contents c WHERE c.sha256 = v.sha256;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    doc := jsonb_set(doc, ARRAY[v.tbl, v.feld], to_jsonb(inhalt));
  END LOOP;
  RETURN doc::text;
END;
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_seal_matches(body text, doc jsonb, nr integer) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  alt jsonb;
BEGIN
  IF doc IS NULL OR NOT pg_input_is_valid(body, 'jsonb') THEN
    RETURN false;
  END IF;
  alt := body::jsonb;
  IF nr > 0 THEN
    RETURN doc = alt;
  END IF;
  IF jsonb_typeof(alt) <> 'object' OR jsonb_typeof(doc) <> 'object' THEN
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_each(alt) AS e WHERE jsonb_typeof(e.value) <> 'object' OR jsonb_typeof(doc -> e.key) IS DISTINCT FROM 'object') THEN
    RETURN false;
  END IF;
  RETURN (SELECT coalesce(bool_and("public".belegt_pick(doc -> e.key, (SELECT jsonb_agg(k) FROM jsonb_object_keys(e.value) AS k)) = e.value), false)
            FROM jsonb_each(alt) AS e);
END;
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_seal_builder_name(kind text, nr integer) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE WHEN octet_length(n.voll) <= 63 THEN n.voll
              ELSE format('belegt_doc_%s_%s', left(encode(sha256(convert_to(kind, 'UTF8')), 'hex'), 16), nr) END
    FROM (SELECT format('belegt_doc_%s_%s', kind, nr) AS voll) n
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_seal_builder_sql(fn text, rel regclass, legacy text DEFAULT NULL) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT format('CREATE FUNCTION "public".%I(rid uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp BEGIN ATOMIC SELECT %s FROM %s t WHERE t.id = $1; END',
           fn, CASE WHEN legacy IS NULL THEN f.felder ELSE format('jsonb_build_object(%L, %s)', legacy, f.felder) END, rel)
    FROM (
      SELECT coalesce(string_agg(g.teil, ' || ' ORDER BY g.gruppe), '''{}''::jsonb') AS felder
        FROM (
          SELECT a.gruppe, format('jsonb_build_object(%s)', string_agg(format('%L, %s', a.attname,
                   CASE WHEN a.atttypid = 'bytea'::regtype
                        THEN format('encode(sha256(t.%I), ''hex'')', a.attname)
                        ELSE format('t.%I', a.attname) END), ', ' ORDER BY a.attnum)) AS teil
            FROM (SELECT attname, attnum, atttypid, (row_number() OVER (ORDER BY attnum) - 1) / 50 AS gruppe
                    FROM pg_attribute WHERE attrelid = rel AND attnum > 0 AND NOT attisdropped) a
           GROUP BY a.gruppe
        ) g
    ) f
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_seal_paths(rel regclass, legacy text DEFAULT NULL) RETURNS jsonpath[]
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce(array_agg(CASE WHEN legacy IS NULL THEN "public".belegt_seal_path(a.attname::text) ELSE "public".belegt_seal_path(legacy, a.attname::text) END
                            ORDER BY a.attnum), '{}')
    FROM pg_attribute a
   WHERE a.attrelid = rel AND a.attnum > 0 AND NOT a.attisdropped AND a.atttypid = 'bytea'::regtype
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_seal_new_fields(haupt regclass, vorher regprocedure, sig regprocedure) RETURNS jsonb
LANGUAGE plpgsql STABLE
SET TimeZone = 'UTC' SET DateStyle = 'ISO, MDY' SET bytea_output = 'hex' SET IntervalStyle = 'postgres' SET extra_float_digits = 1 SET lc_monetary = 'C' SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  neu jsonb := '[]';
  v record;
  wert jsonb;
BEGIN
  FOR v IN
    WITH liest AS (
      SELECT d.objid AS fn, d.refobjid AS rel, d.refobjsubid AS attnum FROM pg_catalog.pg_depend d
       WHERE d.classid = 'pg_catalog.pg_proc'::regclass AND d.objid IN (sig, vorher) AND d.refclassid = 'pg_catalog.pg_class'::regclass
    )
    SELECT l.rel, c.relname::text AS relname, a.attname::text AS attname, format_type(a.atttypid, a.atttypmod) AS typ,
           pg_get_expr(ad.adbin, ad.adrelid) AS standard,
           l.rel = haupt OR EXISTS (SELECT 1 FROM liest m WHERE m.fn = vorher AND m.rel = l.rel) AS bekannt
      FROM (SELECT x.rel, x.attnum FROM liest x WHERE x.fn = sig AND x.attnum > 0
            EXCEPT SELECT y.rel, y.attnum FROM liest y WHERE y.fn = vorher) l
      JOIN pg_catalog.pg_class c ON c.oid = l.rel
      JOIN pg_catalog.pg_attribute a ON a.attrelid = l.rel AND a.attnum = l.attnum AND NOT a.attisdropped AND a.attgenerated = ''
      LEFT JOIN pg_catalog.pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
     ORDER BY l.rel = haupt DESC, c.relname, a.attnum
  LOOP
    IF NOT v.bekannt THEN
      IF NOT neu @> jsonb_build_array(jsonb_build_object('tabelle', v.relname, 'leer', true)) THEN
        neu := neu || jsonb_build_array(jsonb_build_object('tabelle', v.relname, 'leer', true));
      END IF;
      CONTINUE;
    END IF;
    wert := NULL;
    IF v.standard IS NOT NULL THEN
      BEGIN
        EXECUTE format('SELECT to_jsonb((%s)::%s)', v.standard, v.typ) INTO wert;
      EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION 'Der Standardwert von %.% lässt sich nicht festhalten: %', v.relname, v.attname, SQLERRM USING ERRCODE = 'check_violation';
      END;
    END IF;
    neu := neu || jsonb_build_array(jsonb_build_object('tabelle', v.relname, 'feld', v.attname) || CASE WHEN v.rel = haupt THEN '{}'::jsonb
      ELSE jsonb_build_object('teil', v.relname) END || jsonb_build_object('standard', wert));
  END LOOP;
  RETURN neu;
END;
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_seal_new_values(doc jsonb, e jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE
    WHEN e ? 'leer' THEN CASE WHEN jsonb_typeof(doc -> (e ->> 'tabelle')) IN ('array', 'object') THEN doc -> (e ->> 'tabelle') END
    WHEN NOT e ? 'teil' THEN CASE WHEN doc ? (e ->> 'feld') THEN jsonb_build_array(doc -> (e ->> 'feld')) END
    WHEN jsonb_typeof(doc -> (e ->> 'teil')) = 'object' THEN
      CASE WHEN doc -> (e ->> 'teil') ? (e ->> 'feld') THEN jsonb_build_array(doc -> (e ->> 'teil') -> (e ->> 'feld')) END
    WHEN jsonb_typeof(doc -> (e ->> 'teil')) = 'array' THEN
      CASE WHEN NOT EXISTS (SELECT 1 FROM jsonb_array_elements(doc -> (e ->> 'teil')) AS z(z) WHERE NOT z.z ? (e ->> 'feld'))
           THEN (SELECT coalesce(jsonb_agg(z.z -> (e ->> 'feld')), '[]') FROM jsonb_array_elements(doc -> (e ->> 'teil')) AS z(z)) END
  END
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_seal_new_fields_probe(kind text, builder text, neu jsonb) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  letzte jsonb;
  doc jsonb;
  e jsonb;
BEGIN
  IF jsonb_array_length(neu) = 0 THEN
    RETURN;
  END IF;
  SELECT "public".belegt_seal_build(builder, s.row_id) INTO letzte FROM "public".seals s WHERE s.table_name = kind ORDER BY s.id DESC LIMIT 1;
  IF letzte IS NULL THEN
    RETURN;
  END IF;
  FOR e IN SELECT x FROM jsonb_array_elements(neu) AS x LOOP
    doc := letzte;
    IF e ? 'teil' THEN
      SELECT b.doc INTO doc FROM "public".seals s
       CROSS JOIN LATERAL (SELECT "public".belegt_seal_build(builder, s.row_id) AS doc) b
       WHERE s.table_name = kind AND jsonb_typeof(b.doc -> (e ->> 'teil')) IN ('array', 'object')
         AND b.doc -> (e ->> 'teil') NOT IN ('[]'::jsonb, '{}'::jsonb)
       ORDER BY s.id DESC LIMIT 1;
      IF NOT FOUND THEN
        doc := letzte;
      END IF;
    END IF;
    IF "public".belegt_seal_new_values(doc, e) IS NULL THEN
      RAISE EXCEPTION 'Das Dokument von % führt % nicht unter seinem Namen; die Zuordnung ist unklar', builder,
        coalesce((e ->> 'tabelle') || '.' || (e ->> 'feld'), e ->> 'tabelle') USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
END;
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_seal_new_fields_for(kind text, rel regclass, nr integer, builder text) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  vorher regprocedure;
  neu jsonb;
BEGIN
  IF NOT EXISTS (SELECT FROM "public".seal_formats f WHERE f.table_name = kind AND f.format = nr - 1) THEN
    RETURN '[]';
  END IF;
  vorher := (SELECT to_regprocedure(format('"public".%I(uuid)', f.builder)) FROM "public".seal_formats f WHERE f.table_name = kind AND f.format = nr - 1);
  IF vorher IS NULL THEN
    RAISE EXCEPTION 'Die Dokumentfunktion von Format % für % fehlt', nr - 1, kind USING ERRCODE = 'check_violation';
  END IF;
  -- Was sie liest, weiß der Katalog nur bei BEGIN ATOMIC; sonst gälte alles als neu gelesen
  IF (SELECT f.prosqlbody IS NULL FROM pg_catalog.pg_proc f WHERE f.oid = vorher) THEN
    RAISE EXCEPTION 'Die Dokumentfunktion von Format % für % ist nicht mit BEGIN ATOMIC angelegt', nr - 1, kind USING ERRCODE = 'check_violation';
  END IF;
  neu := "public".belegt_seal_new_fields(rel, vorher, to_regprocedure(format('"public".%I(uuid)', builder)));
  PERFORM "public".belegt_seal_new_fields_probe(kind, builder, neu);
  RETURN neu;
END;
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_seal_later_problems(kind text, nr integer, max_rows integer, seal_id bigint DEFAULT NULL)
RETURNS TABLE (art text, tabelle text, zeile text, seq bigint, befund text)
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT DISTINCT 'siegel'::text, kind, s.row_id::text, NULL::bigint, b.befund
    FROM "public".seals s
    JOIN "public".seal_formats l ON l.table_name = kind AND l.format > nr AND jsonb_array_length(l.new_fields) > 0
   CROSS JOIN LATERAL (SELECT CASE WHEN to_regprocedure(format('"public".%I(uuid)', l.builder)) IS NOT NULL
                                   THEN "public".belegt_seal_build(l.builder, s.row_id) END AS doc) z
   CROSS JOIN LATERAL jsonb_array_elements(l.new_fields) AS e(e)
   CROSS JOIN LATERAL (
     SELECT format('Zeile in %s eingefügt, die das Siegel nicht abdeckt', e.e ->> 'tabelle') AS befund
      WHERE e.e ? 'leer' AND CASE jsonb_typeof(z.doc -> (e.e ->> 'tabelle'))
              WHEN 'array' THEN jsonb_array_length(z.doc -> (e.e ->> 'tabelle')) > 0
              WHEN 'object' THEN z.doc -> (e.e ->> 'tabelle') <> '{}'::jsonb
              ELSE false END
     UNION ALL
     SELECT format('Spalte %s.%s geändert, die das Siegel nicht abdeckt', e.e ->> 'tabelle', e.e ->> 'feld')
      WHERE e.e ? 'feld' AND EXISTS (
        SELECT 1
          FROM jsonb_array_elements(CASE WHEN NOT e.e ? 'teil' THEN jsonb_build_array(z.doc)
                                         WHEN jsonb_typeof(z.doc -> (e.e ->> 'teil')) = 'array' THEN z.doc -> (e.e ->> 'teil')
                                         WHEN jsonb_typeof(z.doc -> (e.e ->> 'teil')) = 'object' THEN jsonb_build_array(z.doc -> (e.e ->> 'teil'))
                                         ELSE '[]'::jsonb END) AS x(x)
         WHERE nullif(x.x -> (e.e ->> 'feld'), 'null'::jsonb) IS NOT NULL
           AND x.x -> (e.e ->> 'feld') IS DISTINCT FROM e.e -> 'standard')
   ) b
   WHERE s.table_name = kind AND s.format = nr AND (seal_id IS NULL OR s.id = seal_id) AND z.doc IS NOT NULL
   ORDER BY 3, 5
   LIMIT max_rows
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_seal_format(kind text, builder text DEFAULT NULL, contents text[] DEFAULT NULL) RETURNS integer
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  rel regclass := (SELECT r.relation FROM "public".belegt_sealed_relations() r WHERE r.table_name = kind);
  nr integer := (SELECT coalesce(max(f.format), 0) + 1 FROM "public".seal_formats f WHERE f.table_name = kind);
  fn text := builder;
  paths jsonpath[] := coalesce(contents, '{}')::jsonpath[];
  sig regprocedure;
  neu jsonb;
BEGIN
  IF rel IS NULL THEN
    RAISE EXCEPTION 'Die Art % ist nicht versiegelt', kind USING ERRCODE = 'check_violation';
  END IF;
  IF fn IS NULL THEN
    IF contents IS NOT NULL THEN
      RAISE EXCEPTION 'Der Standard nennt seine Verweise selbst; contents gehört zu einer eigenen Dokumentfunktion' USING ERRCODE = 'check_violation';
    END IF;
    fn := "public".belegt_seal_builder_name(kind, nr);
    EXECUTE "public".belegt_seal_builder_sql(fn, rel);
    paths := "public".belegt_seal_paths(rel);
  ELSE
    sig := to_regprocedure(format('"public".%I(uuid)', fn));
    IF NOT starts_with(fn, 'belegt_') OR sig IS NULL
       OR NOT (SELECT f.prorettype = 'jsonb'::regtype AND f.prosqlbody IS NOT NULL FROM pg_proc f WHERE f.oid = sig) THEN
      RAISE EXCEPTION 'Die Dokumentfunktion % muss mit belegt_ beginnen, eine uuid nehmen, jsonb liefern und mit BEGIN ATOMIC angelegt sein', fn
        USING ERRCODE = 'check_violation';
    END IF;
    -- Ohne Pfade legte der Trigger keinen Inhalt mehr ab und vermisste keinen; wer keine mehr will, sagt es mit '{}'
    IF contents IS NULL AND EXISTS (SELECT FROM "public".seal_formats f WHERE f.table_name = kind AND f.format = nr - 1 AND cardinality(f.content_paths) > 0) THEN
      RAISE EXCEPTION 'Das Format davor nennt Verweise auf Inhalte: contents angeben, ohne Verweise als leere Liste' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  neu := "public".belegt_seal_new_fields_for(kind, rel, nr, fn);
  INSERT INTO "public".seal_formats (table_name, format, builder, content_paths, new_fields) VALUES (kind, nr, fn, paths, neu);
  RETURN nr;
END;
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_reject_locked() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RAISE EXCEPTION '% % ist festgeschrieben und kann nicht geändert werden', TG_TABLE_NAME, OLD.id USING ERRCODE = 'check_violation';
END;
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_seal_triggers(tbl regclass, kind text, locked_column text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  endungen text[] := ARRAY['_audit', '_no_truncate']
    || CASE WHEN locked_column IS NULL THEN ARRAY['_append_only', '_seal'] ELSE ARRAY['_locked', '_seal', '_seal_insert'] END;
BEGIN
  IF (SELECT count(DISTINCT (kind || e)::name) FROM unnest(endungen) AS e) < cardinality(endungen) THEN
    RAISE EXCEPTION 'Der Name % ist zu lang: Postgres kürzt die Namen zweier Trigger der Art auf denselben', kind USING ERRCODE = 'check_violation';
  END IF;
  IF locked_column IS NULL THEN
    EXECUTE format('CREATE OR REPLACE TRIGGER %I BEFORE UPDATE OR DELETE ON %s FOR EACH ROW EXECUTE FUNCTION "public".belegt_append_only()',
      kind || '_append_only', tbl);
    EXECUTE format('CREATE OR REPLACE TRIGGER %I AFTER INSERT ON %s FOR EACH ROW EXECUTE FUNCTION "public".belegt_seal(%L)', kind || '_seal', tbl, kind);
  ELSE
    EXECUTE format('CREATE OR REPLACE TRIGGER %I BEFORE UPDATE OR DELETE ON %s FOR EACH ROW WHEN (OLD.%I IS NOT NULL) EXECUTE FUNCTION "public".belegt_reject_locked()',
      kind || '_locked', tbl, locked_column);
    EXECUTE format('CREATE OR REPLACE TRIGGER %I AFTER UPDATE OF %I ON %s FOR EACH ROW WHEN (OLD.%I IS NULL AND NEW.%I IS NOT NULL) EXECUTE FUNCTION "public".belegt_seal(%L)',
      kind || '_seal', locked_column, tbl, locked_column, locked_column, kind);
    EXECUTE format('CREATE OR REPLACE TRIGGER %I AFTER INSERT ON %s FOR EACH ROW WHEN (NEW.%I IS NOT NULL) EXECUTE FUNCTION "public".belegt_seal(%L)',
      kind || '_seal_insert', tbl, locked_column, kind);
  END IF;
END;
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_seal_table(tbl regclass, locked_column text DEFAULT NULL, builder text DEFAULT NULL, contents text[] DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  name text := (SELECT relname FROM pg_class WHERE oid = tbl);
BEGIN
  IF EXISTS (SELECT 1 FROM "public".seal_formats f WHERE f.table_name = name) THEN
    RAISE EXCEPTION 'Die Art % ist schon angemeldet', name USING ERRCODE = 'check_violation';
  END IF;
  PERFORM "public".belegt_audit_table(tbl);
  PERFORM "public".belegt_seal_triggers(tbl, name, locked_column);
  PERFORM "public".belegt_seal_format(name, builder, contents);
END;
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_integrity_rows(abfrage text, zeilen text, max_rows integer)
RETURNS TABLE (art text, tabelle text, zeile text, seq bigint, befund text)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  sammeln text := format('SELECT coalesce(jsonb_agg(q), ''[]'') FROM (%s) q', abfrage);
  alle jsonb;
  einzeln jsonb;
  z record;
BEGIN
  BEGIN
    EXECUTE sammeln INTO alle USING max_rows, NULL::bigint;
  EXCEPTION WHEN OTHERS THEN
    alle := '[]';
    FOR z IN EXECUTE zeilen LOOP
      EXIT WHEN jsonb_array_length(alle) >= max_rows;
      BEGIN
        EXECUTE sammeln INTO einzeln USING max_rows, z.schluessel;
      EXCEPTION WHEN OTHERS THEN
        einzeln := jsonb_build_array(jsonb_build_object('art', z.art, 'tabelle', z.tabelle, 'zeile', z.zeile, 'seq', z.seq,
          'befund', z.befund || ': ' || SQLERRM));
      END;
      alle := alle || einzeln;
    END LOOP;
  END;
  RETURN QUERY SELECT * FROM jsonb_to_recordset(alle) AS x(art text, tabelle text, zeile text, seq bigint, befund text) LIMIT max_rows;
END;
$$
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "public".belegt_integrity_problems(max_rows integer DEFAULT 100)
RETURNS TABLE (art text, tabelle text, zeile text, seq bigint, befund text)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  k record;
  locked text;
BEGIN
  RETURN QUERY SELECT * FROM "public".belegt_integrity_rows($k$
  SELECT 'kette'::text AS art, 'audit_log'::text AS tabelle, a.id::text AS zeile, a.seq,
    CASE
      WHEN a.seq <> coalesce(v.seq, 0) + 1 THEN format('Lücke: auf Eintrag %s folgt %s', coalesce(v.seq, 0), a.seq)
      WHEN a.prev_hash IS DISTINCT FROM coalesce(v.row_hash, "public".belegt_audit_genesis()) THEN 'Verweis auf den Vorgänger passt nicht'
      ELSE 'Inhalt passt nicht zum Hash'
    END AS befund
    FROM "public".audit_log a
    LEFT JOIN LATERAL (SELECT b.seq, b.row_hash FROM "public".audit_log b WHERE b.seq < a.seq ORDER BY b.seq DESC LIMIT 1) v ON true
   WHERE ($2 IS NULL OR a.seq = $2)
     AND (a.seq <> coalesce(v.seq, 0) + 1
      OR a.prev_hash IS DISTINCT FROM coalesce(v.row_hash, "public".belegt_audit_genesis())
      OR a.row_hash IS DISTINCT FROM "public".belegt_audit_hash(a.prev_hash, a))
   ORDER BY a.seq
   LIMIT $1$k$,
    $k$SELECT a.seq AS schluessel, 'kette' AS art, 'audit_log' AS tabelle, a.id::text AS zeile, a.seq, 'Prüfung des Eintrags scheitert' AS befund
         FROM "public".audit_log a ORDER BY a.seq$k$, max_rows);

  -- Eine leere Kette hat den Kopf 0 mit dem Vorgänger des ersten Eintrags
  RETURN QUERY
  SELECT 'kopf'::text, 'audit_chain'::text, NULL::text, h.seq,
    CASE
      WHEN h.id IS NULL THEN 'Kopf der Kette fehlt'
      WHEN coalesce(last.seq, 0) IS DISTINCT FROM h.seq THEN format('Kopf steht bei %s, das Audit-Log endet bei %s', h.seq, coalesce(last.seq, 0))
      ELSE 'Kopf passt nicht zum letzten Eintrag'
    END
  FROM (SELECT 1) one
  LEFT JOIN "public".audit_chain h ON true
  LEFT JOIN LATERAL (SELECT a.seq, a.row_hash FROM "public".audit_log a ORDER BY a.seq DESC LIMIT 1) last ON true
  WHERE h.id IS NULL
     OR coalesce(last.seq, 0) IS DISTINCT FROM h.seq
     OR coalesce(last.row_hash, "public".belegt_audit_genesis()) IS DISTINCT FROM h.hash;

  -- Ein Format gilt nur so, wie es in der Kette steht; sonst ließe sich an den Triggern vorbei die Dokumentfunktion
  -- austauschen oder eine Art aus der Prüfung nehmen. Formate sind wenige; scheitert der Vergleich an einem (ein Pfad
  -- zu lang für den Stack), ist das ein Befund für alle.
  BEGIN
    RETURN QUERY
    SELECT 'siegel'::text, coalesce(f.table_name, a.new_value ->> 'table_name'), NULL::text, a.seq,
      CASE
        WHEN f.table_name IS NULL THEN 'Angemeldetes Format fehlt in seal_formats'
        WHEN a.id IS NULL THEN 'Format fehlt im Audit-Log'
        ELSE 'Format weicht vom Eintrag im Audit-Log ab'
      END
      FROM "public".seal_formats f
      FULL JOIN (SELECT * FROM "public".audit_log WHERE table_name = 'seal_formats' AND action = 'INSERT') a
        ON a.new_value ->> 'table_name' = f.table_name AND a.new_value ->> 'format' = f.format::text
     WHERE f.table_name IS NULL OR a.id IS NULL OR a.new_value ->> 'builder' IS DISTINCT FROM f.builder
        OR a.new_value -> 'content_paths' IS DISTINCT FROM to_jsonb(f.content_paths)
        OR coalesce(a.new_value -> 'new_fields', '[]') IS DISTINCT FROM f.new_fields
     ORDER BY 2, 4
     LIMIT max_rows;
  EXCEPTION WHEN OTHERS THEN
    RETURN QUERY SELECT 'siegel'::text, 'seal_formats'::text, NULL::text, NULL::bigint, 'Prüfung der Formate scheitert: ' || SQLERRM;
  END;

  RETURN QUERY
  SELECT 'siegel'::text, s.table_name, s.row_id::text, NULL::bigint, 'Format des Siegels ist nicht angemeldet'::text
    FROM "public".seals s
   WHERE NOT EXISTS (SELECT 1 FROM "public".seal_formats f WHERE f.table_name = s.table_name AND f.format = s.format)
   ORDER BY s.id
   LIMIT max_rows;

  FOR k IN
    SELECT f.table_name AS kind, f.format AS nr, f.builder, r.relation, r.locked_column,
           f.format = max(f.format) OVER (PARTITION BY f.table_name) AS newest
      FROM "public".seal_formats f
      LEFT JOIN "public".belegt_sealed_relations() r ON r.table_name = f.table_name
     ORDER BY f.table_name, f.format
  LOOP
    -- seal_formats nimmt nur Funktionen mit Präfix; eine andere kam an der Einschränkung vorbei hinein
    IF NOT starts_with(k.builder, 'belegt_') THEN
      RETURN QUERY SELECT 'siegel'::text, k.kind::text, NULL::text, NULL::bigint, format('Dokumentfunktion %s trägt nicht das Präfix belegt_', k.builder);
    END IF;
    IF k.relation IS NULL THEN
      IF k.newest THEN
        RETURN QUERY SELECT 'siegel'::text, k.kind::text, NULL::text, NULL::bigint, 'Siegel-Trigger der Art fehlt'::text;
      END IF;
      CONTINUE;
    END IF;
    IF to_regprocedure(format('"public".%I(uuid)', k.builder)) IS NULL THEN
      RETURN QUERY SELECT 'siegel'::text, k.kind::text, NULL::text, NULL::bigint, format('Dokumentfunktion %s fehlt', k.builder);
      CONTINUE;
    END IF;
    -- Die Anmeldung verlangt BEGIN ATOMIC; wer die Funktion danach mit dem Rumpf als Text neu anlegt, löst sie von ihren
    -- Spalten: Sie folgte keinem Umbenennen mehr, und die nächste Schemaänderung bräche die Prüfung ab.
    IF (SELECT f.prosqlbody IS NULL FROM pg_proc f WHERE f.oid = to_regprocedure(format('"public".%I(uuid)', k.builder))) THEN
      RETURN QUERY SELECT 'siegel'::text, k.kind::text, NULL::text, NULL::bigint,
        format('Dokumentfunktion %s ist nicht mit BEGIN ATOMIC angelegt', k.builder);
    END IF;
    locked := CASE WHEN k.locked_column IS NULL THEN 'true' ELSE format('t.%I IS NOT NULL', k.locked_column) END;
    -- Scheitert die Dokumentfunktion an einer Zeile, ist das ihr einziger Befund. Die Pfade des Formats liest die Abfrage
    -- selbst: Als Text eingesetzt, bräche ein Pfad, der zu lang für den Stack ist, die Prüfung schon hier ab.
    RETURN QUERY SELECT * FROM "public".belegt_integrity_rows(format($q$
      SELECT x.art, %1$L::text AS tabelle, s.row_id::text AS zeile, NULL::bigint AS seq, x.befund
        FROM "public".seals s
       CROSS JOIN (SELECT f.content_paths AS paths FROM "public".seal_formats f WHERE f.table_name = %1$L AND f.format = %5$s) fp
        LEFT JOIN "public".seal_documents d ON d.seal_id = s.id
        LEFT JOIN %2$s t ON t.id = s.row_id
       CROSS JOIN LATERAL (SELECT t.id IS NOT NULL AS da, t.id IS NOT NULL AND (%3$s) AS fest) z
       CROSS JOIN LATERAL (
         SELECT 'siegel'::text AS art, 'Versiegelter Datensatz fehlt'::text AS befund WHERE NOT z.da
         UNION ALL
         SELECT 'siegel', 'Festschreibung aufgehoben' WHERE z.da AND NOT z.fest
         UNION ALL
         SELECT 'siegel', 'Dokument zum Siegel fehlt' WHERE z.fest AND d.seal_id IS NULL
         UNION ALL
         SELECT 'siegel', 'Inhalt passt nicht zum Siegel' WHERE z.fest AND d.seal_id IS NOT NULL
            AND encode(sha256(convert_to(%6$s, 'UTF8')), 'hex') IS DISTINCT FROM s.digest
         UNION ALL
         SELECT 'siegel', 'Inhalt zum Dokument fehlt' WHERE z.fest AND d.seal_id IS NOT NULL
            AND EXISTS (SELECT 1 FROM "public".belegt_seal_refs(d.body, fp.paths) r WHERE NOT EXISTS (SELECT 1 FROM "public".seal_contents c WHERE c.sha256 = r))
         UNION ALL
         SELECT 'abgleich', 'Tabellen weichen vom Dokument ab' WHERE z.fest AND d.seal_id IS NOT NULL
            AND NOT "public".belegt_seal_matches(d.body, "public".belegt_seal_build(%4$L, s.row_id), %5$s)
       ) x
       WHERE s.table_name = %1$L AND s.format = %5$s AND ($2 IS NULL OR s.id = $2)
       ORDER BY s.id, x.art DESC, x.befund
       LIMIT $1
    $q$, k.kind, k.relation, locked, k.builder, k.nr, CASE WHEN k.nr = 0 THEN '"public".belegt_seal_hashed(d.body, fp.paths)' ELSE 'd.body' END),
      format($q$SELECT s.id AS schluessel, 'siegel' AS art, %1$L AS tabelle, s.row_id::text AS zeile, NULL::bigint AS seq,
                       'Prüfung der Zeile scheitert' AS befund
                  FROM "public".seals s WHERE s.table_name = %1$L AND s.format = %2$s ORDER BY s.id$q$, k.kind, k.nr),
      max_rows);
    -- Was erst ein späteres Format liest, bleibt an den Zeilen dieses Formats leer (spaetere.ts)
    IF NOT k.newest THEN
      -- Scheitert die Dokumentfunktion des späteren Formats an einer Zeile, ist das deren Befund, nicht das Ende der Prüfung
      RETURN QUERY SELECT * FROM "public".belegt_integrity_rows(
        format('SELECT * FROM "public".belegt_seal_later_problems(%L, %s, $1, $2)', k.kind, k.nr),
        format($q$SELECT s.id AS schluessel, 'siegel' AS art, %1$L AS tabelle, s.row_id::text AS zeile, NULL::bigint AS seq,
                         'Prüfung späterer Felder scheitert' AS befund
                    FROM "public".seals s WHERE s.table_name = %1$L AND s.format = %2$s ORDER BY s.id$q$, k.kind, k.nr),
        max_rows);
      CONTINUE;
    END IF;
    RETURN QUERY EXECUTE format($q$
      SELECT 'siegel'::text, %1$L::text, t.id::text, NULL::bigint, 'Festgeschrieben, aber ohne Siegel'::text
        FROM %2$s t
       WHERE %3$s
         AND NOT EXISTS (SELECT 1 FROM "public".seals s WHERE s.table_name = %1$L AND s.row_id = t.id)
       ORDER BY t.id
       LIMIT $1
    $q$, k.kind, k.relation, locked) USING max_rows;
    -- Die Sperre hält die ganze Zeile fest, also gehört jede Spalte der Tabelle ins Dokument; eine neue steht dort erst
    -- mit einem neuen Format (<präfix>_seal_format). Welche Spalten die Funktion liest, weiß der Katalog (pg_depend),
    -- weil sie mit BEGIN ATOMIC angelegt ist; die Zeile als Ganzes (to_jsonb(t)) zählt nicht, ihre Feldnamen folgten
    -- dem Umbenennen. Ob eine gelesene Spalte auch im Ergebnis steht, weiß der Katalog nicht.
    RETURN QUERY
    SELECT 'siegel'::text, k.kind::text, NULL::text, NULL::bigint, format('Spalte %s steht nicht im Dokument', a.attname)
      FROM pg_attribute a
     WHERE a.attrelid = k.relation AND a.attnum > 0 AND NOT a.attisdropped
       AND NOT EXISTS (
         SELECT 1 FROM pg_depend d
          WHERE d.classid = 'pg_proc'::regclass AND d.objid = to_regprocedure(format('"public".%I(uuid)', k.builder))
            AND d.refclassid = 'pg_class'::regclass AND d.refobjid = k.relation AND d.refobjsubid = a.attnum)
     ORDER BY a.attnum;
  END LOOP;

  -- Jedes Siegel aus der Kette gibt es noch: Wer eine festgeschriebene Zeile samt Siegel an den Triggern vorbei löscht,
  -- hinterlässt keine Zeile, von der die Prüfungen oben ausgehen. Der Eintrag des Siegels im Audit-Log bleibt, seals ist
  -- nur anhängbar; ihn zu löschen reißt eine Lücke in die Kette.
  RETURN QUERY
  SELECT 'siegel'::text, a.new_value ->> 'table_name', a.new_value ->> 'row_id', a.seq, 'Siegel fehlt, steht aber im Audit-Log'::text
    FROM "public".audit_log a
   WHERE a.table_name = 'seals' AND a.action = 'INSERT'
     AND NOT EXISTS (SELECT 1 FROM "public".seals s WHERE s.id::text = a.row_id)
   ORDER BY a.seq
   LIMIT max_rows;

  -- Ein Siegel gilt nur so, wie es in der Kette steht. Einträge aus der Zeit vor den Dokumenten nennen kein Format: Format 0.
  RETURN QUERY SELECT * FROM "public".belegt_integrity_rows($q$
  SELECT 'siegel'::text AS art, s.table_name AS tabelle, s.row_id::text AS zeile, a.seq,
    CASE WHEN a.id IS NULL THEN 'Siegel fehlt im Audit-Log' ELSE 'Siegel weicht vom Eintrag im Audit-Log ab' END AS befund
    FROM "public".seals s
    LEFT JOIN "public".audit_log a ON a.table_name = 'seals' AND a.row_id = s.id::text AND a.action = 'INSERT'
   WHERE ($2 IS NULL OR s.id = $2)
     AND (a.id IS NULL
      OR a.new_value ->> 'digest' IS DISTINCT FROM s.digest
      OR coalesce(a.new_value ->> 'format', '0') IS DISTINCT FROM s.format::text
      -- seals.columns gibt es nur nach einer Umstellung (umstellung.ts); dort gilt die Spaltenliste eines alten Siegels weiter
      OR a.new_value -> 'columns' IS DISTINCT FROM to_jsonb(s) -> 'columns'
      OR a.new_value ->> 'row_id' IS DISTINCT FROM s.row_id::text
      OR a.new_value ->> 'table_name' IS DISTINCT FROM s.table_name)
   ORDER BY s.id
   LIMIT $1$q$,
    $q$SELECT s.id AS schluessel, 'siegel' AS art, s.table_name AS tabelle, s.row_id::text AS zeile, NULL::bigint AS seq,
              'Prüfung des Siegels gegen das Audit-Log scheitert' AS befund
         FROM "public".seals s ORDER BY s.id$q$, max_rows);
END;
$$
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION "public".belegt_audit(), "public".belegt_audit_chain_head(), "public".belegt_seal() FROM PUBLIC
--> statement-breakpoint
DO $$
DECLARE
  st "public".sealed_tables;
  rel regclass;
  fn text;
  feld text;
  n bigint;
  anzahl bigint := 0;
BEGIN
  SELECT b.tabelle INTO fn FROM pg_temp.belegt_migration_befunde b
   WHERE b.befund IN ('Angemeldete Tabelle fehlt in sealed_tables', 'Anmeldung fehlt im Audit-Log', 'Anmeldung weicht vom Eintrag im Audit-Log ab') ORDER BY b.tabelle LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Die Anmeldung der versiegelten Tabelle % passt nicht zum Audit-Log; das ist vor der Umstellung zu klären', fn
      USING ERRCODE = 'check_violation';
  END IF;
  FOR st IN SELECT * FROM "public".sealed_tables ORDER BY table_name LOOP
    SELECT g.tgrelid::regclass INTO rel FROM pg_trigger g
     WHERE g.tgfoid = to_regproc('"public".belegt_seal') AND NOT g.tgisinternal AND g.tgname = (st.table_name || '_seal')::name;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Zur versiegelten Tabelle % fehlt der Siegel-Trigger', st.table_name USING ERRCODE = 'check_violation';
    END IF;
    PERFORM "public".belegt_seal_triggers(rel, st.table_name, st.locked_column);
    fn := "public".belegt_seal_builder_name(st.table_name, 0);
    EXECUTE "public".belegt_seal_builder_sql(fn, rel, st.table_name);
    INSERT INTO "public".seal_formats (table_name, format, builder, content_paths) VALUES (st.table_name, 0, fn, "public".belegt_seal_paths(rel, st.table_name));
    FOR feld IN SELECT a.attname FROM pg_attribute a
                 WHERE a.attrelid = rel AND a.attnum > 0 AND NOT a.attisdropped AND a.atttypid = 'bytea'::regtype LOOP
      EXECUTE format($q$
        INSERT INTO "public".seal_contents (content)
        SELECT t.%1$I FROM %2$s t JOIN "public".seals s ON s.row_id = t.id AND s.table_name = %3$L
         WHERE t.%1$I IS NOT NULL AND s.columns -> %3$L ? %4$L
        ON CONFLICT DO NOTHING
      $q$, feld, rel, st.table_name, feld);
    END LOOP;
    INSERT INTO "public".seal_documents (seal_id, body)
    SELECT s.id, CASE WHEN b.doc IS NULL THEN '{}'
                      ELSE jsonb_build_object(st.table_name, "public".belegt_pick(b.doc -> st.table_name, s.columns -> st.table_name))::text END
      FROM "public".seals s
     CROSS JOIN LATERAL (SELECT "public".belegt_seal_build(fn, s.row_id) AS doc) b
     WHERE s.table_name = st.table_name;
    GET DIAGNOSTICS n = ROW_COUNT;
    anzahl := anzahl + n;
    PERFORM "public".belegt_seal_format(st.table_name);
  END LOOP;
  INSERT INTO "public".audit_log (actor, table_name, row_id, action, old_value, new_value)
  VALUES (nullif(current_setting('belegt.actor', true), ''), 'seal_documents', NULL, 'INSERT', NULL,
    jsonb_build_object('anzahl', anzahl, 'hinweis', format('Siegel vom Schema gelöst: Zu %s Siegeln aus der Zeit davor liegt jetzt der Text, über den ihr Hash ging, als Format 0. Kein Siegel wurde neu ausgestellt. Passt ein Text nicht zu seinem Siegel, war das Siegel schon vorher gebrochen; der Text ist dann der Stand bei der Umstellung.', anzahl)));
END;
$$
--> statement-breakpoint
DROP TABLE "public".sealed_tables
--> statement-breakpoint
SELECT "public".belegt_migration_check()
