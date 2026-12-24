import { and, eq, inArray, isNotNull, notExists, sql } from "drizzle-orm";
import type { Datenbank } from "../db/client.ts";
import { companyAccess, companyMailboxes, quellen } from "../db/schema.ts";
import type { DirectoryMailbox } from "./microsoft-directory.ts";

/*
 * Gleicht die gespeicherte Liste der Firmenpostfächer mit der des Anbieters ab. Legt nie eine Quelle an und entfernt nie
 * eine: Was abgerufen wird, wählt der Inhaber (company-mailboxes.ts), und Archiviertes bleibt in jedem Fall.
 */

type Tx = Parameters<Parameters<Datenbank["transaction"]>[0]>[0];
type MailboxRow = typeof companyMailboxes.$inferSelect;

/** Verschwunden, bestätigt und ohne Quelle: Name und Adresse werden nicht mehr gebraucht */
export const dropForgottenMailboxes = (tx: Tx) =>
  tx
    .delete(companyMailboxes)
    .where(
      and(
        isNotNull(companyMailboxes.verschwundenAm),
        companyMailboxes.gesehen,
        notExists(tx.select({ id: quellen.id }).from(quellen).where(eq(quellen.firmenpostfachId, companyMailboxes.id))),
      ),
    );

/** Was sich an einem bekannten Postfach geändert hat; kam es zurück, ist das wieder ein Hinweis */
function changes(alt: MailboxRow, neu: DirectoryMailbox): Partial<MailboxRow> | null {
  const zurueck = alt.verschwundenAm !== null;
  if (!zurueck && alt.name === neu.name && alt.adresse === neu.adresse) return null;
  return { name: neu.name, adresse: neu.adresse, ...(zurueck ? { verschwundenAm: null, gesehen: false } : {}) };
}

/**
 * Übernimmt eine vollständige Liste. Bei der ersten sieht der Inhaber alles in der Auswahl, danach ist jedes neue und
 * jedes verschwundene Postfach ein Hinweis (gesehen = false), bis er ihn bestätigt.
 */
export async function applyDirectory(
  tx: Tx,
  accessId: string,
  liste: DirectoryMailbox[],
  { ersteListe, jetzt }: { ersteListe: boolean; jetzt: Date },
) {
  // Zwei Abgleiche zugleich (Worker und Knopf) nacheinander
  const [zugang] = await tx
    .select({ id: companyAccess.id })
    .from(companyAccess)
    .where(eq(companyAccess.id, accessId))
    .for("update");
  // Inzwischen entfernt, während die Liste kam
  if (!zugang) return;
  const bekannte = await tx.select().from(companyMailboxes).where(eq(companyMailboxes.zugangId, accessId));
  const nachId = new Map(bekannte.map((p) => [p.externeId, p]));
  const neue = liste.filter((p) => !nachId.has(p.externeId));
  // In Teilen: Postgres nimmt höchstens 65535 Parameter je Anweisung
  for (const teil of Array.from({ length: Math.ceil(neue.length / 1000) }, (_, i) =>
    neue.slice(i * 1000, (i + 1) * 1000),
  ))
    await tx
      .insert(companyMailboxes)
      .values(teil.map((p) => ({ zugangId: accessId, ...p, gesehen: ersteListe, gefundenAm: jetzt })));
  for (const p of liste) {
    const alt = nachId.get(p.externeId);
    const felder = alt && changes(alt, p);
    if (!alt || !felder) continue;
    await tx.update(companyMailboxes).set(felder).where(eq(companyMailboxes.id, alt.id));
    // Dasselbe Postfach unter neuer Adresse: Der Stand des Abrufs (UID) gilt weiter
    if (alt.adresse !== p.adresse)
      await tx
        .update(quellen)
        .set({
          benutzer: p.adresse,
          // „anna@firma.de (Posteingang)“ folgt mit; einen selbst gewählten Namen lässt Belegt
          name: sql`case when starts_with(${quellen.name}, ${alt.adresse})
                         then ${p.adresse} || substr(${quellen.name}, length(${alt.adresse}) + 1) else ${quellen.name} end`,
        })
        .where(eq(quellen.firmenpostfachId, alt.id));
  }
  const da = new Set(liste.map((p) => p.externeId));
  const weg = bekannte.filter((p) => !p.verschwundenAm && !da.has(p.externeId)).map((p) => p.id);
  if (weg.length)
    await tx
      .update(companyMailboxes)
      .set({ verschwundenAm: jetzt, gesehen: false })
      .where(inArray(companyMailboxes.id, weg));
  await dropForgottenMailboxes(tx);
  await tx
    .update(companyAccess)
    .set({ abgeglichenAm: jetzt, letzterFehler: null })
    .where(eq(companyAccess.id, accessId));
}

/** Hält einen gescheiterten Abgleich fest, nur wenn sich die Meldung ändert (sonst ein Audit-Eintrag je Versuch) */
export const recordSyncError = (tx: Tx, accessId: string, fehler: string) =>
  tx
    .update(companyAccess)
    .set({ letzterFehler: fehler })
    .where(and(eq(companyAccess.id, accessId), sql`${companyAccess.letzterFehler} is distinct from ${fehler}`));
