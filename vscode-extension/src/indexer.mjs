// Project indexer & typed Luau registry codegen (zero external dependencies)
import fs from "node:fs";
import path from "node:path";

function toPosix(p) {
  return p.split(path.sep).join("/");
}

const SKIP_DIRS = new Set([".git", "node_modules", ".flite-backup", "Flite", "Weave", "Echo", "WeaveKit"]);

function walkLuau(dir, root) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkLuau(full, root));
    else if (entry.name.endsWith(".luau") || entry.name.endsWith(".lua")) {
      out.push({ full, rel: toPosix(path.relative(root, full)) });
    }
  }
  return out;
}

function stripLuauCommentsPreserveLines(src) {
  return src
    .replace(/--\[(=*)\[[\s\S]*?\]\1\]/g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/--[^\n]*/g, (m) => " ".repeat(m.length));
}

function patternToRegex(pattern) {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  let seen = false;
  const rx = escaped.replace(/\\\{\\\{Name\\\}\\\}/g, () => {
    if (!seen) {
      seen = true;
      return "([A-Za-z_][A-Za-z0-9_]*)";
    }
    return "\\1";
  });
  return new RegExp("^" + rx + "$");
}

function lineOfIndex(text, idx) {
  let line = 0;
  for (let i = 0; i < idx && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

function extractBalanced(text, openIdx, openCh, closeCh) {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i];
    const prev = text[i - 1];
    if (inSingle) {
      if (ch === "'" && prev !== "\\") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '"' && prev !== "\\") inDouble = false;
      continue;
    }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === openCh) depth++;
    else if (ch === closeCh) {
      depth--;
      if (depth === 0) return { block: text.slice(openIdx, i + 1), endIdx: i };
    }
  }
  return { block: "", endIdx: -1 };
}

function splitTopLevel(str, delimiter = ",") {
  const parts = [];
  let depthParen = 0;
  let depthBrace = 0;
  let depthBracket = 0;
  let depthAngle = 0;
  let inSingle = false;
  let inDouble = false;
  let start = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    const prev = str[i - 1];
    if (inSingle) {
      if (ch === "'" && prev !== "\\") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '"' && prev !== "\\") inDouble = false;
      continue;
    }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === "(") depthParen++;
    else if (ch === ")") depthParen--;
    else if (ch === "{") depthBrace++;
    else if (ch === "}") depthBrace--;
    else if (ch === "[") depthBracket++;
    else if (ch === "]") depthBracket--;
    else if (ch === "<") depthAngle++;
    else if (ch === ">") depthAngle = Math.max(0, depthAngle - 1);
    else if (ch === delimiter && depthParen === 0 && depthBrace === 0 && depthBracket === 0 && depthAngle === 0) {
      const s = str.slice(start, i).trim();
      if (s) parts.push(s);
      start = i + 1;
    }
  }
  const tail = str.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function inferDefaultLuauType(expr) {
  if (!expr) return "any";
  const s = expr.trim();
  if (!s || s === "nil") return "any";
  if (/^"(?:[^"\\]|\\.)*"$/.test(s) || /^'(?:[^'\\]|\\.)*'$/.test(s)) return "string";
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s) || /^0x[0-9a-fA-F]+$/.test(s)) return "number";
  if (s === "true" || s === "false") return "boolean";
  if (s.startsWith("{") && s.endsWith("}")) return "{ [any]: any }";
  const ctor = s.match(/^(Vector3|Vector2|CFrame|Color3|UDim2|UDim|NumberRange|NumberSequence|ColorSequence|BrickColor)\./);
  if (ctor) return ctor[1];
  return "any";
}

