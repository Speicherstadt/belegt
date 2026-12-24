import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { api, containedMailUrl, dateiUrl } from "../lib/api.ts";
import { accessKeys, documentKeys } from "../lib/keys.ts";
import { m } from "../paraglide/messages.js";

/**
 * Herunterladen des Originals, auf der Seite des Dokuments und in den Kacheln. Einen Journalbericht von Exchange bekommt
 * ein Mitarbeiter nicht, denn er nennt auch BCC (docs/zugaenge.md); er lädt die enthaltene Mail. Bis feststeht, was die
 * Mail ist, hält ein leerer Platz die Stelle: Ein Link auf den Bericht ginge ins Leere.
 * Scheitert die Abfrage, steht dort ein kurzer Text
 */
export function OriginalDownload({
  d,
  className,
  label,
  children,
}: {
  d: { id: string; mimeType: string };
  className: string;
  /** Name des Links, wenn children nur ein Symbol ist */
  label?: string;
  children?: ReactNode;
}) {
  const ich = useQuery({ queryKey: accessKeys.me, queryFn: api.ich });
  const isMail = d.mimeType === "message/rfc822";
  const restricted = isMail && ich.data?.role === "mitarbeiter";
  const mail = useQuery({ queryKey: documentKeys.mail(d.id), queryFn: () => api.mail(d.id), enabled: restricted });
  if (isMail && (ich.isError || mail.isError))
    return <span className="self-center p-1 text-center text-muted text-xs">{m.doc_download_unavailable()}</span>;
  if ((isMail && !ich.data) || (restricted && mail.data === undefined))
    return (
      <span aria-hidden="true" className={`${className} invisible`}>
        {children ?? m.doc_download()}
      </span>
    );
  // null: eine .eml, die als Datei hochgeladen ist, ohne Angaben einer Mail
  const report = restricted ? mail.data?.journalbericht : null;
  if (report === "unlesbarer_bericht") return null;
  return (
    <a
      href={report ? containedMailUrl(d.id) : dateiUrl(d.id)}
      download={Boolean(report)}
      className={className}
      aria-label={label}
      title={label}
    >
      {children ?? (report ? m.mail_report_contained() : m.doc_download())}
    </a>
  );
}
