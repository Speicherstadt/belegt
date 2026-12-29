import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import type { ListedRule, Rule as RuleRow } from "../../shared/api/operations.ts";
import type { ResolvedSuggestion } from "../../shared/api/organization.ts";
import { RETENTION_KINDS } from "../../shared/retention.ts";
import { type Rule, type Suggestion, suggest } from "../../shared/rules.ts";
import { withActor } from "../db/actor.ts";
import type { Database } from "../db/client.ts";
import { mailRulesTable } from "../db/schema.ts";
import { loadDocument } from "../documents/documents.ts";
import {
  OrganizationSuggestionInput,
  resolveOrganizationSuggestion,
  validateOrganizationSuggestion,
} from "../organization/suggestions.ts";
import { loadDocumentMail } from "./mail-import.ts";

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
    dann: z.enum(RETENTION_KINDS).nullable().default(null),
    reihenfolge: z.number().int().min(0).max(10_000).default(0),
    /** Zusätzlich vorgeschlagen: Tags, Dokumenttyp und Feldwerte */
    ordnung: OrganizationSuggestionInput.optional(),
  })
  .refine((r) => r.dann !== null || !isEmptyOrganization(r.ordnung), {
    message:
      "Eine Regel ohne Art schlägt mindestens einen Tag, einen Dokumenttyp, einen Korrespondenten oder einen Feldwert vor",
  });

const isEmptyOrganization = (o: OrganizationSuggestionInput | null | undefined) =>
  !o || (!o.tags.length && !o.dokumenttyp && !o.korrespondent && !o.felder.length);

export async function listMailRules(db: Database): Promise<RuleRow[]> {
  return db.select().from(mailRulesTable).orderBy(asc(mailRulesTable.reihenfolge), asc(mailRulesTable.erstelltAm));
}

/** Legt eine Regel an; Tags, Dokumenttyp und Felder im Vorschlag muss es geben, Werte passen zu ihrem Feld */
export async function createMailRule(db: Database, input: z.infer<typeof MailRuleInput>, actor: string) {
  const organization = input.ordnung ? await validateOrganizationSuggestion(db, input.ordnung) : null;
  const empty = isEmptyOrganization(organization);
  const [created] = await withActor(db, actor, (tx) =>
    tx
      .insert(mailRulesTable)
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
export async function listMailRulesWithOrganization(db: Database): Promise<ListedRule[]> {
  const rules = await listMailRules(db);
  return Promise.all(rules.map(async (r) => ({ ...r, ordnung: await resolveOrganizationSuggestion(db, r.ordnung) })));
}

export async function setMailRuleActive(db: Database, id: string, active: boolean, actor: string) {
  const [r] = await withActor(db, actor, (tx) =>
    tx.update(mailRulesTable).set({ aktiv: active }).where(eq(mailRulesTable.id, id)).returning(),
  );
  return r ?? null;
}

/**
 * Vorschlag für ein Dokument: Merkmale aus seiner Mail (bei einem Anhang aus der Mail, aus der er stammt); dazu, was
 * die Regel an Tags, Dokumenttyp und Feldwerten vorschlägt
 */
export async function suggestMailRule(
  db: Database,
  documentId: string,
): Promise<(Suggestion & { ordnung: ResolvedSuggestion | null }) | null> {
  const document = await loadDocument(db, documentId);
  if (!document) return null;
  const mail = await loadDocumentMail(db, documentId);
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
  const organization = await resolveOrganizationSuggestion(db, rows.find((r) => r.id === v.regel.id)?.ordnung);
  // Eine Regel ohne Art, deren Tags, Typ und Felder inzwischen gelöscht sind, hat nichts mehr vorzuschlagen
  return v.art === null && !organization ? null : { ...v, ordnung: organization };
}
