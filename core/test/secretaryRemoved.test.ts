import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";

test("AI secretary references are absent from both source trees", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const scan = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) scan(file);
      else assert.doesNotMatch(readFileSync(file, "utf8"), /SecretaryChat|SecretaryFloatingBubble|useSecretaryChat|sec-fab-layer|\/api\/secretary\//, file);
    }
  };
  for (const area of ["core", "web"]) scan(path.join(root, area, "src"));
});
