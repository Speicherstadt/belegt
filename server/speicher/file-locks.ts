import type { Dateispeicher } from "@speicherstadt/gobd-kern/dateispeicher";
import { sql } from "drizzle-orm";
import type { Tx } from "../db/akteur.ts";

/*
 * Eine Datei gehört allen Dokumenten mit demselben Hash. Aufnahme und Entfernen laufen deshalb je Hash nacheinander:
 * Sonst entfernte eine Löschung die Datei, die eine Aufnahme gerade vorgefunden hat.
 *
 * Reihenfolge der Sperren gegen Deadlocks: zuerst alle Hashes (sortiert), dann die Hash-Kette, also vor der ersten
 * Zeile mit Eintrag im Audit-Log (drizzle/0073_loeschung_reihenfolge.sql). Unter der Kette, auf die alle warten, fragt
 * Belegt den Speicher nicht.
 */

/** Sperre je Hash bis zum Ende der Transaktion: Wer dieselbe Datei aufnimmt oder entfernt, wartet */
export async function hashSperren(tx: Tx, sha256: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`belegt_datei:${sha256}`}, 0))`);
}

/**
 * Sperrt die Hashes neuer Originale und stellt sicher, dass ihre Dateien im Speicher liegen. Der Aufrufer hat sie schon
 * vor der Transaktion gespeichert, damit hier fast nur nachgesehen wird; eine inzwischen entfernte kommt neu hinein.
 */
export async function keepFiles(
  tx: Tx,
  speicher: Dateispeicher,
  files: { sha256: string; bytes: Uint8Array }[],
): Promise<void> {
  const unique = new Map(files.map((f) => [f.sha256, f.bytes]));
  const hashes = [...unique.keys()].sort();
  for (const sha256 of hashes) await hashSperren(tx, sha256);
  for (const sha256 of hashes) await speicher.speichern(unique.get(sha256)!);
}
