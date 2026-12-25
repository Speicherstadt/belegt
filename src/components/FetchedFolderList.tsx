import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, type Quelle } from "../lib/api.ts";
import { mailboxKeys } from "../lib/keys.ts";
import { m } from "../paraglide/messages.js";

/** Welche Ordner ein Postfach „mit allen Ordnern“ umfasst und welche es auslässt; geladen erst beim Aufklappen */
export function FetchedFolderList({ quelle }: { quelle: Quelle }) {
  const gmail = quelle.art === "gmail";
  const [auf, setAuf] = useState(false);
  const { data, error } = useQuery({
    queryKey: mailboxKeys.fetchedFolders(quelle.id),
    queryFn: () => api.fetchedFolders(quelle.id),
    enabled: auf && !gmail,
  });
  if (gmail) return <p className="m-0 w-full text-muted">{m.mailboxes_gmail_labels()}</p>;
  const gruppen = [
    { titel: m.mailboxes_folders_fetched(), ordner: data?.ordner.filter((o) => o.stand === "abgerufen") },
    { titel: m.mailboxes_folders_other(), ordner: data?.ordner.filter((o) => o.stand === "eigene_quelle") },
    { titel: m.mailboxes_folders_excluded(), ordner: data?.ordner.filter((o) => o.stand === "ausgenommen") },
  ];
  return (
    <details onToggle={(e) => setAuf(e.currentTarget.open)} className="w-full text-sm">
      <summary className="cursor-pointer font-medium">{m.mailboxes_folders_title()}</summary>
      {error && (
        <p role="alert" className="m-0 text-danger">
          {error.message}
        </p>
      )}
      {data?.ordner.length === 0 && <p className="m-0 mt-1">{m.mailboxes_folders_none()}</p>}
      {gruppen.map(
        ({ titel, ordner }) =>
          ordner &&
          ordner.length > 0 && (
            <div key={titel} className="mt-2">
              <p className="m-0 text-muted">{titel}</p>
              <ul className="m-0 list-disc pl-5">
                {ordner.map((o) => (
                  <li key={o.ordner} className="[overflow-wrap:anywhere]">
                    {o.ordner}
                    {o.fehler && <span className="text-danger"> · {m.mailboxes_error({ meldung: o.fehler })}</span>}
                  </li>
                ))}
              </ul>
            </div>
          ),
      )}
    </details>
  );
}
