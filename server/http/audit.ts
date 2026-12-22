import type { Audit, ChainState } from "../../shared/api/operations.ts";
import { checkChain, latestChainCheck } from "../audit/chain.ts";
import { auditReport } from "../audit/report.ts";
import { dateienPruefen, pruefen } from "../dokumente/dokumente.ts";
import { z3Export } from "../export/z3.ts";
import {
  loadSettings as einstellungenLaden,
  saveSettings as einstellungenSpeichern,
  SettingsInput,
} from "../settings/settings.ts";
import { verfahrensdoku } from "../verfahrensdoku/verfahrensdoku.ts";
import { listen as zeitstempelListen, token as zeitstempelToken } from "../zeitstempel/zeitstempel.ts";
import { schnitt } from "../zugang/pruefer.ts";

import { type App, type AppUmgebung, akteur, Id, VERSION, Zeitraum } from "./gemeinsam.ts";

export function auditRoutes(app: App, environment: AppUmgebung) {
  // Angaben zum Betrieb: lesen dürfen Inhaber und Steuerberatung, ändern nur der Inhaber
  app.get("/api/einstellungen", async (c) => c.json(await einstellungenLaden(environment.db)));

  app.post("/api/einstellungen", async (c) => {
    const input = SettingsInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ fehler: "Ungültige Angaben", details: input.error.issues }, 400);
    return c.json(await einstellungenSpeichern(environment.db, input.data, akteur(c.get("nutzer"))));
  });

  app.get("/api/verfahrensdoku", async (c) =>
    c.json(
      await verfahrensdoku(environment.db, {
        abrufMinuten: environment.abrufMinuten ?? 5,
        version: VERSION,
        objektsperre: environment.objektsperre ?? false,
        s3Verschluesselt: environment.s3Verschluesselt ?? false,
        kiModell: environment.kiModell,
        eingangsordner: environment.eingangsordner ?? false,
        trennblattCode: environment.trennblattCode,
        erechnungPruefung: environment.erechnungPruefung ?? false,
        mail: !!environment.mail,
      }),
    ),
  );

  app.get("/api/export", async (c) => {
    const dateRange = Zeitraum.safeParse({ von: c.req.query("von"), bis: c.req.query("bis") });
    if (!dateRange.success || dateRange.data.von > dateRange.data.bis)
      return c.json({ fehler: "Zeitraum mit von und bis (JJJJ-MM-TT) angeben" }, 400);
    // Der Prüfer bekommt nur den Teil, der in seinem Zeitraum liegt
    const allowedRange = c.get("nutzer").zeitraum;
    const requestedRange = allowedRange ? schnitt(dateRange.data, allowedRange) : dateRange.data;
    if (!requestedRange) return c.json({ fehler: "Der Zeitraum liegt außerhalb der Freigabe" }, 403);
    // Für den Prüfer nur die Einträge des Audit-Logs zu Dokumenten seiner Freigabe
    const stream = await z3Export(environment, requestedRange, { nurFreigabe: !!allowedRange });
    return c.body(stream, 200, {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="belegt-z3-${requestedRange.von}-${requestedRange.bis}.zip"`,
      "X-Content-Type-Options": "nosniff",
    });
  });

  app.get("/api/zeitstempel", async (c) => c.json(await zeitstempelListen(environment.db)));

  app.get("/api/zeitstempel/:id/token", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    const z = id.success ? await zeitstempelToken(environment.db, id.data) : null;
    if (!z) return c.json({ fehler: "Nicht gefunden" }, 404);
    // Prüfen etwa mit: openssl ts -verify -token_in -in <Datei> -digest <hash> -CAfile <Zertifikat des Dienstes>
    return c.body(new Uint8Array(z.token), 200, {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="zeitstempel-${z.seq}.tst"`,
      "X-Content-Type-Options": "nosniff",
    });
  });

  // Der letzte gespeicherte Lauf der Prüfung von Kette, Kopf und Siegeln für die Startseite, mit dem neuesten
  // Zeitstempel (server/audit/chain.ts); prüfen lässt erneut nur der Inhaber mit seiner Sitzung
  app.get("/api/kette", async (c) => {
    const [run, [timestamp]] = await Promise.all([latestChainCheck(environment.db), zeitstempelListen(environment.db)]);
    return c.json({
      lauf: run,
      zeitstempel: timestamp
        ? { seq: timestamp.seq, zeit: timestamp.zeit.toISOString(), dienst: timestamp.dienst }
        : null,
    } satisfies ChainState);
  });

  app.post("/api/kette/pruefen", async (c) => {
    const user = c.get("nutzer");
    if (user.role !== "inhaber" || user.token) return c.json({ fehler: "Nur für den Inhaber" }, 403);
    const run = await checkChain(environment.db, akteur(user));
    return run
      ? c.json(run, 201)
      : c.json({ fehler: "Die Kette wird gerade geprüft; gleich steht das Ergebnis hier" }, 409);
  });

  app.get("/api/pruefung", async (c) => {
    // Der Bericht vor den Befunden: sein Prüfwert ist der Stand, den die Prüfung danach bestätigt
    const report = await auditReport(environment.db);
    const findings = await pruefen(environment.db);
    // ?dateien=1 liest zusätzlich jede Datei und vergleicht sie mit ihrem Hash
    if (c.req.query("dateien") === "1") {
      const files = await dateienPruefen(environment);
      const allFindings = [...findings, ...files.befunde];
      return c.json({
        ok: allFindings.length === 0,
        befunde: allFindings,
        dateienGeprueft: files.geprueft,
        bericht: report,
      } satisfies Audit);
    }
    return c.json({ ok: findings.length === 0, befunde: findings, bericht: report } satisfies Audit);
  });
}
