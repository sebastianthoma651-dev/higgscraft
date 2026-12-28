/* One-off codemod: wraps German UI strings in T(...). Usage: node scripts/i18n_codemod.js */
const fs = require("fs");
const path = require("path");
const ts = require(path.join(__dirname, "..", "node_modules", "typescript"));
const EN = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "src", "i18n_en.json"), "utf8"));
const UI = EN.ui;
const dec = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, " ");
const SRC = path.join(__dirname, "..", "src");
const files = [
  "App.tsx", "ui.tsx", "presets.tsx", "video.tsx", "ModelPicker.tsx", "recipe.ts",
  ...fs.readdirSync(path.join(SRC, "screens")).filter((f) => f.endsWith(".tsx")).map((f) => "screens/" + f),
];
let total = 0;
for (const rel of files) {
  const file = path.join(SRC, rel);
  const src = fs.readFileSync(file, "utf8");
  const kind = rel.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, kind);
  const edits = [];
  const skipped = [];
  const add = (start, end, text) => edits.push({ start, end, text });
  const isTopLevel = (n) => {
    let p = n.parent;
    while (p) {
      if (ts.isBlock(p) || ts.isFunctionLike(p) || ts.isSourceFile(p)) return ts.isSourceFile(p);
      p = p.parent;
    }
    return true;
  };
  const visit = (n) => {
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) return;
    if (ts.isJsxText(n)) {
      const raw = n.text;
      const norm = dec(raw).replace(/\s+/g, " ").trim();
      if (norm && (norm in UI)) {
        // whitespace is kept by JSX on a line only when it does not contain a newline
        const lead = /^[ \t]+(?=\S)/.test(raw);
        const trail = /\S[ \t]+$/.test(raw);
        const rep = (lead ? '{" "}' : "") + "{T(" + JSON.stringify(norm) + ")}" + (trail ? '{" "}' : "");
        add(n.getStart(sf), n.getEnd(), rep);
      }
      return;
    }
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
      const v = n.text;
      if (!(v in UI) || v.trim() !== v) { ts.forEachChild(n, visit); return; }
      const p = n.parent;
      if (!p) return;
      // skip non-UI positions
      if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isImportSpecifier(p) || ts.isExportSpecifier(p)) return;
      if (ts.isBinaryExpression(p)) return; // comparisons / concatenation
      if (ts.isCaseClause(p) || ts.isPropertyAssignment(p) && p.name === n) return;
      if ((ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p) || ts.isMethodDeclaration(p) || ts.isPropertySignature(p)) && p.name === n) return;
      if (ts.isJsxAttribute(p)) return;
      if (ts.isElementAccessExpression(p) && p.argumentExpression === n) return;
      // already wrapped in T(...)
      if (ts.isCallExpression(p) && ts.isIdentifier(p.expression) && p.expression.text === "T" && p.arguments[0] === n) return;
      if (isTopLevel(n)) { skipped.push(v); return; }
      add(n.getStart(sf), n.getEnd(), "T(" + JSON.stringify(v) + ")");
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (!edits.length) { console.log(rel, "no changes"); continue; }
  edits.sort((a, b) => b.start - a.start);
  let out = src;
  for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  // add import
  if (!/from\s+["'][^"']*\/i18n["']/.test(out) && !/from\s+["']\.\/i18n["']/.test(out)) {
    const imp = rel.startsWith("screens/") ? 'import { T } from "../i18n";\n' : 'import { T } from "./i18n";\n';
    // insert after last import statement
    const re = /^import[\s\S]*?;\s*$/gm;
    let m, end = 0;
    while ((m = re.exec(out))) end = m.index + m[0].length;
    if (end) out = out.slice(0, end) + "\n" + imp + out.slice(end);
    else out = imp + out;
  }
  fs.writeFileSync(file, out);
  total += edits.length;
  console.log(rel, edits.length, "wrapped; top-level skipped:", JSON.stringify([...new Set(skipped)]));
}
console.log("total", total);
