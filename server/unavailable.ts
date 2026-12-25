/*
 * Ein Dienst oder der Speicher ist gerade nicht da: Das liegt nicht am Dokument. Der Worker hält dann nichts am Dokument
 * fest, beendet den Lauf und versucht es beim nächsten wieder.
 */

export const unavailable = (message: string) => Object.assign(new Error(message), { unavailable: true });
export const isUnavailable = (err: unknown): err is Error => err instanceof Error && "unavailable" in err;
