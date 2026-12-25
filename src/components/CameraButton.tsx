import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { documentKeys } from "../lib/keys.ts";
import { uploadFiles } from "../lib/upload-files.ts";
import { m } from "../paraglide/messages.js";
import { UploadDuplicates } from "./UploadDuplicates.tsx";
import { UploadFailures } from "./UploadFailures.tsx";

/**
 * „Foto aufnehmen“: öffnet auf dem Handy die Kamera (capture, auch auf dem iPhone), am Rechner die Dateiauswahl für
 * Bilder. Jedes Foto geht sofort über den normalen Upload in den Eingang; danach lässt sich das nächste aufnehmen.
 */
export function CameraButton() {
  const queryClient = useQueryClient();
  const eingabe = useRef<HTMLInputElement>(null);
  // Zählt die Fotos auf dieser Seite, damit man sieht, dass das letzte angekommen ist
  const [anzahl, setAnzahl] = useState(0);
  const hochladen = useMutation({
    mutationFn: (dateien: File[]) => uploadFiles(dateien),
    onSuccess: (r) => setAnzahl((a) => a + r.added),
    onSettled: () => queryClient.invalidateQueries({ queryKey: documentKeys.lists }),
  });
  return (
    <>
      <input
        ref={eingabe}
        type="file"
        accept="image/*"
        capture="environment"
        data-testid="foto"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const dateien = [...(e.target.files ?? [])];
          e.target.value = "";
          if (dateien.length) hochladen.mutate(dateien);
        }}
      />
      <button
        type="button"
        onClick={() => eingabe.current?.click()}
        disabled={hochladen.isPending}
        className="h-10 rounded-md border border-border px-4 font-medium text-sm hover:bg-subtle disabled:opacity-60"
      >
        {hochladen.isPending ? m.photo_busy() : m.photo_take()}
      </button>
      {hochladen.isSuccess && anzahl > 0 && (
        <span role="status" className="text-sm">
          {m.photo_done({ anzahl: String(anzahl) })}
        </span>
      )}
      {hochladen.data && <UploadFailures failed={hochladen.data.failed} />}
      {hochladen.data && <UploadDuplicates doppelt={hochladen.data.duplicates} />}
    </>
  );
}
