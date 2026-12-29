import {
  abschnitt,
  angabenAbsaetze,
  verfahrensdoku as assembleDocumentation,
  fehlendeAngaben,
  tagInDeutschland as tag,
  type Verfahrensdoku,
  type VerfahrensdokuAbschnitt,
} from "@speicherstadt/gobd-kern/verfahrensdoku";
import { sql } from "drizzle-orm";
import { countLabel } from "../../shared/count.ts";
import { type RetentionKind, statutoryYears } from "../../shared/retention.ts";
import { listTokens } from "../access/tokens.ts";
import { latestChainCheck } from "../audit/chain.ts";
import { sharedCheck } from "../audit/shared-check.ts";
import { listHolds } from "../classification/classification.ts";
import type { Database } from "../db/client.ts";
import { readDatabaseAccess } from "../db/permissions.ts";
import { ZIP_MAX_BYTES, ZIP_MAX_DOCUMENTS } from "../export/selection.ts";
import { classifierStatus } from "../learning/learning.ts";
import { listMailRules } from "../mail/rules.ts";
import { describeMatchingRules } from "../matching/suggestions.ts";
import { backupState } from "../operations/backup.ts";
import { listImportsForProcedureDocumentation } from "../paperless/import-runs.ts";
import { loadSettings } from "../settings/settings.ts";
import { countSharedLinks } from "../sharing/shared-links.ts";
import { listTimestamps } from "../timestamps/timestamps.ts";
import { describeWorkflows } from "../workflows/description.ts";
import { describeAccess, describeSignInAndAccessLog } from "./access.ts";
import { describeBackup } from "./backup.ts";
import { describeDatabasePermissions } from "./database.ts";
import { describeImmutability } from "./immutability.ts";
import { describeMailboxes } from "./mailbox.ts";
import { describeNotices } from "./notifications.ts";

/**
 * Verfahrensdokumentation (GoBD Rz. 151 ff.): allgemeine Beschreibung, Anwender-, System- und Betriebsdokumentation.
 * Was Belegt tut, steht hier aus dem Code und dem aktuellen Stand der Datenbank; was nur der Betrieb wissen kann
 * (Angaben zum Betrieb), kommt aus den Einstellungen. Fehlt davon etwas, nennt das Dokument die Lücke, statt sie zu
 * füllen. Datenmodell, Angaben, Texte zum Kern (Abschnitt 4) und Markdown kommen aus @speicherstadt/gobd-kern. Der Text ist
 * Deutsch, weil er für die deutsche Finanzverwaltung ist.
 */

export type { Verfahrensdoku as ProcedureDocumentation };

type Section = VerfahrensdokuAbschnitt;

const RETENTION_KIND_LABELS: Record<RetentionKind, string> = {
  buecher: "Bücher, Aufzeichnungen, Inventare, Jahresabschlüsse (§ 147 Abs. 1 Nr. 1 AO)",
  zoll: "Unterlagen nach dem Zollkodex der Union (§ 147 Abs. 1 Nr. 4a AO)",
  beleg: "Buchungsbelege (§ 147 Abs. 1 Nr. 4 AO)",
  geschaeftsbrief: "Empfangene und abgesandte Handels- und Geschäftsbriefe (§ 147 Abs. 1 Nr. 2 und 3 AO)",
  sonstige: "Sonstige für die Besteuerung bedeutsame Unterlagen (§ 147 Abs. 1 Nr. 5 AO)",
  freiwillig: "Freiwillig aufbewahrt, mit selbst gewählter Frist",
  frei: "Frei abgelegt, ohne Frist",
};

const IMPORT_STATUS_LABELS: Record<string, string> = {
  laeuft: "läuft",
  fertig: "abgeschlossen",
  abgebrochen: "abgebrochen",
  fehler: "mit Fehler beendet",
  wartet: "wartet",
};

async function loadCounts(db: Database) {
  const [row] = await db.execute<{
    dokumente: string;
    geloescht: string;
    mails: string;
    seq: string | null;
    hash: string | null;
  }>(sql`
    select (select count(*) from dokumente) as dokumente,
           (select count(*) from loeschungen where bestaetigt_am is not null) as geloescht,
           (select count(*) from mails) as mails,
           k.seq, encode(k.hash, 'hex') as hash
      from (select 1) x left join audit_chain k on k.id = 1`);
  const seq = row?.seq ? Number(row.seq) : 0;
  return {
    documents: Number(row?.dokumente ?? 0),
    deletedDocuments: Number(row?.geloescht ?? 0),
    emails: Number(row?.mails ?? 0),
    seq,
    auditHead: seq && row?.hash ? { seq, hash: row.hash } : null,
  };
}

