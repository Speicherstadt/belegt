import { ChevronDown } from "lucide-react";
import { type ReactNode, useId } from "react";

/**
 * Karte, die zugeklappt beginnt: für das, was man auf der Seite selten braucht. Der Titel bleibt eine Überschrift, der
 * Hinweis rechts sagt das Wichtigste daraus, ohne dass man aufklappt
 */
export function CollapsibleCard({
  title,
  hint,
  note,
  children,
}: {
  title: string;
  hint?: ReactNode;
  /** Was niemand übersehen soll: steht auch zugeklappt unter dem Kopf */
  note?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="rounded-lg border border-border">
      <details className="group">
        <summary className="flex min-h-(--control-h) cursor-pointer list-none items-center gap-3 rounded-lg px-4 py-3 hover:bg-subtle [&::-webkit-details-marker]:hidden">
          <h2 id={id} className="m-0 font-semibold text-base">
            {title}
          </h2>
          {hint && <span className="ml-auto min-w-0 truncate text-muted text-sm tabular-nums">{hint}</span>}
          <ChevronDown
            aria-hidden="true"
            className={`size-4 shrink-0 text-muted group-open:rotate-180 ${hint ? "" : "ml-auto"}`}
          />
        </summary>
        <div className="flex flex-col gap-3 px-4 pt-1 pb-4">{children}</div>
      </details>
      {note && <p className="m-0 px-4 pb-3 text-sm">{note}</p>}
    </section>
  );
}
