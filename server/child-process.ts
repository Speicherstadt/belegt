import { type ChildProcessWithoutNullStreams, execFile, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";

/*
 * Prozesse, die fremde Dateien lesen (Office, Bilder, pdf-lib, Tesseract), mit denselben Grenzen wie der
 * Arbeitsprozess von @speicherstadt/pdf (dort worker-process.ts): Sie erben nichts von der App, und wer zu viel
 * Speicher belegt, wird beendet. Ein Fehler in einer Bibliothek kommt so nicht an Datenbank-URL und Schlüssel.
 */

/** Höchstens so viel Arbeitsspeicher je Prozess; gemessen: rund 0,9 GiB für ein Bild mit 50 Millionen Bildpunkten */
export const MAX_MEMORY_BYTES = 2048 * 1024 * 1024;
const MEMORY_CHECK_MS = 100;

/** Mehr sieht ein Kind von der Umgebung nicht: Sprachen, Sprachdaten und Threads der Texterkennung */
const PASSED_VARIABLES = ["PATH", "OCR_SPRACHEN", "TESSDATA_PREFIX", "OMP_THREAD_LIMIT"];

export const childEnv = (source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv =>
  Object.fromEntries(PASSED_VARIABLES.flatMap((name) => (source[name] ? [[name, source[name]]] : [])));

/** Startet ein Programm ohne die Umgebung der App; mit group in einer eigenen Prozessgruppe */
export const spawnIsolated = (
  program: string,
  args: string[],
  { group = false } = {},
): ChildProcessWithoutNullStreams =>
  // Kein Speicherabzug: der eines abgestürzten Bun-Prozesses hat mehrere GB
  spawn("/bin/sh", ["-c", 'ulimit -c 0 && exec "$@"', "sh", program, ...args], {
    env: childEnv(),
    // Bun liest .env und bunfig.toml aus dem Ordner, in dem es startet: nicht dem der App (Geheimnisse) und nicht dem
    // für temporäre Dateien (dort kann jeder schreiben)
    cwd: "/",
    detached: group,
  });

/** Belegter Speicher eines Prozesses: /proc unter Linux, sonst ps; null, wenn es ihn nicht mehr gibt */
async function residentBytes(pid: number): Promise<number | null> {
  if (process.platform === "linux") {
    const status = await readFile(`/proc/${pid}/status`, "utf8").catch(() => "");
    const kib = /^VmRSS:\s+(\d+) kB$/m.exec(status)?.[1];
    return kib ? Number(kib) * 1024 : null;
  }
  return new Promise((resolve) => {
    execFile("ps", ["-o", "rss=", "-p", String(pid)], (err, out) => resolve(err ? null : Number(out) * 1024 || null));
  });
}

/** Misst den Speicher eines Prozesses, bis das Ergebnis aufgerufen wird, und meldet, wenn er über der Grenze liegt */
export function watchMemory(pid: number | undefined, maxBytes: number, exceeded: () => void): () => void {
  if (pid === undefined) return () => {};
  const stopped = new AbortController();
  const timer = setInterval(async () => {
    const bytes = await residentBytes(pid);
    if (!stopped.signal.aborted && bytes !== null && bytes > maxBytes) exceeded();
  }, MEMORY_CHECK_MS);
  return () => {
    stopped.abort();
    clearInterval(timer);
  };
}