export interface ProcedureDocumentationOptions {
  pollIntervalMinutes: number;
  version: string;
  now?: Date;
  objectLock?: boolean;
  /** Originale im S3-Bucket sind clientseitig verschlüsselt (S3_SCHLUESSEL) */
  s3Encrypted?: boolean;
  aiModel?: { model: string; host: string };
  /** Der Worker überwacht einen Eingangsordner (EINGANG_ORDNER) */
  inboxFolder?: boolean;
  /** Inhalt des Codes auf Trennblättern (TRENNBLATT_CODE) */
  separatorSheetCode?: string;
  /** E-Rechnungen werden mit dem KoSIT-Validator geprüft (VALIDATOR_URL) */
  invoiceValidation?: boolean;
  /** Benachrichtigungen per Mail sind eingerichtet (MAIL_SMTP_URL) */
  emailNotifications?: boolean;
}

/** Aufnahme von Mails und ihren Zustellungen, in „2. Erfassung“ */
const ABSAETZE_MAILS = [
  "E-Mails werden als Original (.eml) archiviert, jeder Anhang zusätzlich als eigenes Dokument mit Verweis auf seine Mail. Liegt ein Anhang schon als Dokument im Archiv, verweist die Mail auf dieses Dokument, statt ein zweites anzulegen; der Verweis ist versiegelt wie ein Anhang. Eine Mail, deren Inhalt schon archiviert ist, wird nicht doppelt aufgenommen. Mails, die sich nicht zerlegen lassen, werden trotzdem unverändert archiviert, mit den Angaben, die sich lesen lassen.",
  "Schickt der Mailserver Mails über das SMTP-Journal, hält Belegt zu jeder Zustellung Absender und Empfänger aus dem SMTP-Umschlag fest, auch Blindkopien (BCC), die in keiner Kopfzeile stehen. Es bestätigt die Annahme erst, wenn Mail und Zustellung gespeichert sind. Kommt dieselbe Mail mit anderem Umschlag noch einmal, wird die Zustellung am vorhandenen Dokument ergänzt; eine Wiederholung mit gleichem Absender und gleichen Empfängern nicht. Diese Angaben sehen Inhaber, Steuerberatung und Prüfer, Mitarbeiter und API-Tokens nicht. Bei Mails, die Belegt archiviert hat, bevor es Cc und Zustellungen speicherte, gelten sie als unbekannt.",
  "Kommt das Journal von Exchange und ist das Auspacken eingeschaltet (SMTP_JOURNALBERICHTE), ist das Original der Journalbericht, unverändert mit der Mail darin. Angezeigt und durchsucht werden die Angaben der enthaltenen Mail; Absender und Empfänger aus dem Bericht stehen als Zustellung daneben. Den Bericht selbst bekommen Mitarbeiter und API-Tokens nicht, weil er auch Blindkopien nennt, sondern die enthaltene Mail. Einen Bericht, der sich nicht sicher lesen lässt, archiviert Belegt als Original ohne ausgelesenen Text.",
  "Nennt das Original einer Mail selbst Blindkopien (Kopfzeile Bcc, etwa aus dem Ordner „Gesendet“), bekommen es Mitarbeiter nur, wenn die Mail von einer ihrer eingetragenen Mailadressen kommt; API-Tokens, geteilte Links, andere Apps und Workflows bekommen es nicht. Das gilt auch für Mails in Mails und für solche, die sich nicht sicher lesen lassen.",
];

