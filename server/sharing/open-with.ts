import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, sql } from "drizzle-orm";
import { mitAkteur as withActor } from "../db/akteur.ts";
import type { Datenbank as Database } from "../db/client.ts";
import { freigaben as linkGrants } from "../db/schema.ts";

/*
 * „Öffnen mit …“: Belegt gibt einer anderen App (Office im Browser, Editor) einen kurzlebigen Link auf das Original.
 * Die App holt damit eine Kopie; was sie daraus macht, ist ein neues Dokument, das Original bleibt unverändert.
 */

/** Wie lange ein Link gilt; die App holt die Datei gleich nach dem Öffnen */
export const OPEN_WITH_EXPIRY_MINUTES = 10;

export interface OpenWith {
  /** Name der App auf dem Knopf, aus der Einstellung */
  name: string;
  /** Adresse der App mit {url} (Link auf die Datei), optional {name} (Dateiname) */
  url: string;
}

export type LinkPurpose = "oeffnen" | "teilen";

export const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
/** Form eines Links: 32 Zufallsbytes als base64url */
export const isLinkToken = (token: string) => /^[A-Za-z0-9_-]{43}$/.test(token);

/** Legt eine Freigabe an; den Klartext gibt es nur hier */
export async function createLinkGrant(
  db: Database,
  documentId: string,
  actor: string,
  minutes = OPEN_WITH_EXPIRY_MINUTES,
  purpose: LinkPurpose = "oeffnen",
) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + minutes * 60_000);
  const [grant] = await withActor(db, actor, (tx) =>
    tx
      .insert(linkGrants)
      .values({
        dokumentId: documentId,
        tokenHash: tokenHash(token),
        erstelltVon: actor,
        gueltigBis: expiresAt,
        zweck: purpose,
      })
      .returning({ id: linkGrants.id }),
  );
  return { id: grant!.id, token, gueltigBis: expiresAt };
}

/** Das Dokument einer gültigen Freigabe für „Öffnen mit …“ oder null; ein geteilter Link gilt hier nicht */
export async function redeemOpenWithLink(db: Database, token: string): Promise<string | null> {
  if (!isLinkToken(token)) return null;
  const [grant] = await db
    .select({ dokumentId: linkGrants.dokumentId })
    .from(linkGrants)
    .where(
      and(
        eq(linkGrants.tokenHash, tokenHash(token)),
        eq(linkGrants.zweck, "oeffnen"),
        gt(linkGrants.gueltigBis, sql`now()`),
      ),
    );
  return grant?.dokumentId ?? null;
}

/** Die Adresse der App mit eingesetztem Link und Dateinamen */
export function openWithUrl(template: string, values: { url: string; name: string }): string {
  return template
    .replaceAll("{url}", encodeURIComponent(values.url))
    .replaceAll("{name}", encodeURIComponent(values.name));
}