function parseValidatorArg(token) {
  const s = token.trim();
  const strM = s.match(/^["']([^"']+)["']$/);
  if (strM) return strM[1];
  const optM = s.match(/^(?:Flite\.)?t\.optional\s*\(\s*([\s\S]+)\s*\)$/);
  if (optM) {
    const inner = parseValidatorArg(optM[1]);
    return inner ? (inner.endsWith("?") ? inner : `${inner}?`) : "any?";
  }
  if (/^(?:Flite\.)?t\.(?:interface|strictInterface|table|array|map|keys|values|set)\b/.test(s)) {
    return "table";
  }
  const tPrim = s.match(/^(?:Flite\.)?t\.([A-Za-z0-9_]+)$/);
  if (tPrim) {
    const k = tPrim[1];
    if (k === "integer" || k === "numberPositive" || k === "numberMin" || k === "numberMax" || k === "numberConstrained") {
      return "number";
    }
    return k;
  }
  const tCall = s.match(/^(?:Flite\.)?t\.(number\w*|string\w*|boolean|Instance|Enum)\s*\(/);
  if (tCall) {
    if (tCall[1].startsWith("number")) return "number";
    if (tCall[1].startsWith("string")) return "string";
    return tCall[1];
  }
  return "any";
}

function parseLuauParamList(paramStr) {
  const items = splitTopLevel(paramStr, ",");
  const out = [];
  for (const item of items) {
    if (item === "..." || item.startsWith("...:")) {
      out.push({ name: "...", type: "any", isVararg: true });
      continue;
    }
    const colonIdx = item.indexOf(":");
    if (colonIdx >= 0) {
      const name = item.slice(0, colonIdx).trim();
      const type = item.slice(colonIdx + 1).trim();
      out.push({ name, type: type || "any" });
    } else {
      out.push({ name: item.trim(), type: "any" });
    }
  }
  return out;
}

function stripLeadingSelfAndPlayer(params, stripSelf, stripPlayer) {
  const list = [...params];
  if (stripSelf && list.length > 0 && /^_?(?:self|service|unit|controller|domain)$/i.test(list[0].name)) {
    list.shift();
  }
  if (stripPlayer && list.length > 0 && (/^_?player$/i.test(list[0].name) || list[0].type === "Player")) {
    list.shift();
  }
  return list;
}

function scanExportedTypes(text, file, exportedTypes) {
  const typeRe = /\bexport\s+type\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]*>)?\s*=\s*/g;
  let m;
  while ((m = typeRe.exec(text)) !== null) {
    const name = m[1];
    const rhsStart = m.index + m[0].length;
    const line = lineOfIndex(text, m.index);
    if (text[rhsStart] === "{") {
      const { block } = extractBalanced(text, rhsStart, "{", "}");
      if (!block) continue;
      const inner = block.slice(1, -1);
      const fields = new Map();
      const entries = splitTopLevel(inner.replace(/;/g, ","), ",");
      for (const entry of entries) {
        const fm = entry.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([\s\S]+)$/);
        if (fm) fields.set(fm[1], fm[2].trim());
      }
      exportedTypes.set(name, { name, kind: "table", fields, rel: file.rel, full: file.full, line });
    } else {
      const lineEnd = text.indexOf("\n", rhsStart);
      const rhs = (lineEnd >= 0 ? text.slice(rhsStart, lineEnd) : text.slice(rhsStart)).trim();
      if (!rhs) continue;
      const unionParts = splitTopLevel(rhs, "|");
      if (unionParts.length > 1 && unionParts.every((p) => /^["'][^"']*["']$/.test(p))) {
        const unionValues = unionParts.map((p) => p.slice(1, -1));
        exportedTypes.set(name, { name, kind: "union", unionValues, rel: file.rel, full: file.full, line });
      } else {
        exportedTypes.set(name, { name, kind: "alias", target: rhs, rel: file.rel, full: file.full, line });
      }
    }
  }
}

