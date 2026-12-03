// Core schema-driven engine for Flite CLI & VS Code extension
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

// Runtime dependencies Flite requires under ReplicatedStorage.Libraries (per flite-rbx README).
// Promise is NOT listed: the README only says "provide Promise" without a canonical source.
export const FLITE_DEPENDENCIES = [
  { id: "Echo", url: "https://github.com/royhanantariksaaa/echo-rbx.git" },
  { id: "Weave", url: "https://github.com/royhanantariksaaa/weave-rbx.git" },
  { id: "WeaveKit", url: "https://github.com/royhanantariksaaa/weavekit-rbx.git", optional: true },
  { id: "Flite", url: "https://github.com/royhanantariksaaa/flite-rbx.git" },
];

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ARCH_FILE = "architecture.json";
export const STARTER_LIBRARIES = [
  { id: "UI", file: "UI.luau", desc: "Declarative reactive UI + signals + UI.css + ParticleEmitter2D" },
  { id: "Net", file: "Net.luau", desc: "Typed, validated RemoteFunction & RemoteEvent wrapper" },
  { id: "Sync", file: "Sync.luau", desc: "Server-authoritative per-player stores (requires Net + UI)" },
  { id: "Tween", file: "Tween.luau", desc: "Fast SoA tween scheduler for UI.State, tables & Instances" },
];

export const TEMPLATES = {
  sharedModule: `--!strict
local {{Name}} = {}

return {{Name}}
`,
  featureContract: `--!strict
local ReplicatedStorage = game:GetService("ReplicatedStorage")
-- local Net = require(ReplicatedStorage.Libraries.Net)
-- local Sync = require(ReplicatedStorage.Libraries.Sync)

local {{Name}} = {}

return {{Name}}
`,
  serverScript: `--!strict
local ReplicatedStorage = game:GetService("ReplicatedStorage")

print("[{{Name}}] Server initialized")
`,
  clientScript: `--!strict
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local player = Players.LocalPlayer
print("[{{Name}}] Client initialized for", player.Name)
`,
  service: `--!strict
local {{Name}}Service = {}

function {{Name}}Service.init()
\t-- Wire dependencies here
end

function {{Name}}Service.start()
\tprint("[{{Name}}Service] Started")
end

{{Name}}Service.init()
{{Name}}Service.start()
`,
  controller: `--!strict
local Players = game:GetService("Players")

local {{Name}}Controller = {}

function {{Name}}Controller.start()
\tprint("[{{Name}}Controller] Started for", Players.LocalPlayer.Name)
end

{{Name}}Controller.start()
`,
  uiView: `--!strict
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local UI = require(ReplicatedStorage.Libraries.UI)

export type Props = {}

return function(scope: UI.Scope, _props: Props): UI.Element
\treturn UI.Box({
\t\tname = "{{Name}}",
\t\tcenter = true,
\t\twidth = 320,
\t\theight = 180,
\t\tbg = Color3.fromRGB(20, 26, 40),
\t\tcorner = 14,
\t}, {
\t\tUI.Text({
\t\t\ttext = "{{Name}}",
\t\t\tcenter = true,
\t\t\ttextSize = 20,
\t\t\tbold = true,
\t\t\tautoSize = Enum.AutomaticSize.XY,
\t\t}),
\t})
end
`,
  uiStory: `--!strict
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local UI = require(ReplicatedStorage.Libraries.UI)

return function(target: Instance)
\treturn UI.mount(target, { name = "{{Name}}Story" }, function(scope)
\t\treturn UI.Text({
\t\t\ttext = "{{Name}} Preview",
\t\t\tcenter = true,
\t\t\ttextSize = 22,
\t\t\tbold = true,
\t\t\tautoSize = Enum.AutomaticSize.XY,
\t\t})
\tend)
end
`,
  ecsComponent: `--!strict
export type {{Name}} = {
\tvalue: number,
}

return function(initial: number?): {{Name}}
\treturn { value = initial or 0 }
end
`,
  ecsSystem: `--!strict
local RunService = game:GetService("RunService")

RunService.Heartbeat:Connect(function(_dt: number)
\t-- Process entities with matching components
end)
`,
  fliteServer: `--!strict
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local Flite = require(ReplicatedStorage.Libraries.Flite)

return Flite.server("{{Name}}", function(self: Flite.Server)
\tlocal value = self:useMapState("value", 0)

\tself:onPlayerAdded(function(player)
\t\tvalue:set(player, 0)
\tend)

\tself:expose("update", {
\t\targs = { "number" },
\t\tallow = Flite.perm.allowAll(),
\t}, function(_self, player, amount)
\t\tvalue:set(player, amount)
\t\treturn value:get(player)
\tend)
end)
`,
  fliteClient: `--!strict
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local Flite = require(ReplicatedStorage.Libraries.Flite)

return Flite.client("{{Name}}", function(self: Flite.Client)
\tlocal serverUnit = self:use("{{Name}}")
\tlocal value = self:useState("{{Name}}", "value")

\tself:onStart(function()
\t\tself:Observe(value, function(nextValue)
\t\t\tprint("[{{Name}}]", nextValue)
\t\tend)
\t\tlocal _ = serverUnit
\tend)
end)
`,
  fliteShared: `--!strict
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local Flite = require(ReplicatedStorage.Libraries.Flite)

return Flite.shared("{{Name}}", function(self: Flite.Shared)
\tself:expose("compute", function(_self, input: number)
\t\treturn input
\tend)
end)
`,
  fliteServerBoot: `--!strict
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ServerScriptService = game:GetService("ServerScriptService")
local Flite = require(ReplicatedStorage.Libraries.Flite)

Flite.loadModules(ReplicatedStorage:FindFirstChild("SharedUnits"))
Flite.loadModules(ServerScriptService:FindFirstChild("Units"))
Flite.start()
`,
  fliteClientBoot: `--!strict
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local Flite = require(ReplicatedStorage.Libraries.Flite)

Flite.loadModules(ReplicatedStorage:FindFirstChild("SharedUnits"))
Flite.loadModules(Players.LocalPlayer:WaitForChild("PlayerScripts"):FindFirstChild("Units"))
Flite.start()
`,
};

