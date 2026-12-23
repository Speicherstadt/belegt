import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { verschluesseln } from "../crypto.ts";
import { mitAkteur } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { postfachAktionen, postfachMails, quellen } from "../db/schema.ts";
import { ohneGeheimnis, QuelleEingabe, type QuelleOhneGeheimnis } from "./abruf.ts";

/** Ändern: alles optional, art und Zustand nicht; das Passwort nur, wenn es neu gesetzt wird */
export const MailboxSourceUpdateInput = z
  .object({
    name: QuelleEingabe.shape.name,
    host: QuelleEingabe.shape.host,
    port: QuelleEingabe.shape.port.removeDefault(),
    tls: QuelleEingabe.shape.tls.removeDefault(),
    benutzer: QuelleEingabe.shape.benutzer,
    passwort: QuelleEingabe.shape.passwort,
    ordner: QuelleEingabe.shape.ordner.removeDefault(),
  })
  .partial()
  .strict()
  .refine((e) => Object.keys(e).length > 0, { message: "Nichts zu ändern" });

/**
 * Ändert ein Postfach. Das Chiffrat bleibt, außer es kommt ein Passwort. Ändert sich, woher abgeholt wird, beginnt der
 * Abruf von vorn (der Import erkennt Doppelte). null: gibt es nicht; fehler: bei OAuth nicht änderbar.
 */
export async function updateMailboxSource(
  db: Datenbank,
  key: Buffer,
  id: string,
  input: z.infer<typeof MailboxSourceUpdateInput>,
  actor: string,
): Promise<QuelleOhneGeheimnis | { fehler: string } | null> {
  const { passwort: password, ...fields } = input;
  return mitAkteur(db, actor, async (tx) => {
    const [previous] = await tx.select().from(quellen).where(eq(quellen.id, id)).for("update");
    if (!previous) return null;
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
      .update(quellen)
      .set({
        ...fields,
        ...(password === undefined ? {} : { ciphertext: verschluesseln(key, Buffer.from(password)) }),
        ...(addressChanged ? { letzteUid: 0, uidValidity: null, jmapStand: null, letzterFehler: null } : {}),
      })
      .where(eq(quellen.id, id))
      .returning();
    // Vorgemerkte Aktionen gelten dem alten Postfach (UID, Benutzer); im neuen träfen sie fremde Mails
    if (serverChanged) {
      const pending = await tx
        .select()
        .from(postfachMails)
        .where(and(eq(postfachMails.quelleId, id), eq(postfachMails.status, "offen")));
      if (pending.length) {
        await tx.insert(postfachAktionen).values(
          pending.map((e) => ({
            postfachMailId: e.id,
            quelleId: id,
            dokumentId: e.dokumentId,
            aktion: previous.aktion,
            ziel: previous.aktion === "verschieben" ? (previous.aktionZielPfad ?? previous.aktionZiel) : null,
            ordner: e.ordner,
            uidValidity: e.uidValidity,
            uid: e.uid,
            jmapId: e.jmapId,
            ergebnis: "entfallen" as const,
            meldung: "Das Postfach wurde auf einen anderen Server, Port oder Benutzer umgestellt",
          })),
        );
        await tx
          .update(postfachMails)
          .set({ status: "entfallen" })
          .where(and(eq(postfachMails.quelleId, id), eq(postfachMails.status, "offen")));
      }
    }
    return ohneGeheimnis(updated!);
  });
}
