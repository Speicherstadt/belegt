import type { FailedUpload } from "../lib/upload-files.ts";
import { m } from "../paraglide/messages.js";

/** Dateien, die beim Hochladen nicht angekommen sind, je mit Grund; die übrigen sind im Archiv. text: eigener Satz */
export function UploadFailures({
  failed,
  text = m.upload_failed_file,
}: {
  failed: FailedUpload[];
  text?: (values: { name: string; meldung: string }) => string;
}) {
  if (!failed.length) return null;
  return (
    <div role="alert">
      <ul className="m-0 flex list-none flex-col gap-1 p-0 text-red-700 text-sm dark:text-red-400">
        {failed.map((f, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: Namen können doppelt sein, die Liste ändert sich nicht
          <li key={i} className="break-words">
            {text({ name: f.name, meldung: f.reason })}
          </li>
        ))}
      </ul>
    </div>
  );
}
