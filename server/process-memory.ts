import { dlopen } from "bun:ffi";

/*
 * Kindprozesse, die fremde Dateien lesen, laufen unter demselben Benutzer wie die App. Ohne diesen Schritt könnten sie
 * deren Umgebung und Speicher über /proc lesen, und damit Datenbank-URL und Schlüssel.
 */

/** PR_SET_DUMPABLE aus linux/prctl.h: Mit 0 gehört /proc/<pid> root, und kein Prozess desselben Benutzers liest mit */
const PR_SET_DUMPABLE = 4;

/** Sperrt Umgebung und Speicher dieses Prozesses für andere Prozesse desselben Benutzers; nur Linux, sonst ohne Wirkung */
export function protectProcessMemory(): void {
  if (process.platform !== "linux") return;
  try {
    const { symbols } = dlopen("libc.so.6", {
      prctl: { args: ["i32", "u64", "u64", "u64", "u64"], returns: "i32" },
    });
    if (symbols.prctl(PR_SET_DUMPABLE, 0, 0, 0, 0) !== 0) throw new Error("prctl abgelehnt");
  } catch (err) {
    console.warn(
      `Umgebung nicht vor Kindprozessen geschützt: ${err instanceof Error ? err.message.split("\n")[0] : err}`,
    );
  }
}
