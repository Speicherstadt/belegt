import {
  abschnitt,
  KERN_TEXTE,
  kernAbschnitt,
  tagInDeutschland,
  type VerfahrensdokuAbschnitt,
} from "@speicherstadt/gobd-kern/verfahrensdoku";
import { countLabel } from "../../shared/count.ts";
import type { Kettenpruefung } from "../pruefung/kette.ts";

/**
 * Abschnitt 4 der Verfahrensdokumentation: Sperren, Audit-Log, Hash-Kette, Siegel, Prüfung, Prüfwert und Dateispeicher
 * mit den Texten des GoBD-Kerns (kernAbschnitt). Belegt nutzt dessen SQL-Vorlage unverändert (drizzle/0000_gobd_kern.sql),
 * mit Siegeln über Dokumente seit der Umstellung (drizzle/0060_siegel_dokumente.sql), und den Dateispeicher des Kerns oder einen S3-Speicher mit denselben Zusagen (SHA-256 als Schlüssel, beim Lesen
 * geprüft). Was nur Belegt betrifft, steht hinter dem Kerntext, zu dem es gehört: Rechte der Anmeldung je Art von
 * Tabelle, Ort der Dateien, wo die Prüfung aufgerufen wird, tägliche gespeicherte Prüfung, Zeitstempel und Befunde bei
 * Erstellung.
 */

/** Versiegelte Tabellen (belegt_seal_table in den Migrationen), in Worten */
const VERSIEGELT = [
  "Dokumente, ab dem Einfügen",
  "Archivnummern, ab dem Einfügen",
  "Einordnungen mit Art, Frist und dem Namen des Korrespondenten beim Einordnen, ab dem Einfügen",
  "Mails mit einer Prüfsumme ihres Textes und die Verknüpfung ihrer Anhänge, ab dem Einfügen",
  "Zustellungen über das SMTP-Journal mit den Empfängern des Umschlags, ab dem Einfügen",
  "Löschnachweise, sobald die Löschung bestätigt ist",
  "Verknüpfungen abgeleiteter Dokumente mit ihrer Quelle, ab dem Einfügen",
  "Ergebnisse je Dokument eines Imports aus Paperless-ngx, ab dem Einfügen",
  "Zeitstempel zum Kopf der Kette, ab dem Einfügen",
];

export function unveraenderbarkeit({
  rechte,
  pruefwert,
  objektsperre,
  s3Verschluesselt = false,
  stempel,
  befunde,
  letzterLauf,
}: {
  rechte: { absatz: string; liste: string[] };
  pruefwert: { seq: number; hash: string } | null;
  objektsperre: boolean;
  s3Verschluesselt?: boolean;
  stempel?: { dienst: string; zeit: Date; seq: number };
  /** Befunde der Prüfung von Kette, Kopf, Siegeln und Abgleich, gerechnet bei Erstellung des Dokuments */
  befunde: number;
  /** Der letzte gespeicherte Lauf der täglichen Prüfung (server/pruefung/kette.ts), null vor dem ersten */
  letzterLauf: Kettenpruefung | null;
}): VerfahrensdokuAbschnitt {
  const kern = kernAbschnitt("4. Unveränderbarkeit und Nachvollziehbarkeit", {
    versiegelt: VERSIEGELT,
    pruefwert,
    dokumente: true,
    dateien: true,
  });
  const speicher = objektsperre
    ? `Die Dateien liegen in einem S3-Bucket mit Object Lock im Modus COMPLIANCE: Bis zum Ende der längsten Frist ihrer Dokumente kann sie niemand ändern oder löschen, auch nicht mit dem Schlüssel des Kontos.${
        s3Verschluesselt
          ? " Vor dem Hochladen verschlüsselt Belegt jedes Original clientseitig mit AES-256-GCM (eigener Datenschlüssel je Objekt, geschützt mit dem konfigurierten S3-Schlüssel); beim Lesen und Prüfen wird entschlüsselt und gegen den Klartext-Hash verglichen."
          : ""
      }`
    : "Die Dateien liegen im Dateisystem des Servers.";
  const pruefung = [
    "Aufrufen lässt sie sich unter „Prüfung“; dort vergleicht sie auf Wunsch auch jede Datei mit ihrem Hash.",
    "Den Text einer Mail vergleicht sie mit seiner versiegelten Prüfsumme: Ist er verändert oder ohne bestätigte Löschung verschwunden, ist das ein Befund.",
    `Der Worker prüft Kette, Kopf, Siegel und Abgleich einmal am Tag und hält jeden Lauf mit Zeitpunkt, Ergebnis, Befunden und Zahl der Einträge in einer Tabelle fest, die nur anwächst; die Startseite zeigt den letzten Lauf, meldet er Befunde, geht eine Benachrichtigung hinaus, und der Inhaber kann einen Lauf sofort starten. ${
      letzterLauf
        ? `Der letzte gespeicherte Lauf vom ${tagInDeutschland(new Date(letzterLauf.geprueftAm))} meldete ${letzterLauf.ok ? "keine Befunde" : countLabel(letzterLauf.befunde, "Befund", "Befunde")}.`
        : "Ein gespeicherter Lauf liegt noch nicht vor."
    }`,
    stempel
      ? `Einmal am Tag lässt Belegt den Kopf der Kette von einem Zeitstempeldienst nach RFC 3161 bestätigen (${stempel.dienst}); der letzte Zeitstempel vom ${tagInDeutschland(stempel.zeit)} belegt den Stand bis Eintrag ${stempel.seq}.`
      : "",
    befunde === 0
      ? "Bei Erstellung dieses Dokuments meldete die Prüfung von Kette, Kopf, Siegeln und Abgleich keine Befunde."
      : `Bei Erstellung dieses Dokuments meldete die Prüfung von Kette, Kopf, Siegeln und Abgleich ${befunde === 1 ? "einen Befund" : `${befunde} Befunde`}.`,
  ];
  // Hinter den Kerntext, zu dem sie gehören; die Tests prüfen, dass jeder Satz im Dokument steht
  const absaetze = kern.absaetze.flatMap((a) => {
    if (a.startsWith(KERN_TEXTE.siegel)) return [a, rechte.absatz];
    if (a === KERN_TEXTE.dateien) return [a, speicher];
    if (a === KERN_TEXTE.pruefungMitDokument) return [a, ...pruefung];
    return [a];
  });
  return abschnitt(kern.titel, { absaetze, liste: [...(kern.liste ?? []), ...rechte.liste] });
}
