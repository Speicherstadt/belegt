import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { encrypt } from "../crypto.ts";
import { withActor } from "../db/actor.ts";
import type { Database } from "../db/client.ts";
import { mailboxMessagesTable, mailboxSourcesTable } from "../db/schema.ts";
import { dropQueue } from "./mail-queue.ts";
import { dropMissing } from "./missing-imap.ts";
import { MailboxSourceInput, type PublicMailboxSource, withoutCredentials } from "./polling.ts";

/** Ändern: alles optional, art und Zustand nicht; das Passwort nur, wenn es neu gesetzt wird */
export const MailboxSourceUpdateInput = z
  .object({
    name: MailboxSourceInput.shape.name,
    host: MailboxSourceInput.shape.host,
    port: MailboxSourceInput.shape.port.removeDefault(),
    tls: MailboxSourceInput.shape.tls.removeDefault(),
    benutzer: MailboxSourceInput.shape.benutzer,
    passwort: MailboxSourceInput.shape.passwort,
    ordner: MailboxSourceInput.shape.ordner.removeDefault(),
  })
  .partial()
  .strict()
  .refine((e) => Object.keys(e).length > 0, { message: "Nichts zu ändern" });

/**
 * Ändert ein Postfach. Das Chiffrat bleibt, außer es kommt ein Passwort. Ändert sich, woher abgeholt wird, beginnt der
 * Abruf von vorn (der Import erkennt Doppelte). null: gibt es nicht; fehler: bei OAuth nicht änderbar.
 */
export async function updateMailboxSource(
  db: Database,
  key: Buffer,
  id: string,
  input: z.infer<typeof MailboxSourceUpdateInput>,
  actor: string,
): Promise<PublicMailboxSource | { fehler: string } | null> {
  const { passwort: password, ...fields } = input;
  return withActor(db, actor, async (tx) => {
    const [previous] = await tx.select().from(mailboxSourcesTable).where(eq(mailboxSourcesTable.id, id)).for("update");
    if (!previous) return null;
    if (previous.alleOrdner && fields.ordner !== undefined)
      return { fehler: "Dieses Postfach ist mit allen Ordnern angebunden, ein einzelner lässt sich nicht wählen" };
    if (previous.art === "gmail" && fields.ordner !== undefined)
      return { fehler: "Bei Google Workspace lässt sich das Label nicht ändern. Binde das Postfach neu an." };
    const serverChanged = (["host", "port", "benutzer"] as const).some(
      (k) => fields[k] !== undefined && fields[k] !== previous[k],
    );
    // Beim Refresh-Token hängt die Anmeldung am Konto; Anbieter, Benutzer und Passwort bleiben, wie sie sind
    if (previous.oauth && (password !== undefined || serverChanged || (fields.tls ?? previous.tls) !== previous.tls))
      return {
        fehler:
          "Passwort, Server, Port, Verschlüsselung und Benutzer eines Postfachs mit Microsoft- oder Google-Anmeldung lassen sich nicht ändern",
      };
    // Sonst ginge das gespeicherte Passwort an einen anderen Server oder Benutzer, oder unverschlüsselt ins Netz
    if ((serverChanged || (previous.tls && fields.tls === false)) && password === undefined)
      return {
        fehler:
          "Server, Port, Benutzer oder das Abschalten von TLS lassen sich nur mit neuem Passwort ändern: Das Passwort muss neu eingegeben werden, damit es nicht an einen anderen Server oder unverschlüsselt geht",
      };
    const addressChanged = (["host", "port", "benutzer", "ordner"] as const).some(
      (k) => fields[k] !== undefined && fields[k] !== previous[k],
    );
    const [updated] = await tx
      .update(mailboxSourcesTable)
      .set({
        ...fields,
        ...(password === undefined ? {} : { ciphertext: encrypt(key, Buffer.from(password)) }),
        ...(addressChanged
          ? { letzteUid: 0, uidValidity: null, jmapStand: null, letzterFehler: null, mailAngekommen: false }
          : {}),
      })
      .where(eq(mailboxSourcesTable.id, id))
      .returning();
    if (addressChanged) {
      await dropMissing(tx, { quelleId: id });
      await dropQueue(tx, id);
    }
    // Vorgemerkte Aktionen gelten dem alten Postfach (UID, Benutzer); im neuen träfen sie fremde Mails
    if (serverChanged) {
      const ziel = previous.aktion === "verschieben" ? (previous.aktionZielPfad ?? previous.aktionZiel) : null;
      const pending = and(eq(mailboxMessagesTable.quelleId, id), eq(mailboxMessagesTable.status, "offen"));
      // In der Datenbank kopiert: Als Parameter wären es bei Tausenden Mails mehr, als Postgres je Abfrage nimmt
      await tx.execute(sql`
        insert into postfach_aktionen
               (postfach_mail_id, quelle_id, dokument_id, aktion, ziel, ordner, uid_validity, uid, jmap_id, ergebnis, meldung)
        select id, quelle_id, dokument_id, ${previous.aktion}, ${ziel}, ordner, uid_validity, uid, jmap_id, 'entfallen',
               'Das Postfach wurde auf einen anderen Server, Port oder Benutzer umgestellt'
          from ${mailboxMessagesTable} where ${pending}`);
      await tx.update(mailboxMessagesTable).set({ status: "entfallen" }).where(pending);
    }
    return withoutCredentials(updated!);
  });
}
