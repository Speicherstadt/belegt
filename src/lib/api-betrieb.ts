import type { AngabenZumBetrieb, Verfahrensdoku } from "@speicherstadt/gobd-kern/verfahrensdoku";
import type { Hold } from "../../shared/api/documents.ts";
import type {
  Audit,
  AuditReport,
  ChainCheck,
  ChainState,
  CompanyFolderChoice,
  CompanyMailboxes,
  CompanySettings,
  FetchedFolders,
  FetchResult,
  Finding,
  ListedRule,
  MailboxActionLog,
  MailboxFolder,
  MailboxFolders,
  MailSource,
  NewWebhook,
  OAuthProviders,
  RetentionOverview,
  RetentionPreview,
  RetentionTemplate,
  Rule,
  Webhook as SharedWebhook,
  Timestamp,
} from "../../shared/api/operations.ts";
import type { Ok } from "../../shared/api/organization.ts";
import type { Serialized } from "../../shared/api/serialized.ts";
import type { Processing } from "../../shared/api/start.ts";
import type { FieldValue } from "../../shared/organization.ts";
import type { RetentionKind } from "../../shared/retention.ts";
import type { Condition } from "../../shared/rules.ts";
import { WEBHOOK_EVENTS as EREIGNISSE, type WebhookEvent } from "../../shared/webhook-events.ts";
import { antwort, aufruf, json } from "./api-aufruf.ts";

/* Quellen, Regeln, Webhooks, Sperren und Fristen, Prüfung, Zeitstempel, Angaben zum Betrieb (docs/api.md) */

/** Eine Regel, wie Anlegen und Schalten sie liefern; der Vorschlag steht dort noch mit IDs */
export type RegelZeile = Serialized<Rule>;
/** Eine Regel der Liste, der Vorschlag mit Namen */
export type Regel = Serialized<ListedRule>;
export type Quelle = Serialized<MailSource>;
export type CompanyMailboxList = Serialized<CompanyMailboxes>;
/** PUT /api/firmenzugang: Felder je Anbieter (company-providers.ts); das Geheimnis geht nur hinein */
export type CompanyAccessInput = Record<string, string>;
export type CompanyProvider = NonNullable<CompanyMailboxList["zugang"]>["anbieter"];
export type PostfachOrdner = MailboxFolder;
export type AbrufErgebnis = FetchResult;

/** Aktion im Postfach nach dem Abholen (docs/mail-aktionen.md#nach-dem-abholen) */
export type PostfachAktion = Quelle["aktion"];

export interface AktionEingabe {
  aktion: PostfachAktion;
  ziel: string | null;
  warteStunden: number;
  nachSperre: boolean;
  loeschenBestaetigt: boolean;
}

export type AktionenProtokoll = Serialized<MailboxActionLog>;

export { EREIGNISSE };
export type Ereignisart = WebhookEvent;

/** Nur die geänderten Felder; `passwort` nur, wenn es neu gesetzt wird (leer = bleibt) */
export type QuelleAenderung = Partial<
  Pick<Quelle, "name" | "host" | "port" | "tls" | "benutzer" | "ordner"> & { passwort: string }
>;

export type Webhook = Serialized<SharedWebhook>;
export type NeuerWebhook = Serialized<NewWebhook>;
export type WebhookAenderung = Partial<Pick<Webhook, "name" | "url" | "arten">>;

export type Fristvorlage = RetentionTemplate;
export type FristVorschau = RetentionPreview;
export type Sperre = Serialized<Hold>;
export type Uebersicht = RetentionOverview;
export type Kettenpruefung = ChainCheck;
export type Befund = Finding;
export type Bericht = AuditReport;
export type Pruefung = Audit;
export type Kette = ChainState;
export type Zeitstempel = Serialized<Timestamp>;

/** Angaben zum Betrieb, wie der Server sie speichert (Schema des GoBD-Kerns, dazu die Aufsicht) */
export type Einstellungen = Serialized<CompanySettings>;
/** Was beim Speichern hineingeht: die Angaben nach dem Schema des GoBD-Kerns und die Aufsicht */
export type EinstellungenEingabe = AngabenZumBetrieb & { aufsicht: boolean };
export type { Verfahrensdoku };

