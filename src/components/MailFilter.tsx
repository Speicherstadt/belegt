import { useQuery } from "@tanstack/react-query";
import { MAIL_FILTER_MAX } from "../../shared/mail-search.ts";
import { canSeeEnvelopes } from "../../shared/roles.ts";
import { api, type ListenFilter } from "../lib/api.ts";
import { accessKeys } from "../lib/keys.ts";
import { usePopover } from "../lib/popover.ts";
import { m } from "../paraglide/messages.js";
import { FILTER_BUTTON } from "./ChoiceFilter.tsx";
import { feldKlasse } from "./FieldInput.tsx";

const FIELDS = [
  { name: "mailFrom", label: () => m.mail_from() },
  { name: "mailTo", label: () => m.mail_to() },
  { name: "mailSubject", label: () => m.mail_subject() },
] as const;

/**
 * Mails nach Von, An (mit Cc), Betreff und Anhang filtern, als Knopf mit Feldern wie die übrigen Filter. Der Knopf sagt,
 * was gilt. Dieselben Angaben gehen als Kürzel im Suchfeld (shared/mail-search.ts)
 */
export function MailFilter({ filter, onChange }: { filter: ListenFilter; onChange: (f: ListenFilter) => void }) {
  const { open, setOpen, frame } = usePopover();
  const ich = useQuery({ queryKey: accessKeys.me, queryFn: api.ich });
  const active = [
    ...FIELDS.filter((f) => filter[f.name].trim()).map((f) => `${f.label()} ${filter[f.name].trim()}`),
    ...(filter.mailAttachment ? [m.filter_mail_attachment()] : []),
  ].join(", ");
  return (
    <div ref={frame} className="relative text-sm">
      <button
        type="button"
        aria-expanded={open}
        aria-label={active ? `${m.filter_mail()}: ${active}` : m.filter_mail()}
        onClick={() => setOpen(!open)}
        className={`${FILTER_BUTTON} ${active ? "border-primary" : ""}`}
      >
        {m.filter_mail()}
        {active && <span className="max-w-48 truncate font-normal">: {active}</span>}
        <span aria-hidden="true">▾</span>
      </button>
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
