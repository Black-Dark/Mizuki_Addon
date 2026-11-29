import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("../", import.meta.url));

test("the pack build generates every selectable palette, with an unchanged Amethyst", () => {
  const staging = mkdtempSync(join(tmpdir(), "mizuki-palettes-"));
  try {
    cpSync(join(root, "resource_pack"), staging, { recursive: true });
    execFileSync(process.execPath, [join(root, "scripts/build-ui-palettes.mjs"), staging]);
    const { subpacks } = JSON.parse(readFileSync(join(staging, "manifest.json"), "utf8"));
    assert.equal(subpacks.length, 8);
    const source = join(staging, "textures", "ui");
    const originals = readdirSync(join(staging, "subpacks", "orchid", "textures", "ui")).sort();
    for (const name of ["hotbar_0.png", "heart.png", "experiencebarfull.png", "cell_image.png"]) {
      assert.ok(originals.includes(name), name);
      assert.deepEqual(readFileSync(join(staging, "subpacks/orchid/textures/ui", name)), readFileSync(join(source, name)));
    }
    const hotbars = new Set();
    for (const { folder_name } of subpacks) {
      const palette = join(staging, "subpacks", folder_name, "textures", "ui");
      assert.deepEqual(readdirSync(palette).sort(), originals);
      for (const name of originals) {
        const tinted = readFileSync(join(palette, name));
        assert.deepEqual(tinted.subarray(0, 29), readFileSync(join(source, name)).subarray(0, 29), name);
        if (name === "hotbar_0.png") hotbars.add(tinted.toString("base64"));
      }
    }
    assert.equal(hotbars.size, 8);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
});
