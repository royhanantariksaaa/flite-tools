const vscode = require("vscode");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { createIntelliSenseProviders } = require("./intellisense");

let enginePromise = null;
function getEngine() {
  if (!enginePromise) {
    const enginePath = path.resolve(__dirname, "./engine.mjs");
    enginePromise = import(pathToFileURL(enginePath).href);
  }
  return enginePromise;
}

let indexerPromise = null;
function getIndexer() {
  if (!indexerPromise) {
    const indexerPath = path.resolve(__dirname, "./indexer.mjs");
    indexerPromise = import(pathToFileURL(indexerPath).href);
  }
  return indexerPromise;
}

function rootForUri(uri) {
  if (!uri) return null;
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  return folder ? folder.uri.fsPath : null;
}

function getActiveRoot() {
  const activeUri = vscode.window.activeTextEditor?.document?.uri;
  if (activeUri) {
    const r = rootForUri(activeUri);
    if (r) return r;
  }
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || null;
}

async function resolveWorkspaceRoot(hint) {
  if (typeof hint === "string" && hint) return hint;
  if (hint && typeof hint === "object" && hint.fsPath) {
    const r = rootForUri(hint);
    if (r) return r;
  }
  const folders = vscode.workspace.workspaceFolders || [];
  if (folders.length === 0) {
    vscode.window.showErrorMessage("RbxCraft: Open a folder in VS Code first.");
    return null;
  }
  if (folders.length === 1) return folders[0].uri.fsPath;

  const activeUri = vscode.window.activeTextEditor?.document?.uri;
  const activeRoot = rootForUri(activeUri);
  if (activeRoot) return activeRoot;

  const picked = await vscode.window.showWorkspaceFolderPick({
    placeHolder: "Select which Roblox project folder to use",
  });
  return picked ? picked.uri.fsPath : null;
}

class RbxCraftTreeProvider {
  constructor() {
    this._onDidChangeTreeData = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._onDidChangeTreeData.event;
  }

  refresh() {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element) {
    return element;
  }

  async buildFolderChildren(root) {
    const engine = await getEngine();
    const { arch, error } = engine.readArchitectureSafe(root);

    if (error) {
      const errItem = new vscode.TreeItem("Invalid architecture.json", vscode.TreeItemCollapsibleState.None);
      errItem.description = "Click to open & fix JSON";
      errItem.iconPath = new vscode.ThemeIcon("warning");
      errItem.command = {
        command: "vscode.open",
        title: "Open architecture.json",
        arguments: [vscode.Uri.file(path.join(root, "architecture.json"))],
      };
      return [errItem];
    }

    if (!arch) {
      const initItem = new vscode.TreeItem("Initialize Project...", vscode.TreeItemCollapsibleState.None);
      initItem.iconPath = new vscode.ThemeIcon("sparkle");
      initItem.command = { command: "rbxcraft.init", title: "Initialize Project", arguments: [root] };
      return [initItem];
    }

    const items = [];
    const header = new vscode.TreeItem(`Architecture: ${arch.architecture}`, vscode.TreeItemCollapsibleState.None);
    header.iconPath = new vscode.ThemeIcon("arrow-swap");
    header.description = `${Object.keys(arch.kinds || {}).length} kinds (click to switch)`;
    header.command = { command: "rbxcraft.switch", title: "Switch Architecture", arguments: [root] };
    items.push(header);

    for (const [kind, def] of Object.entries(arch.kinds || {})) {
      const item = new vscode.TreeItem(`New ${kind}`, vscode.TreeItemCollapsibleState.None);
      item.description = def.label || "";
      item.iconPath = new vscode.ThemeIcon("add");
      item.command = { command: "rbxcraft.make", title: `Make ${kind}`, arguments: [{ kind, root }] };
      items.push(item);
    }

    const addKindItem = new vscode.TreeItem("Add Custom Class Kind...", vscode.TreeItemCollapsibleState.None);
    addKindItem.iconPath = new vscode.ThemeIcon("symbol-class");
    addKindItem.command = { command: "rbxcraft.addKind", title: "Add Custom Class Kind", arguments: [root] };
    items.push(addKindItem);

    const syncItem = new vscode.TreeItem("Sync default.project.json", vscode.TreeItemCollapsibleState.None);
    syncItem.iconPath = new vscode.ThemeIcon("sync");
    syncItem.command = { command: "rbxcraft.sync", title: "Sync default.project.json", arguments: [root] };
    items.push(syncItem);

    const typesItem = new vscode.TreeItem("Generate CraftTypes.luau", vscode.TreeItemCollapsibleState.None);
    typesItem.iconPath = new vscode.ThemeIcon("symbol-interface");
    typesItem.command = { command: "rbxcraft.types", title: "Generate CraftTypes.luau", arguments: [root] };
    items.push(typesItem);

    return items;
  }

