import { bodyLimit } from "hono/body-limit";
import type { MailReturn, MailView, Suggestions } from "../../shared/api/documents.ts";
import type { ResolvedSuggestion } from "../../shared/api/organization.ts";
import { canSeeEnvelopes } from "../../shared/roles.ts";
import { aiSuggestionFor } from "../ai/suggestions.ts";
import { laden } from "../dokumente/dokumente.ts";
import { listedCorrespondent } from "../einordnung/korrespondent-setzen.ts";
import { inhaltZu } from "../inhalt/inhalt.ts";
import { gelerntInSicht, gelerntVorschlagZu } from "../lernen/lernen.ts";
import { gelerntOhneDoppelte } from "../lernen/reihenfolge.ts";
import { fuerDokument } from "../loeschung/loeschung.ts";
import { journalReportOf, listDeliveries } from "../mail/deliveries.ts";
import { isEmptyMail } from "../mail/empty-mail.ts";
import { importieren, mailZuDokument } from "../mail/import.ts";
import { readJournalReport } from "../mail/journal-report.ts";
import { mailWithheld, WITHHELD } from "../mail/original-access.ts";
import {
  aktivSetzen,
  RegelEingabe,
  anlegen as regelAnlegen,
  listenMitOrdnung as regelnListen,
  vorschlag,
} from "../mail/regeln.ts";
import { MailReturnError, MailReturnInput, returnMail } from "../mail/return-mail.ts";
import { matchingSuggestionFor } from "../matching/suggestions.ts";
import { istKonflikt, vorschlagImSichtbereich } from "../ordnung/ordnung.ts";
import { importVorschlagZu } from "../paperless/kern.ts";
import { hasHiddenMail, sichtbareIds, sichtVon } from "../zugang/sicht.ts";

import { accessReporter } from "./access-log.ts";
import {
  type App,
  type AppUmgebung,
  akteur,
  dateinameKodiert,
  Id,
  MAX_UPLOAD,
  nurInhaber,
  readForm,
} from "./gemeinsam.ts";

function mailImportRoute(app: App, umgebung: AppUmgebung) {
  app.post(
    "/api/mails",
    bodyLimit({ maxSize: MAX_UPLOAD, onError: (c) => c.json({ fehler: "Datei zu groß" }, 413) }),
    async (c) => {
      const datei = (await readForm(c)).get("datei");
      if (!(datei instanceof File)) return c.json({ fehler: "Feld „datei“ fehlt (.eml oder MBOX)" }, 400);
      const bytes = new Uint8Array(await datei.arrayBuffer());
      if (isEmptyMail(bytes)) return c.json({ fehler: "Die Datei ist leer, sie enthält keine Mail" }, 400);
      const ergebnis = await importieren(umgebung, bytes, akteur(c.get("nutzer")), datei.name || null);
      return c.json(ergebnis, 201);
    },
  );
}

