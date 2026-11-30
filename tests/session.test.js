import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { appearanceKey, appearanceOf, appearances, companionType, hudThemes, isCompanion, legacyCompanionType } from "../behavior_pack/scripts/appearances.js";
import { snapshot } from "../behavior_pack/scripts/inventory.js";
import { cell, distance2, key, safeArrival } from "../behavior_pack/scripts/terrain.js";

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
  const displayedForms = [];
  const warnings = [];
  let spawnCount = 0;
  let rejectSlot;
  const dimension = {
    id: "minecraft:overworld",
    getEntities: () => [...pets.values()],
    spawnEntity(typeId, location) {
      return addPet(undefined, { typeId, id: "spawned-" + ++spawnCount, location, rejectSlot });
    },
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
    buttons = [];
    title(value) { this.heading = value; return this; }
    body() { return this; }
    button(label, icon) { this.buttons.push({ label, icon }); return this; }
    show() {
      displayedForms.push(this);
      return new Promise(resolve => prompts.push(resolve));
    }
  }
  const exports = runInNewContext(main + "\n;({ getTask, getHudMode, openMenus, recallTo, showMenu, useWorkbenchGear, cycleHud, stopGuide, displayHud, selectCompanion, locate, befriend, summonOrRecall, companionStatus });", {
    world, system: { beforeEvents: signals(), currentTick: 100, runInterval() {}, async waitTicks() {} },
    cell, distance2, key, safeArrival, snapshot,
    GameMode: { Spectator: "spectator", Creative: "creative" }, PlayerPermissionLevel: { Member: 1, Operator: 2 },
    ActionFormData: Form, FormCancelationReason: { UserBusy: "busy" },
    appearanceOf, appearances, companionType, hudThemes, isCompanion, legacyCompanionType,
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
  function addPet(owner, {
    stays = false, failingInventory = false, typeId = legacyCompanionType,
    id = owner + "-pet", location = { x: 1.5, y: 4, z: 0.5 }, rejectSlot
  } = {}) {
    const properties = new Map([["cc:owner", owner], ["cc:stay", stays]]);
    const state = new Map([["cc:pose", "fly"]]);
    const events = [];
    const items = new Map(owner ? [[0, { typeId: "minecraft:stone" }]] : []);
    const bag = {
      size: 63,
      getItem: slot => items.get(slot),
      setItem(slot, item) {
        if (slot === rejectSlot) throw new Error("Test inventory write denied");
        items.set(slot, item);
      }
    };
    const health = {
      currentValue: 24,
      setCurrentValue(value) { this.currentValue = value; }
    };
    const pet = {
      id, typeId, dimension, location, events, isValid: true, nameTag: "",
      getTags: () => [],
      getEffects: () => [],
      remove() { this.isValid = false; pets.delete(this.id); },
      getDynamicProperty: name => properties.get(name),
      setDynamicProperty: (name, value) => properties.set(name, value),
      getProperty: name => state.get(name),
      setProperty: (name, value) => state.set(name, value),
      getComponent(name) {
        if (name === "minecraft:health") return health;
        if (name === "minecraft:tameable") return { tame: () => true };
        if (name !== "minecraft:inventory") return;
        if (failingInventory) throw new Error("Test inventory unavailable");
        return { container: bag };
      },
      triggerEvent: event => events.push(event),
      tryTeleport(location) { this.location = location; return true; },
      clearVelocity() {},
      extinguishFire() {}
    };
    if (owner) records.set("cc:owner-link:" + owner, pet.id);
    pets.set(pet.id, pet);
    return pet;
  }
  return { ...exports, world, addPlayer, addPet, prompts, displayedForms, warnings, rejectTransferAt: slot => { rejectSlot = slot; } };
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
  pet.addEffect = (_name, duration, { amplifier }) => { effect = { duration, amplifier }; };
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
  effect = { amplifier: 0, duration: -1 };
  apply();
  assert.equal(effect.duration, -1);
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

test("each owner's companion menu and HUD follow their own skin", async () => {
  const { addPlayer, addPet, displayedForms, prompts, showMenu, displayHud } = start();
  const first = addPlayer("first");
  const second = addPlayer("second");
  const firstPet = addPet(first.id, { typeId: companionType(appearances[1]) });
  const secondPet = addPet(second.id, { typeId: companionType(appearances[22]) });

  const menus = [showMenu(first), showMenu(second)];
  assert.match(displayedForms[0].heading, /Storm Blue/);
  assert.match(displayedForms[1].heading, /Starlit Shadow/);
  const portrait = form => form.buttons.find(button => button.label === "Recruit another companion").icon;
  assert.equal(portrait(displayedForms[0]), "textures/ui/companions/sora");
  assert.notEqual(portrait(displayedForms[1]), portrait(displayedForms[0]));
  prompts.forEach(resolve => resolve({ canceled: true }));
  await Promise.all(menus);

  const readouts = new Map();
  for (const player of [first, second]) {
    player.onScreenDisplay = { setActionBar: text => readouts.set(player.id, text) };
  }
  const nextPet = addPet(first.id, { typeId: companionType(appearances[2]) });
  displayHud(first, nextPet, undefined, 1);
  displayHud(second, secondPet, undefined, 1);
  assert.match(readouts.get(first.id), /Yukishiro · Moonlight/);
  assert.match(readouts.get(second.id), /Sora · Starlit Shadow/);
});

test("a saved variant migrates once, preserving the bond, health and inventory", () => {
  const { addPlayer, addPet, world, locate } = start();
  const player = addPlayer("owner");
  const original = addPet(player.id, { stays: true });
  const cargo = { typeId: "minecraft:chest", amount: 9 };
  original.nameTag = "Bluebird";
  original.setProperty(appearanceKey, 1);
  original.getComponent("minecraft:inventory").container.setItem(48, cargo);
  original.getComponent("minecraft:health").setCurrentValue(19);
  world.afterEvents.playerSpawn.fire({ player, initialSpawn: true });

  const migrated = locate(player);
  assert.equal(migrated.typeId, companionType(appearances[1]));
  assert.equal(migrated.nameTag, "Bluebird");
  assert.equal(migrated.getDynamicProperty("cc:stay"), true);
  assert.equal(migrated.getComponent("minecraft:health").currentValue, 19);
  assert.equal(migrated.getComponent("minecraft:inventory").container.getItem(48), cargo);
  assert.equal(original.isValid, false);
  world.afterEvents.entityLoad.fire({ entity: migrated });
  assert.equal(locate(player), migrated);
});

test("a failed migration leaves the legacy companion and its cargo available", () => {
  const { addPlayer, addPet, world, locate, rejectTransferAt, warnings } = start();
  const player = addPlayer("owner");
  const original = addPet(player.id);
  original.setProperty(appearanceKey, 1);
  rejectTransferAt(0);
  world.afterEvents.playerSpawn.fire({ player, initialSpawn: true });
  assert.equal(locate(player), original);
  assert.equal(original.getComponent("minecraft:inventory").container.getItem(0).typeId, "minecraft:stone");
  assert.match(warnings[0], /Test inventory write denied/);
});

test("the roster recruits a new entity and requires confirmation to replace it", async () => {
  const { addPlayer, prompts, displayedForms, locate, selectCompanion } = start();
  const player = addPlayer("owner");
  player.onScreenDisplay = { setActionBar() {} };
  const firstSelection = selectCompanion(player);
  await new Promise(setImmediate);
  prompts[0]({ selection: 1 });
  await firstSelection;
  const sora = locate(player);
  assert.equal(sora.typeId, companionType(appearances[1]));
  const cargo = { typeId: "minecraft:diamond", amount: 2, nameTag: "Recovered" };
  sora.getComponent("minecraft:inventory").container.setItem(62, cargo);
  const secondSelection = selectCompanion(player, sora.id);
  await new Promise(setImmediate);
  prompts[1]({ selection: 2 });
  await new Promise(setImmediate);
  assert.equal(locate(player), sora);
  assert.match(displayedForms[2].heading, /Recruit Yukishiro/);
  prompts[2]({ selection: 0 });
  await secondSelection;
  const yukishiro = locate(player);
  assert.equal(yukishiro.typeId, companionType(appearances[2]));
  assert.equal(yukishiro.getComponent("minecraft:inventory").container.getItem(62), cargo);
  assert.equal(sora.isValid, false);
});

test("befriending requires the held treat and returns it if taming fails", () => {
  const { addPlayer, addPet, befriend, locate } = start();
  const player = addPlayer("owner");
  const pet = addPet(undefined);
  const component = pet.getComponent.bind(pet);
  let tameAttempts = 0, allowBond = false, paymentAllowed = false;
  const tame = { tame() { tameAttempts++; return allowBond; } };
  pet.getComponent = name => name === "minecraft:tameable" ? tame : component(name);
  const typeId = "cc:companion_treat";
  const treat = { typeId, amount: 1 };
  let held = treat;
  player.getComponent = () => ({
    getEquipment: () => held,
    setEquipment(_slot, item) {
      if (!paymentAllowed) return false;
      held = item;
      return true;
    }
  });
  befriend(player, pet, typeId);
  assert.equal(tameAttempts, 0);
  paymentAllowed = true;
  befriend(player, pet, typeId);
  assert.equal(tameAttempts, 1);
  assert.equal(held, treat);
  assert.equal(locate(player), undefined);
  allowBond = true;
  befriend(player, pet, typeId);
  assert.equal(tameAttempts, 2);
  assert.equal(held, undefined);
  assert.equal(locate(player), pet);
});

test("malformed saved locations leave recall and status usable", async () => {
  const { addPlayer, world, summonOrRecall, companionStatus, warnings } = start();
  const player = addPlayer("owner");
  const messages = [];
  player.sendMessage = message => messages.push(message);
  world.setDynamicProperty("cc:owner-link:owner", "unloaded");
  for (const data of ["{", "null", '{"dim":"overworld","pos":{"x":"bad"}}']) {
    world.setDynamicProperty("cc:owner-link:owner:spot", data);
    await summonOrRecall(player);
    companionStatus(player);
  }
  assert.equal(messages.length, 6);
  assert.match(messages[0], /Return to where you last saw them/);
  assert.match(messages[1], /No companion location/);
  assert.deepEqual(warnings, []);
});
