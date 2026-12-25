import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ApiFehler, type Quelle } from "../lib/api.ts";
import { CompanyAccessForm } from "./CompanyAccessForm.tsx";
import { CompanyMailboxes } from "./CompanyMailboxes.tsx";
import { FetchedFolderList } from "./FetchedFolderList.tsx";
import { MailboxAction } from "./MailboxAction.tsx";
import { MailboxEditForm, quelleAenderung } from "./MailboxEdit.tsx";
import { QuelleEintrag } from "./Mailboxes.tsx";

const quelle = {
  id: "q1",
  name: "Anna",
  host: "gmail.googleapis.com",
  port: 443,
  tls: true,
  benutzer: "anna@firma.example",
  ordner: "INBOX",
  art: "gmail",
  oauth: "google",
  alleOrdner: false,
  aktiv: true,
  aktion: "keine",
} as Quelle;
const zeichnen = (inhalt: React.ReactNode) =>
  renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}>{inhalt}</QueryClientProvider>);
const formular = (anbieter: "microsoft" | "google", fehler: ApiFehler | null = null) =>
  zeichnen(
    <CompanyAccessForm
      anbieter={anbieter}
      vorhanden={null}
      laeuft={false}
      fehler={fehler}
      onAbsenden={() => {}}
      onAbbrechen={() => {}}
    />,
  );

describe("Postfach aus Google Workspace", () => {
  it("zeigt statt der Aktion, dass Belegt nur liest, und bietet kein Ändern an", () => {
    const html = zeichnen(<MailboxAction quelle={quelle} inhaber />);
    expect(html).toContain("nur Leserechte");
    expect(html).not.toContain("<button");
  });

  it("lässt nur den Namen ändern, nicht das Label", () => {
    const html = zeichnen(<MailboxEditForm quelle={quelle} fertig={() => {}} />);
    expect(html).toContain('name="name"');
    expect(html).not.toContain('name="ordner"');
    const f = new FormData();
    f.set("name", "Anna neu");
    expect(quelleAenderung(quelle, f)).toEqual({ name: "Anna neu" });
  });

  it("nennt statt einer Ordnerliste, was bei Labels gilt", () => {
    const html = zeichnen(<FetchedFolderList quelle={{ ...quelle, alleOrdner: true }} />);
    expect(html).toContain("Label");
    expect(html).not.toContain("<details");
  });
});

describe("Postfach, das noch nicht ganz abgeholt ist", () => {
  const eintrag = (q: Quelle) =>
    zeichnen(
      <QuelleEintrag
        q={q}
        schreiben={false}
        inhaber={false}
        abrufenGesperrt={false}
        onAbrufen={() => {}}
        nachEntfernen={() => {}}
      />,
    );
  it("sagt, dass der nächste Abruf weitermacht, und nicht als Fehler", () => {
    const html = eintrag({ ...quelle, abrufUnfertig: true });
    expect(html).toContain("Noch nicht fertig");
    expect(html).not.toContain("text-danger");
    expect(eintrag(quelle)).not.toContain("Noch nicht fertig");
  });
  it("nennt Mails, die nicht ankamen; einen neuen Versuch nur, solange das Postfach aktiv ist", () => {
    expect(eintrag({ ...quelle, refusedMails: 1 })).toContain("1 Mail kam nicht an. Jeder Abruf versucht es wieder.");
    expect(eintrag({ ...quelle, refusedMails: 3 })).toContain("3 Mails kamen nicht an.");
    expect(eintrag({ ...quelle, refusedMails: 0 })).not.toContain("nicht an.");
    const inaktiv = eintrag({ ...quelle, aktiv: false, refusedMails: 3 });
    expect(inaktiv).toContain("3 Mails kamen nicht an.");
    expect(inaktiv).not.toContain("Jeder Abruf");
  });
});

describe("Formular des Firmenzugangs", () => {
  it("sagt auf der Karte, dass Google Workspace noch nicht mit einer echten Domain erprobt ist", () => {
    expect(zeichnen(<CompanyMailboxes anbieter="google" />)).toContain("nachgebauten Server");
    expect(zeichnen(<CompanyMailboxes anbieter="microsoft" />)).not.toContain("nachgebauten Server");
  });

  it("fragt je Anbieter, was der Zugang braucht", () => {
    const felder = (html: string) => [...html.matchAll(/<input[^>]* name="(\w+)"/g)].map((x) => x[1]);
    expect(felder(formular("microsoft"))).toEqual(["mandant", "clientId", "geheimnis", "postfach"]);
    expect(felder(formular("google"))).toEqual(["schluessel", "admin", "postfach"]);
    expect(formular("google")).toContain('type="file"');
    expect(formular("google")).not.toMatch(/Entra|Exchange|Microsoft/);
  });

  it("nennt bei Google die Abhilfe in der Admin-Konsole", () => {
    const html = formular("google", new ApiFehler(422, "Anmeldung", undefined, undefined, false, "app"));
    expect(html).toContain("Admin-Konsole");
    expect(html).not.toMatch(/Clientschlüssel|Entra/);
  });
});
