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
| Aktion (Workflow) | `action` | `WorkflowAction`. |
| Archivfassung | `archiveCopy` | Ordner `server/archive-copies/`, `ArchiveCopy`, `createPendingArchiveCopies`, `archiveCopyForDocument`. |
| Art | `kind` | Nur mit Zusatz, damit klar ist, wovon: `RetentionKind` (Aufbewahrungsart), `DateKind` (Datumsart). |
| Ansicht (gespeichert) | `view` | `ArchiveView`; Ansichten zählt die Oberfläche als „Saved views“. |
| App-Umgebung | `AppEnvironment` | Abhängigkeiten und Optionen des HTTP-Servers. Namen in HTTP- und Better-Auth-Verträgen bleiben bestehen. |
| Archiv, Ablage | `archive` | „Ablage“ ist das Alltagswort, die Oberfläche sagt „Archive“. |
| Auslöser (Workflow) | `trigger` | `WorkflowTrigger`. |
| Bedingung | `condition` | `Condition` (Regel), `WorkflowConditions` (Workflow). |
| Benachrichtigung | `notification` | Per Mail, etwa `collectNotifications`; Oberfläche: „Notifications“. |
| Benachrichtigungsanlass | `occasion` | `NotificationOccasion`; auch `Occasions` im gemeinsamen API-Typ. |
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
| Eingangsordner | `inboxFolder` | `readInboxFolder`, Ordner `inbox-folder/`. Umgebungsvariablen `EINGANG_ORDNER` und `EINGANG_ORDNER_TAGS`, der Fehlerordner `fehler/` sowie gespeicherte Werte wie `"ordner"` und `system:ordner` sind Schnittstellenwerte. |
| Einladung | `invitation` | `createInvitation`, `redeemInvitation`, `withdrawInvitation`. Die Header `x-belegt-einladung` und `x-belegt-einrichtungscode` bleiben. |
| Einordnung | `classification` | Einordnen: `classify`. Das Server-Modul enthält auch die Fristvorschau, die Verlängerung und Sperren. |
| Einstellungen | `settings` | `loadSettings`, `saveSettings`. |
| E-Rechnung | `eInvoice` | `EInvoiceCheck`, `EInvoiceMessage`; Ordner `e-invoice/`. XRechnung, ZUGFeRD und Factur-X sind Namen von Formaten. |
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
| Lauf (Workflow) | `run` | `WorkflowRun`; Oberfläche: „Run“. |
| Maschinelles Lernen | `learning` | Aus eingeordneten Dokumenten lernt der `classifier`; das Ergebnis heißt `LearnedSuggestion`. |
| Löschung | `deletion` | Ordner `server/deletion/`, Typen `Deletion` und `ListedDeletion`. Die Funktionen des Moduls (etwa `beantragen`, `bestaetigen`) behalten vorerst ihre Namen. |
| Mailanhang | `attachment` | `MailAttachment`; die Mail-API behält den Schlüssel `anhaenge`. |
| Merkmale | `attributes` | `MailAttributes`, `DocumentAttributes`: was eine Bedingung prüft. |
| Notiz | `note` | `createNote`, `withdrawNote` (zurückziehen); Oberfläche: „Note“. |
| Objektsperre (S3) | `objectLock` | `syncObjectLocks`; betrifft die Speicherfrist eines S3-Objekts, im Unterschied zur Sperre `hold`. |
| Öffnen mit … | `openWith` | `OpenWith` für die App-Einstellungen, `redeemOpenWithLink` für den Originalabruf. Oberfläche: „Open with“. |
| Ordnung | `organization` | Tags, Dokumenttypen, Korrespondenten und Felder; Definitionen in `server/organization/`, die Zuweisung zu Dokumenten in `assignments`. Die Feldgrenzen `von` und `bis` entsprechen den Suffixen der URL-Filter. Oberfläche: „Tags und Felder“, „Tags and fields“. |
| Paperless-Export | `paperlessExport` | `parseManifest`, `ExportedDocument`. Namen von JSON-Feldern und ZIP-Einträgen folgen dem Format von Paperless-ngx. |
| Paperless-Importlauf | `importRun` | `createApiImportRun`, `runNextImport`; Statuswerte, API-Schlüssel und Datenbankfelder bleiben erhalten. |
| Postfach | `mailbox` | Oberfläche: „Mailbox“. |
| Postfachquelle | `mailboxSource` | `MailboxSourceUpdateInput`, `updateMailboxSource`. Die Namen im OAuth-Cookie, in Formularen und in HTTP-Antworten bleiben erhalten. |
| Postfachaktion | `mailboxAction` | `queueMailboxAction`, `runMailboxActions`; die gespeicherten Aktionen und Statuswerte bleiben erhalten. |
| Postfachabruf | `mailboxPolling` | `pollMailbox`, `pollAllMailboxes`; die Abrufsperre steckt in `pollLeasesTable` und `poll-lease.ts`. Benutzernamen und Ordner im HTTP-Vertrag bleiben unter den bisherigen Schlüsseln. |
| Prüfung, Nachweis | `audit`, `evidence` | `checkChain` für die Prüfung der Kette, `DocumentEvidence` für den Nachweis zum Original. |
| Recht | `permission` | Oberfläche: „Permission“. |
| Regel (Vorschlag beim Einordnen) | `rule` | `Rule`; der Vorschlag heißt `Suggestion`, vorschlagen `suggest`. |
| Rolle | `role` | `owner` (Inhaber), `taxAdvisor` (Steuerberatung), `auditor` (Prüfer), `employee` (Mitarbeiter) für Variablen und Funktionen; die Werte (`"inhaber"`, `"pruefer"` …) bleiben. |
| Seitenbearbeitung | `page-editing` | `PageOperation`, `editPages`, Ordner `page-editing/`. Operationswerte wie `"drehen"`, JSON-Felder wie `drehungen` und der Auftrag und die Rückmeldung des Hilfsprozesses bleiben kompatibel. |
| Seitengröße (je Seite) | `pageSize` | `DEFAULT_PAGE_SIZE`, `PAGE_SIZE_OPTIONS`. |
| Scanstapel teilen | `splitStack` | `splitStackInWorker`, `splitScanFile` für den Eingang; Ordner `scan-splitting/`. |
| Scanstapel, Trennblatt | `separatorSheet` | `separatorSheetPdf`, `DEFAULT_SEPARATOR_CODE`; Oberfläche: „Separator sheet“. |
| Scantrennung (Schnittstelle) | `trennen`, `TRENNBLATT_CODE`, `teile` | URL-Parameter, Umgebungsvariable und JSON-Feld der Arbeitsprozesse. Der Standardwert `"BELEGT-TRENNER"` steht auf gedruckten Trennblättern. |
| Schlüssel (Verschlüsselung) | `encryptionKey` | `parseEncryptionKey`. Der bestehende Name der Umgebungsvariable `BELEGT_SCHLUESSEL` bleibt erhalten. |
| Sicht auf Dokumente | `documentVisibility` | `documentVisibilityFor`; umfasst den Sichtbereich eines Mitarbeiters oder den Zeitraum eines Prüfers. |
| Sichtbereich | `scope` | Was ein Mitarbeiter sieht; die Oberfläche sagt im Text „scope“. |
| eigene Mails | `ownMail` | Mails mit einer Mailadresse aus dem Sichtbereich als Absender, „An“ oder „Cc“. |
| Siegel | `seal` | Oberfläche: „Seal“. |
| Sortierung | `SortOrder` | `SORT_ORDERS`. |
| Speicher | `storage` | `storageFromEnv`, `LockableStorage`. Die Namen der Schnittstelle `Dateispeicher` aus dem GoBD-Kern und Werte gespeicherter Pfade bleiben bestehen. |
| Sperre | `hold` | Ein gesperrtes Dokument: `held`. Oberfläche: „Hold“. |
| Startseite | `start` | Oberfläche: „Start“. `startCounts` und `startRoutes`. |
| Steuerpflichtiger | `taxpayer` | `Taxpayer`. |
| Teilen per Link | `sharing`, `sharedLink` | Ordner `sharing/`, Antworttyp `SharedLink`. Beide Linkarten beruhen auf einer Freigabe (`createLinkGrant`). |
| Verbindungsprüfung (Postfach) | `checkMailboxConnection` | Prüft eine Postfachquelle vor dem Speichern (`check-connection.ts`); `OAuthConfig`, `OAuthProviderConfig` und `OAuthFetch` für die OAuth-Anbindung. Fehlergründe und -texte bleiben erhalten. |
| Verlängerung (der Aufbewahrung) | `extension` | `RetentionExtension`, `extendRetention`; bis wann ein Dokument damit bleibt: `keptUntil`. Oberfläche: „Extended retention“. |
| Umschlag (SMTP) | `envelope` | Absender und Empfänger aus `MAIL FROM` und `RCPT TO`: `Envelope`. |
| Verfahrensdokumentation | `procedureDocumentation` | Oberfläche: „Procedure documentation“. |
| Versionsprüfung (Hinweis auf neue Versionen) | `versionCheck` | `loadVersionCheck`, `checkForUpdate`. |
| Vorschau (Office-Dokument als PDF) | `preview` | `generatePreviews`, `getPreview`; die Oberfläche sagt „Preview“. |
| Vorschaubild | `thumbnail` | `generateThumbnails`; Oberfläche: „Thumbnail“. |
| Weitergabe | `forwarding` | `Forwarding`, `sendPendingForwardings`. Gespeicherte Statuswerte und die in Workflow-Vorlagen eingesetzten Platzhalter wie `{titel}` und `{datum}` behalten ihre Schreibweise. |
| Workflow | `workflow` | Quellen eines Dokuments: `WORKFLOW_SOURCES`. |
| Zahl mit Wort („2 Dokumente“) | `countLabel` | |
| Zeitlimit eines Auftrags | `deadline` | Zeitpunkt, bis zu dem ein Auftrag fertig sein muss; die Dauer heißt `timeoutMs`. |
| Zeitraum (Datumsfilter) | `dateRange` | `DateRange`. Die Oberfläche sagt „Period“; der Code sagt „range“, damit es nicht mit der Frist (`RetentionPeriod`) verwechselt wird. |
| Zeitstempel | `timestamp` | `recordTimestamp`, `TimestampToken`; HTTP- und Exportnamen sowie SQL-Felder bleiben wie gespeichert. |
| Zugang | `access` | `loadAccess`, `listAccess`, `revokeAccess`. |
| Zugriff, Zugriffsprotokoll | `access`, `accessLog` | `recordAccesses`, `listAccesses`, `AccessLogSettings`; die Art heißt `AccessKind`. Nicht mit dem Zugang (`access`) einer Person verwechseln. |
| Zuordnung, Zuordnungsregel | `matching` | `MatchingRule`, `MatchAlgorithm`; „unscharf“ heißt `fuzzy`. Oberfläche: „Matching“. |
| Zurücklegen (einer Mail ins Postfach) | `returnMail` | `returnedMails`, `returnLocks`, `MailReturn`; Oberfläche: „Put back into mailbox“. |
| Zustellung (einer Mail) | `delivery` | `mailDeliveries`, `recordDelivery`; Oberfläche: „Deliveries“. |
| Zweiter Faktor | `twoFactor` | `loadTwoFactorPolicy`, `resetTwoFactor`. Gespeicherte Anmeldewege wie `zwei_faktor` behalten ihren Wert. |

