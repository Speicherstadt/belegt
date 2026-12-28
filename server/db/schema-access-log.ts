import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  check,
  index,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { ACCESS_KINDS } from "../../shared/access-log.ts";
import { user } from "./auth-schema.ts";
import { apiTokens, documentsTable } from "./schema.ts";
import { forwardingsTable } from "./schema-forwarding.ts";

/*
 * Zugriffsprotokoll (docs/zugriffsprotokoll.md#zugriffsprotokoll): wer welches Dokument geöffnet oder heruntergeladen hat, nur
 * wenn der Inhaber es einschaltet (server/access-log/).
 */

/** Ob protokolliert wird und wie lange; genau eine Zeile, im Audit-Log. Die App löscht sie nie (server/db/permissions.ts) */
export const accessLogSettings = pgTable(
  "zugriffsprotokoll_einstellungen",
  {
    id: smallint("id").primaryKey().default(1),
    an: boolean("an").notNull().default(false),
    /** Aufbewahrung in Tagen; Älteres zeigt Belegt nicht mehr, und der Worker löscht es */
    tage: smallint("tage").notNull().default(30),
    geaendertAm: timestamp("geaendert_am", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("zugriffsprotokoll_einstellungen_eine_zeile", sql`${t.id} = 1`),
    check("zugriffsprotokoll_einstellungen_tage", sql`${t.tage} between 1 and 3650`),
  ],
);

/**
 * Ein Zugriff. Weder versiegelt noch im Audit-Log, das nichts vergisst: Die Einträge sind personenbezogen und werden
 * nach der Frist gelöscht. Hier stehen nur Verweise, keine Namen, Adressen, IP-Adressen oder Suchbegriffe. Ändern lässt
 * sich ein Eintrag nicht (Trigger).
 */
export const accesses = pgTable(
  "zugriffe",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    zeit: timestamp("zeit", { withTimezone: true }).notNull().defaultNow(),
    art: text("art", { enum: ACCESS_KINDS }).notNull(),
    dokumentId: uuid("dokument_id")
      .notNull()
      .references(() => documentsTable.id, { onDelete: "cascade" }),
    /** Wer: genau eins von Person, API-Token und Weitergabe durch einen Workflow */
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    tokenId: uuid("token_id").references(() => apiTokens.id, { onDelete: "cascade" }),
    /** Je Weitergabe ein Eintrag, auch wenn der Worker es mehrmals versucht */
    weitergabeId: uuid("weitergabe_id").references(() => forwardingsTable.id, { onDelete: "cascade" }),
  },
  (t) => [
    index("zugriffe_dokument").on(t.dokumentId, t.zeit),
    index("zugriffe_zeit").on(t.zeit),
    unique("zugriffe_weitergabe").on(t.weitergabeId),
    check("zugriffe_wer", sql`num_nonnulls(${t.userId}, ${t.tokenId}, ${t.weitergabeId}) = 1`),
    check("zugriffe_art_workflow", sql`(${t.art} = 'workflow') = (${t.weitergabeId} is not null)`),
  ],
);
