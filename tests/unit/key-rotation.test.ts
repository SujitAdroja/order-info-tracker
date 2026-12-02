import { describe, expect, it } from "vitest";
import { decrypt, decryptAny, encrypt, reencrypt } from "@/lib/crypto";
import { checkKeys, rotateValue } from "@/lib/key-rotation";

const OLD = Buffer.alloc(32, 1).toString("base64");
const NEW = Buffer.alloc(32, 2).toString("base64");
const OTHER = Buffer.alloc(32, 3).toString("base64");

describe("decryptAny", () => {
  it("opens data with the current key, then the previous one", () => {
    expect(decryptAny(encrypt("a", NEW), [NEW, OLD]).toString()).toBe("a");
    expect(decryptAny(encrypt("b", OLD), [NEW, OLD]).toString()).toBe("b");
  });
  it("fails when no key opens it, or there is no key", () => {
    expect(() => decryptAny(encrypt("c", OTHER), [NEW, OLD])).toThrow();
    expect(() => decryptAny(encrypt("c", NEW), [])).toThrow(
      "encryption_not_configured",
    );
  });
});

describe("key change", () => {
  it("re-encrypts old values with the new key, and leaves new ones alone", () => {
    const moved = reencrypt(encrypt("token", OLD), NEW, OLD)!;
    expect(decrypt(moved, NEW).toString()).toBe("token");
    expect(() => decrypt(moved, OLD)).toThrow();
    expect(reencrypt(encrypt("token", NEW), NEW, OLD)).toBeNull();
  });

  it("reports each value's outcome, and never throws", () => {
    expect(rotateValue(encrypt("x", NEW), NEW, OLD).outcome).toBe("current");
    const r = rotateValue(encrypt("x", OLD), NEW, OLD);
    expect(r.outcome).toBe("reencrypted");
    expect(decrypt(r.value!, NEW).toString()).toBe("x");
    expect(rotateValue(encrypt("x", OTHER), NEW, OLD)).toEqual({
      outcome: "unreadable",
      value: null,
    });
    expect(rotateValue(Buffer.from("garbage"), NEW, OLD).outcome).toBe(
      "unreadable",
    );
  });

  it("checks the keys before starting", () => {
    expect(checkKeys(NEW, OLD)).toEqual([]);
    expect(checkKeys(undefined, OLD)).toEqual([
      "DATA_ENCRYPTION_KEY is not set",
    ]);
    expect(checkKeys(NEW, "short")).toEqual([
      "DATA_ENCRYPTION_KEY_PREVIOUS must be 32 bytes, base64-encoded",
    ]);
    expect(checkKeys(NEW, NEW)).toEqual([
      "the new and previous keys are the same",
    ]);
  });
});
