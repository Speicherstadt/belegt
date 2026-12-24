import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api.ts";
import { zeitpunkt } from "../lib/format.ts";
import { documentKeys } from "../lib/keys.ts";
import { m } from "../paraglide/messages.js";

/** Zustellungen einer Mail über das SMTP-Journal mit Absender und Empfängern des Umschlags; ohne Zustellung nichts */
export function MailDeliveries({ dokumentId }: { dokumentId: string }) {
  const deliveries = useQuery({
    queryKey: documentKeys.deliveries(dokumentId),
    queryFn: () => api.zustellungen(dokumentId),
  });
  if (!deliveries.data?.length) return null;
  return (
    <div className="flex flex-col gap-1">
      <h3 className="m-0 font-medium text-sm">{m.mail_deliveries()}</h3>
      <p className="m-0 text-muted text-sm">{m.mail_deliveries_hint()}</p>
      <ul className="m-0 flex list-none flex-col gap-3 p-0 pt-1 text-sm">
        {deliveries.data.map((z) => (
          <li key={z.id}>
            <span className="font-medium">{zeitpunkt(z.zugestelltAm)}</span>
            <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
              <dt className="text-muted">{m.mail_from()}</dt>
              <dd className="m-0 break-words">{z.umschlagVon || m.mail_delivery_no_sender()}</dd>
              <dt className="text-muted">{m.mail_to()}</dt>
              <dd className="m-0 break-words">{z.umschlagAn.join(", ")}</dd>
            </dl>
          </li>
        ))}
      </ul>
    </div>
  );
}