## Ausnahmen

Diese Namen bleiben, wie sie sind, weil sie Eigennamen oder Bestandteile einer bestehenden Schnittstelle sind:

- **GoBD**, **Z1** und **Z3**: die Grundsätze des Bundesfinanzministeriums und ihre Zugriffsarten. Die Oberfläche übersetzt
  sie auch nicht.
- **§ 147 AO**, **Art. 97 § 19a EGAO**: die Vorschriften, die Fristen und Übergang festlegen. Sie stehen in
  Kommentaren und Fehlertexten.
- **Gelernter Klassifikator**: Die JSON-Schlüssel des gespeicherten Modells bleiben erhalten, damit bestehende
  Modelle geladen werden können. Auch die Antwortfelder für gelernte Vorschläge bleiben Teil des API-Vertrags.
- **Ergebnis der E-Rechnungsprüfung**: Die JSON-Felder wie `gueltig` und `meldungen` sind Teil der API und der
  gespeicherten Prüfergebnisse. Die Statusfelder `geprueft`, `ungueltig` und `meldung` bleiben im Ergebnis für
  den Worker erhalten.
- **Linkfreigaben**: Die gespeicherten Zwecke `"oeffnen"` und `"teilen"` sowie die API-, SQL- und
  Berichtsfelder wie `gueltigBis` und `letzterAbruf` sind Teil der jeweiligen Verträge.
- **Benachrichtigungen**: Die deutschen Anlasswerte (etwa `"postfach"`), gespeicherte Zustandspräfixe und die Schlüssel der Einstellungen bleiben Teil der Datenbank und API.
  Auch `/api/benachrichtigungen` und die SMTP-Umgebungsvariablen behalten ihre Namen.
- **ASN**: die Abkürzung ist schon englisch (Archive Serial Number).
- **Technische Schlüssel**: JSON- und URL-Schlüssel sowie Namen in SQL (einschließlich der Zuordnung von
  Drizzle-Feldern) behalten ihre Schreibweise. Statusfelder wie `erzeugt`, `geprueft` und `meldung` im Ergebnis der
  Vorschau-, Bild- und Rechnungsverarbeitung bleiben für die vorhandenen Aufrufer erhalten.
