import { asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { RetentionTemplate } from "../../shared/api/operations.ts";
import { mitAkteur } from "../db/akteur.ts";
import type { Datenbank } from "../db/client.ts";
import { retentionTemplatesTable } from "../db/schema.ts";

/*
 * Eigene Fristvorlagen (docs/fristen.md#eigene-vorlagen): Name und Dauer in Monaten, etwa „Garantie, 24 Monate“. Sie
 * helfen nur beim Einordnen als „freiwillig mit Frist“; die gesetzlichen Fristen der übrigen Arten bleiben, wie sie sind.
 * Jede Änderung steht im Audit-Log.
 */

export const RetentionTemplateInput = z.object({
  name: z.string().trim().min(1).max(100),
  monate: z.number().int().min(1).max(1200),
});

const columns = {
  id: retentionTemplatesTable.id,
  name: retentionTemplatesTable.name,
  monate: retentionTemplatesTable.monate,
};

export const listRetentionTemplates = (db: Datenbank): Promise<RetentionTemplate[]> =>
  db
    .select(columns)
    .from(retentionTemplatesTable)
    .orderBy(asc(sql`lower(${retentionTemplatesTable.name})`));

export async function createRetentionTemplate(
  db: Datenbank,
  input: z.infer<typeof RetentionTemplateInput>,
  actor: string,
): Promise<RetentionTemplate> {
  const [created] = await mitAkteur(db, actor, (tx) =>
    tx.insert(retentionTemplatesTable).values(input).returning(columns),
  );
  return created!;
}

/** Löscht eine Vorlage; false, wenn es sie nicht gibt. Schon eingeordnete Dokumente behalten ihr Fristende */
export async function deleteRetentionTemplate(db: Datenbank, id: string, actor: string): Promise<boolean> {
  const deleted = await mitAkteur(db, actor, (tx) =>
    tx
      .delete(retentionTemplatesTable)
      .where(eq(retentionTemplatesTable.id, id))
      .returning({ id: retentionTemplatesTable.id }),
  );
  return deleted.length > 0;
}