  async getChildren(element) {
    const folders = vscode.workspace.workspaceFolders || [];
    if (folders.length === 0) return [];

    // Single-root workspace: flat view (no extra nesting)
    if (folders.length === 1) {
      return element ? [] : this.buildFolderChildren(folders[0].uri.fsPath);
    }

    // Multi-root workspace: one collapsible node per workspace folder
    if (!element) {
      const engine = await getEngine();
      return folders.map((f) => {
        const root = f.uri.fsPath;
        const { arch, error } = engine.readArchitectureSafe(root);
        const item = new vscode.TreeItem(f.name, vscode.TreeItemCollapsibleState.Expanded);
        item.iconPath = new vscode.ThemeIcon(error ? "warning" : "folder");
        item.description = error ? "invalid JSON" : arch ? arch.architecture : "uninitialized";
        item._rbxcraftRoot = root;
        return item;
      });
    }

    if (element._rbxcraftRoot) {
      return this.buildFolderChildren(element._rbxcraftRoot);
    }
    return [];
  }
}

function activate(context) {
  const tree = new RbxCraftTreeProvider();
  vscode.window.registerTreeDataProvider("rbxcraft.explorer", tree);

  // Per-root cached project index for multi-root Luau IntelliSense
  const indexCache = new Map(); // rootPath -> Index

  const getLiveIndexForUri = async (uri) => {
    const root = rootForUri(uri) || getActiveRoot();
    if (!root) return null;
    if (indexCache.has(root)) return indexCache.get(root);
    const [engine, indexer] = await Promise.all([getEngine(), getIndexer()]);
    const arch = engine.readArchitecture(root);
    const idx = indexer.indexProject(root, arch);
    indexCache.set(root, idx);
    return idx;
  };

  const invalidateRoot = (root) => {
    if (root) indexCache.delete(root);
    else indexCache.clear();
  };

  // Status Bar Badge (tracks the active editor's workspace folder)
  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  const updateStatusBar = async () => {
    const root = getActiveRoot();
    if (!root) {
      statusBar.hide();
      return;
    }
    const engine = await getEngine();
    const { arch, error } = engine.readArchitectureSafe(root);
    const multi = (vscode.workspace.workspaceFolders?.length || 0) > 1;
    const prefix = multi ? `${path.basename(root)} · ` : "";

    if (error) {
      statusBar.text = `$(warning) RbxCraft: ${prefix}Invalid JSON`;
      statusBar.tooltip = `architecture.json in ${root} has a syntax error: ${error}`;
      statusBar.command = "rbxcraft.refresh";
      statusBar.show();
    } else if (arch) {
      statusBar.text = `$(layers) RbxCraft: ${prefix}${arch.architecture}`;
      statusBar.tooltip = `Click to run RbxCraft: Make... (${Object.keys(arch.kinds || {}).length} kinds)`;
      statusBar.command = "rbxcraft.make";
      statusBar.show();
    } else {
      statusBar.text = `$(sparkle) RbxCraft: ${prefix}Init`;
      statusBar.tooltip = "Click to initialize a Roblox project";
      statusBar.command = "rbxcraft.init";
      statusBar.show();
    }
  };
  updateStatusBar();

  const syncRoot = async (root) => {
    if (!root) return;
    invalidateRoot(root);
    if (!vscode.workspace.getConfiguration("rbxcraft").get("autoSync", true)) return;
    const [engine, indexer] = await Promise.all([getEngine(), getIndexer()]);
    const arch = engine.readArchitecture(root);
    if (arch) {
      const { collisions } = engine.syncProjectJson(root, arch);
      indexCache.set(root, indexer.generateCraftTypes(root, arch).idx);
      if (collisions && collisions.length > 0) {
        const c = collisions[0];
        vscode.window.showWarningMessage(
          `RbxCraft: Target collision on "${c.target}" (${c.first} vs ${c.second}). Check architecture.json.`
        );
      }
    }
  };

  const refreshAll = (root) => {
    invalidateRoot(root);
    tree.refresh();
    updateStatusBar();
  };

  // Command: Initialize Project (current folder or brand-new folder)
  const cmdInit = vscode.commands.registerCommand("rbxcraft.init", async (rootHint) => {
    const engine = await getEngine();
    const openFolder = typeof rootHint === "string" ? rootHint : getActiveRoot();

    const locationChoice = await vscode.window.showQuickPick(
      [
        ...(openFolder
          ? [{ label: "Initialize in current workspace folder", description: openFolder, mode: "current" }]
          : []),
        { label: "Create a new project folder...", description: "Pick a parent folder & project name", mode: "new" },
      ],
      { placeHolder: "Where should RbxCraft initialize the new Roblox project?" }
    );
    if (!locationChoice) return;

    let targetDir = openFolder;
    let projectName = openFolder ? path.basename(openFolder) : "RobloxProject";

    if (locationChoice.mode === "new") {
      const picked = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        openLabel: "Select Parent Folder",
      });
      if (!picked || !picked[0]) return;
      const enteredName = await vscode.window.showInputBox({
        prompt: "New Roblox project folder name (e.g. my-obby-game)",
        validateInput: (v) => (/^[A-Za-z0-9_-]+$/.test(v.trim()) ? null : "Use letters, numbers, dashes, or underscores."),
      });
      if (!enteredName) return;
      projectName = enteredName.trim();
      targetDir = path.join(picked[0].fsPath, projectName);
    }

    const picks = Object.entries(engine.PRESETS).map(([key, p]) => ({
      label: p.name,
      description: key,
      detail: p.description,
      key,
    }));

    const selected = await vscode.window.showQuickPick(picks, {
      placeHolder: "Choose a Roblox architecture for your new project",
    });
    if (!selected) return;

    const arch = engine.initProject(targetDir, selected.key, projectName);
    if (locationChoice.mode === "new") {
      await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(targetDir), false);
    } else {
      refreshAll(targetDir);
      vscode.window.showInformationMessage(
        `RbxCraft: Initialized "${projectName}" with "${selected.key}" (${Object.keys(arch.kinds).length} make kinds).`
      );
    }
  });

  // Command: Switch Architecture
  const cmdSwitch = vscode.commands.registerCommand("rbxcraft.switch", async (rootHint) => {
    const root = await resolveWorkspaceRoot(rootHint);
    if (!root) return;
    const engine = await getEngine();
    const current = engine.readArchitecture(root);
    if (!current) {
      vscode.window.showWarningMessage("No project initialized yet — run 'RbxCraft: Initialize Project' first.");
      return;
    }

    const picks = Object.entries(engine.PRESETS).map(([key, p]) => ({
      label: p.name,
      description: key === current.architecture ? `${key} (current)` : key,
      detail: p.description,
      key,
    }));

    const selected = await vscode.window.showQuickPick(picks, {
      placeHolder: `Switch architecture from "${current.architecture}" to...`,
    });
    if (!selected) return;

    const modePick = await vscode.window.showQuickPick(
      [
        {
          label: "Backup & clean switch (Recommended)",
          description: "Copies src/ to .rbxcraft-backup/",
          detail: "Backs up existing src/ + config inside this project folder, then scaffolds a fresh architecture",
          clean: false,
          backup: true,
        },
        {
          label: "Keep existing src/ files",
          description: "Safe switch",
          detail: "Updates architecture.json and default.project.json without deleting existing scripts",
          clean: false,
          backup: false,
        },
        {
          label: "Clean switch (delete src/ without backup)",
          description: "Permanent delete",
          detail: "Deletes src/ permanently and scaffolds clean starter folders for the new architecture",
          clean: true,
          backup: false,
        },
      ],
      { placeHolder: "How should RbxCraft handle existing files in src/?" }
    );
    if (!modePick) return;

    if (modePick.clean) {
      const confirm = await vscode.window.showWarningMessage(
        `This will permanently delete all files inside src/ without a backup and switch to "${selected.key}". Continue?`,
        { modal: true },
        "Delete src/ & Switch"
      );
      if (confirm !== "Delete src/ & Switch") return;
    }

    let keepCustomKinds = false;
    const oldPresetKeys = new Set(Object.keys(engine.PRESETS[current.architecture]?.kinds || {}));
    const hasCustom = Object.keys(current.kinds || {}).some((k) => !oldPresetKeys.has(k));
    if (hasCustom) {
      const keep = await vscode.window.showQuickPick(
        [
          { label: "Keep my custom kinds", value: true },
          { label: "Replace with preset kinds only", value: false },
        ],
        { placeHolder: "You have custom kinds in architecture.json — keep them?" }
      );
      if (!keep) return;
      keepCustomKinds = keep.value;
    }

    const next = engine.switchArchitecture(root, selected.key, {
      keepCustomKinds,
      clean: modePick.clean,
      backup: modePick.backup,
    });
    refreshAll(root);
    const note = next._backupDir
      ? ` (backed up to ${path.relative(root, next._backupDir)})`
      : modePick.clean
        ? " (cleared src/)"
        : "";
    vscode.window.showInformationMessage(
      `RbxCraft: Switched to "${selected.key}"${note} (${Object.keys(next.kinds).length} make kinds).`
    );
  });

  // Command: Dynamic Make...
  const cmdMake = vscode.commands.registerCommand("rbxcraft.make", async (arg) => {
    let preselectedKind = null;
    let rootHint = null;
    if (typeof arg === "string") preselectedKind = arg;
    else if (arg && typeof arg === "object") {
      if (arg.kind) preselectedKind = arg.kind;
      if (arg.root) rootHint = arg.root;
      else if (arg.fsPath) rootHint = arg;
    }

    const root = await resolveWorkspaceRoot(rootHint);
    if (!root) return;
    const engine = await getEngine();
    const { arch, error } = engine.readArchitectureSafe(root);

    if (error) {
      vscode.window.showErrorMessage(`RbxCraft: architecture.json has invalid JSON (${error}).`);
      return;
    }

    if (!arch) {
      const action = await vscode.window.showWarningMessage(
        "No architecture.json found in this workspace.",
        "Initialize Project"
      );
      if (action) vscode.commands.executeCommand("rbxcraft.init", root);
      return;
    }

    let kind = preselectedKind;
    if (!kind) {
      const picks = Object.entries(arch.kinds || {}).map(([k, def]) => ({
        label: k,
        description: `${(def.files || []).length} file(s)`,
        detail: def.label || "",
      }));
      const picked = await vscode.window.showQuickPick(picks, {
        placeHolder: `Make (${arch.architecture} — ${picks.length} options)`,
      });
      if (!picked) return;
      kind = picked.label;
    }

    const name = await vscode.window.showInputBox({
      prompt: `Name for the new ${kind} (e.g. Economy, Obby, Excalibur)`,
      validateInput: (val) =>
        /^[A-Za-z_][A-Za-z0-9_]*$/.test(val.trim()) ? null : "Use a valid Luau identifier (letters, digits, underscores).",
    });
    if (!name) return;

    try {
      const { created, skipped } = engine.makeKind(root, arch, kind, name.trim());
      await syncRoot(root);
      const openCreated = vscode.workspace.getConfiguration("rbxcraft").get("openCreatedFile", true);
      if (openCreated && created.length > 0) {
        const doc = await vscode.workspace.openTextDocument(created[0].fullPath);
        await vscode.window.showTextDocument(doc);
      }
      vscode.window.showInformationMessage(
        `RbxCraft: Created ${created.length} file(s)${skipped.length ? `, skipped ${skipped.length}` : ""} & synced project.`
      );
    } catch (err) {
      vscode.window.showErrorMessage(`RbxCraft: ${err.message}`);
    }
  });

  // Command: Add Custom Class Kind
  const cmdAddKind = vscode.commands.registerCommand("rbxcraft.addKind", async (rootHint) => {
    const root = await resolveWorkspaceRoot(rootHint);
    if (!root) return;
    const engine = await getEngine();
    const arch = engine.readArchitecture(root);
    if (!arch) {
      vscode.window.showWarningMessage("Run 'RbxCraft: Initialize Project' first.");
      return;
    }

    const name = await vscode.window.showInputBox({
      prompt: "Custom class kind name (e.g. weapon, npc, quest, manager)",
      validateInput: (v) => (/^[a-z][a-z0-9-]*$/.test(v.trim()) ? null : "Use lowercase letters, numbers, or dashes."),
    });
    if (!name) return;

    const label = await vscode.window.showInputBox({
      prompt: "Short description (shown in the Make menu)",
      value: `${name} class`,
    });
    if (label === undefined) return;

    const filePath = await vscode.window.showInputBox({
      prompt: "File path pattern (use {{Name}} placeholder)",
      value: `src/${name[0].toUpperCase() + name.slice(1)}s/{{Name}}.luau`,
    });
    if (!filePath) return;

    const target = await vscode.window.showInputBox({
      prompt: "Roblox DataModel target path (use {{Name}} placeholder)",
      value: `ReplicatedStorage.${name[0].toUpperCase() + name.slice(1)}s.{{Name}}`,
    });
    if (!target) return;

    engine.addKindRule(root, arch, {
      name: name.trim(),
      label: label.trim(),
      filePath: filePath.trim(),
      target: target.trim(),
    });
    refreshAll(root);
    vscode.window.showInformationMessage(`RbxCraft: Added kind "${name.trim()}" to architecture.json.`);
  });

  // Command: Sync default.project.json & sourcemap.json
  const cmdSync = vscode.commands.registerCommand("rbxcraft.sync", async (rootHint) => {
    const root = await resolveWorkspaceRoot(rootHint);
    if (!root) return;
    const [engine, indexer] = await Promise.all([getEngine(), getIndexer()]);
    const arch = engine.readArchitecture(root);
    if (!arch) {
      vscode.window.showWarningMessage("No architecture.json found.");
      return;
    }
    engine.syncProjectJson(root, arch);
    indexCache.set(root, indexer.generateCraftTypes(root, arch).idx);
    vscode.window.showInformationMessage(`RbxCraft: Synced default.project.json, sourcemap.json & CraftTypes.luau (${arch.architecture}).`);
  });

  // Command: Generate CraftTypes.luau
  const cmdTypes = vscode.commands.registerCommand("rbxcraft.types", async (rootHint) => {
    const root = await resolveWorkspaceRoot(rootHint);
    if (!root) return;
    const [engine, indexer] = await Promise.all([getEngine(), getIndexer()]);
    const arch = engine.readArchitecture(root);
    const { outRel, idx } = indexer.generateCraftTypes(root, arch);
    indexCache.set(root, idx);
    vscode.window.showInformationMessage(
      `RbxCraft: Generated ${outRel} (${idx.cssClasses.size} CSS classes, ${idx.stores.size} stores, ${idx.tags.size} tags).`
    );
  });

  const cmdRefresh = vscode.commands.registerCommand("rbxcraft.refresh", () => refreshAll());
  const intelliSenseDisposables = createIntelliSenseProviders(getLiveIndexForUri);

  // Per-root FileSystemWatchers & event hooks
  const archWatcher = vscode.workspace.createFileSystemWatcher("**/architecture.json");
  archWatcher.onDidChange((uri) => {
    const r = rootForUri(uri);
    refreshAll(r);
    syncRoot(r);
  });
  archWatcher.onDidCreate((uri) => {
    const r = rootForUri(uri);
    refreshAll(r);
    syncRoot(r);
  });
  archWatcher.onDidDelete((uri) => refreshAll(rootForUri(uri)));

  const srcWatcher = vscode.workspace.createFileSystemWatcher("**/src/**/*.luau");
  srcWatcher.onDidCreate((uri) => syncRoot(rootForUri(uri)));
  srcWatcher.onDidDelete((uri) => syncRoot(rootForUri(uri)));
  srcWatcher.onDidChange((uri) => invalidateRoot(rootForUri(uri)));

  const renameSub = vscode.workspace.onDidRenameFiles((e) => {
    const roots = new Set();
    for (const f of e.files) {
      const r1 = rootForUri(f.oldUri);
      const r2 = rootForUri(f.newUri);
      if (r1) roots.add(r1);
      if (r2) roots.add(r2);
    }
    roots.forEach((r) => syncRoot(r));
  });

  const saveTimers = new Map();
  const saveSub = vscode.workspace.onDidSaveTextDocument((doc) => {
    const fsPath = doc.uri.fsPath;
    if (!fsPath.endsWith(".luau") || fsPath.endsWith("CraftTypes.luau")) return;
    const root = rootForUri(doc.uri);
    if (!root) return;
    invalidateRoot(root);
    clearTimeout(saveTimers.get(root));
    saveTimers.set(
      root,
      setTimeout(async () => {
        if (!vscode.workspace.getConfiguration("rbxcraft").get("autoSync", true)) return;
        const [engine, indexer] = await Promise.all([getEngine(), getIndexer()]);
        const arch = engine.readArchitecture(root);
        if (arch) {
          indexCache.set(root, indexer.generateCraftTypes(root, arch).idx);
        }
      }, 250)
    );
  });

  const editorSub = vscode.window.onDidChangeActiveTextEditor(() => updateStatusBar());
  const foldersSub = vscode.workspace.onDidChangeWorkspaceFolders(() => {
    refreshAll();
    for (const f of vscode.workspace.workspaceFolders || []) syncRoot(f.uri.fsPath);
  });

  // Startup auto-sync across ALL workspace folders
  for (const f of vscode.workspace.workspaceFolders || []) {
    syncRoot(f.uri.fsPath);
  }

  context.subscriptions.push(
    statusBar,
    cmdInit,
    cmdSwitch,
    cmdMake,
    cmdAddKind,
    cmdSync,
    cmdTypes,
    cmdRefresh,
    archWatcher,
    srcWatcher,
    renameSub,
    saveSub,
    editorSub,
    foldersSub,
    ...intelliSenseDisposables
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
