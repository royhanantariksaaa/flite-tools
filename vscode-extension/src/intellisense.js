const vscode = require("vscode");

const UI_LITERAL_PROPS = {
  align: ["start", "center", "end"],
  alignY: ["start", "center", "end"],
  justify: ["start", "center", "end", "spaceBetween", "spaceAround", "spaceEvenly"],
  alignX: ["left", "center", "right"],
  direction: ["vertical", "horizontal"],
};

const PARTICLES_PROPS = [
  ["texture", "Prop<string>", 'Asset ID ("rbxassetid://...") for each 2D particle sprite'],
  ["rate", "Prop<number>", "Particles per second (0 for manual :Emit() bursts only)"],
  ["lifetime", "Prop<NumberRange>", "Min/max lifespan in seconds"],
  ["speed", "Prop<NumberRange>", "Initial speed range in pixels/sec"],
  ["size", "Prop<NumberSequence>", "Particle pixel size curve over lifetime"],
  ["color", "Prop<ColorSequence>", "Color tint curve over lifetime"],
  ["transparency", "Prop<NumberSequence>", "Alpha fade curve (0 = opaque, 1 = invisible)"],
  ["spreadAngle", "Prop<Vector2 | number>", "Emission spread (e.g. Vector2.new(180, 180) for 360°)"],
  ["acceleration", "Prop<Vector2>", "2D gravity or wind vector"],
  ["drag", "Prop<number>", "Air resistance slowdown"],
  ["rotation", "Prop<NumberRange>", "Initial spin angle range"],
  ["rotSpeed", "Prop<NumberRange>", "Angular velocity range"],
  ["squash", "Prop<NumberSequence>", "Squash-and-stretch curve"],
  ["timeScale", "Prop<number>", "Slow-motion or speed-up multiplier"],
  ["zIndex", "Prop<number>", "Draw order ZIndex"],
  ["enabled", "Prop<boolean>", "Toggle continuous emission"],
];

