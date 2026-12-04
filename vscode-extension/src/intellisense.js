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

function resolveFliteVar(docText, varName) {
  const escaped = varName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(
    `\\blocal\\s+${escaped}\\s*=\\s*(?:self:(useServer|useClient|useShared)|Flite\\.(useServer|useShared))\\s*\\(\\s*["']([^"']+)["']\\s*\\)`
  );
  const m = docText.match(re);
  if (!m) return null;
  const callKind = m[1] || m[2];
  const role = callKind === "useClient" ? "client" : callKind === "useShared" ? "shared" : "server";
  return { role, name: m[3], key: `${role}:${m[3]}` };
}

function formatMethodParams(meth, forServer) {
  const args = forServer && meth.serverArgs ? meth.serverArgs : meth.args || [];
  const names = meth.paramNames || [];
  return args.map((t, i) => (names[i] && (!forServer || meth.args === meth.serverArgs) ? `${names[i]}: ${t}` : `arg${i + 1}: ${t}`));
}

function formatFliteUnitDoc(unit) {
  const lines = [`**Flite.${unit.role}** \`"${unit.name}"\` — \`${unit.rel}:${unit.line + 1}\``];
  if (unit.states.length) {
    lines.push("", "**States:** " + unit.states.map((s) => `\`${s.name}\` (${s.kind})`).join(", "));
  }
  if (unit.methods.length) {
    lines.push(
      "",
      "**Methods:** " +
        unit.methods.map((m) => `\`${m.name}(${formatMethodParams(m, false).join(", ")})\``).join(", ")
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
          // A. Second arg of self:useState("Unit", "|") or self:useState("Unit", |) or self:useState(unitVar, |)
          const stateFieldMatch = linePrefix.match(
            /:useState\s*\(\s*(?:["']([^"']+)["']|([A-Za-z_][A-Za-z0-9_]*))\s*,\s*(?:(["'])([^"']*)|([A-Za-z0-9_]*))$/
          );
          if (stateFieldMatch) {
            const hasQuote = !!stateFieldMatch[3];
            const typed = hasQuote ? stateFieldMatch[4] || "" : stateFieldMatch[5] || "";
            const replaceRange = new vscode.Range(
              position.line,
              position.character - typed.length,
              position.line,
              position.character
            );
            const targetKey = stateFieldMatch[1]
              ? `server:${stateFieldMatch[1]}`
              : resolveFliteVar(document.getText(), stateFieldMatch[2])?.key;
            const unit = targetKey ? fliteUnits.get(targetKey) : null;
            if (unit && unit.states.length) {
              return unit.states.map((st, i) => {
                const label = hasQuote ? st.name : `"${st.name}"`;
                const item = new vscode.CompletionItem(label, vscode.CompletionItemKind.Field);
                item.detail = `Flite ${st.kind} (${unit.name})`;
                item.documentation = new vscode.MarkdownString(
                  `**${unit.name}.${st.name}** — \`${st.kind}\`\n\nDefined in \`${unit.rel}:${st.line + 1}\``
                );
                item.range = replaceRange;
                item.insertText = hasQuote ? st.name : `"${st.name}"`;
                item.filterText = hasQuote ? st.name : `"${st.name}" ${st.name}`;
                item.sortText = `0_${st.name}`;
                if (i === 0) item.preselect = true;
                return item;
              });
            }
          }

          // B. First arg of Flite.useServer / Flite.useShared / self:useServer / self:useClient / self:useShared / self:useState (with or without quotes!)
          const fliteLookupMatch = linePrefix.match(
            /(?:Flite\.(useServer|useShared)|:(useServer|useClient|useShared|useState))\s*\(\s*(?:(["'])([^"']*)|([A-Za-z0-9_]*))$/
          );
          if (fliteLookupMatch) {
            const callKind = fliteLookupMatch[1] || fliteLookupMatch[2];
            const hasQuote = !!fliteLookupMatch[3];
            const typed = hasQuote ? fliteLookupMatch[4] || "" : fliteLookupMatch[5] || "";
            const replaceRange = new vscode.Range(
              position.line,
              position.character - typed.length,
              position.line,
              position.character
            );
            const wantedRole =
              callKind === "useClient" ? "client" : callKind === "useShared" ? "shared" : "server";
            const units = [...fliteUnits.values()].filter((u) => {
              if (u.role !== wantedRole) return false;
              if (callKind === "useState") return u.states.length > 0;
              return true;
            });
            const candidates =
              units.length > 0
                ? units
                : [...fliteUnits.values()].filter((u) => u.role === wantedRole);
            const items = candidates.map((unit, i) => {
              const label = hasQuote ? unit.name : `"${unit.name}"`;
              const item = new vscode.CompletionItem(label, vscode.CompletionItemKind.Module);
              item.detail =
                callKind === "useState" && unit.states.length
                  ? `states: ${unit.states.map((s) => s.name).join(", ")}`
                  : `Flite.${unit.role} (${unit.rel})`;
              item.documentation = formatFliteUnitDoc(unit);
              item.range = replaceRange;
              item.insertText = hasQuote ? unit.name : `"${unit.name}"`;
              item.filterText = hasQuote ? unit.name : `"${unit.name}" ${unit.name}`;
              item.sortText = `0_${unit.name}`;
              if (i === 0) item.preselect = true;
              return item;
            });
            if (items.length) return items;
          }

          // C. Proxy member completion: `serverUnit:update`, `self:useServer("Shop"):update`, or `hud:open`
          const inlineMemberMatch = linePrefix.match(
            /(?:self:(useServer|useClient|useShared)|Flite\.(useServer|useShared))\s*\(\s*["']([^"']+)["']\s*\)\s*([:.])\s*([A-Za-z0-9_]*)$/
          );
          const varMemberMatch = !inlineMemberMatch
            ? linePrefix.match(/\b([A-Za-z_][A-Za-z0-9_]*)\s*([:.])\s*([A-Za-z0-9_]*)$/)
            : null;

          if (inlineMemberMatch || varMemberMatch) {
            const docText = document.getText();
            const inServer = isServerContext(document, docText);
            let unit = null;
            let sep = ":";
            let typed = "";

            if (inlineMemberMatch) {
              const callKind = inlineMemberMatch[1] || inlineMemberMatch[2];
              const role = callKind === "useClient" ? "client" : callKind === "useShared" ? "shared" : "server";
              unit = fliteUnits.get(`${role}:${inlineMemberMatch[3]}`);
              sep = inlineMemberMatch[4];
              typed = inlineMemberMatch[5] || "";
            } else if (varMemberMatch) {
              const resolved = resolveFliteVar(docText, varMemberMatch[1]);
              unit = resolved ? fliteUnits.get(resolved.key) : null;
              sep = varMemberMatch[2];
              typed = varMemberMatch[3] || "";
            }

            if (unit) {
              const replaceRange = new vscode.Range(
                position.line,
                position.character - typed.length,
                position.line,
                position.character
              );
              const items = [];
              const isRemoteClientCall = !inServer && (unit.role === "server" || unit.role === "shared");
              for (const m of unit.methods) {
                // Hide non-exposed server methods when calling from a client file
                if (unit.role === "server" && !inServer && !m.exposed) continue;
                const params = formatMethodParams(m, inServer && unit.role === "server");
                const item = new vscode.CompletionItem(m.name, vscode.CompletionItemKind.Method);
                item.detail = isRemoteClientCall
                  ? `(${params.join(", ")}) -> Promise  [Flite ${unit.name}]`
                  : `(${params.join(", ")})  [Flite ${unit.name}]`;
                item.documentation = new vscode.MarkdownString(
                  `Flite ${m.exposed ? "exposed " : ""}method on **${unit.name}** (\`${unit.rel}:${m.line + 1}\`)`
                );
                item.range = replaceRange;
                item.insertText = new vscode.SnippetString(`${m.name}($0)`);
                item.filterText = m.name;
                item.sortText = `0_${m.name}`;
                if (items.length === 0) item.preselect = true;
                items.push(item);
              }
              if (sep === ".") {
                for (const st of unit.states) {
                  const item = new vscode.CompletionItem(st.name, vscode.CompletionItemKind.Field);
                  item.detail = `${st.kind}  [Flite ${unit.name}]`;
                  item.documentation = new vscode.MarkdownString(
                    `Replicated Flite state on **${unit.name}** (\`${unit.rel}:${st.line + 1}\`)`
                  );
                  item.range = replaceRange;
                  item.insertText = st.name;
                  item.filterText = st.name;
                  item.sortText = `1_${st.name}`;
                  if (items.length === 0) item.preselect = true;
                  items.push(item);
                }
                for (const sig of unit.signals) {
                  const item = new vscode.CompletionItem(sig.name, vscode.CompletionItemKind.Event);
                  item.detail = `${sig.kind}  [Flite ${unit.name}]`;
                  item.documentation = new vscode.MarkdownString(
                    `Flite signal on **${unit.name}** (\`${unit.rel}:${sig.line + 1}\`)`
                  );
                  item.range = replaceRange;
                  item.insertText = sig.name;
                  item.filterText = sig.name;
                  item.sortText = `2_${sig.name}`;
                  if (items.length === 0) item.preselect = true;
                  items.push(item);
                }
              }
              if (items.length) return items;
            }
          }
        }

        // C1. Autocomplete `Flite.perm.|` permission policy helpers
        const permMatch = linePrefix.match(/\bFlite\.perm\.([A-Za-z0-9_]*)$/);
        if (permMatch) {
          const typed = permMatch[1] || "";
          const replaceRange = new vscode.Range(
            position.line,
            position.character - typed.length,
            position.line,
            position.character
          );
          const permHelpers = [
            ["allowAll", "allowAll()", "Allow all players to call this method"],
            ["deny", 'deny("${1:Denied}")', "Deny all calls with an optional reason"],
            ["team", 'team("${1:TeamName}")', "Allow only players on a specific Team"],
            ["groupRank", "groupRank(${1:groupId}, ${2:minRank})", "Allow players with >= minimum rank in a Roblox group"],
            ["userIds", "userIds({ ${1:123456} })", "Allow only specific UserIds (e.g. admins)"],
            ["custom", "custom(function(ctx)\n\treturn ${1:true}\nend)", "Custom permission predicate (ctx.player, ctx.service, ...)"],
            ["any", "any(${1:policyA}, ${2:policyB})", "Allow if ANY nested policy passes"],
            ["all", "all(${1:policyA}, ${2:policyB})", "Allow only if ALL nested policies pass"],
            ["negate", "negate(${1:policy})", "Invert a permission policy"],
          ];
          return permHelpers.map(([name, snippet, desc], i) => {
            const item = new vscode.CompletionItem(name, vscode.CompletionItemKind.Method);
            item.detail = `Flite.perm.${name}`;
            item.documentation = new vscode.MarkdownString(desc);
            item.range = replaceRange;
            item.insertText = new vscode.SnippetString(snippet);
            item.filterText = name;
            item.sortText = `0_${name}`;
            if (i === 0) item.preselect = true;
            return item;
          });
        }

        // C2. Autocomplete valid Flite typeof() strings inside `args = { "|" }` or `returns = { "|" }`
        const argsTypeMatch = linePrefix.match(/\b(?:args|returns)\s*=\s*\{[^}]*["']([^"']*)$/);
        if (argsTypeMatch) {
          const typed = argsTypeMatch[1] || "";
          const replaceRange = new vscode.Range(
            position.line,
            position.character - typed.length,
            position.line,
            position.character
          );
          const builtinTypes = [
            "number",
            "string",
            "boolean",
            "table",
            "Instance",
            "Player",
            "Vector3",
            "Vector2",
            "CFrame",
            "Color3",
            "UDim2",
            "UDim",
            "EnumItem",
            "buffer",
            "any",
          ];
          const all = [...builtinTypes, ...(idx.exportedTypes ? [...idx.exportedTypes.keys()] : [])];
          return all.map((t, i) => {
            const item = new vscode.CompletionItem(t, vscode.CompletionItemKind.TypeParameter);
            item.detail = builtinTypes.includes(t) ? "Flite typeof() validator" : "Project export type";
            item.range = replaceRange;
            item.insertText = t;
            item.filterText = t;
            item.sortText = `${i < builtinTypes.length ? "0" : "1"}_${t}`;
            if (i === 0) item.preselect = true;
            return item;
          });
        }

        // C3. Autocomplete expose config keys inside `self:expose("name", { | })`
        const windowStart = Math.max(0, position.line - 10);
        const exposeCtx = document.getText(new vscode.Range(windowStart, 0, position.line, position.character));
        if (/:expose\s*\(\s*(?:["'][^"']+["']|\{[^}]*\})\s*,\s*\{[^{}]*$/.test(exposeCtx) && /(?:^|[{,;\s])[A-Za-z0-9_]*$/.test(linePrefix)) {
          const typedM = linePrefix.match(/([A-Za-z0-9_]*)$/);
          const typed = typedM ? typedM[1] : "";
          const replaceRange = new vscode.Range(
            position.line,
            position.character - typed.length,
            position.line,
            position.character
          );
          const exposeKeys = [
            ["args", 'args = { "${1:number}" },', "Argument typeof() validators or t.* schemas"],
            ["allow", "allow = Flite.perm.${1:allowAll}(),", "Permission policy controlling who may call this method"],
            ["rateLimit", "rateLimit = ${1:1},", "Minimum seconds between calls per player"],
            ["onSpam", "onSpam = function(player)\n\t$0\nend,", "Callback when a player triggers rateLimit"],
            ["returns", 'returns = { "${1:number}" },', "Optional return-value schema validation"],
            ["middleware", "middleware = { $0 },", "Per-method middleware functions"],
            ["contract", "contract = $0,", "Flite.contract schema object"],
          ];
          return exposeKeys.map(([key, snippet, desc], i) => {
            const item = new vscode.CompletionItem(key, vscode.CompletionItemKind.Property);
            item.detail = "Flite expose config";
            item.documentation = new vscode.MarkdownString(desc);
            item.range = replaceRange;
            item.insertText = new vscode.SnippetString(snippet);
            item.filterText = key;
            item.sortText = `0_${key}`;
            if (i === 0) item.preselect = true;
            return item;
          });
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
    "(",
    ",",
    ".",
    ":",
    " "
  );

  // 2. HoverProvider
  const hoverProvider = vscode.languages.registerHoverProvider(selector, {
    async provideHover(document, position) {
      const lineText = document.lineAt(position).text;
      const idx = await getIndexForUri(document.uri);
      if (!idx) return undefined;

      // Hover on Flite proxy member: `serverUnit:update` or `serverUnit.value`
      const wordRange = document.getWordRangeAtPosition(position, /[A-Za-z_][A-Za-z0-9_]*/);
      if (wordRange && idx.fliteUnits && idx.fliteUnits.size > 0) {
        const beforeWord = lineText.slice(0, wordRange.start.character);
        const mVar = beforeWord.match(/\b([A-Za-z_][A-Za-z0-9_]*)\s*[:.]\s*$/);
        if (mVar) {
          const docText = document.getText();
          const resolved = resolveFliteVar(docText, mVar[1]);
          const unit = resolved ? idx.fliteUnits.get(resolved.key) : null;
          if (unit) {
            const member = document.getText(wordRange);
            const meth = unit.methods.find((x) => x.name === member);
            if (meth) {
              const ret = isServerContext(document, docText) ? "" : " -> Promise";
              return new vscode.Hover(
                new vscode.MarkdownString(
                  `**Flite exposed method** \`${unit.name}:${meth.name}(${meth.args.join(", ")})${ret}\`\n\nDefined in \`${unit.rel}:${meth.line + 1}\``
                )
              );
            }
            const st = unit.states.find((x) => x.name === member);
            if (st) {
              return new vscode.Hover(
                new vscode.MarkdownString(
                  `**Flite ${st.kind}** \`${unit.name}.${st.name}\`\n\nDefined in \`${unit.rel}:${st.line + 1}\``
                )
              );
            }
          }
        }
      }

      const tok = getStringTokenAt(lineText, position.character);
      if (!tok) return undefined;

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
          /(?:Flite\.(useServer|useShared)|:(useServer|useClient|useShared|useState))\s*\(\s*$/
        );
        if (fliteHoverCall) {
          const callKind = fliteHoverCall[1] || fliteHoverCall[2];
          const role = callKind === "useClient" ? "client" : callKind === "useShared" ? "shared" : "server";
          const unit = idx.fliteUnits.get(`${role}:${tok.value}`);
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
      const idx = await getIndexForUri(document.uri);
      if (!idx) return undefined;

      // Go-to-Definition for Flite proxy member: `serverUnit:update` or `serverUnit.value`
      const wordRange = document.getWordRangeAtPosition(position, /[A-Za-z_][A-Za-z0-9_]*/);
      if (wordRange && idx.fliteUnits && idx.fliteUnits.size > 0) {
        const beforeWord = lineText.slice(0, wordRange.start.character);
        const mVar = beforeWord.match(/\b([A-Za-z_][A-Za-z0-9_]*)\s*[:.]\s*$/);
        if (mVar) {
          const resolved = resolveFliteVar(document.getText(), mVar[1]);
          const unit = resolved ? idx.fliteUnits.get(resolved.key) : null;
          if (unit) {
            const member = document.getText(wordRange);
            const found =
              unit.methods.find((x) => x.name === member) ||
              unit.states.find((x) => x.name === member) ||
              unit.signals.find((x) => x.name === member);
            if (found) {
              return new vscode.Location(vscode.Uri.file(unit.full), new vscode.Position(found.line, 0));
            }
          }
        }
      }

      const tok = getStringTokenAt(lineText, position.character);
      if (!tok) return undefined;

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
          /(?:Flite\.(useServer|useShared)|:(useServer|useClient|useShared|useState))\s*\(\s*$/
        );
        if (fliteDefCall) {
          const callKind = fliteDefCall[1] || fliteDefCall[2];
          const role = callKind === "useClient" ? "client" : callKind === "useShared" ? "shared" : "server";
          const unit = idx.fliteUnits.get(`${role}:${tok.value}`);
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

  // 4. SignatureHelpProvider: live parameter hints when typing `serverUnit:update(` or `serverUnit.update(`
  const signatureProvider = vscode.languages.registerSignatureHelpProvider(
    selector,
    {
      async provideSignatureHelp(document, position) {
        const linePrefix = document.lineAt(position).text.slice(0, position.character);
        const idx = await getIndexForUri(document.uri);
        if (!idx?.fliteUnits || idx.fliteUnits.size === 0) return undefined;

        // A. Live options signature for `self:useState(`, `self:useServer(`, `self:useClient(`, `self:useShared(`
        const hookSig = linePrefix.match(
          /(?:Flite\.(useServer|useShared)|:(useServer|useClient|useShared|useState))\s*\(([^()]*)$/
        );
        if (hookSig) {
          const callKind = hookSig[1] || hookSig[2];
          const argsText = hookSig[3] || "";
          const activeArg = (argsText.match(/,/g) || []).length;

          if (callKind === "useState") {
            const stateUnits = [...idx.fliteUnits.values()].filter((u) => u.role === "server" && u.states.length > 0);
            const targetUnion = stateUnits.length
              ? stateUnits.map((u) => `"${u.name}"`).join(" | ")
              : "string";

            // Narrow `field` options if arg #1 already specifies a unit name or proxy variable
            let fieldUnion = "string";
            const firstArgM = argsText.match(/^\s*(?:["']([^"']+)["']|([A-Za-z_][A-Za-z0-9_]*))\s*,/);
            if (firstArgM) {
              const targetKey = firstArgM[1]
                ? `server:${firstArgM[1]}`
                : resolveFliteVar(document.getText(), firstArgM[2])?.key;
              const unit = targetKey ? idx.fliteUnits.get(targetKey) : null;
              if (unit && unit.states.length) {
                fieldUnion = unit.states.map((s) => `"${s.name}"`).join(" | ");
              }
            }

            const p1 = `target: ${targetUnion}`;
            const p2 = `field: ${fieldUnion}`;
            const p3 = "callback?: (newValue: any, oldValue: any) -> ()";
            const sig = new vscode.SignatureInformation(
              `useState(${p1}, ${p2}, ${p3}) -> ReactiveState<any>`,
              new vscode.MarkdownString("Bind to a replicated state field on a Flite server unit.")
            );
            sig.parameters = [p1, p2, p3].map((p) => new vscode.ParameterInformation(p));
            const help = new vscode.SignatureHelp();
            help.signatures = [sig];
            help.activeSignature = 0;
            help.activeParameter = Math.min(activeArg, 2);
            return help;
          }

          const role = callKind === "useClient" ? "client" : callKind === "useShared" ? "shared" : "server";
          const matching = [...idx.fliteUnits.values()].filter((u) => u.role === role);
          if (matching.length) {
            const nameUnion = matching.map((u) => `"${u.name}"`).join(" | ");
            const p1 = `${role}Name: ${nameUnion}`;
            const ret = role === "client" ? "ClientUnit" : role === "shared" ? "SharedProxy" : "ServerProxy";
            const sig = new vscode.SignatureInformation(
              `${callKind}(${p1}) -> ${ret}`,
              new vscode.MarkdownString(`Resolve a registered Flite.${role} unit.`)
            );
            sig.parameters = [new vscode.ParameterInformation(p1)];
            const help = new vscode.SignatureHelp();
            help.signatures = [sig];
            help.activeSignature = 0;
            help.activeParameter = 0;
            return help;
          }
        }

        const inlineSig = linePrefix.match(
          /(?:self:(useServer|useClient|useShared)|Flite\.(useServer|useShared))\s*\(\s*["']([^"']+)["']\s*\)\s*([:.])\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(([^()]*)$/
        );
        const varSig = !inlineSig
          ? linePrefix.match(/\b([A-Za-z_][A-Za-z0-9_]*)\s*([:.])\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(([^()]*)$/)
          : null;
        if (!inlineSig && !varSig) return undefined;

        const docText = document.getText();
        const inServer = isServerContext(document, docText);
        let unit = null;
        let sep = ":";
        let methodName = "";
        let argsText = "";

        if (inlineSig) {
          const callKind = inlineSig[1] || inlineSig[2];
          const role = callKind === "useClient" ? "client" : callKind === "useShared" ? "shared" : "server";
          unit = idx.fliteUnits.get(`${role}:${inlineSig[3]}`);
          sep = inlineSig[4];
          methodName = inlineSig[5];
          argsText = inlineSig[6] || "";
        } else if (varSig) {
          const resolved = resolveFliteVar(docText, varSig[1]);
          unit = resolved ? idx.fliteUnits.get(resolved.key) : null;
          sep = varSig[2];
          methodName = varSig[3];
          argsText = varSig[4] || "";
        }
        if (!unit) return undefined;

        const meth = unit.methods.find((m) => m.name === methodName);
        if (!meth) return undefined;

        const activeArg = (argsText.match(/,/g) || []).length;
        const isRemoteClientCall = !inServer && (unit.role === "server" || unit.role === "shared");
        const ret = isRemoteClientCall ? " -> Promise" : "";
        const paramLabels = formatMethodParams(meth, inServer && unit.role === "server");
        const sigLabel = `${unit.name}${sep}${meth.name}(${paramLabels.join(", ")})${ret}`;

        const sig = new vscode.SignatureInformation(
          sigLabel,
          new vscode.MarkdownString(`Exposed Flite method in \`${unit.rel}:${meth.line + 1}\``)
        );
        sig.parameters = paramLabels.map((lbl) => new vscode.ParameterInformation(lbl));

        const help = new vscode.SignatureHelp();
        help.signatures = [sig];
        help.activeSignature = 0;
        help.activeParameter = Math.min(activeArg, Math.max(0, paramLabels.length - 1));
        return help;
      },
    },
    "(",
    ","
  );

  // 5. CodeActionProvider (Ctrl+. Quick Fixes for Flite diagnostics)
  const codeActionProvider = vscode.languages.registerCodeActionsProvider(
    selector,
    {
      provideCodeActions(document, _range, context) {
        const actions = [];
        for (const diag of context.diagnostics) {
          if (diag.source !== "Flite") continue;

          // Helper to create a single-edit Quick Fix
          const makeFix = (title, range, newText, preferred = true) => {
            const action = new vscode.CodeAction(title, vscode.CodeActionKind.QuickFix);
            const edit = new vscode.WorkspaceEdit();
            edit.replace(document.uri, range, newText);
            action.edit = edit;
            action.diagnostics = [diag];
            action.isPreferred = preferred;
            return action;
          };

          if (diag.code === "flite/invalid-arg-type") {
            const both = diag.message.match(/did you mean "([^"]+)" or "([^"]+)"\?/);
            if (both) {
              actions.push(makeFix(`Replace with "${both[1]}"`, diag.range, `"${both[1]}"`, true));
              actions.push(makeFix(`Replace with "${both[2]}"`, diag.range, `"${both[2]}"`, false));
            } else {
              const one = diag.message.match(/did you mean "([^"]+)"\?/);
              if (one) actions.push(makeFix(`Replace with "${one[1]}"`, diag.range, `"${one[1]}"`, true));
            }
          } else if (diag.code === "flite/unknown-expose-key" || diag.code === "flite/unknown-state") {
            const m = diag.message.match(/did you mean "([^"]+)"\?/);
            if (m) actions.push(makeFix(`Replace with "${m[1]}"`, diag.range, m[1], true));
          } else if (diag.code === "flite/unknown-perm") {
            const m = diag.message.match(/did you mean "Flite\.perm\.([^"]+)"\?/);
            if (m) actions.push(makeFix(`Replace with "Flite.perm.${m[1]}"`, diag.range, m[1], true));
          } else if (diag.code === "flite/unknown-unit") {
            const roleSwap = diag.message.match(/did you mean self:(useServer|useClient|useShared)\("([^"]+)"\)\?/);
            if (roleSwap) {
              const lineText = document.lineAt(diag.range.start.line).text;
              const callM = lineText.match(/:(useServer|useClient|useShared)\s*\(/);
              if (callM) {
                const startCol = callM.index + 1;
                const callRange = new vscode.Range(
                  diag.range.start.line,
                  startCol,
                  diag.range.start.line,
                  startCol + callM[1].length
                );
                actions.push(makeFix(`Change to self:${roleSwap[1]}("${roleSwap[2]}")`, callRange, roleSwap[1], true));
              }
            } else {
              const sug = diag.message.match(/did you mean "([^"]+)"\?/);
              if (sug) actions.push(makeFix(`Replace with "${sug[1]}"`, diag.range, sug[1], true));
            }
          } else if (diag.code === "flite/legacy-wait") {
            const word = document.getText(diag.range);
            actions.push(makeFix(`Replace with task.${word}`, diag.range, `task.${word}`, true));
          } else if (diag.code === "flite/missing-allow") {
            const cfgText = document.getText(diag.range);
            if (cfgText.startsWith("{") && cfgText.endsWith("}")) {
              const inner = cfgText.slice(1, -1);
              const isMultiline = inner.includes("\n");
              const replacement = isMultiline
                ? `{${inner.replace(/\s*$/, "")}\n\tallow = Flite.perm.allowAll(),\n}`
                : `{ ${inner.trim()}${inner.trim().endsWith(",") ? "" : ","} allow = Flite.perm.allowAll() }`;
              actions.push(makeFix("Add allow = Flite.perm.allowAll()", diag.range, replacement, true));
            }
          }
        }
        return actions;
      },
    },
    { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }
  );

  return [completionProvider, hoverProvider, definitionProvider, signatureProvider, codeActionProvider];
}

module.exports = { createIntelliSenseProviders };
