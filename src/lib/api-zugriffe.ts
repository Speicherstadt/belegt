import type { AccessLogSettings, AccessPage } from "../../shared/api/access-log.ts";
import { aufruf, json } from "./api-aufruf.ts";

/* Zugriffsprotokoll, nur für den Inhaber (docs/api.md) */

/** Filter der Liste; leere Texte fallen weg */
export interface AccessQuery {
  dokument?: string;
  wer?: string;
  von?: string;
  bis?: string;
  seite?: string;
}

export const zugriffeApi = {
  accessLogSettings: () => aufruf<AccessLogSettings>("/api/zugriffsprotokoll"),
  saveAccessLogSettings: (e: AccessLogSettings) =>
    aufruf<AccessLogSettings>("/api/zugriffsprotokoll", { ...json(e), method: "PUT" }),
  accesses: (query: AccessQuery) =>
    aufruf<AccessPage>(`/api/zugriffe?${new URLSearchParams(Object.entries(query).filter(([, v]) => v))}`),
};
