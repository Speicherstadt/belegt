import { existsSync, readFileSync } from "node:fs";
import type { PSTAttachment, PSTRecipient } from "pst-extractor";
import { PSTFile, type PSTFolder, PSTMessage } from "pst-extractor";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hidesBcc } from "./bcc.ts";
import { parseEml } from "./eml.ts";
import { emlFromPst, readPstMessages } from "./pst.ts";

/* Was Belegt aus den Feldern einer Mail in einer Outlook-Datei baut, und welche Einträge es übernimmt */
const EXAMPLES = new URL("../../node_modules/pst-extractor/example/testdata/", import.meta.url);

/** Eine Mail ohne Kopfzeilen aus dem Transport, wie unter „Gesendet“ */
const sent = (fields: object = {}) =>
  ({
    transportMessageHeaders: "",
    senderName: "Anna",
    senderEmailAddress: "anna@example.org",
    subject: "Angebot",
    clientSubmitTime: new Date(0),
    messageDeliveryTime: null,
    internetMessageId: "<a@example.org>",
    body: "Text",
    bodyHTML: "",
    numberOfRecipients: 0,
    numberOfAttachments: 0,
    ...fields,
  }) as unknown as PSTMessage;
const withRecipients = (recipients: [address: string, type: number][]) =>
  sent({
    numberOfRecipients: recipients.length,
    getRecipient: (i: number) =>
      ({ smtpAddress: recipients[i]![0], recipientType: recipients[i]![1] }) as unknown as PSTRecipient,
  });
const withAttachments = (attachments: object[], subject = "Angebot") =>
  sent({
    subject,
    numberOfAttachments: attachments.length,
    getAttachment: (i: number) => attachments[i] as PSTAttachment,
  });
const headOf = (eml: Uint8Array) => Buffer.from(eml).toString().split("\r\n\r\n")[0]!.split("\r\n");

describe("Mail aus den Feldern einer Outlook-Datei", () => {
  it("trennt An, Kopie und Blindkopie", async () => {
    // Zahlen nach MS-OXCMSG 2.2.3.1.2; 0x10000000 markiert einen Empfänger, der die Mail noch einmal bekam
    const eml = emlFromPst(
      withRecipients([
        ["an@example.org", 1],
        ["kopie@example.org", 2],
        ["blind@example.org", 3],
        ["zweite@example.org", 1],
        ["nochmal@example.org", 0x10000003],
      ]),
    );
    expect(headOf(eml).filter((l) => /^(To|Cc|Bcc):/.test(l))).toEqual([
      "To: an@example.org, zweite@example.org",
      "Cc: kopie@example.org",
      "Bcc: blind@example.org, nochmal@example.org",
    ]);
    const mail = await parseEml(eml);
    expect(JSON.stringify([mail.to, mail.cc, mail.text])).not.toMatch(/blind@|nochmal@/);
    // Damit gilt für sie dieselbe Regel wie für jede Mail mit Blindkopien
    expect(await hidesBcc(eml, [], true)).toBe(true);
    expect(await hidesBcc(eml, ["anna@example.org"], true)).toBe(false);
  });

  it("hält eine Mail ohne Blindkopien nicht zurück", async () => {
    const eml = emlFromPst(
      withRecipients([
        ["an@example.org", 1],
        ["kopie@example.org", 2],
      ]),
    );
    expect(await hidesBcc(eml, [], true)).toBe(false);
  });

  it("nimmt eine angehängte Nachricht als .eml mit, samt ihren Anhängen", async () => {
    const inner = withAttachments(
      [{ fileInputStream: null, embeddedPSTMessage: sent({ subject: "Ganz innen" }) }],
      "Innen",
    );
    const missing = vi.fn();
    const mail = await parseEml(
      emlFromPst(withAttachments([{ fileInputStream: null, embeddedPSTMessage: inner }]), missing),
    );
    expect(mail.attachments.map((a) => a.fileName)).toEqual(["Innen.eml"]);
    const attached = await parseEml(mail.attachments[0]!.bytes);
    expect(attached.subject).toBe("Innen");
    expect(attached.attachments.map((a) => a.fileName)).toEqual(["Ganz innen.eml"]);
    expect(missing).not.toHaveBeenCalled();
  });

  it("zählt Anhänge, die sich nicht übernehmen lassen, und endet bei einer Nachricht, die sich selbst enthält", async () => {
    const missing = vi.fn();
    const broken = {
      fileInputStream: null,
      get embeddedPSTMessage() {
        throw new Error("beschädigt");
      },
    };
    const eml = emlFromPst(withAttachments([{ fileInputStream: null, embeddedPSTMessage: null }, broken]), missing);
    expect((await parseEml(eml)).text.trim()).toBe("Text");
    expect(missing).toHaveBeenCalledTimes(2);
    missing.mockClear();
    const loop = { fileInputStream: null, embeddedPSTMessage: null as PSTMessage | null };
    loop.embeddedPSTMessage = withAttachments([loop]);
    emlFromPst(loop.embeddedPSTMessage, missing);
    expect(missing).toHaveBeenCalledTimes(1);
  });
});

describe.skipIf(!existsSync(EXAMPLES))("Einträge einer Outlook-Datei", { timeout: 60_000 }, () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  const bytes = (name: string) => new Uint8Array(readFileSync(new URL(name, EXAMPLES)));
  const total = 71;
  /** Liest die Beispieldatei, als hätte ihre erste Mail diese Art */
  const readAs = (kind: string) => {
    vi.spyOn(PSTMessage.prototype, "messageClass", "get").mockImplementationOnce(() => kind);
    const missing = vi.fn();
    return { mails: [...readPstMessages(bytes("enron.pst"), missing)].length, missing: missing.mock.calls.length };
  };

  it.each([
    "IPM.Note",
    "IPM.NOTE",
    "ipm.note.smime",
    "REPORT.IPM.Note.NDR",
    "IPM.Schedule.Meeting.Request",
    "IPM.Post",
  ])("übernimmt %s als Mail", (kind) => {
    expect(readAs(kind)).toEqual({ mails: total, missing: 0 });
  });
  it.each(["IPM.Appointment", "IPM.Contact", "IPM.Task", "IPM.StickyNote"])(
    "lässt %s weg, ohne es zu zählen",
    (kind) => {
      expect(readAs(kind)).toEqual({ mails: total - 1, missing: 0 });
    },
  );
  it.each(["IPM.Eigenes", ""])("zählt, was es nicht kennt (%j)", (kind) => {
    expect(readAs(kind)).toEqual({ mails: total - 1, missing: 1 });
  });

  it("übernimmt die Besprechungsanfragen und Antworten einer echten OST", async () => {
    const name = "pstextractortest@outlook.com.ost";
    const pst = new PSTFile(Buffer.from(bytes(name)));
    const all = (f: PSTFolder): PSTFolder[] => [f, ...(f.hasSubfolders ? f.getSubFolders().flatMap(all) : [])];
    const subjects = all(pst.getRootFolder()).flatMap((folder) => {
      const items = Array.from({ length: folder.contentCount }, () => folder.getNextChild() as PSTMessage | null);
      return items.filter((m) => m?.messageClass.startsWith("IPM.Schedule.")).map((m) => m!.subject);
    });
    pst.close();
    expect(subjects.length).toBeGreaterThan(0);
    const read = await Promise.all([...readPstMessages(bytes(name))].map((m) => parseEml(m)));
    expect(read.map((m) => m.subject)).toEqual(expect.arrayContaining(subjects));
  });
});