const DELETION_SECTION = {
  titel: "5. Löschung",
  absaetze: [
    "Gelöscht wird nur auf Antrag und nur, was eingeordnet ist, dessen Frist abgelaufen ist und das keine Sperre betrifft. Wegen möglicher Ablaufhemmung bestätigt eine zweite Person jede Löschung; nur frei Abgelegtes, das nie anders eingeordnet war, wird sofort gelöscht. Die Datenbank prüft diese Regeln selbst.",
    "Nach der Löschung bleibt der Nachweis: Hash, Einordnung, Antrag und Bestätigung mit Personen und Zeitpunkten, bei Mails auch Absender, Empfänger und Betreff und die Zustellungen aus dem SMTP-Journal mit den Empfängern des Umschlags. Die Datei wird entfernt. Den Text einer Mail zeigt, findet und exportiert Belegt danach nicht mehr.",
    "Der Text einer Mail liegt getrennt von ihrer versiegelten Zeile, im Siegel und im Audit-Log steht nur eine Prüfsumme über den Text und einen Zufallswert. Mit der Bestätigung löscht die Datenbank Text und Zufallswert in derselben Transaktion; die Prüfsumme bleibt. Bei Mails, die Belegt vor dieser Trennung archiviert hat, bleibt der Text in der versiegelten Zeile, im Siegel und im Audit-Log. Sicherungen von vor der Löschung enthalten Datei und Text, bis sie ablaufen. In den Dateien von PostgreSQL, auch im WAL, können nach der Löschung Reste stehen, bis der Platz neu beschrieben ist; Abfragen und pg_dump liefern sie nicht.",
  ],
};

