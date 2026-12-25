import type { SearchResult } from "@speicherstadt/pdf";
import type { PageText } from "@speicherstadt/pdf/text-layer";
import type {
  Classification,
  Content,
  Deletion,
  Derivation,
  Derivations,
  DerivedDocuments,
  Document,
  DocumentDetail,
  EInvoice,
  Entry,
  Event,
  ExistingDocument,
  Explanation,
  History,
  IssuedLink,
  LearnedSuggestion,
  ListedDeletion,
  MailDelivery,
  MailImport,
  MailReturn,
  MailView,
  NewSharedLink,
  Note,
  PageCount,
  RetentionExtension,
  SharedLink,
  Similar,
  Suggestions,
} from "../../shared/api/documents.ts";
import type { Ok } from "../../shared/api/organization.ts";
import type { Serialized } from "../../shared/api/serialized.ts";
import type { ListGroup, SortOrder } from "../../shared/archive-view.ts";
import type { RetentionKind } from "../../shared/retention.ts";
import { apiAdresse } from "./adresse.ts";
import { ApiFehler, antwort, aufruf, json } from "./api-aufruf.ts";

/* Dokumente: Liste, Aufnahme, Einordnung, Löschung, Mails, Vorschläge, Verlauf und Links (docs/api.md); die
 * Antworttypen kommen aus shared/api/documents.ts */

export type Art = RetentionKind;
export type Gruppe = ListGroup;

export type Dokument = Serialized<Document>;
export type Eintrag = Serialized<Entry>;
export type DokumentDetails = Serialized<DocumentDetail>;
export type Einordnung = Serialized<Classification>;
/** Verlängerte Aufbewahrung über das Fristende hinaus: bis zu einem Tag oder bis auf Weiteres */
export type Verlaengerung = Serialized<RetentionExtension>;
export type Loeschung = Serialized<Deletion>;
export type GelisteteLoeschung = Serialized<ListedDeletion>;
export type Erklaerung = Serialized<Explanation>;
export type GelernterVorschlag = Serialized<LearnedSuggestion>;
export type Vorschlaege = Serialized<Suggestions>;
export type MailAnsicht = Serialized<MailView>;
export type MailImportErgebnis = Serialized<MailImport>;
export type Ereignis = Serialized<Event>;
export type Verlauf = Serialized<History>;
export type Inhalt = Serialized<Content>;
export type Notiz = Serialized<Note>;
export type Verknuepfung = Serialized<Derivation>;
export type Ableitungen = Serialized<Derivations>;
export type Aehnliches = Serialized<Similar>;
export type ERechnung = Serialized<EInvoice>;
/** Ergebnis des KoSIT-Validators für eine E-Rechnung, mit dem Zeitpunkt der Prüfung */
export type ERechnungsPruefung = NonNullable<Inhalt["pruefung"]>;
export type GeteilterLink = Serialized<SharedLink>;
export type NeuerLink = Serialized<NewSharedLink>;
export type Freigabe = Serialized<IssuedLink>;
export type Seiten = Serialized<PageCount>;
export type Abgeleitet = Serialized<DerivedDocuments>;

/** Eine Datei, die schon im Archiv lag; id und asn null, wenn der Zugang das vorhandene Dokument nicht sieht */
export type Doppelt = ExistingDocument & { dateiname: string };

export type Hochgeladen = { dokument: Dokument; doppelt?: undefined } | { dokument?: undefined; doppelt: Doppelt };

export type SeitenOperation =
  | { operation: "drehen"; drehungen: { seite: number; grad: 90 | 180 | 270 }[] }
  | { operation: "entfernen"; seiten: number[] }
  | { operation: "teilen"; nach: number };
export type Ableitungsart = Derivation["operation"];

/** Einträge je Seite in Archiv und Eingang */
export const PRO_SEITE = 50;