export const PRESETS = {
  "feature-sliced": {
    name: "Feature-Sliced",
    description: "Colocate Shared, Server, and Client per feature folder (2 make kinds)",
    staticRoutes: { "ReplicatedStorage.Libraries": "src/Libraries" },
    kinds: {
      feature: {
        label: "Feature (Shared contract + Server + Client in one folder)",
        files: [
          { path: "src/Features/{{Name}}/{{Name}}.luau", target: "ReplicatedStorage.Features.{{Name}}", template: "featureContract" },
          { path: "src/Features/{{Name}}/{{Name}}.server.luau", target: "ServerScriptService.Features.{{Name}}", template: "serverScript" },
          { path: "src/Features/{{Name}}/{{Name}}.client.luau", target: "StarterPlayer.StarterPlayerScripts.Features.{{Name}}", template: "clientScript" },
        ],
      },
      ui: {
        label: "UI Component + Storybook Story",
        files: [
          { path: "src/UI/{{Name}}.luau", target: "ReplicatedStorage.UI.{{Name}}", template: "uiView" },
          { path: "src/UI/{{Name}}.story.luau", target: "ReplicatedStorage.UI.{{Name}}_story", template: "uiStory" },
        ],
      },
    },
  },
  vcs: {
    name: "VCS / MVC (Services, Controllers, Views, Models)",
    description: "Knit/Laravel-style architecture (4 make kinds)",
    staticRoutes: { "ReplicatedStorage.Libraries": "src/Libraries" },
    kinds: {
      service: {
        label: "Service (Server singleton)",
        files: [{ path: "src/Services/{{Name}}Service.server.luau", target: "ServerScriptService.Services.{{Name}}Service", template: "service" }],
      },
      controller: {
        label: "Controller (Client singleton)",
        files: [{ path: "src/Controllers/{{Name}}Controller.client.luau", target: "StarterPlayer.StarterPlayerScripts.Controllers.{{Name}}Controller", template: "controller" }],
      },
      view: {
        label: "View (UI component + Storybook story)",
        files: [
          { path: "src/Views/{{Name}}View.luau", target: "ReplicatedStorage.Views.{{Name}}View", template: "uiView" },
          { path: "src/Views/{{Name}}View.story.luau", target: "ReplicatedStorage.Views.{{Name}}View_story", template: "uiStory" },
        ],
      },
      model: {
        label: "Model (Shared data/schema module)",
        files: [{ path: "src/Models/{{Name}}Model.luau", target: "ReplicatedStorage.Models.{{Name}}Model", template: "sharedModule" }],
      },
    },
  },
  ecs: {
    name: "ECS (Components, Server Systems, Client Systems)",
    description: "Entity-Component-System layout (3 make kinds)",
    staticRoutes: { "ReplicatedStorage.Libraries": "src/Libraries" },
    kinds: {
      component: {
        label: "Component (Shared data struct)",
        files: [{ path: "src/Components/{{Name}}.luau", target: "ReplicatedStorage.Components.{{Name}}", template: "ecsComponent" }],
      },
      system: {
        label: "Server System (Heartbeat processor)",
        files: [{ path: "src/Systems/{{Name}}System.server.luau", target: "ServerScriptService.Systems.{{Name}}System", template: "ecsSystem" }],
      },
      "client-system": {
        label: "Client System (Local Heartbeat processor)",
        files: [{ path: "src/Systems/{{Name}}System.client.luau", target: "StarterPlayer.StarterPlayerScripts.Systems.{{Name}}System", template: "ecsSystem" }],
      },
    },
  },
  classic: {
    name: "Classic (Shared, Server, Client)",
    description: "Standard 3-folder Rojo/Argon layout (3 make kinds)",
    staticRoutes: {
      ReplicatedStorage: "src/Shared",
      ServerScriptService: "src/Server",
      "StarterPlayer.StarterPlayerScripts": "src/Client",
    },
    kinds: {
      shared: {
        label: "Shared ModuleScript",
        files: [{ path: "src/Shared/{{Name}}.luau", target: "ReplicatedStorage.{{Name}}", template: "sharedModule" }],
      },
      server: {
        label: "Server Script",
        files: [{ path: "src/Server/{{Name}}.server.luau", target: "ServerScriptService.{{Name}}", template: "serverScript" }],
      },
      client: {
        label: "Client LocalScript",
        files: [{ path: "src/Client/{{Name}}.client.luau", target: "StarterPlayer.StarterPlayerScripts.{{Name}}", template: "clientScript" }],
      },
    },
  },
  flite: {
    name: "Flite (Architecture-Agnostic)",
    description: "Colocated Flite.server + Flite.client + Flite.shared feature modules",
    staticRoutes: { "ReplicatedStorage.Libraries": "src/Libraries" },
    bootstrapFiles: [
      { path: "src/Boot/ServerBoot.server.luau", template: "fliteServerBoot" },
      { path: "src/Boot/ClientBoot.client.luau", template: "fliteClientBoot" },
    ],
    kinds: {
      feature: {
        label: "Flite Feature (Server + Client + Shared units in one folder)",
        files: [
          { path: "src/Features/{{Name}}/{{Name}}Server.luau", target: "ServerScriptService.Units.{{Name}}", template: "fliteServer" },
          { path: "src/Features/{{Name}}/{{Name}}Client.luau", target: "StarterPlayer.StarterPlayerScripts.Units.{{Name}}", template: "fliteClient" },
          { path: "src/Features/{{Name}}/{{Name}}Shared.luau", target: "ReplicatedStorage.SharedUnits.{{Name}}", template: "fliteShared" },
        ],
      },
      server: {
        label: "Flite Server Unit (Flite.server)",
        files: [{ path: "src/Features/{{Name}}/{{Name}}Server.luau", target: "ServerScriptService.Units.{{Name}}", template: "fliteServer" }],
      },
      client: {
        label: "Flite Client Unit (Flite.client)",
        files: [{ path: "src/Features/{{Name}}/{{Name}}Client.luau", target: "StarterPlayer.StarterPlayerScripts.Units.{{Name}}", template: "fliteClient" }],
      },
      shared: {
        label: "Flite Shared Unit (Flite.shared)",
        files: [{ path: "src/Features/{{Name}}/{{Name}}Shared.luau", target: "ReplicatedStorage.SharedUnits.{{Name}}", template: "fliteShared" }],
      },
      ui: {
        label: "UI View + Storybook preview",
        files: [
          { path: "src/UI/{{Name}}.luau", target: "ReplicatedStorage.UI.{{Name}}", template: "uiView" },
          { path: "src/UI/{{Name}}.story.luau", target: "ReplicatedStorage.UI.{{Name}}.story", template: "uiStory" },
        ],
      },
    },
  },
  custom: {
    name: "Custom Architecture",
    description: "Start clean and define your own classes via 'add-kind'",
    staticRoutes: { "ReplicatedStorage.Libraries": "src/Libraries" },
    kinds: {
      module: {
        label: "Shared Module (starter kind — add more with add-kind)",
        files: [{ path: "src/Modules/{{Name}}.luau", target: "ReplicatedStorage.Modules.{{Name}}", template: "sharedModule" }],
      },
    },
  },
};

