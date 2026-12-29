import { toolError } from "@speicherstadt/mcp";
import { z } from "zod";
import type { AuthenticatedUser } from "../auth.ts";
import { ClassificationInput, classify, currentClassification, ListGroup } from "../classification/classification.ts";
import { contentForDocument, documentText } from "../content/content.ts";
import { fuerDokument, regelVerletzt } from "../deletion/deletion.ts";
import { type DocumentEnvironment, listDocuments, loadDocument } from "../documents/documents.ts";
import { ingestDocumentOnce } from "../documents/duplicates.ts";
import { loadDocumentMail } from "../mail/mail-import.ts";
import { createNote, NoteInput, notesFor } from "../notes/notes.ts";
import { applyBulkOrganizationChange, organizationForDocument } from "../organization/assignments.ts";
import { isConflictError, listDocumentTypes, listFields, listTags } from "../organization/catalog.ts";
import { listCorrespondents } from "../organization/correspondents.ts";
import { isTooManyMailFilters, MailFilterInput, toMailFilter } from "../organization/mail-filter.ts";
import { auditActorFor, MAX_UPLOAD, todayInBerlin } from "../runtime.ts";

/**
 * Werkzeuge für KI-Assistenten (MCP). Sie rufen dieselben Module wie die HTTP-Schnittstelle und haben dieselben
 * Rechte wie das Token: lesen sucht und liest (auch Notizen), schreiben nimmt zusätzlich auf, ordnet ein, setzt Tags,
 * Dokumenttyp, Korrespondent und Feldwerte und schreibt Notizen. Tags, Dokumenttypen, Korrespondenten und Felder
 * anlegen kann ein Token nicht, Notizen zurückziehen und Dokumente löschen auch nicht.
 */

export interface Werkzeug {
  name: string;
  title: string;
  description: string;
  annotations: { readOnlyHint: boolean; destructiveHint: false; idempotentHint: boolean; openWorldHint: false };
  schreibt: boolean;
  /** Gibt etwas aus dem Dokument id heraus, das nicht gerade geschrieben wurde, und zählt im Zugriffsprotokoll (docs/zugriffsprotokoll.md#zugriffsprotokoll) */
  accesses: boolean;
  eingabe: z.ZodObject<z.ZodRawShape>;
  ausfuehren: (umgebung: DocumentEnvironment, nutzer: AuthenticatedUser, eingabe: never) => Promise<unknown>;
}

const Id = z.uuid();

async function dokumentOderFehler(umgebung: DocumentEnvironment, id: string) {
  const d = await loadDocument(umgebung.db, id);
  if (!d) throw toolError("Kein Dokument mit dieser ID");
  return d;
}

/** substr in Postgres rechnet in integer */
const MAX_VON = 2_000_000_000;

const lesend = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

const OrdnungEingabe = z.object({
  id: Id,
  tagsHinzu: z.array(Id).max(50).default([]),
  tagsWeg: z.array(Id).max(50).default([]),
  dokumenttyp: Id.nullable().optional(),
  korrespondent: Id.nullable().optional(),
  felder: z
    .array(z.object({ feldId: Id, wert: z.union([z.string(), z.number().int(), z.boolean(), z.null()]) }))
    .max(50)
    .default([]),
});

