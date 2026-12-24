import { useQuery } from "@tanstack/react-query";
import type { Role } from "../../shared/roles.ts";
import { api, containedMailUrl, dateiUrl } from "../lib/api.ts";
import { documentKeys } from "../lib/keys.ts";
import { m } from "../paraglide/messages.js";

/**
 * Knopf zum Herunterladen des Originals. Einen Journalbericht von Exchange bekommt ein Mitarbeiter nicht, denn er nennt
 * auch BCC (docs/zugaenge.md); er lädt die enthaltene Mail
 */
export function OriginalDownload({
  d,
  role,
  className,
}: {
  d: Awaited<ReturnType<typeof api.dokument>>;
  role: Role | undefined;
  className: string;
}) {
  const mail = useQuery({
    queryKey: documentKeys.mail(d.id),
    queryFn: () => api.mail(d.id),
    enabled: d.mimeType === "message/rfc822",
  });
  const report = role === "mitarbeiter" ? mail.data?.journalbericht : null;
  if (report === "unlesbarer_bericht") return null;
  return (
    <a href={report ? containedMailUrl(d.id) : dateiUrl(d.id)} download={Boolean(report)} className={className}>
      {report ? m.mail_report_contained() : m.doc_download()}
    </a>
  );
}
