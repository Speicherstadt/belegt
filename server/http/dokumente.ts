import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { Content, DocumentDetail, ExistingDocument } from "../../shared/api/documents.ts";
import { SORT_ORDERS } from "../../shared/archive-view.ts";
import { TOO_MANY_MAIL_FILTERS } from "../../shared/mail-search.ts";
import { canSeeEnvelopes } from "../../shared/roles.ts";
import { documentVisibilityFor, isDocumentScopeError } from "../access/document-visibility.ts";
import { archiveCopyForDocument, hasArchiveCopy } from "../archive-copies/archive-copies.ts";
import { evidenceForDocument } from "../audit/document-evidence.ts";
import { renderEvidencePdf } from "../audit/evidence-pdf.ts";
import type { AuthenticatedUser } from "../auth.ts";
import {
  ClassificationInput,
  classify,
  createHold,
  HoldInput,
  ListGroup,
  listHolds,
  releaseHold,
  retentionOverview,
} from "../classification/classification.ts";
import { retentionState } from "../classification/retention-extension.ts";
import { contentForDocument } from "../content/content.ts";
import {
  beantragen,
  bestaetigen,
  fuerDokument,
  listen as loeschungenListen,
  zurueckziehen as loeschungZurueckziehen,
  regelVerletzt,
} from "../deletion/deletion.ts";
import {
  countDocuments,
  documentHistory,
  listDocuments,
  loadDocument,
  wasEverNonFree,
} from "../documents/documents.ts";
import { findExistingDocument, ingestDocumentOnce, sha256Of } from "../documents/duplicates.ts";
import { invoiceCheck } from "../e-invoice/validation.ts";
import { exportSelectedDocuments, ZIP_MAX_BYTES, ZIP_MAX_DOCUMENTS } from "../export/selection.ts";
import { MAIL_ARCHIVE_UPLOAD } from "../mail-archive.ts";
import { organizationForDocument } from "../organization/assignments.ts";
import { listFields } from "../organization/catalog.ts";
import { parseOrganizationFilter } from "../organization/filters.ts";
import { isTooManyMailFilters } from "../organization/mail-filter.ts";
import { getPreview, hasPreview } from "../preview/preview.ts";
import { DEFAULT_SEPARATOR_CODE, separatorSheetPdf } from "../scan-splitting/separator-sheet.ts";
import { createConcurrencyLimiter, splitScanFile } from "../scan-splitting/split.ts";
import { thumbnailMimeType } from "../thumbnails/raster.ts";
import { getThumbnail } from "../thumbnails/thumbnails.ts";
import { accessReporter } from "./access-log.ts";
import { isHiddenArchive } from "./archive-upload.ts";

import {
  type App,
  type AppEnvironment,
  akteur,
  encodeFileName,
  heute,
  Id,
  isOwner,
  MAX_UPLOAD,
  readForm,
} from "./common.ts";
import { originalRoute } from "./original.ts";

/** Wie beim Verlauf: Prüfer sehen keine Notizen, Mitarbeiter nur Ableitungen in ihrer Sicht */
const nachweisSicht = (n: AuthenticatedUser) => ({
  notizen: !n.zeitraum,
  sicht: documentVisibilityFor(n),
  mailboxes: isOwner(n),
});

/** Nummer einer Seite der Liste, ab 1 */
const Seite = z
  .string()
  .regex(/^\d{1,9}$/)
  .transform(Number)
  .pipe(z.number().int().min(1));

type ListQuery = Parameters<typeof listDocuments>[1];

/** Eine Seite der Liste mit der Trefferzahl; mit zu vielen Angaben zu Mails nur deren Meldung */
async function listPage(
  db: AppEnvironment["db"],
  query: Parameters<typeof countDocuments>[1],
  page: Pick<ListQuery, "limit" | "offset" | "sortOrder">,
) {
  try {
    const [eintraege, gesamt] = await Promise.all([
      listDocuments(db, { ...query, ...page }),
      countDocuments(db, query),
    ]);
    return { eintraege, gesamt };
  } catch (err) {
    if (isTooManyMailFilters(err)) return { tooMany: err.message };
    throw err;
  }
}

/**
 * Mehrere Dokumente als ZIP (server/export/selection.ts). GET, damit der Browser die Datei selbst herunterlädt und jede
 * lesende Rolle sie bekommt
 */
