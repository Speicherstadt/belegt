import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { MAX_SCOPE_ADDRESSES, type Permission, type Scope } from "../../shared/roles.ts";
import { api } from "../lib/api.ts";
import { organizationKeys } from "../lib/keys.ts";
import { invalidAddresses, scopeToSave } from "../lib/scope.ts";
import { m } from "../paraglide/messages.js";

export const LEERER_SICHTBEREICH: Scope = {
  tags: [],
  dokumenttypen: [],
  korrespondenten: [],
  ohneTags: [],
  ohneOrdnung: false,
  mailadressen: [],
  nurEigeneMails: false,
};

export interface MitarbeiterWahl {
  recht: Permission;
  sichtbereich: Scope;
}

/** Namen zu den IDs eines Sichtbereichs, für die Zusammenfassung */
export function useNamen() {
  const tags = useQuery({ queryKey: organizationKeys.tags, queryFn: api.tags });
  const typen = useQuery({ queryKey: organizationKeys.documentTypes, queryFn: api.dokumenttypen });
  const korrespondenten = useQuery({ queryKey: organizationKeys.correspondents, queryFn: api.korrespondenten });
  return {
    tags: tags.data ?? [],
    typen: typen.data ?? [],
    korrespondenten: korrespondenten.data ?? [],
    name: new Map(
      [...(tags.data ?? []), ...(typen.data ?? []), ...(korrespondenten.data ?? [])].map((e) => [e.id, e.name]),
    ),
  };
}

/** Der Sichtbereich in einem Satz, wie in docs/zugaenge.md beschrieben */
export function sichtbereichText(b: Scope, name: Map<string, string>): string {
  const liste = (ids: string[]) => ids.map((id) => m.scope_quoted({ name: name.get(id) ?? "?" })).join(m.scope_or());
  const teile = [
    b.tags.length ? m.scope_text_tags({ liste: liste(b.tags) }) : "",
    b.dokumenttypen.length ? m.scope_text_types({ liste: liste(b.dokumenttypen) }) : "",
    b.korrespondenten.length ? m.scope_text_parties({ liste: liste(b.korrespondenten) }) : "",
  ].filter(Boolean);
  const mails = b.mailadressen?.length
    ? m.scope_text_mails({ liste: b.mailadressen.map((a) => m.scope_quoted({ name: a })).join(m.scope_or()) })
    : "";
  if (b.nurEigeneMails)
    return [m.scope_text_only({ mails }), b.ohneTags.length ? m.scope_text_except({ liste: liste(b.ohneTags) }) : ""]
      .filter(Boolean)
      .join(", ");
  return [
    teile.length ? m.scope_text_with({ teile: teile.join(m.scope_and()) }) : m.scope_text_all(),
    mails && m.scope_text_plus({ mails }),
    b.ohneTags.length ? m.scope_text_except({ liste: liste(b.ohneTags) }) : "",
    b.ohneOrdnung ? m.scope_text_unsorted() : "",
  ]
    .filter(Boolean)
    .join(", ");
}

