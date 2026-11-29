import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { cell, distance2, safeArrival } from "../behavior_pack/scripts/terrain.js";

const main = readFileSync(new URL("../behavior_pack/scripts/main.js", import.meta.url), "utf8")
  .replace(/^import .*;$/gm, line =>
    line.includes('from "@minecraft/server"') && /\bEquipmentSlot\b/.test(line)
      ? 'const EquipmentSlot = { Mainhand: "Mainhand" };'
      : "");

function signals() {
  const handlers = new Map();
  return new Proxy({}, {
    get(_target, name) {
      if (!handlers.has(name)) handlers.set(name, []);
      return {
        subscribe: listener => handlers.get(name).push(listener),
        fire: event => handlers.get(name).forEach(listener => listener(event))
      };
    }
  });
}

function start() {
  const players = new Map();
  const pets = new Map();
  const records = new Map();
  const prompts = [];
  const warnings = [];
  const dimension = {
    id: "minecraft:overworld",
    getEntities: () => [...pets.values()],
    getBlock: ({ y }) => y < 4 ? { typeId: "minecraft:stone" } : { typeId: "minecraft:air", isAir: true }
  };
  const world = {
    beforeEvents: signals(), afterEvents: signals(),
    getAllPlayers: () => [...players.values()],
    getEntity: id => pets.get(id),
    getDimension: id => id === "overworld" ? dimension : { getEntities: () => [] },
    getDynamicProperty: name => records.get(name),
    setDynamicProperty: (name, value) => records.set(name, value),
    tickingAreaManager: { removeAllTickingAreas() {} }
  };
  class Form {
    title() { return this; }
    body() { return this; }
    button() { return this; }
    show() { return new Promise(resolve => prompts.push(resolve)); }
  }
  const exports = runInNewContext(main + "\n;({ getTask, getHudMode, openMenus, recallTo, showMenu, useWorkbenchGear, cycleHud, stopGuide });", {
    world, system: { beforeEvents: signals(), currentTick: 100, runInterval() {} },
    cell, distance2, safeArrival,
    GameMode: { Spectator: "spectator", Creative: "creative" }, PlayerPermissionLevel: { Member: 1, Operator: 2 },
    ActionFormData: Form, FormCancelationReason: { UserBusy: "busy" },
    appearanceOf: () => ({ name: "Mizuki", greeting: "Ready", voice: "Mizuki" }),
    hudThemes: { orchid: { name: "Amethyst", color: "§d" } },
    console: { warn: value => warnings.push(value) }
  });
  function addPlayer(id) {
    const properties = new Map();
    const player = {
      id, isValid: true, playerPermissionLevel: 1, dimension, location: { x: 0.5, y: 4, z: 0.5 },
      getGameMode: () => "survival",
      getDynamicProperty: name => properties.get(name),
      setDynamicProperty: (name, value) => properties.set(name, value),
      sendMessage() {}
    };
    players.set(id, player);
    return player;
  }
  function addPet(owner, { stays = false, failingInventory = false } = {}) {
    const properties = new Map([["cc:owner", owner], ["cc:stay", stays]]);
    const state = new Map([["cc:pose", "fly"]]);
    const events = [];
    const bag = { size: 63, getItem: slot => slot === 0 ? {} : undefined };
    const pet = {
      id: owner + "-pet", typeId: "ochub:mizuki_todoroki", dimension, isValid: true,
      location: { x: 1.5, y: 4, z: 0.5 }, events,
      getDynamicProperty: name => properties.get(name),
      setDynamicProperty: (name, value) => properties.set(name, value),
      getProperty: name => state.get(name),
      setProperty: (name, value) => state.set(name, value),
      getComponent(name) {
        if (name !== "minecraft:inventory") return;
        if (failingInventory) throw new Error("Test inventory unavailable");
        return { container: bag };
      },
      triggerEvent: event => events.push(event),
      tryTeleport(location) { this.location = location; return true; },
      clearVelocity() {},
      extinguishFire() {}
    };
    records.set("cc:owner-link:" + owner, pet.id);
    pets.set(pet.id, pet);
    return pet;
  }
  return { ...exports, world, addPlayer, addPet, prompts, warnings };
}

test("join restores Stay and clears an airborne pose; duplicate load events preserve a live job", () => {
  const { world, addPlayer, addPet, getTask } = start();
  const player = addPlayer("penney");
  const pet = addPet(player.id, { stays: true });
  world.afterEvents.playerSpawn.fire({ player, initialSpawn: true });
  assert.deepEqual(pet.events, ["cc:pause_follow"]);
  assert.equal(pet.getProperty("cc:pose"), "idle");
  const job = { kind: "test" };
  getTask(player.id).job = job;
  world.afterEvents.entityLoad.fire({ entity: pet });
  assert.equal(getTask(player.id).job, job);
  assert.deepEqual(pet.events, ["cc:pause_follow"]);
});