export function mailRouten(app: App, umgebung: AppUmgebung) {
  mailImportRoute(app, umgebung);

  app.get("/api/dokumente/:id/mail", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    const mail = id.success ? await mailZuDokument(umgebung.db, id.data) : null;
    if (!mail) return c.json({ fehler: "Keine Mail" }, 404);
    const sicht = sichtVon(c.get("nutzer"));
    if (!sicht) return c.json(mail);
    // Prüfer und Mitarbeiter sehen von Unterhaltung, Anhängen und Mail nur, was in ihrer Sicht liegt
    const sichtbar = await sichtbareIds(
      umgebung.db,
      [...mail.unterhaltung.map((u) => u.dokumentId), ...mail.anhaenge.map((a) => a.dokumentId), mail.ausMail ?? ""],
      sicht,
    );
    // Kopf und Text gehören der Mail: Liegt sie zu einem Anhang außerhalb der Sicht, gibt es für ihn keine Mail
    if (mail.ausMail && !sichtbar.has(mail.ausMail)) return c.json({ fehler: "Keine Mail" }, 404);
    return c.json({
      ...mail,
      unterhaltung: mail.unterhaltung.filter((u) => sichtbar.has(u.dokumentId)),
      anhaenge: mail.anhaenge.filter((a) => sichtbar.has(a.dokumentId)),
    } satisfies MailView);
  });

  // Umschläge aus dem SMTP-Journal, auch mit BCC; in keine andere Antwort gehören sie hinein. Mitarbeiter und API-Tokens
  // lehnt schon die Middleware ab: Der Pfad steht nicht in ihren Listen (server/zugang/mitarbeiter.ts, tokens.ts)
  app.get("/api/dokumente/:id/zustellungen", async (c) => {
    if (!canSeeEnvelopes(c.get("nutzer"))) return c.json({ fehler: "Nicht für diesen Zugang" }, 403);
    const id = Id.safeParse(c.req.param("id"));
    if (!id.success || !(await laden(umgebung.db, id.data))) return c.json({ fehler: "Nicht gefunden" }, 404);
    return c.json(await listDeliveries(umgebung.db, id.data));
  });

  // Die Mail aus einem Journalbericht, Byte für Byte, für alle, die sie sehen; der Bericht selbst nennt auch BCC
  app.get("/api/dokumente/:id/enthaltene-mail", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    const dokument = id.success ? await laden(umgebung.db, id.data) : null;
    if (!dokument || !(await journalReportOf(umgebung.db, dokument.id)))
      return c.json({ fehler: "Kein Journalbericht" }, 404);
    if ((await fuerDokument(umgebung.db, dokument.id))?.bestaetigtAm)
      return c.json({ fehler: "Das Dokument ist gelöscht" }, 410);
    const report = await umgebung.speicher.laden(dokument.sha256).catch(() => null);
    if (!report) return c.json({ fehler: "Die Datei fehlt oder wurde verändert" }, 409);
    const contained = (await readJournalReport(new Uint8Array(report)))?.contained;
    if (!contained) return c.json({ fehler: "Der Journalbericht lässt sich nicht lesen" }, 404);
    if (await mailWithheld(c.get("nutzer"), contained))
      return c.json({ fehler: `${WITHHELD.bcc}; frag den Inhaber des Archivs`, code: "bcc" }, 403);
    return c.body(new Uint8Array(contained), 200, {
      "Content-Type": "message/rfc822",
      "Content-Disposition": `attachment; filename*=UTF-8''${dateinameKodiert(dokument.dateiname ?? dokument.sha256)}`,
      "X-Content-Type-Options": "nosniff",
    });
  });

  returnRoute(app, umgebung);
  suggestionRoute(app, umgebung);
  ruleRoutes(app, umgebung);
}

/** Legt eine archivierte Mail in ein eingerichtetes Postfach zurück: nur der Inhaber mit Sitzung */
function returnRoute(app: App, umgebung: AppUmgebung) {
  app.post("/api/dokumente/:id/zuruecklegen", async (c) => {
    if (!nurInhaber(c.get("nutzer"))) return c.json({ fehler: "Nur für den Inhaber" }, 403);
    const id = Id.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ fehler: "Nicht gefunden" }, 404);
    const { schluessel, oeffnen, oauth, abfragen } = umgebung;
    if (!schluessel || !oeffnen) return c.json({ fehler: "BELEGT_SCHLUESSEL fehlt auf dem Server" }, 503);
    const input = MailReturnInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ fehler: "Postfach fehlt", details: input.error.issues }, 400);
    try {
      const actor = akteur(c.get("nutzer"));
      const result = await returnMail(umgebung, schluessel, id.data, input.data, actor, oeffnen, {
        oauth,
        abfragen,
        onSend: accessReporter(c, umgebung.db, "zurueckgelegt"),
      });
      return c.json(result satisfies MailReturn, result.ergebnis === "abgelegt" ? 201 : 200);
    } catch (err) {
      if (!(err instanceof MailReturnError)) throw err;
      return c.json({ fehler: err.message, grund: err.reason, code: err.code }, err.status);
    }
  });
}

/** Ob ein Vorschlag für die Ordnung etwas nennt */
const hasEntries = (o: ResolvedSuggestion | null) =>
  !!o && (o.tags.length > 0 || !!o.dokumenttyp || !!o.korrespondent || o.felder.length > 0);

