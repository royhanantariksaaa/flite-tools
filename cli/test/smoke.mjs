import assert from "node:assert/strict";
import fs from "node:fs";
import Module from "node:module";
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
  // 1. VCS (4 Flite-powered kinds)
  const vcsRoot = path.join(tmp, "vcs");
  const vcsArch = initProject(vcsRoot, "vcs");
  assert.equal(Object.keys(vcsArch.kinds).length, 4);
  assert.ok(fs.existsSync(path.join(vcsRoot, "src/Boot/ServerBoot.server.luau")));
  assert.ok(fs.existsSync(path.join(vcsRoot, "src/Boot/ClientBoot.client.luau")));
  makeKind(vcsRoot, vcsArch, "service", "Economy");
  makeKind(vcsRoot, vcsArch, "controller", "HUD");
  makeKind(vcsRoot, vcsArch, "view", "Shop");
  const vcsProj = compileProjectJson(vcsRoot, vcsArch);
  assert.equal(vcsProj.tree.ServerScriptService.Services.EconomyService.$path, "src/Services/EconomyService.luau");
  assert.equal(vcsProj.tree.StarterPlayer.StarterPlayerScripts.Controllers.HUDController.$path, "src/Controllers/HUDController.luau");
  assert.equal(vcsProj.tree.ReplicatedStorage.Views.ShopView.$path, "src/Views/ShopView.luau");
  const econSrc = fs.readFileSync(path.join(vcsRoot, "src/Services/EconomyService.luau"), "utf8");
  assert.ok(econSrc.includes('Flite.server("EconomyService"'), "VCS service must use Flite.server");

  // 2. Feature-Sliced (5 Flite-powered kinds, colocated)
  const fsRoot = path.join(tmp, "fs");
  const fsArch = initProject(fsRoot, "feature-sliced");
  assert.equal(Object.keys(fsArch.kinds).length, 5);
  makeKind(fsRoot, fsArch, "feature", "Obby");
  const fsProj = compileProjectJson(fsRoot, fsArch);
  assert.equal(fsProj.tree.ReplicatedStorage.Features.Obby.$path, "src/Features/Obby/ObbyShared.luau");
  assert.equal(fsProj.tree.ServerScriptService.Features.Obby.$path, "src/Features/Obby/ObbyServer.luau");
  assert.equal(fsProj.tree.StarterPlayer.StarterPlayerScripts.Features.Obby.$path, "src/Features/Obby/ObbyClient.luau");
  // Verify sourcemap.json was automatically generated for Luau LSP
  const fsSourcemap = JSON.parse(fs.readFileSync(path.join(fsRoot, "sourcemap.json"), "utf8"));
  assert.equal(fsSourcemap.className, "DataModel");
  const rsNode = fsSourcemap.children.find((c) => c.name === "ReplicatedStorage");
  const featuresNode = rsNode.children.find((c) => c.name === "Features");
  const obbyNode = featuresNode.children.find((c) => c.name === "Obby");
  assert.equal(obbyNode.className, "ModuleScript");
  assert.deepEqual(obbyNode.filePaths, ["src/Features/Obby/ObbyShared.luau"]);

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
    filePath: "src/Weapons/{{Name}}/Hitbox.luau",
    target: "ServerScriptService.Weapons.{{Name}}",
    template: "fliteServer",
  });
  makeKind(custRoot, custArch, "weapon", "Excalibur");
  const custProj = compileProjectJson(custRoot, custArch);
  assert.equal(custProj.tree.ReplicatedStorage.Weapons.Excalibur.$path, "src/Weapons/Excalibur/Config.luau");
  assert.equal(custProj.tree.ServerScriptService.Weapons.Excalibur.$path, "src/Weapons/Excalibur/Hitbox.luau");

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
  fs.mkdirSync(path.join(vcsRoot, "src/Hazards"), { recursive: true });
  fs.writeFileSync(
    path.join(vcsRoot, "src/Hazards/Lava.luau"),
    `CollectionService:GetTagged("KillBrick")\n`,
    "utf8"
  );
  const { outFull } = generateFliteTypes(vcsRoot, vcsArch);
  const typesText = fs.readFileSync(outFull, "utf8");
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

  // 9. Bundled Tween library + Custom .flite/templates override + Weave UI template
  const kitRoot = path.join(tmp, "kit");
  const kitArch = initProject(kitRoot, "vcs");
  const kitRes = installStarterLibraries(kitRoot, kitArch, ["Tween", "Promise"]);
  assert.equal(kitRes.installed.length, 2);
  assert.ok(fs.existsSync(path.join(kitRoot, "src/Libraries/Tween.luau")));
  assert.ok(fs.existsSync(path.join(kitRoot, "src/Libraries/Promise.luau")));
  makeKind(kitRoot, kitArch, "view", "Scoreboard");
  const sbSrc = fs.readFileSync(path.join(kitRoot, "src/Views/ScoreboardView.luau"), "utf8");
  assert.ok(sbSrc.includes("ReplicatedStorage.Libraries.Weave"), "UI template must use Weave");

  const ejected = ejectTemplate(kitRoot, "service");
  fs.writeFileSync(ejected.outFull, "-- CUSTOM HEADER {{Name}}\nreturn {}\n", "utf8");
  makeKind(kitRoot, kitArch, "service", "Combat");
  const combatSrc = fs.readFileSync(path.join(kitRoot, "src/Services/CombatService.luau"), "utf8");
  assert.ok(combatSrc.includes("-- CUSTOM HEADER Combat"));

  // 10. Flite boot routing + Flite unit indexer across Feature-Sliced (server/client/shared, states, exposed methods, FliteTypes)
  const fliteRoot = path.join(tmp, "flite-fs");
  const fliteArch = initProject(fliteRoot, "feature-sliced");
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
  assert.equal(depPlan.needsManual.length, 0, "all Flite runtime deps including Promise & Tween are now bundled");
  fs.mkdirSync(path.join(fliteRoot, "src/Libraries/Echo"), { recursive: true });
  const depPlan2 = installFliteDependencies(fliteRoot, fliteArch, { dryRun: true });
  assert.ok(!depPlan2.planned.some((p) => p.id === "Echo"), "existing deps must be skipped");
  assert.equal(depPlan2.skipped[0].id, "Echo");

  // Also verify Classic uses src/Shared/Libraries for Flite deps
  const classicDeps = installFliteDependencies(classicRoot, classicArch, { dryRun: true });
  assert.ok(classicDeps.planned[0].cmd.endsWith("src/Shared/Libraries/Echo"));

  // 12. Flite type-checking diagnostics (arg type mismatch, arg count, unknown method/unit/state, custom types, multiline, inline, client/server, duplicates, missing allow)
  const origLoad = Module._load;
  Module._load = function (req, parent, isMain) {
    if (req === "vscode") {
      class Position {
        constructor(l, c) { this.line = l; this.character = c; }
      }
      class Range {
        constructor(a, b, c, d) {
          if (a instanceof Position) { this.start = a; this.end = b; }
          else { this.start = new Position(a, b); this.end = new Position(c, d); }
        }
      }
      return {
        Position,
        Range,
        Diagnostic: class { constructor(r, m, s) { this.range = r; this.message = m; this.severity = s; } },
        DiagnosticSeverity: { Error: 0, Warning: 1 },
      };
    }
    return origLoad.apply(this, arguments);
  };
  try {
    // Add custom types, client methods, non-exposed server methods, t.* validators, and duplicate unit to fliteRoot
    fs.writeFileSync(
      path.join(fliteRoot, "src/Features/Coins/Types.luau"),
      [
        'export type Tab = "shop" | "inventory"',
        "export type ItemData = { id: string, qty: number, tag: string? }",
        "return {}",
      ].join("\n"),
      "utf8"
    );
    fs.writeFileSync(
      path.join(fliteRoot, "src/Features/Coins/HUDClient.luau"),
      [
        'return Flite.client("HUD", function(self)',
        "  function self:open(tab: Tab, count: number?)",
        "  end",
        "end)",
      ].join("\n"),
      "utf8"
    );
    fs.writeFileSync(
      path.join(fliteRoot, "src/Features/Coins/ShopServer.luau"),
      [
        'return Flite.server("Shop", function(self)',
        "  function self:secretGrant(player: Player, amount: number)",
        "  end",
        '  self:expose("buy", { args = { "ItemData", t.optional(t.number) } }, function(_self, player, item: ItemData, discount: number?)',
        "  end)",
        "end)",
      ].join("\n"),
      "utf8"
    );
    fs.writeFileSync(
      path.join(fliteRoot, "src/Features/Coins/ShopDupServer.luau"),
      'return Flite.server("Shop", function(self) end)\n',
      "utf8"
    );

    const richRes = generateFliteTypes(fliteRoot, fliteArch);
    const richIdx = richRes.idx;
    const richTypes = fs.readFileSync(richRes.outFull, "utf8");
    assert.equal(richIdx.exportedTypes.get("Tab")?.kind, "union");
    assert.equal(richIdx.exportedTypes.get("ItemData")?.kind, "table");
    assert.equal(richIdx.duplicateUnits.length, 1);
    assert.deepEqual(richIdx.fliteUnits.get("shared:Coins").methods[0].args, ["number"]);
    assert.deepEqual(richIdx.fliteUnits.get("client:HUD").methods[0].args, ["Tab", "number?"]);

    // Verify generated Luau proxy & overloaded context types in FliteTypes.luau
    assert.ok(richTypes.includes('export type Tab = "shop" | "inventory"'));
    assert.ok(richTypes.includes("export type ItemData = {"));
    assert.ok(richTypes.includes("export type CoinsServerProxy = {"));
    assert.ok(richTypes.includes("value: ReactiveState<number>"), "state default 0 should infer ReactiveState<number>");
    assert.ok(richTypes.includes('target: "Coins" | CoinsServerProxy, field: "value"'), "useState should accept both unit name and proxy variable");
    assert.ok(richTypes.includes("update: ((self: CoinsServerProxy, amount: number, cancelToken: any?) -> Promise<number>) & ((amount: number, cancelToken: any?) -> Promise<number>)"));
    assert.ok(richTypes.includes("export type ShopServerProxy = {"));
    assert.ok(!richTypes.match(/export type ShopServerProxy = \{[^}]*secretGrant/), "non-exposed server method must NOT appear on Client ShopServerProxy");
    assert.ok(richTypes.match(/export type ShopServerUnit = \{[^}]*secretGrant/), "non-exposed server method MUST appear on Server ShopServerUnit");
    assert.ok(richTypes.includes("export type HUDClientUnit = {"));
    assert.ok(richTypes.includes("open: (self: HUDClientUnit, tab: Tab, count: number?) -> any"));
    assert.ok(richTypes.includes('((self: any, serverName: "Coins") -> CoinsServerProxy)'));
    assert.ok(richTypes.includes('((self: any, clientName: "HUD") -> HUDClientUnit)'));
    assert.ok(richTypes.includes('((self: any, sharedName: "Coins") -> CoinsSharedProxy)'));

    const req = Module.createRequire(import.meta.url);
    const { analyzeDocument } = req("../../vscode-extension/src/diagnostics.js");

    // 12a. Client-side runtime/structural checks
    const clientSample = [
      'return Flite.client("TestClient", function(self)',
      '  local badUnit = self:useServer("Missing")',
      '  local badState = self:useState("Coins", "typo")',
      "end)",
    ].join("\n");
    const clientDiags = analyzeDocument(
      { uri: { fsPath: path.join(fliteRoot, "src/Features/Coins/TestClient.luau") }, getText: () => clientSample },
      richIdx
    );
    assert.deepEqual(clientDiags.map((d) => d.code).sort(), ["flite/unknown-state", "flite/unknown-unit"]);

    // 12b. Server-side checks: duplicate Flite.server("Shop") + missing `allow` on expose
    const shopSrc = fs.readFileSync(path.join(fliteRoot, "src/Features/Coins/ShopServer.luau"), "utf8");
    const serverDiags = analyzeDocument(
      { uri: { fsPath: path.join(fliteRoot, "src/Features/Coins/ShopServer.luau") }, getText: () => shopSrc },
      richIdx
    );
    assert.deepEqual(serverDiags.map((d) => d.code).sort(), ["flite/duplicate-unit", "flite/missing-allow"]);

    // 12c. Fuzzy "Did you mean?" checks: number??, Number, int, arg=, Flite.perm.allowAlll, duplicate state, wrong-role unit, state typo
    const typoServerSample = [
      'return Flite.server("TypoTest", function(self)',
      '  self:useMapState("coins", 0)',
      '  self:useSignal("coins")',
      '  self:expose("update", {',
      '    args = { "number??", "Number", "int" },',
      '    ratelimit = 1,',
      "    allow = Flite.perm.allowAlll(),",
      "  }, function(_self, player, a, b, c) end)",
      "end)",
    ].join("\n");
    const typoServerDiags = analyzeDocument(
      { uri: { fsPath: path.join(fliteRoot, "src/Features/Coins/TypoServer.luau") }, getText: () => typoServerSample },
      richIdx
    );
    assert.deepEqual(typoServerDiags.map((d) => d.code).sort(), [
      "flite/duplicate-member",
      "flite/invalid-arg-type",
      "flite/invalid-arg-type",
      "flite/invalid-arg-type",
      "flite/unknown-expose-key",
      "flite/unknown-perm",
    ]);
    assert.ok(typoServerDiags.some((d) => d.message.includes('did you mean "number?" or "number"')));
    assert.ok(typoServerDiags.some((d) => d.message.includes('did you mean "rateLimit"')));
    assert.ok(typoServerDiags.some((d) => d.message.includes('did you mean "Flite.perm.allowAll"')));

    const typoClientSample = [
      'return Flite.client("TypoClient", function(self)',
      '  self:useServer("HUD")',
      '  self:useServer("Coin")',
      '  self:useState("Coins", "valeu")',
      "end)",
    ].join("\n");
    const typoClientDiags = analyzeDocument(
      { uri: { fsPath: path.join(fliteRoot, "src/Features/Coins/TypoClient.luau") }, getText: () => typoClientSample },
      richIdx
    );
    assert.ok(typoClientDiags.some((d) => d.message.includes('did you mean self:useClient("HUD")')));
    assert.ok(typoClientDiags.some((d) => d.message.includes('did you mean "Coins"')));
    assert.ok(typoClientDiags.some((d) => d.message.includes('did you mean "value"')));
  } finally {
    Module._load = origLoad;
  }

  console.log("ALL SMOKE TESTS PASSED (v0.4.0: All 5 Flite architectures + full type/custom-type/security diagnostics)");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
