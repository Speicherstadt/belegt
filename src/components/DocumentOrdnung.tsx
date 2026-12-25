import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { canEdit } from "../../shared/roles.ts";
import { api, type Ordnung, type OrdnungAenderung } from "../lib/api.ts";
import { accessKeys, organizationKeys } from "../lib/keys.ts";
import { orderErrorText } from "../lib/order-error.ts";
import { feldwertText } from "../lib/ordnung.ts";
import { useCorrespondents, useDocumentTypes, useTags } from "../lib/queries.ts";
import { m } from "../paraglide/messages.js";
import { DocumentFields } from "./DocumentFields.tsx";
import { feldKlasse } from "./FieldInput.tsx";
import { PartyChip } from "./PartyChip.tsx";
import { QuickCreate } from "./QuickCreate.tsx";
import { TagAdd } from "./TagAdd.tsx";
import { TagChip } from "./TagChip.tsx";

export { feldLabel } from "../lib/ordnung.ts";

/**
 * Korrespondent, Tags, Dokumenttyp und eigene Felder eines Dokuments: für alle lesbar, für den Inhaber änderbar. Metadaten, nicht das
 * Original; jede Änderung steht im Verlauf.
 */
export function DocumentOrdnung({
  dokumentId,
  ordnung,
  geloescht,
}: {
  dokumentId: string;
  ordnung: Ordnung;
  geloescht: boolean;
}) {
  const ich = useQuery({ queryKey: accessKeys.me, queryFn: api.ich });
  const schreiben = canEdit(ich.data) && !geloescht;
  const tags = useTags();
  const typen = useDocumentTypes();
  const korrespondenten = useCorrespondents(schreiben);
  const felder = useQuery({ queryKey: organizationKeys.fields, queryFn: api.felder });
  const queryClient = useQueryClient();
  const aendern = useMutation({
    mutationFn: (a: OrdnungAenderung) => api.ordnen(dokumentId, a),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  const zugewiesen = new Set(ordnung.tags.map((t) => t.id));
  const frei = tags.data?.filter((t) => !zugewiesen.has(t.id)) ?? [];
  const wertJeFeld = new Map(ordnung.felder.map((f) => [f.feldId, f.wert]));

  return (
    <section aria-labelledby="ordnung" className="flex flex-col gap-3 rounded-lg border border-border p-4">
      <h2 id="ordnung" className="m-0 font-semibold text-base">
        {m.order_title()}
      </h2>
      <div className="flex flex-col gap-2 text-sm">
        <h3 className="m-0 font-medium text-muted text-sm">{m.order_tags()}</h3>
        {ordnung.tags.length ? (
          <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0" aria-label={m.order_tags()}>
            {ordnung.tags.map((t) => (
              <li key={t.id} className="max-w-full">
                <TagChip tag={t} onEntfernen={schreiben ? () => aendern.mutate({ tagsWeg: [t.id] }) : undefined} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="m-0 text-muted">{m.order_no_tags()}</p>
        )}
        {schreiben && !!tags.data?.length && <TagAdd tags={frei} onAdd={(id) => aendern.mutate({ tagsHinzu: [id] })} />}
        {schreiben && (
          <QuickCreate
            was={m.quick_create_tag()}
            anlegen={async (name) => {
              const tag = await api.tagAnlegen({ name, farbe: "grau" });
              await aendern.mutateAsync({ tagsHinzu: [tag.id] });
            }}
          />
        )}
      </div>
      <div className="flex flex-col gap-2 text-sm">
        {schreiben ? (
          <label className="flex flex-col gap-1.5 font-medium">
            {m.order_party()}
            <select
              value={ordnung.korrespondent?.id ?? ""}
              onChange={(e) => aendern.mutate({ korrespondent: e.target.value || null })}
              className={feldKlasse}
            >
              <option value="">{m.order_party_none()}</option>
              {(korrespondenten.data ?? []).map((k) => (
                <option key={k.id} value={k.id}>
                  {k.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {schreiben ? (
          <QuickCreate
            was={m.order_party()}
            anlegen={async (name) => {
              const k = await api.korrespondentAnlegen({ name });
              await aendern.mutateAsync({ korrespondent: k.id });
            }}
          />
        ) : (
          <p className="m-0 flex flex-wrap items-center gap-1.5">
            <span className="text-muted">{m.order_party()}: </span>
            {ordnung.korrespondent ? <PartyChip korrespondent={ordnung.korrespondent} /> : m.order_party_none()}
          </p>
        )}
      </div>
      <div className="flex flex-col gap-2 text-sm">
        {schreiben ? (
          <label className="flex flex-col gap-1.5 font-medium">
            {m.order_doctype()}
            <select
              value={ordnung.dokumenttyp?.id ?? ""}
              onChange={(e) => aendern.mutate({ dokumenttyp: e.target.value || null })}
              className={feldKlasse}
            >
              <option value="">{m.order_doctype_none()}</option>
              {(typen.data ?? []).map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {schreiben ? (
          <QuickCreate
            was={m.order_doctype()}
            anlegen={async (name) => {
              const typ = await api.dokumenttypAnlegen({ name, vorgabeArt: null });
              await aendern.mutateAsync({ dokumenttyp: typ.id });
            }}
          />
        ) : (
          <p className="m-0">
            <span className="text-muted">{m.order_doctype()}: </span>
            {ordnung.dokumenttyp?.name ?? m.order_doctype_none()}
          </p>
        )}
      </div>
      {schreiben
        ? !!felder.data?.length && <DocumentFields documentId={dokumentId} fields={felder.data} values={wertJeFeld} />
        : ordnung.felder.length > 0 && (
            <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
              {ordnung.felder.map((f) => (
                <div key={f.feldId} className="contents">
                  <dt className="text-muted">{f.name}</dt>
                  <dd className="m-0 break-words">
                    {f.typ === "link" ? (
                      <a href={String(f.wert)} target="_blank" rel="noopener noreferrer" className="underline">
                        {String(f.wert)}
                      </a>
                    ) : (
                      feldwertText(f.typ, f.wert)
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          )}
      {aendern.error && (
        <p role="alert" className="m-0 text-red-700 text-sm dark:text-red-400">
          {orderErrorText(aendern.error)}
        </p>
      )}
    </section>
  );
}
