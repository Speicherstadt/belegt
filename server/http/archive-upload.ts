import { isMailArchive } from "../documents/mail-archive.ts";
import { detectMimeType } from "../documents/mime-type.ts";
import { isRestricted, type Sicht } from "../zugang/sicht.ts";

/** Ein ganzes Mailarchiv, das der Zugang nach dem Hochladen nicht sähe; er erfährt gleich, wer es aufnimmt */
export const isHiddenArchive = (sicht: Sicht | undefined, bytes: Uint8Array, dateiname: string): boolean =>
  !!sicht && isRestricted(sicht) && isMailArchive({ mimeType: detectMimeType(bytes), dateiname });