function zipRoute(app: App, umgebung: AppEnvironment) {
  app.get("/api/dokumente/zip", async (c) => {
    const ids = z
      .array(Id)
      .min(1)
      .max(ZIP_MAX_DOCUMENTS)
      .safeParse((c.req.query("ids") ?? "").split(",").filter(Boolean));
    if (!ids.success)
      return c.json({ fehler: `ids: 1 bis ${ZIP_MAX_DOCUMENTS} Dokument-IDs, mit Komma getrennt` }, 400);
    const zip = await exportSelectedDocuments(umgebung, ids.data, c.get("nutzer"), {
      onDocument: accessReporter(c, umgebung.db, "zip"),
    });
    if (!zip.ok)
      return zip.reason === "tooLarge"
        ? c.json({ fehler: `Zusammen größer als ${ZIP_MAX_BYTES / 1024 ** 3} GB; bitte weniger wählen` }, 413)
        : c.json({ fehler: "Nicht gefunden" }, 404);
    return c.body(zip.stream, 200, {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="belegt-${heute()}.zip"`,
      "X-Content-Type-Options": "nosniff",
    });
  });
}

export function dokumenteRouten(app: App, umgebung: AppEnvironment) {
  // Teilen kostet CPU: höchstens zwei Stapel zugleich, vier warten. Ungeteilt aufnehmen wäre keine Ausweichlösung,
  // denn ein aufgenommener Stapel bleibt als Original; darüber hinaus antwortet der Upload mit 503
  const teilenTor = createConcurrencyLimiter(2, 4);
  app.post(
    "/api/dokumente",
    bodyLimit({ maxSize: MAX_UPLOAD, onError: (c) => c.json({ fehler: "Datei zu groß" }, 413) }),
    async (c) => {
      const form = await readForm(c);
      const datei = form.get("datei");
      if (!(datei instanceof File)) return c.json({ fehler: "Feld „datei“ fehlt" }, 400);
      const bytes = new Uint8Array(await datei.arrayBuffer());
      const nutzer = c.get("nutzer");
      const sicht = documentVisibilityFor(nutzer);
      if (isHiddenArchive(sicht, bytes, datei.name)) return c.json({ fehler: MAIL_ARCHIVE_UPLOAD }, 403);
      // Was ein Mitarbeiter hochlädt, sieht er, bis es eine Ordnung hat (server/access/document-visibility.ts)
      const intake = {
        source: "upload" as const,
        actor: akteur(nutzer),
        submittedBy: nutzer.role === "mitarbeiter" ? nutzer.id : undefined,
      };
      // Dieselbe Datei liegt schon im Archiv: nichts Neues, 409 mit dem vorhandenen Dokument; sieht der Zugang es
      // nicht, ohne ID und Archivnummer (server/documents/duplicates.ts)
      const doppelt = (vorhanden: ExistingDocument) =>
        c.json({ fehler: "Diese Datei liegt schon im Archiv", vorhanden }, 409);
      if (c.req.query("trennen") !== "1") {
        const r = await ingestDocumentOnce(umgebung, { ...intake, bytes, fileName: datei.name || null }, sicht);
        return r.document ? c.json(r.document, 201) : doppelt(r.existing);
      }
      // Ein Stapel, der schon ungeteilt im Archiv liegt, wird nicht noch einmal geteilt
      const schon = await findExistingDocument(umgebung.db, sha256Of(bytes), sicht);
      if (schon) return doppelt(schon);
      // Ein Stapel mit Trennblättern: jedes Teil ein eigenes Original. Geteilt wird in einem eigenen Prozess; scheitert
      // es (kaputtes PDF, Zeitlimit), kommt die Datei unverändert ins Archiv, wie ohne Trennblatt
      const name = datei.name || "scan.pdf";
      const geteilt = await teilenTor(async () => ({
        teile: await splitScanFile(bytes, name, {
          code: umgebung.separatorSheetCode ?? DEFAULT_SEPARATOR_CODE,
          timeoutMs: 2 * 60_000,
        }).catch(() => null),
      }));
      if (!geteilt)
        return c.json({ fehler: "Belegt teilt gerade andere Stapel; bitte gleich noch einmal" }, 503, {
          "Retry-After": "60",
        });
      const { teile } = geteilt;
      const dokumente = [];
      const vorhanden: ExistingDocument[] = [];
      for (const { bytes: partBytes, dateiname: fileName } of teile ?? [{ bytes, dateiname: datei.name || null }]) {
        const r = await ingestDocumentOnce(umgebung, { ...intake, bytes: partBytes, fileName }, sicht);
        if (r.document) dokumente.push(r.document);
        else vorhanden.push(r.existing);
      }
      if (!dokumente.length) return doppelt(vorhanden[0]!);
      return c.json({ dokumente, vorhanden }, 201);
    },
  );

  /** Ein Trennblatt zum Ausdrucken: Belegt teilt gescannte Stapel an dieser Seite */
  app.get("/api/trennblatt.pdf", async (c) =>
    c.body(new Uint8Array(await separatorSheetPdf(umgebung.separatorSheetCode ?? DEFAULT_SEPARATOR_CODE)), 200, {
      "Content-Type": "application/pdf",
      "Content-Disposition": "attachment; filename=trennblatt.pdf",
    }),
  );

  // Seiten: seite (ab 1) und proSeite (limit ist ein anderer Name dafür); die Gesamtzahl steht in X-Gesamt, damit der
  // Rumpf eine Liste bleibt wie vorher
  app.get("/api/dokumente", async (c) => {
    const proSeite = Math.min(
      Math.max(Math.trunc(Number(c.req.query("proSeite") ?? c.req.query("limit") ?? 50)) || 50, 1),
      200,
    );
    const seite = Seite.safeParse(c.req.query("seite") ?? "1");
    if (!seite.success) return c.json({ fehler: "Ungültige Seite" }, 400);
    const gruppe = ListGroup.catch("alle").parse(c.req.query("gruppe") ?? "alle");
    const sortierung = z.enum(SORT_ORDERS).safeParse(c.req.query("sortierung") ?? "neu");
    if (!sortierung.success) return c.json({ fehler: "Ungültige Sortierung" }, 400);
    const parameter = c.req.queries();
    const felder = Object.keys(parameter).some((k) => k.startsWith("feld.")) ? await listFields(umgebung.db) : [];
    const ordnung = parseOrganizationFilter(parameter, felder);
    if (!ordnung) return c.json({ fehler: "Ungültiger Filter" }, 400);
    const abfrage = {
      search: c.req.query("suche"),
      group: gruppe,
      today: heute(),
      scope: documentVisibilityFor(c.get("nutzer")),
      organization: ordnung,
      includeNotes: !c.get("nutzer").zeitraum,
      includeEnvelopes: canSeeEnvelopes(c.get("nutzer")),
    };
    const page = { limit: proSeite, offset: (seite.data - 1) * proSeite, sortOrder: sortierung.data };
    const result = await listPage(umgebung.db, abfrage, page);
    if ("tooMany" in result) return c.json({ fehler: result.tooMany, code: TOO_MANY_MAIL_FILTERS }, 400);
    const { eintraege, gesamt } = result;
    c.header("X-Gesamt", String(gesamt));
    return c.json(eintraege);
  });

  // Vor /api/dokumente/:id, sonst wäre „zip“ eine ID
  zipRoute(app, umgebung);

  app.get("/api/dokumente/:id", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    const dokument = id.success ? await loadDocument(umgebung.db, id.data) : null;
    if (!dokument) return c.json({ fehler: "Nicht gefunden" }, 404);
    return c.json({
      ...dokument,
      ...(await retentionState(umgebung.db, dokument.id)),
      vormalsAnders: await wasEverNonFree(umgebung.db, dokument.id),
      loeschung: await fuerDokument(umgebung.db, dokument.id),
      ansicht: await hasPreview(umgebung.db, dokument.id),
      archivfassung: await hasArchiveCopy(umgebung.db, dokument.id),
      ...(await organizationForDocument(umgebung.db, dokument.id)),
    } satisfies DocumentDetail);
  });

  app.post("/api/dokumente/:id/einordnung", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    const dokument = id.success ? await loadDocument(umgebung.db, id.data) : null;
    if (!dokument) return c.json({ fehler: "Nicht gefunden" }, 404);
    const eingabe = ClassificationInput.safeParse(await c.req.json().catch(() => null));
    if (!eingabe.success) return c.json({ fehler: "Ungültige Einordnung", details: eingabe.error.issues }, 400);
    try {
      const nutzer = c.get("nutzer");
      const sicht = documentVisibilityFor(nutzer);
      return c.json(await classify(umgebung.db, dokument.id, eingabe.data, akteur(nutzer), sicht), 201);
    } catch (err) {
      if (isDocumentScopeError(err)) return c.json({ fehler: err.message }, 409);
      // Ein Trigger lehnt ab (etwa: schon gelöscht); seine Meldung ist für Menschen geschrieben
      const meldung = regelVerletzt(err);
      if (meldung) return c.json({ fehler: meldung }, 409);
      // retentionEnd lehnt etwa einen Tag ab, den es nicht gibt, oder freiwillig ohne Datum; Datenbankfehler (mit cause
      // oder code) gehen nie mit ihrem Text an den Aufrufer, sie könnten SQL enthalten
      if (err instanceof Error && !("code" in err) && !("cause" in err && err.cause))
        return c.json({ fehler: err.message }, 400);
      throw err;
    }
  });

  app.post("/api/dokumente/:id/loeschung", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    const dokument = id.success ? await loadDocument(umgebung.db, id.data) : null;
    if (!dokument) return c.json({ fehler: "Nicht gefunden" }, 404);
    if (await fuerDokument(umgebung.db, dokument.id))
      return c.json({ fehler: "Für dieses Dokument gibt es schon eine Löschung" }, 409);
    try {
      return c.json(await beantragen(umgebung.db, umgebung.speicher, dokument.id, akteur(c.get("nutzer"))), 201);
    } catch (err) {
      const meldung = regelVerletzt(err);
      if (meldung) return c.json({ fehler: meldung }, 409);
      throw err;
    }
  });

  app.get("/api/loeschungen", async (c) => c.json(await loeschungenListen(umgebung.db)));

  app.post("/api/loeschungen/:id/bestaetigen", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ fehler: "Nicht gefunden" }, 404);
    try {
      const l = await bestaetigen(umgebung.db, umgebung.speicher, id.data, akteur(c.get("nutzer")));
      return l ? c.json(l) : c.json({ fehler: "Kein offener Antrag mit dieser ID" }, 404);
    } catch (err) {
      const meldung = regelVerletzt(err);
      if (meldung) return c.json({ fehler: meldung }, 409);
      throw err;
    }
  });

  app.delete("/api/loeschungen/:id", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    const ok = id.success && (await loeschungZurueckziehen(umgebung.db, id.data, akteur(c.get("nutzer"))));
    return ok ? c.json({ ok: true }) : c.json({ fehler: "Kein offener Antrag mit dieser ID" }, 404);
  });

  app.get("/api/sperren", async (c) => c.json(await listHolds(umgebung.db)));

  app.post("/api/sperren", async (c) => {
    const eingabe = HoldInput.safeParse(await c.req.json().catch(() => null));
    if (!eingabe.success) return c.json({ fehler: "Ungültige Sperre", details: eingabe.error.issues }, 400);
    return c.json(await createHold(umgebung.db, eingabe.data, akteur(c.get("nutzer"))), 201);
  });

  app.post("/api/sperren/:id/aufheben", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    const sperre = id.success ? await releaseHold(umgebung.db, id.data, akteur(c.get("nutzer"))) : null;
    return sperre ? c.json(sperre) : c.json({ fehler: "Keine offene Sperre mit dieser ID" }, 404);
  });

  app.get("/api/fristen/uebersicht", async (c) => c.json(await retentionOverview(umgebung.db, heute())));

  originalRoute(app, umgebung);

  /** Die Ansicht als PDF für Office-Dateien, zum Herunterladen; abgeleitet, maßgeblich bleibt die Datei */
  app.get("/api/dokumente/:id/ansicht", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    const dokument = id.success ? await loadDocument(umgebung.db, id.data) : null;
    if (!dokument) return c.json({ fehler: "Nicht gefunden" }, 404);
    if ((await fuerDokument(umgebung.db, dokument.id))?.bestaetigtAm)
      return c.json({ fehler: "Das Dokument ist gelöscht" }, 410);
    const pdf = await getPreview(umgebung.db, dokument.id);
    if (!pdf) return c.json({ fehler: "Keine Ansicht" }, 404);
    const name = `${(dokument.dateiname ?? dokument.sha256).replace(/\.[^.]*$/, "")} (Ansicht).pdf`;
    return c.body(new Uint8Array(pdf), 200, {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeFileName(name)}`,
      "X-Content-Type-Options": "nosniff",
    });
  });

  /** Durchsuchbares PDF eines Scans (PDF/A-2b), zum Herunterladen; abgeleitet, maßgeblich bleibt die Datei */
  app.get("/api/dokumente/:id/archivfassung", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    const dokument = id.success ? await loadDocument(umgebung.db, id.data) : null;
    if (!dokument) return c.json({ fehler: "Nicht gefunden" }, 404);
    if ((await fuerDokument(umgebung.db, dokument.id))?.bestaetigtAm)
      return c.json({ fehler: "Das Dokument ist gelöscht" }, 410);
    const pdf = await archiveCopyForDocument(umgebung.db, dokument.id);
    if (!pdf) return c.json({ fehler: "Keine Archivfassung" }, 404);
    const name = `${(dokument.dateiname ?? dokument.sha256).replace(/\.[^.]*$/, "")} (durchsuchbar).pdf`;
    return c.body(new Uint8Array(pdf), 200, {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeFileName(name)}`,
      "X-Content-Type-Options": "nosniff",
    });
  });

  /** Vorschaubild der ersten Seite (PNG oder JPEG); abgeleitet, ändert sich nie, solange das Dokument nicht gelöscht ist */
  app.get("/api/dokumente/:id/vorschaubild", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    const dokument = id.success ? await loadDocument(umgebung.db, id.data) : null;
    if (!dokument) return c.json({ fehler: "Nicht gefunden" }, 404);
    if ((await fuerDokument(umgebung.db, dokument.id))?.bestaetigtAm)
      return c.json({ fehler: "Das Dokument ist gelöscht" }, 410);
    const bild = await getThumbnail(umgebung.db, dokument.id);
    if (!bild) return c.json({ fehler: "Kein Vorschaubild" }, 404);
    return c.body(new Uint8Array(bild), 200, {
      "Content-Type": thumbnailMimeType(bild),
      // Nur im Browser der angemeldeten Person, nicht in geteilten Caches; eine Stunde, damit eine Löschung bald greift
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    });
  });

  app.get("/api/dokumente/:id/inhalt", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    const dokument = id.success ? await loadDocument(umgebung.db, id.data) : null;
    if (!dokument) return c.json({ fehler: "Nicht gefunden" }, 404);
    // null, solange der Worker die Datei noch nicht gelesen hat oder es nichts zu lesen gibt (Bilder); pruefung ist
    // das Ergebnis des KoSIT-Validators für eine E-Rechnung, null ohne (server/e-invoice/validation.ts)
    const inhalt = await contentForDocument(umgebung.db, dokument.id);
    return c.json(inhalt && ({ ...inhalt, pruefung: await invoiceCheck(umgebung.db, dokument.id) } satisfies Content));
  });

  // Nachweis über das Original (docs/pruefung.md#nachweis): JSON für Programme, PDF für Menschen
  app.get("/api/dokumente/:id/nachweis", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    const n = id.success ? await evidenceForDocument(umgebung.db, id.data, nachweisSicht(c.get("nutzer"))) : null;
    return n ? c.json(n) : c.json({ fehler: "Nicht gefunden" }, 404);
  });

  app.get("/api/dokumente/:id/nachweis.pdf", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    const n = id.success ? await evidenceForDocument(umgebung.db, id.data, nachweisSicht(c.get("nutzer"))) : null;
    if (!n) return c.json({ fehler: "Nicht gefunden" }, 404);
    return c.body(Buffer.from(await renderEvidencePdf(n)), 200, {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="nachweis-asn-${n.dokument.asn}.pdf"`,
    });
  });

  app.get("/api/dokumente/:id/verlauf", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    const dokument = id.success ? await loadDocument(umgebung.db, id.data) : null;
    return dokument
      ? c.json(await documentHistory(umgebung.db, dokument.id, nachweisSicht(c.get("nutzer"))))
      : c.json({ fehler: "Nicht gefunden" }, 404);
  });
}
