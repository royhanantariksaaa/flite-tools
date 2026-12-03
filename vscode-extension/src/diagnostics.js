const vscode = require("vscode");

const ROBLOX_BUILTINS = new Set([
  "string",
  "number",
  "boolean",
  "table",
  "function",
  "nil",
  "any",
  "unknown",
  "thread",
  "buffer",
  "userdata",
  "Instance",
  "Player",
  "Vector3",
  "Vector2",
  "CFrame",
  "Color3",
  "UDim2",
  "UDim",
  "NumberRange",
  "NumberSequence",
  "ColorSequence",
  "BrickColor",
  "TweenInfo",
  "RaycastParams",
  "OverlapParams",
  "EnumItem",
]);

function stripCommentsPreserveOffsets(src) {
  return src
    .replace(/--\[(=*)\[[\s\S]*?\]\1\]/g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/--[^\n]*/g, (m) => " ".repeat(m.length));
}

function buildLineStarts(src) {
  const starts = [0];
  for (let i = 0; i < src.length; i++) {
    if (src.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

function offsetToPos(lineStarts, offset) {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lineStarts[mid] <= offset) lo = mid + 1;
    else hi = mid - 1;
  }
  const line = Math.max(0, hi);
  return new vscode.Position(line, Math.max(0, offset - lineStarts[line]));
}

function rangeFromOffsets(lineStarts, start, end) {
  return new vscode.Range(offsetToPos(lineStarts, start), offsetToPos(lineStarts, end));
}

function parseCallArgs(code, openParenIdx) {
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

function parseTableLiteralFields(tableExpr) {
  const inner = tableExpr.trim().slice(1, -1);
  const fields = new Map();
  let depthParen = 0;
  let depthBrace = 0;
  let depthBracket = 0;
  let inSingle = false;
  let inDouble = false;
  let start = 0;

  const flush = (end) => {
    const seg = inner.slice(start, end).trim();
    const m = seg.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([\s\S]+)$/);
    if (m) fields.set(m[1], m[2].trim());
  };

  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    const prev = inner[i - 1];
    if (inSingle) { if (ch === "'" && prev !== "\\") inSingle = false; continue; }
    if (inDouble) { if (ch === '"' && prev !== "\\") inDouble = false; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === "(") depthParen++;
    else if (ch === ")") depthParen--;
    else if (ch === "{") depthBrace++;
    else if (ch === "}") depthBrace--;
    else if (ch === "[") depthBracket++;
    else if (ch === "]") depthBracket--;
    else if ((ch === "," || ch === ";") && depthParen === 0 && depthBrace === 0 && depthBracket === 0) {
      flush(i);
      start = i + 1;
    }
  }
  flush(inner.length);
  return fields;
}

function inferExprType(expr, localTypes) {
  if (!expr) return null;
  const s = expr.trim();
  if (!s) return null;
  if (/^"(?:[^"\\]|\\.)*"$/.test(s) || /^'(?:[^'\\]|\\.)*'$/.test(s) || /^`(?:[^`\\]|\\.)*`$/.test(s)) {
    return { type: "string", literal: s.slice(1, -1) };
  }
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s) || /^0x[0-9a-fA-F]+$/.test(s)) {
    return { type: "number" };
  }
  if (s === "true" || s === "false") return { type: "boolean" };
  if (s === "nil") return { type: "nil" };
  if (s.startsWith("{") && s.endsWith("}")) return { type: "table", rawTable: s };
  if (/^function\s*\(/.test(s)) return { type: "function" };
  const ctor = s.match(
    /^(Vector3|Vector2|CFrame|Color3|UDim2|UDim|NumberRange|NumberSequence|ColorSequence|BrickColor|TweenInfo|RaycastParams|OverlapParams)\./
  );
  if (ctor) return { type: ctor[1] };
  if (/^Enum\./.test(s)) return { type: "EnumItem" };
  if (/^Instance\.new\s*\(/.test(s)) return { type: "Instance" };
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(s) && localTypes.has(s)) {
    return { type: localTypes.get(s) };
  }
  return null;
}

