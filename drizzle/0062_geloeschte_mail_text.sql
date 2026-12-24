-- Volltext wie in 0040, aber ohne den Text einer Mail, deren Löschung bestätigt ist. Die versiegelte Zeile in mails
-- bleibt; belegt_inhalt_loeschen (0052) ruft diese Funktion nach der Bestätigung auf.
CREATE OR REPLACE FUNCTION belegt_suchtext(did uuid) RETURNS void
LANGUAGE sql AS $$
  INSERT INTO suchtexte (dokument_id, text)
  SELECT d.id, concat_ws(' ', d.dateiname, e.titel, e.korrespondent, m.von, m.betreff,
                         CASE WHEN l.dokument_id IS NULL THEN m.text END, pm.von, pm.betreff,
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
-- Schon gelöschte Mails: ihren Text aus der Suche nehmen
SELECT belegt_suchtext(l.dokument_id) FROM loeschungen l JOIN mails m ON m.dokument_id = l.dokument_id
 WHERE l.bestaetigt_am IS NOT NULL;
