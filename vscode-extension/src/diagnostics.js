const vscode = require("vscode");

function stripLineComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble && line[i - 1] !== "\\") inSingle = !inSingle;
    else if (ch === '"' && !inSingle && line[i - 1] !== "\\") inDouble = !inDouble;
    else if (!inSingle && !inDouble && ch === "-" && line[i + 1] === "-") {
      return line.slice(0, i);
    }
  }
  return line;
}

function analyzeDocument(document) {
  const fsPath = document.uri.fsPath;
  if (!fsPath.endsWith(".luau") && !fsPath.endsWith(".lua")) return [];
  // Skip bundled library internals and generated types
  if (/[\\/](UI|Net|Sync|Tween|FliteTypes)\.luau$/i.test(fsPath)) return [];

  const isClient = /\.client\.luau?$/i.test(fsPath);
  const diagnostics = [];
  const text = document.getText();
  const lines = text.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const code = stripLineComment(lines[i]);
    if (!code.trim()) continue;

    // 1. Client -> ServerScriptService / ServerStorage boundary error
    if (isClient) {
      const m = code.match(/\b(ServerScriptService|ServerStorage)\b/);
      if (m) {
        const start = m.index;
        const range = new vscode.Range(i, start, i, start + m[0].length);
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

    // 2. Unvalidated Net.fn() (empty parens or string-only arg with no validate guard)
    const netFnRe = /\bNet\.fn\s*\(\s*(?:["'][^"']*["'])?\s*\)/g;
    let mNet;
    while ((mNet = netFnRe.exec(code)) !== null) {
      const range = new vscode.Range(i, mNet.index, i, mNet.index + mNet[0].length);
      const d = new vscode.Diagnostic(
        range,
        "Net.fn() has no validate guard — pass { validate = function(...) ... end } to block exploit arguments.",
        vscode.DiagnosticSeverity.Warning
      );
      d.code = "flite/unvalidated-net-fn";
      d.source = "Flite";
      diagnostics.push(d);
    }

    // 3. Legacy wait() / spawn() instead of task.wait() / task.spawn()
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

    // 4. DataStore :SetAsync() instead of atomic :UpdateAsync()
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
  }

  return diagnostics;
}

function registerDiagnostics() {
  const collection = vscode.languages.createDiagnosticCollection("flite");

  const run = (doc) => {
    if (!doc) return;
    if (!vscode.workspace.getConfiguration("flite").get("diagnostics", true)) {
      collection.delete(doc.uri);
      return;
    }
    collection.set(doc.uri, analyzeDocument(doc));
  };

  for (const doc of vscode.workspace.textDocuments) run(doc);

  const openSub = vscode.workspace.onDidOpenTextDocument(run);
  const changeSub = vscode.workspace.onDidChangeTextDocument((e) => run(e.document));
  const saveSub = vscode.workspace.onDidSaveTextDocument(run);
  const closeSub = vscode.workspace.onDidCloseTextDocument((doc) => collection.delete(doc.uri));
  const cfgSub = vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration("flite.diagnostics")) {
      for (const doc of vscode.workspace.textDocuments) run(doc);
    }
  });

  return [collection, openSub, changeSub, saveSub, closeSub, cfgSub];
}

module.exports = { registerDiagnostics, analyzeDocument };
