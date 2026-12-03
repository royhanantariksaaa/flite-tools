# Changelog

## 0.4.0
- Rebranded **RbxCraft** → **Flite** (`flite-tools` / `flite-vscode` / `flite` CLI).
- Added native architecture-agnostic **Flite** preset (`Flite.server`, `Flite.client`, `Flite.shared`).
- Added Flite project indexer & IntelliSense (`Flite.use`, `self:use`, `self:useClient`, `self:useShared`, `self:useState`, proxy `.` methods/states/signals, Hover, and `Ctrl+Click` Go-to-Definition).
- Emits `FliteServerName`, `FliteClientName`, and `FliteSharedName` in `FliteTypes.luau`.

## 0.3.0
- Added **Starter Library Kit** (`UI.luau`, `Net.luau`, `Sync.luau`, `Tween.luau`) bundled right inside the extension — selectable during `Initialize Project` or anytime via `RbxCraft: Add Starter Libraries`.
- Added **Live Roblox Security & Boundary Diagnostics** (`rbxcraft.diagnostics`): real-time VS Code warnings/errors for Client→ServerScriptService access, unvalidated `Net.fn()`, legacy `wait()`/`spawn()`, and `:SetAsync()`.
- Added **Custom Templates** (`.rbxcraft/templates/*.luau`) + `RbxCraft: Eject / Customize Template` command.
- Added **One-Click Dev Controls** right in the Explorer sidebar: `Start Argon Serve` and `Open Storybook (rur-native)`.
- Full multi-root workspace support, automatic `sourcemap.json`, safe JSON recovery, manual helper file routing, `init.luau` support, and collision warnings.

## 0.2.0
- Added **Project Indexer & `CraftTypes.luau` Codegen** (`rbxcraft types` / `RbxCraft: Generate CraftTypes.luau`): auto-generates strict Luau unions for `CssClass`, `StoreName`, `TagName`, and every architecture kind (`ServiceName`, `FeatureName`, custom kinds).
- Added **Native VS Code Luau IntelliSense** (Completion, Hover, and Ctrl+Click Go-to-Definition):
  - `UI.css` `class = "..."` autocomplete, property hover preview, and Go-to-Definition straight to `Theme.luau`.
  - `UI.luau` string-literal completions (`align`, `alignX`, `alignY`, `justify`, `direction`) and `UI.Particles` (`ParticleEmitter2D`) prop completions.
  - Framework registry (`Craft.get` / `GetService` / `getFeature`) and `CollectionService` tag autocomplete + Go-to-Definition.

## 0.1.0
- Initial release of **RbxCraft** for VS Code.
- `RbxCraft: Initialize Project` (current folder or new project folder) with 5 presets (`feature-sliced`, `vcs`, `ecs`, `classic`, `custom`).
- `RbxCraft: Switch Architecture` with **Backup & clean switch** (`.rbxcraft-backup/`), **Keep existing `src/`**, and **Clean switch** modes + optional custom-kind preservation.
- Dynamic `RbxCraft: Make...` (`Ctrl+Alt+M`) adapting automatically to `architecture.json`.
- `RbxCraft: Add Custom Class Kind` wizard.
- Explorer sidebar view, status bar architecture badge, and automatic `default.project.json` syncing.