function collectLocalVarTypes(cleanText) {
  const map = new Map();
  // Typed parameters and locals: `local name: Type` or `(name: Type`
  const annRe = /\blocal\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([A-Za-z0-9_?]+)/g;
  let m;
  while ((m = annRe.exec(cleanText)) !== null) {
    map.set(m[1], m[2]);
  }
  const paramRe = /\bfunction(?:\s+[A-Za-z0-9_.:]+)?\s*\(([^)]*)\)/g;
  while ((m = paramRe.exec(cleanText)) !== null) {
    const inner = m[1];
    const pRe = /([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([A-Za-z0-9_?]+)/g;
    let pm;
    while ((pm = pRe.exec(inner)) !== null) {
      if (!map.has(pm[1])) map.set(pm[1], pm[2]);
    }
  }
  // Literal initializers: `local name = "hello"`
  const litRe = /\blocal\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([^\n;]+)/g;
  while ((m = litRe.exec(cleanText)) !== null) {
    if (map.has(m[1])) continue;
    const inferred = inferExprType(m[2].trim(), map);
    if (inferred) map.set(m[1], inferred.type);
  }
  return map;
}

function collectFliteVars(cleanText) {
  const map = new Map();
  const re =
    /\blocal\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:self:(useServer|useClient|useShared)|Flite\.(useServer|useShared))\s*\(\s*["']([^"']+)["']\s*\)/g;
  let m;
  while ((m = re.exec(cleanText)) !== null) {
    const callKind = m[2] || m[3];
    const role = callKind === "useClient" ? "client" : callKind === "useShared" ? "shared" : "server";
    map.set(m[1], { role, name: m[4], key: `${role}:${m[4]}` });
  }
  return map;
}

function checkTypeCompatibility(expectedRaw, actualInfo, exportedTypes, localTypes, depth = 0) {
  if (!expectedRaw || !actualInfo || depth > 4) return { ok: true };
  const expected = expectedRaw.trim();
  const actual = actualInfo.type;
  if (!actual || actual === "any" || actual === "unknown") return { ok: true };

  // Handle union `A | B`
  if (expected.includes("|")) {
    const branches = expected.split("|").map((p) => p.trim());
    for (const b of branches) {
      if (checkTypeCompatibility(b, actualInfo, exportedTypes, localTypes, depth + 1).ok) {
        return { ok: true };
      }
    }
    return { ok: false, reason: `expects "${expected}", got "${actualInfo.literal !== undefined ? `"${actualInfo.literal}"` : actual}"` };
  }

  // Handle string literal expected type e.g. `"shop"`
  const strLitM = expected.match(/^["']([^"']*)["']$/);
  if (strLitM) {
    if (actualInfo.type === "string" && actualInfo.literal === undefined) return { ok: true };
    if (actualInfo.literal === strLitM[1]) return { ok: true };
    return { ok: false, reason: `expects ${expected}, got ${actualInfo.literal !== undefined ? `"${actualInfo.literal}"` : `"${actual}"`}` };
  }

  if (expected === "any" || expected === "unknown") return { ok: true };

  const isOpt = expected.endsWith("?");
  const base = isOpt ? expected.slice(0, -1).trim() : expected;
  if (isOpt && actual === "nil") return { ok: true };

  // Exact match (case-insensitive for primitives/types)
  if (base.toLowerCase() === actual.toLowerCase()) return { ok: true };

  // Inline table type `{ ... }`
  if (base.startsWith("{") && base.endsWith("}")) {
    if (actual === "table") return { ok: true };
    return { ok: false, reason: `expects "${expected}", got "${actual}"` };
  }

  // Resolve project `export type`
  const custom = exportedTypes?.get(base);
  if (custom) {
    if (custom.kind === "alias") {
      return checkTypeCompatibility(custom.target, actualInfo, exportedTypes, localTypes, depth + 1);
    }
    if (custom.kind === "union") {
      if (actual === "string" && actualInfo.literal === undefined) return { ok: true };
      if (actualInfo.literal !== undefined && custom.unionValues.includes(actualInfo.literal)) {
        return { ok: true };
      }
      const allowed = custom.unionValues.map((v) => `"${v}"`).join(" | ");
      return {
        ok: false,
        reason: `expects ${base} (${allowed}), got ${actualInfo.literal !== undefined ? `"${actualInfo.literal}"` : `"${actual}"`}`,
      };
    }
    if (custom.kind === "table") {
      if (actual !== "table") {
        return { ok: false, reason: `expects "${expected}" (table), got "${actual}"` };
      }
      if (actualInfo.rawTable && custom.fields && custom.fields.size > 0) {
        const passed = parseTableLiteralFields(actualInfo.rawTable);
        // Check missing required fields
        for (const [fName, fType] of custom.fields.entries()) {
          if (!fType.trim().endsWith("?") && !passed.has(fName)) {
            return { ok: false, reason: `table for "${base}" is missing required field "${fName}: ${fType}"` };
          }
        }
        // Check literal field value types
        for (const [fName, valExpr] of passed.entries()) {
          const expectedFieldType = custom.fields.get(fName);
          if (!expectedFieldType) continue;
          const valInfo = inferExprType(valExpr, localTypes);
          const sub = checkTypeCompatibility(expectedFieldType, valInfo, exportedTypes, localTypes, depth + 1);
          if (!sub.ok) {
            return { ok: false, reason: `field "${fName}" of "${base}" ${sub.reason}` };
          }
        }
      }
      return { ok: true };
    }
  }

  // Unknown external custom type (not a built-in Roblox primitive): avoid false positives
  if (!ROBLOX_BUILTINS.has(base) && !ROBLOX_BUILTINS.has(base.toLowerCase())) {
    return { ok: true };
  }

  return { ok: false, reason: `expects "${expected}", got "${actual}"` };
}