export function indexProject(root, arch) {
  const files = walkLuau(path.join(root, "src"), root);
  const tags = new Map(); // tagName -> { name, rel, full, line }
  const fliteUnits = new Map(); // role:unitName -> { name, role, rel, full, line, states, signals, methods }
  const duplicateUnits = []; // [{ key, name, role, locations: [{ rel, full, line }] }]
  const exportedTypes = new Map(); // typeName -> { name, kind, fields?, unionValues?, target?, rel, full, line }
  const entitiesByKind = new Map(); // kind -> Map<name, { kind, name, rel, full, target }>
  const seenUnitLocations = new Map(); // role:name -> [{ rel, full, line }]

  // 1. Match architecture.json kinds against real files
  if (arch?.kinds) {
    const rules = [];
    for (const [kind, def] of Object.entries(arch.kinds)) {
      entitiesByKind.set(kind, new Map());
      for (const f of def.files || []) {
        rules.push({ kind, pattern: f.path, regex: patternToRegex(f.path), target: f.target });
      }
    }
    rules.sort((a, b) => b.pattern.length - a.pattern.length);

    for (const file of files) {
      for (const rule of rules) {
        const m = file.rel.match(rule.regex);
        if (m) {
          const name = m[1];
          const map = entitiesByKind.get(rule.kind);
          if (!map.has(name)) {
            map.set(name, {
              kind: rule.kind,
              name,
              rel: file.rel,
              full: file.full,
              target: rule.target.replace(/\{\{Name\}\}/g, name),
            });
          }
          break;
        }
      }
    }
  }

  // 2. Scan Luau files for CollectionService tags, exported types, and Flite units
  const tagRe = /(?:GetTagged|AddTag|HasTag|GetInstanceAddedSignal|observeTag|useTagged|getTagged|hasTag)\s*\(\s*(?:[^,"')]+,\s*)?["']([^"']+)["']/g;
  const fliteUnitRe = /\bFlite\.(server|client|shared)\s*\(\s*["']([^"']+)["']/g;
  const fliteStateRe = /:use(MapState|ValueState|ChannelState|ComputedState|GlobalValue)\s*\(/g;
  const fliteSignalRe = /:use(Signal|UnreliableSignal|GlobalSignal)\s*\(\s*["']([^"']+)["']/g;
  const fliteExposeRe = /:expose\s*\(/g;
  const selfMethodDeclRe = /\bfunction\s+self\s*([:.])\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)(?:\s*:\s*([^\n]+))?/g;
  const selfMethodAssignRe = /\bself\.([A-Za-z_][A-Za-z0-9_]*)\s*=\s*function\s*\(([^)]*)\)(?:\s*:\s*([^\n]+))?/g;

  for (const file of files) {
    if (
      file.rel.endsWith("FliteTypes.luau") ||
      file.rel.endsWith("Libraries/Tween.luau") ||
      file.rel.endsWith("Libraries/Promise.luau") ||
      file.rel.endsWith("Libraries/Trove.luau")
    ) {
      continue;
    }
    let rawText = "";
    try {
      rawText = fs.readFileSync(file.full, "utf8");
    } catch {
      continue;
    }
    const text = stripLuauCommentsPreserveLines(rawText);

    scanExportedTypes(text, file, exportedTypes);

    let m;
    while ((m = tagRe.exec(text)) !== null) {
      tags.set(m[1], { name: m[1], rel: file.rel, full: file.full, line: lineOfIndex(text, m.index) });
    }

    // Scan Flite.server / Flite.client / Flite.shared declarations in this file
    const unitMatches = [];
    while ((m = fliteUnitRe.exec(text)) !== null) {
      unitMatches.push({ role: m[1], name: m[2], index: m.index, line: lineOfIndex(text, m.index) });
    }

    for (let u = 0; u < unitMatches.length; u++) {
      const unit = unitMatches[u];
      const sliceEnd = u + 1 < unitMatches.length ? unitMatches[u + 1].index : text.length;
      const body = text.slice(unit.index, sliceEnd);
      const states = [];
      const signals = [];
      const methodMap = new Map(); // methodName -> { name, args, paramNames, serverArgs, exposed, hasAllow, line }

      // 2a. States (with inferred valueType from literal defaults!)
      fliteStateRe.lastIndex = 0;
      let sm;
      while ((sm = fliteStateRe.exec(body)) !== null) {
        const kind = sm[1];
        const openParen = sm.index + sm[0].length - 1;
        const { block: callBlock } = extractBalanced(body, openParen, "(", ")");
        if (!callBlock) continue;
        const callArgs = splitTopLevel(callBlock.slice(1, -1), ",");
        if (!callArgs.length) continue;
        const absLine = lineOfIndex(text, unit.index + sm.index);
        const firstArg = callArgs[0];
        const strM = firstArg.match(/^["']([^"']+)["']$/);
        if (strM) {
          const valueType = kind === "ComputedState" ? "any" : inferDefaultLuauType(callArgs[1]);
          states.push({ name: strM[1], kind, valueType, line: absLine });
        } else if (firstArg.startsWith("{") && firstArg.endsWith("}")) {
          const entries = splitTopLevel(firstArg.slice(1, -1).replace(/;/g, ","), ",");
          for (const entry of entries) {
            const km = entry.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([\s\S]+)$/);
            if (km) {
              states.push({ name: km[1], kind, valueType: inferDefaultLuauType(km[2]), line: absLine });
            }
          }
        }
      }

      // 2b. Signals
      fliteSignalRe.lastIndex = 0;
      let sigm;
      while ((sigm = fliteSignalRe.exec(body)) !== null) {
        signals.push({ name: sigm[2], kind: sigm[1], line: lineOfIndex(text, unit.index + sigm.index) });
      }

      // 2c. Methods declared on `self` (`function self:foo(a: string): number`)
      selfMethodDeclRe.lastIndex = 0;
      let dm;
      while ((dm = selfMethodDeclRe.exec(body)) !== null) {
        const sep = dm[1];
        const methodName = dm[2];
        const rawParams = parseLuauParamList(dm[3]);
        const cleaned = stripLeadingSelfAndPlayer(rawParams, sep === ".", false);
        const returnType = dm[4] ? dm[4].trim() : null;
        const absLine = lineOfIndex(text, unit.index + dm.index);
        methodMap.set(methodName, {
          name: methodName,
          args: cleaned.map((p) => p.type),
          paramNames: cleaned.map((p) => p.name),
          serverArgs: cleaned.map((p) => p.type),
          returnType,
          exposed: false,
          hasAllow: false,
          line: absLine,
        });
      }

      selfMethodAssignRe.lastIndex = 0;
      while ((dm = selfMethodAssignRe.exec(body)) !== null) {
        const methodName = dm[1];
        const rawParams = parseLuauParamList(dm[2]);
        const cleaned = stripLeadingSelfAndPlayer(rawParams, true, false);
        const returnType = dm[3] ? dm[3].trim() : null;
        const absLine = lineOfIndex(text, unit.index + dm.index);
        methodMap.set(methodName, {
          name: methodName,
          args: cleaned.map((p) => p.type),
          paramNames: cleaned.map((p) => p.name),
          serverArgs: cleaned.map((p) => p.type),
          returnType,
          exposed: false,
          hasAllow: false,
          line: absLine,
        });
      }

      // 2d. Exposed methods (`self:expose("name", config?, fn?)` / `self:expose({ "a", "b" }, config?)`)
      fliteExposeRe.lastIndex = 0;
      let em;
      while ((em = fliteExposeRe.exec(body)) !== null) {
        const openParen = em.index + em[0].length - 1;
        const { block: callBlock } = extractBalanced(body, openParen, "(", ")");
        if (!callBlock) continue;
        const callArgs = splitTopLevel(callBlock.slice(1, -1), ",");
        if (!callArgs.length) continue;

        const absLine = lineOfIndex(text, unit.index + em.index);
        const firstArg = callArgs[0];
        const names = [];
        const singleM = firstArg.match(/^["']([^"']+)["']$/);
        if (singleM) {
          names.push(singleM[1]);
        } else if (firstArg.startsWith("{") && firstArg.endsWith("}")) {
          const listRe = /["']([^"']+)["']/g;
          let lm;
          while ((lm = listRe.exec(firstArg)) !== null) names.push(lm[1]);
        }
        if (!names.length) continue;

        let configArgs = null;
        let configReturns = null;
        let hasAllow = false;
        let fnParams = null;
        let fnReturnType = null;

        for (let k = 1; k < callArgs.length; k++) {
          const argStr = callArgs[k];
          if (argStr.startsWith("{") && argStr.endsWith("}")) {
            if (/\ballow\s*=/.test(argStr)) hasAllow = true;
            const argsKeyMatch = argStr.match(/\bargs\s*=\s*\{/);
            if (argsKeyMatch) {
              const braceIdx = argStr.indexOf("{", argsKeyMatch.index);
              const { block: argsBlock } = extractBalanced(argStr, braceIdx, "{", "}");
              if (argsBlock) {
                const tokens = splitTopLevel(argsBlock.slice(1, -1), ",");
                configArgs = tokens.map(parseValidatorArg);
              }
            }
            const retKeyMatch = argStr.match(/\breturns\s*=\s*\{/);
            if (retKeyMatch) {
              const braceIdx = argStr.indexOf("{", retKeyMatch.index);
              const { block: retBlock } = extractBalanced(argStr, braceIdx, "{", "}");
              if (retBlock) {
                const tokens = splitTopLevel(retBlock.slice(1, -1), ",");
                const parsedRets = tokens.map(parseValidatorArg);
                if (parsedRets.length === 1) configReturns = parsedRets[0];
                else if (parsedRets.length > 1) configReturns = parsedRets.join(", ");
              }
            }
          } else if (/^function\s*\(/.test(argStr)) {
            const pOpen = argStr.indexOf("(");
            const { block: pBlock, endIdx: pEnd } = extractBalanced(argStr, pOpen, "(", ")");
            if (pBlock) {
              fnParams = parseLuauParamList(pBlock.slice(1, -1));
              const afterParen = argStr.slice(pEnd + 1);
              const retM = afterParen.match(/^\s*:\s*([^\n]+)/);
              if (retM) fnReturnType = retM[1].trim();
            }
          }
        }

        for (const methodName of names) {
          const existing = methodMap.get(methodName);
          let clientArgs = configArgs;
          let paramNames = [];
          let serverArgs = null;

          if (fnParams) {
            const clientParams = stripLeadingSelfAndPlayer(fnParams, true, unit.role === "server" || unit.role === "shared");
            const serverParams = stripLeadingSelfAndPlayer(fnParams, true, false);
            paramNames = clientParams.map((p) => p.name);
            if (!clientArgs) clientArgs = clientParams.map((p) => p.type);
            serverArgs = serverParams.map((p) => p.type);
          } else if (existing) {
            const existingParams = existing.paramNames.map((n, idx) => ({
              name: n,
              type: existing.args[idx] || "any",
            }));
            const clientParams = stripLeadingSelfAndPlayer(existingParams, false, unit.role === "server" || unit.role === "shared");
            paramNames = clientParams.map((p) => p.name);
            if (!clientArgs) clientArgs = clientParams.map((p) => p.type);
            serverArgs = existing.serverArgs;
          }

          const finalClientArgs = clientArgs || [];
          const finalServerArgs =
            unit.role === "server"
              ? ["Player", ...finalClientArgs]
              : serverArgs || finalClientArgs;

          methodMap.set(methodName, {
            name: methodName,
            args: finalClientArgs,
            paramNames,
            serverArgs: finalServerArgs,
            returnType: configReturns || fnReturnType || existing?.returnType || null,
            exposed: true,
            hasAllow,
            line: absLine,
          });
        }
      }

      const key = `${unit.role}:${unit.name}`;
      const loc = { rel: file.rel, full: file.full, line: unit.line };
      if (!seenUnitLocations.has(key)) {
        seenUnitLocations.set(key, [loc]);
      } else {
        seenUnitLocations.get(key).push(loc);
      }

      fliteUnits.set(key, {
        name: unit.name,
        role: unit.role,
        rel: file.rel,
        full: file.full,
        line: unit.line,
        states,
        signals,
        methods: [...methodMap.values()],
      });
    }
  }

  for (const [key, locs] of seenUnitLocations.entries()) {
    if (locs.length > 1) {
      const [role, name] = key.split(":");
      duplicateUnits.push({ key, role, name, locations: locs });
    }
  }

  return { tags, fliteUnits, duplicateUnits, exportedTypes, entitiesByKind };
}

function unionType(values) {
  if (!values.length) return "string";
  return values.map((v) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(" | ");
}

function pascal(str) {
  return str
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((s) => s[0].toUpperCase() + s.slice(1))
    .join("");
}

const LUAU_KNOWN_TYPES = new Set([
  "string",
  "number",
  "boolean",
  "table",
  "nil",
  "any",
  "unknown",
  "never",
  "thread",
  "buffer",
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

function sanitizeLuauType(typeStr, exportedTypes) {
  if (!typeStr) return "any";
  const s = typeStr.trim();
  if (!s) return "any";
  if (s === "table") return "{ [any]: any }";
  if (s.includes("|")) {
    return s
      .split("|")
      .map((p) => sanitizeLuauType(p, exportedTypes))
      .join(" | ");
  }
  if (/^["'][^"']*["']$/.test(s)) return s;
  const isOpt = s.endsWith("?");
  const base = isOpt ? s.slice(0, -1).trim() : s;
  if (base === "table") return isOpt ? "{ [any]: any }?" : "{ [any]: any }";
  if (LUAU_KNOWN_TYPES.has(base) || exportedTypes?.has(base)) {
    return isOpt ? `${base}?` : base;
  }
  return isOpt ? "any?" : "any";
}

const RESERVED_GENERATED_TYPES = new Set([
  "Promise",
  "ReactiveState",
  "ClientSignal",
  "TagName",
  "FliteServerName",
  "FliteClientName",
  "FliteSharedName",
  "AnyEntityName",
  "Client",
  "Server",
  "Shared",
  "Props",
]);

function collectReferencedExportedTypes(fliteUnits, exportedTypes) {
  const needed = new Set();
  const queue = [];

  const enqueueFromTypeStr = (typeStr) => {
    if (!typeStr) return;
    const idRe = /\b([A-Za-z_][A-Za-z0-9_]*)\b/g;
    let m;
    while ((m = idRe.exec(typeStr)) !== null) {
      const name = m[1];
      if (!RESERVED_GENERATED_TYPES.has(name) && exportedTypes.has(name) && !needed.has(name)) {
        needed.add(name);
        queue.push(name);
      }
    }
  };

  for (const unit of fliteUnits.values()) {
    for (const meth of unit.methods) {
      for (const a of meth.args || []) enqueueFromTypeStr(a);
      for (const a of meth.serverArgs || []) enqueueFromTypeStr(a);
      if (meth.returnType) enqueueFromTypeStr(meth.returnType);
    }
  }

  while (queue.length > 0) {
    const name = queue.shift();
    const def = exportedTypes.get(name);
    if (!def) continue;
    if (def.kind === "alias") enqueueFromTypeStr(def.target);
    else if (def.kind === "table" && def.fields) {
      for (const ft of def.fields.values()) enqueueFromTypeStr(ft);
    }
  }

  return needed;
}

function formatLuauReturnType(rawRet, isRemotePromise, allowedMap) {
  if (!rawRet) return isRemotePromise ? "Promise<any>" : "any";
  const trimmed = rawRet.trim();
  if (trimmed === "()" || trimmed === "nil") {
    return isRemotePromise ? "Promise<nil>" : "()";
  }
  const inner = trimmed.startsWith("(") && trimmed.endsWith(")") ? trimmed.slice(1, -1).trim() : trimmed;
  const parts = splitTopLevel(inner, ",").map((p) => sanitizeLuauType(p, allowedMap));
  if (!parts.length) return isRemotePromise ? "Promise<any>" : "any";
  if (isRemotePromise) return `Promise<${parts.join(", ")}>`;
  return parts.length === 1 ? parts[0] : `(${parts.join(", ")})`;
}

function formatLuauMethodSig(ownerType, meth, forServer, isRemotePromise, exportedTypes, allowedCustom) {
  const rawArgs = forServer && meth.serverArgs ? meth.serverArgs : meth.args || [];
  const names = meth.paramNames || [];
  const allowedMap = allowedCustom ? new Map([...exportedTypes].filter(([k]) => allowedCustom.has(k))) : exportedTypes;
  const ret = formatLuauReturnType(meth.returnType, isRemotePromise, allowedMap);
  const hasVararg = rawArgs.some((_, i) => names[i] === "...");
  const params = rawArgs.map((t, i) => {
    const rawName = names[i] && (!forServer || meth.args === meth.serverArgs) ? names[i] : `arg${i + 1}`;
    if (rawName === "...") return "...any";
    const safeName = /^[A-Za-z_][A-Za-z0-9_]*$/.test(rawName) ? rawName : `arg${i + 1}`;
    const resolvedType = sanitizeLuauType(t, allowedMap);
    return `${safeName}: ${resolvedType}`;
  });
  if (isRemotePromise && !hasVararg) {
    params.push("cancelToken: any?");
  }
  const paramList = params.join(", ");
  const withSelf = paramList ? `self: ${ownerType}, ${paramList}` : `self: ${ownerType}`;
  if (isRemotePromise) {
    // Support both `unit:method(...)` and `unit.method(...)`
    return `((${withSelf}) -> ${ret}) & ((${paramList}) -> ${ret})`;
  }
  return `(${withSelf}) -> ${ret}`;
}

function safeIdent(name) {
  const cleaned = pascal(name);
  return /^[A-Za-z_]/.test(cleaned) ? cleaned : `U_${cleaned}`;
}

export function generateFliteTypes(root, arch) {
  const idx = indexProject(root, arch);
  const libRoute = arch?.staticRoutes?.["ReplicatedStorage.Libraries"];
  const rsRoute = arch?.staticRoutes?.ReplicatedStorage;
  const baseDir = libRoute ? libRoute : rsRoute ? `${rsRoute.replace(/\/+$/, "")}/Libraries` : "src/Libraries";
  const outRel = `${baseDir.replace(/\/+$/, "")}/FliteTypes.luau`;
  const outFull = path.join(root, outRel);
  const hasFliteLib = fs.existsSync(path.join(path.dirname(outFull), "Flite"));

  const lines = [
    "--!strict",
    "-- AUTO-GENERATED by Flite — do not edit manually.",
    "-- Regenerated automatically on sync / make / file save.",
    "",
  ];

  if (hasFliteLib) {
    lines.push("local Flite = require(script.Parent.Flite)", "");
  }

  lines.push(
    "export type Promise<T...> = {",
    "\tandThen: (self: any, onResolved: (T...) -> ...any, onRejected: ((any) -> ...any)?) -> any,",
    "\tcatch: (self: any, onRejected: (any) -> ...any) -> any,",
    "\tfinally: (self: any, onFinally: () -> ()) -> any,",
    "\tawait: (self: any) -> (boolean, T...),",
    "\tcancel: (self: any) -> (),",
    "}",
    "",
    "export type ReactiveState<T> = {",
    "\tGet: (self: any) -> T,",
    "\tPeek: (self: any) -> T,",
    "\tMap: <U>(self: any, fn: (T) -> U) -> ReactiveState<U>,",
    "}",
    "",
    "export type ClientSignal = {",
    "\tconnect: (self: any, callback: (...any) -> ()) -> () -> (),",
    "\tfireServer: (self: any, ...any) -> (),",
    "}",
    ""
  );

  // Forward only project `export type` definitions actually referenced by Flite method signatures
  const referencedTypes = collectReferencedExportedTypes(idx.fliteUnits, idx.exportedTypes);
  if (referencedTypes.size > 0) {
    const allowedMap = new Map([...idx.exportedTypes].filter(([k]) => referencedTypes.has(k)));
    for (const t of [...allowedMap.values()].sort((a, b) => a.name.localeCompare(b.name))) {
      if (t.kind === "union") {
        lines.push(`export type ${t.name} = ${unionType(t.unionValues)}`);
      } else if (t.kind === "alias") {
        lines.push(`export type ${t.name} = ${sanitizeLuauType(t.target, allowedMap)}`);
      } else if (t.kind === "table") {
        const fieldLines = [...t.fields.entries()].map(
          ([k, v]) => `\t${k}: ${sanitizeLuauType(v, allowedMap)},`
        );
        if (fieldLines.length) {
          lines.push(`export type ${t.name} = {`, ...fieldLines, "}");
        } else {
          lines.push(`export type ${t.name} = { [any]: any }`);
        }
      }
    }
    lines.push("");
  }

  const tagNames = [...idx.tags.keys()].sort();
  lines.push(`export type TagName = ${unionType(tagNames)}`);

  const serverUnits = [];
  const clientUnits = [];
  const sharedUnits = [];
  for (const unit of idx.fliteUnits.values()) {
    if (unit.role === "server") serverUnits.push(unit);
    else if (unit.role === "client") clientUnits.push(unit);
    else if (unit.role === "shared") sharedUnits.push(unit);
  }
  serverUnits.sort((a, b) => a.name.localeCompare(b.name));
  clientUnits.sort((a, b) => a.name.localeCompare(b.name));
  sharedUnits.sort((a, b) => a.name.localeCompare(b.name));

  if (serverUnits.length || clientUnits.length || sharedUnits.length) {
    lines.push(`export type FliteServerName = ${unionType(serverUnits.map((u) => u.name))}`);
    lines.push(`export type FliteClientName = ${unionType(clientUnits.map((u) => u.name))}`);
    lines.push(`export type FliteSharedName = ${unionType(sharedUnits.map((u) => u.name))}`);
  }

  const allEntityNames = [];
  for (const [kind, map] of idx.entitiesByKind.entries()) {
    const names = [...map.keys()].sort();
    allEntityNames.push(...names);
    lines.push(`export type ${pascal(kind)}Name = ${unionType(names)}`);
  }
  if (allEntityNames.length) {
    lines.push(`export type AnyEntityName = ${unionType([...new Set(allEntityNames)].sort())}`);
  }

  // Per-unit proxy & unit types
  if (serverUnits.length || clientUnits.length || sharedUnits.length) {
    lines.push("");
    for (const u of serverUnits) {
      const id = safeIdent(u.name);
      const proxyType = `${id}ServerProxy`;
      const proxyMembers = [];
      for (const st of u.states) proxyMembers.push(`\t${st.name}: ReactiveState<${st.valueType || "any"}>,`);
      for (const sig of u.signals) proxyMembers.push(`\t${sig.name}: ClientSignal,`);
      for (const m of u.methods.filter((x) => x.exposed)) {
        proxyMembers.push(`\t${m.name}: ${formatLuauMethodSig(proxyType, m, false, true, idx.exportedTypes, referencedTypes)},`);
      }
      lines.push(
        proxyMembers.length ? `export type ${proxyType} = {\n${proxyMembers.join("\n")}\n}` : `export type ${proxyType} = {}`
      );

      const unitType = `${id}ServerUnit`;
      const unitMembers = [];
      for (const st of u.states) {
        const vt = st.valueType || "any";
        const fliteStateType =
          st.kind === "GlobalValue" ? `Flite.GlobalValueState<${vt}>` : `Flite.${st.kind}<${vt}>`;
        unitMembers.push(`\t${st.name}: ${hasFliteLib ? fliteStateType : "any"},`);
      }
      for (const sig of u.signals) {
        unitMembers.push(`\t${sig.name}: ${hasFliteLib ? "Flite.Signal" : "any"},`);
      }
      for (const m of u.methods) {
        unitMembers.push(`\t${m.name}: ${formatLuauMethodSig(unitType, m, true, false, idx.exportedTypes, referencedTypes)},`);
      }
      lines.push(
        unitMembers.length ? `export type ${unitType} = {\n${unitMembers.join("\n")}\n}` : `export type ${unitType} = {}`
      );
    }

    for (const u of clientUnits) {
      const id = safeIdent(u.name);
      const unitType = `${id}ClientUnit`;
      const members = u.methods.map(
        (m) => `\t${m.name}: ${formatLuauMethodSig(unitType, m, false, false, idx.exportedTypes, referencedTypes)},`
      );
      lines.push(
        members.length ? `export type ${unitType} = {\n${members.join("\n")}\n}` : `export type ${unitType} = {}`
      );
    }

    for (const u of sharedUnits) {
      const id = safeIdent(u.name);
      const proxyType = `${id}SharedProxy`;
      const members = u.methods.map(
        (m) => `\t${m.name}: ${formatLuauMethodSig(proxyType, m, false, true, idx.exportedTypes, referencedTypes)},`
      );
      lines.push(
        members.length ? `export type ${proxyType} = {\n${members.join("\n")}\n}` : `export type ${proxyType} = {}`
      );
    }

    // Overloaded context types: FliteTypes.Client, FliteTypes.Server, FliteTypes.Shared
    const clientUseServer = serverUnits
      .map((u) => `((self: any, serverName: "${u.name}") -> ${safeIdent(u.name)}ServerProxy)`)
      .join(" & ");
    const serverUseServer = serverUnits
      .map((u) => `((self: any, serverName: "${u.name}") -> ${safeIdent(u.name)}ServerUnit)`)
      .join(" & ");
    const clientUseClient = clientUnits
      .map((u) => `((self: any, clientName: "${u.name}") -> ${safeIdent(u.name)}ClientUnit)`)
      .join(" & ");
    const anyUseShared = sharedUnits
      .map((u) => `((self: any, sharedName: "${u.name}") -> ${safeIdent(u.name)}SharedProxy)`)
      .join(" & ");
    const clientUseState = serverUnits
      .flatMap((u) => {
        const targetType = `"${u.name}" | ${safeIdent(u.name)}ServerProxy`;
        return u.states.map((s) => {
          const vt = s.valueType || "any";
          return `((self: any, target: ${targetType}, field: "${s.name}", callback: ((newValue: ${vt}, oldValue: ${vt}) -> ())?) -> ReactiveState<${vt}>)`;
        });
      })
      .join(" & ");

    const clientExtra = [];
    if (clientUseServer) clientExtra.push(`\tuseServer: ${clientUseServer},`);
    if (clientUseClient) clientExtra.push(`\tuseClient: ${clientUseClient},`);
    if (anyUseShared) clientExtra.push(`\tuseShared: ${anyUseShared},`);
    if (clientUseState) clientExtra.push(`\tuseState: ${clientUseState},`);

    const serverExtra = [];
    if (serverUseServer) serverExtra.push(`\tuseServer: ${serverUseServer},`);
    if (anyUseShared) serverExtra.push(`\tuseShared: ${anyUseShared},`);

    const sharedExtra = [];
    if (anyUseShared) sharedExtra.push(`\tuseShared: ${anyUseShared},`);

    const baseClient = hasFliteLib ? " & Flite.ClientBase" : "";
    const baseServer = hasFliteLib ? " & Flite.ServerBase" : "";
    const baseShared = hasFliteLib ? " & Flite.SharedBase" : "";

    lines.push("");
    lines.push(
      clientExtra.length
        ? `export type Client = {\n${clientExtra.join("\n")}\n}${baseClient}`
        : `export type Client = ${hasFliteLib ? "Flite.Client" : "any"}`
    );
    lines.push(
      serverExtra.length
        ? `export type Server = {\n${serverExtra.join("\n")}\n}${baseServer}`
        : `export type Server = ${hasFliteLib ? "Flite.Server" : "any"}`
    );
    lines.push(
      sharedExtra.length
        ? `export type Shared = {\n${sharedExtra.join("\n")}\n}${baseShared}`
        : `export type Shared = ${hasFliteLib ? "Flite.Shared" : "any"}`
    );
  }

  lines.push("", "return {}", "");

  const nextContent = lines.join("\n");
  let changed = true;
  if (fs.existsSync(outFull)) {
    try {
      if (fs.readFileSync(outFull, "utf8") === nextContent) changed = false;
    } catch {}
  }
  if (changed) {
    fs.mkdirSync(path.dirname(outFull), { recursive: true });
    fs.writeFileSync(outFull, nextContent, "utf8");
  }
  return { outRel, outFull, idx, changed };
}
