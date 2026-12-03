import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  initProject,
  switchArchitecture,
  makeKind,
  addKindRule,
  compileProjectJson,
  syncProjectJson,
  readArchitectureSafe,
  installStarterLibraries,
  ejectTemplate,
  installFliteDependencies,
} from "../src/engine.mjs";
import { generateFliteTypes } from "../src/indexer.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "flite-smoke-"));

try {
  // 1. VCS (4 kinds)
  const vcsRoot = path.join(tmp, "vcs");
  const vcsArch = initProject(vcsRoot, "vcs");
  assert.equal(Object.keys(vcsArch.kinds).length, 4);
  makeKind(vcsRoot, vcsArch, "service", "Economy");
  makeKind(vcsRoot, vcsArch, "view", "Shop");
  const vcsProj = compileProjectJson(vcsRoot, vcsArch);
  assert.equal(vcsProj.tree.ServerScriptService.Services.EconomyService.$path, "src/Services/EconomyService.server.luau");
  assert.equal(vcsProj.tree.ReplicatedStorage.Views.ShopView.$path, "src/Views/ShopView.luau");

  // 2. Feature-Sliced (2 kinds, colocated)
  const fsRoot = path.join(tmp, "fs");
  const fsArch = initProject(fsRoot, "feature-sliced");
  assert.equal(Object.keys(fsArch.kinds).length, 2);
  makeKind(fsRoot, fsArch, "feature", "Obby");
  const fsProj = compileProjectJson(fsRoot, fsArch);
  assert.equal(fsProj.tree.ReplicatedStorage.Features.Obby.$path, "src/Features/Obby/Obby.luau");
  assert.equal(fsProj.tree.ServerScriptService.Features.Obby.$path, "src/Features/Obby/Obby.server.luau");
  assert.equal(fsProj.tree.StarterPlayer.StarterPlayerScripts.Features.Obby.$path, "src/Features/Obby/Obby.client.luau");
  // Verify sourcemap.json was automatically generated for Luau LSP
  const fsSourcemap = JSON.parse(fs.readFileSync(path.join(fsRoot, "sourcemap.json"), "utf8"));
  assert.equal(fsSourcemap.className, "DataModel");
  const rsNode = fsSourcemap.children.find((c) => c.name === "ReplicatedStorage");
  const featuresNode = rsNode.children.find((c) => c.name === "Features");
  const obbyNode = featuresNode.children.find((c) => c.name === "Obby");
  assert.equal(obbyNode.className, "ModuleScript");
  assert.deepEqual(obbyNode.filePaths, ["src/Features/Obby/Obby.luau"]);

  // 3. Custom + addKindRule
  const custRoot = path.join(tmp, "custom");
  const custArch = initProject(custRoot, "custom");
  addKindRule(custRoot, custArch, {
    name: "weapon",
    label: "Weapon",
    filePath: "src/Weapons/{{Name}}/Config.luau",
    target: "ReplicatedStorage.Weapons.{{Name}}",
  });
  addKindRule(custRoot, custArch, {
    name: "weapon",
    filePath: "src/Weapons/{{Name}}/Hitbox.server.luau",
    target: "ServerScriptService.Weapons.{{Name}}",
    template: "serverScript",
  });
  makeKind(custRoot, custArch, "weapon", "Excalibur");
  const custProj = compileProjectJson(custRoot, custArch);
  assert.equal(custProj.tree.ReplicatedStorage.Weapons.Excalibur.$path, "src/Weapons/Excalibur/Config.luau");
  assert.equal(custProj.tree.ServerScriptService.Weapons.Excalibur.$path, "src/Weapons/Excalibur/Hitbox.server.luau");

  // 4. Switch Architecture (custom -> vcs while keeping custom 'weapon' kind)
  const switched = switchArchitecture(custRoot, "vcs", { keepCustomKinds: true });
  assert.equal(switched.architecture, "vcs");
  assert.equal(Object.keys(switched.kinds).length, 5); // 4 VCS kinds + kept 'weapon'
  assert.ok(switched.kinds.weapon);
  assert.ok(switched.kinds.service);
  assert.ok(fs.existsSync(path.join(custRoot, "src/Weapons/Excalibur/Config.luau")));

  // 5. Backup & Clean Switch Architecture (backs up src/ into .flite-backup/ and starts fresh in ECS)
  const backed = switchArchitecture(custRoot, "ecs", { backup: true });
  assert.equal(backed.architecture, "ecs");
  assert.equal(Object.keys(backed.kinds).length, 3);
  assert.ok(backed._backupDir && fs.existsSync(path.join(backed._backupDir, "src/Weapons/Excalibur/Config.luau")));
  assert.equal(fs.existsSync(path.join(custRoot, "src/Weapons")), false);
  assert.equal(fs.existsSync(path.join(custRoot, "src/Libraries")), true);

  // 6. Project Indexer & FliteTypes.luau codegen
  fs.mkdirSync(path.join(vcsRoot, "src/UI"), { recursive: true });
  fs.writeFileSync(
    path.join(vcsRoot, "src/UI/Theme.luau"),
    `local Theme = UI.css({ rules = { [".hud-pill"] = { BackgroundTransparency = 0.1 }, [".title"] = { TextSize = 18 } } })\nlocal coins = Sync.playerStore("Obby_Coins", 0)\nCollectionService:GetTagged("KillBrick")\n`,
    "utf8"
  );
  const { outFull, idx } = generateFliteTypes(vcsRoot, vcsArch);
  const typesText = fs.readFileSync(outFull, "utf8");
  assert.ok(idx.cssClasses.has("hud-pill") && idx.cssClasses.has("title"));
  assert.ok(typesText.includes('export type CssClass = "hud-pill" | "title"'));
  assert.ok(typesText.includes('export type StoreName = "Obby_Coins"'));
  assert.ok(typesText.includes('export type TagName = "KillBrick"'));
  assert.ok(typesText.includes('export type ServiceName = "Economy"'));

  // 7. Edge cases: manual helper file fallback, skip-unchanged writes, init.luau sourcemap, invalid JSON safety
  fs.writeFileSync(path.join(fsRoot, "src/Features/Obby/Utils.luau"), "return {}\n", "utf8");
  fs.mkdirSync(path.join(fsRoot, "src/Libraries/MyPkg"), { recursive: true });
  fs.writeFileSync(path.join(fsRoot, "src/Libraries/MyPkg/init.luau"), "return {}\n", "utf8");
  const firstSync = syncProjectJson(fsRoot, fsArch);
  assert.equal(firstSync.changed, true);
  assert.equal(firstSync.proj.tree.ReplicatedStorage.Features.Obby.Utils.$path, "src/Features/Obby/Utils.luau");
  const secondSync = syncProjectJson(fsRoot, fsArch);
  assert.equal(secondSync.changed, false); // skip-unchanged disk write verified!
  const libsNode = firstSync.sourcemap.children
    .find((c) => c.name === "ReplicatedStorage")
    .children.find((c) => c.name === "Libraries");
  const myPkgNode = libsNode.children.find((c) => c.name === "MyPkg");
  assert.equal(myPkgNode.className, "ModuleScript");
  assert.deepEqual(myPkgNode.filePaths, ["src/Libraries/MyPkg/init.luau"]);

  // Invalid architecture.json does not throw
  fs.writeFileSync(path.join(fsRoot, "architecture.json"), "{ invalid json", "utf8");
  const safeRes = readArchitectureSafe(fsRoot);
  assert.equal(safeRes.arch, null);
  assert.ok(safeRes.error);

  // 8. Classic preset FliteTypes.luau path & target collision warning
  const classicRoot = path.join(tmp, "classic");
  const classicArch = initProject(classicRoot, "classic");
  const classicTypes = generateFliteTypes(classicRoot, classicArch);
  assert.equal(classicTypes.outRel, "src/Shared/Libraries/FliteTypes.luau");
  assert.ok(fs.existsSync(path.join(classicRoot, "src/Shared/Libraries/FliteTypes.luau")));

  const colRoot = path.join(tmp, "collision");
  const colArch = initProject(colRoot, "custom");
  addKindRule(colRoot, colArch, { name: "a", filePath: "src/A/{{Name}}.luau", target: "ReplicatedStorage.Dup.{{Name}}" });
  addKindRule(colRoot, colArch, { name: "b", filePath: "src/B/{{Name}}.luau", target: "ReplicatedStorage.Dup.{{Name}}" });
  makeKind(colRoot, colArch, "a", "Hero");
  makeKind(colRoot, colArch, "b", "Hero");
  const colSync = syncProjectJson(colRoot, colArch);
  assert.equal(colSync.collisions.length, 1);
  assert.equal(colSync.collisions[0].target, "ReplicatedStorage.Dup.Hero");

  // 9. Starter Library Kit + Custom .flite/templates override
  const kitRoot = path.join(tmp, "kit");
  const kitArch = initProject(kitRoot, "vcs");
  const kitRes = installStarterLibraries(kitRoot, kitArch, ["UI", "Net", "Sync", "Tween"]);
  assert.equal(kitRes.installed.length, 4);
  assert.ok(fs.existsSync(path.join(kitRoot, "src/Libraries/UI.luau")));
  assert.ok(fs.existsSync(path.join(kitRoot, "src/Libraries/Net.luau")));

  const ejected = ejectTemplate(kitRoot, "service");
  fs.writeFileSync(ejected.outFull, "-- CUSTOM HEADER {{Name}}\nreturn {}\n", "utf8");
  makeKind(kitRoot, kitArch, "service", "Combat");
  const combatSrc = fs.readFileSync(path.join(kitRoot, "src/Services/CombatService.server.luau"), "utf8");
  assert.ok(combatSrc.includes("-- CUSTOM HEADER Combat"));

  // 10. Flite preset + Flite unit indexer (server/client/shared, states, exposed methods, FliteTypes)
  const fliteRoot = path.join(tmp, "flite");
  const fliteArch = initProject(fliteRoot, "flite");
  assert.ok(fs.existsSync(path.join(fliteRoot, "src/Boot/ServerBoot.server.luau")));
  assert.ok(fs.existsSync(path.join(fliteRoot, "src/Boot/ClientBoot.client.luau")));
  makeKind(fliteRoot, fliteArch, "feature", "Coins");
  const fliteProj = fs.readFileSync(path.join(fliteRoot, "default.project.json"), "utf8");
  assert.equal((fliteProj.match(/ServerBoot\.server\.luau/g) || []).length, 1, "ServerBoot must be mounted exactly once");
  assert.equal((fliteProj.match(/ClientBoot\.client\.luau/g) || []).length, 1, "ClientBoot must be mounted exactly once");
  assert.ok(fs.existsSync(path.join(fliteRoot, "src/Features/Coins/CoinsServer.luau")));
  assert.ok(fs.existsSync(path.join(fliteRoot, "src/Features/Coins/CoinsClient.luau")));
  assert.ok(fs.existsSync(path.join(fliteRoot, "src/Features/Coins/CoinsShared.luau")));
  syncProjectJson(fliteRoot, fliteArch);
  const fliteSync = generateFliteTypes(fliteRoot, fliteArch);
  const fliteTypes = fs.readFileSync(path.join(fliteRoot, "src/Libraries/FliteTypes.luau"), "utf8");
  assert.ok(fliteTypes.includes('export type FliteServerName = "Coins"'));
  assert.ok(fliteTypes.includes('export type FliteClientName = "Coins"'));
  assert.ok(fliteTypes.includes('export type FliteSharedName = "Coins"'));
  const coinsServer = fliteSync.idx.fliteUnits.get("server:Coins");
  const coinsClient = fliteSync.idx.fliteUnits.get("client:Coins");
  const coinsShared = fliteSync.idx.fliteUnits.get("shared:Coins");
  assert.ok(coinsServer && coinsClient && coinsShared, "All 3 Flite roles for Coins should be indexed without collision");
  assert.equal(coinsServer.states[0]?.name, "value");
  assert.equal(coinsServer.methods[0]?.name, "update");
  assert.deepEqual(coinsServer.methods[0]?.args, ["number"]);
  assert.equal(coinsShared.methods[0]?.name, "compute");

  // 11. Flite dependency planner (dry-run only: no network in tests)
  const depPlan = installFliteDependencies(fliteRoot, fliteArch, { dryRun: true });
  assert.deepEqual(depPlan.planned.map((p) => p.id), ["Echo", "Weave", "Flite"]);
  assert.ok(depPlan.planned[0].cmd.endsWith("src/Libraries/Echo"));
  assert.ok(depPlan.needsManual.some((m) => m.startsWith("Promise")));
  fs.mkdirSync(path.join(fliteRoot, "src/Libraries/Echo"), { recursive: true });
  const depPlan2 = installFliteDependencies(fliteRoot, fliteArch, { dryRun: true });
  assert.ok(!depPlan2.planned.some((p) => p.id === "Echo"), "existing deps must be skipped");
  assert.equal(depPlan2.skipped[0].id, "Echo");

  console.log("ALL SMOKE TESTS PASSED (v0.4.0: VCS, Feature-Sliced, Flite, Custom, Classic, Collisions, Starter Kit, Custom Templates, Flite deps)");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
