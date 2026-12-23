import type { Context } from "hono";
import type { z } from "zod";
import { Aenderung, gibtEs, ordnungZu, Sammlung, sammeln } from "../ordnung/zuordnung.ts";
import {
  createDocumentType,
  createField,
  createTag,
  DocumentTypeChange,
  DocumentTypeInput,
  deleteDocumentType,
  deleteField,
  deleteTag,
  FieldChange,
  FieldInput,
  isConflictError,
  listDocumentTypes,
  listFields,
  listTags,
  TagChange,
  TagInput,
  updateDocumentType,
  updateField,
  updateTag,
} from "../organization/catalog.ts";
import {
  CorrespondentChange,
  CorrespondentInput,
  createCorrespondent,
  deleteCorrespondent,
  listCorrespondents,
  MergeCorrespondentsInput,
  mergeCorrespondents,
  updateCorrespondent,
} from "../organization/correspondents.ts";
import { type Sicht, sichtbareIds, sichtVon } from "../zugang/sicht.ts";
import { type App, type AppUmgebung, akteur, Id } from "./gemeinsam.ts";

type Ctx = Context<{ Variables: { nutzer: import("../auth.ts").Angemeldet } }>;

/** Antwort auf einen Konflikt aus dem Modul (doppelter Name, unbekannter Tag, ungültiger Wert); alles andere wirft weiter */
function conflictResponse(c: Ctx, err: unknown) {
  if (!isConflictError(err)) throw err;
  return c.json({ fehler: err.message }, "ungueltig" in err ? 400 : 409);
}

async function parseInput<T extends z.ZodType>(c: Ctx, schema: T): Promise<z.infer<T> | null> {
  const r = schema.safeParse(await c.req.json().catch(() => null));
  return r.success ? r.data : null;
}

/**
 * Anlegen, ändern und löschen für Tags, Dokumenttypen, Korrespondenten und Felder; alle gleich gebaut. Ändern ist PATCH,
 * löschen entfernt erst die Zuordnungen (jede im Audit-Log).
 */
function registerCatalogRoutes<E extends z.ZodType, A extends z.ZodType, T>(
  app: App,
  path: string,
  f: {
    /** sicht: die eines Prüfers oder Mitarbeiters, der nur Dokumente darin zählen sieht */
    list: (scope?: Sicht) => Promise<T[]>;
    inputSchema: E;
    changeSchema: A;
    create: (e: z.infer<E>, akteur: string) => Promise<T>;
    update: (id: string, e: z.infer<A>, akteur: string) => Promise<T | null>;
    remove: (id: string, akteur: string) => Promise<boolean>;
  },
) {
  app.get(path, async (c) => c.json(await f.list(sichtVon(c.get("nutzer")))));
  app.post(path, async (c) => {
    const e = await parseInput(c, f.inputSchema);
    if (!e) return c.json({ fehler: "Ungültige Angaben" }, 400);
    return f.create(e, akteur(c.get("nutzer"))).then(
      (created) => c.json(created, 201),
      (err) => conflictResponse(c, err),
    );
  });
  app.patch(`${path}/:id`, async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    const e = await parseInput(c, f.changeSchema);
    if (!id.success) return c.json({ fehler: "Nicht gefunden" }, 404);
    if (!e) return c.json({ fehler: "Ungültige Angaben" }, 400);
    return f.update(id.data, e, akteur(c.get("nutzer"))).then(
      (t) => (t ? c.json(t) : c.json({ fehler: "Nicht gefunden" }, 404)),
      (err) => conflictResponse(c, err),
    );
  });
  app.delete(`${path}/:id`, async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ fehler: "Nicht gefunden" }, 404);
    return f.remove(id.data, akteur(c.get("nutzer"))).then(
      (ok) => (ok ? c.json({ ok: true }) : c.json({ fehler: "Nicht gefunden" }, 404)),
      (err) => conflictResponse(c, err),
    );
  });
}

