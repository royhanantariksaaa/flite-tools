const vscode = require("vscode");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawn, execFileSync } = require("node:child_process");

const RECENT_PLACES_KEY = "flite.recentPlaceIds";

/**
 * Locate the Roblox Studio executable on Windows, macOS, or Linux.
 * Respects `flite.studioPath` if configured.
 */
function findRobloxStudioExecutable(customPath) {
  if (customPath && typeof customPath === "string" && customPath.trim()) {
    const trimmed = customPath.trim();
    if (fs.existsSync(trimmed)) return trimmed;
  }

  const platform = process.platform;
  if (platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const roots = [
      path.join(localAppData, "Roblox", "Versions"),
      path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Roblox", "Versions"),
      path.join(process.env.ProgramFiles || "C:\\Program Files", "Roblox", "Versions"),
    ];

    const candidates = [];
    for (const versionsDir of roots) {
      if (!fs.existsSync(versionsDir)) continue;
      let entries;
      try {
        entries = fs.readdirSync(versionsDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const exe = path.join(versionsDir, entry.name, "RobloxStudioBeta.exe");
        if (fs.existsSync(exe)) {
          try {
            const stat = fs.statSync(exe);
            candidates.push({ exe, mtimeMs: stat.mtimeMs });
          } catch {
            candidates.push({ exe, mtimeMs: 0 });
          }
        }
      }
    }

    if (candidates.length > 0) {
      candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
      return candidates[0].exe;
    }
    return null;
  }

  if (platform === "darwin") {
    const appPath = "/Applications/RobloxStudio.app";
    if (fs.existsSync(appPath)) return appPath;
    const userApp = path.join(os.homedir(), "Applications", "RobloxStudio.app");
    if (fs.existsSync(userApp)) return userApp;
    return null;
  }

  // Linux (Vinegar)
  for (const bin of ["vinegar", "/usr/bin/vinegar", "/usr/local/bin/vinegar"]) {
    if (fs.existsSync(bin)) return bin;
  }
  return null;
}

/**
 * Scan workspace root (and immediate subdirectories) for .rbxl / .rbxlx place files.
 */
function findWorkspacePlaceFiles(root) {
  if (!root || !fs.existsSync(root)) return [];
  const results = [];
  const ignoreDirs = new Set(["node_modules", ".git", ".flite-backup", "dist", "out"]);

  const scanDir = (dir, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isFile() && /\.(rbxl|rbxlx)$/i.test(entry.name)) {
        results.push({
          name: entry.name,
          relPath: path.relative(root, full),
          fullPath: full,
        });
      } else if (entry.isDirectory() && depth < 1 && !ignoreDirs.has(entry.name) && !entry.name.startsWith(".")) {
        scanDir(full, depth + 1);
      }
    }
  };

  scanDir(root, 0);
  results.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return results;
}

/**
 * Spawn a new detached Roblox Studio instance (empty, with a local .rbxl/.rbxlx file, or a cloud Place ID).
 */
async function launchStudio({ placeFile, placeId, outputChannel }) {
  const customPath = vscode.workspace.getConfiguration("flite").get("studioPath", "");
  const exePath = findRobloxStudioExecutable(customPath);

  // Cloud Place ID: open via roblox-studio: URI protocol
  if (placeId) {
    const uri = `roblox-studio:1+launchmode:edit+task:EditPlace+placeId:${placeId}`;
    outputChannel?.appendLine(`[studio] Opening Place ID ${placeId} via protocol`);
    await vscode.env.openExternal(vscode.Uri.parse(uri));
    return true;
  }

  const platform = process.platform;
  if (platform === "win32") {
    if (exePath) {
      const args = placeFile ? [placeFile] : [];
      outputChannel?.appendLine(`[studio] Spawning ${exePath}${placeFile ? ` "${placeFile}"` : ""}`);
      const child = spawn(exePath, args, {
        detached: true,
        stdio: "ignore",
        windowsHide: false,
      });
      child.unref();
      return true;
    }
    if (placeFile) {
      outputChannel?.appendLine(`[studio] Opening place via OS shell: ${placeFile}`);
      await vscode.env.openExternal(vscode.Uri.file(placeFile));
      return true;
    }
    vscode.window.showErrorMessage(
      "Flite: Could not find RobloxStudioBeta.exe. Set 'flite.studioPath' in VS Code Settings."
    );
    return false;
  }

  if (platform === "darwin") {
    const args = ["-n", "-a", exePath || "RobloxStudio"];
    if (placeFile) args.push(placeFile);
    outputChannel?.appendLine(`[studio] Spawning open ${args.join(" ")}`);
    const child = spawn("open", args, { detached: true, stdio: "ignore" });
    child.unref();
    return true;
  }

  if (exePath) {
    const args = placeFile ? ["studio", "run", placeFile] : ["studio", "run"];
    outputChannel?.appendLine(`[studio] Spawning ${exePath} ${args.join(" ")}`);
    const child = spawn(exePath, args, { detached: true, stdio: "ignore" });
    child.unref();
    return true;
  }

  vscode.window.showErrorMessage(
    "Flite: Could not find Roblox Studio. Set 'flite.studioPath' in VS Code Settings."
  );
  return false;
}

/**
 * Build the current project into a .rbxl file using Argon CLI, then launch it in Studio.
 */
