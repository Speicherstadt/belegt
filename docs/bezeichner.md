---
title: "Bezeichner im Code"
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
| Akteur | `actor` | Wer eine Änderung auslöst; steht im Audit-Log. |
| Art | `kind` | Nur mit Zusatz, damit klar ist, wovon: `RetentionKind` (Aufbewahrungsart), `DateKind` (Datumsart). |
| Archiv, Ablage | `archive` | „Ablage“ ist das Alltagswort, die Oberfläche sagt „Archive“. |
| Ansicht (gespeichert) | `view` | `ArchiveView`; Ansichten zählt die Oberfläche als „Saved views“. |
| Ansicht (Office-Dokument als PDF), Vorschau | `preview` | `generatePreviews`, `getPreview`; die Oberfläche sagt „Preview“. |
| Auslöser (Workflow) | `trigger` | `WorkflowTrigger`. |
| Bedingung | `condition` | `Condition` (Regel), `WorkflowConditions` (Workflow). |
| Betrag | `amount` | Immer ganze Cent: `parseAmount`, `formatAmount`. |
| Betrieb | `operations`, `company` | `operations` für die Sicherung (`server/operations/backup.ts`), `company` für die Angaben zum Betrieb (`CompanySettings`). |
| Dokumenttyp | `documentType` | Oberfläche: „Document type“. |
| Eigenes Feld | `field` | `FieldType`, `FieldValue`; Oberfläche: „Custom fields“. |
| Eingabe (einer Anfrage) | `Input` | Als Endung des Schemas: `NoteInput`, `SettingsInput`. |
| Eingang | `inbox` | |
| Einordnung | `classification` | Einordnen: `classify`. |
| Einstellungen | `settings` | `loadSettings`, `saveSettings`. |
| Farbe | `color` | `COLORS`; die Namen der Farben (`"grau"`, `"rot"`) bleiben, sie stehen in der Datenbank. |
| Frist | `retention` | Die Zeitspanne: `RetentionPeriod`. Oberfläche: „Retention“. |
| Fristende | `retentionEnd` | Oberfläche: „End of retention“. |
| Frist (Zeitlimit für einen Auftrag) | `deadline` | Zeitpunkt, bis zu dem ein Auftrag fertig sein muss; die Dauer heißt `timeoutMs`. |
| Frist-Vorlage | `retentionTemplate` | Datei `retention-template.ts`. |
| Gesetzliche Frist | `statutory` | `statutoryYears`; Löschen erst danach: `isDeletable`. |
| Gruppe (Liste) | `ListGroup` | Die Gruppen der Archivliste, `LIST_GROUPS`. |
| Hash-Kette | `hashChain` | Oberfläche: „Hash chain“. |
| Kachel (Startseite) | `tile` | `listTiles`, `setTiles`; Oberfläche: „tile“. |
| KI, Sprachmodell | `ai` | `askAi`, `AiConfig`. Die Oberfläche sagt „language model“; der Code sagt kurz `ai`, wie schon `AiSuggestion` in `shared/api`. |
| Korrespondent | `correspondent` | Oberfläche: „Correspondent“. |
| Merkmale | `attributes` | `MailAttributes`, `DocumentAttributes`: was eine Bedingung prüft. |
| Notiz | `note` | `createNote`, `withdrawNote` (zurückziehen); Oberfläche: „Note“. |
| Ordnung | `organization` | Tags, Dokumenttypen, Korrespondenten und Felder; Oberfläche: „Organization“. |
| Postfach | `mailbox` | Oberfläche: „Mailbox“. |
| Recht | `permission` | Oberfläche: „Permission“. |
| Regel (Vorschlag beim Einordnen) | `rule` | `Rule`; der Vorschlag heißt `Suggestion`, vorschlagen `suggest`. |
| Rolle | `role` | `owner` (Inhaber), `taxAdvisor` (Steuerberatung), `auditor` (Prüfer), `employee` (Mitarbeiter) für Variablen und Funktionen; die Werte (`"inhaber"`, `"pruefer"` …) bleiben. |
| Seitengröße (je Seite) | `pageSize` | `DEFAULT_PAGE_SIZE`, `PAGE_SIZE_OPTIONS`. |
| Sichtbereich | `scope` | Was ein Mitarbeiter sieht; die Oberfläche sagt im Text „scope“. |
| Siegel | `seal` | Oberfläche: „Seal“. |
| Sortierung | `SortOrder` | `SORT_ORDERS`. |
| Sperre | `hold` | Ein gesperrtes Dokument: `held`. Oberfläche: „Hold“. |
| Steuerpflichtiger | `taxpayer` | `Taxpayer`. |
| Verlängerung (der Aufbewahrung) | `extension` | `RetentionExtension`, `extendRetention`; bis wann ein Dokument damit bleibt: `keptUntil`. Oberfläche: „Extended retention“. |
| Verfahrensdokumentation | `procedureDocumentation` | Oberfläche: „Procedure documentation“. |
| Vorschaubild | `thumbnail` | `generateThumbnails`; Oberfläche: „Thumbnail“. |
| Workflow | `workflow` | Quellen eines Dokuments: `WORKFLOW_SOURCES`. |
| Zahl mit Wort („2 Dokumente“) | `countLabel` | |
| Zeitraum (Datumsfilter) | `dateRange` | `DateRange`. Die Oberfläche sagt „Period“; der Code sagt „range“, damit es nicht mit der Frist (`RetentionPeriod`) verwechselt wird. |
| Zuordnung, Zuordnungsregel | `matching` | `MatchingRule`, `MatchAlgorithm`; „unscharf“ heißt `fuzzy`. Oberfläche: „Matching“. |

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
