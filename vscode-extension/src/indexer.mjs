// Project indexer & typed Luau registry codegen (zero external dependencies)
import fs from "node:fs";
import path from "node:path";

function toPosix(p) {
  return p.split(path.sep).join("/");
}

function walkLuau(dir, root) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules" || entry.name === ".rbxcraft-backup") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkLuau(full, root));
    else if (entry.name.endsWith(".luau") || entry.name.endsWith(".lua")) {
      out.push({ full, rel: toPosix(path.relative(root, full)) });
    }
  }
  return out;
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

function extractBalancedBlock(text, openBraceIdx) {
  let depth = 0;
  for (let i = openBraceIdx; i < text.length; i++) {
    const ch = text[i];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return text.slice(openBraceIdx, i + 1);
    }
  }
  return "";
}

export function indexProject(root, arch) {
  const files = walkLuau(path.join(root, "src"), root);
  const cssClasses = new Map(); // className -> { className, rel, full, line, body }
  const stores = new Map(); // storeName -> { name, rel, full, line }
  const tags = new Map(); // tagName -> { name, rel, full, line }
  const fliteUnits = new Map(); // unitName -> { name, role, rel, full, line, states, signals, methods }
  const entitiesByKind = new Map(); // kind -> Map<name, { kind, name, rel, full, target }>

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

  // 2. Scan Luau files for UI.css rules, Sync.playerStore, CollectionService tags, and Flite units
  const cssRuleRe = /\[\s*["']\.([A-Za-z0-9_-]+)["']\s*\]\s*=\s*\{/g;
  const storeRe = /Sync\.playerStore\s*\(\s*["']([^"']+)["']/g;
  const tagRe = /(?:GetTagged|AddTag|HasTag|GetInstanceAddedSignal)\s*\(\s*(?:[^,"')]+,\s*)?["']([^"']+)["']/g;
  const fliteUnitRe = /\bFlite\.(server|client|shared)\s*\(\s*["']([^"']+)["']/g;
  const fliteStateRe = /:use(MapState|ValueState|ChannelState|ComputedState|GlobalValue)\s*\(\s*(?:["']([^"']+)["']|\{([\s\S]*?)\})/g;
  const fliteSignalRe = /:use(Signal|UnreliableSignal|GlobalSignal)\s*\(\s*["']([^"']+)["']/g;
  const fliteExposeRe = /:expose\s*\(\s*(?:["']([^"']+)["']|\{([^}]*)\})(\s*,\s*\{)?/g;

  for (const file of files) {
    if (file.rel.endsWith("CraftTypes.luau")) continue;
    let text = "";
    try {
      text = fs.readFileSync(file.full, "utf8");
    } catch {
      continue;
    }

    let m;
    while ((m = cssRuleRe.exec(text)) !== null) {
      const className = m[1];
      const braceIdx = text.indexOf("{", m.index);
      const body = braceIdx >= 0 ? extractBalancedBlock(text, braceIdx) : "{}";
      cssClasses.set(className, {
        className,
        rel: file.rel,
        full: file.full,
        line: lineOfIndex(text, m.index),
        body,
      });
    }

    while ((m = storeRe.exec(text)) !== null) {
      stores.set(m[1], { name: m[1], rel: file.rel, full: file.full, line: lineOfIndex(text, m.index) });
    }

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
      const methods = [];

      fliteStateRe.lastIndex = 0;
      let sm;
      while ((sm = fliteStateRe.exec(body)) !== null) {
        const kind = sm[1];
        const absLine = lineOfIndex(text, unit.index + sm.index);
        if (sm[2]) {
          states.push({ name: sm[2], kind, line: absLine });
        } else if (sm[3]) {
          const keyRe = /\b([A-Za-z_][A-Za-z0-9_]*)\s*=/g;
          let km;
          while ((km = keyRe.exec(sm[3])) !== null) {
            states.push({ name: km[1], kind, line: absLine });
          }
        }
      }

      fliteSignalRe.lastIndex = 0;
      let sigm;
      while ((sigm = fliteSignalRe.exec(body)) !== null) {
        signals.push({ name: sigm[2], kind: sigm[1], line: lineOfIndex(text, unit.index + sigm.index) });
      }

      fliteExposeRe.lastIndex = 0;
      let em;
      while ((em = fliteExposeRe.exec(body)) !== null) {
        const absLine = lineOfIndex(text, unit.index + em.index);
        let args = [];
        if (em[3]) {
          const braceIdx = em.index + em[0].lastIndexOf("{");
          const cfgBlock = extractBalancedBlock(body, braceIdx);
          const argsMatch = cfgBlock.match(/\bargs\s*=\s*\{([^}]*)\}/);
          if (argsMatch) {
            const argStrRe = /["']([^"']+)["']/g;
            let am;
            while ((am = argStrRe.exec(argsMatch[1])) !== null) args.push(am[1]);
          }
        }
        if (em[1]) {
          methods.push({ name: em[1], args, line: absLine });
        } else if (em[2]) {
          const listRe = /["']([^"']+)["']/g;
          let lm;
          while ((lm = listRe.exec(em[2])) !== null) {
            methods.push({ name: lm[1], args, line: absLine });
          }
        }
      }

      fliteUnits.set(`${unit.role}:${unit.name}`, {
        name: unit.name,
        role: unit.role,
        rel: file.rel,
        full: file.full,
        line: unit.line,
        states,
        signals,
        methods,
      });
    }
  }

  return { cssClasses, stores, tags, fliteUnits, entitiesByKind };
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

export function generateCraftTypes(root, arch) {
  const idx = indexProject(root, arch);
  const lines = [
    "--!strict",
    "-- AUTO-GENERATED by RbxCraft — do not edit manually.",
    "-- Regenerated automatically on sync / make / file save.",
    "",
  ];

  const cssNames = [...idx.cssClasses.keys()].sort();
  const storeNames = [...idx.stores.keys()].sort();
  const tagNames = [...idx.tags.keys()].sort();

  lines.push(`export type CssClass = ${unionType(cssNames)}`);
  lines.push(`export type StoreName = ${unionType(storeNames)}`);
  lines.push(`export type TagName = ${unionType(tagNames)}`);

  const fliteServer = [];
  const fliteClient = [];
  const fliteShared = [];
  for (const unit of idx.fliteUnits.values()) {
    if (unit.role === "server") fliteServer.push(unit.name);
    else if (unit.role === "client") fliteClient.push(unit.name);
    else if (unit.role === "shared") fliteShared.push(unit.name);
  }
  if (fliteServer.length || fliteClient.length || fliteShared.length) {
    lines.push(`export type FliteServerName = ${unionType(fliteServer.sort())}`);
    lines.push(`export type FliteClientName = ${unionType(fliteClient.sort())}`);
    lines.push(`export type FliteSharedName = ${unionType(fliteShared.sort())}`);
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

  lines.push("", "return {}", "");

  const libRoute = arch?.staticRoutes?.["ReplicatedStorage.Libraries"];
  const rsRoute = arch?.staticRoutes?.ReplicatedStorage;
  const baseDir = libRoute ? libRoute : rsRoute ? `${rsRoute.replace(/\/+$/, "")}/Libraries` : "src/Libraries";
  const outRel = `${baseDir.replace(/\/+$/, "")}/CraftTypes.luau`;
  const outFull = path.join(root, outRel);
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
