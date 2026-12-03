# RbxCraft

**Laravel Artisan-style architecture scaffolder, dynamic `make` generators, and Argon/Rojo `default.project.json` router for Roblox.**

Choose any architecture upfront (**Feature-Sliced**, **VCS / MVC**, **ECS**, **Classic**, or **Custom**), define your own classes in `architecture.json`, and generate properly-routed Luau files with one command or one click in VS Code.

## Quick Start (CLI)

```powershell
# 1. Pick an architecture interactively (or pass: feature-sliced | vcs | ecs | classic | custom)
node cli/bin/rbxcraft.mjs init --dir C:\Temp\my-game

# 2. Dynamic make menu (shows only the classes defined in architecture.json!)
node cli/bin/rbxcraft.mjs make --dir C:\Temp\my-game

# 3. Add your own custom class to architecture.json
node cli/bin/rbxcraft.mjs add-kind --dir C:\Temp\my-game

# 4. Watch files, auto-compile default.project.json, and launch argon serve
node cli/bin/rbxcraft.mjs dev --dir C:\Temp\my-game
```

Link globally with `npm link` inside this repo to use `rbxcraft` anywhere on your machine.

## Quick Start (VS Code Extension)

1. Open `vscode-extension/` in VS Code.
2. Press **F5** to launch an Extension Development Host window.
3. Open any Roblox project folder and look at the **RbxCraft** panel in the Explorer sidebar (or press `Ctrl+Shift+P` → `RbxCraft: Initialize Architecture` / `RbxCraft: Make...`).

## Built-In Architectures

| Preset | Make Kinds | How Files Route |
| :--- | :--- | :--- |
| `feature-sliced` | `feature`, `ui` (2) | Colocated `src/Features/<Name>/` split automatically across `ReplicatedStorage`, `ServerScriptService`, and `StarterPlayerScripts` |
| `vcs` | `service`, `controller`, `view`, `model` (4) | `Services` → Server, `Controllers` → Client, `Views` & `Models` → ReplicatedStorage |
| `ecs` | `component`, `system`, `client-system` (3) | `Components` → Shared, `Systems` routed by `.server` / `.client` |
| `classic` | `shared`, `server`, `client` (3) | Standard 3-folder Rojo/Argon tree |
| `custom` | User-defined (`N`) | Add unlimited custom classes via `rbxcraft add-kind` or VS Code |