const SERVICE_CLASSES = {
  ReplicatedStorage: "ReplicatedStorage",
  ServerScriptService: "ServerScriptService",
  ServerStorage: "ServerStorage",
  StarterPlayer: "StarterPlayer",
  StarterPlayerScripts: "StarterPlayerScripts",
  StarterCharacterScripts: "StarterCharacterScripts",
  StarterGui: "StarterGui",
  Workspace: "Workspace",
};

function toPosix(p) {
  return p.split(path.sep).join("/");
}

function walkFiles(dir, root) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, root));
    else out.push(toPosix(path.relative(root, full)));
  }
  return out;
}

function patternToRegex(pattern) {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  let seen = false;
  const rx = escaped.replace(/\\\{\\\{Name\\\}\\\}/g, () => {
    if (!seen) {
      seen = true;
      return "([A-Za-z_][A-Za-z0-9_]*)";
    }
    return "\\1";
  });
  return new RegExp("^" + rx + "$");
}

function insertTreePath(tree, dotPath, fsPath) {
  const segments = dotPath.split(".").filter(Boolean);
  let node = tree;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const isLast = i === segments.length - 1;
    if (!node[seg]) {
      node[seg] = {};
      if (SERVICE_CLASSES[seg]) node[seg].$className = SERVICE_CLASSES[seg];
      else if (!isLast) node[seg].$className = "Folder";
    }
    if (isLast) node[seg].$path = fsPath;
    else node = node[seg];
  }
}

