const vscode = require("vscode");

const VALID_ARG_TYPES = [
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
  "NumberRange",
  "NumberSequence",
  "ColorSequence",
  "BrickColor",
  "EnumItem",
  "buffer",
  "function",
  "nil",
  "any",
];
const VALID_ARG_TYPE_SET = new Set(VALID_ARG_TYPES);

const ARG_TYPE_ALIASES = {
  int: "number",
  integer: "number",
  float: "number",
  double: "number",
  num: "number",
  str: "string",
  text: "string",
  bool: "boolean",
  dict: "table",
  array: "table",
  list: "table",
  map: "table",
  object: "table",
  vec3: "Vector3",
  vec2: "Vector2",
  fn: "function",
  func: "function",
  callback: "function",
};

const VALID_EXPOSE_KEYS = ["args", "allow", "rateLimit", "onSpam", "returns", "middleware", "contract"];
const VALID_EXPOSE_KEY_SET = new Set(VALID_EXPOSE_KEYS);

const VALID_PERM_METHODS = [
  "allowAll",
  "deny",
  "team",
  "groupRank",
  "userIds",
  "custom",
  "any",
  "all",
  "negate",
  "evaluate",
];
const VALID_PERM_SET = new Set(VALID_PERM_METHODS);

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

function didYouMean(input, candidates) {
  if (!input || !candidates.length) return null;
  const lower = input.toLowerCase();
  // Exact case-insensitive match first
  for (const c of candidates) {
    if (c.toLowerCase() === lower) return c;
  }
  let best = null;
  let bestDist = Infinity;
  const maxDist = Math.max(2, Math.floor(input.length / 2));
  for (const c of candidates) {
    const d = levenshtein(lower, c.toLowerCase());
    if (d < bestDist && d <= maxDist) {
      bestDist = d;
      best = c;
    }
  }
  return best;
}

function validateExposeArgString(raw, exportedTypes) {
  if (!raw) return { ok: false, suggestion: "any" };
  if (raw.endsWith("??") || /\?{2,}/.test(raw)) {
    const stripped = raw.replace(/\?+/g, "");
    const base =
      VALID_ARG_TYPE_SET.has(stripped)
        ? stripped
        : ARG_TYPE_ALIASES[stripped.toLowerCase()] || didYouMean(stripped, VALID_ARG_TYPES);
    return {
      ok: false,
      message: base
        ? `Invalid Flite arg type "${raw}" — did you mean "${base}?" or "${base}"?`
        : `Invalid Flite arg type "${raw}" — use at most one "?" for optional types.`,
    };
  }
  const isOpt = raw.endsWith("?");
  const base = isOpt ? raw.slice(0, -1) : raw;
  if (VALID_ARG_TYPE_SET.has(base) || exportedTypes?.has(base)) {
    return { ok: true };
  }
  const alias = ARG_TYPE_ALIASES[base.toLowerCase()];
  if (alias) {
    const sug = isOpt ? `${alias}?` : alias;
    return { ok: false, message: `Invalid Flite arg type "${raw}" — did you mean "${sug}"?` };
  }
  const allCandidates = [...VALID_ARG_TYPES, ...(exportedTypes ? exportedTypes.keys() : [])];
  const suggestion = didYouMean(base, allCandidates);
  if (suggestion) {
    const sug = isOpt ? `${suggestion}?` : suggestion;
    const caseHint = suggestion.toLowerCase() === base.toLowerCase() ? " (typeof is case-sensitive)" : "";
    return { ok: false, message: `Invalid Flite arg type "${raw}"${caseHint} — did you mean "${sug}"?` };
  }
  return {
    ok: false,
    message: `Unknown Flite arg type "${raw}" — expected a Roblox typeof() string (e.g. "number", "string", "boolean", "table", "Vector3").`,
  };
}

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
    if (inSingle) { if (ch === "'" && prev !== "\\") inSingle = false; continue; }
    if (inDouble) { if (ch === '"' && prev !== "\\") inDouble = false; continue; }
    if (inBacktick) { if (ch === "`" && prev !== "\\") inBacktick = false; continue; }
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

/**
 * Runtime, security & structural diagnostics that Luau LSP cannot check statically.
 * Argument & return type-checking is handled natively by Luau LSP via generated FliteTypes.luau!
 */
