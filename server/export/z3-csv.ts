import type { BeschriebeneTabelle } from "@speicherstadt/gobd-kern/beschreibung";

/* CSV für den Datenträger: Semikolon, CRLF und ein BOM, damit Excel die Umlaute erkennt */

type CsvRow = (string | number | null)[];

const BOM = "﻿";
const LINE_ENDING = "\r\n";

/** RFC 4180 mit Semikolon: Felder mit Trenner, Anführungszeichen oder Umbruch kommen in Anführungszeichen */
const csvField = (value: string | number | null | undefined): string => {
  const text = value == null ? "" : String(value);
  return /[;"\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export const columnNames = (t: BeschriebeneTabelle) => t.spalten.map((s) => s.name);

/** Zeilen mit Umbruch am Ende; eine große Tabelle entsteht so in Blöcken (z3-audit.ts) */
export const csvLines = (rows: CsvRow[]): string => rows.map((z) => z.map(csvField).join(";") + LINE_ENDING).join("");

export const csvHeader = (header: string[]): string => BOM + csvLines([header]);

export const csv = (header: string[], rows: CsvRow[]): string => csvHeader(header) + csvLines(rows);
