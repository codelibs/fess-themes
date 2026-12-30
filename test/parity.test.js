// SPDX-License-Identifier: Apache-2.0
// Cross-theme parity: fess-themes ships one copy of each shared core module per
// theme, and — since the sync to the canonical standard-theme copies — they are
// intended to be FULLY byte-identical, line 2 (the former per-theme brand
// comment) included. Nothing else in the repo enforces this — verify-bundles.mjs
// checks only locale bundles, and CLAUDE.md documents the invariant by hand.
// This suite locks it for the two modules the harness exercises (format.js and
// markdown.js): every theme's copy must be byte-for-byte identical, so a plain
// full-source comparison suffices (no line-2 normalization).
//
// Self-contained within fess-themes — it reads only files under themes/.

import { describe, it, expect } from "vitest";
import { themes, readModuleSource } from "./helpers/themes.js";

describe.each(["format.js", "markdown.js"])("cross-theme parity: %s", (moduleName) => {
  it("is byte-identical across every theme (line 2 included)", () => {
    expect(themes.length, "fewer than two themes found: nothing would be compared").toBeGreaterThan(1);
    const reference = readModuleSource(themes[0], moduleName);
    for (const theme of themes) {
      const source = readModuleSource(theme, moduleName);
      expect(source, `${theme}/assets/${moduleName} diverges from ${themes[0]}`).toBe(reference);
    }
  });

  it("line 2 (the former per-theme brand comment) is now uniform", () => {
    // Previously the single intentional divergence point; the canonical sync
    // neutralized it, so every theme's line 2 must now be identical.
    const line2s = new Set(themes.map((t) => readModuleSource(t, moduleName).split("\n")[1]));
    expect(line2s.size).toBe(1);
  });
});

// router / api / i18n / help / cache / error / auth / profile are copied unchanged from the
// standard theme in the fess repository, so every theme's copy is byte-identical.
describe.each(["router.js", "api.js", "i18n.js", "help.js", "cache.js", "error.js", "auth.js", "profile.js"])(
  "cross-theme parity: %s",
  (moduleName) => {
    it("is byte-identical across every theme", () => {
      expect(themes.length, "fewer than two themes found: nothing would be compared").toBeGreaterThan(1);
      const reference = readModuleSource(themes[0], moduleName);
      for (const theme of themes) {
        const source = readModuleSource(theme, moduleName);
        expect(source, `${theme}/assets/${moduleName} diverges from ${themes[0]}`).toBe(reference);
      }
    });
  }
);
