import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { appearances, companionType, legacyCompanionType } from "../behavior_pack/scripts/appearances.js";

const [behaviorRoot, resourceRoot] = process.argv.slice(2);
if (!behaviorRoot || !resourceRoot) throw new Error("Pass the staged behavior and resource pack directories.");

const read = async path => JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/, ""));
const write = (path, data) => writeFile(path, JSON.stringify(data, null, 2) + "\n");
const behaviorPath = join(behaviorRoot, "entities/mizuki.json");
const clientPath = join(resourceRoot, "entity/mizuki.entity.json");
const [behavior, client] = await Promise.all([read(behaviorPath), read(clientPath)]);

const description = client["minecraft:client_entity"].description;
const renderPath = join(resourceRoot, "render_controllers/mizuki.render_controllers.json");
const render = await read(renderPath);
const original = render.render_controllers["controller.render.ochub.mizuki"];
render.render_controllers["controller.render.ochub.companion"] = {
  geometry: "Geometry.default",
  materials: original.materials,
  textures: ["Texture.default"],
  part_visibility: original.part_visibility
};
await write(renderPath, render);

const translationsPath = join(resourceRoot, "texts/en_US.lang");
let translations = (await readFile(translationsPath, "utf8")).trimEnd() + "\n";
const seen = new Set([legacyCompanionType]);
for (const [index, profile] of appearances.entries()) {
  if (!profile || index === 0) continue;
  const identifier = companionType(profile);
  if (seen.has(identifier)) throw new Error("Duplicate companion identifier: " + identifier);
  seen.add(identifier);
  const entityFile = identifier.split(":")[1] + ".json";
  const definition = structuredClone(behavior);
  const serverDescription = definition["minecraft:entity"].description;
  serverDescription.identifier = identifier;
  delete serverDescription.properties["cc:appearance"];
  const texture = description.textures[profile.icon];
  const geometry = description.geometry[profile.icon];
  if (!geometry || !texture) throw new Error("Missing client assets for " + profile.name);
  const clientEntity = {
    ...description,
    identifier,
    geometry: { default: geometry },
    textures: { default: texture },
    scripts: { ...description.scripts, pre_animation: [`v.cc_appearance = ${index};`] },
    render_controllers: ["controller.render.ochub.companion"],
    spawn_egg: { base_color: profile.uiTheme.accent, overlay_color: profile.uiTheme.trim }
  };
  await Promise.all([
    write(join(behaviorRoot, "entities", entityFile), definition),
    write(join(resourceRoot, "entity", entityFile), {
      format_version: client.format_version,
      "minecraft:client_entity": { description: clientEntity }
    })
  ]);
  translations += `entity.${identifier}.name=${profile.name}\nitem.spawn_egg.entity.${identifier}.name=Spawn ${profile.name}\n`;
}
await writeFile(translationsPath, translations);
