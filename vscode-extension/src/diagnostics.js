const vscode = require("vscode");

function stripLineComment(line) {
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble && !inBacktick && line[i - 1] !== "\\") inSingle = !inSingle;
    else if (ch === '"' && !inSingle && !inBacktick && line[i - 1] !== "\\") inDouble = !inDouble;
    else if (ch === "`" && !inSingle && !inDouble && line[i - 1] !== "\\") inBacktick = !inBacktick;
    else if (!inSingle && !inDouble && !inBacktick && ch === "-" && line[i + 1] === "-") {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseCallArgsOnLine(code, openParenIdx) {
  let depthParen = 0;
  let depthBrace = 0;
  let depthBracket = 0;
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let argStart = openParenIdx + 1;
  const args = [];

  for (let i = openParenIdx; i < code.length; i++) {
    const ch = code[i];
    const prev = code[i - 1];
    if (inSingle) {
      if (ch === "'" && prev !== "\\") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '"' && prev !== "\\") inDouble = false;
      continue;
    }
    if (inBacktick) {
      if (ch === "`" && prev !== "\\") inBacktick = false;
      continue;
    }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === "`") { inBacktick = true; continue; }

    if (ch === "(") depthParen++;
    else if (ch === ")") {
      depthParen--;
      if (depthParen === 0) {
        const raw = code.slice(argStart, i);
        if (raw.trim().length > 0 || args.length > 0) {
          const lead = raw.length - raw.trimStart().length;
          const trimmed = raw.trim();
          args.push({ text: trimmed, start: argStart + lead, end: argStart + lead + trimmed.length });
        }
        return { closed: true, closeIdx: i, args };
      }
    } else if (ch === "{") depthBrace++;
    else if (ch === "}") depthBrace--;
    else if (ch === "[") depthBracket++;
    else if (ch === "]") depthBracket--;
    else if (ch === "," && depthParen === 1 && depthBrace === 0 && depthBracket === 0) {
      const raw = code.slice(argStart, i);
      const lead = raw.length - raw.trimStart().length;
      const trimmed = raw.trim();
      args.push({ text: trimmed, start: argStart + lead, end: argStart + lead + trimmed.length });
      argStart = i + 1;
    }
  }
  return { closed: false, closeIdx: -1, args };
}

function inferExprType(expr, localTypes) {
  if (!expr) return null;
  const s = expr.trim();
  if (!s) return null;
  if (/^"(?:[^"\\]|\\.)*"$/.test(s) || /^'(?:[^'\\]|\\.)*'$/.test(s) || /^`(?:[^`\\]|\\.)*`$/.test(s)) {
    return "string";
  }
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s) || /^0x[0-9a-fA-F]+$/.test(s)) {
    return "number";
  }
  if (s === "true" || s === "false") return "boolean";
  if (s === "nil") return "nil";
  if (s.startsWith("{") && s.endsWith("}")) return "table";
  if (/^function\s*\(/.test(s)) return "function";
  const ctor = s.match(
    /^(Vector3|Vector2|CFrame|Color3|UDim2|UDim|NumberRange|NumberSequence|ColorSequence|BrickColor|TweenInfo|RaycastParams|OverlapParams)\./
  );
  if (ctor) return ctor[1];
  if (/^Enum\./.test(s)) return "EnumItem";
  if (/^Instance\.new\s*\(/.test(s)) return "Instance";
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(s) && localTypes.has(s)) {
    return localTypes.get(s);
  }
  return null;
}

function collectLocalVarTypes(text) {
  const map = new Map();
  // Explicit type annotations: `local name: string`
  const annRe = /\blocal\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([A-Za-z0-9_?]+)/g;
  let m;
  while ((m = annRe.exec(text)) !== null) {
    map.set(m[1], m[2]);
  }
  // Literal initializers: `local name = "hello"` / `local n = 123` / `local b = true`
  const litRe = /\blocal\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([^\n;]+)/g;
  while ((m = litRe.exec(text)) !== null) {
    if (map.has(m[1])) continue;
    const inferred = inferExprType(stripLineComment(m[2]).trim(), map);
    if (inferred) map.set(m[1], inferred);
  }
  return map;
}

