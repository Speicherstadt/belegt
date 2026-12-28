import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { canSeeEnvelopes, type Role } from "../../shared/roles.ts";
import { api, containedMailUrl } from "../lib/api.ts";
import { zeitpunkt } from "../lib/format.ts";
import { documentKeys } from "../lib/keys.ts";
import { m } from "../paraglide/messages.js";
import { MailDeliveries } from "./MailDeliveries.tsx";
import { MailReturnButton } from "./MailReturn.tsx";

/**
 * Kopf, Text, Anhänge, Unterhaltung und Zustellungen einer Mail; bei einem Anhang der Verweis auf seine Mail.
 * Zustellungen nennen auch Bcc und stehen Mitarbeitern nicht offen (docs/mitarbeiter-mails.md)
 */
export function MailSection({
  dokumentId,
  role,
  deleted,
  isMail,
}: {
  dokumentId: string;
  /** Das Dokument ist selbst eine Mail; bei anderen gibt es meist keine, und ein Fehler hier sagt nichts */
  isMail: boolean;
  role: Role | undefined;
  deleted: boolean;
}) {
  const mail = useQuery({ queryKey: documentKeys.mail(dokumentId), queryFn: () => api.mail(dokumentId) });
  const d = mail.data;
  if (!d)
    return mail.isError && isMail ? (
      <p role="alert" className="m-0 text-red-700 dark:text-red-400 text-sm">
        {m.mail_load_failed()}
      </p>
    ) : null;
  if (d.ausMail) {
    return (
      <p className="m-0 text-sm">
        {m.mail_from_mail()}:{" "}
        <Link to="/dokumente/$id" params={{ id: d.ausMail }} className="font-medium underline underline-offset-2">
          {d.betreff || m.mail_no_subject()}
        </Link>
      </p>
    );
  }
  return (
    <section aria-labelledby="mail" className="flex flex-col gap-3 rounded-lg border border-border p-4">
      <h2 id="mail" className="m-0 font-semibold text-base">
        {m.mail_title()}
      </h2>
      <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
        <dt className="text-muted">{m.mail_from()}</dt>
        <dd className="m-0 break-words">{d.von ?? "–"}</dd>
        <dt className="text-muted">{m.mail_to()}</dt>
        <dd className="m-0 break-words">{d.an.join(", ") || "–"}</dd>
        <dt className="text-muted">{m.mail_cc()}</dt>
        <dd className="m-0 break-words">{d.kopie ? d.kopie.join(", ") || "–" : m.mail_cc_unknown()}</dd>
        <dt className="text-muted">{m.mail_subject()}</dt>
        <dd className="m-0">{d.betreff || m.mail_no_subject()}</dd>
        <dt className="text-muted">{m.mail_sent()}</dt>
        <dd className="m-0">{d.gesendetAm ? zeitpunkt(d.gesendetAm) : "–"}</dd>
      </dl>
      {d.journalbericht && !deleted && (
        <p className="m-0 text-muted text-sm">
          {d.journalbericht === "journalbericht" ? (
            <>
              {m.mail_report_hint()}{" "}
              <a href={containedMailUrl(dokumentId)} download className="text-fg underline underline-offset-2">
                {m.mail_report_contained()}
              </a>
            </>
          ) : role === "mitarbeiter" ? (
            m.mail_report_unreadable_employee()
          ) : (
            m.mail_report_unreadable()
          )}
        </p>
      )}
      {role === "inhaber" && !deleted && d.journalbericht !== "unlesbarer_bericht" && (
        <MailReturnButton dokumentId={dokumentId} mail={d} />
      )}
      {d.text && (
        <p className="m-0 max-h-80 overflow-auto whitespace-pre-wrap rounded-md bg-subtle p-3 text-sm">{d.text}</p>
      )}
      {!d.text && d.journalbericht !== "unlesbarer_bericht" && !deleted && (
        <p className="m-0 text-muted text-sm">{m.mail_no_text()}</p>
      )}
      {d.anhaenge.length > 0 && (
        <div className="flex flex-col gap-1">
          <h3 className="m-0 font-medium text-sm">{m.mail_attachments()}</h3>
          <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
            {d.anhaenge.map((a, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: Derselbe Anhang kann zweimal in einer Mail stecken und dann zweimal auf ein Dokument verweisen; die Liste ändert sich nicht
              <li key={`${i}-${a.dokumentId}`}>
                <Link to="/dokumente/$id" params={{ id: a.dokumentId }} className="underline underline-offset-2">
                  {a.dateiname ?? m.unnamed()}
                </Link>{" "}
                <span className="text-muted">{a.mimeType}</span>
                {a.vorhanden && <span className="text-muted"> · {m.mail_attachment_existing()}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {d.unterhaltung.length > 1 && (
        <div className="flex flex-col gap-1">
          <h3 className="m-0 font-medium text-sm">{m.mail_thread()}</h3>
          <ol className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
            {d.unterhaltung.map((u) => (
              <li key={u.dokumentId}>
                {u.dokumentId === dokumentId ? (
                  <span className="font-medium">{u.betreff || m.mail_no_subject()}</span>
                ) : (
                  <Link to="/dokumente/$id" params={{ id: u.dokumentId }} className="underline underline-offset-2">
                    {u.betreff || m.mail_no_subject()}
                  </Link>
                )}{" "}
                <span className="text-muted">
                  {u.von ?? "–"}
                  {u.gesendetAm ? ` · ${zeitpunkt(u.gesendetAm)}` : ""}
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}
      {role && canSeeEnvelopes({ role }) && <MailDeliveries dokumentId={dokumentId} />}
    </section>
  );
}