export function ordnungRouten(app: App, { db }: AppUmgebung) {
  registerCatalogRoutes(app, "/api/tags", {
    list: (scope) => listTags(db, scope),
    inputSchema: TagInput,
    changeSchema: TagChange,
    create: (e, a) => createTag(db, e, a),
    update: (id, e, a) => updateTag(db, id, e, a),
    remove: (id, a) => deleteTag(db, id, a),
  });
  registerCatalogRoutes(app, "/api/dokumenttypen", {
    list: (scope) => listDocumentTypes(db, scope),
    inputSchema: DocumentTypeInput,
    changeSchema: DocumentTypeChange,
    create: (e, a) => createDocumentType(db, e, a),
    update: (id, e, a) => updateDocumentType(db, id, e, a),
    remove: (id, a) => deleteDocumentType(db, id, a),
  });
  registerCatalogRoutes(app, "/api/korrespondenten", {
    list: (scope) => listCorrespondents(db, scope),
    inputSchema: CorrespondentInput,
    changeSchema: CorrespondentChange,
    create: (e, a) => createCorrespondent(db, e, a),
    update: (id, e, a) => updateCorrespondent(db, id, e, a),
    remove: (id, a) => deleteCorrespondent(db, id, a),
  });

  /** Zwei Schreibweisen zusammenführen: :id geht in ziel auf; Antwort: der verbleibende Korrespondent */
  app.post("/api/korrespondenten/:id/zusammenfuehren", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ fehler: "Nicht gefunden" }, 404);
    const e = await parseInput(c, MergeCorrespondentsInput);
    if (!e) return c.json({ fehler: "ziel (ID des verbleibenden Korrespondenten) angeben" }, 400);
    return mergeCorrespondents(db, id.data, e.ziel, akteur(c.get("nutzer"))).then(
      (k) => (k ? c.json(k) : c.json({ fehler: "Nicht gefunden" }, 404)),
      (err) => conflictResponse(c, err),
    );
  });
  registerCatalogRoutes(app, "/api/felder", {
    list: () => listFields(db),
    inputSchema: FieldInput,
    changeSchema: FieldChange,
    create: (e, a) => createField(db, e, a),
    update: (id, e, a) => updateField(db, id, e, a),
    remove: (id, a) => deleteField(db, id, a),
  });

  /** Tags, Dokumenttyp und Feldwerte eines Dokuments ändern; Antwort: der neue Stand */
  app.post("/api/dokumente/:id/ordnung", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    if (!id.success || !(await gibtEs(db, id.data))) return c.json({ fehler: "Nicht gefunden" }, 404);
    const e = await parseInput(c, Aenderung);
    if (!e) return c.json({ fehler: "Ungültige Änderung" }, 400);
    try {
      const r = await sammeln(db, [id.data], e, akteur(c.get("nutzer")), sichtVon(c.get("nutzer")));
      if (!r.ok)
        return c.json({ fehler: r.ergebnisse[0]?.ok === false ? r.ergebnisse[0].fehler : "Nicht möglich" }, 409);
      return c.json(await ordnungZu(db, id.data));
    } catch (err) {
      return conflictResponse(c, err);
    }
  });

  /** Sammelbearbeitung: eine Änderung für viele Dokumente, alles oder nichts, Ergebnis je Dokument */
  app.post("/api/dokumente/sammeln", async (c) => {
    const e = await parseInput(c, Sammlung);
    if (!e) return c.json({ fehler: "Ungültige Sammelbearbeitung" }, 400);
    const { ids, ...aenderung } = e;
    // Dokumente außerhalb der Sicht gibt es für diesen Zugang nicht, auch nicht in einer Sammelbearbeitung
    const sicht = sichtVon(c.get("nutzer"));
    if (sicht) {
      const sichtbar = await sichtbareIds(db, ids, sicht);
      if (ids.some((id) => !sichtbar.has(id))) return c.json({ fehler: "Nicht gefunden" }, 404);
    }
    try {
      const r = await sammeln(db, ids, aenderung, akteur(c.get("nutzer")), sicht);
      return c.json(r, r.ok ? 200 : 409);
    } catch (err) {
      return conflictResponse(c, err);
    }
  });
}
