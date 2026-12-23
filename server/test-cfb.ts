/**
 * Baut eine kleine, gültige Compound File (MS-CFB, Version 3, Sektoren zu 512 Bytes) für Tests: Kopf, ein Sektor FAT,
 * das Verzeichnis und am Ende optional Daten eines Streams. Geschwister hängen als Kette am rechten Zeiger.
 */
export interface CfbEntry {
  name: string;
  /** 1 Storage, 2 Stream */
  type: 1 | 2;
  children?: CfbEntry[];
  /** Inhalt des Streams; landet in eigenen Sektoren hinter dem Verzeichnis */
  data?: Uint8Array;
}

const NONE = 0xffffffff;
const END = 0xfffffffe;
const FAT_SECTOR = 0xfffffffd;

export function cfbFile(root: CfbEntry[]): Uint8Array {
  const flat: { e: CfbEntry | null; child: number; right: number }[] = [{ e: null, child: NONE, right: NONE }];
  const append = (children: CfbEntry[], parent: number) => {
    let previous = -1;
    for (const k of children) {
      const i = flat.length;
      flat.push({ e: k, child: NONE, right: NONE });
      if (previous < 0) flat[parent]!.child = i;
      else flat[previous]!.right = i;
      previous = i;
      if (k.children) append(k.children, i);
    }
  };
  append(root, 0);

  const directorySectors = Math.ceil(flat.length / 4);
  const data = flat.map((f) => f.e?.data ?? new Uint8Array(0));
  const dataSectors = data.map((d) => Math.ceil(d.length / 512));
  const sectors = 1 + directorySectors + dataSectors.reduce((a, b) => a + b, 0);
  if (sectors > 128) throw new Error("Test-CFB zu groß");
  const b = new Uint8Array(512 * (1 + sectors));
  const v = new DataView(b.buffer);
  b.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  v.setUint16(0x18, 0x3e, true);
  v.setUint16(0x1a, 3, true);
  v.setUint16(0x1c, 0xfffe, true);
  v.setUint16(0x1e, 9, true);
  v.setUint16(0x20, 6, true);
  v.setUint32(0x2c, 1, true);
  v.setUint32(0x30, 1, true);
  v.setUint32(0x38, 4096, true);
  v.setUint32(0x3c, END, true);
  v.setUint32(0x44, END, true);
  for (let i = 0; i < 109; i++) v.setUint32(0x4c + 4 * i, i === 0 ? 0 : NONE, true);

  const sectorOffset = (n: number) => 512 * (n + 1);
  const fat = (n: number, value: number) => v.setUint32(sectorOffset(0) + 4 * n, value, true);
  for (let n = 0; n < 128; n++) fat(n, NONE);
  fat(0, FAT_SECTOR);
  for (let n = 1; n <= directorySectors; n++) fat(n, n === directorySectors ? END : n + 1);

  let nextFree = 1 + directorySectors;
  flat.forEach((f, i) => {
    const o = sectorOffset(1 + Math.floor(i / 4)) + 128 * (i % 4);
    const name = f.e?.name ?? "Root Entry";
    b.set(Buffer.from(`${name}\0`, "utf16le"), o);
    v.setUint16(o + 0x40, (name.length + 1) * 2, true);
    b[o + 0x42] = f.e?.type ?? 5;
    b[o + 0x43] = 1;
    v.setUint32(o + 0x44, NONE, true);
    v.setUint32(o + 0x48, f.right, true);
    v.setUint32(o + 0x4c, f.child, true);
    v.setUint32(o + 0x74, END, true);
    const d = data[i]!;
    if (d.length) {
      v.setUint32(o + 0x74, nextFree, true);
      v.setUint32(o + 0x78, d.length, true);
      b.set(d, sectorOffset(nextFree));
      for (let s = 0; s < dataSectors[i]!; s++) fat(nextFree + s, s === dataSectors[i]! - 1 ? END : nextFree + s + 1);
      nextFree += dataSectors[i]!;
    }
  });
  // Leere Einträge im letzten Verzeichnissektor
  for (let i = flat.length; i < directorySectors * 4; i++) {
    const o = sectorOffset(1 + Math.floor(i / 4)) + 128 * (i % 4);
    for (const off of [0x44, 0x48, 0x4c]) v.setUint32(o + off, NONE, true);
  }
  return b;
}