function analyzeDocument(document, idx) {
  const fsPath = document.uri.fsPath;
  if (!fsPath.endsWith(".luau") && !fsPath.endsWith(".lua")) return [];
  if (/[\\/](Tween|FliteTypes)\.luau$/i.test(fsPath)) return [];
  if (/[\\/]Libraries[\\/](Flite|Weave|Echo|WeaveKit)[\\/]/i.test(fsPath)) return [];

  const isClient = /(?:\.client|Client)\.luau?$/i.test(fsPath);
  const isServer = /(?:\.server|Server)\.luau?$/i.test(fsPath);
  const diagnostics = [];
  const rawText = document.getText();
  const cleanText = stripCommentsPreserveOffsets(rawText);
  const lineStarts = buildLineStarts(rawText);
  const lines = cleanText.split(/\r?\n/);

  const isFliteServerFile = /\bFlite\.server\s*\(/.test(cleanText);
  const fliteVars = collectFliteVars(cleanText);
  const localTypes = collectLocalVarTypes(cleanText);
  const fliteUnits = idx?.fliteUnits;
  const exportedTypes = idx?.exportedTypes;

  // Per-line checks (1-5)
  for (let i = 0; i < lines.length; i++) {
    const code = lines[i];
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

    // 2. Legacy wait() / spawn()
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

    // 3. DataStore :SetAsync()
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
  }

  // 5. Flite server self:expose(...) security checks (missing config or missing `allow` policy)
  if (isFliteServerFile) {
    const expRe = /:expose\s*\(/g;
    let mExp;
    while ((mExp = expRe.exec(cleanText)) !== null) {
      const openIdx = mExp.index + mExp[0].length - 1;
      const parsed = parseCallArgs(cleanText, openIdx);
      if (!parsed.closed || !parsed.args.length) continue;
      const nameM = parsed.args[0].text.match(/^["']([^"']+)["']$/);
      const label = nameM ? `"${nameM[1]}"` : parsed.args[0].text;
      const cfgArg = parsed.args.find((a) => a.text.startsWith("{") && a.text.endsWith("}"));
      if (!cfgArg) {
        const d = new vscode.Diagnostic(
          rangeFromOffsets(lineStarts, mExp.index, openIdx + 1),
          `Flite server expose(${label}) has no config table — pass { args = { ... }, allow = Flite.perm.... } to validate and authorize client calls.`,
          vscode.DiagnosticSeverity.Warning
        );
        d.code = "flite/unprotected-expose";
        d.source = "Flite";
        diagnostics.push(d);
      } else if (!/\ballow\s*=/.test(cfgArg.text)) {
        const d = new vscode.Diagnostic(
          rangeFromOffsets(lineStarts, cfgArg.start, cfgArg.end),
          `Flite server expose(${label}) omits "allow" — any client can call it by default. Add allow = Flite.perm.allowAll() (or a restricted policy) to be explicit.`,
          vscode.DiagnosticSeverity.Warning
        );
        d.code = "flite/missing-allow";
        d.source = "Flite";
        diagnostics.push(d);
      }
    }
  }

  // 6. Duplicate Flite unit collision check
  if (idx?.duplicateUnits?.length) {
    const normFs = fsPath.toLowerCase().replace(/\\/g, "/");
    for (const dup of idx.duplicateUnits) {
      const mine = dup.locations.filter((l) => l.full.toLowerCase().replace(/\\/g, "/") === normFs);
      const others = dup.locations.filter((l) => l.full.toLowerCase().replace(/\\/g, "/") !== normFs);
      for (const loc of mine) {
        const otherDesc = others.length ? others.map((o) => `${o.rel}:${o.line + 1}`).join(", ") : "this file";
        const d = new vscode.Diagnostic(
          new vscode.Range(loc.line, 0, loc.line, (lines[loc.line] || "").length),
          `Duplicate Flite.${dup.role}("${dup.name}") — also declared in ${otherDesc}. Flite will throw at runtime.`,
          vscode.DiagnosticSeverity.Error
        );
        d.code = "flite/duplicate-unit";
        d.source = "Flite";
        diagnostics.push(d);
      }
    }
  }

  // 7. Index-backed Flite checks (multiline-safe!)
  if (fliteUnits && fliteUnits.size > 0) {
    // 7a. Unknown unit name in useServer / useClient / useShared / useState
    const lookupRe = /(?:Flite\.(useServer|useShared)|:(useServer|useClient|useShared|useState))\s*\(\s*(["'])([^"']+)\3/g;
    let mLook;
    while ((mLook = lookupRe.exec(cleanText)) !== null) {
      const callKind = mLook[1] || mLook[2];
      const unitName = mLook[4];
      const role = callKind === "useClient" ? "client" : callKind === "useShared" ? "shared" : "server";
      if (!fliteUnits.has(`${role}:${unitName}`)) {
        const nameStart = mLook.index + mLook[0].lastIndexOf(unitName);
        const d = new vscode.Diagnostic(
          rangeFromOffsets(lineStarts, nameStart, nameStart + unitName.length),
          `Flite ${role} unit "${unitName}" not found in project.`,
          vscode.DiagnosticSeverity.Error
        );
        d.code = "flite/unknown-unit";
        d.source = "Flite";
        diagnostics.push(d);
      }
    }

    // 7b. Unknown state field in self:useState("Unit", "field") or self:useState(unitVar, "field")
    const stateRe = /:useState\s*\(\s*(?:["']([^"']+)["']|([A-Za-z_][A-Za-z0-9_]*))\s*,\s*(["'])([^"']+)\3/g;
    let mSt;
    while ((mSt = stateRe.exec(cleanText)) !== null) {
      const targetKey = mSt[1] ? `server:${mSt[1]}` : fliteVars.get(mSt[2])?.key;
      const unit = targetKey ? fliteUnits.get(targetKey) : null;
      const fieldName = mSt[4];
      if (unit && !unit.states.some((s) => s.name === fieldName)) {
        const fieldStart = mSt.index + mSt[0].lastIndexOf(fieldName);
        const available = unit.states.map((s) => `"${s.name}"`).join(", ") || "none";
        const d = new vscode.Diagnostic(
          rangeFromOffsets(lineStarts, fieldStart, fieldStart + fieldName.length),
          `Flite server unit "${unit.name}" has no replicated state "${fieldName}" (available: ${available}).`,
          vscode.DiagnosticSeverity.Error
        );
        d.code = "flite/unknown-state";
        d.source = "Flite";
        diagnostics.push(d);
      }
    }

    // Helper to validate a resolved Flite method call (supports stored vars + inline chained calls, single & multiline!)
    const validateUnitCall = (unit, methodName, methodStartOffset, openParenIdx) => {
      const methodDef = unit.methods.find((x) => x.name === methodName);
      if (!methodDef) {
        const isStateOrSig =
          unit.states.some((s) => s.name === methodName) || unit.signals.some((s) => s.name === methodName);
        if (!isStateOrSig && unit.methods.length > 0) {
          const d = new vscode.Diagnostic(
            rangeFromOffsets(lineStarts, methodStartOffset, methodStartOffset + methodName.length),
            `Flite ${unit.role} unit "${unit.name}" has no method "${methodName}".`,
            vscode.DiagnosticSeverity.Error
          );
          d.code = "flite/unknown-method";
          d.source = "Flite";
          diagnostics.push(d);
        }
        return;
      }

      // Calling a non-exposed server method from a client file
      if (unit.role === "server" && !isFliteServerFile && !isServer && !methodDef.exposed) {
        const d = new vscode.Diagnostic(
          rangeFromOffsets(lineStarts, methodStartOffset, methodStartOffset + methodName.length),
          `Flite: "${methodName}" is a server-only method on "${unit.name}" and is not exposed to clients.`,
          vscode.DiagnosticSeverity.Error
        );
        d.code = "flite/not-exposed";
        d.source = "Flite";
        diagnostics.push(d);
        return;
      }

      const expectedArgs =
        unit.role === "server" && (isFliteServerFile || isServer)
          ? methodDef.serverArgs || methodDef.args
          : methodDef.args;
      if (!expectedArgs || expectedArgs.length === 0) return;

      const parsed = parseCallArgs(cleanText, openParenIdx);
      if (!parsed.closed) return;

      const hasVararg = methodDef.paramNames?.includes("...");
      const requiredCount = expectedArgs.filter((a) => !a.trim().endsWith("?")).length;
      const allowCancelToken = !isFliteServerFile && !isServer && (unit.role === "server" || unit.role === "shared");
      const maxCount = hasVararg ? Infinity : expectedArgs.length + (allowCancelToken ? 1 : 0);

      if (parsed.args.length < requiredCount || parsed.args.length > maxCount) {
        const d = new vscode.Diagnostic(
          rangeFromOffsets(lineStarts, openParenIdx, parsed.closeIdx + 1),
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
        const actualInfo = inferExprType(parsed.args[a].text, localTypes);
        const res = checkTypeCompatibility(expectedArgs[a], actualInfo, exportedTypes, localTypes);
        if (!res.ok) {
          const d = new vscode.Diagnostic(
            rangeFromOffsets(lineStarts, parsed.args[a].start, parsed.args[a].end),
            `Flite: ${unit.name}.${methodName}() argument #${a + 1} ${res.reason}.`,
            vscode.DiagnosticSeverity.Error
          );
          d.code = "flite/arg-type";
          d.source = "Flite";
          diagnostics.push(d);
        }
      }
    };

    // 7c. Calls on stored Flite variables: `serverUnit:update(...)`, `hud:open(...)`, `sharedUnit:compute(...)`
    if (fliteVars.size > 0) {
      const varCallRe = /\b([A-Za-z_][A-Za-z0-9_]*)\s*([:.])\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
      let mCall;
      while ((mCall = varCallRe.exec(cleanText)) !== null) {
        const resolved = fliteVars.get(mCall[1]);
        if (!resolved) continue;
        const unit = fliteUnits.get(resolved.key);
        if (!unit) continue;
        const methodName = mCall[3];
        const methodStart = mCall.index + mCall[0].lastIndexOf(methodName);
        const openParenIdx = mCall.index + mCall[0].length - 1;
        validateUnitCall(unit, methodName, methodStart, openParenIdx);
      }
    }

    // 7d. Inline chained calls: `self:useServer("Shop"):update("string")` / `Flite.useServer("Shop").update("string")`
    const inlineRe =
      /(?:self:(useServer|useClient|useShared)|Flite\.(useServer|useShared))\s*\(\s*["']([^"']+)["']\s*\)\s*([:.])\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
    let mInl;
    while ((mInl = inlineRe.exec(cleanText)) !== null) {
      const callKind = mInl[1] || mInl[2];
      const role = callKind === "useClient" ? "client" : callKind === "useShared" ? "shared" : "server";
      const unit = fliteUnits.get(`${role}:${mInl[3]}`);
      if (!unit) continue;
      const methodName = mInl[5];
      const methodStart = mInl.index + mInl[0].lastIndexOf(methodName);
      const openParenIdx = mInl.index + mInl[0].length - 1;
      validateUnitCall(unit, methodName, methodStart, openParenIdx);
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