function analyzeDocument(document, idx) {
  const fsPath = document.uri.fsPath;
  if (!fsPath.endsWith(".luau") && !fsPath.endsWith(".lua")) return [];
  if (/[\\/](Tween|Promise|FliteTypes)\.luau$/i.test(fsPath)) return [];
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
  const fliteUnits = idx?.fliteUnits;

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

  // 5. Flite server self:expose(...) security & typo checks (missing config, missing `allow`, invalid `args` strings, unknown config keys)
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
      } else {
        if (!/\ballow\s*=/.test(cfgArg.text)) {
          const d = new vscode.Diagnostic(
            rangeFromOffsets(lineStarts, cfgArg.start, cfgArg.end),
            `Flite server expose(${label}) omits "allow" — any client can call it by default. Add allow = Flite.perm.allowAll() (or a restricted policy) to be explicit.`,
            vscode.DiagnosticSeverity.Warning
          );
          d.code = "flite/missing-allow";
          d.source = "Flite";
          diagnostics.push(d);
        }

        // 5a. Check top-level keys inside expose config table (e.g. `arg =` -> did you mean `args`?)
        const cfgInner = cfgArg.text.slice(1, -1);
        let depth = 0;
        let inS = false;
        let inD = false;
        let segStart = 0;
        const checkCfgSegment = (segEnd) => {
          const seg = cfgInner.slice(segStart, segEnd);
          const km = seg.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/);
          if (km && !VALID_EXPOSE_KEY_SET.has(km[1])) {
            const keyName = km[1];
            const sug = didYouMean(keyName, VALID_EXPOSE_KEYS);
            const absKeyStart = cfgArg.start + 1 + segStart + seg.indexOf(keyName);
            const d = new vscode.Diagnostic(
              rangeFromOffsets(lineStarts, absKeyStart, absKeyStart + keyName.length),
              sug
                ? `Unknown Flite expose config key "${keyName}" — did you mean "${sug}"?`
                : `Unknown Flite expose config key "${keyName}" (valid: ${VALID_EXPOSE_KEYS.join(", ")}).`,
              vscode.DiagnosticSeverity.Warning
            );
            d.code = "flite/unknown-expose-key";
            d.source = "Flite";
            diagnostics.push(d);
          }
        };
        for (let k = 0; k < cfgInner.length; k++) {
          const ch = cfgInner[k];
          const prev = cfgInner[k - 1];
          if (inS) { if (ch === "'" && prev !== "\\") inS = false; continue; }
          if (inD) { if (ch === '"' && prev !== "\\") inD = false; continue; }
          if (ch === "'") { inS = true; continue; }
          if (ch === '"') { inD = true; continue; }
          if (ch === "{" || ch === "(" || ch === "[") depth++;
          else if (ch === "}" || ch === ")" || ch === "]") depth--;
          else if ((ch === "," || ch === ";") && depth === 0) {
            checkCfgSegment(k);
            segStart = k + 1;
          }
        }
        checkCfgSegment(cfgInner.length);

        // 5b. Check string type validators inside `args = { "..." }` and `returns = { "..." }`
        const argsListRe = /\b(args|returns)\s*=\s*\{([^}]*)\}/g;
        let mArgs;
        while ((mArgs = argsListRe.exec(cfgArg.text)) !== null) {
          const listBody = mArgs[2];
          const listBodyOffset = cfgArg.start + mArgs.index + mArgs[0].indexOf("{") + 1;
          const strRe = /(["'])([^"']*)\1/g;
          let mStr;
          while ((mStr = strRe.exec(listBody)) !== null) {
            const val = mStr[2];
            const check = validateExposeArgString(val, idx?.exportedTypes);
            if (!check.ok) {
              const absStart = listBodyOffset + mStr.index;
              const d = new vscode.Diagnostic(
                rangeFromOffsets(lineStarts, absStart, absStart + mStr[0].length),
                check.message,
                vscode.DiagnosticSeverity.Error
              );
              d.code = "flite/invalid-arg-type";
              d.source = "Flite";
              diagnostics.push(d);
            }
          }
        }
      }
    }

    // 5c. Duplicate state/signal names within the same server unit (causes runtime namespace collision)
    const seenMembers = new Map();
    const memberRe = /:use(?:MapState|ValueState|ChannelState|ComputedState|GlobalValue|Signal|UnreliableSignal|GlobalSignal)\s*\(\s*(["'])([^"']+)\1/g;
    let mMem;
    while ((mMem = memberRe.exec(cleanText)) !== null) {
      const memName = mMem[2];
      const absStart = mMem.index + mMem[0].lastIndexOf(memName);
      if (seenMembers.has(memName)) {
        const d = new vscode.Diagnostic(
          rangeFromOffsets(lineStarts, absStart, absStart + memName.length),
          `Duplicate Flite state/signal "${memName}" in this unit — Flite will throw a namespace collision error at runtime.`,
          vscode.DiagnosticSeverity.Error
        );
        d.code = "flite/duplicate-member";
        d.source = "Flite";
        diagnostics.push(d);
      } else {
        seenMembers.set(memName, absStart);
      }
    }
  }

  // 5d. Unknown Flite.perm.<method> typos anywhere
  const permRe = /\bFlite\.perm\.([A-Za-z_][A-Za-z0-9_]*)\b/g;
  let mPerm;
  while ((mPerm = permRe.exec(cleanText)) !== null) {
    const permName = mPerm[1];
    if (!VALID_PERM_SET.has(permName)) {
      const sug = didYouMean(permName, VALID_PERM_METHODS);
      const absStart = mPerm.index + mPerm[0].lastIndexOf(permName);
      const d = new vscode.Diagnostic(
        rangeFromOffsets(lineStarts, absStart, absStart + permName.length),
        sug
          ? `Unknown Flite.perm method "${permName}" — did you mean "Flite.perm.${sug}"?`
          : `Unknown Flite.perm method "${permName}" (valid: ${VALID_PERM_METHODS.join(", ")}).`,
        vscode.DiagnosticSeverity.Error
      );
      d.code = "flite/unknown-perm";
      d.source = "Flite";
      diagnostics.push(d);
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

  // 7. Unknown Flite unit & state name lookups
  if (fliteUnits && fliteUnits.size > 0) {
    const lookupRe = /(?:Flite\.(useServer|useShared)|:(useServer|useClient|useShared|useState))\s*\(\s*(["'])([^"']+)\3/g;
    let mLook;
    while ((mLook = lookupRe.exec(cleanText)) !== null) {
      const callKind = mLook[1] || mLook[2];
      const unitName = mLook[4];
      const role = callKind === "useClient" ? "client" : callKind === "useShared" ? "shared" : "server";
      if (!fliteUnits.has(`${role}:${unitName}`)) {
        const nameStart = mLook.index + mLook[0].lastIndexOf(unitName);
        const sameRoleNames = [...fliteUnits.values()].filter((u) => u.role === role).map((u) => u.name);
        const sug = didYouMean(unitName, sameRoleNames);
        let msg;
        if (sug) {
          msg = `Flite ${role} unit "${unitName}" not found — did you mean "${sug}"?`;
        } else {
          const otherRole = ["server", "client", "shared"].find((r) => r !== role && fliteUnits.has(`${r}:${unitName}`));
          if (otherRole) {
            const hook = otherRole === "client" ? "useClient" : otherRole === "shared" ? "useShared" : "useServer";
            msg = `Flite ${role} unit "${unitName}" not found — "${unitName}" is a ${otherRole} unit; did you mean self:${hook}("${unitName}")?`;
          } else {
            msg = `Flite ${role} unit "${unitName}" not found in project.`;
          }
        }
        const d = new vscode.Diagnostic(
          rangeFromOffsets(lineStarts, nameStart, nameStart + unitName.length),
          msg,
          vscode.DiagnosticSeverity.Error
        );
        d.code = "flite/unknown-unit";
        d.source = "Flite";
        diagnostics.push(d);
      }
    }

    const stateRe = /:useState\s*\(\s*(?:["']([^"']+)["']|([A-Za-z_][A-Za-z0-9_]*))\s*,\s*(["'])([^"']+)\3/g;
    let mSt;
    while ((mSt = stateRe.exec(cleanText)) !== null) {
      const targetKey = mSt[1] ? `server:${mSt[1]}` : fliteVars.get(mSt[2])?.key;
      const unit = targetKey ? fliteUnits.get(targetKey) : null;
      const fieldName = mSt[4];
      if (unit && !unit.states.some((s) => s.name === fieldName)) {
        const fieldStart = mSt.index + mSt[0].lastIndexOf(fieldName);
        const stateNames = unit.states.map((s) => s.name);
        const sug = didYouMean(fieldName, stateNames);
        const available = stateNames.map((s) => `"${s}"`).join(", ") || "none";
        const d = new vscode.Diagnostic(
          rangeFromOffsets(lineStarts, fieldStart, fieldStart + fieldName.length),
          sug
            ? `Flite server unit "${unit.name}" has no replicated state "${fieldName}" — did you mean "${sug}"?`
            : `Flite server unit "${unit.name}" has no replicated state "${fieldName}" (available: ${available}).`,
          vscode.DiagnosticSeverity.Error
        );
        d.code = "flite/unknown-state";
        d.source = "Flite";
        diagnostics.push(d);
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
