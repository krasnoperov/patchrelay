import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

// Each npm package ships its own compiled copy; services stay independently installable.
const root = fileURLToPath(new URL("../", import.meta.url));
const source = readFileSync(path.join(root, "shared/factory-config.ts"), "utf8");
for (const workspace of ["", "packages/review-quill", "packages/merge-steward"]) {
  const directory = path.join(root, workspace, "src/generated");
  mkdirSync(directory, { recursive: true });
  const target = path.join(directory, "factory-config.ts");
  let existing;
  try { existing = readFileSync(target, "utf8"); } catch { /* first build */ }
  if (existing !== source) {
    // Workspace commands can run concurrently; readers must see complete files.
    const temporary = `${target}.${process.pid}.tmp`;
    writeFileSync(temporary, source);
    renameSync(temporary, target);
  }
}
