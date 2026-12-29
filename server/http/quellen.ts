import type { FetchedFolders, MailboxActionLog, MailboxFolders } from "../../shared/api/operations.ts";
import {
  isReadOnlySource,
  listMailboxFolders,
  loadMailboxActionLog,
  MailboxActionInput,
  setMailboxAction,
} from "../mail/actions.ts";
import { listFetchedFolders } from "../mail/all-folders.ts";
import { checkMailboxConnection, classifyMailboxError, REASON_MESSAGES } from "../mail/check-connection.ts";
import { CompanyAccessError, NO_COMPANY_ACCESS } from "../mail/company-access-error.ts";
import { GMAIL_READ_ONLY } from "../mail/gmail-source.ts";
import { MailboxInactiveError } from "../mail/mailbox-active.ts";
import {
  type Folder,
  MailboxSourceInput,
  pollMailbox,
  createMailboxSource as quelleAnlegen,
  removeMailboxSource as quelleEntfernen,
  listMailboxSources as quellenListen,
  setMailboxSourceActive as quelleSchalten,
} from "../mail/polling.ts";
import { MailboxSourceUpdateInput, updateMailboxSource } from "../mail/update-source.ts";
import { type App, type AppEnvironment, akteur, Id, isOwner } from "./common.ts";

/** Startet den ersten Abruf einer neuen Quelle, ohne auf ihn zu warten; ein Fehler steht danach in letzter_fehler */
export function ersterAbruf(umgebung: AppEnvironment, quelleId: string) {
  if (!umgebung.encryptionKey || !umgebung.openMailbox) return;
  pollMailbox(umgebung, umgebung.encryptionKey, quelleId, umgebung.openMailbox, {
    oauth: umgebung.oauth,
    fetchRequest: umgebung.fetchRequest,
  }).catch(() => console.error(`Erster Abruf der Quelle ${quelleId}: ${REASON_MESSAGES.unbekannt}`));
}

/** Warum die Ordnerliste nicht kommt; der Text des Servers bleibt draußen, der eigene Satz zum Firmenzugang nicht */
const foldersError = (err: unknown) =>
  err instanceof CompanyAccessError ? err.message : REASON_MESSAGES[classifyMailboxError(err)];

export function quellenRouten(app: App, umgebung: AppEnvironment) {
  verwaltungRouten(app, umgebung);
  abrufRouten(app, umgebung);
  aktionRouten(app, umgebung);
}