export async function buildProcedureDocumentation(
  db: Database,
  {
    pollIntervalMinutes,
    version,
    now = new Date(),
    objectLock = false,
    s3Encrypted = false,
    aiModel,
    inboxFolder = false,
    separatorSheetCode = "BELEGT-TRENNER",
    invoiceValidation = false,
    emailNotifications = false,
  }: ProcedureDocumentationOptions,
): Promise<Verfahrensdoku> {
  const [
    settings,
    accessDescriptions,
    tokens,
    postfaecher,
    mailRules,
    holds,
    counts,
    findings,
    timestamps,
    shareCounts,
    imports,
    workflows,
    matchingRules,
    learningStatus,
    databaseAccess,
    backup,
    zugriffTexte,
    notificationDescription,
    lastAudit,
  ] = await Promise.all([
    loadSettings(db),
    describeAccess(db),
    listTokens(db),
    describeMailboxes(db, pollIntervalMinutes),
    listMailRules(db),
    listHolds(db),
    loadCounts(db),
    sharedCheck(db),
    listTimestamps(db),
    countSharedLinks(db),
    listImportsForProcedureDocumentation(db),
    describeWorkflows(db),
    describeMatchingRules(db),
    classifierStatus(db),
    readDatabaseAccess(db.$client),
    backupState(db, now),
    describeSignInAndAccessLog(db),
    describeNotices(db, emailNotifications),
    latestChainCheck(db),
  ]);
  const permissions = describeDatabasePermissions(databaseAccess);
  const generalDetails = angabenAbsaetze(settings, ["rechtsform", "anschrift", "verantwortlich", "aufbewahrungsort"]);
  const operationsDetails = angabenAbsaetze(settings, ["serverbetrieb", "datensicherung", "schluesselablage"]);
  const paperDetails = angabenAbsaetze(settings, ["papierbelege"]);
  const supplementaryParagraphs = angabenAbsaetze(settings, ["ergaenzungen"]).absaetze;

  const sections: Section[] = [
    abschnitt("1. Allgemeine Beschreibung", {
      absaetze: [
        `${settings.firma || "Der Betrieb"} archiviert steuerlich relevante Unterlagen elektronisch mit Belegt ${version}, einem selbst betriebenen Dokumentenarchiv. Archiviert werden hochgeladene Dateien, E-Mails mit ihren Anhängen und abgerufene Postfächer.`,
        ...generalDetails.absaetze,
        `Stand des Archivs: ${countLabel(counts.documents, "Dokument", "Dokumente")}, davon ${countLabel(counts.emails, "Mail", "Mails")} und ${counts.deletedDocuments} nach Ablauf der Frist gelöscht; ${countLabel(counts.seq, "Eintrag", "Einträge")} im Protokoll.`,
      ],
      luecken: [...fehlendeAngaben(settings, ["firma"]), ...generalDetails.luecken],
    }),
    {
      titel: "2. Erfassung",
      absaetze: [
        "Jede Datei wird unverändert übernommen. Belegt berechnet beim Eingang den SHA-256 und speichert die Datei unter diesem Wert; den Dateityp erkennt es am Inhalt. Jedes Dokument bekommt dabei eine fortlaufende Archivnummer, die die Datenbank vergibt und versiegelt.",
        `Dieselbe Datei (gleicher SHA-256) nimmt Belegt nur einmal auf: Beim Hochladen und über die Schnittstelle legt es nichts an und nennt das vorhandene Dokument (einem Mitarbeiter, der es nicht sehen darf, nur dass es vorliegt)${inboxFolder ? "; aus dem Eingangsordner entfernt es die Datei und schreibt den Treffer mit Archivnummer ins Log des Workers" : ""}. Dokumente, deren Löschung bestätigt ist, zählen dabei nicht. Abgeleitete Dokumente und Importe können dieselbe Datei ein weiteres Mal enthalten; sie wird dann nicht neu geschrieben.`,
        ...ABSAETZE_MAILS,
        ...postfaecher.absaetze,
        inboxFolder
          ? "Ein Eingangsordner (etwa das Ziel eines Scanners) wird alle 5 Sekunden überwacht. Belegt nimmt eine Datei erst auf, wenn sie sich zwischen zwei Blicken nicht mehr ändert, und entfernt sie aus dem Ordner erst, nachdem sie im Archiv liegt. Dateien, die sich nicht aufnehmen lassen (größer als 100 MB oder 10 Minuten lang leer), verschiebt es in den Unterordner „fehler“; dort bleiben sie zur Klärung liegen."
          : "",
        `Gescannte Stapel als PDF teilt Belegt an Trennblättern (QR-Code oder Code 128 mit dem Inhalt „${separatorSheetCode}“)${inboxFolder ? " aus dem Eingangsordner immer und" : ""} beim Hochladen auf Wunsch in einzelne Dokumente. Der Stapel ist dabei nur das Transportmittel: Jedes Teil wird als eigenes Original aufgenommen, die Trennblätter und der Stapel selbst nicht. Lässt sich ein Stapel nicht teilen, wird er unverändert aufgenommen.`,
        imports.length
          ? "Dokumente aus Paperless-ngx übernimmt Belegt über dessen REST-API (lesend, mit einem API-Token, das verschlüsselt gespeichert ist und nur an die eingetragene Adresse geht) oder aus einem Export (document_exporter). Übernommen wird immer das Original, nie die Archivversion. Vor der Aufnahme vergleicht Belegt die Prüfsumme aus Paperless-ngx (SHA-256, bei älteren Versionen MD5) mit dem geladenen Original; passt sie nicht, wird das Dokument nicht aufgenommen und der Fehler festgehalten. Ein Original, das schon im Archiv liegt, wird nur verknüpft. Das Ergebnis je Dokument (übernommen, verknüpft oder Fehler mit Grund, beide Prüfsummen) ist versiegelt. Übernommene Dokumente landen im Eingang; Titel, Korrespondent und Datum aus Paperless-ngx sind nur ein Vorschlag. Nur für Dokumenttypen oder Tags, die der Inhaber ausdrücklich einer Art zugeordnet hat, ordnet der Import gleich ein (Akteur „import:paperless“)."
          : "",
        "Seiten eines archivierten PDFs lassen sich drehen, entfernen oder teilen, mehrere PDFs zu einem zusammenfügen. Das Original bleibt dabei unverändert; das Ergebnis ist ein neues Dokument mit eigener Archivnummer und der Quelle „abgeleitet“, das wie jedes andere eingeordnet wird. Woraus es entstand, mit welcher Operation und welchen Seiten, durch wen und wann, hält eine versiegelte Verknüpfung fest; sie steht im Protokoll und auf der Seite beider Dokumente.",
        "Aus manchen Originalen erzeugt Belegt abgeleitete Fassungen zum Lesen: für Scans (Bilder und PDFs ohne Textebene) mit der Texterkennung ein durchsuchbares PDF (PDF/A-2b, das Bild mit dem erkannten Text unsichtbar darüber), für Office-Dateien eine Ansicht als PDF und für die Liste Vorschaubilder. Sie entstehen aus dem Original, ändern es nicht und sind als abgeleitet gekennzeichnet; maßgeblich bleibt das Original. Sie sind nicht versiegelt, lassen sich jederzeit neu erzeugen, gehören nicht in den Z3-Export und gehen mit der Löschung des Dokuments mit.",
        invoiceValidation
          ? "E-Rechnungen (XRechnung, ZUGFeRD, Factur-X) prüft Belegt nach dem Eingang mit dem Validator der Koordinierungsstelle für IT-Standards (KoSIT) und dessen Konfiguration für XRechnung gegen XRechnung oder EN 16931; der Prüfdienst läuft auf dem eigenen Server ohne Internet. Das Ergebnis (gültig oder ungültig, Szenario, die ersten Fehler und Warnungen) steht auf der Seite des Dokuments. Es ist abgeleitet wie die Fassungen oben, ändert weder Original noch Einordnung und geht mit der Löschung des Dokuments mit."
          : "",
      ].filter(Boolean),
      liste: [
        ...postfaecher.liste,
        ...imports.map(
          (l) =>
            `Import aus Paperless-ngx (${l.art === "api" ? `API „${l.quelle ?? ""}“` : `Export ${l.dateiname ?? ""}`}) vom ${tag(new Date(l.begonnenAm ?? l.erstelltAm))}: ${l.uebernommen}${l.gesamt === null ? "" : ` von ${l.gesamt}`} übernommen, davon ${l.doppelt} schon im Archiv, ${l.fehler} nicht übernommen (Prüfsumme abgeglichen); Stand: ${IMPORT_STATUS_LABELS[l.status]}`,
        ),
        ...mailRules.map(
          (r) =>
            `Regel „${r.name}“ schlägt vor: ${r.art ? (RETENTION_KIND_LABELS[r.art as RetentionKind] ?? r.art) : "nur Tags, Dokumenttyp oder Feldwerte"}${r.aktiv ? "" : " (deaktiviert)"}`,
        ),
      ],
    },
    {
      titel: "3. Einordnung und Aufbewahrung",
      absaetze: [
        `${aiModel ? `Ein Sprachmodell (${aiModel.model} auf ${aiModel.host}) schlägt für Dokumente im Eingang eine Einordnung vor; es bekommt dafür Dateiname, Mailkopf und Text des Dokuments. ` : ""}Jedes Dokument wird von einer berechtigten Person eingeordnet; Regeln${aiModel ? " und das Sprachmodell" : ""} machen nur Vorschläge.${workflows.classifyDocuments ? " Ausnahme: Workflows, bei denen der Inhaber das Einordnen ausdrücklich gewählt hat, ordnen Dokumente im Eingang ohne weitere Bestätigung ein; das Protokoll nennt sie als Akteur „workflow:<Name>“." : ""} Aus Art und Tag der Entstehung rechnet Belegt die Frist nach § 147 Abs. 3 und 4 AO: Sie beginnt mit dem Schluss des Kalenderjahres. Eine spätere Einordnung ersetzt die frühere nicht, beide bleiben erhalten; es gilt die neueste. Der Inhaber kann die Aufbewahrung eines einzelnen Dokuments über das Fristende hinaus verlängern (mindestens bis zu einem Tag oder bis auf Weiteres, etwa bis ein Vertrag endet); die Frist der Einordnung verkürzt das nie, und jede Verlängerung ist versiegelt.`,
        `Korrespondenten führt Belegt als Liste. Die Einordnung hält den Namen fest, den der Korrespondent beim Einordnen hatte, und ist versiegelt; umbenennen und zusammenführen ändern nur die Liste und die Zuordnung zum Dokument, jede Änderung steht im Protokoll. Zuordnungsregeln an Korrespondenten, Dokumenttypen und Tags (irgendein Wort, alle Wörter, genau, regulärer Ausdruck mit Zeitlimit, unscharf) prüft Belegt einmal gegen Dateiname, Mailkopf und gelesenen Text eines neuen Dokuments; das Ergebnis ist nur ein Vorschlag. Daneben lernt Belegt ohne fremden Dienst aus den eigenen eingeordneten Dokumenten (naiver Bayes-Klassifikator über deren Wörter) und schlägt Korrespondent, Dokumenttyp, Tags und Art vor, wenn es sich sicher genug ist; jeder Vorschlag nennt, aus wie vielen Dokumenten er gelernt ist. Das gelernte Modell ist abgeleitet, wird mit jeder bestätigten Löschung verworfen und ohne das gelöschte Dokument neu gelernt.${learningStatus ? ` Zuletzt gelernt am ${tag(learningStatus.trainedAt)} aus ${countLabel(learningStatus.examples, "Dokument", "Dokumenten")}.` : ""}`,
        settings.aufsicht
          ? "Der Betrieb ist Kredit- oder Wertpapierinstitut oder steht unter Versicherungsaufsicht; Buchungsbelege werden deshalb zehn Jahre aufbewahrt (Art. 97 § 19a Abs. 3 EGAO)."
          : "Buchungsbelege werden acht Jahre aufbewahrt (§ 147 Abs. 3 AO in der Fassung ab 2025, Art. 97 § 19a EGAO).",
        holds.some((s) => !s.aufgehobenAm)
          ? "Aktive Sperren (etwa wegen einer Außenprüfung oder eines Rechtsstreits) verhindern das Löschen der Dokumente ihres Zeitraums, auch nach Ablauf der Frist (Ablaufhemmung, § 147 Abs. 3 Satz 5 AO)."
          : "Sperren wegen einer Außenprüfung oder eines Rechtsstreits verhindern das Löschen der Dokumente ihres Zeitraums; derzeit ist keine aktiv.",
        workflows.descriptions.length
          ? "Workflows führen nach dem Eingang oder der Einordnung eines Dokuments festgelegte Aktionen aus, wenn ihre Bedingungen zutreffen: Tags, Korrespondent, Dokumenttyp und Feldwerte setzen, eine Notiz anlegen, ein Webhook-Ereignis auslösen, das Original an eine Adresse senden und, nur wenn der Inhaber es ausdrücklich gewählt hat, einordnen. Nur der Inhaber legt sie an. Jeder Workflow bearbeitet jedes Dokument genau einmal, gelöschte nie; das Ergebnis jedes Laufs (ausgeführt mit den Aktionen, trifft nicht, angehalten oder Fehler) hält eine Tabelle fest, die nur anwächst, und jede Änderung steht mit dem Akteur „workflow:<Name>“ im Protokoll. Die aktiven Workflows stehen in der Liste unten, in der Reihenfolge ihrer Ausführung. Das Senden des Originals (etwa an eine Buchhaltung) geschieht im Hintergrund an die Adresse, die der Inhaber im Workflow festgelegt hat, ohne Weiterleitungen zu folgen; die Anmeldung dafür liegt verschlüsselt. Je Dokument und Aktion geht das Original höchstens einmal erfolgreich hinaus; Zeitpunkt, HTTP-Status und Fehler jedes Versuchs stehen am Dokument und im Protokoll. Das Original im Archiv bleibt dabei unverändert."
          : "",
      ].filter(Boolean),
      liste: [
        ...(Object.keys(RETENTION_KIND_LABELS) as RetentionKind[]).map((a) => {
          const years = a === "beleg" ? statutoryYears(a, { aufsicht: settings.aufsicht }) : statutoryYears(a);
          return `${RETENTION_KIND_LABELS[a]}: ${years ? `${years} Jahre` : "keine gesetzliche Frist"}`;
        }),
        ...holds.filter((s) => !s.aufgehobenAm).map((s) => `Sperre „${s.grund}“ für ${s.von} bis ${s.bis}`),
        ...matchingRules,
        ...workflows.descriptions,
      ],
    },
    describeImmutability({
      permissions,
      auditHead: counts.auditHead,
      objectLock,
      s3Encrypted,
      timestamp: timestamps[0],
      findingCount: findings.length,
      lastAudit,
    }),
    DELETION_SECTION,
    {
      titel: "6. Zugriff",
      absaetze: [
        "Zugänge entstehen nur über Einladung durch den Inhaber. Von den Personen schreibt nur der Inhaber; die Steuerberatung liest, kann Löschungen als zweite Person bestätigen und Notizen zu Dokumenten schreiben, die sich nicht ändern lassen und mit der Löschung des Dokuments entfernt werden; Prüfer lesen nur Dokumente ihres Zeitraums (Z1) und können sie als Datenträger nach dem Beschreibungsstandard exportieren (Z3).",
        "Mitarbeiter sehen nur die Dokumente ihres Sichtbereichs (Tags, Dokumenttypen, Korrespondenten, die der Inhaber festlegt). Trägt er Mailadressen ein, sehen sie zusätzlich oder ausschließlich die Mails mit einer davon als Absender, „An“ oder „Cc“ samt Anhängen; Empfänger aus dem Umschlag (BCC) zählen nicht, und ein ausgeschlossener Tag geht vor. Mit dem Recht zu bearbeiten nehmen sie Dokumente auf, ordnen sie ein, setzen Tags, Typ, Korrespondent und Felder und schreiben Notizen, aber nur, solange das Dokument danach in ihrem Sichtbereich bleibt und keine weitere Mail hineinkommt. Löschen, bestätigen, sperren, exportieren, teilen und Einstellungen, Zugänge, Tokens, Regeln, Workflows und Quellen ändern können sie nicht. Jede Änderung eines Sichtbereichs und jeder Entzug eines Zugangs stehen mit Akteur im Protokoll.",
        ...zugriffTexte,
        `Wer Dokumente sieht, kann ihre Originale als ZIP herunterladen, höchstens ${ZIP_MAX_DOCUMENTS} Dokumente und ${ZIP_MAX_BYTES / 1024 ** 3} GB auf einmal; das ZIP enthält nur Dokumente aus Zeitraum oder Sichtbereich des Zugangs. Die Dateien sind unverändert und vor der Ausgabe gegen ihren Hash geprüft; gelöschte Dokumente und Originale, die fehlen oder nicht zu ihrem Hash passen, nennt die Datei „nicht-enthalten.txt“ im ZIP. Wie das Herunterladen eines einzelnen Originals steht der ZIP-Download nicht im Audit-Log.`,
        "Programme greifen mit einem API-Token zu, das der Inhaber anlegt und widerrufen kann. Ein Token liest Dokumente, mit dem Recht zu schreiben nimmt es zusätzlich Dokumente auf und ordnet sie ein; löschen, bestätigen und Einstellungen ändern kann es nicht. Im Protokoll steht das Token als Akteur.",
        shareCounts.jemals
          ? `Der Inhaber kann das Original eines einzelnen Dokuments per Link an Personen ohne Zugang geben, für 1, 7 oder höchstens 30 Tage (die Datenbank lässt keine längere Frist zu). Über den Link lässt sich nur diese Datei herunterladen, nichts ändern; nach Ablauf, Widerruf oder Löschung des Dokuments gilt er nicht mehr. Gespeichert ist nur ein Hash des Links. Anlegen, Widerruf und jeder Abruf stehen mit Zeitpunkt im Protokoll, ohne IP-Adresse oder andere Angaben zur abrufenden Person. Bisher ${shareCounts.jemals === 1 ? "wurde 1 Link" : `wurden ${shareCounts.jemals} Links`} angelegt, ${shareCounts.aktiv} ${shareCounts.aktiv === 1 ? "gilt" : "gelten"} derzeit.`
          : "",
      ].filter(Boolean),
      liste: [
        ...accessDescriptions,
        ...tokens
          .filter((t) => !t.widerrufenAm)
          .map(
            (t) =>
              `API-Token „${t.name}“: ${t.recht === "schreiben" ? "liest, nimmt auf und ordnet ein" : "liest"}, seit ${tag(new Date(t.erstelltAm))}`,
          ),
      ],
    },
    abschnitt("7. Betrieb und Datensicherung", {
      absaetze: [
        "Belegt läuft als Server mit PostgreSQL-Datenbank und einem Verzeichnis für die Dateien; der Abruf der Postfächer läuft in einem eigenen Prozess.",
        ...operationsDetails.absaetze,
        ...describeBackup(backup),
        ...notificationDescription,
      ],
      luecken: operationsDetails.luecken,
    }),
    abschnitt("8. Papierbelege und Scannen", paperDetails),
    ...(supplementaryParagraphs.length ? [abschnitt("9. Ergänzungen", { absaetze: supplementaryParagraphs })] : []),
  ];

  return assembleDocumentation({
    titel: settings.firma ? `Verfahrensdokumentation ${settings.firma}` : "Verfahrensdokumentation",
    stand: { datum: tag(now), programm: "Belegt", version },
    abschnitte: sections,
  });
}
