import { canSeeEnvelopes } from "../../shared/roles.ts";
import { laden } from "../dokumente/dokumente.ts";
import { fuerDokument } from "../loeschung/loeschung.ts";
import { journalReportOf } from "../mail/deliveries.ts";
import { ANSICHT, type App, type AppUmgebung, dateinameKodiert, Id } from "./gemeinsam.ts";

/** Das Original herunterladen; einen Journalbericht nur, wer auch BCC sehen darf */
export function originalRoute(app: App, umgebung: AppUmgebung) {
  app.get("/api/dokumente/:id/datei", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    const dokument = id.success ? await laden(umgebung.db, id.data) : null;
    if (!dokument) return c.json({ fehler: "Nicht gefunden" }, 404);
    if ((await fuerDokument(umgebung.db, dokument.id))?.bestaetigtAm)
      return c.json({ fehler: "Das Dokument ist gelöscht" }, 410);
    if (!canSeeEnvelopes(c.get("nutzer")) && (await journalReportOf(umgebung.db, dokument.id)))
      return c.json(
        { fehler: "Das Original ist ein Journalbericht und nennt auch BCC; nimm die enthaltene Mail" },
        403,
      );
    const bytes = await umgebung.speicher.laden(dokument.sha256).catch(() => null);
    // Fehlt die Datei oder passt ihr Hash nicht mehr, wird nichts ausgeliefert, was als Original gelten könnte
    if (!bytes) return c.json({ fehler: "Die Datei fehlt oder wurde verändert" }, 409);
    return c.body(new Uint8Array(bytes), 200, {
      "Content-Type": dokument.mimeType,
      // ?ansicht=1 zeigt Bilder im Browser an, alles andere (auch PDFs) wird immer heruntergeladen
      "Content-Disposition": `${c.req.query("ansicht") === "1" && ANSICHT.has(dokument.mimeType) ? "inline" : "attachment"}; filename*=UTF-8''${dateinameKodiert(dokument.dateiname ?? dokument.sha256)}`,
      "X-Content-Type-Options": "nosniff",
    });
  });
}
