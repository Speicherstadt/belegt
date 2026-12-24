import { useQuery } from "@tanstack/react-query";
import { MAIL_FILTER_MAX } from "../../shared/mail-search.ts";
import { canSeeEnvelopes } from "../../shared/roles.ts";
import { api, type ListenFilter } from "../lib/api.ts";
import { accessKeys } from "../lib/keys.ts";
import { usePopover } from "../lib/popover.ts";
import { m } from "../paraglide/messages.js";
import { feldKlasse } from "./FieldInput.tsx";

const FIELDS = [
  { name: "mailFrom", label: () => m.mail_from() },
  { name: "mailTo", label: () => m.mail_to() },
  { name: "mailSubject", label: () => m.mail_subject() },
] as const;

/**
 * Mails nach Von, An (mit Cc), Betreff und Anhang filtern, als Knopf mit Feldern wie die übrigen Filter. Der Knopf sagt,
 * was gilt; × daneben hebt alles auf. Dieselben Angaben gehen als Kürzel im Suchfeld (shared/mail-search.ts)
 */
export function MailFilter({ filter, onChange }: { filter: ListenFilter; onChange: (f: ListenFilter) => void }) {
  const { open, setOpen, frame } = usePopover();
  const ich = useQuery({ queryKey: accessKeys.me, queryFn: api.ich });
  const active = [
    ...FIELDS.filter((f) => filter[f.name].trim()).map((f) => `${f.label()} ${filter[f.name].trim()}`),
    ...(filter.mailAttachment ? [m.filter_mail_attachment()] : []),
  ].join(", ");
  return (
    <div ref={frame} className="relative flex items-center gap-1 text-sm">
      <button
        type="button"
        aria-expanded={open}
        aria-label={active ? `${m.filter_mail()}: ${active}` : m.filter_mail()}
        onClick={() => setOpen(!open)}
        className={`flex h-9 min-w-0 items-center gap-2 rounded-md border px-3 font-medium hover:bg-subtle aria-expanded:bg-subtle ${
          active ? "border-primary" : "border-border"
        }`}
      >
        {m.filter_mail()}
        {active && <span className="max-w-48 truncate font-normal">: {active}</span>}
        <span aria-hidden="true">▾</span>
      </button>
      {active && (
        <button
          type="button"
          onClick={() => {
            // × verschwindet mit dem Filter; der Fokus soll nicht auf body fallen
            frame.current?.querySelector("button")?.focus();
            onChange({ ...filter, mailFrom: "", mailTo: "", mailSubject: "", mailAttachment: false });
          }}
          aria-label={m.filter_choice_clear({ name: m.filter_mail() })}
          className="flex size-9 items-center justify-center rounded-md text-muted hover:bg-subtle hover:text-fg"
        >
          <span aria-hidden="true">×</span>
        </button>
      )}
      {open && (
        <fieldset className="absolute top-10 left-0 z-20 m-0 flex w-72 flex-col gap-3 rounded-lg border border-border bg-bg p-3 shadow-lg">
          <legend className="sr-only">{m.filter_mail_legend()}</legend>
          {FIELDS.map((f) => (
            <label key={f.name} className="flex flex-col gap-1.5 font-medium">
              {f.label()}
              <input
                value={filter[f.name]}
                maxLength={MAIL_FILTER_MAX}
                autoCapitalize="none"
                onChange={(e) => onChange({ ...filter, [f.name]: e.target.value })}
                className={feldKlasse}
              />
            </label>
          ))}
          <label className="flex h-9 items-center gap-2 font-medium">
            <input
              type="checkbox"
              checked={filter.mailAttachment}
              onChange={(e) => onChange({ ...filter, mailAttachment: e.target.checked })}
              className="size-4"
            />
            {m.filter_mail_attachment()}
          </label>
          <p className="m-0 text-muted text-xs">
            {m.filter_mail_hint()} {canSeeEnvelopes(ich.data) ? m.filter_mail_to_envelope() : m.filter_mail_to_cc()}
          </p>
        </fieldset>
      )}
    </div>
  );
}
