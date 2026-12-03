const vscode = require("vscode");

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
  const re = new RegExp(
    `\\blocal\\s+${escaped}\\s*=\\s*(?:self:(useClient|useShared|use)|Flite\\.(useShared|use))\\s*\\(\\s*["']([^"']+)["']\\s*\\)`
  );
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
      "**Exposed Methods:** " + unit.methods.map((m) => `\`${m.name}(${m.args.join(", ")})\``).join(", ")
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

        const fliteUnits = idx.fliteUnits;
        if (fliteUnits && fliteUnits.size > 0) {
          // A. Second arg of self:useState("Unit", "|") or self:useState(unitVar, "|")
          const stateFieldMatch = linePrefix.match(
            /:useState\s*\(\s*(?:["']([^"']+)["']|([A-Za-z_][A-Za-z0-9_]*))\s*,\s*["'][^"']*$/
          );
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

          // B. First arg of Flite.use / self:use / self:useClient / self:useShared / Flite.useShared / self:useState
          const fliteLookupMatch = linePrefix.match(
            /(?:Flite\.(useShared|use)|:(useClient|useShared|useState|use))\s*\(\s*["'][^"']*$/
          );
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

          // C. Proxy member completion: `coinsUnit.|` where `local coinsUnit = self:use("Coins")`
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

        // D. CollectionService Tags
        if (/(?:GetTagged|AddTag|HasTag|GetInstanceAddedSignal|observeTag|useTagged|getTagged|hasTag)\s*\(\s*(?:[^,"')]+,\s*)?["'][^"']*$/.test(linePrefix)) {
          const items = [];
          for (const [tag, info] of idx.tags.entries()) {
            const item = new vscode.CompletionItem(tag, vscode.CompletionItemKind.Constant);
            item.detail = `CollectionService tag (${info.rel})`;
            items.push(item);
          }
          return items;
        }

        // E. Direct ModuleScript auto-require when typing an identifier after `= `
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
    " "
  );

  // 2. HoverProvider
  const hoverProvider = vscode.languages.registerHoverProvider(selector, {
    async provideHover(document, position) {
      const lineText = document.lineAt(position).text;
      const tok = getStringTokenAt(lineText, position.character);
      if (!tok) return undefined;

      const idx = await getIndexForUri(document.uri);
      if (!idx) return undefined;

      if (idx.fliteUnits && idx.fliteUnits.size > 0) {
        const stateHoverMatch = tok.beforeQuote.match(
          /:useState\s*\(\s*(?:["']([^"']+)["']|([A-Za-z_][A-Za-z0-9_]*))\s*,\s*$/
        );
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

        const fliteHoverCall = tok.beforeQuote.match(
          /(?:Flite\.(useShared|use)|:(useClient|useShared|useState|use))\s*\(\s*$/
        );
        if (fliteHoverCall) {
          const callKind = fliteHoverCall[1] || fliteHoverCall[2];
          const role = callKind === "useClient" ? "client" : callKind === "useShared" ? "shared" : "server";
          const unit = lookupFliteUnit(idx.fliteUnits, role, tok.value, isServerContext(document, document.getText()));
          if (unit) {
            return new vscode.Hover(formatFliteUnitDoc(unit));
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

      if (idx.fliteUnits && idx.fliteUnits.size > 0) {
        const stateDefMatch = tok.beforeQuote.match(
          /:useState\s*\(\s*(?:["']([^"']+)["']|([A-Za-z_][A-Za-z0-9_]*))\s*,\s*$/
        );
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

        const fliteDefCall = tok.beforeQuote.match(
          /(?:Flite\.(useShared|use)|:(useClient|useShared|useState|use))\s*\(\s*$/
        );
        if (fliteDefCall) {
          const callKind = fliteDefCall[1] || fliteDefCall[2];
          const role = callKind === "useClient" ? "client" : callKind === "useShared" ? "shared" : "server";
          const unit = lookupFliteUnit(idx.fliteUnits, role, tok.value, isServerContext(document, document.getText()));
          if (unit) {
            return new vscode.Location(vscode.Uri.file(unit.full), new vscode.Position(unit.line, 0));
          }
        }
      }

      if (/(?:GetTagged|AddTag|HasTag|GetInstanceAddedSignal|observeTag|useTagged|getTagged|hasTag)\s*\(\s*(?:[^,"')]+,\s*)?$/.test(tok.beforeQuote)) {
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