function collectFliteVars(text) {
  const map = new Map();
  const re =
    /\blocal\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:self:(useServer|useClient|useShared)|Flite\.(useServer|useShared))\s*\(\s*["']([^"']+)["']\s*\)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const callKind = m[2] || m[3];
    const role = callKind === "useClient" ? "client" : callKind === "useShared" ? "shared" : "server";
    map.set(m[1], { role, name: m[4], key: `${role}:${m[4]}` });
  }
  return map;
}

function isTypeCompatible(expected, actual) {
  if (!expected || !actual) return true;
  const parts = expected.split("|").map((p) => p.trim());
  for (const part of parts) {
    if (part === "any") return true;
    const isOpt = part.endsWith("?");
    const base = isOpt ? part.slice(0, -1) : part;
    if (isOpt && actual === "nil") return true;
    if (base.toLowerCase() === actual.toLowerCase()) return true;
  }
  return false;
}

function analyzeDocument(document, idx) {
  const fsPath = document.uri.fsPath;
  if (!fsPath.endsWith(".luau") && !fsPath.endsWith(".lua")) return [];
  if (/[\\/](Tween|FliteTypes)\.luau$/i.test(fsPath)) return [];
  if (/[\\/]Libraries[\\/](Flite|Weave|Echo|WeaveKit)[\\/]/i.test(fsPath)) return [];

  const isClient = /(?:\.client|Client)\.luau?$/i.test(fsPath);
  const isServer = /(?:\.server|Server)\.luau?$/i.test(fsPath);
  const diagnostics = [];
  const text = document.getText();
  const isFliteServerFile = /\bFlite\.server\s*\(/.test(text);
  const fliteVars = collectFliteVars(text);
  const localTypes = collectLocalVarTypes(text);
  const fliteUnits = idx?.fliteUnits;
  const lines = text.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const code = stripLineComment(lines[i]);
    if (!code.trim()) continue;

    // 1. Client -> ServerScriptService / ServerStorage boundary error
    if (isClient) {
      const m = code.match(/\b(ServerScriptService|ServerStorage)\b/);
      if (m) {
        const range = new vscode.Range(i, m.index, i, m.index + m[0].length);
        const d = new vscode.Diagnostic(
          range,
          `Client script cannot access ${m[0]} — move shared contracts to ReplicatedStorage.`,
          vscode.DiagnosticSeverity.Error
        );
        d.code = "flite/server-boundary";
        d.source = "Flite";
        diagnostics.push(d);
      }
    }

    // 2. Legacy wait() / spawn() instead of task.wait() / task.spawn()
    const legacyRe = /(?<![.:A-Za-z0-9_])(wait|spawn)\s*\(/g;
    let mLeg;
    while ((mLeg = legacyRe.exec(code)) !== null) {
      const range = new vscode.Range(i, mLeg.index, i, mLeg.index + mLeg[1].length);
      const d = new vscode.Diagnostic(
        range,
        `Use task.${mLeg[1]}() instead of deprecated global ${mLeg[1]}().`,
        vscode.DiagnosticSeverity.Warning
      );
      d.code = "flite/legacy-wait";
      d.source = "Flite";
      diagnostics.push(d);
    }

    // 3. DataStore :SetAsync() instead of atomic :UpdateAsync()
    const setAsyncRe = /:SetAsync\s*\(/g;
    let mSet;
    while ((mSet = setAsyncRe.exec(code)) !== null) {
      const range = new vscode.Range(i, mSet.index + 1, i, mSet.index + 9);
      const d = new vscode.Diagnostic(
        range,
        "Prefer :UpdateAsync() over :SetAsync() to prevent DataStore race-condition overwrites.",
        vscode.DiagnosticSeverity.Warning
      );
      d.code = "flite/datastore-setasync";
      d.source = "Flite";
      diagnostics.push(d);
    }

    // 4. Flite runtime boundary mismatch
    if (isClient) {
      const mSrv = code.match(/\bFlite\.server\s*\(/);
      if (mSrv) {
        const range = new vscode.Range(i, mSrv.index, i, mSrv.index + 12);
        const d = new vscode.Diagnostic(
          range,
          "Flite.server() cannot run in a client file — move it to a server module.",
          vscode.DiagnosticSeverity.Error
        );
        d.code = "flite/wrong-runtime-boundary";
        d.source = "Flite";
        diagnostics.push(d);
      }
    }
    if (isServer) {
      const mCli = code.match(/\bFlite\.client\s*\(/);
      if (mCli) {
        const range = new vscode.Range(i, mCli.index, i, mCli.index + 12);
        const d = new vscode.Diagnostic(
          range,
          "Flite.client() cannot run in a server file — move it to a client module.",
          vscode.DiagnosticSeverity.Error
        );
        d.code = "flite/wrong-runtime-boundary";
        d.source = "Flite";
        diagnostics.push(d);
      }
    }

    // 5. Flite server self:expose("method", function(...)) without config/args/allow policy
    if (isFliteServerFile) {
      const exposeNoCfgRe = /:expose\s*\(\s*["']([^"']+)["']\s*,\s*function\s*\(/g;
      let mExp;
      while ((mExp = exposeNoCfgRe.exec(code)) !== null) {
        const range = new vscode.Range(i, mExp.index, i, mExp.index + mExp[0].length);
        const d = new vscode.Diagnostic(
          range,
          `Flite server expose("${mExp[1]}") has no config table — pass { args = { ... }, allow = Flite.perm.... } to validate and authorize client calls.`,
          vscode.DiagnosticSeverity.Warning
        );
        d.code = "flite/unprotected-expose";
        d.source = "Flite";
        diagnostics.push(d);
      }
    }

    // 6. Index-backed Flite checks (unit existence, state existence, method existence, arg count & arg types)
    if (fliteUnits && fliteUnits.size > 0) {
      // 6a. Unknown unit name in useServer / useClient / useShared / useState
      const lookupRe = /(?:Flite\.(useServer|useShared)|:(useServer|useClient|useShared|useState))\s*\(\s*(["'])([^"']+)\3/g;
      let mLook;
      while ((mLook = lookupRe.exec(code)) !== null) {
        const callKind = mLook[1] || mLook[2];
        const unitName = mLook[4];
        const role = callKind === "useClient" ? "client" : callKind === "useShared" ? "shared" : "server";
        if (!fliteUnits.has(`${role}:${unitName}`)) {
          const nameStart = mLook.index + mLook[0].lastIndexOf(unitName);
          const range = new vscode.Range(i, nameStart, i, nameStart + unitName.length);
          const d = new vscode.Diagnostic(
            range,
            `Flite ${role} unit "${unitName}" not found in project.`,
            vscode.DiagnosticSeverity.Error
          );
          d.code = "flite/unknown-unit";
          d.source = "Flite";
          diagnostics.push(d);
        }
      }

      // 6b. Unknown state field in self:useState("Unit", "field") or self:useState(unitVar, "field")
      const stateRe = /:useState\s*\(\s*(?:["']([^"']+)["']|([A-Za-z_][A-Za-z0-9_]*))\s*,\s*(["'])([^"']+)\3/g;
      let mSt;
      while ((mSt = stateRe.exec(code)) !== null) {
        const targetKey = mSt[1] ? `server:${mSt[1]}` : fliteVars.get(mSt[2])?.key;
        const unit = targetKey ? fliteUnits.get(targetKey) : null;
        const fieldName = mSt[4];
        if (unit && !unit.states.some((s) => s.name === fieldName)) {
          const fieldStart = mSt.index + mSt[0].lastIndexOf(fieldName);
          const range = new vscode.Range(i, fieldStart, i, fieldStart + fieldName.length);
          const available = unit.states.map((s) => `"${s.name}"`).join(", ") || "none";
          const d = new vscode.Diagnostic(
            range,
            `Flite server unit "${unit.name}" has no replicated state "${fieldName}" (available: ${available}).`,
            vscode.DiagnosticSeverity.Error
          );
          d.code = "flite/unknown-state";
          d.source = "Flite";
          diagnostics.push(d);
        }
      }

      // 6c. Exposed method calls on Flite proxy variables: `serverUnit.update("string")` / `serverUnit:update("string")`
      if (fliteVars.size > 0 && !isFliteServerFile) {
        const callRe = /\b([A-Za-z_][A-Za-z0-9_]*)\s*([:.])\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
        let mCall;
        while ((mCall = callRe.exec(code)) !== null) {
          const varName = mCall[1];
          const methodName = mCall[3];
          const resolved = fliteVars.get(varName);
          if (!resolved || resolved.role === "client") continue;
          const unit = fliteUnits.get(resolved.key);
          if (!unit) continue;

          const methodDef = unit.methods.find((x) => x.name === methodName);
          if (!methodDef) {
            // Check if it's a state or signal (don't flag e.g. signal:connect or state:Get)
            const isStateOrSig =
              unit.states.some((s) => s.name === methodName) || unit.signals.some((s) => s.name === methodName);
            if (!isStateOrSig && unit.methods.length > 0) {
              const methStart = mCall.index + mCall[0].lastIndexOf(methodName);
              const range = new vscode.Range(i, methStart, i, methStart + methodName.length);
              const d = new vscode.Diagnostic(
                range,
                `Flite ${unit.role} unit "${unit.name}" has no exposed method "${methodName}".`,
                vscode.DiagnosticSeverity.Error
              );
              d.code = "flite/unknown-method";
              d.source = "Flite";
              diagnostics.push(d);
            }
            continue;
          }

          if (!methodDef.args || methodDef.args.length === 0) continue;
          const openParenIdx = mCall.index + mCall[0].length - 1;
          const parsed = parseCallArgsOnLine(code, openParenIdx);
          if (!parsed.closed) continue;

          const expectedArgs = methodDef.args;
          const requiredCount = expectedArgs.filter((a) => !a.trim().endsWith("?")).length;
          // Allow +1 trailing optional CancelToken argument on Flite client proxy calls
          if (parsed.args.length < requiredCount || parsed.args.length > expectedArgs.length + 1) {
            const range = new vscode.Range(i, openParenIdx, i, parsed.closeIdx + 1);
            const d = new vscode.Diagnostic(
              range,
              `Flite: ${unit.name}.${methodName}(${expectedArgs.join(", ")}) expects ${
                requiredCount === expectedArgs.length
                  ? `${expectedArgs.length}`
                  : `${requiredCount}-${expectedArgs.length}`
              } argument(s), got ${parsed.args.length}.`,
              vscode.DiagnosticSeverity.Error
            );
            d.code = "flite/arg-count";
            d.source = "Flite";
            diagnostics.push(d);
          }

          const checkCount = Math.min(parsed.args.length, expectedArgs.length);
          for (let a = 0; a < checkCount; a++) {
            const actualType = inferExprType(parsed.args[a].text, localTypes);
            if (actualType && !isTypeCompatible(expectedArgs[a], actualType)) {
              const range = new vscode.Range(i, parsed.args[a].start, i, parsed.args[a].end);
              const d = new vscode.Diagnostic(
                range,
                `Flite: ${unit.name}.${methodName}() argument #${a + 1} expects "${expectedArgs[a]}", got "${actualType}".`,
                vscode.DiagnosticSeverity.Error
              );
              d.code = "flite/arg-type";
              d.source = "Flite";
              diagnostics.push(d);
            }
          }
        }
      }
    }
  }

  return diagnostics;
}

function registerDiagnostics(getIndexForUri) {
  const collection = vscode.languages.createDiagnosticCollection("flite");

  const run = async (doc) => {
    if (!doc) return;
    if (!vscode.workspace.getConfiguration("flite").get("diagnostics", true)) {
      collection.delete(doc.uri);
      return;
    }
    const idx = getIndexForUri ? await getIndexForUri(doc.uri) : null;
    collection.set(doc.uri, analyzeDocument(doc, idx));
  };

  const runAll = () => {
    for (const doc of vscode.workspace.textDocuments) run(doc);
  };
  runAll();

  const openSub = vscode.workspace.onDidOpenTextDocument(run);
  const changeSub = vscode.workspace.onDidChangeTextDocument((e) => run(e.document));
  const saveSub = vscode.workspace.onDidSaveTextDocument(() => runAll());
  const closeSub = vscode.workspace.onDidCloseTextDocument((doc) => collection.delete(doc.uri));
  const cfgSub = vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration("flite.diagnostics")) runAll();
  });

  return [collection, openSub, changeSub, saveSub, closeSub, cfgSub];
}

module.exports = { registerDiagnostics, analyzeDocument };
