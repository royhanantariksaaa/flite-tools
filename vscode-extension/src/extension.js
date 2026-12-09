const vscode = require("vscode");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { createIntelliSenseProviders } = require("./intellisense");
const { registerDiagnostics } = require("./diagnostics");
const { openStudioMenu } = require("./studio");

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
    vscode.window.showErrorMessage("Flite: Open a folder in VS Code first.");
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

class FliteTreeProvider {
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
      initItem.command = { command: "flite.init", title: "Initialize Project", arguments: [root] };
      return [initItem];
    }

    const items = [];
    const header = new vscode.TreeItem(`Architecture: ${arch.architecture}`, vscode.TreeItemCollapsibleState.None);
    header.iconPath = new vscode.ThemeIcon("arrow-swap");
    header.description = `${Object.keys(arch.kinds || {}).length} kinds (click to switch)`;
    header.command = { command: "flite.switch", title: "Switch Architecture", arguments: [root] };
    items.push(header);

    for (const [kind, def] of Object.entries(arch.kinds || {})) {
      const item = new vscode.TreeItem(`New ${kind}`, vscode.TreeItemCollapsibleState.None);
      item.description = def.label || "";
      item.iconPath = new vscode.ThemeIcon("add");
      item.command = { command: "flite.make", title: `Make ${kind}`, arguments: [{ kind, root }] };
      items.push(item);
    }

    const addKindItem = new vscode.TreeItem("Add Custom Class Kind...", vscode.TreeItemCollapsibleState.None);
    addKindItem.iconPath = new vscode.ThemeIcon("symbol-class");
    addKindItem.command = { command: "flite.addKind", title: "Add Custom Class Kind", arguments: [root] };
    items.push(addKindItem);

    const syncItem = new vscode.TreeItem("Sync default.project.json", vscode.TreeItemCollapsibleState.None);
    syncItem.iconPath = new vscode.ThemeIcon("sync");
    syncItem.command = { command: "flite.sync", title: "Sync default.project.json", arguments: [root] };
    items.push(syncItem);

    const typesItem = new vscode.TreeItem("Generate FliteTypes.luau", vscode.TreeItemCollapsibleState.None);
    typesItem.iconPath = new vscode.ThemeIcon("symbol-interface");
    typesItem.command = { command: "flite.types", title: "Generate FliteTypes.luau", arguments: [root] };
    items.push(typesItem);

    const libsItem = new vscode.TreeItem("Add Starter Libraries...", vscode.TreeItemCollapsibleState.None);
    libsItem.iconPath = new vscode.ThemeIcon("package");
    libsItem.description = "UI, Net, Sync, Tween";
    libsItem.command = { command: "flite.addLibraries", title: "Add Starter Libraries", arguments: [root] };
    items.push(libsItem);

    const tplItem = new vscode.TreeItem("Customize Templates...", vscode.TreeItemCollapsibleState.None);
    tplItem.iconPath = new vscode.ThemeIcon("file-code");
    tplItem.description = ".flite/templates";
    tplItem.command = { command: "flite.ejectTemplate", title: "Customize Templates", arguments: [root] };
    items.push(tplItem);

    const studioItem = new vscode.TreeItem("Open Roblox Studio", vscode.TreeItemCollapsibleState.None);
    studioItem.iconPath = new vscode.ThemeIcon("vm-running");
    studioItem.description = "Launch instance / place";
    studioItem.command = { command: "flite.openStudio", title: "Open Roblox Studio", arguments: [root] };
    items.push(studioItem);

    const argonItem = new vscode.TreeItem("Start Argon Serve", vscode.TreeItemCollapsibleState.None);
    argonItem.iconPath = new vscode.ThemeIcon("play");
    argonItem.command = { command: "flite.argonServe", title: "Start Argon Serve", arguments: [root] };
    items.push(argonItem);

    const storyItem = new vscode.TreeItem("Open Storybook (rur-native)", vscode.TreeItemCollapsibleState.None);
    storyItem.iconPath = new vscode.ThemeIcon("preview");
    storyItem.command = { command: "flite.storybook", title: "Open Storybook", arguments: [root] };
    items.push(storyItem);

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
        item._fliteRoot = root;
        return item;
      });
    }

    if (element._fliteRoot) {
      return this.buildFolderChildren(element._fliteRoot);
    }
    return [];
  }
}