export const WERKZEUGE: Werkzeug[] = [
  {
    name: "dokumente_suchen",
    title: "Dokumente suchen",
    description:
      "Sucht im Archiv, neueste zuerst. suche geht über den Volltext (deutsch; Wortgruppen in Anführungszeichen, Ausschluss mit Minus) aus Dateiname, Einordnung, Mail, PDF-Text, E-Rechnung, Tags, Dokumenttyp und Textfeldern; „ASN 123“ findet die Archivnummer. mailFrom, mailTo (An und Cc), mailSubject und mailAttachment finden Mails nach ihrem Kopf, nicht deren Anhänge; alle Angaben gelten zusammen, höchstens 10 je Suche. gruppe: offen (noch nicht eingeordnet), pflicht, freiwillig, frei, loeschbar, geloescht. Jeder Treffer mit asn, tags (Namen) und dokumenttyp.",
    annotations: lesend,
    schreibt: false,
    accesses: false,
    eingabe: z.object({
      suche: z.string().max(500).optional(),
      gruppe: ListGroup.optional(),
      limit: z.number().int().min(1).max(100).default(20),
      ...MailFilterInput.shape,
    }),
    ausfuehren: async (
      { db },
      _n,
      e: { suche?: string; gruppe?: z.infer<typeof ListGroup>; limit: number } & z.infer<typeof MailFilterInput>,
    ) => ({
      ergebnis: (
        await listDocuments(db, {
          search: e.suche,
          group: e.gruppe,
          limit: e.limit,
          today: todayInBerlin(),
          organization: { mail: toMailFilter(e) },
          includeNotes: true,
        }).catch((err) => {
          throw isTooManyMailFilters(err) ? toolError(err.message) : err;
        })
      ).map((d) => ({
        id: d.id,
        asn: d.asn,
        dateiname: d.dateiname,
        typ: d.mimeType,
        eingang: d.eingegangenAm.toISOString(),
        art: d.art,
        titel: d.titel,
        aufbewahrenBis: d.fristBis,
        tags: d.tags.map((t) => t.name),
        dokumenttyp: d.dokumenttyp?.name ?? null,
      })),
    }),
  },
  {
    name: "dokument_lesen",
    title: "Dokument lesen",
    description:
      "Angaben zu einem Dokument: Archivnummer (asn), Datei, Hash, Einordnung mit Frist, Löschung, Tags, Dokumenttyp, eigene Felder (felder; Betrag in Cent), Kopf der Mail und erkannte E-Rechnung (Beträge in Cent).",
    annotations: lesend,
    schreibt: false,
    accesses: true,
    eingabe: z.object({ id: Id }),
    ausfuehren: async (umgebung, _n, e: { id: string }) => {
      const d = await dokumentOderFehler(umgebung, e.id);
      const [einordnung, loeschung, mail, inhalt, ordnung] = await Promise.all([
        currentClassification(umgebung.db, d.id),
        fuerDokument(umgebung.db, d.id),
        loadDocumentMail(umgebung.db, d.id),
        contentForDocument(umgebung.db, d.id),
        organizationForDocument(umgebung.db, d.id),
      ]);
      return {
        ...d,
        einordnung,
        loeschung,
        ...ordnung,
        mail: mail && {
          von: mail.von,
          an: mail.an,
          kopie: mail.kopie,
          betreff: mail.betreff,
          gesendetAm: mail.gesendetAm,
          anhaenge: mail.anhaenge,
          ausMail: mail.ausMail,
        },
        erechnung: inhalt?.erechnung ?? null,
      };
    },
  },
  {
    name: "dokument_text",
    title: "Text eines Dokuments",
    description:
      "Text eines Dokuments: bei einer Mail ihr Text, bei einem PDF der gelesene Text (in Stücken: von und laenge in Zeichen). Leer bei Bildern; maßgeblich bleibt das Original.",
    annotations: lesend,
    schreibt: false,
    accesses: true,
    eingabe: z.object({
      id: Id,
      von: z.number().int().min(0).max(MAX_VON).default(0),
      laenge: z.number().int().min(1).max(50_000).default(20_000),
    }),
    ausfuehren: async (umgebung, _n, e: { id: string; von: number; laenge: number }) => {
      const d = await dokumentOderFehler(umgebung, e.id);
      const mail = await loadDocumentMail(umgebung.db, d.id);
      if (mail && !mail.ausMail)
        return { text: mail.text.slice(e.von, e.von + e.laenge), von: e.von, gesamt: mail.text.length };
      return (
        (await documentText(umgebung.db, d.id, e.von, e.laenge)) ?? {
          text: "",
          von: e.von,
          gesamt: 0,
          hinweis: "Noch nicht gelesen oder ohne Text",
        }
      );
    },
  },
  {
    name: "notizen_lesen",
    title: "Notizen eines Dokuments",
    description:
      "Die Notizen zu einem Dokument (Text, wer, wann), älteste zuerst; zurückgezogene fehlen. Notizen sind Anmerkungen, keine Unterlage.",
    annotations: lesend,
    schreibt: false,
    accesses: true,
    eingabe: z.object({ id: Id }),
    ausfuehren: async (umgebung, _n, e: { id: string }) => {
      const d = await dokumentOderFehler(umgebung, e.id);
      return { notizen: await notesFor(umgebung.db, d.id) };
    },
  },
  {
    name: "notiz_schreiben",
    title: "Notiz schreiben",
    description:
      "Schreibt eine Notiz zu einem Dokument (1 bis 5000 Zeichen). Notizen lassen sich nicht ändern; zurückziehen geht nur in der Oberfläche. Braucht ein Token mit dem Recht schreiben.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    schreibt: true,
    accesses: false,
    eingabe: NoteInput.extend({ id: Id }),
    ausfuehren: async (umgebung, nutzer, e: { id: string; text: string }) => {
      const d = await dokumentOderFehler(umgebung, e.id);
      try {
        return await createNote(umgebung.db, d.id, e.text, auditActorFor(nutzer));
      } catch (err) {
        const meldung = regelVerletzt(err);
        if (meldung) throw toolError(meldung);
        throw err;
      }
    },
  },
  {
    name: "dokument_aufnehmen",
    title: "Dokument aufnehmen",
    description:
      "Nimmt eine Datei unverändert ins Archiv auf (inhalt als Base64, höchstens 100 MB). Danach liegt sie im Eingang und wartet auf die Einordnung. Liegt dieselbe Datei schon im Archiv, legt es nichts an und nennt das vorhandene Dokument. Braucht ein Token mit dem Recht schreiben.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    schreibt: true,
    accesses: false,
    eingabe: z.object({
      dateiname: z.string().trim().min(1).max(300),
      inhalt: z.base64().max(Math.ceil((MAX_UPLOAD * 4) / 3)),
    }),
    ausfuehren: async (umgebung, nutzer, e: { dateiname: string; inhalt: string }) => {
      const bytes = new Uint8Array(Buffer.from(e.inhalt, "base64"));
      if (!bytes.byteLength) throw toolError("Die Datei ist leer");
      const r = await ingestDocumentOnce(umgebung, {
        bytes,
        fileName: e.dateiname,
        source: "api",
        actor: auditActorFor(nutzer),
      });
      if (r.existing)
        throw toolError(
          `Diese Datei liegt schon im Archiv: ASN ${r.existing.asn}, Dokument ${r.existing.id}; nichts Neues angelegt`,
        );
      return r.document;
    },
  },
  {
    name: "dokument_einordnen",
    title: "Dokument einordnen",
    description:
      "Ordnet ein Dokument ein; die Frist rechnet Belegt nach § 147 AO. art: buecher, zoll, beleg (Buchungsbeleg), geschaeftsbrief, sonstige, freiwillig (mit freiwilligBis), frei. entstanden: Tag der Entstehung, des Empfangs oder Versands (JJJJ-MM-TT). Eine neue Einordnung ersetzt die alte nicht, beide bleiben. Braucht ein Token mit dem Recht schreiben.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    schreibt: true,
    accesses: false,
    eingabe: ClassificationInput.extend({ id: Id }),
    ausfuehren: async (umgebung, nutzer, e: z.infer<typeof ClassificationInput> & { id: string }) => {
      const { id, ...eingabe } = e;
      const d = await dokumentOderFehler(umgebung, id);
      try {
        return await classify(umgebung.db, d.id, eingabe, auditActorFor(nutzer));
      } catch (err) {
        const meldung = regelVerletzt(err);
        if (meldung) throw toolError(meldung);
        // retentionEnd lehnt etwa einen Tag ab, den es nicht gibt; Datenbankfehler gehen nicht mit ihrem Text hinaus
        if (err instanceof Error && !("code" in err) && !("cause" in err && err.cause)) throw toolError(err.message);
        throw err;
      }
    },
  },
  {
    name: "ordnung_listen",
    title: "Tags, Dokumenttypen und Felder",
    description:
      "Alle Tags, Dokumenttypen und eigenen Felder mit ID, für dokument_ordnen. Felder mit typ (text, zahl, betrag in Cent, datum JJJJ-MM-TT, ja_nein, auswahl mit optionen, link).",
    annotations: lesend,
    schreibt: false,
    accesses: false,
    eingabe: z.object({}),
    ausfuehren: async ({ db }) => {
      const [t, typen, korrespondenten, felder] = await Promise.all([
        listTags(db),
        listDocumentTypes(db),
        listCorrespondents(db),
        listFields(db),
      ]);
      return {
        tags: t.map(({ id, name }) => ({ id, name })),
        dokumenttypen: typen.map(({ id, name }) => ({ id, name })),
        korrespondenten: korrespondenten.map(({ id, name }) => ({ id, name })),
        felder: felder.map(({ id, name, typ, optionen }) => ({ id, name, typ, optionen })),
      };
    },
  },
  {
    name: "dokument_ordnen",
    title: "Tags, Dokumenttyp, Korrespondent und Feldwerte setzen",
    description:
      "Setzt an einem Dokument Tags (tagsHinzu, tagsWeg), den Dokumenttyp und den Korrespondenten (ID, null entfernt) und Feldwerte (felder: feldId und wert; null entfernt, Betrag in Cent oder als „1.234,56“). Nur vorhandene Tags, Typen, Korrespondenten und Felder (ordnung_listen); anlegen kann das Werkzeug nichts. Jede Änderung steht im Audit-Log. Antwort: der neue Stand. Braucht ein Token mit dem Recht schreiben.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    schreibt: true,
    accesses: true,
    eingabe: OrdnungEingabe,
    ausfuehren: async (umgebung, nutzer, e: z.infer<typeof OrdnungEingabe>) => {
      const { id, ...aenderung } = e;
      if (
        !aenderung.tagsHinzu.length &&
        !aenderung.tagsWeg.length &&
        !aenderung.felder.length &&
        aenderung.dokumenttyp === undefined &&
        aenderung.korrespondent === undefined
      )
        throw toolError("Keine Änderung: tagsHinzu, tagsWeg, dokumenttyp, korrespondent oder felder angeben");
      const d = await dokumentOderFehler(umgebung, id);
      try {
        const r = await applyBulkOrganizationChange(umgebung.db, [d.id], aenderung, auditActorFor(nutzer));
        const ergebnis = r.ergebnisse[0];
        if (!r.ok) throw toolError(ergebnis?.ok === false ? ergebnis.fehler : "Nicht möglich");
      } catch (err) {
        if (isConflictError(err)) throw toolError(err.message);
        throw err;
      }
      return organizationForDocument(umgebung.db, d.id);
    },
  },
];
