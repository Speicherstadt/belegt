import type { Speichereintrag } from "@speicherstadt/gobd-kern/dateispeicher";
import { sql } from "drizzle-orm";
import type { Finding, UnusedFiles } from "../../shared/api/operations.ts";
import type { Datenbank } from "../db/client.ts";
import type { Umgebung } from "./dokumente.ts";

/** So alt muss eine Datei sein, um als ohne Dokument zu gelten: Eine laufende Aufnahme speichert sie vor der Zeile */
const GRACE_MS = 86_400_000;
const MAX_NAMES = 20;

/** Was dateispeicher (Kern) und s3Speicher zusätzlich können */
interface ListableStore {
  name(sha256: string): string;
  auflisten(): AsyncIterable<Speichereintrag | { art: "objekt"; name: string; geaendert: Date }>;
}

const isDeleted = async (db: Datenbank, id: string) =>
  (await db.execute(sql`select 1 from loeschungen where dokument_id = ${id} and bestaetigt_am is not null`)).length > 0;

/**
 * Prüft jede Datei im Speicher gegen ihren Hash: fehlt sie oder passt sie nicht mehr, ist das ein Befund. Gelöschte
 * Dokumente haben keine Datei mehr und zählen nicht, auch wenn sie erst während der Prüfung gelöscht werden. Liest jede
 * Datei einmal; bei vielen Dokumenten dauert das.
 */
export async function checkFiles(
  { db, speicher }: Umgebung,
  maxBefunde = 100,
): Promise<{ geprueft: number; befunde: Finding[]; ohneDokument?: UnusedFiles }> {
  const zeilen = await db.execute<{ id: string; sha256: string }>(sql`
    select d.id, d.sha256 from dokumente d
     where not exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null)
     order by d.eingegangen_am, d.id`);
  const befunde: Finding[] = [];
  const schonGeprueft = new Map<string, string | null>();
  for (const z of zeilen) {
    if (!schonGeprueft.has(z.sha256)) {
      schonGeprueft.set(
        z.sha256,
        await speicher.laden(z.sha256).then(
          () => null,
          (err: { code?: string }) => (err?.code === "ENOENT" ? "Datei fehlt" : "Datei passt nicht zu ihrem Hash"),
        ),
      );
    }
    const befund = schonGeprueft.get(z.sha256);
    if (befund && befunde.length < maxBefunde && !(await isDeleted(db, z.id)))
      befunde.push({ art: "datei", tabelle: "dokumente", zeile: z.id, seq: null, befund });
  }
  // Darf Belegt den Speicher nicht auflisten (Rechte am Bucket), bleibt die Prüfung der Originale gültig
  const ohneDokument =
    "auflisten" in speicher
      ? await unusedFiles(db, speicher as unknown as ListableStore).catch((err) => {
          console.error(`Speicher nicht aufgelistet: ${err instanceof Error ? err.message : err}`);
          return null;
        })
      : null;
  return { geprueft: zeilen.length, befunde, ...(ohneDokument ? { ohneDokument } : {}) };
}

/** Namen der Dateien, die im Speicher liegen sollen: zu einem Dokument oder zum Entfernen vorgemerkt */
async function expectedNames(db: Datenbank, store: ListableStore): Promise<Set<string>> {
  const rows = await db.execute<{ sha256: string }>(sql`
    select d.sha256 from dokumente d
     where not exists (select 1 from loeschungen l where l.dokument_id = d.id and l.bestaetigt_am is not null)
    union select sha256 from offene_entfernungen`);
  return new Set([...rows].map((r) => store.name(r.sha256)));
}

/**
 * Dateien, zu denen kein Dokument gehört, etwa nach einer abgebrochenen Aufnahme oder aus einer Löschung, deren Prozess
 * vor dem Entfernen endete. Kein Befund, denn am Archiv fehlt nichts; Belegt nennt sie und löscht sie nicht von selbst.
 */
async function unusedFiles(db: Datenbank, store: ListableStore): Promise<UnusedFiles> {
  const before = await expectedNames(db, store);
  const limit = Date.now() - GRACE_MS;
  const candidates: string[] = [];
  for await (const e of store.auflisten()) {
    const name = e.art === "datei" ? store.name(e.sha256) : e.name;
    if (!before.has(name) && e.geaendert.getTime() < limit) candidates.push(name);
  }
  // Noch einmal nachsehen: Während des Auflistens kann ein Dokument mit genau dieser Datei dazugekommen sein
  const after = candidates.length ? await expectedNames(db, store) : before;
  const names = candidates.filter((name) => !after.has(name)).sort();
  return { anzahl: names.length, namen: names.slice(0, MAX_NAMES) };
}