export const dokumenteApi = {
  /** Eine Seite der Liste (ab 1) und die Zahl aller Treffer aus X-Gesamt */
  dokumente: async (
    suche: string,
    gruppe: Gruppe = "alle",
    filter = "",
    seite = 1,
    proSeite = PRO_SEITE,
    sortierung: SortOrder = "neu",
  ) => {
    const res = await antwort(
      `/api/dokumente?suche=${encodeURIComponent(suche)}&gruppe=${gruppe}&seite=${seite}&proSeite=${proSeite}&sortierung=${sortierung}${filter}`,
    );
    const eintraege = (await res.json()) as Eintrag[];
    return { eintraege, gesamt: Number(res.headers.get("x-gesamt") ?? eintraege.length) };
  },
  dokument: (id: string) => aufruf<DokumentDetails>(`/api/dokumente/${id}`),
  /** Liegt dieselbe Datei schon im Archiv, legt der Server nichts an (409); dann das vorhandene Dokument */
  hochladen: async (datei: File): Promise<Hochgeladen> => {
    const form = new FormData();
    form.append("datei", datei);
    try {
      return { dokument: await aufruf<Dokument>("/api/dokumente", { method: "POST", body: form }) };
    } catch (err) {
      if (err instanceof ApiFehler && err.status === 409 && err.vorhanden)
        return { doppelt: { dateiname: datei.name, ...err.vorhanden } };
      throw err;
    }
  },
  verlauf: (id: string) => aufruf<Verlauf>(`/api/dokumente/${id}/verlauf`),
  inhalt: (id: string) => aufruf<Inhalt | null>(`/api/dokumente/${id}/inhalt`),
  einordnen: (
    id: string,
    eingabe: { art: Art; entstanden: string; freiwilligBis?: string; titel?: string; korrespondent?: string },
  ) => aufruf<Einordnung>(`/api/dokumente/${id}/einordnung`, json(eingabe)),
  verlaengern: (id: string, eingabe: { art: "bis"; bis: string } | { art: "unbefristet" | "keine" }) =>
    aufruf<Verlaengerung>(`/api/dokumente/${id}/verlaengerung`, json(eingabe)),
  loeschungBeantragen: (id: string) => aufruf<Loeschung>(`/api/dokumente/${id}/loeschung`, { method: "POST" }),
  loeschungen: () => aufruf<GelisteteLoeschung[]>("/api/loeschungen"),
  loeschungBestaetigen: (id: string) => aufruf<Loeschung>(`/api/loeschungen/${id}/bestaetigen`, { method: "POST" }),
  loeschungZurueckziehen: (id: string) => aufruf<Serialized<Ok>>(`/api/loeschungen/${id}`, { method: "DELETE" }),
  mailsImportieren: (datei: File) => {
    const form = new FormData();
    form.append("datei", datei);
    return aufruf<MailImportErgebnis>("/api/mails", { method: "POST", body: form });
  },
  mail: async (id: string): Promise<MailAnsicht | null> => {
    try {
      return await aufruf<MailAnsicht>(`/api/dokumente/${id}/mail`);
    } catch (err) {
      if (err instanceof ApiFehler && err.status === 404) return null;
      throw err;
    }
  },
  /** Leer auch bei 404: Die aufgenommenen Antworten der Demo kennen den Aufruf nicht (src/demo/antworten.ts) */
  zustellungen: async (id: string): Promise<Serialized<MailDelivery>[]> => {
    try {
      return await aufruf<Serialized<MailDelivery>[]>(`/api/dokumente/${id}/zustellungen`);
    } catch (err) {
      if (err instanceof ApiFehler && err.status === 404) return [];
      throw err;
    }
  },
  /** ordner null: „Aus dem Archiv“ */
  mailZuruecklegen: ({
    id,
    ...e
  }: {
    id: string;
    quelleId: string;
    ordner: string | null;
    blindkopienBestaetigt: boolean;
  }) => aufruf<MailReturn>(`/api/dokumente/${id}/zuruecklegen`, json(e)),
  vorschlag: (id: string) => aufruf<Vorschlaege>(`/api/dokumente/${id}/vorschlag`),
  links: (id: string) => aufruf<GeteilterLink[]>(`/api/dokumente/${id}/links`),
  linkAnlegen: (id: string, tage: 1 | 7 | 30) => aufruf<NeuerLink>(`/api/dokumente/${id}/links`, json({ tage })),
  linkWiderrufen: (id: string, link: string) =>
    aufruf<Serialized<Ok>>(`/api/dokumente/${id}/links/${link}/widerrufen`, { method: "POST" }),
  /** Zahl der Seiten eines PDFs und die Größe der ersten 200 in Punkt; fassung wählt Original, Archivfassung oder Ansicht */
  seiten: (id: string, fassung: Fassung = "original") =>
    aufruf<Seiten>(`/api/dokumente/${id}/seiten${fassungSuche(fassung, "?")}`),
  /** Der Text einer Seite mit der Lage jedes Worts, für die Textebene über dem Seitenbild */
  seitenText: (id: string, nr: number, fassung: Fassung = "original") =>
    aufruf<PageText>(`/api/dokumente/${id}/seiten/${nr}/text${fassungSuche(fassung, "?")}`),
  /** Wo ein Text im Dokument steht: je Treffer Seite und Kästen in Punkt, für die Suche der Seitenansicht */
  seitenSuche: (id: string, text: string, fassung: Fassung = "original") =>
    aufruf<SearchResult>(`/api/dokumente/${id}/suche?q=${encodeURIComponent(text)}${fassungSuche(fassung, "&")}`),
  seitenBearbeiten: (id: string, op: SeitenOperation) => aufruf<Abgeleitet>(`/api/dokumente/${id}/seiten`, json(op)),
  zusammenfuegen: (ids: string[]) => aufruf<Dokument>("/api/dokumente/zusammenfuegen", json({ ids })),
  ableitungen: (id: string) => aufruf<Ableitungen>(`/api/dokumente/${id}/ableitungen`),
  aehnliche: (id: string) => aufruf<Aehnliches[]>(`/api/dokumente/${id}/aehnliche`),
  notizen: (id: string) => aufruf<Notiz[]>(`/api/dokumente/${id}/notizen`),
  notizAnlegen: (id: string, text: string) => aufruf<Notiz>(`/api/dokumente/${id}/notizen`, json({ text })),
  notizZurueckziehen: (id: string, notiz: string) =>
    aufruf<Serialized<Ok>>(`/api/dokumente/${id}/notizen/${notiz}/zurueckziehen`, { method: "POST" }),
  freigabe: (id: string) => aufruf<Freigabe>(`/api/dokumente/${id}/freigabe`, { method: "POST" }),
};