function writeIfChanged(filePath, content) {
  if (fs.existsSync(filePath)) {
    try {
      if (fs.readFileSync(filePath, "utf8") === content) return false;
    } catch {}
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
  return true;
}

export function readArchitectureSafe(root) {
  const p = path.join(root, ARCH_FILE);
  if (!fs.existsSync(p)) return { arch: null, error: null };
  try {
    return { arch: JSON.parse(fs.readFileSync(p, "utf8")), error: null };
  } catch (err) {
    return { arch: null, error: err instanceof Error ? err.message : String(err) };
  }
}

export function readArchitecture(root) {
  return readArchitectureSafe(root).arch;
}

export function writeArchitecture(root, arch) {
  writeIfChanged(path.join(root, ARCH_FILE), JSON.stringify(arch, null, 2) + "\n");
}

export function compileProjectJson(root, arch) {
  const tree = { $className: "DataModel" };

  for (const [dotTarget, relFolder] of Object.entries(arch.staticRoutes || {})) {
    if (fs.existsSync(path.join(root, relFolder))) {
      insertTreePath(tree, dotTarget, relFolder);
    }
  }

  const allFiles = walkFiles(path.join(root, "src"), root);
  const compiledPatterns = [];
  for (const kindDef of Object.values(arch.kinds || {})) {
    for (const f of kindDef.files || []) {
      compiledPatterns.push({ pattern: f.path, regex: patternToRegex(f.path), target: f.target });
    }
  }
  compiledPatterns.sort((a, b) => b.pattern.length - a.pattern.length);

  const staticFolders = Object.values(arch.staticRoutes || {}).map((f) => f.replace(/\/+$/, "") + "/");
  const seenTargets = new Map();
  const collisions = [];

  const recordRoute = (dotPath, relFile) => {
    if (seenTargets.has(dotPath) && seenTargets.get(dotPath) !== relFile) {
      collisions.push({ target: dotPath, first: seenTargets.get(dotPath), second: relFile });
    } else {
      seenTargets.set(dotPath, relFile);
    }
    insertTreePath(tree, dotPath, relFile);
  };

  for (const relFile of allFiles) {
    if (!relFile.endsWith(".luau") && !relFile.endsWith(".lua")) continue;
    if (staticFolders.some((sf) => relFile.startsWith(sf))) continue;
    let matched = false;
    for (const rule of compiledPatterns) {
      const m = relFile.match(rule.regex);
      if (m) {
        recordRoute(rule.target.replace(/\{\{Name\}\}/g, m[1]), relFile);
        matched = true;
        break;
      }
    }
    // Fallback for manually created helper files inside src/ so nothing is silently dropped
    if (!matched) {
      const underSrc = relFile.replace(/^src\//, "");
      const parts = underSrc.split("/");
      const base = stripLuauSuffix(parts.pop());
      const serviceRoot =
        relFile.endsWith(".server.luau") || relFile.endsWith(".server.lua")
          ? "ServerScriptService"
          : relFile.endsWith(".client.luau") || relFile.endsWith(".client.lua")
            ? "StarterPlayer.StarterPlayerScripts"
            : "ReplicatedStorage";
      const dotPath = [serviceRoot, ...parts, base].filter(Boolean).join(".");
      recordRoute(dotPath, relFile);
    }
  }

  return { name: arch.projectName || path.basename(root), tree, _collisions: collisions };
}

function classNameForLuauFile(relPath) {
  if (relPath.endsWith(".server.luau") || relPath.endsWith(".server.lua")) return "Script";
  if (relPath.endsWith(".client.luau") || relPath.endsWith(".client.lua")) return "LocalScript";
  return "ModuleScript";
}

function stripLuauSuffix(filename) {
  return filename
    .replace(/\.(server|client)\.luau$/i, "")
    .replace(/\.(server|client)\.lua$/i, "")
    .replace(/\.luau$/i, "")
    .replace(/\.lua$/i, "");
}

function buildSourcemapFromFs(root, relPath, overrideName) {
  const full = path.join(root, relPath);
  if (!fs.existsSync(full)) return null;
  const stat = fs.statSync(full);

  if (stat.isFile()) {
    return {
      name: overrideName || stripLuauSuffix(path.basename(relPath)),
      className: classNameForLuauFile(relPath),
      filePaths: [toPosix(relPath)],
    };
  }

  const children = [];
  let initFileRel = null;
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const childRel = toPosix(path.join(relPath, entry.name));
    if (entry.isDirectory()) {
      const sub = buildSourcemapFromFs(root, childRel);
      if (sub) children.push(sub);
    } else if (entry.name.endsWith(".luau") || entry.name.endsWith(".lua")) {
      // Rojo/Argon convention: init.luau / init.server.luau / init.client.luau turns the folder itself into a script
      if (/^init(\.(server|client))?\.luau?$/i.test(entry.name)) {
        initFileRel = childRel;
      } else {
        const sub = buildSourcemapFromFs(root, childRel);
        if (sub) children.push(sub);
      }
    }
  }
  const node = {
    name: overrideName || path.basename(relPath),
    className: initFileRel ? classNameForLuauFile(initFileRel) : "Folder",
    ...(initFileRel ? { filePaths: [initFileRel] } : {}),
    ...(children.length ? { children } : {}),
  };
  return node;
}

function projectNodeToSourcemap(root, name, node) {
  const extraChildren = [];
  for (const [k, v] of Object.entries(node)) {
    if (k.startsWith("$") || !v || typeof v !== "object") continue;
    const child = projectNodeToSourcemap(root, k, v);
    if (child) extraChildren.push(child);
  }

  if (node.$path) {
    const built = buildSourcemapFromFs(root, node.$path, name);
    if (built) {
      if (node.$className && !built.filePaths) built.className = node.$className;
      if (extraChildren.length) {
        built.children = [...(built.children || []), ...extraChildren];
      }
      return built;
    }
  }

  return {
    name,
    className: node.$className || "Folder",
    ...(extraChildren.length ? { children: extraChildren } : {}),
  };
}

export function compileSourcemapJson(root, proj) {
  return projectNodeToSourcemap(root, "game", proj.tree);
}

export function syncProjectJson(root, arch) {
  const compiled = compileProjectJson(root, arch);
  const collisions = compiled._collisions || [];
  const proj = { name: compiled.name, tree: compiled.tree };
  const target = path.join(root, "default.project.json");
  const projChanged = writeIfChanged(target, JSON.stringify(proj, null, 2) + "\n");

  const sourcemap = compileSourcemapJson(root, proj);
  const sourcemapTarget = path.join(root, "sourcemap.json");
  const mapChanged = writeIfChanged(sourcemapTarget, JSON.stringify(sourcemap, null, 2) + "\n");

  return { target, proj, sourcemapTarget, sourcemap, collisions, changed: projChanged || mapChanged };
}

export function initProject(root, presetKey, projectName) {
  const preset = PRESETS[presetKey];
  if (!preset) throw new Error(`Unknown preset "${presetKey}".`);
  const arch = {
    architecture: presetKey,
    projectName: projectName || path.basename(root),
    staticRoutes: { ...preset.staticRoutes },
    kinds: structuredClone(preset.kinds),
  };
  writeArchitecture(root, arch);
  for (const relTarget of Object.values(arch.staticRoutes || {})) {
    const fullTarget = path.join(root, relTarget);
    if (/\.(luau|lua)$/i.test(relTarget)) {
      fs.mkdirSync(path.dirname(fullTarget), { recursive: true });
    } else {
      fs.mkdirSync(fullTarget, { recursive: true });
    }
  }
  for (const bf of preset.bootstrapFiles || []) {
    const full = path.join(root, bf.path);
    if (!fs.existsSync(full)) {
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, TEMPLATES[bf.template] || "", "utf8");
    }
  }
  const gitignorePath = path.join(root, ".gitignore");
  if (!fs.existsSync(gitignorePath)) {
    fs.writeFileSync(gitignorePath, "sourcemap.json\n*.rbxl\n*.rbxlx\n.DS_Store\n", "utf8");
  }
  syncProjectJson(root, arch);
  return arch;
}

