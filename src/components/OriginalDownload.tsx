import { useQuery } from "@tanstack/react-query";
import { type MouseEvent, type ReactNode, useState } from "react";
import { api, containedMailUrl, dateiUrl } from "../lib/api.ts";
import { ApiFehler, antwort } from "../lib/api-aufruf.ts";
import { accessKeys, documentKeys } from "../lib/keys.ts";
import { m } from "../paraglide/messages.js";

/** Was eine Mail sein kann; eine hochgeladene .eml steht als Text im Archiv (server/documents/mime-type.ts) */
const MAYBE_MAIL = ["message/rfc822", "text/plain", "application/mbox", "application/octet-stream"];

/**
 * Herunterladen des Originals, auf der Seite des Dokuments und in den Kacheln. Einen Journalbericht von Exchange bekommt
 * ein Mitarbeiter nicht, denn er nennt auch BCC (docs/mitarbeiter-mails.md); er lädt die enthaltene Mail. Bis feststeht, was die
 * Mail ist, hält ein leerer Platz die Stelle: Ein Link auf den Bericht ginge ins Leere.
 * Ob im Original Blindkopien stehen, prüft der Server erst beim Klick, sonst läse er für jede Kachel die ganze Mail.
 * Gibt er es nicht heraus oder scheitert eine Abfrage, steht dort ein kurzer Text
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
  const [refused, setRefused] = useState<"bcc" | "failed" | null>(null);
  const isMail = d.mimeType === "message/rfc822";
  const restricted = isMail && ich.data?.role === "mitarbeiter";
  const mail = useQuery({ queryKey: documentKeys.mail(d.id), queryFn: () => api.mail(d.id), enabled: restricted });
  if (refused)
    return (
      <span role="alert" className="self-center p-1 text-center text-muted text-xs">
        {refused === "bcc" ? m.doc_download_bcc() : m.doc_download_unavailable()}
      </span>
    );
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
  const href = report ? containedMailUrl(d.id) : dateiUrl(d.id);
  const checkFirst = async (e: MouseEvent) => {
    e.preventDefault();
    try {
      await antwort(href, { method: "HEAD" });
      window.location.assign(href);
    } catch (err) {
      setRefused(err instanceof ApiFehler && err.status === 403 ? "bcc" : "failed");
    }
  };
  return (
    <a
      href={href}
      onClick={ich.data?.role === "mitarbeiter" && MAYBE_MAIL.includes(d.mimeType) ? checkFirst : undefined}
      download={Boolean(report)}
      className={className}
      aria-label={label}
      title={label}
    >
      {children ?? (report ? m.mail_report_contained() : m.doc_download())}
    </a>
  );
}
