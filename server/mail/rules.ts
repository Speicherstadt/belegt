import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import type { ListedRule, Rule as RuleRow } from "../../shared/api/operations.ts";
import { type Rule, type Suggestion, suggest } from "../../shared/rules.ts";
import { mitAkteur } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { regeln } from "../db/schema.ts";
import { laden } from "../dokumente/dokumente.ts";
import { ARTEN } from "../einordnung/einordnung.ts";
import {
  type AufgeloesterVorschlag,
  OrdnungsVorschlag,
  vorschlagAufloesen,
  vorschlagPruefen,
} from "../ordnung/vorschlag.ts";
import { mailZuDokument } from "./import.ts";

const MailRuleConditionInput = z
  .object({
    absender: z.string().trim().min(1).max(320).optional(),
    domain: z.string().trim().min(1).max(253).optional(),
    betreffEnthaelt: z.string().trim().min(1).max(200).optional(),
    anhangTyp: z.string().trim().min(1).max(100).optional(),
  })
  .refine((b) => Object.values(b).some(Boolean), { message: "Mindestens eine Bedingung" });

export const MailRuleInput = z
  .object({
    name: z.string().trim().min(1).max(200),
    wenn: MailRuleConditionInput,
    /** null: die Regel schlägt nur Tags, Dokumenttyp oder Feldwerte vor, die Einordnung bleibt offen */
    dann: z.enum(ARTEN).nullable().default(null),
    reihenfolge: z.number().int().min(0).max(10_000).default(0),
    /** Zusätzlich vorgeschlagen: Tags, Dokumenttyp und Feldwerte */
    ordnung: OrdnungsVorschlag.optional(),
  })
  .refine((r) => r.dann !== null || !isEmptyOrganization(r.ordnung), {
    message:
      "Eine Regel ohne Art schlägt mindestens einen Tag, einen Dokumenttyp, einen Korrespondenten oder einen Feldwert vor",
  });

const isEmptyOrganization = (o: OrdnungsVorschlag | null | undefined) =>
  !o || (!o.tags.length && !o.dokumenttyp && !o.korrespondent && !o.felder.length);

export async function listMailRules(db: Datenbank): Promise<RuleRow[]> {
  return db.select().from(regeln).orderBy(asc(regeln.reihenfolge), asc(regeln.erstelltAm));
}

/** Legt eine Regel an; Tags, Dokumenttyp und Felder im Vorschlag muss es geben, Werte passen zu ihrem Feld */
export async function createMailRule(db: Datenbank, input: z.infer<typeof MailRuleInput>, actor: string) {
  const organization = input.ordnung ? await vorschlagPruefen(db, input.ordnung) : null;
  const empty = isEmptyOrganization(organization);
  const [created] = await mitAkteur(db, actor, (tx) =>
    tx
      .insert(regeln)
      .values({
        name: input.name,
        bedingung: input.wenn,
        art: input.dann,
        reihenfolge: input.reihenfolge,
        ordnung: empty ? null : organization,
      })
      .returning(),
  );
  return created!;
}

/** Regeln mit aufgelöstem Vorschlag für Tags, Dokumenttyp und Felder (Namen statt IDs) */
export async function listMailRulesWithOrganization(db: Datenbank): Promise<ListedRule[]> {
  const rules = await listMailRules(db);
  return Promise.all(rules.map(async (r) => ({ ...r, ordnung: await vorschlagAufloesen(db, r.ordnung) })));
}

export async function setMailRuleActive(db: Datenbank, id: string, active: boolean, actor: string) {
  const [r] = await mitAkteur(db, actor, (tx) =>
    tx.update(regeln).set({ aktiv: active }).where(eq(regeln.id, id)).returning(),
  );
  return r ?? null;
}

/**
 * Vorschlag für ein Dokument: Merkmale aus seiner Mail (bei einem Anhang aus der Mail, aus der er stammt); dazu, was
 * die Regel an Tags, Dokumenttyp und Feldwerten vorschlägt
 */
export async function suggestMailRule(
  db: Datenbank,
  documentId: string,
): Promise<(Suggestion & { ordnung: AufgeloesterVorschlag | null }) | null> {
  const document = await laden(db, documentId);
  if (!document) return null;
  const mail = await mailZuDokument(db, documentId);
  const rows = (await listMailRules(db)).filter((r) => r.aktiv);
  const activeRules: Rule[] = rows.map((r) => ({
    id: r.id,
    name: r.name,
    wenn: r.bedingung as Rule["wenn"],
    dann: r.art as Rule["dann"],
  }));
  const v = suggest(activeRules, {
    absender: mail?.von ?? null,
    betreff: mail?.betreff ?? document.dateiname ?? "",
    anhangTypen: mail ? mail.anhaenge.map((a) => a.mimeType) : [document.mimeType],
  });
  if (!v) return null;
  const organization = await vorschlagAufloesen(db, rows.find((r) => r.id === v.regel.id)?.ordnung);
  // Eine Regel ohne Art, deren Tags, Typ und Felder inzwischen gelöscht sind, hat nichts mehr vorzuschlagen
  return v.art === null && !organization ? null : { ...v, ordnung: organization };
}
