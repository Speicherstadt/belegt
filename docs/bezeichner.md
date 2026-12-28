---
title: "Bezeichner im Code und was sie bedeuten"
description: >-
  Welche englischen Namen Belegt im Code für seine Fachbegriffe nutzt: Siegel, Sperre, Art, Frist, Einordnung,
  Korrespondent und mehr, mit den wenigen Ausnahmen.
---

# Bezeichner im Code

Bezeichner, Dateien und Ordner im Code sind englisch; mehrere Wörter in Dateinamen trennt ein Bindestrich
(`archive-view.ts`), React-Komponenten behalten ihren Namen in PascalCase. Tabellen, Spalten, String-Werte
(etwa `"buecher"` oder `"inhaber"`), Kommentare und die Schlüssel der Texte (Paraglide) bleiben deutsch: Sie stehen in der
Datenbank, in der Schnittstelle und in gespeicherten Ansichten.

Die Oberfläche ist schon englisch (`messages/en.json`); wo sie ein Wort hat, nimmt der Code dasselbe. Jeden Begriff legt
diese Seite einmal fest. Umgestellt sind bisher `shared/` und ein Teil von `server/`; der Rest von `server/`, `src/` und
`e2e/` folgt in eigenen Pull Requests ([#89](https://github.com/Speicherstadt/belegt/issues/89)); Namen, die der Code
noch nicht hat, gelten für diese.

## Begriffe

| Begriff | Im Code | Anmerkung |
| --- | --- | --- |
| Ähnliche Dokumente | `similar` | `similarDocuments`; Oberfläche: „Similar documents“. |
| Ableitung, abgeleitetes Dokument | `derivation` | `Derivation`, `deriveDocuments`; Oberfläche: „Derivations“. |
| Akteur | `actor` | Wer eine Änderung auslöst; steht im Audit-Log. |
| Art | `kind` | Nur mit Zusatz, damit klar ist, wovon: `RetentionKind` (Aufbewahrungsart), `DateKind` (Datumsart). |
| Ansicht (gespeichert) | `view` | `ArchiveView`; Ansichten zählt die Oberfläche als „Saved views“. |
| App-Umgebung | `AppEnvironment` | Abhängigkeiten und Optionen des HTTP-Servers. Namen in HTTP- und Better-Auth-Verträgen bleiben bestehen. |
| Archiv, Ablage | `archive` | „Ablage“ ist das Alltagswort, die Oberfläche sagt „Archive“. |
| Auslöser (Workflow) | `trigger` | `WorkflowTrigger`. |
| Bedingung | `condition` | `Condition` (Regel), `WorkflowConditions` (Workflow). |
| Betrag | `amount` | Immer ganze Cent: `parseAmount`, `formatAmount`. |
| Betrieb | `operations`, `company` | `operations` für die Sicherung (`server/operations/backup.ts`), `company` für die Angaben zum Betrieb (`CompanySettings`). |
| Dateityp | `mimeType` | Bezeichnet das Dateiformat, etwa `application/pdf`. `detectMimeType` erkennt es aus dem Inhalt. Die Oberfläche sagt „File type“; der Code sagt `mimeType` wie das Datenbankfeld `mime_type`. Die Workflow-Bedingung heißt in API und JSON weiter `mimeTyp`. |
| Datenbankzugriff | `DatabaseAccess` | `readDatabaseAccess`, `databaseAccessWarning`, `grantAppPermissions`. Spaltennamen und SQL-Aliase sowie die Antwortschlüssel von `/api/betrieb` bleiben erhalten. |
| Dokument aufnehmen | `ingestDocument` | `ingestDocumentOnce` prüft auch auf ein vorhandenes Original. |
| Dokumenttyp | `documentType` | Oberfläche: „Document type“. |
| Drizzle-Tabellenbindung | `Table` | `documentTypesTable`, `mailboxActionsTable`, `documentsTable`, `classificationsTable`. Die Endung tragen die umbenannten Bindungen; schon englische (etwa `tags`, `webhooks`, `returnedMails`) und die Namen, die Better Auth verlangt (`user`, `session` …), behalten ihre Schreibweise. SQL-Tabellen und -Spalten behalten ihre Namen. Schlüssel von Drizzle-Zeilen, die direkt in HTTP-Antworten oder JSON-Daten stehen, behalten ihre bisherige Schreibweise. |
| Eigenes Feld | `field` | `FieldType`, `FieldValue`; Oberfläche: „Custom fields“. |
| Eingabe (einer Anfrage) | `Input` | Als Endung des Schemas: `NoteInput`, `SettingsInput`. |
| Eingang | `inbox` | |
| Einladung | `invitation` | `createInvitation`, `redeemInvitation`, `withdrawInvitation`. Die Header `x-belegt-einladung` und `x-belegt-einrichtungscode` bleiben. |
| Einordnung | `classification` | Einordnen: `classify`. |
| Einstellungen | `settings` | `loadSettings`, `saveSettings`. |
| Export | `export` | `exportSelectedDocuments` für die Auswahl und `exportZ3` für den Z3-Export. Dateinamen und Spalten im Export bleiben mit bestehenden Exporten kompatibel. |
| Farbe | `color` | `COLORS`; die Namen der Farben (`"grau"`, `"rot"`) bleiben, sie stehen in der Datenbank. |
| Firmenpostfach, Firmenzugang | `companyMailbox`, `companyAccess` | Alle Postfächer einer Firma mit einem Zugang, je Anbieter (`CompanyProvider`: `microsoft`, `google`); Oberfläche: „Company access“. |
| Frist | `retention` | Die Zeitspanne: `RetentionPeriod`. Oberfläche: „Retention“. |
| Fristende | `retentionEnd` | Oberfläche: „End of retention“. |
| Frist-Vorlage | `retentionTemplate` | Datei `retention-template.ts`. |
| Gesetzliche Frist | `statutory` | `statutoryYears`; Löschen erst danach: `isDeletable`. |
| Gruppe (Liste) | `ListGroup` | Die Gruppen der Archivliste, `LIST_GROUPS`. |
| Hash-Kette | `hashChain` | Oberfläche: „Hash chain“. |
| Kachel (Startseite) | `tile` | `listTiles`, `setTiles`; Oberfläche: „tile“. |
| Inhalt (aus einer Datei) | `content` | Auslesen: `readContent`; offene Dateien verarbeitet `extractPendingContent`. |
| Journalbericht (Exchange) | `journalReport` | `readJournalReport`; die Mail darin heißt `contained`. Oberfläche: „journal report“. |
| KI, Sprachmodell | `ai` | `askAi`, `AiConfig`. Die Oberfläche sagt „language model“; der Code sagt kurz `ai`, wie schon `AiSuggestion` in `shared/api`. |
| Korrespondent | `correspondent` | Oberfläche: „Correspondent“. |
| Kürzel (im Suchfeld) | `shortcut` | `von:`, `from:` und die übrigen: `parseMailSearch`. |
| Merkmale | `attributes` | `MailAttributes`, `DocumentAttributes`: was eine Bedingung prüft. |
| Notiz | `note` | `createNote`, `withdrawNote` (zurückziehen); Oberfläche: „Note“. |
| Ordnung | `organization` | Tags, Dokumenttypen, Korrespondenten und Felder; Oberfläche: „Tags und Felder“, „Tags and fields“. |
| Postfach | `mailbox` | Oberfläche: „Mailbox“. |
| Postfachaktion | `mailboxAction` | `queueMailboxAction`, `runMailboxActions`; die gespeicherten Aktionen und Statuswerte bleiben erhalten. |
| Recht | `permission` | Oberfläche: „Permission“. |
| Regel (Vorschlag beim Einordnen) | `rule` | `Rule`; der Vorschlag heißt `Suggestion`, vorschlagen `suggest`. |
| Rolle | `role` | `owner` (Inhaber), `taxAdvisor` (Steuerberatung), `auditor` (Prüfer), `employee` (Mitarbeiter) für Variablen und Funktionen; die Werte (`"inhaber"`, `"pruefer"` …) bleiben. |
| Seitenbearbeitung | `page-editing` | `PageOperation`, `editPages`, Ordner `page-editing/`. Operationswerte wie `"drehen"`, JSON-Felder wie `drehungen` und der Auftrag und die Rückmeldung des Hilfsprozesses bleiben kompatibel. |
| Seitengröße (je Seite) | `pageSize` | `DEFAULT_PAGE_SIZE`, `PAGE_SIZE_OPTIONS`. |
| Schlüssel (Verschlüsselung) | `encryptionKey` | `parseEncryptionKey`. Der bestehende Name der Umgebungsvariable `BELEGT_SCHLUESSEL` bleibt erhalten. |
| Sicht auf Dokumente | `documentVisibility` | `documentVisibilityFor`; umfasst den Sichtbereich eines Mitarbeiters oder den Zeitraum eines Prüfers. |
| Sichtbereich | `scope` | Was ein Mitarbeiter sieht; die Oberfläche sagt im Text „scope“. |
| eigene Mails | `ownMail` | Mails mit einer Mailadresse aus dem Sichtbereich als Absender, „An“ oder „Cc“. |
| Siegel | `seal` | Oberfläche: „Seal“. |
| Sortierung | `SortOrder` | `SORT_ORDERS`. |
| Sperre | `hold` | Ein gesperrtes Dokument: `held`. Oberfläche: „Hold“. |
| Startseite | `start` | Oberfläche: „Start“. `startCounts` und `startRoutes`. |
| Steuerpflichtiger | `taxpayer` | `Taxpayer`. |
| Verlängerung (der Aufbewahrung) | `extension` | `RetentionExtension`, `extendRetention`; bis wann ein Dokument damit bleibt: `keptUntil`. Oberfläche: „Extended retention“. |
| Umschlag (SMTP) | `envelope` | Absender und Empfänger aus `MAIL FROM` und `RCPT TO`: `Envelope`. |
| Verfahrensdokumentation | `procedureDocumentation` | Oberfläche: „Procedure documentation“. |
| Versionsprüfung (Hinweis auf neue Versionen) | `versionCheck` | `loadVersionCheck`, `checkForUpdate`. |
| Vorschau (Office-Dokument als PDF) | `preview` | `generatePreviews`, `getPreview`; die Oberfläche sagt „Preview“. |
| Vorschaubild | `thumbnail` | `generateThumbnails`; Oberfläche: „Thumbnail“. |
| Workflow | `workflow` | Quellen eines Dokuments: `WORKFLOW_SOURCES`. |
| Zahl mit Wort („2 Dokumente“) | `countLabel` | |
| Zeitlimit eines Auftrags | `deadline` | Zeitpunkt, bis zu dem ein Auftrag fertig sein muss; die Dauer heißt `timeoutMs`. |
| Zeitraum (Datumsfilter) | `dateRange` | `DateRange`. Die Oberfläche sagt „Period“; der Code sagt „range“, damit es nicht mit der Frist (`RetentionPeriod`) verwechselt wird. |
| Zugang | `access` | `loadAccess`, `listAccess`, `revokeAccess`. |
| Zugriff, Zugriffsprotokoll | `access`, `accessLog` | `recordAccesses`, `listAccesses`, `AccessLogSettings`; die Art heißt `AccessKind`. Nicht mit dem Zugang (`access`) einer Person verwechseln. |
| Zuordnung, Zuordnungsregel | `matching` | `MatchingRule`, `MatchAlgorithm`; „unscharf“ heißt `fuzzy`. Oberfläche: „Matching“. |
| Zurücklegen (einer Mail ins Postfach) | `returnMail` | `returnedMails`, `returnLocks`, `MailReturn`; Oberfläche: „Put back into mailbox“. |
| Zustellung (einer Mail) | `delivery` | `mailDeliveries`, `recordDelivery`; Oberfläche: „Deliveries“. |
| Zweiter Faktor | `twoFactor` | `loadTwoFactorPolicy`, `resetTwoFactor`. Gespeicherte Anmeldewege wie `zwei_faktor` behalten ihren Wert. |

## Ausnahmen

Diese Namen bleiben, wie sie sind, weil sie Eigennamen sind und kein gutes englisches Gegenstück haben:

- **GoBD**, **Z1** und **Z3**: die Grundsätze des Bundesfinanzministeriums und ihre Zugriffsarten. Die Oberfläche übersetzt
  sie auch nicht.
- **§ 147 AO**, **Art. 97 § 19a EGAO**: die Vorschriften, die Fristen und Übergang festlegen. Sie stehen in
  Kommentaren und Fehlertexten.
- **ASN**: die Abkürzung ist schon englisch (Archive Serial Number).
- **Technische Schlüssel**: JSON- und URL-Schlüssel sowie Namen in SQL (einschließlich der Zuordnung von
  Drizzle-Feldern) behalten ihre Schreibweise. Statusfelder wie `erzeugt`, `fehler` und `meldung` im Ergebnis der
  Vorschau- und Bildverarbeitung bleiben für die vorhandenen Aufrufer erhalten.