function activate(context) {
  const tree = new FliteTreeProvider();
  vscode.window.registerTreeDataProvider("flite.explorer", tree);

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
      statusBar.text = `$(warning) Flite: ${prefix}Invalid JSON`;
      statusBar.tooltip = `architecture.json in ${root} has a syntax error: ${error}`;
      statusBar.command = "flite.openMenu";
      statusBar.show();
    } else if (arch) {
      statusBar.text = `$(rocket) Flite: ${prefix}${arch.architecture}`;
      statusBar.tooltip = `Click to open Flite Menu (${Object.keys(arch.kinds || {}).length} kinds · Ctrl+Alt+F)`;
      statusBar.command = "flite.openMenu";
      statusBar.show();
    } else {
      statusBar.text = `$(rocket) Flite`;
      statusBar.tooltip = "Click to open Flite Menu (Ctrl+Alt+F)";
      statusBar.command = "flite.openMenu";
      statusBar.show();
    }
  };
  updateStatusBar();

  const outputChannel = vscode.window.createOutputChannel("Flite");
  const extVersion = context.extension?.packageJSON?.version || "0.4.0";

  // Command: Open Flite Menu (Argon-style grouped QuickPick)
  const cmdOpenMenu = vscode.commands.registerCommand("flite.openMenu", async (rootHint) => {
    const items = [
      { label: "General", kind: vscode.QuickPickItemKind.Separator },
      { label: "$(add) Make", description: "Generate files for an architecture kind (Ctrl+Alt+M)", cmd: "flite.make" },
      { label: "$(sync) Sync", description: "Compile default.project.json, sourcemap.json & FliteTypes.luau", cmd: "flite.sync" },
      { label: "$(symbol-interface) Types", description: "Regenerate FliteTypes.luau from project index", cmd: "flite.types" },
      { label: "$(new-folder) Init", description: "Initialize a new Roblox project", cmd: "flite.init" },
      { label: "$(arrow-swap) Switch", description: "Switch project architecture preset", cmd: "flite.switch" },

      { label: "Helpers", kind: vscode.QuickPickItemKind.Separator },
      { label: "$(symbol-class) Add Kind", description: "Add a custom class rule to architecture.json", cmd: "flite.addKind" },
      { label: "$(file-code) Templates", description: "Eject a built-in template into .flite/templates/", cmd: "flite.ejectTemplate" },
      { label: "$(package) Dependencies", description: "Add Echo, Weave & Flite runtime submodules + Tween", cmd: "flite.installDependencies" },
      { label: "$(vm-running) Studio", description: "Open a Roblox Studio instance or workspace place", cmd: "flite.openStudio" },
      { label: "$(play) Argon Serve", description: "Start live sync with Roblox Studio via Argon", cmd: "flite.argonServe" },
      { label: "$(preview) Storybook", description: "Open rur-native UI Storybook preview", cmd: "flite.storybook" },

      { label: "Misc", kind: vscode.QuickPickItemKind.Separator },
      { label: "$(question) Docs", description: "Visit Flite documentation on GitHub", action: "docs" },
      { label: "$(output) Output", description: "Go to the Flite output channel", action: "output" },
      { label: "$(settings-gear) Settings", description: "Make Flite your own", action: "settings" },
    ];

    const picked = await vscode.window.showQuickPick(items, {
      title: `Flite ${extVersion}`,
      placeHolder: "Select a Flite action...",
      matchOnDescription: true,
    });
    if (!picked) return;

    if (picked.cmd) {
      await vscode.commands.executeCommand(picked.cmd, rootHint);
    } else if (picked.action === "docs") {
      await vscode.env.openExternal(vscode.Uri.parse("https://github.com/royhanantariksaaa/flite-rbx"));
    } else if (picked.action === "output") {
      outputChannel.show(true);
    } else if (picked.action === "settings") {
      await vscode.commands.executeCommand("workbench.action.openSettings", "@ext:royhanantariksaaa.flite-vscode");
    }
  });

  const syncRoot = async (root) => {
    if (!root) return;
    invalidateRoot(root);
    if (!vscode.workspace.getConfiguration("flite").get("autoSync", true)) return;
    const [engine, indexer] = await Promise.all([getEngine(), getIndexer()]);
    const arch = engine.readArchitecture(root);
    if (arch) {
      const { collisions } = engine.syncProjectJson(root, arch);
      const { idx } = indexer.generateFliteTypes(root, arch);
      indexCache.set(root, idx);
      outputChannel.appendLine(`[sync] ${path.basename(root)} (${arch.architecture}) — ${idx.fliteUnits.size} Flite units, ${idx.tags.size} tags`);
      if (collisions && collisions.length > 0) {
        const c = collisions[0];
        vscode.window.showWarningMessage(
          `Flite: Target collision on "${c.target}" (${c.first} vs ${c.second}). Check architecture.json.`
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
  const cmdInit = vscode.commands.registerCommand("flite.init", async (rootHint) => {
    const engine = await getEngine();
    const openFolder = typeof rootHint === "string" ? rootHint : getActiveRoot();

    const locationChoice = await vscode.window.showQuickPick(
      [
        ...(openFolder
          ? [{ label: "Initialize in current workspace folder", description: openFolder, mode: "current" }]
          : []),
        { label: "Create a new project folder...", description: "Pick a parent folder & project name", mode: "new" },
      ],
      { placeHolder: "Where should Flite initialize the new Roblox project?" }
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
      title: `Flite ${extVersion} — Architecture`,
      placeHolder: "Choose a folder architecture for your Flite project",
    });
    if (!selected) return;

    const libItems = [
      {
        label: "Flite Runtime",
        description: "Echo + Weave + Flite (submodules) + Tween & Promise",
        detail: "Recommended — installs 100% of Flite's runtime dependencies automatically (requires git & network).",
        picked: true,
        kind: "flite",
      },
      {
        label: "WeaveKit",
        description: "Optional UI component kit for Weave (git submodule)",
        detail: "Pre-built themed Weave components & useTheme hook.",
        picked: false,
        kind: "weavekit",
      },
    ];
    const libPicks = await vscode.window.showQuickPick(libItems, {
      title: `Flite ${extVersion} — Libraries`,
      canPickMany: true,
      placeHolder: "Select Flite libraries to install (uncheck all to add manually later)",
    });
    if (!libPicks) return;

    const wantsFlite = libPicks.some((p) => p.kind === "flite");
    const wantsWeaveKit = libPicks.some((p) => p.kind === "weavekit");

    const arch = engine.initProject(targetDir, selected.key, projectName);
    let depNote = "";
    if (wantsFlite || wantsWeaveKit) {
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: "Flite: adding runtime dependencies..." },
        async () => {
          const res = engine.installFliteDependencies(targetDir, arch, { includeOptional: wantsWeaveKit });
          depNote = res.errors.length
            ? ` Dependency errors: ${res.errors.map((e) => `${e.id}: ${e.message}`).join(" | ")}.`
            : ` Added ${res.planned.map((p) => p.id).join(", ")} + Tween.luau & Promise.luau — ready to run!`;
        }
      );
    }
    if (locationChoice.mode === "new") {
      await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(targetDir), false);
    } else {
      refreshAll(targetDir);
      vscode.window.showInformationMessage(
        `Flite: Initialized "${projectName}" (${selected.key}, ${Object.keys(arch.kinds).length} kinds).${depNote}`
      );
    }
  });

  // Command: Switch Architecture
  const cmdSwitch = vscode.commands.registerCommand("flite.switch", async (rootHint) => {
    const root = await resolveWorkspaceRoot(rootHint);
    if (!root) return;
    const engine = await getEngine();
    const current = engine.readArchitecture(root);
    if (!current) {
      vscode.window.showWarningMessage("No project initialized yet — run 'Flite: Initialize Project' first.");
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
          description: "Copies src/ to .flite-backup/",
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
      { placeHolder: "How should Flite handle existing files in src/?" }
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
      `Flite: Switched to "${selected.key}"${note} (${Object.keys(next.kinds).length} make kinds).`
    );
  });

  // Command: Dynamic Make...
  const cmdMake = vscode.commands.registerCommand("flite.make", async (arg) => {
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
      vscode.window.showErrorMessage(`Flite: architecture.json has invalid JSON (${error}).`);
      return;
    }

    if (!arch) {
      const action = await vscode.window.showWarningMessage(
        "No architecture.json found in this workspace.",
        "Initialize Project"
      );
      if (action) vscode.commands.executeCommand("flite.init", root);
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
      const openCreated = vscode.workspace.getConfiguration("flite").get("openCreatedFile", true);
      if (openCreated && created.length > 0) {
        const doc = await vscode.workspace.openTextDocument(created[0].fullPath);
        await vscode.window.showTextDocument(doc);
      }
      vscode.window.showInformationMessage(
        `Flite: Created ${created.length} file(s)${skipped.length ? `, skipped ${skipped.length}` : ""} & synced project.`
      );
    } catch (err) {
      vscode.window.showErrorMessage(`Flite: ${err.message}`);
    }
  });

  // Command: Add Custom Class Kind
  const cmdAddKind = vscode.commands.registerCommand("flite.addKind", async (rootHint) => {
    const root = await resolveWorkspaceRoot(rootHint);
    if (!root) return;
    const engine = await getEngine();
    const arch = engine.readArchitecture(root);
    if (!arch) {
      vscode.window.showWarningMessage("Run 'Flite: Initialize Project' first.");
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
    vscode.window.showInformationMessage(`Flite: Added kind "${name.trim()}" to architecture.json.`);
  });

  // Command: Sync default.project.json & sourcemap.json
  const cmdSync = vscode.commands.registerCommand("flite.sync", async (rootHint) => {
    const root = await resolveWorkspaceRoot(rootHint);
    if (!root) return;
    const [engine, indexer] = await Promise.all([getEngine(), getIndexer()]);
    const arch = engine.readArchitecture(root);
    if (!arch) {
      vscode.window.showWarningMessage("No architecture.json found.");
      return;
    }
    engine.syncProjectJson(root, arch);
    indexCache.set(root, indexer.generateFliteTypes(root, arch).idx);
    vscode.window.showInformationMessage(`Flite: Synced default.project.json, sourcemap.json & FliteTypes.luau (${arch.architecture}).`);
  });

  // Command: Generate FliteTypes.luau
  const cmdTypes = vscode.commands.registerCommand("flite.types", async (rootHint) => {
    const root = await resolveWorkspaceRoot(rootHint);
    if (!root) return;
    const [engine, indexer] = await Promise.all([getEngine(), getIndexer()]);
    const arch = engine.readArchitecture(root);
    const { outRel, idx } = indexer.generateFliteTypes(root, arch);
    indexCache.set(root, idx);
    vscode.window.showInformationMessage(
      `Flite: Generated ${outRel} (${idx.fliteUnits.size} Flite units, ${idx.tags.size} tags).`
    );
  });

  const cmdRefresh = vscode.commands.registerCommand("flite.refresh", () => refreshAll());

  // Command: Add Starter Libraries (UI, Net, Sync, Tween)
  const cmdAddLibs = vscode.commands.registerCommand("flite.addLibraries", async (rootHint) => {
    const root = await resolveWorkspaceRoot(rootHint);
    if (!root) return;
    const engine = await getEngine();
    const arch = engine.readArchitecture(root);

    const picks = await vscode.window.showQuickPick(
      engine.STARTER_LIBRARIES.map((l) => ({
        label: l.id,
        description: l.file,
        detail: l.desc,
        picked: true,
      })),
      { canPickMany: true, placeHolder: "Select standalone libraries to install" }
    );
    if (!picks || picks.length === 0) return;

    const { installed, skipped } = engine.installStarterLibraries(
      root,
      arch,
      picks.map((p) => p.label)
    );
    await syncRoot(root);
    vscode.window.showInformationMessage(
      `Flite: Installed ${installed.length} library(s)${skipped.length ? `, skipped ${skipped.length} existing` : ""}.`
    );
  });

  // Command: Eject / Customize Template into .flite/templates/
  const cmdEjectTpl = vscode.commands.registerCommand("flite.ejectTemplate", async (rootHint) => {
    const root = await resolveWorkspaceRoot(rootHint);
    if (!root) return;
    const engine = await getEngine();

    const picks = Object.keys(engine.TEMPLATES).map((k) => ({
      label: k,
      description: `.flite/templates/${k}.luau`,
    }));
    const selected = await vscode.window.showQuickPick(picks, {
      placeHolder: "Pick a built-in template to eject into .flite/templates/ for customization",
    });
    if (!selected) return;

    const { outRel, outFull } = engine.ejectTemplate(root, selected.label);
    const doc = await vscode.workspace.openTextDocument(outFull);
    await vscode.window.showTextDocument(doc);
    vscode.window.showInformationMessage(`Flite: Ready to customize ${outRel}.`);
  });

  // Add Flite runtime dependencies (Echo, Weave, Flite) as git submodules
  const cmdInstallDeps = vscode.commands.registerCommand("flite.installDependencies", async (rootHint) => {
    const root = await resolveWorkspaceRoot(rootHint);
    if (!root) return;
    const engine = await getEngine();
    const { arch, error } = engine.readArchitectureSafe(root);
    if (!arch) {
      vscode.window.showErrorMessage(`Flite: ${error || "No architecture.json found — initialize a project first."}`);
      return;
    }
    const plan = engine.installFliteDependencies(root, arch, { dryRun: true });
    if (!plan.planned.length) {
      vscode.window.showInformationMessage("Flite: Echo, Weave, and Flite are already present in your Libraries folder.");
      return;
    }
    const confirm = await vscode.window.showInformationMessage(
      `Flite will run:\n${plan.planned.map((p) => p.cmd).join("\n")}`,
      { modal: true },
      "Add Submodules"
    );
    if (confirm !== "Add Submodules") return;
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: "Flite: adding dependencies..." },
      async () => {
        const res = engine.installFliteDependencies(root, arch);
        if (res.errors.length) {
          vscode.window.showErrorMessage(`Flite: ${res.errors.map((e) => `${e.id}: ${e.message}`).join(" | ")}`);
        } else {
          vscode.window.showInformationMessage(
            `Flite: added ${res.planned.map((p) => p.id).join(", ")}. Still needed manually: ${res.needsManual.join("; ")}`
          );
        }
      }
    );
  });

  // One-click Dev Terminals: Argon Serve & Storybook (rur-native)
  const runInProjectTerminal = async (title, cmd, rootHint) => {
    const root = await resolveWorkspaceRoot(rootHint);
    if (!root) return;
    const termName = `Flite: ${title} (${path.basename(root)})`;
    let term = vscode.window.terminals.find((t) => t.name === termName);
    if (!term) {
      term = vscode.window.createTerminal({ name: termName, cwd: root });
    }
    term.show(true);
    term.sendText(cmd, true);
  };

  const cmdOpenStudio = vscode.commands.registerCommand("flite.openStudio", async (rootHint) => {
    const root = rootHint ? await resolveWorkspaceRoot(rootHint) : getActiveRoot();
    await openStudioMenu(context, root, { outputChannel, runInProjectTerminal });
  });

  const cmdArgon = vscode.commands.registerCommand("flite.argonServe", (rootHint) =>
    runInProjectTerminal("Argon", "argon serve", rootHint)
  );
  const cmdStorybook = vscode.commands.registerCommand("flite.storybook", (rootHint) =>
    runInProjectTerminal("Storybook", "rur-native --rojo default.project.json", rootHint)
  );

  const intelliSenseDisposables = createIntelliSenseProviders(getLiveIndexForUri);
  const diagnosticDisposables = registerDiagnostics(getLiveIndexForUri);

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
    if (!fsPath.endsWith(".luau") || fsPath.endsWith("FliteTypes.luau")) return;
    const root = rootForUri(doc.uri);
    if (!root) return;
    invalidateRoot(root);
    clearTimeout(saveTimers.get(root));
    saveTimers.set(
      root,
      setTimeout(async () => {
        if (!vscode.workspace.getConfiguration("flite").get("autoSync", true)) return;
        const [engine, indexer] = await Promise.all([getEngine(), getIndexer()]);
        const arch = engine.readArchitecture(root);
        if (arch) {
          indexCache.set(root, indexer.generateFliteTypes(root, arch).idx);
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
    outputChannel,
    cmdOpenMenu,
    cmdInit,
    cmdSwitch,
    cmdMake,
    cmdAddKind,
    cmdSync,
    cmdTypes,
    cmdAddLibs,
    cmdEjectTpl,
    cmdInstallDeps,
    cmdOpenStudio,
    cmdArgon,
    cmdStorybook,
    cmdRefresh,
    archWatcher,
    srcWatcher,
    renameSub,
    saveSub,
    editorSub,
    foldersSub,
    ...intelliSenseDisposables,
    ...diagnosticDisposables
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
