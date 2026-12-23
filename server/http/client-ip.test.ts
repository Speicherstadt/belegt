import { describe, expect, it } from "vitest";
import { readEnv } from "../env.ts";
import { CLIENT_IP_HEADER, createClientIpResolver, parseTrustedProxies, withClientIp } from "./client-ip.ts";

describe("Adresse des Clients", () => {
  const proxys = parseTrustedProxies("172.31.250.2, 10.0.0.0/8 fd00::/8");
  const ohneProxys = createClientIpResolver([]);
  const mitProxys = createClientIpResolver(proxys);
  const kopf = (xff: string | null) => new Headers(xff ? { "x-forwarded-for": xff } : {});

  it("nimmt ohne vertrauenswürdige Proxys die Verbindung und ignoriert X-Forwarded-For", () => {
    expect(ohneProxys(kopf("198.51.100.1"), "192.0.2.9")).toBe("192.0.2.9");
    expect(ohneProxys(kopf(null), "::ffff:192.0.2.9")).toBe("192.0.2.9");
    expect(ohneProxys(kopf("198.51.100.1"), undefined)).toBeUndefined();
  });

  it("nimmt X-Forwarded-For nur, wenn die Verbindung von einem gelisteten Proxy kommt", () => {
    expect(mitProxys(kopf("198.51.100.1"), "192.0.2.9")).toBe("192.0.2.9");
    expect(mitProxys(kopf("198.51.100.1"), "172.31.250.2")).toBe("198.51.100.1");
    expect(mitProxys(kopf("198.51.100.1"), "::ffff:172.31.250.2")).toBe("198.51.100.1");
    expect(mitProxys(kopf("2001:db8::1"), "fd00::5")).toBe("2001:db8::1");
  });

  it("nimmt den rechtesten Eintrag, der kein vertrauenswürdiger Proxy ist", () => {
    // Der Client hat 1.1.1.1 vorangestellt; 198.51.100.1 hat der äußere Proxy gesehen
    expect(mitProxys(kopf("1.1.1.1, 198.51.100.1, 10.1.2.3"), "172.31.250.2")).toBe("198.51.100.1");
    expect(mitProxys(kopf("10.1.2.3, 10.0.0.1"), "172.31.250.2")).toBe("10.1.2.3");
    expect(mitProxys(kopf("kein-ip, 10.0.0.1"), "172.31.250.2")).toBeUndefined();
    expect(mitProxys(kopf(null), "172.31.250.2")).toBe("172.31.250.2");
  });

  it("ersetzt einen eingehenden Header für Better Auth", () => {
    const req = new Request("http://x/", { headers: { [CLIENT_IP_HEADER]: "6.6.6.6" } });
    expect(withClientIp(req, "192.0.2.9").headers.get(CLIENT_IP_HEADER)).toBe("192.0.2.9");
    expect(withClientIp(req, undefined).headers.has(CLIENT_IP_HEADER)).toBe(false);
  });

  it("lehnt eine ungültige Liste beim Start ab", () => {
    expect(parseTrustedProxies(undefined)).toEqual([]);
    expect(() => readEnv({ BELEGT_TRUSTED_PROXIES: "172.31.250.0/33" })).toThrow(/BELEGT_TRUSTED_PROXIES/);
    expect(() => readEnv({ BELEGT_TRUSTED_PROXIES: "caddy" })).toThrow(/BELEGT_TRUSTED_PROXIES/);
    expect(readEnv({ BELEGT_TRUSTED_PROXIES: "172.31.250.2" }).BELEGT_TRUSTED_PROXIES).toBe("172.31.250.2");
  });
});
