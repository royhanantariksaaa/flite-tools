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

function getWorkspaceRoot() {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    vscode.window.showErrorMessage("RbxCraft: Open a folder in VS Code first.");
    return null;
  }
  return folder.uri.fsPath;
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

  async getChildren() {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!root) return [];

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
      initItem.command = { command: "rbxcraft.init", title: "Initialize Project" };
      return [initItem];
    }

    const items = [];
    const header = new vscode.TreeItem(`Architecture: ${arch.architecture}`, vscode.TreeItemCollapsibleState.None);
    header.iconPath = new vscode.ThemeIcon("arrow-swap");
    header.description = `${Object.keys(arch.kinds || {}).length} kinds (click to switch)`;
    header.command = { command: "rbxcraft.switch", title: "Switch Architecture" };
    items.push(header);

    for (const [kind, def] of Object.entries(arch.kinds || {})) {
      const item = new vscode.TreeItem(`New ${kind}`, vscode.TreeItemCollapsibleState.None);
      item.description = def.label || "";
      item.iconPath = new vscode.ThemeIcon("add");
      item.command = { command: "rbxcraft.make", title: `Make ${kind}`, arguments: [kind] };
      items.push(item);
    }

    const addKindItem = new vscode.TreeItem("Add Custom Class Kind...", vscode.TreeItemCollapsibleState.None);
    addKindItem.iconPath = new vscode.ThemeIcon("symbol-class");
    addKindItem.command = { command: "rbxcraft.addKind", title: "Add Custom Class Kind" };
    items.push(addKindItem);

    const syncItem = new vscode.TreeItem("Sync default.project.json", vscode.TreeItemCollapsibleState.None);
    syncItem.iconPath = new vscode.ThemeIcon("sync");
    syncItem.command = { command: "rbxcraft.sync", title: "Sync default.project.json" };
    items.push(syncItem);

    const typesItem = new vscode.TreeItem("Generate CraftTypes.luau", vscode.TreeItemCollapsibleState.None);
    typesItem.iconPath = new vscode.ThemeIcon("symbol-interface");
    typesItem.command = { command: "rbxcraft.types", title: "Generate CraftTypes.luau" };
    items.push(typesItem);

    return items;
  }
}

