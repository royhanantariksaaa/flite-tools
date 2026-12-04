#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { spawn } from "node:child_process";
import { stdin as input, stdout as output } from "node:process";
import {
  ARCH_FILE,
  PRESETS,
  readArchitecture,
  compileProjectJson,
  syncProjectJson,
  initProject,
  switchArchitecture,
  makeKind,
  addKindRule,
  installFliteDependencies,
} from "../src/engine.mjs";
import { generateFliteTypes } from "../src/indexer.mjs";

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      pos.push(a);
    }
  }
  return { pos, flags };
}

function getRoot(flags) {
  return path.resolve(flags.dir || process.cwd());
}

function requireArch(root) {
  const arch = readArchitecture(root);
  if (!arch) {
    console.error(`No ${ARCH_FILE} found in ${root}. Run "flite init" first.`);
    process.exit(1);
  }
  return arch;
}

async function cmdInit(pos, flags) {
  const root = getRoot(flags);
  const keys = Object.keys(PRESETS);
  let chosen = pos[0];

  if (!chosen) {
    const rl = readline.createInterface({ input, output });
    console.log("\nInitialize a new Flite project — choose an architecture:\n");
    keys.forEach((k, i) => console.log(`  [${i + 1}] ${k.padEnd(15)} — ${PRESETS[k].description}`));
    const ans = (await rl.question(`\nSelect (1-${keys.length}) [1]: `)).trim();
    rl.close();
    chosen = keys[(ans ? Number(ans) - 1 : 0)] || "feature-sliced";
  }

  const arch = initProject(root, chosen, flags.name);
  generateFliteTypes(root, arch);
  console.log(`Initialized new Flite project (${chosen}) in ${root}`);
  console.log(`Available "make" kinds (${Object.keys(arch.kinds).length}): ${Object.keys(arch.kinds).join(", ")}`);
  if (!flags["no-deps"]) {
    console.log("\nAdding Flite runtime dependencies (use --no-deps to skip)...");
    cmdDeps({ ...flags, dir: root });
  }
}

async function cmdSwitch(pos, flags) {
  const root = getRoot(flags);
  const current = requireArch(root);
  const keys = Object.keys(PRESETS);
  let chosen = pos[0];
  let clean = !!flags.clean;
  let backup = !!flags.backup;

  if (!chosen) {
    const rl = readline.createInterface({ input, output });
    console.log(`\nCurrent architecture: ${current.architecture}\nSwitch to:\n`);
    keys.forEach((k, i) => console.log(`  [${i + 1}] ${k.padEnd(15)} — ${PRESETS[k].description}`));
    const ans = (await rl.question(`\nSelect (1-${keys.length}): `)).trim();
    chosen = keys[Number(ans) - 1] || ans;
    if (!flags.clean && !flags.backup) {
      console.log("\nHow should existing src/ files be handled?");
      console.log("  [1] Keep existing src/ files");
      console.log("  [2] Backup to .flite-backup/ & clean switch (Recommended)");
      console.log("  [3] Delete src/ permanently & clean switch");
      const modeAns = (await rl.question("Select (1-3) [1]: ")).trim();
      if (modeAns === "2") backup = true;
      else if (modeAns === "3") clean = true;
    }
    rl.close();
  }

  const arch = switchArchitecture(root, chosen, { keepCustomKinds: !!flags["keep-custom"], clean, backup });
  console.log(`Switched project architecture: ${current.architecture} -> ${chosen}`);
  if (arch._backupDir) console.log(`Backup saved to: ${arch._backupDir}`);
  else if (clean) console.log(`Cleared existing src/ files.`);
  console.log(`Available "make" kinds (${Object.keys(arch.kinds).length}): ${Object.keys(arch.kinds).join(", ")}`);
}

async function cmdMake(pos, flags) {
  const root = getRoot(flags);
  const arch = requireArch(root);
  const keys = Object.keys(arch.kinds || {});
  if (!keys.length) {
    console.error(`No kinds defined in ${ARCH_FILE}. Run "flite add-kind" first.`);
    process.exit(1);
  }

  let kind = pos[0];
  let name = pos[1];
  if (!kind || !name) {
    const rl = readline.createInterface({ input, output });
    if (!kind) {
      console.log(`\nArchitecture: ${arch.architecture} (${keys.length} make options)\n`);
      keys.forEach((k, i) => console.log(`  [${i + 1}] ${k.padEnd(15)} — ${arch.kinds[k].label || ""}`));
      const ans = (await rl.question(`\nWhat do you want to create? (1-${keys.length}): `)).trim();
      kind = keys[Number(ans) - 1] || ans;
    }
    if (!arch.kinds[kind]) {
      rl.close();
      console.error(`Unknown kind "${kind}". Available: ${keys.join(", ")}`);
      process.exit(1);
    }
    if (!name) name = (await rl.question(`Name for this ${kind}: `)).trim();
    rl.close();
  }

  const { created, skipped } = makeKind(root, arch, kind, name, { force: !!flags.force });
  generateFliteTypes(root, arch);
  for (const c of created) console.log(`  create ${c.relPath}  ->  ${c.target}`);
  for (const s of skipped) console.log(`  skip   ${s.relPath} (exists; use --force)`);
  console.log(`Synced default.project.json & FliteTypes.luau (${arch.architecture})`);
}