// Postfächer: das Passwort geht nur hinein, nie hinaus; ohne BELEGT_SCHLUESSEL lassen sie sich nicht anlegen
function verwaltungRouten(app: App, umgebung: AppEnvironment) {
  app.get("/api/quellen", async (c) => c.json(await quellenListen(umgebung.db)));

  // Die Prüfung verbindet sich mit jedem Host, den der Server erreicht: nur der Inhaber
  app.post("/api/quellen", async (c) => {
    if (!isOwner(c.get("nutzer"))) return c.json({ fehler: "Nur für den Inhaber" }, 403);
    if (!umgebung.encryptionKey) return c.json({ fehler: "BELEGT_SCHLUESSEL fehlt auf dem Server" }, 503);
    const eingabe = MailboxSourceInput.safeParse(await c.req.json().catch(() => null));
    if (!eingabe.success)
      return c.json(
        {
          fehler: "Ungültige Quelle",
          details: eingabe.error.issues.map((i) => ({ path: i.path, message: i.message })),
        },
        400,
      );
    if (!umgebung.openMailbox) return c.json({ fehler: "BELEGT_SCHLUESSEL fehlt auf dem Server" }, 503);
    // Erst prüfen, dann speichern: bei einem Fehler gibt es weder eine Zeile noch einen Audit-Eintrag
    const pruefung = await checkMailboxConnection(eingabe.data, umgebung.openMailbox, {
      fetchRequest: umgebung.fetchRequest,
      timeoutMs: umgebung.mailboxCheckTimeoutMs,
    });
    if (!pruefung.ok)
      return c.json({ fehler: REASON_MESSAGES[pruefung.grund], grund: pruefung.grund, details: pruefung.details }, 422);
    const q = await quelleAnlegen(umgebung.db, umgebung.encryptionKey, eingabe.data, akteur(c.get("nutzer")));
    ersterAbruf(umgebung, q.id);
    return c.json(q, 201);
  });

  // Ändern und Entfernen wie die Aktionen: nur der Inhaber mit Sitzung
  app.patch("/api/quellen/:id", async (c) => {
    if (!isOwner(c.get("nutzer"))) return c.json({ fehler: "Nur für den Inhaber" }, 403);
    const id = Id.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ fehler: "Nicht gefunden" }, 404);
    const eingabe = MailboxSourceUpdateInput.safeParse(await c.req.json().catch(() => null));
    if (!eingabe.success)
      return c.json(
        {
          fehler: eingabe.error.issues[0]?.message ?? "Ungültige Quelle",
          details: eingabe.error.issues.map((i) => ({ path: i.path, message: i.message })),
        },
        400,
      );
    if (eingabe.data.passwort !== undefined && !umgebung.encryptionKey)
      return c.json({ fehler: "BELEGT_SCHLUESSEL fehlt auf dem Server" }, 503);
    const q = await updateMailboxSource(
      umgebung.db,
      umgebung.encryptionKey ?? Buffer.alloc(0),
      id.data,
      eingabe.data,
      akteur(c.get("nutzer")),
    );
    if (!q) return c.json({ fehler: "Nicht gefunden" }, 404);
    return "fehler" in q ? c.json(q, 400) : c.json(q);
  });

  app.delete("/api/quellen/:id", async (c) => {
    if (!isOwner(c.get("nutzer"))) return c.json({ fehler: "Nur für den Inhaber" }, 403);
    const id = Id.safeParse(c.req.param("id"));
    const r = id.success ? await quelleEntfernen(umgebung.db, id.data, akteur(c.get("nutzer"))) : "unbekannt";
    if (r === "unbekannt") return c.json({ fehler: "Nicht gefunden" }, 404);
    if (r === "protokoll")
      return c.json(
        {
          fehler:
            "Zu diesem Postfach gibt es Aktionen im Protokoll, das sich nicht löschen lässt. Deaktivieren statt Entfernen.",
        },
        409,
      );
    return c.body(null, 204);
  });
}

function abrufRouten(app: App, umgebung: AppEnvironment) {
  app.post("/api/quellen/:id/abrufen", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ fehler: "Nicht gefunden" }, 404);
    if (!umgebung.encryptionKey || !umgebung.openMailbox)
      return c.json({ fehler: "BELEGT_SCHLUESSEL fehlt auf dem Server" }, 503);
    try {
      return c.json(
        await pollMailbox(umgebung, umgebung.encryptionKey, id.data, umgebung.openMailbox, {
          oauth: umgebung.oauth,
          fetchRequest: umgebung.fetchRequest,
        }),
      );
    } catch (err) {
      if (err instanceof MailboxInactiveError) return c.json({ fehler: err.message }, 409);
      throw err;
    }
  });

  // Was ein Postfach mit allen Ordnern umfasst; Namen von Ordnern können privat sein, daher nur für den Inhaber
  app.get("/api/quellen/:id/abgerufene-ordner", async (c) => {
    if (!isOwner(c.get("nutzer"))) return c.json({ fehler: "Nur für den Inhaber" }, 403);
    const id = Id.safeParse(c.req.param("id"));
    const ordner = id.success ? await listFetchedFolders(umgebung.db, id.data) : null;
    return ordner ? c.json({ ordner } satisfies FetchedFolders) : c.json({ fehler: "Nicht gefunden" }, 404);
  });

  // Ordner des Kontos, für die Wahl des Zielordners beim Verschieben
  app.get("/api/quellen/:id/ordner", async (c) => {
    if (!isOwner(c.get("nutzer"))) return c.json({ fehler: "Nur für den Inhaber" }, 403);
    const id = Id.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ fehler: "Nicht gefunden" }, 404);
    if (!umgebung.encryptionKey || !umgebung.openMailbox)
      return c.json({ fehler: "BELEGT_SCHLUESSEL fehlt auf dem Server" }, 503);
    if (await isReadOnlySource(umgebung.db, id.data)) return c.json({ fehler: GMAIL_READ_ONLY }, 409);
    try {
      const ordner = await listMailboxFolders(umgebung, umgebung.encryptionKey, id.data, umgebung.openMailbox, {
        oauth: umgebung.oauth,
        fetchRequest: umgebung.fetchRequest,
      });
      return ordner ? c.json({ ordner } satisfies MailboxFolders) : c.json({ fehler: "Nicht gefunden" }, 404);
    } catch (err) {
      return c.json({ fehler: foldersError(err) }, 502);
    }
  });
}

