import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SCANNER_DOKU_BROTHER, SCANNER_DOKU_FTP, ScannerAnbinden } from "./ScannerAnbinden.tsx";

const html = renderToStaticMarkup(<ScannerAnbinden />);

describe("ScannerAnbinden", () => {
  it("hat die Überschrift und genau drei Schritte mit eigener Überschrift", () => {
    expect(html).toMatch(/<h2[^>]*>Scanner anbinden<\/h2>/);
    expect(html.match(/<li[ >]/g)).toHaveLength(3);
    expect(html.match(/<h3[ >]/g)).toHaveLength(3);
  });

  it("verlinkt die Doku über die Konstanten, mit Linktext ohne Dateinamen", () => {
    expect(html).toContain(`href="${SCANNER_DOKU_FTP}"`);
    expect(html).toContain(`href="${SCANNER_DOKU_BROTHER}"`);
    const texte = [...html.matchAll(/<a [^>]*>([^<]*)<\/a>/g)].map((t) => t[1]);
    expect(texte).toEqual(["Anleitung zum Scannen", "Beispiel Brother und Fehlersuche"]);
    expect(texte.join(" ")).not.toContain(".md");
    expect(html.match(/<a [^>]*target="_blank"[^>]*rel="noreferrer"/g)).toHaveLength(2);
  });

  it("nennt die Namen der Variablen und den Befehl, nie einen Zustand", () => {
    for (const n of ["FTP_BENUTZER", "FTP_PASSWORT", "FTP_PASV_ADRESSE"]) expect(html).toContain(n);
    // Der Befehl bricht nur an Leerzeichen um; der Text zum Kopieren bleibt ganz
    const befehl = /<code [^>]*>((?:(?!<\/code>).)*docker(?:(?!<\/code>).)*)<\/code>/.exec(html);
    expect(befehl![1]!.replace(/<[^>]*>/g, "")).toBe("docker compose --profile ftp up -d");
    expect(html).not.toMatch(/Erledigt|Offen|Verbunden/);
    expect(html).toContain("Nur im eigenen Netz.");
  });
});
