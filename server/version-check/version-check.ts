import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { VersionCheck } from "../../shared/api/health.ts";
import { mitAkteur } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { versionCheckSettings, versionCheckState } from "../db/schema.ts";
import { VERSION } from "../runtime.ts";

/*
 * Hinweis auf neue Versionen (docs/betrieb.md#neue-version), nur wenn der Inhaber ihn einschaltet: Der Worker fragt
 * einmal am Tag die öffentliche Liste der Releases bei GitHub ab. Die Anfrage ist für jede Installation gleich und
 * nennt nichts über sie. Aus der Antwort nimmt Belegt nur Versionsnummern.
 */

export const RELEASES_URL = "https://api.github.com/repos/Speicherstadt/belegt/releases?per_page=30";
const RELEASE_NOTES_URL = "https://github.com/Speicherstadt/belegt/releases/tag/v";

const TIMEOUT_MS = 10_000;
/** 30 Releases mit ihren Texten sind weit kleiner */
const MAX_BYTES = 2 * 1024 * 1024;

const NUMBER = "(0|[1-9][0-9]{0,8})";
const STABLE = new RegExp(`^v?${NUMBER}\\.${NUMBER}\\.${NUMBER}$`);
/** Die installierte Version darf ein Release Candidate sein (0.2.0-rc.1) oder einen Zusatz zum Build tragen (+abc) */
const INSTALLED = new RegExp(`^${NUMBER}\\.${NUMBER}\\.${NUMBER}(-[0-9A-Za-z.-]+)?(?:\\+[0-9A-Za-z.-]+)?$`);

/** Major, Minor, Patch nacheinander: der erste Unterschied zählt */
const compare = (a: number[], b: number[]) => a.map((n, i) => n - b[i]!).find((d) => d !== 0) ?? 0;

/**
 * Ob die stabile Version latest nach der installierten kommt (Semver 11). Eine Vorabversion liegt vor ihrer fertigen.
 * Ein Stand, der keine Version ist, bekommt nie einen Hinweis; ein Entwicklungsstand trägt die Nummer des letzten
 * Releases und bekommt ihn mit dem nächsten.
 */
export function isNewer(latest: string, installed: string): boolean {
  const l = STABLE.exec(latest);
  const i = INSTALLED.exec(installed);
  if (!l || !i) return false;
  const order = compare(l.slice(1, 4).map(Number), i.slice(1, 4).map(Number));
  return order > 0 || (order === 0 && !!i[4]);
}

const Releases = z.array(z.object({ tag_name: z.string(), draft: z.boolean(), prerelease: z.boolean() }));

/** Die höchste stabile Version der Liste ohne „v“; null, wenn keine dabei ist */
export function newestStable(body: unknown): string | null {
  return (
    Releases.parse(body)
      .filter((r) => !r.draft && !r.prerelease)
      .map((r) => STABLE.exec(r.tag_name)?.slice(1, 4).map(Number))
      .filter((v) => v !== undefined)
      .sort(compare)
      .at(-1)
      ?.join(".") ?? null
  );
}

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

async function readLimited(res: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of res.body ?? []) {
    chunks.push(chunk);
    if (chunks.reduce((sum, c) => sum + c.length, 0) > MAX_BYTES) throw new Error("Antwort zu groß");
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function fetchNewestVersion(get: Fetch = fetch, { timeoutMs = TIMEOUT_MS } = {}): Promise<string | null> {
  const res = await get(RELEASES_URL, {
    // GitHub verlangt einen User-Agent; dieser ist für jede Installation gleich und nennt keine Version
    headers: { accept: "application/vnd.github+json", "user-agent": "belegt" },
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`Antwort ${res.status}`);
  return newestStable(JSON.parse(await readLimited(res)));
}

/**
 * Fragt nach, wenn der Hinweis an ist und der letzte Versuch einen Tag her ist. Der Versuch steht vor der Anfrage in der
 * Datenbank: So fragt auch nach einem Fehler, einem Neustart oder mit zwei Workern niemand öfter.
 */
export async function checkForUpdate(db: Datenbank, get?: Fetch): Promise<void> {
  const due = await db.execute(sql`
    insert into versionspruefung (id, versucht_am)
    select 1, now() from versionspruefung_einstellungen where id = 1 and an
    on conflict (id) do update set versucht_am = now()
      where versionspruefung.versucht_am <= now() - interval '1 day'
    returning id`);
  if (!due.length) return;
  const newest = await fetchNewestVersion(get);
  await db
    .update(versionCheckState)
    .set({ geprueftAm: sql`now()`, neueste: newest })
    .where(eq(versionCheckState.id, 1));
}

export const VersionCheckInput = z.object({ an: z.boolean() });

export async function loadVersionCheck(db: Datenbank): Promise<VersionCheck> {
  const [settings] = await db.select().from(versionCheckSettings).where(eq(versionCheckSettings.id, 1));
  const [last] = settings?.an ? await db.select().from(versionCheckState).where(eq(versionCheckState.id, 1)) : [];
  const newest = last?.neueste;
  return {
    an: settings?.an ?? false,
    installiert: VERSION,
    geprueftAm: last?.geprueftAm?.toISOString() ?? null,
    neu: newest && isNewer(newest, VERSION) ? { version: newest, hinweise: `${RELEASE_NOTES_URL}${newest}` } : null,
  };
}

/** Schaltet den Hinweis ein oder aus; steht mit Person im Audit-Log */
export async function saveVersionCheck(db: Datenbank, an: boolean, actor: string): Promise<VersionCheck> {
  await mitAkteur(db, actor, (tx) =>
    tx
      .insert(versionCheckSettings)
      .values({ id: 1, an })
      .onConflictDoUpdate({ target: versionCheckSettings.id, set: { an, geaendertAm: sql`now()` } }),
  );
  return loadVersionCheck(db);
}

/** Für Abschnitt 7 der Verfahrensdokumentation: nichts, solange der Hinweis aus ist */
export async function describeVersionCheck(db: Datenbank): Promise<string[]> {
  return (await loadVersionCheck(db)).an
    ? [
        "Einmal am Tag fragt der Server bei GitHub (api.github.com) die öffentliche Liste der Versionen von Belegt ab und zeigt dem Inhaber eine neuere an. Übertragen werden dabei keine Angaben zum Betrieb, zur Installation oder zu Dokumenten; GitHub sieht die IP-Adresse des Servers. Updates spielt Belegt nicht selbst ein. Ein- und Ausschalten stehen mit Akteur im Protokoll.",
      ]
    : [];
}
