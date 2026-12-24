/**
 * Namen der Einträge direkt unter der Wurzel einer Compound File ([MS-CFB] 2.2 Kopf, 2.3 FAT, 2.6 Verzeichnis).
 * Nur diese sagen, welche Anwendung die Datei schrieb; tiefer liegen eingebettete Objekte und Anhänge, etwa ein
 * Word-Dokument in einer Excel-Datei oder einer Outlook-Mail. Null, wenn die Datei kaputt ist.
 */

const NO_SECTOR = 0xffffffff;
const END_OF_CHAIN = 0xfffffffe;
const MAX_DIRECTORY_ENTRIES = 100_000;

export function cfbRootEntryNames(bytes: Uint8Array): string[] | null {
  try {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const shift = v.getUint16(0x1e, true);
    if (shift !== 9 && shift !== 12) return null;
    const sectorSize = 1 << shift;
    const entriesPerSector = sectorSize / 4;
    const sectorOffset = (n: number) => (n + 1) * sectorSize;
    const maxSectors = Math.floor(bytes.length / sectorSize);

    // Wo die FAT liegt: 109 Einträge im Kopf, der Rest in einer Kette von DIFAT-Sektoren (2.5)
    const fatSectors: number[] = [];
    for (let i = 0; i < 109; i++) fatSectors.push(v.getUint32(0x4c + 4 * i, true));
    for (let n = v.getUint32(0x44, true), i = 0; n < END_OF_CHAIN && i < maxSectors; i++) {
      for (let j = 0; j < entriesPerSector - 1; j++) fatSectors.push(v.getUint32(sectorOffset(n) + 4 * j, true));
      n = v.getUint32(sectorOffset(n) + sectorSize - 4, true);
    }
    const nextSector = (n: number) => {
      const fs = fatSectors[Math.floor(n / entriesPerSector)];
      if (fs === undefined || fs >= END_OF_CHAIN) return END_OF_CHAIN;
      return v.getUint32(sectorOffset(fs) + 4 * (n % entriesPerSector), true);
    };

    const entries: { name: string; left: number; right: number; child: number }[] = [];
    for (let n = v.getUint32(0x30, true), i = 0; n < END_OF_CHAIN && i < maxSectors; n = nextSector(n), i++) {
      for (let j = 0; j < sectorSize / 128 && entries.length < MAX_DIRECTORY_ENTRIES; j++) {
        const o = sectorOffset(n) + 128 * j;
        const nameLength = Math.min(v.getUint16(o + 0x40, true), 64);
        entries.push({
          name: Buffer.from(bytes.subarray(o, o + Math.max(nameLength - 2, 0))).toString("utf16le"),
          left: v.getUint32(o + 0x44, true),
          right: v.getUint32(o + 0x48, true),
          child: v.getUint32(o + 0x4c, true),
        });
      }
    }

    // Die Kinder eines Storages bilden einen Baum über links und rechts (2.6.4)
    const names: string[] = [];
    const seen = new Set<number>();
    const pending = [entries[0]?.child ?? NO_SECTOR];
    while (pending.length) {
      const i = pending.pop()!;
      const e = entries[i];
      if (!e || seen.has(i)) continue;
      seen.add(i);
      names.push(e.name);
      pending.push(e.left, e.right);
    }
    return names;
  } catch {
    // RangeError: ein Zeiger zeigt hinter das Ende der Datei
    return null;
  }
}