function aktionRouten(app: App, umgebung: AppEnvironment) {
  // Aktion nach dem Abholen; verschieben nur in einen Ordner, den es gibt, löschen nur mit Bestätigung
  app.post("/api/quellen/:id/aktion", async (c) => {
    if (!isOwner(c.get("nutzer"))) return c.json({ fehler: "Nur für den Inhaber" }, 403);
    const id = Id.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ fehler: "Nicht gefunden" }, 404);
    const eingabe = MailboxActionInput.safeParse(await c.req.json().catch(() => null));
    if (!eingabe.success)
      return c.json(
        {
          fehler: eingabe.error.issues[0]?.message ?? "Ungültige Aktion",
          details: eingabe.error.issues.map((i) => ({ path: i.path, message: i.message })),
        },
        400,
      );
    if (eingabe.data.aktion !== "keine" && (await isReadOnlySource(umgebung.db, id.data)))
      return c.json({ fehler: GMAIL_READ_ONLY }, 409);
    let ziel: Folder | null = null;
    if (eingabe.data.aktion === "verschieben") {
      if (!umgebung.encryptionKey || !umgebung.openMailbox)
        return c.json({ fehler: "BELEGT_SCHLUESSEL fehlt auf dem Server" }, 503);
      let ordner: Folder[] | null;
      try {
        ordner = await listMailboxFolders(umgebung, umgebung.encryptionKey, id.data, umgebung.openMailbox, {
          oauth: umgebung.oauth,
          fetchRequest: umgebung.fetchRequest,
        });
      } catch (err) {
        return c.json({ fehler: foldersError(err) }, 502);
      }
      if (!ordner) return c.json({ fehler: "Nicht gefunden" }, 404);
      ziel = ordner.find((o) => o.id === eingabe.data.ziel) ?? null;
      if (!ziel) return c.json({ fehler: `Den Ordner „${eingabe.data.ziel}“ gibt es im Postfach nicht` }, 400);
      // Ein Papierkorb leert sich von selbst: Verschieben dorthin ist Löschen und braucht dieselbe Bestätigung
      if (ziel.papierkorb && !eingabe.data.loeschenBestaetigt)
        return c.json(
          {
            fehler: `„${ziel.pfad}“ ist ein Papierkorb; Verschieben dorthin muss wie Löschen ausdrücklich bestätigt werden`,
          },
          400,
        );
    }
    // Ohne S3 mit Object Lock gibt es keine Sperre, auf die das Löschen warten könnte; es würde nie gelöscht
    if ((eingabe.data.aktion === "loeschen" || ziel?.papierkorb) && eingabe.data.nachSperre && !umgebung.objectLock)
      return c.json({ fehler: "„Erst nach Sperre“ geht nur mit S3 und Object Lock" }, 400);
    const q = await setMailboxAction(umgebung.db, id.data, eingabe.data, akteur(c.get("nutzer")), ziel);
    if (!q) return c.json({ fehler: "Nicht gefunden" }, 404);
    return c.json((await quellenListen(umgebung.db)).find((x) => x.id === q.id));
  });

  // Stand der Warteschlange und Protokoll der Aktionen
  app.get("/api/quellen/:id/aktionen", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ fehler: "Nicht gefunden" }, 404);
    return c.json({
      ...(await loadMailboxActionLog(umgebung.db, id.data)),
      objektsperre: umgebung.objectLock ?? false,
    } satisfies MailboxActionLog);
  });

  app.post("/api/quellen/:id/:schalter{aktivieren|deaktivieren}", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    const q = id.success
      ? await quelleSchalten(umgebung.db, id.data, c.req.param("schalter") === "aktivieren", akteur(c.get("nutzer")))
      : null;
    if (q === "ohne-zugang") return c.json({ fehler: NO_COMPANY_ACCESS }, 409);
    return q ? c.json(q) : c.json({ fehler: "Nicht gefunden" }, 404);
  });
}
