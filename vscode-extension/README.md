# RbxCraft for VS Code

**Laravel Artisan-style project scaffolding, dynamic `Make` generators, and automatic Argon/Rojo `default.project.json` routing for Roblox.**

## Features
- **Initialize Project (`RbxCraft: Initialize Project`)**: Create a new Roblox project folder (or initialize your current folder) using **Feature-Sliced**, **VCS / MVC**, **ECS**, **Classic**, or **Custom** architecture.
- **Dynamic Make (`Ctrl+Alt+M` / `RbxCraft: Make...`)**: Automatically reads `architecture.json` and shows only the classes belonging to your architecture (e.g. 4 kinds for VCS, 2 for Feature-Sliced, or unlimited custom kinds).
- **Switch Architecture (`RbxCraft: Switch Architecture`)**: Switch architectures safely with **Backup & clean switch** (saves old `src/` + configs to `.rbxcraft-backup/`), **Keep existing files**, or **Clean switch**, plus optional custom-kind preservation.
- **Add Custom Class Kinds (`RbxCraft: Add Custom Class Kind`)**: Define new classes (`weapon`, `npc`, `quest`, etc.) with DataModel routing rules right from VS Code.
- **Explorer Sidebar + Status Bar + Auto-Sync**: One-click `+ New <kind>` buttons in the Explorer sidebar, live status bar indicator, and automatic `default.project.json` recompilation on file create/delete.

## Extension Settings
- `rbxcraft.autoSync` *(default: `true`)* — Automatically recompile `default.project.json` when `.luau` files in `src/` are added or deleted.
- `rbxcraft.openCreatedFile` *(default: `true`)* — Open the first generated file in the editor right after `RbxCraft: Make...`.