async function cmdAddKind(flags) {
  const root = getRoot(flags);
  const arch = requireArch(root);
  let { name, label, path: filePath, target, template } = flags;

  if (!name || !filePath || !target) {
    const rl = readline.createInterface({ input, output });
    name = name || (await rl.question("Kind name (e.g. weapon, npc, manager): ")).trim();
    label = label || (await rl.question("Short description: ")).trim();
    filePath = filePath || (await rl.question("File path pattern (use {{Name}}): ")).trim();
    target = target || (await rl.question("Roblox DataModel target (e.g. ServerScriptService.Weapons.{{Name}}): ")).trim();
    rl.close();
  }

  const updated = addKindRule(root, arch, { name, label, filePath, target, template });
  console.log(`Updated kind "${name}" in ${ARCH_FILE} (total kinds: ${Object.keys(updated.kinds).length})`);
}

function cmdList(flags) {
  const root = getRoot(flags);
  const arch = requireArch(root);
  const keys = Object.keys(arch.kinds || {});
  console.log(`\nArchitecture: ${arch.architecture} (${keys.length} make kinds)\n`);
  for (const k of keys) {
    console.log(`  flite make ${k} <Name>  — ${arch.kinds[k].label || ""}`);
    for (const f of arch.kinds[k].files || []) {
      console.log(`    ${f.path}  ->  ${f.target}`);
    }
  }
  console.log("");
}

function cmdDev(flags) {
  const root = getRoot(flags);
  let arch = requireArch(root);
  syncProjectJson(root, arch);
  console.log(`[flite dev] Watching ${root} (${arch.architecture})...`);

  let timer = null;
  const trigger = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        arch = requireArch(root);
        syncProjectJson(root, arch);
        console.log(`[flite dev] Recompiled default.project.json`);
      } catch (err) {
        console.error(`[flite dev] Sync error:`, err.message);
      }
    }, 150);
  };

  const srcDir = path.join(root, "src");
  fs.mkdirSync(srcDir, { recursive: true });
  fs.watch(srcDir, { recursive: true }, trigger);
  fs.watch(path.join(root, ARCH_FILE), trigger);

  if (!flags["no-argon"]) {
    const child = spawn("argon", ["serve"], { cwd: root, stdio: "inherit", shell: true });
    child.on("error", () => console.log(`[flite dev] argon not found on PATH; running project.json watcher only.`));
  }
}

function cmdDeps(flags) {
  const root = getRoot(flags);
  const arch = requireArch(root);
  const res = installFliteDependencies(root, arch, {
    dryRun: !!flags["dry-run"],
    includeOptional: !!flags["with-weavekit"],
  });
  for (const p of res.planned) console.log(`  ${res.dryRun ? "would run" : "added"}  ${p.cmd}`);
  for (const s of res.skipped) console.log(`  skip     ${s.id} (${s.reason}: ${s.rel})`);
  for (const e of res.errors) console.error(`  error    ${e.id}: ${e.message}`);
  if (res.needsManual.length) {
    console.log("\nStill needed manually:");
    for (const m of res.needsManual) console.log(`  - ${m}`);
  } else if (!res.dryRun && !res.errors.length) {
    console.log("\nAll Flite runtime dependencies (Echo, Weave, Flite, Tween, Promise) are installed!");
  }
  if (res.errors.length) process.exit(1);
}

function cmdHelp() {
  console.log(`
flite — Schema-driven Roblox Architecture Scaffolder & Generator

Commands:
  flite init [preset] [--dir <path>]     Initialize a new Roblox project with chosen architecture
                                            Presets: feature-sliced, vcs, ecs, classic, custom
  flite switch [preset] [--backup|--clean] [--keep-custom]  Switch architecture (keep, backup, or clear src/)
  flite make [kind] [Name] [--force]     Generate files for a kind (adapts to architecture.json)
  flite add-kind [flags]                 Add a custom class/file rule to architecture.json
  flite list                             List active architecture & make kinds
  flite sync [--dry-run]                 Compile default.project.json from architecture.json
  flite types                            Generate src/Libraries/FliteTypes.luau from project index
  flite deps [--dry-run] [--with-weavekit]  Add Flite runtime deps (Echo, Weave, Flite) as git submodules
  flite dev [--no-argon]                 Watch files, auto-sync project.json, and run argon serve
`);
}

async function main() {
  const { pos, flags } = parseArgs(process.argv.slice(2));
  const cmd = pos[0] || "help";
  const rest = pos.slice(1);

  if (cmd === "init") return cmdInit(rest, flags);
  if (cmd === "switch") return cmdSwitch(rest, flags);
  if (cmd === "make") return cmdMake(rest, flags);
  if (cmd === "add-kind") return cmdAddKind(flags);
  if (cmd === "list") return cmdList(flags);
  if (cmd === "dev") return cmdDev(flags);
  if (cmd === "deps") return cmdDeps(flags);
  if (cmd === "types") {
    const root = getRoot(flags);
    const arch = requireArch(root);
    const { outRel, idx } = generateFliteTypes(root, arch);
    console.log(
      `Generated ${outRel} (${idx.fliteUnits.size} Flite units, ${idx.tags.size} tags)`
    );
    return;
  }
  if (cmd === "sync") {
    const root = getRoot(flags);
    const arch = requireArch(root);
    if (flags["dry-run"]) console.log(JSON.stringify(compileProjectJson(root, arch), null, 2));
    else {
      syncProjectJson(root, arch);
      generateFliteTypes(root, arch);
      console.log(`Synced default.project.json & FliteTypes.luau (${arch.architecture})`);
    }
    return;
  }
  cmdHelp();
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
