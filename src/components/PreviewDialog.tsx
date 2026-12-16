import { useEffect, useRef } from "react";
import { dateiUrl } from "../lib/api.ts";
import { m } from "../paraglide/messages.js";
import { PdfPages } from "./PdfPages.tsx";

/** Ob es die schnelle Vorschau gibt: PDF (als Seitenbilder) und gängige Bilder */
export const hatVorschau = (mimeType: string) =>
  mimeType === "application/pdf" || (mimeType.startsWith("image/") && mimeType !== "image/heic");

/**
 * Schnelle Vorschau aus der Liste: ein Dialog mit den Seiten eines PDFs oder dem Bild, ohne die Liste zu verlassen. Escape bei geschlossener Auswahl oder „Schließen“
 * führen zurück, der Fokus geht dann an den Knopf, der ihn geöffnet hat (natives dialog)
 */
export function PreviewDialog({
  dokument,
  titel,
  onClose,
}: {
  dokument: { id: string; mimeType: string };
  titel: string;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      onClose={onClose}
      onKeyDownCapture={(event) => {
        if (event.key !== "Escape") return;
        const mehr = event.currentTarget.querySelector<HTMLButtonElement>(
          '.pdf-viewer-toolbar button[aria-controls][aria-expanded="true"]',
        );
        if (!mehr) return;
        // Auch nach Tab aus der Leiste zuerst „Mehr“ schließen und den Dialog offen lassen.
        event.preventDefault();
        event.stopPropagation();
        mehr.click();
        mehr.focus();
      }}
      aria-label={m.preview_title({ name: titel })}
      className="m-auto h-[90vh] w-[min(56rem,95vw)] rounded-lg border border-border bg-bg p-0 text-fg backdrop:bg-black/50"
    >
      <div className="flex h-full flex-col">
        <div className="flex items-center justify-between gap-3 border-border border-b px-4 py-2">
          <span className="min-w-0 truncate font-medium text-sm">{titel}</span>
          <button
            type="button"
            onClick={() => dialog.current?.close()}
            className="h-9 rounded-md border border-border px-3 font-medium text-sm hover:bg-subtle"
          >
            {m.drop_close()}
          </button>
        </div>
        {dokument.mimeType === "application/pdf" ? (
          <PdfPages dokumentId={dokument.id} className="min-h-0 flex-1 bg-subtle p-3" />
        ) : (
          <img
            src={dateiUrl(dokument.id, true)}
            alt={titel}
            className="m-auto min-h-0 max-w-full flex-1 object-contain p-4"
          />
        )}
      </div>
    </dialog>
  );
}
