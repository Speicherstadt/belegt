import { describe, expect, it } from "vitest";
import { describeImmutability } from "./immutability.ts";

describe("Verfahrensdokumentation: Unveränderbarkeit", () => {
  const base = {
    permissions: { paragraph: "Rechte.", list: [] },
    auditHead: null,
    findingCount: 0,
    lastAudit: null,
  };

  it("nennt clientseitige S3-Verschlüsselung nur, wenn sie aktiv ist", () => {
    const withoutEncryption = describeImmutability({ ...base, objectLock: true, s3Encrypted: false });
    expect(withoutEncryption.absaetze.join("\n")).toContain("Object Lock im Modus COMPLIANCE");
    expect(withoutEncryption.absaetze.join("\n")).not.toContain("AES-256-GCM");

    const withEncryption = describeImmutability({ ...base, objectLock: true, s3Encrypted: true });
    expect(withEncryption.absaetze.join("\n")).toContain("clientseitig mit AES-256-GCM");
    expect(withEncryption.absaetze.join("\n")).toContain("Klartext-Hash");
  });
});
