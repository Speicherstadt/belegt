import { z } from "zod";
import type { DerivedDocuments } from "../../shared/api/documents.ts";
import { laden } from "../dokumente/dokumente.ts";
import { deriveDocuments, getDerivations, isDerivationError } from "../page-editing/derivations.ts";
import { PageOperation } from "../page-editing/operations.ts";
import { similarDocuments } from "../similar/similar.ts";
import { sichtVon } from "../zugang/sicht.ts";
import { type App, type AppUmgebung, akteur, Id } from "./gemeinsam.ts";

/*
 * Neue Dokumente aus den Seiten eines PDFs (docs/dokument.md#seiten-bearbeiten), dazu Ableitungen und ähnliche
 * Dokumente; die Seiten als Bilder liefert seitenbilder.ts. Bearbeiten darf nur, wer schreibt, und nur mit Sitzung:
 * Kein Token erreicht diese Aufrufe (server/zugang/tokens.ts).
 */

const Zusammenfuegen = z.object({ ids: z.array(Id).min(2).max(20) });

export function seitenRouten(app: App, umgebung: AppUmgebung) {
  app.post("/api/dokumente/:id/seiten", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ fehler: "Nicht gefunden" }, 404);
    const auftrag = PageOperation.safeParse(await c.req.json().catch(() => null));
    if (!auftrag.success) return c.json({ fehler: "Ungültige Operation", details: auftrag.error.issues }, 400);
    try {
      const dokumente = await deriveDocuments(umgebung, {
        sourceIds: [id.data],
        job: auftrag.data,
        actor: akteur(c.get("nutzer")),
      });
      return c.json({ dokumente } satisfies DerivedDocuments, 201);
    } catch (err) {
      if (isDerivationError(err)) return c.json({ fehler: err.message }, err.status);
      throw err;
    }
  });

  app.post("/api/dokumente/zusammenfuegen", async (c) => {
    const eingabe = Zusammenfuegen.safeParse(await c.req.json().catch(() => null));
    if (!eingabe.success || new Set(eingabe.data.ids).size !== eingabe.data.ids.length)
      return c.json({ fehler: "ids: 2 bis 20 verschiedene PDFs" }, 400);
    try {
      const [dokument] = await deriveDocuments(umgebung, {
        sourceIds: eingabe.data.ids,
        job: { operation: "zusammenfuegen" },
        actor: akteur(c.get("nutzer")),
      });
      return c.json(dokument, 201);
    } catch (err) {
      if (isDerivationError(err)) return c.json({ fehler: err.message }, err.status);
      throw err;
    }
  });

  /** Bis zu fünf ähnliche Dokumente aus dem Volltext (server/similar/) */
  app.get("/api/dokumente/:id/aehnliche", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    const dokument = id.success ? await laden(umgebung.db, id.data) : null;
    if (!dokument) return c.json({ fehler: "Nicht gefunden" }, 404);
    return c.json(await similarDocuments(umgebung.db, dokument.id, { sicht: sichtVon(c.get("nutzer")) }));
  });

  app.get("/api/dokumente/:id/ableitungen", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    const dokument = id.success ? await laden(umgebung.db, id.data) : null;
    if (!dokument) return c.json({ fehler: "Nicht gefunden" }, 404);
    return c.json(await getDerivations(umgebung.db, dokument.id, sichtVon(c.get("nutzer"))));
  });
}
