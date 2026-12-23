import { constraintViolationMessage } from "../deletion/deletion.ts";
import { laden } from "../dokumente/dokumente.ts";
import { ExtensionInput, extendRetention } from "../einordnung/retention-extension.ts";
import { type App, type AppUmgebung, akteur, Id } from "./gemeinsam.ts";

/**
 * Aufbewahrung eines Dokuments über die Frist hinaus verlängern, ändern oder entfernen (docs/fristen.md). Schreiben
 * darf nur der Inhaber mit Sitzung: Steuerberatung und Prüfer lesen nur, Mitarbeiter und Tokens haben eigene Listen
 * erlaubter Aufrufe, in denen diese Route nicht steht (server/http/zugang.ts).
 */
export function retentionExtensionRoutes(app: App, umgebung: AppUmgebung) {
  app.post("/api/dokumente/:id/verlaengerung", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    const dokument = id.success ? await laden(umgebung.db, id.data) : null;
    if (!dokument) return c.json({ fehler: "Nicht gefunden" }, 404);
    const eingabe = ExtensionInput.safeParse(await c.req.json().catch(() => null));
    if (!eingabe.success) return c.json({ fehler: "Ungültige Verlängerung", details: eingabe.error.issues }, 400);
    try {
      return c.json(await extendRetention(umgebung.db, dokument.id, eingabe.data, akteur(c.get("nutzer"))), 201);
    } catch (err) {
      // Der Trigger lehnt ab (nicht nach dem Fristende, frei, gelöscht); seine Meldung ist für Menschen geschrieben
      const meldung = constraintViolationMessage(err);
      if (meldung) return c.json({ fehler: meldung }, 409);
      throw err;
    }
  });
}
