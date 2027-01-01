import { createApiToken, hashApiToken } from "@speicherstadt/auth-security/api-token";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { ApiToken } from "../../shared/api/access.ts";
import { withActor } from "../db/actor.ts";
import type { Database } from "../db/client.ts";
import { apiTokens } from "../db/schema.ts";

/** Vorsilbe, an der Belegt und Werkzeuge zur Geheimnissuche ein Token erkennen */
export const API_TOKEN_PREFIX = "belegt_";

export const ApiTokenInput = z.object({
  name: z.string().trim().min(1).max(200),
  recht: z.enum(["lesen", "schreiben"]),
});
export type TokenPermission = z.infer<typeof ApiTokenInput>["recht"];

export type PublicApiToken = ApiToken;
const withoutTokenHash = ({ tokenHash: _, ...t }: typeof apiTokens.$inferSelect): PublicApiToken => t;

/** Legt ein Token an; den Klartext gibt es nur in dieser Antwort */
export async function createToken(db: Database, input: z.infer<typeof ApiTokenInput>, actor: string) {
  const { token, hash } = createApiToken(API_TOKEN_PREFIX);
  const [created] = await withActor(db, actor, (tx) =>
    tx
      .insert(apiTokens)
      .values({ ...input, tokenHash: hash })
      .returning(),
  );
  return { token: withoutTokenHash(created!), klartext: token };
}

/** Das gültige Token zu einem Klartext oder null */
export async function findToken(db: Database, plaintext: string): Promise<PublicApiToken | null> {
  if (!plaintext.startsWith(API_TOKEN_PREFIX)) return null;
  const [t] = await db
    .select()
    .from(apiTokens)
    .where(and(eq(apiTokens.tokenHash, hashApiToken(plaintext)), isNull(apiTokens.widerrufenAm)));
  return t ? withoutTokenHash(t) : null;
}

export async function revokeToken(db: Database, id: string, actor: string): Promise<boolean> {
  const rows = await withActor(db, actor, (tx) =>
    tx
      .update(apiTokens)
      .set({ widerrufenAm: sql`now()` })
      .where(and(eq(apiTokens.id, id), isNull(apiTokens.widerrufenAm)))
      .returning({ id: apiTokens.id }),
  );
  return rows.length > 0;
}

export async function listTokens(db: Database): Promise<PublicApiToken[]> {
  return (await db.select().from(apiTokens).orderBy(desc(apiTokens.erstelltAm))).map(withoutTokenHash);
}

const READ_ROUTES = [
  /^\/api\/ich$/,
  /^\/api\/dokumente$/,
  /^\/api\/dokumente\/[^/]+(\/(datei|ansicht|archivfassung|inhalt|mail|enthaltene-mail|verlauf|vorschaubild|ableitungen|aehnliche|notizen))?$/,
  /^\/api\/(tags|dokumenttypen|korrespondenten|felder)$/,
  /^\/api\/fristen\/vorschau$/,
];
const WRITE_ROUTES = [
  /^\/api\/dokumente$/,
  /^\/api\/mails$/,
  /^\/api\/dokumente\/[^/]+\/(einordnung|ordnung|notizen)$/,
  /^\/api\/dokumente\/sammeln$/,
];

/** Lesen per POST, weil die Liste der Message-IDs nicht in eine Adresse passt */
const LOOKUP_ROUTE = /^\/api\/mails\/vorhanden$/;

/**
 * Was ein Token darf: lesen nur GET auf Dokumente und die Frage nach vorhandenen Mails, schreiben zusätzlich Aufnehmen
 * und Einordnen
 */
export function tokenMayAccess(permission: TokenPermission, method: string, path: string): boolean {
  // MCP: jedes Token; welche Werkzeuge es aufrufen darf, entscheidet server/mcp/protokoll.ts nach dem Recht
  if (path === "/api/mcp") return true;
  if (method === "GET" || method === "HEAD") return READ_ROUTES.some((r) => r.test(path));
  if (method === "POST" && LOOKUP_ROUTE.test(path)) return true;
  return permission === "schreiben" && method === "POST" && WRITE_ROUTES.some((r) => r.test(path));
}
