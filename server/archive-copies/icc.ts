/*
 * Ein sRGB-Farbprofil (ICC v2, Monitor, RGB → XYZ) für den OutputIntent der Archivfassung (PDF/A-2, ISO 19005-2
 * 6.2.3). Belegt schreibt es selbst, statt eine fremde Profildatei mitzuliefern: Primärfarben und Kennlinie stehen in
 * IEC 61966-2-1 (sRGB), die Farborte der Primärfarben auf D50 angepasst (Bradford) wie im Profil des ICC
 * (https://www.color.org/srgbprofiles.xalter); der Aufbau folgt ICC.1:2001-04 (Kopf, Tag-Tabelle, desc, cprt, wtpt,
 * rXYZ/gXYZ/bXYZ, rTRC/gTRC/bTRC).
 */

const D50 = [0.9642, 1.0, 0.8249];
const RED = [0.43607, 0.22249, 0.01392];
const GREEN = [0.38515, 0.71687, 0.09708];
const BLUE = [0.14307, 0.06061, 0.7141];

const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u16 = (n: number) => [(n >>> 8) & 255, n & 255];
/** s15Fixed16Number */
const fixedPoint = (x: number) => u32(Math.round(x * 65536) >>> 0);
const xyz = (w: number[]) => [...ascii("XYZ "), 0, 0, 0, 0, ...w.flatMap(fixedPoint)];

/** Kennlinie von sRGB (Gerätewert → linear) als Tabelle mit 1024 Stützstellen */
function toneCurve(): number[] {
  const n = 1024;
  const values: number[] = [];
  for (let i = 0; i < n; i++) {
    const c = i / (n - 1);
    const linear = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    values.push(...u16(Math.round(linear * 65535)));
  }
  return [...ascii("curv"), 0, 0, 0, 0, ...u32(n), ...values];
}

/** textDescriptionType: ASCII, dazu leere Unicode- und ScriptCode-Fassung */
function descriptionTag(text: string): number[] {
  return [
    ...ascii("desc"),
    ...[0, 0, 0, 0],
    ...u32(text.length + 1),
    ...ascii(text),
    0,
    ...u32(0),
    ...u32(0),
    ...u16(0),
    0,
    ...new Array<number>(67).fill(0),
  ];
}

const textTag = (text: string) => [...ascii("text"), 0, 0, 0, 0, ...ascii(text), 0];

let profile: Uint8Array | undefined;

/** Das Profil als Bytes; einmal erzeugt */
export function srgbProfile(): Uint8Array {
  if (profile) return profile;
  const trc = toneCurve();
  const tags: [string, number[]][] = [
    ["desc", descriptionTag("sRGB IEC61966-2.1")],
    ["cprt", textTag("No copyright, use freely")],
    ["wtpt", xyz(D50)],
    ["rXYZ", xyz(RED)],
    ["gXYZ", xyz(GREEN)],
    ["bXYZ", xyz(BLUE)],
    ["rTRC", trc],
  ];
  // Die drei Kennlinien sind gleich; gTRC und bTRC zeigen auf dieselben Daten wie rTRC (ICC.1, 6.1: erlaubt)
  const table: number[] = [];
  const data: number[] = [];
  const dataStart = 128 + 4 + (tags.length + 2) * 12;
  const locations: Record<string, [number, number]> = {};
  for (const [name, content] of tags) {
    locations[name] = [dataStart + data.length, content.length];
    data.push(...content);
    while (data.length % 4) data.push(0);
  }
  for (const name of ["desc", "cprt", "wtpt", "rXYZ", "gXYZ", "bXYZ", "rTRC", "gTRC", "bTRC"]) {
    const [offset, length] = locations[name === "gTRC" || name === "bTRC" ? "rTRC" : name]!;
    table.push(...ascii(name), ...u32(offset), ...u32(length));
  }
  const size = dataStart + data.length;
  const header = [
    ...u32(size),
    ...u32(0),
    ...[0x02, 0x10, 0, 0],
    ...ascii("mntr"),
    ...ascii("RGB "),
    ...ascii("XYZ "),
    // Datum: 2026-01-01 00:00:00
    ...u16(2026),
    ...u16(1),
    ...u16(1),
    ...u16(0),
    ...u16(0),
    ...u16(0),
    ...ascii("acsp"),
    ...new Array<number>(4 * 4 + 8 + 4).fill(0),
    ...D50.flatMap(fixedPoint),
    ...new Array<number>(48).fill(0),
  ];
  profile = new Uint8Array([...header, ...u32(tags.length + 2), ...table, ...data]);
  return profile;
}