function makeBackupFolderName(archName) {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `${archName || "project"}-${stamp}`;
}

export function backupProjectFiles(root, archName) {
  const backupRoot = path.join(root, ".flite-backup");
  const backupDir = path.join(backupRoot, makeBackupFolderName(archName));
  fs.mkdirSync(backupDir, { recursive: true });

  for (const item of ["src", ARCH_FILE, "default.project.json"]) {
    const srcPath = path.join(root, item);
    if (fs.existsSync(srcPath)) {
      fs.cpSync(srcPath, path.join(backupDir, item), { recursive: true });
    }
  }
  return backupDir;
}

export function switchArchitecture(root, presetKey, { keepCustomKinds = false, clean = false, backup = false } = {}) {
  const preset = PRESETS[presetKey];
  if (!preset) throw new Error(`Unknown preset "${presetKey}".`);
  const existing = readArchitecture(root);
  const projectName = existing?.projectName || path.basename(root);

  let backupDir = null;
  if (backup) {
    backupDir = backupProjectFiles(root, existing?.architecture);
  }

  if (clean || backup) {
    const srcDir = path.join(root, "src");
    if (fs.existsSync(srcDir)) {
      fs.rmSync(srcDir, { recursive: true, force: true });
    }
  }

  const nextKinds = structuredClone(preset.kinds);
  if (keepCustomKinds && existing?.kinds) {
    const oldPresetKeys = new Set(Object.keys(PRESETS[existing.architecture]?.kinds || {}));
    for (const [k, def] of Object.entries(existing.kinds)) {
      if (!oldPresetKeys.has(k) && !nextKinds[k]) {
        nextKinds[k] = structuredClone(def);
      }
    }
  }

  const arch = {
    architecture: presetKey,
    projectName,
    staticRoutes: { ...preset.staticRoutes },
    kinds: nextKinds,
  };
  writeArchitecture(root, arch);
  for (const relTarget of Object.values(arch.staticRoutes || {})) {
    const fullTarget = path.join(root, relTarget);
    if (/\.(luau|lua)$/i.test(relTarget)) {
      fs.mkdirSync(path.dirname(fullTarget), { recursive: true });
    } else {
      fs.mkdirSync(fullTarget, { recursive: true });
    }
  }
  for (const bf of preset.bootstrapFiles || []) {
    const full = path.join(root, bf.path);
    if (!fs.existsSync(full)) {
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, TEMPLATES[bf.template] || "", "utf8");
    }
  }
  syncProjectJson(root, arch);
  if (backupDir) arch._backupDir = backupDir;
  return arch;
}

