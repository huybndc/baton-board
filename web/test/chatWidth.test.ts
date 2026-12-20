import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const css = readFileSync(new URL("../src/linear/orca.css", import.meta.url), "utf8");

// Huy, 2026-12-17: the conversation and the entry box were centred at two different widths.
test("the conversation column is 922px and the dialog entry shares both of its edges", () => {
  assert.match(css, /--measure: 922px;/);
  assert.match(css, /\.ln-app \.ch-main \.ch-comp \{ width:min\(var\(--measure\),100%\) \}/);
  assert.match(css, /\.ln-app \.ch-comp \.orca-entry \{[^}]*max-width:none;[^}]*margin:0 8px/);
});

test("Huy's messages sit on the right edge", () => {
  assert.match(css, /\.ch \.ch-user \{[^}]*width:fit-content;[^}]*margin-left:auto/);
  assert.match(css, /\.ch \.ch-user \+ \.ch-time \{[^}]*margin-left:auto/);
});