function Auswahl({
  legende,
  hinweis,
  eintraege,
  gewaehlt,
  setzen,
}: {
  legende: string;
  hinweis: string;
  eintraege: { id: string; name: string }[];
  gewaehlt: string[];
  setzen: (ids: string[]) => void;
}) {
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-1.5 rounded-md border border-border p-3">
      <legend className="px-1 font-medium text-sm">{legende}</legend>
      <p className="m-0 text-muted text-xs">{hinweis}</p>
      {eintraege.length === 0 && <p className="m-0 text-muted text-sm">{m.scope_none()}</p>}
      <div className="flex max-h-40 flex-col gap-1 overflow-y-auto">
        {eintraege.map((e) => (
          <label key={e.id} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4"
              checked={gewaehlt.includes(e.id)}
              onChange={(ev) => setzen(ev.target.checked ? [...gewaehlt, e.id] : gewaehlt.filter((x) => x !== e.id))}
            />
            {e.name}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Mailadressen, deren Mails der Mitarbeiter sieht: eine je Zeile, so bleibt nichts Getipptes ohne Knopf liegen */
function OwnMails({ scope, set, email }: { scope: Scope; set: (part: Partial<Scope>) => void; email?: string }) {
  const id = useId();
  const lines = scope.mailadressen ?? [];
  const { mailadressen: addresses = [], ...rest } = scopeToSave(scope);
  const invalid = invalidAddresses(scope);
  const suggestion = email && !addresses.includes(email.toLowerCase()) ? email : null;
  const seesAll =
    !scope.nurEigeneMails && !rest.tags.length && !rest.dokumenttypen.length && !rest.korrespondenten.length;
  const problem = invalid.length
    ? m.scope_mail_invalid({ liste: invalid.map((a) => m.scope_quoted({ name: a })).join(", ") })
    : addresses.length > MAX_SCOPE_ADDRESSES
      ? m.scope_mail_too_many({ max: MAX_SCOPE_ADDRESSES })
      : scope.nurEigeneMails && !addresses.length
        ? m.scope_mail_missing()
        : null;
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-2 rounded-md border border-border p-3">
      <legend className="px-1 font-medium text-sm">{m.scope_mail()}</legend>
      <p id={`${id}-hint`} className="m-0 text-muted text-xs">
        {m.scope_mail_hint()}
      </p>
      <label className="flex flex-col gap-1.5 text-sm">
        {m.scope_mail_addresses()}
        <textarea
          rows={3}
          inputMode="email"
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          value={lines.join("\n")}
          aria-invalid={!!problem}
          aria-describedby={`${id}-hint ${id}-problem`}
          onChange={(e) => set({ mailadressen: e.target.value.split("\n") })}
          className="rounded-md border border-border bg-bg px-3 py-2 font-normal"
        />
      </label>
      {suggestion && (
        <button
          type="button"
          onClick={() => set({ mailadressen: [...lines.filter((l) => l.trim()), suggestion] })}
          className="min-h-8 self-start rounded-md border border-border px-3 py-1 text-left font-medium text-sm [overflow-wrap:anywhere] hover:bg-subtle"
        >
          {m.scope_mail_suggest({ email: suggestion })}
        </button>
      )}
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-4 shrink-0"
          checked={!!scope.nurEigeneMails}
          onChange={(e) => set({ nurEigeneMails: e.target.checked })}
        />
        {m.scope_mail_only()}
      </label>
      <p id={`${id}-problem`} role="alert" className="m-0 text-red-700 text-sm empty:hidden dark:text-red-400">
        {problem}
      </p>
      {!!addresses.length && seesAll && <p className="m-0 text-sm">{m.scope_mail_no_effect()}</p>}
    </fieldset>
  );
}

/** Recht und Sichtbereich eines Mitarbeiters wählen (Zugänge: einladen und ändern); email: die Adresse des Kontos */
export function ScopeEditor({
  wert,
  aendern,
  email,
}: {
  wert: MitarbeiterWahl;
  aendern: (w: MitarbeiterWahl) => void;
  email?: string;
}) {
  const namen = useNamen();
  const b = wert.sichtbereich;
  const setze = (teil: Partial<Scope>) => aendern({ ...wert, sichtbereich: { ...b, ...teil } });
  return (
    <div className="flex flex-col gap-3">
      <label className="flex flex-col gap-1.5 self-start font-medium text-sm">
        {m.scope_right()}
        <select
          value={wert.recht}
          onChange={(e) => aendern({ ...wert, recht: e.target.value as Permission })}
          className="h-9 rounded-md border border-border bg-bg px-3 font-normal"
        >
          <option value="lesen">{m.scope_right_read()}</option>
          <option value="bearbeiten">{m.scope_right_edit()}</option>
        </select>
      </label>
      <OwnMails scope={b} set={setze} email={email} />
      <div className="grid gap-3 sm:grid-cols-2">
        {!b.nurEigeneMails && (
          <>
            <Auswahl
              legende={m.scope_tags()}
              hinweis={m.scope_any_hint()}
              eintraege={namen.tags}
              gewaehlt={b.tags}
              setzen={(tags) => setze({ tags })}
            />
            <Auswahl
              legende={m.scope_types()}
              hinweis={m.scope_any_hint()}
              eintraege={namen.typen}
              gewaehlt={b.dokumenttypen}
              setzen={(dokumenttypen) => setze({ dokumenttypen })}
            />
            <Auswahl
              legende={m.scope_parties()}
              hinweis={m.scope_any_hint()}
              eintraege={namen.korrespondenten}
              gewaehlt={b.korrespondenten}
              setzen={(korrespondenten) => setze({ korrespondenten })}
            />
          </>
        )}
        <Auswahl
          legende={m.scope_excluded()}
          hinweis={m.scope_excluded_hint()}
          eintraege={namen.tags}
          gewaehlt={b.ohneTags}
          setzen={(ohneTags) => setze({ ohneTags })}
        />
      </div>
      {!b.nurEigeneMails && (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="size-4"
            checked={b.ohneOrdnung}
            onChange={(e) => setze({ ohneOrdnung: e.target.checked })}
          />
          {m.scope_unsorted()}
        </label>
      )}
      <p className="m-0 text-muted text-sm">{sichtbereichText(scopeToSave(b), namen.name)}</p>
    </div>
  );
}