function getStringTokenAt(lineText, col) {
  const re = /(["'])([^"']*)\1/g;
  let m;
  while ((m = re.exec(lineText)) !== null) {
    const start = m.index + 1;
    const end = m.index + m[0].length - 1;
    if (col >= start && col <= end) {
      return { value: m[2], start, end, beforeQuote: lineText.slice(0, m.index) };
    }
  }
  return null;
}

function getWordInClassString(str, offsetInStr) {
  let s = offsetInStr;
  let e = offsetInStr;
  while (s > 0 && /[A-Za-z0-9_-]/.test(str[s - 1])) s--;
  while (e < str.length && /[A-Za-z0-9_-]/.test(str[e])) e++;
  return str.slice(s, e);
}

function isServerContext(document, docText) {
  const fsPath = document.uri.fsPath || "";
  return /\bFlite\.server\s*\(/.test(docText) || /(?:\.server|Server)\.luau?$/i.test(fsPath);
}

function lookupFliteUnit(fliteUnits, role, name, allowSharedFallback) {
  return (
    fliteUnits.get(`${role}:${name}`) ||
    (allowSharedFallback && role === "server" ? fliteUnits.get(`shared:${name}`) : null) ||
    null
  );
}

function resolveFliteVar(docText, varName) {
  const escaped = varName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`\\blocal\\s+${escaped}\\s*=\\s*(?:self:(useClient|useShared|use)|Flite\\.(useShared|use))\\s*\\(\\s*["']([^"']+)["']\\s*\\)`);
  const m = docText.match(re);
  if (!m) return null;
  const callKind = m[1] || m[2];
  const role = callKind === "useClient" ? "client" : callKind === "useShared" ? "shared" : "server";
  return { role, name: m[3], key: `${role}:${m[3]}` };
}

function formatFliteUnitDoc(unit) {
  const lines = [`**Flite.${unit.role}** \`"${unit.name}"\` — \`${unit.rel}:${unit.line + 1}\``];
  if (unit.states.length) {
    lines.push("", "**States:** " + unit.states.map((s) => `\`${s.name}\` (${s.kind})`).join(", "));
  }
  if (unit.methods.length) {
    lines.push(
      "",
      "**Exposed Methods:** " +
        unit.methods.map((m) => `\`${m.name}(${m.args.join(", ")})\``).join(", ")
    );
  }
  if (unit.signals.length) {
    lines.push("", "**Signals:** " + unit.signals.map((s) => `\`${s.name}\` (${s.kind})`).join(", "));
  }
  return new vscode.MarkdownString(lines.join("\n"));
}

function createIntelliSenseProviders(getIndexForUri) {
  const selector = [{ language: "luau" }, { pattern: "**/*.luau" }];

  // 1. CompletionItemProvider
  const completionProvider = vscode.languages.registerCompletionItemProvider(
    selector,
    {
      async provideCompletionItems(document, position) {
        const linePrefix = document.lineAt(position).text.slice(0, position.character);
        const idx = await getIndexForUri(document.uri);
        if (!idx) return undefined;

        // A. UI.css class = "..." (supports multiple space-separated classes)
        if (/\bclass\s*=\s*["'][^"']*$/.test(linePrefix)) {
          const items = [];
          for (const [cls, info] of idx.cssClasses.entries()) {
            const item = new vscode.CompletionItem(cls, vscode.CompletionItemKind.Color);
            item.detail = `UI.css class (${info.rel})`;
            item.documentation = new vscode.MarkdownString().appendCodeblock(`.[${cls}] = ${info.body}`, "luau");
            items.push(item);
          }
          return items;
        }

        // B. UI.luau string-literal props (solves Luau intersection autocomplete bug)
        const litMatch = linePrefix.match(/\b(align|alignX|alignY|justify|direction)\s*=\s*["'][^"']*$/);
        if (litMatch) {
          const propName = litMatch[1];
          const values = UI_LITERAL_PROPS[propName] || [];
          return values.map((v) => {
            const item = new vscode.CompletionItem(v, vscode.CompletionItemKind.EnumMember);
            item.detail = `UI.luau ${propName} literal`;
            return item;
          });
        }

        // C0. Flite unit lookups: Flite.use("...") / self:use("...") / self:useClient("...") / self:useShared("...") / Flite.useShared("...") / self:useState("...", ...)
        const fliteUnits = idx.fliteUnits;
        if (fliteUnits && fliteUnits.size > 0) {
          // C0a. Second arg of self:useState("Unit", "|") or self:useState(unitVar, "|")
          const stateFieldMatch = linePrefix.match(/:useState\s*\(\s*(?:["']([^"']+)["']|([A-Za-z_][A-Za-z0-9_]*))\s*,\s*["'][^"']*$/);
          if (stateFieldMatch) {
            const targetKey = stateFieldMatch[1]
              ? `server:${stateFieldMatch[1]}`
              : resolveFliteVar(document.getText(), stateFieldMatch[2])?.key;
            const unit = targetKey ? fliteUnits.get(targetKey) : null;
            if (unit && unit.states.length) {
              return unit.states.map((st) => {
                const item = new vscode.CompletionItem(st.name, vscode.CompletionItemKind.Field);
                item.detail = `Flite ${st.kind} (${unit.name})`;
                item.documentation = new vscode.MarkdownString(
                  `**${unit.name}.${st.name}** — \`${st.kind}\`\n\nDefined in \`${unit.rel}:${st.line + 1}\``
                );
                return item;
              });
            }
          }

          // C0b. First arg of Flite.use / self:use / self:useClient / self:useShared / Flite.useShared / self:useState
          const fliteLookupMatch = linePrefix.match(/(?:Flite\.(useShared|use)|:(useClient|useShared|useState|use))\s*\(\s*["'][^"']*$/);
          if (fliteLookupMatch) {
            const callKind = fliteLookupMatch[1] || fliteLookupMatch[2];
            const inServer = isServerContext(document, document.getText());
            const allowedRoles =
              callKind === "useClient"
                ? new Set(["client"])
                : callKind === "useShared"
                  ? new Set(["shared"])
                  : callKind === "use" && inServer
                    ? new Set(["server", "shared"])
                    : new Set(["server"]);
            const items = [];
            for (const unit of fliteUnits.values()) {
              if (!allowedRoles.has(unit.role)) continue;
              const item = new vscode.CompletionItem(unit.name, vscode.CompletionItemKind.Module);
              item.detail = `Flite.${unit.role} (${unit.rel})`;
              item.documentation = formatFliteUnitDoc(unit);
              items.push(item);
            }
            if (items.length) return items;
          }

          // C0c. Proxy member completion: `coinsUnit.|` where `local coinsUnit = self:use("Coins")`
          const memberMatch = linePrefix.match(/\b([A-Za-z_][A-Za-z0-9_]*)\.\s*[A-Za-z0-9_]*$/);
          if (memberMatch) {
            const docText = document.getText();
            const inServer = isServerContext(document, docText);
            const resolved = resolveFliteVar(docText, memberMatch[1]);
            const unit = resolved ? lookupFliteUnit(fliteUnits, resolved.role, resolved.name, inServer) : null;
            if (unit) {
              const items = [];
              for (const m of unit.methods) {
                const item = new vscode.CompletionItem(m.name, vscode.CompletionItemKind.Method);
                item.detail = inServer
                  ? `(${m.args.join(", ")})  [${unit.name}]`
                  : `(${m.args.join(", ")}) -> Promise  [${unit.name}]`;
                item.documentation = new vscode.MarkdownString(
                  `Exposed Flite method on **${unit.name}** (\`${unit.rel}:${m.line + 1}\`)`
                );
                items.push(item);
              }
              for (const st of unit.states) {
                const item = new vscode.CompletionItem(st.name, vscode.CompletionItemKind.Field);
                item.detail = `${st.kind}  [${unit.name}]`;
                item.documentation = new vscode.MarkdownString(
                  `Replicated Flite state on **${unit.name}** (\`${unit.rel}:${st.line + 1}\`)`
                );
                items.push(item);
              }
              for (const sig of unit.signals) {
                const item = new vscode.CompletionItem(sig.name, vscode.CompletionItemKind.Event);
                item.detail = `${sig.kind}  [${unit.name}]`;
                item.documentation = new vscode.MarkdownString(
                  `Flite signal on **${unit.name}** (\`${unit.rel}:${sig.line + 1}\`)`
                );
                items.push(item);
              }
              if (items.length) return items;
            }
          }
        }

        // C. Framework Registry lookups: Craft.get("...") / GetService("...") / getService("...")
        if (/(?:Craft\.get|GetService|getService|getFeature|getController)\s*\(\s*["'][^"']*$/.test(linePrefix)) {
          const items = [];
          for (const [kind, map] of idx.entitiesByKind.entries()) {
            for (const [name, info] of map.entries()) {
              const item = new vscode.CompletionItem(name, vscode.CompletionItemKind.Class);
              item.detail = `${kind} -> ${info.target}`;
              item.documentation = new vscode.MarkdownString(`**${name}** (\`${kind}\`)\n\nFile: \`${info.rel}\`\n\nRoblox Target: \`${info.target}\``);
              items.push(item);
            }
          }
          return items;
        }

        // D. CollectionService Tags
        if (/(?:GetTagged|AddTag|HasTag|GetInstanceAddedSignal)\s*\(\s*(?:[^,"')]+,\s*)?["'][^"']*$/.test(linePrefix)) {
          const items = [];
          for (const [tag, info] of idx.tags.entries()) {
            const item = new vscode.CompletionItem(tag, vscode.CompletionItemKind.Constant);
            item.detail = `CollectionService tag (${info.rel})`;
            items.push(item);
          }
          return items;
        }

        // E. UI.Particles({ ... }) / particles = { ... } prop completions
        const windowStart = Math.max(0, position.line - 16);
        const contextText = document.getText(new vscode.Range(windowStart, 0, position.line, position.character));
        if (/(?:UI\.Particles\s*\(\s*\{|particles\s*=\s*\{)[^}]*$/.test(contextText)) {
          return PARTICLES_PROPS.map(([prop, typeStr, desc]) => {
            const item = new vscode.CompletionItem(prop, vscode.CompletionItemKind.Property);
            item.detail = typeStr;
            item.documentation = new vscode.MarkdownString(`**ParticleEmitter2D** — ${desc}`);
            item.insertText = `${prop} = `;
            return item;
          });
        }

        // F. Direct ModuleScript auto-require when typing an identifier after `= ` (e.g. `local Store = St|`)
        if (/=\s*[A-Za-z_][A-Za-z0-9_]*$/.test(linePrefix)) {
          const items = [];
          for (const [kind, map] of idx.entitiesByKind.entries()) {
            for (const [name, info] of map.entries()) {
              if (!info.target.startsWith("ReplicatedStorage.")) continue;
              const item = new vscode.CompletionItem(name, vscode.CompletionItemKind.Module);
              item.detail = `Flite require(${info.target})`;
              item.documentation = new vscode.MarkdownString(
                `Auto-require **${name}** (\`${kind}\`)\n\n\`\`\`luau\nrequire(${info.target})\n\`\`\``
              );
              item.insertText = `require(${info.target})`;
              item.sortText = `0_${name}`;
              items.push(item);
            }
          }
          if (items.length) return items;
        }

        return undefined;
      },
    },
    '"',
    "'",
    ".",
    " ",
    "{",
    "\n"
  );

  // 2. HoverProvider
  const hoverProvider = vscode.languages.registerHoverProvider(selector, {
    async provideHover(document, position) {
      const lineText = document.lineAt(position).text;
      const tok = getStringTokenAt(lineText, position.character);
      if (!tok) return undefined;

      const idx = await getIndexForUri(document.uri);
      if (!idx) return undefined;

      // Hover on UI.css class
      if (/\bclass\s*=\s*$/.test(tok.beforeQuote)) {
        const cls = getWordInClassString(tok.value, position.character - tok.start);
        const info = idx.cssClasses.get(cls);
        if (info) {
          const md = new vscode.MarkdownString();
          md.appendMarkdown(`**UI.css Rule** \`".${cls}"\` — \`${info.rel}:${info.line + 1}\`\n`);
          md.appendCodeblock(info.body, "luau");
          return new vscode.Hover(md);
        }
      }

      // Hover on Flite state field in self:useState("Unit", "field")
      if (idx.fliteUnits && idx.fliteUnits.size > 0) {
        const stateHoverMatch = tok.beforeQuote.match(/:useState\s*\(\s*(?:["']([^"']+)["']|([A-Za-z_][A-Za-z0-9_]*))\s*,\s*$/);
        if (stateHoverMatch) {
          const targetKey = stateHoverMatch[1]
            ? `server:${stateHoverMatch[1]}`
            : resolveFliteVar(document.getText(), stateHoverMatch[2])?.key;
          const unit = targetKey ? idx.fliteUnits.get(targetKey) : null;
          const st = unit?.states.find((s) => s.name === tok.value);
          if (unit && st) {
            return new vscode.Hover(
              new vscode.MarkdownString(
                `**Flite ${st.kind}** \`${unit.name}.${st.name}\`\n\nDefined in \`${unit.rel}:${st.line + 1}\``
              )
            );
          }
        }

        const fliteHoverCall = tok.beforeQuote.match(/(?:Flite\.(useShared|use)|:(useClient|useShared|useState|use))\s*\(\s*$/);
        if (fliteHoverCall) {
          const callKind = fliteHoverCall[1] || fliteHoverCall[2];
          const role = callKind === "useClient" ? "client" : callKind === "useShared" ? "shared" : "server";
          const unit = lookupFliteUnit(idx.fliteUnits, role, tok.value, isServerContext(document, document.getText()));
          if (unit) {
            return new vscode.Hover(formatFliteUnitDoc(unit));
          }
        }
      }

      // Hover on registered entity
      if (/(?:Craft\.get|GetService|getService|getFeature|getController)\s*\(\s*$/.test(tok.beforeQuote)) {
        for (const [kind, map] of idx.entitiesByKind.entries()) {
          const info = map.get(tok.value);
          if (info) {
            const md = new vscode.MarkdownString(
              `**Flite ${kind}**: \`${info.name}\`\n\n- **File:** \`${info.rel}\`\n- **Roblox Target:** \`${info.target}\``
            );
            return new vscode.Hover(md);
          }
        }
      }

      return undefined;
    },
  });

  // 3. DefinitionProvider (Ctrl+Click Go-to-Definition)
  const definitionProvider = vscode.languages.registerDefinitionProvider(selector, {
    async provideDefinition(document, position) {
      const lineText = document.lineAt(position).text;
      const tok = getStringTokenAt(lineText, position.character);
      if (!tok) return undefined;

      const idx = await getIndexForUri(document.uri);
      if (!idx) return undefined;

      // Go-to-Definition for UI.css class -> Theme.luau
      if (/\bclass\s*=\s*$/.test(tok.beforeQuote)) {
        const cls = getWordInClassString(tok.value, position.character - tok.start);
        const info = idx.cssClasses.get(cls);
        if (info) {
          return new vscode.Location(vscode.Uri.file(info.full), new vscode.Position(info.line, 0));
        }
      }

      // Go-to-Definition for Flite unit or state field
      if (idx.fliteUnits && idx.fliteUnits.size > 0) {
        const stateDefMatch = tok.beforeQuote.match(/:useState\s*\(\s*(?:["']([^"']+)["']|([A-Za-z_][A-Za-z0-9_]*))\s*,\s*$/);
        if (stateDefMatch) {
          const targetKey = stateDefMatch[1]
            ? `server:${stateDefMatch[1]}`
            : resolveFliteVar(document.getText(), stateDefMatch[2])?.key;
          const unit = targetKey ? idx.fliteUnits.get(targetKey) : null;
          const st = unit?.states.find((s) => s.name === tok.value);
          if (unit && st) {
            return new vscode.Location(vscode.Uri.file(unit.full), new vscode.Position(st.line, 0));
          }
        }

        const fliteDefCall = tok.beforeQuote.match(/(?:Flite\.(useShared|use)|:(useClient|useShared|useState|use))\s*\(\s*$/);
        if (fliteDefCall) {
          const callKind = fliteDefCall[1] || fliteDefCall[2];
          const role = callKind === "useClient" ? "client" : callKind === "useShared" ? "shared" : "server";
          const unit = lookupFliteUnit(idx.fliteUnits, role, tok.value, isServerContext(document, document.getText()));
          if (unit) {
            return new vscode.Location(vscode.Uri.file(unit.full), new vscode.Position(unit.line, 0));
          }
        }
      }

      // Go-to-Definition for registered Service / Feature / Controller / Custom Kind
      if (/(?:Craft\.get|GetService|getService|getFeature|getController)\s*\(\s*$/.test(tok.beforeQuote)) {
        for (const map of idx.entitiesByKind.values()) {
          const info = map.get(tok.value);
          if (info) {
            return new vscode.Location(vscode.Uri.file(info.full), new vscode.Position(0, 0));
          }
        }
      }

      // Go-to-Definition for CollectionService tag
      if (/(?:GetTagged|AddTag|HasTag|GetInstanceAddedSignal)\s*\(\s*(?:[^,"')]+,\s*)?$/.test(tok.beforeQuote)) {
        const info = idx.tags.get(tok.value);
        if (info) {
          return new vscode.Location(vscode.Uri.file(info.full), new vscode.Position(info.line, 0));
        }
      }

      return undefined;
    },
  });

  return [completionProvider, hoverProvider, definitionProvider];
}

module.exports = { createIntelliSenseProviders };
