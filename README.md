# Flite Tools

**The official CLI, architecture scaffolder, Argon/Rojo router, and VS Code IntelliSense suite for [Flite](https://github.com/royhanantariksaaa/flite-rbx) & Roblox Luau.**

Choose any architecture upfront (**Flite**, **Feature-Sliced**, **VCS / MVC**, **ECS**, **Classic**, or **Custom**), define your own classes in `architecture.json`, and generate properly-routed Luau files with one command or one click in VS Code.

## Quick Start (CLI)

```powershell
# 1. Pick an architecture interactively (or pass: flite | feature-sliced | vcs | ecs | classic | custom)
node cli/bin/flite.mjs init --dir C:\Temp\my-game

# 2. Dynamic make menu (shows only the classes defined in architecture.json!)
node cli/bin/flite.mjs make --dir C:\Temp\my-game

# 3. Add your own custom class to architecture.json
node cli/bin/flite.mjs add-kind --dir C:\Temp\my-game

# 4. Watch files, auto-compile default.project.json & sourcemap.json, and launch argon serve
node cli/bin/flite.mjs dev --dir C:\Temp\my-game
```

Link globally with `npm link` inside this repo to use `flite` anywhere on your machine.

## Quick Start (VS Code Extension)

1. Install `vscode-extension/flite-vscode-0.4.0.vsix` (or open `vscode-extension/` and press **F5**).
2. Open any Roblox project folder and look at the **Flite** panel in the Explorer sidebar (or press `Ctrl+Shift+P` → `Flite: Initialize Project` / `Flite: Make...` / `Ctrl+Alt+M`).
3. Enjoy instant autocomplete, Hover docs, and `Ctrl+Click` Go-to-Definition for `Flite.useServer(...)`, `self:useServer(...)`, `self:useClient(...)`, `self:useState(...)`, `self:useShared(...)`, `CollectionService` tags, and direct `require(...)`.

## Built-In Architectures (All Flite + Weave Powered)

Every architecture preset runs on **Flite** (`Flite.server`, `Flite.client`, `Flite.shared`), **Weave** UI, and automatic `ServerBoot`/`ClientBoot` scripts — you simply pick the folder layout you prefer:

| Preset | Make Kinds | How Files Route |
| :--- | :--- | :--- |
| `feature-sliced` | `feature`, `server`, `client`, `shared`, `ui` (5) | Colocated `src/Features/<Name>/` split automatically across `ServerScriptService`, `StarterPlayerScripts`, and `ReplicatedStorage` |
| `vcs` | `service`, `controller`, `view`, `model` (4) | Flite Services → Server, Controllers → Client, Weave Views & Shared Models → ReplicatedStorage |
| `ecs` | `component`, `system`, `client-system` (3) | Components → Shared, Flite Heartbeat Systems routed to Server / Client |
| `classic` | `shared`, `server`, `client` (3) | Standard 3-folder Rojo/Argon tree powered by Flite |
| `custom` | User-defined (`N`) | Start clean with Flite and add unlimited custom classes via `flite add-kind` or VS Code |