export const exportUrl = (von: string, bis: string) =>
  `/api/export?von=${encodeURIComponent(von)}&bis=${encodeURIComponent(bis)}`;

/** Mehrere Originale als ZIP (GET /api/dokumente/zip) */
export const zipUrl = (ids: string[]) => apiAdresse(`/api/dokumente/zip?ids=${ids.join(",")}`);

export const trennblattUrl = "/api/trennblatt.pdf";
/** Welches PDF eines Dokuments: das Original, die durchsuchbare Fassung eines Scans oder die Ansicht einer Office-Datei */
export type Fassung = "original" | "archivfassung" | "ansicht";
const fassungSuche = (fassung: Fassung, trenner: "?" | "&") =>
  fassung === "original" ? "" : `${trenner}fassung=${fassung}`;
/** Breiten in Pixeln, in denen der Server Seitenbilder für die Vorschau liefert (server/http/seitenbilder.ts) */
export const SEITEN_BREITEN = [600, 900, 1200, 1800] as const;
/** Eine Seite als Bild; ohne breite die Miniatur mit 200 px */
export const seiteUrl = (
  id: string,
  nr: number,
  breite?: (typeof SEITEN_BREITEN)[number],
  fassung: Fassung = "original",
) =>
  apiAdresse(
    `/api/dokumente/${id}/seiten/${nr}${breite ? `?breite=${breite}${fassungSuche(fassung, "&")}` : fassungSuche(fassung, "?")}`,
  );
export const vorschaubildUrl = (id: string) => apiAdresse(`/api/dokumente/${id}/vorschaubild`);
export const archivfassungUrl = (id: string) => apiAdresse(`/api/dokumente/${id}/archivfassung`);
/** Nachweis über das Original als PDF (Hash, Siegel, Zeitstempel, Prüfung, Verlauf) */
export const nachweisUrl = (id: string) => apiAdresse(`/api/dokumente/${id}/nachweis.pdf`);
/** Die Mail aus einem Journalbericht von Exchange, Byte für Byte */
export const containedMailUrl = (id: string) => apiAdresse(`/api/dokumente/${id}/enthaltene-mail`);
export const dateiUrl = (id: string, ansicht = false) =>
  apiAdresse(`/api/dokumente/${id}/datei${ansicht ? "?ansicht=1" : ""}`);
