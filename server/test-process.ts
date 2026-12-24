import { execFileSync } from "node:child_process";

/** Ob ein Prozess noch läuft; ein beendeter, den niemand abgeholt hat (Zombie), zählt nicht */
export function isRunning(pid: number): boolean {
  try {
    return !execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" })
      .trim()
      .startsWith("Z");
  } catch {
    return false;
  }
}
