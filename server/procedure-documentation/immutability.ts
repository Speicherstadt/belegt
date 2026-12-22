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
const SEALED_RECORDS = [
  "Dokumente, ab dem Einfügen",
  "Archivnummern, ab dem Einfügen",
  "Einordnungen mit Art, Frist und dem Namen des Korrespondenten beim Einordnen, ab dem Einfügen",
  "Mails und die Verknüpfung ihrer Anhänge, ab dem Einfügen",
  "Löschnachweise, sobald die Löschung bestätigt ist",
  "Verknüpfungen abgeleiteter Dokumente mit ihrer Quelle, ab dem Einfügen",
  "Ergebnisse je Dokument eines Imports aus Paperless-ngx, ab dem Einfügen",
  "Zeitstempel zum Kopf der Kette, ab dem Einfügen",
];

export function describeImmutability({
  permissions,
  auditHead,
  objectLock,
  s3Encrypted = false,
  timestamp,
  findingCount,
  lastAudit,
}: {
  permissions: { paragraph: string; list: string[] };
  auditHead: { seq: number; hash: string } | null;
  objectLock: boolean;
  s3Encrypted?: boolean;
  timestamp?: { dienst: string; zeit: Date; seq: number };
  /** Befunde der Prüfung von Kette, Kopf, Siegeln und Abgleich, gerechnet bei Erstellung des Dokuments */
  findingCount: number;
  /** Der letzte gespeicherte Lauf der täglichen Prüfung (server/pruefung/kette.ts), null vor dem ersten */
  lastAudit: Kettenpruefung | null;
}): VerfahrensdokuAbschnitt {
  const coreSection = kernAbschnitt("4. Unveränderbarkeit und Nachvollziehbarkeit", {
    versiegelt: SEALED_RECORDS,
    pruefwert: auditHead,
    dokumente: true,
    dateien: true,
  });
  const storage = objectLock
    ? `Die Dateien liegen in einem S3-Bucket mit Object Lock im Modus COMPLIANCE: Bis zum Ende der längsten Frist ihrer Dokumente kann sie niemand ändern oder löschen, auch nicht mit dem Schlüssel des Kontos.${
        s3Encrypted
          ? " Vor dem Hochladen verschlüsselt Belegt jedes Original clientseitig mit AES-256-GCM (eigener Datenschlüssel je Objekt, geschützt mit dem konfigurierten S3-Schlüssel); beim Lesen und Prüfen wird entschlüsselt und gegen den Klartext-Hash verglichen."
          : ""
      }`
    : "Die Dateien liegen im Dateisystem des Servers.";
  const audit = [
    "Aufrufen lässt sie sich unter „Prüfung“; dort vergleicht sie auf Wunsch auch jede Datei mit ihrem Hash.",
    `Der Worker prüft Kette, Kopf, Siegel und Abgleich einmal am Tag und hält jeden Lauf mit Zeitpunkt, Ergebnis, Befunden und Zahl der Einträge in einer Tabelle fest, die nur anwächst; die Startseite zeigt den letzten Lauf, meldet er Befunde, geht eine Benachrichtigung hinaus, und der Inhaber kann einen Lauf sofort starten. ${
      lastAudit
        ? `Der letzte gespeicherte Lauf vom ${tagInDeutschland(new Date(lastAudit.geprueftAm))} meldete ${lastAudit.ok ? "keine Befunde" : countLabel(lastAudit.befunde, "Befund", "Befunde")}.`
        : "Ein gespeicherter Lauf liegt noch nicht vor."
    }`,
    timestamp
      ? `Einmal am Tag lässt Belegt den Kopf der Kette von einem Zeitstempeldienst nach RFC 3161 bestätigen (${timestamp.dienst}); der letzte Zeitstempel vom ${tagInDeutschland(timestamp.zeit)} belegt den Stand bis Eintrag ${timestamp.seq}.`
      : "",
    findingCount === 0
      ? "Bei Erstellung dieses Dokuments meldete die Prüfung von Kette, Kopf, Siegeln und Abgleich keine Befunde."
      : `Bei Erstellung dieses Dokuments meldete die Prüfung von Kette, Kopf, Siegeln und Abgleich ${findingCount === 1 ? "einen Befund" : `${findingCount} Befunde`}.`,
  ];
  // Hinter den Kerntext, zu dem sie gehören; die Tests prüfen, dass jeder Satz im Dokument steht
  const paragraphs = coreSection.absaetze.flatMap((a) => {
    if (a.startsWith(KERN_TEXTE.siegel)) return [a, permissions.paragraph];
    if (a === KERN_TEXTE.dateien) return [a, storage];
    if (a === KERN_TEXTE.pruefungMitDokument) return [a, ...audit];
    return [a];
  });
  return abschnitt(coreSection.titel, {
    absaetze: paragraphs,
    liste: [...(coreSection.liste ?? []), ...permissions.list],
  });
}