function resolveTemplate(root, spec) {
  if (spec.inlineTemplate) return spec.inlineTemplate;
  const tplName = spec.template || "sharedModule";
  const customDir = path.join(root, ".flite", "templates");
  for (const candidate of [tplName, `${tplName}.luau`]) {
    const p = path.join(customDir, candidate);
    if (fs.existsSync(p) && fs.statSync(p).isFile()) {
      return fs.readFileSync(p, "utf8");
    }
  }
  return TEMPLATES[tplName] || TEMPLATES.sharedModule;
}

export function ejectTemplate(root, templateName) {
  const content = TEMPLATES[templateName];
  if (!content) throw new Error(`Unknown built-in template "${templateName}".`);
  const outRel = `.flite/templates/${templateName}.luau`;
  const outFull = path.join(root, outRel);
  fs.mkdirSync(path.dirname(outFull), { recursive: true });
  if (!fs.existsSync(outFull)) {
    fs.writeFileSync(outFull, content, "utf8");
  }
  return { outRel, outFull };
}

function getBundledLibrariesDir() {
  for (const rel of ["../templates/libraries", "../../cli/templates/libraries"]) {
    const p = path.resolve(__dirname, rel);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export function getLibrariesDir(root, arch) {
  const libRoute = arch?.staticRoutes?.["ReplicatedStorage.Libraries"];
  if (libRoute) return libRoute.replace(/\/+$/, "");
  const rsRoute = arch?.staticRoutes?.ReplicatedStorage;
  if (rsRoute) return `${rsRoute.replace(/\/+$/, "")}/Libraries`;
  return "src/Libraries";
}

export function installFliteDependencies(root, arch, { dryRun = false, includeOptional = false } = {}) {
  const libRoute = arch?.staticRoutes?.["ReplicatedStorage.Libraries"] || "src/Libraries";
  const planned = [];
  const skipped = [];
  for (const dep of FLITE_DEPENDENCIES) {
    if (dep.optional && !includeOptional) continue;
    const rel = `${libRoute.replace(/\/+$/, "")}/${dep.id}`;
    if (fs.existsSync(path.join(root, rel))) {
      skipped.push({ id: dep.id, rel, reason: "already exists" });
      continue;
    }
    planned.push({ id: dep.id, rel, url: dep.url, cmd: `git submodule add ${dep.url} ${rel}` });
  }
  const errors = [];
  if (!dryRun && planned.length) {
    if (!fs.existsSync(path.join(root, ".git"))) {
      const init = spawnSync("git", ["init"], { cwd: root, encoding: "utf8" });
      if (init.status !== 0) errors.push({ id: "git", message: (init.stderr || "git init failed").trim() });
    }
    if (!errors.length) {
      for (const p of planned) {
        const r = spawnSync("git", ["submodule", "add", p.url, p.rel], { cwd: root, encoding: "utf8" });
        if (r.status !== 0) errors.push({ id: p.id, message: (r.stderr || "git submodule add failed").trim() });
      }
    }
  }
  const needsManual = [
    "Promise -> ReplicatedStorage.Libraries.Promise (supply your preferred Promise library)",
  ];
  if (!fs.existsSync(path.join(root, libRoute, "Tween.luau"))) {
    needsManual.push("Tween -> run the Starter Library Kit (Tween.luau) or supply your own");
  }
  return { planned, skipped, errors, needsManual, dryRun };
}

export function installStarterLibraries(root, arch, libIds = ["UI", "Net", "Sync", "Tween"], { force = false } = {}) {
  const bundledDir = getBundledLibrariesDir();
  if (!bundledDir) throw new Error("Bundled starter libraries directory not found.");
  const targetRelDir = getLibrariesDir(root, arch);
  const installed = [];
  const skipped = [];

  for (const id of libIds) {
    const meta = STARTER_LIBRARIES.find((l) => l.id === id);
    if (!meta) continue;
    const srcFile = path.join(bundledDir, meta.file);
    if (!fs.existsSync(srcFile)) continue;
    const relPath = `${targetRelDir}/${meta.file}`;
    const dstFile = path.join(root, relPath);
    if (fs.existsSync(dstFile) && !force) {
      skipped.push(relPath);
      continue;
    }
    fs.mkdirSync(path.dirname(dstFile), { recursive: true });
    fs.copyFileSync(srcFile, dstFile);
    installed.push(relPath);
  }
  if (arch) syncProjectJson(root, arch);
  return { installed, skipped };
}

export function makeKind(root, arch, kind, name, { force = false } = {}) {
  const def = arch.kinds?.[kind];
  if (!def) throw new Error(`Unknown kind "${kind}" for architecture "${arch.architecture}".`);
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new Error(`Invalid Luau identifier "${name}".`);
  }

  const created = [];
  const skipped = [];
  for (const spec of def.files || []) {
    const relPath = spec.path.replace(/\{\{Name\}\}/g, name);
    const fullPath = path.join(root, relPath);
    const target = spec.target.replace(/\{\{Name\}\}/g, name);
    if (fs.existsSync(fullPath) && !force) {
      skipped.push({ relPath, fullPath, target });
      continue;
    }
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    const tpl = resolveTemplate(root, spec);
    fs.writeFileSync(fullPath, tpl.replace(/\{\{Name\}\}/g, name), "utf8");
    created.push({ relPath, fullPath, target });
  }
  syncProjectJson(root, arch);
  return { created, skipped };
}

export function addKindRule(root, arch, { name, label, filePath, target, template = "sharedModule" }) {
  if (!arch.kinds) arch.kinds = {};
  if (!arch.kinds[name]) {
    arch.kinds[name] = { label: label || name, files: [] };
  }
  arch.kinds[name].files.push({ path: filePath, target, template });
  writeArchitecture(root, arch);
  return arch;
}
