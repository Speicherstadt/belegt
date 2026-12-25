import { McpServer } from "@modelcontextprotocol/server";
import { createMcpEndpoint, runTool, toolError } from "@speicherstadt/mcp";
import { accessorOf, CHANGE_SAVED, NOT_LOGGED, recordAccesses } from "../access-log/access-log.ts";
import type { Angemeldet } from "../auth.ts";
import type { Umgebung } from "../dokumente/dokumente.ts";
import { MAX_UPLOAD, VERSION } from "../runtime.ts";
import { WERKZEUGE } from "./werkzeuge.ts";

/**
 * Model Context Protocol über Streamable HTTP, zustandslos: jede Anfrage ist ein JSON-RPC-Aufruf per POST, die
 * Antwort kommt als JSON, ohne Sitzung und ohne Server-Sent Events (@speicherstadt/mcp auf dem offiziellen SDK v2).
 */

const ANWEISUNGEN =
  "Belegt ist ein Dokumentenarchiv mit GoBD-Modus. Originale sind unveränderbar; Löschen ist über diese Schnittstelle nicht möglich. Suche mit dokumente_suchen, lies mit dokument_lesen und dokument_text. Beträge sind in Cent.";

/** Base64 macht Dateien um ein Drittel größer */
const MAX_MCP_BODY = Math.ceil((MAX_UPLOAD * 4) / 3) + 1024 * 1024;

/** Die erlaubten Werkzeuge: ein lesendes Token sieht die schreibenden nicht */
const erlaubt = (nutzer: Angemeldet) =>
  WERKZEUGE.filter(
    (w) => !w.schreibt || (nutzer.token ? nutzer.token.recht === "schreiben" : nutzer.role === "inhaber"),
  );

/** Baut den MCP-Endpunkt für eine Belegt-Instanz; erlaubter Origin kommt fest aus BETTER_AUTH_URL */
export function mcpEndpunkt(umgebung: Umgebung, erlaubteHerkunft: string) {
  const endpunkt = createMcpEndpoint({
    allowedOrigins: [erlaubteHerkunft],
    maxRequestBodySize: MAX_MCP_BODY,
    server: ({ authInfo }) => {
      const nutzer = authInfo?.extra?.nutzer as Angemeldet | undefined;
      if (!nutzer) throw new Error("MCP-Anfrage ohne angemeldeten Nutzer");
      const server = new McpServer(
        { name: "belegt", title: "Belegt", version: VERSION },
        { instructions: ANWEISUNGEN },
      );
      for (const w of erlaubt(nutzer)) {
        server.registerTool(
          w.name,
          {
            title: w.title,
            description: w.description,
            inputSchema: w.eingabe,
            annotations: w.annotations,
          },
          (args) =>
            runTool(
              async () => {
                const result = await w.ausfuehren(umgebung, nutzer, args as never);
                // Erst eintragen, dann antworten: Ohne Eintrag bekommt das Programm nichts (server/access-log/)
                if (w.accesses)
                  await recordAccesses(umgebung.db, accessorOf(nutzer), "mcp", [(args as { id: string }).id]).catch(
                    () => {
                      throw toolError(w.schreibt ? CHANGE_SAVED : NOT_LOGGED);
                    },
                  );
                return result;
              },
              (err) => console.error(`MCP ${w.name}:`, err),
            ),
        );
      }
      return server;
    },
  });

  return (request: Request, nutzer: Angemeldet) =>
    endpunkt(request, {
      authInfo: {
        token: "",
        clientId: nutzer.id,
        scopes: nutzer.token ? [nutzer.token.recht] : [nutzer.role],
        extra: { nutzer },
      },
    });
}