function activate(context) {
  const tree = new RbxCraftTreeProvider();
  vscode.window.registerTreeDataProvider("rbxcraft.explorer", tree);

  // Status Bar Badge
  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  statusBar.command = "rbxcraft.make";
  const updateStatusBar = async () => {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!root) {
      statusBar.hide();
      return;
    }
    const engine = await getEngine();
    const { arch, error } = engine.readArchitectureSafe(root);
    if (error) {
      statusBar.text = `$(warning) RbxCraft: Invalid JSON`;
      statusBar.tooltip = `architecture.json has a syntax error: ${error}`;
      statusBar.command = "rbxcraft.refresh";
      statusBar.show();
    } else if (arch) {
      statusBar.text = `$(layers) RbxCraft: ${arch.architecture}`;
      statusBar.tooltip = `Click to run RbxCraft: Make... (${Object.keys(arch.kinds || {}).length} kinds)`;
      statusBar.command = "rbxcraft.make";
      statusBar.show();
    } else {
      statusBar.text = `$(sparkle) RbxCraft: Init`;
      statusBar.tooltip = "Click to initialize a Roblox project";
      statusBar.command = "rbxcraft.init";
      statusBar.show();
    }
  };
  updateStatusBar();

  // Command: Initialize Project (current folder or brand-new folder)
  const cmdInit = vscode.commands.registerCommand("rbxcraft.init", async () => {
    const engine = await getEngine();
    const openFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;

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
      tree.refresh();
      vscode.window.showInformationMessage(
        `RbxCraft: Initialized "${projectName}" with "${selected.key}" (${Object.keys(arch.kinds).length} make kinds).`
      );
    }
  });

  // Command: Switch Architecture on existing project
  const cmdSwitch = vscode.commands.registerCommand("rbxcraft.switch", async () => {
    const root = getWorkspaceRoot();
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
    tree.refresh();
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
  const cmdMake = vscode.commands.registerCommand("rbxcraft.make", async (preselectedKind) => {
    const root = getWorkspaceRoot();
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
      if (action) vscode.commands.executeCommand("rbxcraft.init");
      return;
    }

    let kind = typeof preselectedKind === "string" ? preselectedKind : null;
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
      const openCreated = vscode.workspace.getConfiguration("rbxcraft").get("openCreatedFile", true);
      if (openCreated && created.length > 0) {
        const doc = await vscode.workspace.openTextDocument(created[0].fullPath);
        await vscode.window.showTextDocument(doc);
      }
      vscode.window.showInformationMessage(
        `RbxCraft: Created ${created.length} file(s)${skipped.length ? `, skipped ${skipped.length}` : ""} & synced default.project.json.`
      );
    } catch (err) {
      vscode.window.showErrorMessage(`RbxCraft: ${err.message}`);
    }
  });

  // Command: Add Custom Class Kind
  const cmdAddKind = vscode.commands.registerCommand("rbxcraft.addKind", async () => {
    const root = getWorkspaceRoot();
    if (!root) return;
    const engine = await getEngine();
    const arch = engine.readArchitecture(root);
    if (!arch) {
      vscode.window.showWarningMessage("Run 'RbxCraft: Initialize Architecture' first.");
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
    tree.refresh();
    vscode.window.showInformationMessage(`RbxCraft: Added kind "${name.trim()}" to architecture.json.`);
  });

  // Command: Sync default.project.json
  const cmdSync = vscode.commands.registerCommand("rbxcraft.sync", async () => {
    const root = getWorkspaceRoot();
    if (!root) return;
    const engine = await getEngine();
    const arch = engine.readArchitecture(root);
    if (!arch) {
      vscode.window.showWarningMessage("No architecture.json found.");
      return;
    }
    engine.syncProjectJson(root, arch);
    vscode.window.showInformationMessage(`RbxCraft: Synced default.project.json (${arch.architecture}).`);
  });

  // Command: Generate CraftTypes.luau
  const cmdTypes = vscode.commands.registerCommand("rbxcraft.types", async () => {
    const root = getWorkspaceRoot();
    if (!root) return;
    const [engine, indexer] = await Promise.all([getEngine(), getIndexer()]);
    const arch = engine.readArchitecture(root);
    const { outRel, idx } = indexer.generateCraftTypes(root, arch);
    cachedIndex = idx;
    vscode.window.showInformationMessage(
      `RbxCraft: Generated ${outRel} (${idx.cssClasses.size} CSS classes, ${idx.stores.size} stores, ${idx.tags.size} tags).`
    );
  });

  // Live cached project index for Luau IntelliSense (Completion + Hover + Go-to-Definition)
  let cachedIndex = null;
  const getLiveIndex = async () => {
    if (cachedIndex) return cachedIndex;
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!root) return null;
    const [engine, indexer] = await Promise.all([getEngine(), getIndexer()]);
    const arch = engine.readArchitecture(root);
    cachedIndex = indexer.indexProject(root, arch);
    return cachedIndex;
  };
  const invalidateIndex = () => {
    cachedIndex = null;
  };

  const intelliSenseDisposables = createIntelliSenseProviders(getLiveIndex);

  const refreshAll = () => {
    invalidateIndex();
    tree.refresh();
    updateStatusBar();
  };
  const cmdRefresh = vscode.commands.registerCommand("rbxcraft.refresh", refreshAll);

  // Auto-sync default.project.json, sourcemap.json & CraftTypes.luau
  const autoSync = async () => {
    invalidateIndex();
    if (!vscode.workspace.getConfiguration("rbxcraft").get("autoSync", true)) return;
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!root) return;
    const [engine, indexer] = await Promise.all([getEngine(), getIndexer()]);
    const arch = engine.readArchitecture(root);
    if (arch) {
      engine.syncProjectJson(root, arch);
      cachedIndex = indexer.generateCraftTypes(root, arch).idx;
    }
  };

  const refreshAndSync = () => {
    refreshAll();
    autoSync();
  };

  const archWatcher = vscode.workspace.createFileSystemWatcher("**/architecture.json");
  archWatcher.onDidChange(refreshAndSync);
  archWatcher.onDidCreate(refreshAndSync);
  archWatcher.onDidDelete(refreshAll);

  const srcWatcher = vscode.workspace.createFileSystemWatcher("**/src/**/*.luau");
  srcWatcher.onDidCreate(autoSync);
  srcWatcher.onDidDelete(autoSync);
  srcWatcher.onDidChange(invalidateIndex);

  const renameSub = vscode.workspace.onDidRenameFiles(autoSync);

  // Regenerate CraftTypes.luau whenever any .luau file is saved (debounced, skipping CraftTypes.luau itself)
  let saveTimer = null;
  const saveSub = vscode.workspace.onDidSaveTextDocument((doc) => {
    const fsPath = doc.uri.fsPath;
    if (!fsPath.endsWith(".luau") || fsPath.endsWith("CraftTypes.luau")) return;
    invalidateIndex();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      if (!vscode.workspace.getConfiguration("rbxcraft").get("autoSync", true)) return;
      const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      if (!root) return;
      const [engine, indexer] = await Promise.all([getEngine(), getIndexer()]);
      const arch = engine.readArchitecture(root);
      if (arch) {
        cachedIndex = indexer.generateCraftTypes(root, arch).idx;
      }
    }, 250);
  });

  // Sync automatically on startup so existing projects immediately get sourcemap.json & CraftTypes.luau
  autoSync();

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
    ...intelliSenseDisposables
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
