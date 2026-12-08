// A typed amount becomes exact lamports (1 SOL = 1,000,000,000 lamports), with no floating-point loss.
import { expect, it } from "vitest";
import { exactSol, toLamports } from "../lib/sol";

it("typed SOL amounts become exact lamports", () => {
  expect(toLamports("0.1")).toBe(100_000_000n);
  expect(toLamports("1.001")).toBe(1_001_000_000n); // 1.001 * 1e9 in floating point is 1000999999.9999999
  expect(toLamports("1.000000001")).toBe(1_000_000_001n);
  expect(toLamports(".5")).toBe(500_000_000n);
  expect(exactSol(1_001_000_000n)).toBe("1.001");
});

it("refuses amounts that are not a positive number of lamports", () => {
  for (const bad of ["", "0", "0.0000000001", "-1", "1e3", "abc", "1.2.3"]) expect(() => toLamports(bad)).toThrow();
});
