import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { appearances, hudThemes } from "../behavior_pack/scripts/appearances.js";

const root = fileURLToPath(new URL("../", import.meta.url));

test("each skin receives a distinct full palette, with Amethyst as the default", () => {
  const staging = mkdtempSync(join(tmpdir(), "mizuki-palettes-"));
  try {
    cpSync(join(root, "resource_pack"), staging, { recursive: true });
    execFileSync(process.execPath, [join(root, "scripts/build-ui-palettes.mjs"), staging]);
    const { subpacks } = JSON.parse(readFileSync(join(staging, "manifest.json"), "utf8"));
    const roster = appearances.filter(Boolean);
    assert.equal(subpacks.length, 56);
    assert.deepEqual(subpacks.map(({ name }) => name), [...roster.slice(1), roster[0]].map(
      ({ uiTheme, voice, hudTheme }) => {
        assert.ok(hudThemes[hudTheme]);
        return uiTheme.name + " · " + voice;
      }
    ));
    assert.equal(new Set(subpacks.map(({ folder_name }) => folder_name)).size, 56);
    assert.equal(subpacks.at(-1).folder_name, "orchid");
    const source = join(staging, "textures", "ui");
    const originals = readdirSync(join(staging, "subpacks", "orchid", "textures", "ui"), { recursive: true }).filter(name => name.endsWith(".png")).sort();
    for (const name of ["hotbar_0.png", "heart.png", "experiencebarfull.png", "cell_image.png", join("mizuki_title", "twilight.png")]) {
      assert.ok(originals.includes(name), name);
      assert.deepEqual(readFileSync(join(staging, "subpacks/orchid/textures/ui", name)), readFileSync(join(source, name)));
    }
    const hotbars = new Set();
    for (const { folder_name } of subpacks) {
      const palette = join(staging, "subpacks", folder_name, "textures", "ui");
      assert.deepEqual(readdirSync(palette, { recursive: true }).filter(name => name.endsWith(".png")).sort(), originals);
      for (const name of originals) {
        const tinted = readFileSync(join(palette, name));
        assert.deepEqual(tinted.subarray(0, 29), readFileSync(join(source, name)).subarray(0, 29), name);
        if (name === "hotbar_0.png") hotbars.add(tinted.toString("base64"));
      }
    }
    assert.equal(hotbars.size, 56);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
});

test("the website uses the same 56 themes as the active skins", () => {
  const data = readFileSync(join(root, "website/companion-themes.js"), "utf8");
  const preview = JSON.parse(runInNewContext(data + "\nJSON.stringify(companionThemes);"));
  assert.deepEqual(preview, appearances.filter(Boolean).map(({ name, voice, uiTheme }) => ({
    name, voice, theme: uiTheme.name, swatch: uiTheme.accent, trim: uiTheme.trim
  })));
});
