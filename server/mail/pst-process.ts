import { fileURLToPath } from "node:url";
import { MAX_MEMORY_BYTES, spawnIsolated, watchMemory } from "../child-process.ts";
import type { Unlesbar } from "./pst.ts";

/*
 * Liest eine Outlook-Datei (PST, OST) in einem eigenen Prozess (pst-child.ts): pst-extractor liest ohne Pause, und eine
 * beschädigte Datei hielte sonst den ganzen Server auf. Die Datei geht über stdin an das Kind, die Mails kommen einzeln
 * über stdout zurück. Liest der Server nicht weiter, weil er eine Mail gerade ablegt, wartet das Kind; so liegen nie
 * alle Mails zugleich im Speicher.
 */

/** Eine Nachricht des Kindes: ein Byte Art, vier Bytes Zahl; bei einer Mail ist die Zahl ihre Länge, und sie folgt */
export const FRAME = { progress: 0, unreadable: 1, mail: 2, end: 3 } as const;
export const HEADER_BYTES = 5;
/** Größere Mails gibt das Kind nicht weiter; aus einer Datei mit 100 MB entstehen höchstens etwa 140 MB (Base64) */
export const MAX_MAIL_BYTES = 256 * 1024 * 1024;

/** So lange darf das Kind schweigen; gemessen: unter einer Sekunde bei 100 MB und 30.000 Mails */
const STALL_MS = 30_000;
const CHILD = fileURLToPath(new URL("./pst-child.ts", import.meta.url));

/** Liest genau n Bytes; null, wenn der Strom vorher endet */
function byteReader(next: () => Promise<IteratorResult<Buffer, unknown>>) {
  const chunks: Buffer[] = [];
  return async (n: number): Promise<Buffer | null> => {
    while (chunks.reduce((sum, c) => sum + c.length, 0) < n) {
      const chunk = await next();
      if (chunk.done) return null;
      chunks.push(chunk.value);
    }
    const [first, ...others] = chunks.splice(0);
    const all = others.length ? Buffer.concat([first!, ...others]) : (first ?? Buffer.alloc(0));
    if (all.length > n) chunks.push(all.subarray(n));
    return all.subarray(0, n);
  };
}

export interface PstReading {
  /** Meldet, wie viele Mails oder Ordner nicht lesbar waren */
  unlesbar: Unlesbar;
  /** Das Lesen endete vor dem Ende der Datei; die Mails bis dahin sind gekommen */
  aborted: (reason: string) => void;
  script?: string;
  stallMs?: number;
  maxMemory?: number;
}

/** Jede Mail der Outlook-Datei als .eml, wie readPstMessages, aber in einem eigenen Prozess */
export async function* pstMailsInChild(
  bytes: Uint8Array,
  { unlesbar, aborted, script = CHILD, stallMs = STALL_MS, maxMemory = MAX_MEMORY_BYTES }: PstReading,
): AsyncGenerator<Uint8Array> {
  const child = spawnIsolated("bun", [script]);
  const limit = new AbortController();
  const kill = () => child.kill("SIGKILL");
  const stop = (reason: string) => {
    if (!limit.signal.aborted) limit.abort(reason);
    kill();
  };
  const stopMeasuring = watchMemory(child.pid, maxMemory, () => stop("zu viel Speicher"));
  // Endet der Server, endet auch das Kind
  process.once("exit", kill);
  child.once("error", () => child.stdout.destroy());
  child.stderr.resume();
  child.stdin.on("error", () => {});
  child.stdin.end(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));

  const output = child.stdout[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  // Die Uhr läuft nur, während der Server auf das Kind wartet, nicht, während er eine Mail ablegt
  const read = byteReader(async () => {
    const timer = setTimeout(() => stop("Stillstand"), stallMs);
    return output.next().finally(() => clearTimeout(timer));
  });
  const reason = () => (limit.signal.aborted ? String(limit.signal.reason) : "vorzeitig beendet");
  try {
    for (;;) {
      const header = await read(HEADER_BYTES);
      if (!header) return aborted(reason());
      const type = header.readUInt8(0);
      const value = header.readUInt32LE(1);
      if (type === FRAME.end) return;
      if (type === FRAME.unreadable) unlesbar(value);
      if (type !== FRAME.mail) continue;
      const mail = value <= MAX_MAIL_BYTES ? await read(value) : null;
      if (!mail) return aborted(reason());
      yield mail;
    }
  } finally {
    stopMeasuring();
    process.off("exit", kill);
    kill();
  }
}