test("a failed saved-pet recovery does not prevent loading the next player's companion", () => {
  const { world, addPlayer, addPet, warnings } = start();
  addPlayer("first");
  addPlayer("second");
  addPet("first", { failingInventory: true });
  const pet = addPet("second");
  world.afterEvents.worldLoad.fire({});
  assert.deepEqual(pet.events, ["cc:resume_follow"]);
  assert.equal(pet.getProperty("cc:pose"), "carry");
  assert.match(warnings[0], /Test inventory unavailable/);
});

test("recall restarts native follow even before the first companion tick", () => {
  const { addPlayer, addPet, recallTo } = start();
  const player = addPlayer("penney");
  const pet = addPet(player.id, { stays: true });
  assert.equal(recallTo(pet, player), true);
  assert.deepEqual(pet.events, ["cc:resume_follow"]);
  assert.equal(pet.getDynamicProperty("cc:stay"), undefined);
});

test("a form completing after disconnect leaves the replacement session locked", async () => {
  const { addPlayer, openMenus, prompts, showMenu, world } = start();
  const departed = addPlayer("penney");
  const pending = showMenu(departed);
  departed.isValid = false;
  world.afterEvents.playerLeave.fire({ playerId: departed.id });
  const current = addPlayer(departed.id);
  const replacement = showMenu(current);
  assert.equal(prompts.length, 2);
  const session = openMenus.get(current.id);
  prompts[0]({ canceled: true });
  await pending;
  assert.equal(openMenus.get(current.id), session);
  prompts[1]({ canceled: true });
  await replacement;
  assert.equal(openMenus.has(current.id), false);
});


test("gear is owner-only, applies once, and restores payment when application fails", () => {
  const { addPlayer, addPet, useWorkbenchGear } = start();
  const player = addPlayer("owner");
  const other = addPlayer("other");
  const pet = addPet(player.id);
  const inventoryComponent = pet.getComponent.bind(pet);
  let health = 12, declineHeal = false, refusePayment = false, effect;
  pet.getComponent = id => id === "minecraft:health" ? {
    currentValue: health, effectiveMax: 24,
    setCurrentValue(next) { if (declineHeal) return false; health = next; return true; }
  } : inventoryComponent(id);
  pet.getEffect = () => effect;
  pet.addEffect = (_name, duration, { amplifier }) => effect = { duration, amplifier };
  const stack = (typeId, amount) => ({ typeId, amount, clone() { return stack(typeId, this.amount); } });
  let held = stack("cc:healing_salve", 2);
  const equipment = {
    getEquipment(slot) { assert.equal(slot, "Mainhand"); return held; },
    setEquipment(slot, item) {
      assert.equal(slot, "Mainhand");
      if (refusePayment) return false;
      held = item;
      return true;
    }
  };
  player.getComponent = other.getComponent = () => equipment;
  const apply = () => useWorkbenchGear(player, pet, held.typeId);
  useWorkbenchGear(other, pet, held.typeId);
  assert.equal(health, 12);
  refusePayment = true;
  apply();
  assert.equal(health, 12);
  assert.equal(held.amount, 2);
  refusePayment = false;
  declineHeal = true;
  apply();
  assert.equal(held.amount, 2);
  declineHeal = false;
  apply();
  assert.equal(health, 20);
  assert.equal(held.amount, 1);
  apply();
  assert.equal(health, 24);
  assert.equal(held, undefined);
  held = stack("cc:guard_biscuit", 1);
  effect = { amplifier: 1, duration: 40 };
  apply();
  assert.equal(effect.amplifier, 1);
  assert.equal(held.amount, 1);
  effect = undefined;
  apply();
  assert.equal(effect.duration, 600);
  assert.equal(held, undefined);
  held = stack("cc:camp_tag", 1);
  apply();
  assert.equal(pet.getDynamicProperty("cc:stay"), true);
  apply();
  assert.equal(pet.getDynamicProperty("cc:stay"), undefined);
  assert.equal(held.amount, 1);
});

test("malformed HUD settings recover to Companion and ending bed guidance clears HUD Off", () => {
  const { addPlayer, getTask, getHudMode, cycleHud, stopGuide } = start();
  const player = addPlayer("owner");
  const displays = [];
  player.getRotation = () => ({ x: 0, y: -765 });
  player.onScreenDisplay = { setActionBar: value => displays.push(value) };
  player.setDynamicProperty("cc:hud_mode", "invalid");
  assert.equal(getHudMode(player), 1);
  cycleHud(player);
  assert.equal(getHudMode(player), 2);
  assert.match(displays.at(-1), /SE.*XYZ/);
  player.setDynamicProperty("cc:hud_mode", 0);
  getTask(player.id).guide = {};
  stopGuide(player);
  assert.equal(displays.at(-1), "");
});