/** Alle Vorschläge zu einem Dokument, soweit der Zugang sie sieht */
function suggestionRoute(app: App, umgebung: AppUmgebung) {
  app.get("/api/dokumente/:id/vorschlag", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ fehler: "Nicht gefunden" }, 404);
    // Dazu die Kopfdaten einer erkannten E-Rechnung: Datum, Nummer und Verkäufer für die Einordnung
    const [regelRoh, zuordnungRoh, gelerntRoh, inhalt, kiRoh, aus] = await Promise.all([
      vorschlag(umgebung.db, id.data),
      matchingSuggestionFor(umgebung.db, id.data),
      gelerntVorschlagZu(umgebung.db, id.data),
      inhaltZu(umgebung.db, id.data),
      aiSuggestionFor(umgebung.db, id.data),
      importVorschlagZu(umgebung.db, id.data),
    ]);
    // Ein Mitarbeiter sieht nur Tags, Typen und Korrespondenten seines Sichtbereichs, auch nicht die Namen der Regeln,
    // die übersprungen wurden (server/ordnung/ordnung.ts)
    const sicht = sichtVon(c.get("nutzer"));
    const imBereich = <V extends Parameters<typeof vorschlagImSichtbereich>[0]>(v: V | null | undefined) =>
      v ? vorschlagImSichtbereich(v, sicht) : null;
    // Regel, Titel und Begründung stützen sich bei einem Anhang auf seine Mail: nur für Zugänge, die auch sie sehen
    const mailHidden = await hasHiddenMail(umgebung.db, id.data, sicht);
    const rule = regelRoh && !mailHidden ? { ...regelRoh, ordnung: imBereich(regelRoh.ordnung) } : null;
    const regel = rule && (rule.art || hasEntries(rule.ordnung)) ? rule : null;
    const gefiltert = imBereich(zuordnungRoh);
    const zuordnung =
      gefiltert && sicht?.bereich
        ? gefiltert.tags.length || gefiltert.dokumenttyp || gefiltert.korrespondent
          ? { ...gefiltert, uebersprungen: [] }
          : null
        : gefiltert;
    const gelernt = await gelerntInSicht(umgebung.db, id.data, imBereich(gelerntRoh), sicht);
    const listedName = async (name: string | null) =>
      sicht?.bereich && name ? ((await listedCorrespondent(umgebung.db, name, sicht))?.name ?? null) : name;
    const listed = async <T extends { korrespondent: string | null }>(v: T): Promise<T> => ({
      ...v,
      korrespondent: await listedName(v.korrespondent),
    });
    const erechnung = inhalt?.erechnung ?? null;
    const ki = kiRoh && {
      ...(await listed(kiRoh)),
      ...(mailHidden ? { titel: null, begruendung: "" } : {}),
      ordnung: imBereich(kiRoh.ordnung),
    };
    // Reihenfolge: Regel, Zuordnungsregel, gelernt, Sprachmodell (server/lernen/reihenfolge.ts). zuordnung: aus den
    // Zuordnungsregeln; gelernt: aus den eigenen Einordnungen; ki: Sprachmodell (nur mit KI_URL); import: Titel,
    // Korrespondent und Entstehung aus Paperless-ngx. Übernommen wird nur, was ein Mensch bestätigt
    return c.json({
      vorschlag: regel,
      zuordnung,
      gelernt: gelerntOhneDoppelte(gelernt, [regel ?? {}, { ordnung: zuordnung }]),
      erechnung: erechnung && { ...erechnung, verkaeufer: await listedName(erechnung.verkaeufer) },
      ki,
      import: aus && (await listed(aus)),
    } satisfies Suggestions);
  });
}

/** Regeln für Vorschläge: Liste, anlegen, ein- und ausschalten */
function ruleRoutes(app: App, umgebung: AppUmgebung) {
  app.get("/api/regeln", async (c) => c.json(await regelnListen(umgebung.db)));

  app.post("/api/regeln", async (c) => {
    const eingabe = RegelEingabe.safeParse(await c.req.json().catch(() => null));
    if (!eingabe.success) return c.json({ fehler: "Ungültige Regel", details: eingabe.error.issues }, 400);
    try {
      return c.json(await regelAnlegen(umgebung.db, eingabe.data, akteur(c.get("nutzer"))), 201);
    } catch (err) {
      // Unbekannter Tag, Dokumenttyp oder Feld im Vorschlag, oder ein Wert, der nicht zum Feld passt
      if (!istKonflikt(err)) throw err;
      return c.json({ fehler: err.message }, "ungueltig" in err ? 400 : 409);
    }
  });

  app.post("/api/regeln/:id/:schalter{aktivieren|deaktivieren}", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    const r = id.success
      ? await aktivSetzen(umgebung.db, id.data, c.req.param("schalter") === "aktivieren", akteur(c.get("nutzer")))
      : null;
    return r ? c.json(r) : c.json({ fehler: "Nicht gefunden" }, 404);
  });
}
