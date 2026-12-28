/* Second pass: wraps JSX attribute string literals and ternary/array literals in T(...). */
const fs = require("fs");
const path = require("path");
const ts = require(path.join(__dirname, "..", "node_modules", "typescript"));
const EN = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "src", "i18n_en.json"), "utf8"));
const UI = EN.ui;
const SRC = path.join(__dirname, "..", "src");
const files = [
  "App.tsx", "ui.tsx", "presets.tsx", "video.tsx", "ModelPicker.tsx",
  ...fs.readdirSync(path.join(SRC, "screens")).filter((f) => f.endsWith(".tsx")).map((f) => "screens/" + f),
];
let total = 0;
for (const rel of files) {
  const file = path.join(SRC, rel);
  const src = fs.readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const edits = [];
  const inT = (n, limit) => {
    let p = n.parent;
    while (p && p !== limit) {
      if (ts.isCallExpression(p) && ts.isIdentifier(p.expression) && p.expression.text === "T") return true;
      p = p.parent;
    }
    return false;
  };
  const visit = (n) => {
    if (ts.isJsxAttribute(n) && n.initializer && ts.isStringLiteral(n.initializer)) {
      const v = n.initializer.text;
      if (v in UI && v.trim() === v) {
        edits.push({ start: n.initializer.getStart(sf), end: n.initializer.getEnd(), text: "{T(" + JSON.stringify(v) + ")}" });
      }
      return;
    }
    if (ts.isStringLiteral(n) && n.parent) {
      const p = n.parent;
      if ((ts.isConditionalExpression(p) && p.condition !== n) || ts.isArrayLiteralExpression(p) || (ts.isParenthesizedExpression(p) && p.parent && ts.isConditionalExpression(p.parent))) {
        const v = n.text;
        if (v in UI && v.trim() === v && !inT(n)) edits.push({ start: n.getStart(sf), end: n.getEnd(), text: "T(" + JSON.stringify(v) + ")" });
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (!edits.length) continue;
  edits.sort((a, b) => b.start - a.start);
  let out = src;
  for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  fs.writeFileSync(file, out);
  total += edits.length;
  console.log(rel, edits.length);
}
console.log("total", total);
