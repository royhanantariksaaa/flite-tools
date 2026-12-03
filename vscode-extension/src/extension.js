const vscode = require("vscode");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

let enginePromise = null;
function getEngine() {
  if (!enginePromise) {
    const enginePath = path.resolve(__dirname, "../../cli/src/engine.mjs");
    enginePromise = import(pathToFileURL(enginePath).href);
  }
  return enginePromise;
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
    const arch = engine.readArchitecture(root);

    if (!arch) {
      const initItem = new vscode.TreeItem("Initialize Architecture...", vscode.TreeItemCollapsibleState.None);
      initItem.iconPath = new vscode.ThemeIcon("sparkle");
      initItem.command = { command: "rbxcraft.init", title: "Initialize Architecture" };
      return [initItem];
    }

    const items = [];
    const header = new vscode.TreeItem(`Architecture: ${arch.architecture}`, vscode.TreeItemCollapsibleState.None);
    header.iconPath = new vscode.ThemeIcon("layers");
    header.description = `${Object.keys(arch.kinds || {}).length} kinds`;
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

    return items;
  }
}

function activate(context) {
  const tree = new RbxCraftTreeProvider();
  vscode.window.registerTreeDataProvider("rbxcraft.explorer", tree);

  // Command: Initialize Architecture
  const cmdInit = vscode.commands.registerCommand("rbxcraft.init", async () => {
    const root = getWorkspaceRoot();
    if (!root) return;
    const engine = await getEngine();

    const picks = Object.entries(engine.PRESETS).map(([key, p]) => ({
      label: p.name,
      description: key,
      detail: p.description,
      key,
    }));

    const selected = await vscode.window.showQuickPick(picks, {
      placeHolder: "Choose a Roblox architecture for this project",
    });
    if (!selected) return;

    const arch = engine.initProject(root, selected.key);
    tree.refresh();
    vscode.window.showInformationMessage(
      `RbxCraft: Initialized "${selected.key}" (${Object.keys(arch.kinds).length} make kinds).`
    );
  });

  // Command: Dynamic Make...
  const cmdMake = vscode.commands.registerCommand("rbxcraft.make", async (preselectedKind) => {
    const root = getWorkspaceRoot();
    if (!root) return;
    const engine = await getEngine();
    const arch = engine.readArchitecture(root);

    if (!arch) {
      const action = await vscode.window.showWarningMessage(
        "No architecture.json found in this workspace.",
        "Initialize Architecture"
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
      if (created.length > 0) {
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

  const cmdRefresh = vscode.commands.registerCommand("rbxcraft.refresh", () => tree.refresh());

  // Auto-sync default.project.json when architecture.json or src/**/*.luau changes
  const archWatcher = vscode.workspace.createFileSystemWatcher("**/architecture.json");
  archWatcher.onDidChange(() => tree.refresh());
  archWatcher.onDidCreate(() => tree.refresh());
  archWatcher.onDidDelete(() => tree.refresh());

  const srcWatcher = vscode.workspace.createFileSystemWatcher("**/src/**/*.luau");
  const autoSync = async () => {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!root) return;
    const engine = await getEngine();
    const arch = engine.readArchitecture(root);
    if (arch) engine.syncProjectJson(root, arch);
  };
  srcWatcher.onDidCreate(autoSync);
  srcWatcher.onDidDelete(autoSync);

  context.subscriptions.push(cmdInit, cmdMake, cmdAddKind, cmdSync, cmdRefresh, archWatcher, srcWatcher);
}

function deactivate() {}

module.exports = { activate, deactivate };
