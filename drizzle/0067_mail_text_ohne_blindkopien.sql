-- Der Text einer Mail ohne die Blindkopien einer Mail, die direkt darin weitergeleitet ist; die versiegelte Zeile in mails
-- bleibt. Rechnet wie withoutForwardedBcc (server/mail/mail-head.ts), ein Test vergleicht beide: Zwischen zwei Linien
-- stehen nur Felder und ihre Fortsetzungen, davon fällt Bcc weg. Zeilenweise, damit auch ein langer Text schnell geht.
CREATE FUNCTION belegt_mail_text(t text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN t IS NULL OR t !~ '(^|\n)Bcc:' THEN t ELSE (
    WITH zeilen AS (
      SELECT n, z, z ~ '^-{10,}\r?$' AS linie, z ~ '^(?:(?:From|Subject|Date|To|Cc|Bcc):| )' AS kopf
        FROM unnest(string_to_array(t, E'\n')) WITH ORDINALITY AS u(z, n)
    ), gruppen AS (
      SELECT *, count(*) FILTER (WHERE NOT kopf) OVER w AS block, count(*) FILTER (WHERE z NOT LIKE ' %') OVER w AS feld
        FROM zeilen WINDOW w AS (ORDER BY n)
    ), bloecke AS (
      SELECT block, linie AND lead(linie, 1, false) OVER (ORDER BY block) AS ganz FROM gruppen WHERE NOT kopf
    ), felder AS (
      SELECT g.n, g.z, coalesce(b.ganz, false) AND first_value(g.z) OVER (PARTITION BY g.feld ORDER BY g.n) LIKE 'Bcc:%' AS weg
        FROM gruppen g LEFT JOIN bloecke b USING (block)
    )
    SELECT coalesce(string_agg(z, E'\n' ORDER BY n) FILTER (WHERE NOT weg), '') FROM felder) END
$$;--> statement-breakpoint
-- Volltext wie in 0062, mit diesem Text
CREATE OR REPLACE FUNCTION belegt_suchtext(did uuid) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO suchtexte (dokument_id, text)
  SELECT d.id, concat_ws(' ', d.dateiname, e.titel, e.korrespondent, m.von, m.betreff,
                         CASE WHEN l.dokument_id IS NULL THEN belegt_mail_text(m.text) END, pm.von, pm.betreff,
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
    LEFT JOIN loeschungen l ON l.dokument_id = d.id AND l.bestaetigt_am IS NOT NULL
   WHERE d.id = did
  ON CONFLICT (dokument_id) DO UPDATE SET text = excluded.text
$$;--> statement-breakpoint
SELECT belegt_suchtext(m.dokument_id) FROM mails m WHERE m.text IS DISTINCT FROM belegt_mail_text(m.text);
