import { createClientIp } from "@speicherstadt/auth-security/client-ip";
import { parseNetwork } from "@speicherstadt/auth-security/ip";

/*
 * Adresse des Clients für die Begrenzung der Anmeldeversuche und die Sitzungen von Better Auth. Better Auth liest sie aus
 * einem Header (getIP in node_modules/@better-auth/core/dist/utils/ip.mjs, Standard x-forwarded-for) und kennt die
 * Verbindung selbst nicht; sein trustedProxies wirkt nur innerhalb des Headers. Ohne Prüfung könnte also jeder, der den
 * Server direkt erreicht, mit einem erfundenen X-Forwarded-For je Versuch einen neuen Zähler bekommen. Deshalb setzt
 * Belegt einen eigenen Header aus der Adresse der Verbindung und nimmt X-Forwarded-For nur, wenn die Verbindung von
 * einem Proxy aus BELEGT_TRUSTED_PROXIES kommt: dann den rechtesten Eintrag, der kein vertrauenswürdiger Proxy ist.
 */

/** Header, den Better Auth liest (advanced.ipAddress.ipAddressHeaders in server/auth.ts); ein eingehender gilt nie */
export const CLIENT_IP_HEADER = "x-belegt-client-ip";

/** Liste aus BELEGT_TRUSTED_PROXIES: Adressen oder Netze (CIDR), mit Komma oder Leerzeichen getrennt; wirft bei Fehlern */
export function proxysLesen(text: string | undefined): string[] {
  const eintraege = (text ?? "").split(/[\s,]+/).filter(Boolean);
  for (const eintrag of eintraege) {
    try {
      parseNetwork(eintrag);
    } catch {
      throw new Error(`BELEGT_TRUSTED_PROXIES: „${eintrag}“ ist keine IP-Adresse und kein Netz (CIDR)`);
    }
  }
  return eintraege;
}

/** Ermittelt die Client-IP aus der Verbindung und, nur hinter vertrauenswürdigen Proxys, aus X-Forwarded-For */
export function clientIpErmittler(
  proxys: readonly string[],
): (headers: Headers, verbindung: string | undefined) => string | undefined {
  const ermittle = createClientIp({ trustedProxies: proxys });
  return (headers, verbindung) => ermittle(headers, verbindung) ?? undefined;
}

/** Die Anfrage für Better Auth: eingehender CLIENT_IP_HEADER entfernt, ermittelte Adresse gesetzt */
export function mitClientIp(req: Request, ip: string | undefined): Request {
  const headers = new Headers(req.headers);
  headers.delete(CLIENT_IP_HEADER);
  if (ip) headers.set(CLIENT_IP_HEADER, ip);
  return new Request(req, { headers });
}