export const betriebApi = {
  regeln: () => aufruf<Regel[]>("/api/regeln"),
  regelAnlegen: (r: {
    name: string;
    wenn: Condition;
    dann: RetentionKind | null;
    ordnung?: {
      tags: string[];
      dokumenttyp: string | null;
      korrespondent?: string | null;
      felder: { feldId: string; wert: FieldValue }[];
    };
  }) => aufruf<RegelZeile>("/api/regeln", json(r)),
  regelSchalten: (id: string, aktiv: boolean) =>
    aufruf<RegelZeile>(`/api/regeln/${id}/${aktiv ? "aktivieren" : "deaktivieren"}`, { method: "POST" }),
  quellen: () => aufruf<Quelle[]>("/api/quellen"),
  quelleAnlegen: (q: {
    name: string;
    host: string;
    port: number;
    tls: boolean;
    benutzer: string;
    passwort: string;
    ordner: string;
    art: "imap" | "jmap";
  }) => aufruf<Quelle>("/api/quellen", json(q)),
  quelleAendern: (id: string, e: QuelleAenderung) =>
    aufruf<Quelle>(`/api/quellen/${id}`, { ...json(e), method: "PATCH" }),
  quelleSchalten: (id: string, aktiv: boolean) =>
    aufruf<Quelle>(`/api/quellen/${id}/${aktiv ? "aktivieren" : "deaktivieren"}`, { method: "POST" }),
  quelleEntfernen: (id: string) => antwort(`/api/quellen/${id}`, { method: "DELETE" }),
  quelleAbrufen: (id: string) =>
    aufruf<AbrufErgebnis>(`/api/quellen/${id}/abrufen`, {
      method: "POST",
    }),
  quelleAktion: ({ id, ...e }: AktionEingabe & { id: string }) => aufruf<Quelle>(`/api/quellen/${id}/aktion`, json(e)),
  quelleOrdner: (id: string) => aufruf<MailboxFolders>(`/api/quellen/${id}/ordner`),
  fetchedFolders: (id: string) => aufruf<FetchedFolders>(`/api/quellen/${id}/abgerufene-ordner`),
  quelleAktionen: (id: string) => aufruf<AktionenProtokoll>(`/api/quellen/${id}/aktionen`),
  companyMailboxes: (anbieter: CompanyProvider) => aufruf<CompanyMailboxList>(`/api/firmenzugang?anbieter=${anbieter}`),
  saveCompanyAccess: (anbieter: CompanyProvider, e: CompanyAccessInput) =>
    aufruf<CompanyMailboxList>(`/api/firmenzugang?anbieter=${anbieter}`, { ...json(e), method: "PUT" }),
  removeCompanyAccess: async (anbieter: CompanyProvider) => {
    await antwort(`/api/firmenzugang?anbieter=${anbieter}`, { method: "DELETE" });
  },
  syncCompanyMailboxes: (anbieter: CompanyProvider) =>
    aufruf<CompanyMailboxList>(`/api/firmenzugang/abgleichen?anbieter=${anbieter}`, { method: "POST" }),
  markMailboxesSeen: async (ids: string[]) => {
    await antwort("/api/firmenpostfaecher/gesehen", json({ ids }));
  },
  connectCompanyMailbox: (id: string, ordner: CompanyFolderChoice) =>
    aufruf<{ ordner: CompanyFolderChoice | string[] }>(`/api/firmenpostfaecher/${id}/verbinden`, json({ ordner })),
  oauthAnbieter: () => aufruf<OAuthProviders>("/api/oauth"),
  webhooks: () => aufruf<Webhook[]>("/api/webhooks"),
  webhookAnlegen: (w: { name: string; url: string; arten: Ereignisart[] }) =>
    aufruf<NeuerWebhook>("/api/webhooks", json(w)),
  webhookAendern: (id: string, w: WebhookAenderung) =>
    aufruf<Webhook>(`/api/webhooks/${id}`, { ...json(w), method: "PATCH" }),
  webhookEntfernen: (id: string) => antwort(`/api/webhooks/${id}`, { method: "DELETE" }),
  webhookSchalten: (id: string, aktiv: boolean) =>
    aufruf<Webhook>(`/api/webhooks/${id}/${aktiv ? "aktivieren" : "deaktivieren"}`, { method: "POST" }),
  einstellungen: () => aufruf<Einstellungen>("/api/einstellungen"),
  einstellungenSpeichern: (e: EinstellungenEingabe) => aufruf<Einstellungen>("/api/einstellungen", json(e)),
  verfahrensdoku: () => aufruf<Verfahrensdoku>("/api/verfahrensdoku"),
  sperren: () => aufruf<Sperre[]>("/api/sperren"),
  sperreAnlegen: (eingabe: { grund: string; von: string; bis: string }) =>
    aufruf<Sperre>("/api/sperren", json(eingabe)),
  sperreAufheben: (id: string) => aufruf<Sperre>(`/api/sperren/${id}/aufheben`, { method: "POST" }),
  verarbeitung: () => aufruf<Processing>("/api/verarbeitung"),
  fristvorlagen: () => aufruf<Fristvorlage[]>("/api/fristvorlagen"),
  fristvorlageAnlegen: (v: { name: string; monate: number }) => aufruf<Fristvorlage>("/api/fristvorlagen", json(v)),
  fristvorlageLoeschen: (id: string) => aufruf<Ok>(`/api/fristvorlagen/${id}`, { method: "DELETE" }),
  fristVorschau: (q: { art: RetentionKind; entstanden: string; freiwilligBis?: string }) =>
    aufruf<FristVorschau>(
      `/api/fristen/vorschau?${new URLSearchParams(q.freiwilligBis ? { ...q } : { art: q.art, entstanden: q.entstanden })}`,
    ),
  uebersicht: () => aufruf<Uebersicht>("/api/fristen/uebersicht"),
  pruefung: (dateien = false) => aufruf<Pruefung>(`/api/pruefung${dateien ? "?dateien=1" : ""}`),
  kette: () => aufruf<Kette>("/api/kette"),
  ketteJetztPruefen: () => aufruf<Kettenpruefung>("/api/kette/pruefen", { method: "POST" }),
  zeitstempel: () => aufruf<Zeitstempel[]>("/api/zeitstempel"),
};
