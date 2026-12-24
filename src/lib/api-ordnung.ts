import type {
  BulkResponse,
  BulkResult,
  Correspondent,
  Counted,
  DocumentType,
  Field,
  Matching,
  Ok,
  Organization,
  ResolvedSuggestion,
  Tag as TagRow,
  TagShort,
} from "../../shared/api/organization.ts";
import type { Serialized } from "../../shared/api/serialized.ts";
import type { DateKind, DateRange } from "../../shared/date-range.ts";
import type { Color, FieldType, FieldValue } from "../../shared/organization.ts";
import type { RetentionKind } from "../../shared/retention.ts";
import { ApiFehler, aufruf, json } from "./api-aufruf.ts";

/* Tags, Dokumenttypen, Korrespondenten, eigene Felder und die Sammelbearbeitung (docs/api.md); die Antworttypen
 * kommen aus shared/api/organization.ts */

export type Abgleich = Serialized<Matching>;
export type TagKurz = Serialized<TagShort>;
/** Tag, wie Anlegen und Ändern ihn liefern; die Liste zählt dazu die Dokumente */
export type TagZeile = Serialized<TagRow>;
export type Tag = Serialized<Counted<TagRow>>;
export type DokumenttypZeile = Serialized<DocumentType>;
export type Dokumenttyp = Serialized<Counted<DocumentType>>;
export type KorrespondentZeile = Serialized<Correspondent>;
export type Korrespondent = Serialized<Counted<Correspondent>>;
export type Feld = Serialized<Field>;
/** Tags, Dokumenttyp und Feldwerte eines Dokuments */
export type Ordnung = Serialized<Organization>;
export type SammelErgebnis = Serialized<BulkResult>;
export type OkAntwort = Serialized<Ok>;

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
  art: RetentionKind;
  entstanden: string;
  freiwilligBis?: string;
  titel?: string;
  korrespondent?: string;
  nurOffene: boolean;
}

/** Filter der Archivliste nach Tags, Dokumenttyp, einem Feld, einem Zeitraum und dem Kopf einer Mail (server/ordnung/filter.ts) */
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
  /** Mails nach ihrem Kopf (shared/mail-search.ts) */
  mailFrom: string;
  mailTo: string;
  mailSubject: string;
  mailAttachment: boolean;
}

/** Vorschlag für Tags, Dokumenttyp, Korrespondent und Feldwerte aus einer Regel oder vom Sprachmodell, mit Namen */
export type OrdnungsVorschlag = Serialized<ResolvedSuggestion>;

export const ordnungApi = {
  ordnen: (id: string, aenderung: OrdnungAenderung) => aufruf<Ordnung>(`/api/dokumente/${id}/ordnung`, json(aenderung)),
  /** Sammelbearbeitung: alles oder nichts; 409 kommt mit dem Ergebnis je Dokument zurück, nicht als Fehler */
  sammeln: async (ids: string[], aenderung: OrdnungAenderung & { einordnung?: SammelEinordnung }) => {
    try {
      return await aufruf<Serialized<BulkResponse>>("/api/dokumente/sammeln", json({ ids, ...aenderung }));
    } catch (err) {
      if (err instanceof ApiFehler && err.status === 409 && err.ergebnis) return err.ergebnis;
      throw err;
    }
  },
  tags: () => aufruf<Tag[]>("/api/tags"),
  tagAnlegen: (t: { name: string; farbe: Color } & Partial<Abgleich>) => aufruf<TagZeile>("/api/tags", json(t)),
  tagAendern: (id: string, t: { name?: string; farbe?: Color } & Partial<Abgleich>) =>
    aufruf<TagZeile>(`/api/tags/${id}`, { ...json(t), method: "PATCH" }),
  tagLoeschen: (id: string) => aufruf<OkAntwort>(`/api/tags/${id}`, { method: "DELETE" }),
  dokumenttypen: () => aufruf<Dokumenttyp[]>("/api/dokumenttypen"),
  dokumenttypAnlegen: (t: { name: string; vorgabeArt: RetentionKind | null } & Partial<Abgleich>) =>
    aufruf<DokumenttypZeile>("/api/dokumenttypen", json(t)),
  dokumenttypAendern: (id: string, t: { name?: string; vorgabeArt?: RetentionKind | null } & Partial<Abgleich>) =>
    aufruf<DokumenttypZeile>(`/api/dokumenttypen/${id}`, { ...json(t), method: "PATCH" }),
  dokumenttypLoeschen: (id: string) => aufruf<OkAntwort>(`/api/dokumenttypen/${id}`, { method: "DELETE" }),
  korrespondenten: () => aufruf<Korrespondent[]>("/api/korrespondenten"),
  korrespondentAnlegen: (k: { name: string } & Partial<Abgleich>) =>
    aufruf<KorrespondentZeile>("/api/korrespondenten", json(k)),
  korrespondentAendern: (id: string, k: { name?: string } & Partial<Abgleich>) =>
    aufruf<KorrespondentZeile>(`/api/korrespondenten/${id}`, { ...json(k), method: "PATCH" }),
  korrespondentLoeschen: (id: string) => aufruf<OkAntwort>(`/api/korrespondenten/${id}`, { method: "DELETE" }),
  /** :id geht in ziel auf */
  zusammenfuehren: (id: string, ziel: string) =>
    aufruf<KorrespondentZeile>(`/api/korrespondenten/${id}/zusammenfuehren`, json({ ziel })),
  felder: () => aufruf<Feld[]>("/api/felder"),
  feldAnlegen: (f: { name: string; typ: FieldType; optionen: string[] }) => aufruf<Feld>("/api/felder", json(f)),
  feldAendern: (id: string, f: { name?: string; optionen?: string[] }) =>
    aufruf<Feld>(`/api/felder/${id}`, { ...json(f), method: "PATCH" }),
  feldLoeschen: (id: string) => aufruf<OkAntwort>(`/api/felder/${id}`, { method: "DELETE" }),
};
