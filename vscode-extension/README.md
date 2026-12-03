# Flite for VS Code

**The official VS Code extension for [Flite](https://github.com/royhanantariksaaa/flite-rbx) & Roblox Luau — architecture-agnostic scaffolding, dynamic `Make...` generators, Argon/Rojo routing, and native Luau IntelliSense.**

## Features

- **Sidebar Control Panel** (`Flite` in the Explorer sidebar): Initialize projects, switch architectures (`Flite`, `Feature-Sliced`, `VCS`, `ECS`, `Classic`, `Custom`), run dynamic `Make...` (`Ctrl+Alt+M`), add custom class kinds, eject templates to `.flite/templates/`, and launch Argon Serve or Storybook in one click.
- **Auto-Sync**: Automatically compiles `default.project.json`, `sourcemap.json`, and `FliteTypes.luau` on startup, file rename, and `.luau` save.
- **Native Flite & Luau IntelliSense**:
  - Autocomplete, Hover, and `Ctrl+Click` Go-to-Definition for `Flite.useServer(...)`, `self:useServer(...)`, `self:useClient(...)`, `self:useShared(...)`, `Flite.useShared(...)`, and `self:useState(...)`.
  - Proxy member autocomplete (`unit.method`, replicated states, signals).
  - `CollectionService` tags and direct `require(...)`.
- **Live Security & Boundary Diagnostics**: Flags client→server boundary violations, `Flite.server`/`Flite.client` placement mistakes, unprotected `self:expose(...)`, legacy `wait()`/`spawn()`, and raw `:SetAsync()` calls.
