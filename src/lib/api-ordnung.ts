import type { DateKind, DateRange } from "../../shared/date-range.ts";
import type { MatchAlgorithm } from "../../shared/matching.ts";
import type { Color, FieldType, FieldValue } from "../../shared/organization.ts";
import { ApiFehler, aufruf, json } from "./api-aufruf.ts";
import type { Art } from "./api-dokumente.ts";

/* Tags, Dokumenttypen, Korrespondenten, eigene Felder und die Sammelbearbeitung (docs/api.md) */

/** Zuordnungsregel an Tag, Dokumenttyp oder Korrespondent (shared/matching.ts) */
export interface Abgleich {
  abgleich: MatchAlgorithm;
  abgleichText: string;
  grossKleinEgal: boolean;
}

export interface TagKurz {
  id: string;
  name: string;
  farbe: Color;
}

export interface Tag extends TagKurz, Abgleich {
  anzahl: number;
}

export interface Dokumenttyp extends Abgleich {
  id: string;
  name: string;
  vorgabeArt: Art | null;
  anzahl: number;
}

export interface Korrespondent extends Abgleich {
  id: string;
  name: string;
  anzahl: number;
}

export interface Feld {
  id: string;
  name: string;
  typ: FieldType;
  optionen: string[];
}

/** Tags, Dokumenttyp und Feldwerte eines Dokuments */
export interface Ordnung {
  tags: TagKurz[];
  dokumenttyp: { id: string; name: string; vorgabeArt: Art | null } | null;
  korrespondent: { id: string; name: string } | null;
  felder: { feldId: string; name: string; typ: FieldType; wert: FieldValue }[];
}

/** Änderung an Tags, Dokumenttyp und Feldwerten (POST /api/dokumente/:id/ordnung) */
export interface OrdnungAenderung {
  tagsHinzu?: string[];
  tagsWeg?: string[];
  dokumenttyp?: string | null;
  korrespondent?: string | null;
  felder?: { feldId: string; wert: FieldValue | null }[];
}

/** Einordnung in der Sammelbearbeitung; entstanden „eingang“ nimmt den Tag des Eingangs jedes Dokuments */
export interface SammelEinordnung {
  art: Art;
  entstanden: string;
  freiwilligBis?: string;
  titel?: string;
  korrespondent?: string;
  nurOffene: boolean;
}

export type SammelErgebnis = { id: string; ok: true; eingeordnet: boolean } | { id: string; ok: false; fehler: string };

/** Filter der Archivliste nach Tags, Dokumenttyp, einem Feld und einem Zeitraum (server/ordnung/filter.ts) */
export interface ListenFilter {
  tags: string[];
  /** „alle“: jedes gewählte Tag; „einer“: mindestens eines */
  tagModus: "alle" | "einer";
  /** Ausgeschlossene Tags und „nur ohne Tag“ */
  tagsNicht: string[];
  ohneTags: boolean;
  dokumenttyp: string;
  /** ID eines Korrespondenten, „ohne“ oder leer */
  korrespondent: string;
  feld: { feldId: string; art: "gesetzt" | "enthaelt" | "bereich"; text: string; von: string; bis: string } | null;
  /** Zeitraum nach Entstehung oder Eingang (shared/date-range.ts) */
  datumArt: DateKind;
  zeitraum: DateRange;
  datumVon: string;
  datumBis: string;
}

/** Vorschlag für Tags, Dokumenttyp, Korrespondent und Feldwerte aus einer Regel oder vom Sprachmodell, mit Namen */
export interface OrdnungsVorschlag {
  tags: TagKurz[];
  dokumenttyp: { id: string; name: string } | null;
  korrespondent?: { id: string; name: string } | null;
  felder: { feldId: string; name: string; typ: FieldType; wert: FieldValue }[];
}

export const ordnungApi = {
  ordnen: (id: string, aenderung: OrdnungAenderung) => aufruf<Ordnung>(`/api/dokumente/${id}/ordnung`, json(aenderung)),
  /** Sammelbearbeitung: alles oder nichts; 409 kommt mit dem Ergebnis je Dokument zurück, nicht als Fehler */
  sammeln: async (ids: string[], aenderung: OrdnungAenderung & { einordnung?: SammelEinordnung }) => {
    try {
      return await aufruf<{ ok: boolean; ergebnisse: SammelErgebnis[] }>(
        "/api/dokumente/sammeln",
        json({ ids, ...aenderung }),
      );
    } catch (err) {
      if (err instanceof ApiFehler && err.status === 409 && err.ergebnis) return err.ergebnis;
      throw err;
    }
  },
  tags: () => aufruf<Tag[]>("/api/tags"),
  tagAnlegen: (t: { name: string; farbe: Color } & Partial<Abgleich>) => aufruf<Tag>("/api/tags", json(t)),
  tagAendern: (id: string, t: { name?: string; farbe?: Color } & Partial<Abgleich>) =>
    aufruf<Tag>(`/api/tags/${id}`, { ...json(t), method: "PATCH" }),
  tagLoeschen: (id: string) => aufruf<unknown>(`/api/tags/${id}`, { method: "DELETE" }),
  dokumenttypen: () => aufruf<Dokumenttyp[]>("/api/dokumenttypen"),
  dokumenttypAnlegen: (t: { name: string; vorgabeArt: Art | null } & Partial<Abgleich>) =>
    aufruf<Dokumenttyp>("/api/dokumenttypen", json(t)),
  dokumenttypAendern: (id: string, t: { name?: string; vorgabeArt?: Art | null } & Partial<Abgleich>) =>
    aufruf<Dokumenttyp>(`/api/dokumenttypen/${id}`, { ...json(t), method: "PATCH" }),
  dokumenttypLoeschen: (id: string) => aufruf<unknown>(`/api/dokumenttypen/${id}`, { method: "DELETE" }),
  korrespondenten: () => aufruf<Korrespondent[]>("/api/korrespondenten"),
  korrespondentAnlegen: (k: { name: string } & Partial<Abgleich>) =>
    aufruf<Korrespondent>("/api/korrespondenten", json(k)),
  korrespondentAendern: (id: string, k: { name?: string } & Partial<Abgleich>) =>
    aufruf<Korrespondent>(`/api/korrespondenten/${id}`, { ...json(k), method: "PATCH" }),
  korrespondentLoeschen: (id: string) => aufruf<unknown>(`/api/korrespondenten/${id}`, { method: "DELETE" }),
  /** :id geht in ziel auf */
  zusammenfuehren: (id: string, ziel: string) =>
    aufruf<Korrespondent>(`/api/korrespondenten/${id}/zusammenfuehren`, json({ ziel })),
  felder: () => aufruf<Feld[]>("/api/felder"),
  feldAnlegen: (f: { name: string; typ: FieldType; optionen: string[] }) => aufruf<Feld>("/api/felder", json(f)),
  feldAendern: (id: string, f: { name?: string; optionen?: string[] }) =>
    aufruf<Feld>(`/api/felder/${id}`, { ...json(f), method: "PATCH" }),
  feldLoeschen: (id: string) => aufruf<unknown>(`/api/felder/${id}`, { method: "DELETE" }),
};
