import { Link } from "@tanstack/react-router";
import type { Eintrag } from "../lib/api.ts";
import { zeitpunkt } from "../lib/format.ts";
import { m } from "../paraglide/messages.js";
import { Ausschnitt, type Auswahl, aufbewahrung, Markiert, name, Ordnungszeile } from "./DocumentTable.tsx";
import { Thumbnail } from "./Thumbnail.tsx";

/**
 * Die Liste am Handy: je Dokument eine Zeile mit Vorschau, Name, Marken, Aufbewahrung und Datum untereinander, statt
 * einer Tabelle, die seitlich herausragt
 */
export function DocumentCards({
  eintraege,
  auswahl,
  suche = "",
}: {
  eintraege: Eintrag[];
  auswahl: Auswahl;
  suche?: string;
}) {
  return (
    <section aria-label={m.list_label()} className="flex flex-col gap-1">
      {auswahl.waehlbar && (
        <label className="flex min-h-(--control-h) items-center gap-3 px-3 text-sm">
          <input type="checkbox" checked={auswahl.alleGewaehlt} onChange={auswahl.alleUmschalten} className="size-4" />
          {m.bulk_select_page()}
        </label>
      )}
      <ul className="m-0 list-none divide-y divide-border rounded-lg border border-border p-0 text-sm">
        {eintraege.map((d) => (
          <li key={d.id} className="flex items-start gap-3 p-3">
            {auswahl.waehlbar && (
              // Die Fläche um das Kästchen gehört dazu, damit der Finger trifft
              <label className="-m-3 flex p-3">
                <input
                  type="checkbox"
                  checked={auswahl.gewaehlt.has(d.id)}
                  onChange={() => auswahl.umschalten(d.id)}
                  aria-label={m.bulk_select({ name: name(d) })}
                  className="size-4"
                />
              </label>
            )}
            <span className="shrink-0">
              <Thumbnail dokument={d} />
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <Link
                to="/dokumente/$id"
                params={{ id: d.id }}
                className="font-medium underline-offset-2 [overflow-wrap:anywhere] hover:underline"
              >
                <Markiert text={name(d)} suche={suche} />
              </Link>
              <Ordnungszeile d={d} />
              <Ausschnitt text={d.ausschnitt} />
              <span>{aufbewahrung(d)}</span>
              <span className="text-muted text-xs tabular-nums">
                {m.col_asn()} {d.asn} · {zeitpunkt(d.eingegangenAm)}
              </span>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
