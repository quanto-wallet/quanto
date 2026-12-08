// Extension audit L1: the password that seals the words has at least 12 characters.
import { describe, expect, it } from "vitest";
import { passwordRefusal } from "../lib/password";

describe("password (L1)", () => {
  it("11 characters are refused, 12 are accepted", () => {
    expect(passwordRefusal("a".repeat(11))).toBe("Use at least 12 characters for the password");
    expect(passwordRefusal("a".repeat(12))).toBeNull();
  });
});
