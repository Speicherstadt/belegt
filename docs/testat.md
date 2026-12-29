---
title: "Unterlagen für ein Testat (IDW PS 880)"
description: >-
  Welche GoBD-Anforderungen Belegt wie erfüllt, wo das steht und welcher Test es zeigt: die Unterlagen für ein Testat nach IDW PS 880.
---

# Unterlagen für ein Testat

Ein Testat zu Belegt erteilt ein Wirtschaftsprüfer, etwa nach IDW PS 880 (Prüfung von Softwareprodukten). Belegt hat
keins. Diese Seite sammelt, was eine solche Prüfung braucht: welche Anforderung der GoBD Belegt wie erfüllt, wo das
steht und welcher Test es zeigt.

Ein Testat sagt nur, dass die Software ordnungsmäßiges Arbeiten ermöglicht; ob der Betrieb ordnungsmäßig arbeitet, hängt
auch an seinen eigenen Abläufen.

## Anforderungen und Nachweise

| Anforderung (GoBD) | Umsetzung in Belegt | Nachweis |
| --- | --- | --- |
| Unveränderbarkeit | Dokumente, Einordnungen, Mails, Zustellungen, Anhänge, Löschnachweise und Zeitstempel sind ab dem Einfügen versiegelt; Ändern, Löschen und `TRUNCATE` lehnt PostgreSQL per Trigger ab (`drizzle/0000_gobd_kern.sql` aus dem Paket `@speicherstadt/gobd-kern`). Vom Text einer Mail ist die Prüfsumme versiegelt, damit er mit der Löschung verschwinden kann (`drizzle/0075_mail_texts.sql`). Originale liegen unter ihrem SHA-256, mit S3 zusätzlich mit Object Lock (COMPLIANCE) bis Fristende. | `server/documents/documents.test.ts`, `server/classification/classification.test.ts`, `server/deletion/deletion.test.ts`, `server/mail/mail-text-attack.test.ts`, `server/mail/mail-text-deletion.test.ts`, `server/storage/s3.test.ts`, `server/timestamps/timestamps.test.ts` |
| Nachvollziehbarkeit | Jede Änderung an protokollierten Tabellen steht im Audit-Log mit Akteur und Zeit; die Einträge sind eine Hash-Kette. Eine neue Einordnung ersetzt die alte nicht. Die Prüfung rechnet Kette, Kopf und Siegel nach. | `server/documents/documents.test.ts` (Prüfung findet Änderungen an den Triggern vorbei), `server/auth.test.ts`, `server/access/tokens.test.ts` (Akteure) |
| Nachweis eines Stands zu einem Zeitpunkt | Täglicher Zeitstempel nach RFC 3161 über den Kopf der Kette, unabhängig prüfbar mit `openssl ts -verify`. | `server/timestamps/rfc3161.test.ts`, `server/timestamps/timestamps.test.ts` (gegen OpenSSL als Zeitstempeldienst) |
| Vollständigkeit | Mails kommen über SMTP-Journal, IMAP, JMAP, Microsoft 365, Google, MBOX, EML und PST unverändert ins Archiv; doppelte erkennt Belegt am Hash; zu Mails aus dem Journal hält es die Empfänger des Umschlags fest, auch BCC; Abrufe sind nur lesend und merken sich ihren Stand. Eine Aktion im Postfach (markieren, verschieben, löschen) läuft erst nach geprüfter Archivierung, Löschen nur bestätigt und nach einer Wartezeit; jede steht in einem Protokoll, das nur anwächst. | `server/mail/smtp.test.ts`, `server/mail/deliveries.test.ts`, `server/mail/journal-report-import.test.ts`, `server/mail/journal-report-failures.test.ts`, `server/mail/polling.test.ts`, `server/mail/jmap.test.ts`, `server/mail/oauth.test.ts`, `server/mail/mail-import.test.ts`, `server/mail/unreadable-mail.test.ts`, `server/mail/pst.test.ts`, `server/mail/actions.test.ts`, `server/mail/actions-deletion.test.ts`, `server/mail/actions-jmap.test.ts`, `e2e/postfachaktion.spec.ts` |
| Ordnung, Auffindbarkeit | Einordnung nach Art, Volltextsuche über Dateiname, Einordnung, Mail, PDF-Text, Texterkennung und E-Rechnung. | `server/documents/list-search.test.ts`, `server/content/content.test.ts`, `server/content/ocr.test.ts`, `e2e/dokumente.spec.ts` |
| Aufbewahrungsfristen | Fristen nach § 147 Abs. 3 und 4 AO und Art. 97 § 19a EGAO; Löschen erst nach Fristende, nicht unter einer Sperre, mit einer zweiten Person; die Datenbank prüft diese Regeln selbst. | `shared/retention.test.ts`, `server/deletion/deletion.test.ts`, `e2e/loeschung.spec.ts` |
| Datenzugriff (Z1, Z3) | Prüferzugang mit Zeitraum, nur lesend; Datenträger als ZIP mit `index.xml` nach dem Beschreibungsstandard, Prüfwert und Prüfsummen. | `server/access/auditor-permissions.test.ts`, `server/export/z3.test.ts`, `e2e/export.spec.ts`, `e2e/zugaenge.spec.ts` |
| Zugriffsschutz | Konten nur per Einladung, Rollen Inhaber, Steuerberatung, Prüfer; API-Tokens mit festen Rechten; Anmeldung über einen Anbieter nur für verbundene Konten; Geheimnisse verschlüsselt (AES-256-GCM). | `server/auth.test.ts`, `server/access/tokens.test.ts`, `server/oidc.test.ts`, `server/crypto.test.ts`, `server/mcp/mcp.test.ts` |
| Verfahrensdokumentation | Aus Code, Datenbank und den Angaben des Betriebs erzeugt; nennt fehlende Angaben. | `server/procedure-documentation/procedure-documentation.test.ts`, `e2e/verfahrensdoku.spec.ts` |
| Vorschläge statt Automatik | Regeln, E-Rechnung und Sprachmodell schlagen nur vor; eingeordnet wird erst, was ein Mensch bestätigt. | `server/ai/ai.test.ts`, `e2e/einordnung.spec.ts`, `e2e/erechnung.spec.ts` |

Die Tests laufen gegen eine echte PostgreSQL-Datenbank, die Oberflächentests mit Playwright und axe gegen einen echten
Server ([Entwicklung](entwicklung.md)). Die CI führt bei jeder Änderung alle aus, dazu `bun audit` und einen Bau
und Start des Containers. Jeden Funktionsbereich hat nach dem Einbau ein unabhängiges Review geprüft; jeder Fund kam mit einem
roten Test und blieb als Test erhalten.

## Was der Betrieb beiträgt

- Verfahrensdokumentation vollständig ausfüllen und aktuell halten (alle Angaben zum Betrieb).
- Datenbank, Dateien oder Bucket und `.env` sichern und die Wiederherstellung prüfen, danach „Prüfung“ mit Dateien.
- Zugänge pflegen: Einladungen nur an die richtigen Personen, ausgeschiedene Zugänge und Tokens widerrufen.
- Dokumente zeitnah einordnen und Sperren bei Außenprüfungen oder Rechtsstreit anlegen.
- Den Server aktuell halten (Updates von Belegt, Betriebssystem, PostgreSQL) und den Zugang von außen schützen.
- Für Zeitstempel einen Dienst wählen, dem der Betrieb vertraut, und dessen Zertifikat aufbewahren.