async function buildAndOpenWithArgon(root, outputChannel) {
  const projectJson = path.join(root, "default.project.json");
  if (!fs.existsSync(projectJson)) {
    vscode.window.showErrorMessage("Flite: No default.project.json found in workspace. Run 'Flite: Sync' first.");
    return false;
  }

  let projectName = path.basename(root);
  try {
    const parsed = JSON.parse(fs.readFileSync(projectJson, "utf8"));
    if (parsed && typeof parsed.name === "string" && parsed.name.trim()) {
      projectName = parsed.name.trim();
    }
  } catch {
    // fallback to folder name
  }

  const outFile = path.join(root, `${projectName}.rbxl`);
  let built = false;

  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Flite: Building ${projectName}.rbxl via Argon...` },
    async () => {
      try {
        outputChannel?.appendLine(`[studio] argon build -o "${outFile}"`);
        execFileSync("argon", ["build", "-o", outFile], { cwd: root, stdio: "pipe" });
        built = true;
      } catch (err) {
        const msg = err.stderr ? err.stderr.toString().trim() : err.message;
        outputChannel?.appendLine(`[studio] argon build failed: ${msg}`);
        vscode.window.showErrorMessage(`Flite: Argon build failed — ${msg}`);
      }
    }
  );

  if (!built) return false;
  return launchStudio({ placeFile: outFile, outputChannel });
}

/**
 * Argon-style Roblox Studio launcher QuickPick.
 */
async function openStudioMenu(context, root, { outputChannel, runInProjectTerminal }) {
  const placeFiles = findWorkspacePlaceFiles(root);
  const recentIds = context.workspaceState.get(RECENT_PLACES_KEY, []);
  const hasProjectJson = root && fs.existsSync(path.join(root, "default.project.json"));

  const items = [
    { label: "Launch", kind: vscode.QuickPickItemKind.Separator },
    {
      label: "$(window) Open Empty Studio Instance",
      description: "Launch a new Roblox Studio window",
      action: "empty",
    },
    ...(hasProjectJson
      ? [
          {
            label: "$(play) Open Studio + Start Argon Serve",
            description: "Launch Studio & live-sync this project",
            action: "studioAndServe",
          },
          {
            label: "$(file-binary) Build & Open Place (Argon)",
            description: "Run argon build and open the .rbxl in Studio",
            action: "buildAndOpen",
          },
        ]
      : []),
    {
      label: "$(globe) Open Cloud Place by Place ID...",
      description: "Launch a published Roblox place in Studio",
      action: "placeId",
    },
  ];

  if (placeFiles.length > 0) {
    items.push({ label: "Workspace Places", kind: vscode.QuickPickItemKind.Separator });
    for (const pf of placeFiles) {
      items.push({
        label: `$(file) ${pf.name}`,
        description: pf.relPath,
        action: "openFile",
        filePath: pf.fullPath,
      });
    }
  }

  if (recentIds.length > 0) {
    items.push({ label: "Recent Place IDs", kind: vscode.QuickPickItemKind.Separator });
    for (const id of recentIds) {
      items.push({
        label: `$(history) Place ${id}`,
        description: `roblox-studio:// placeId:${id}`,
        action: "openRecentId",
        placeId: id,
      });
    }
  }

  const picked = await vscode.window.showQuickPick(items, {
    title: "Flite — Open Roblox Studio",
    placeHolder: "Choose a Roblox Studio instance or place to open...",
    matchOnDescription: true,
  });
  if (!picked) return;

  if (picked.action === "empty") {
    const ok = await launchStudio({ outputChannel });
    if (ok) vscode.window.showInformationMessage("Flite: Launched Roblox Studio.");
  } else if (picked.action === "studioAndServe") {
    const defaultPlace = placeFiles[0]?.fullPath;
    const ok = await launchStudio({ placeFile: defaultPlace, outputChannel });
    await runInProjectTerminal("Argon", "argon serve", root);
    if (ok) {
      vscode.window.showInformationMessage(
        `Flite: Launched Roblox Studio${defaultPlace ? ` (${path.basename(defaultPlace)})` : ""} & started Argon Serve.`
      );
    }
  } else if (picked.action === "buildAndOpen") {
    const ok = await buildAndOpenWithArgon(root, outputChannel);
    if (ok) vscode.window.showInformationMessage("Flite: Built place & opened in Roblox Studio.");
  } else if (picked.action === "openFile") {
    const ok = await launchStudio({ placeFile: picked.filePath, outputChannel });
    if (ok) vscode.window.showInformationMessage(`Flite: Opened ${path.basename(picked.filePath)} in Roblox Studio.`);
  } else if (picked.action === "openRecentId") {
    await launchStudio({ placeId: picked.placeId, outputChannel });
  } else if (picked.action === "placeId") {
    const entered = await vscode.window.showInputBox({
      prompt: "Enter Roblox Place ID (numeric)",
      placeHolder: "e.g. 71695237266498",
      validateInput: (v) => (/^\d+$/.test(v.trim()) ? null : "Place ID must be a positive integer."),
    });
    if (!entered) return;
    const id = entered.trim();
    const updated = [id, ...recentIds.filter((x) => x !== id)].slice(0, 5);
    await context.workspaceState.update(RECENT_PLACES_KEY, updated);
    await launchStudio({ placeId: id, outputChannel });
  }
}

module.exports = {
  findRobloxStudioExecutable,
  findWorkspacePlaceFiles,
  launchStudio,
  buildAndOpenWithArgon,
  openStudioMenu,
};
