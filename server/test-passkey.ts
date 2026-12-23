import { createHash, createSign, generateKeyPairSync, type KeyObject, randomBytes } from "node:crypto";

/*
 * Ein Authenticator in Software für Tests gegen Postgres: erzeugt Antworten nach WebAuthn Level 2 (Registrierung mit
 * Attestierung „none“, Anmeldung mit ES256), wie sie der Browser aus navigator.credentials liefert. Im Browser übernimmt
 * das der virtuelle Authenticator von Chromium (e2e/konto.spec.ts).
 * https://www.w3.org/TR/webauthn-2/#sctn-attestation, https://www.rfc-editor.org/rfc/rfc8152#section-13.1.1
 */

type Cbor = number | string | Uint8Array | Cbor[] | Map<Cbor, Cbor> | { [k: string]: Cbor };

/** Kleinster CBOR-Kodierer für das, was ein Authenticator schreibt (RFC 8949) */
function cbor(value: Cbor): Buffer {
  const header = (majorType: number, n: number): Buffer => {
    if (n < 24) return Buffer.from([(majorType << 5) | n]);
    if (n < 256) return Buffer.from([(majorType << 5) | 24, n]);
    const b = Buffer.alloc(3);
    b[0] = (majorType << 5) | 25;
    b.writeUInt16BE(n, 1);
    return b;
  };
  if (typeof value === "number") return value >= 0 ? header(0, value) : header(1, -1 - value);
  if (typeof value === "string") return Buffer.concat([header(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (value instanceof Uint8Array) return Buffer.concat([header(2, value.length), Buffer.from(value)]);
  if (Array.isArray(value)) return Buffer.concat([header(4, value.length), ...value.map(cbor)]);
  const entries = value instanceof Map ? [...value.entries()] : Object.entries(value);
  return Buffer.concat([header(5, entries.length), ...entries.flatMap(([k, v]) => [cbor(k), cbor(v)])]);
}

const b64url = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const sha256 = (b: Uint8Array | string) => createHash("sha256").update(b).digest();

export interface SoftwarePasskey {
  /** Antwort auf die Optionen aus /passkey/generate-register-options */
  register(options: { challenge: string; rp: { id: string } }): Record<string, unknown>;
  /** Antwort auf die Optionen aus /passkey/generate-authenticate-options */
  authenticate(options: { challenge: string; rpId: string }): Record<string, unknown>;
}

export function softwarePasskey(origin: string): SoftwarePasskey {
  const { privateKey, publicKey }: { privateKey: KeyObject; publicKey: KeyObject } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const id = randomBytes(16);
  let counter = 0;
  const jwk = publicKey.export({ format: "jwk" });
  const coseKey = new Map<Cbor, Cbor>([
    [1, 2],
    [3, -7],
    [-1, 1],
    [-2, Buffer.from(jwk.x!, "base64url")],
    [-3, Buffer.from(jwk.y!, "base64url")],
  ]);

  /** rpIdHash, Flags (UP, UV, bei der Registrierung AT), Zähler, bei der Registrierung die Schlüsseldaten */
  function authData(rpId: string, includeKey: boolean): Buffer {
    counter += 1;
    const counterBytes = Buffer.alloc(4);
    counterBytes.writeUInt32BE(counter);
    const parts: Buffer[] = [sha256(rpId), Buffer.from([includeKey ? 0x45 : 0x05]), counterBytes];
    if (includeKey) {
      const length = Buffer.alloc(2);
      length.writeUInt16BE(id.length);
      parts.push(Buffer.alloc(16), length, id, cbor(coseKey));
    }
    return Buffer.concat(parts);
  }

  const clientData = (type: string, challenge: string) =>
    Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));

  return {
    register(options) {
      const data = clientData("webauthn.create", options.challenge);
      const attestation = cbor({ fmt: "none", attStmt: {}, authData: authData(options.rp.id, true) });
      return {
        id: b64url(id),
        rawId: b64url(id),
        type: "public-key",
        clientExtensionResults: {},
        response: {
          clientDataJSON: b64url(data),
          attestationObject: b64url(attestation),
          transports: ["internal"],
        },
      };
    },
    authenticate(options) {
      const data = clientData("webauthn.get", options.challenge);
      const auth = authData(options.rpId, false);
      const signature = createSign("sha256")
        .update(Buffer.concat([auth, sha256(data)]))
        .sign(privateKey);
      return {
        id: b64url(id),
        rawId: b64url(id),
        type: "public-key",
        clientExtensionResults: {},
        response: {
          clientDataJSON: b64url(data),
          authenticatorData: b64url(auth),
          signature: b64url(signature),
        },
      };
    },
  };
}
