/* Lists German-looking UI text that is not wrapped in T(). Usage: node scripts/i18n_scan.cjs */
const fs = require("fs");
const path = require("path");
const ts = require(path.join(__dirname, "..", "node_modules", "typescript"));
const SRC = path.join(__dirname, "..", "src");
const ger = /[äöüßÄÖÜ]|\b(der|die|das|und|nicht|bitte|wird|werden|konnte|kein|keine|für|mit|von|ist|sind|ein|eine|einen|dem|den|des|oder|auf|aus|bei|nach|über|zum|zur|noch|schon|nur|auch|wie|als|wenn|dann|jetzt|hier|alle|mehr|dies|diese|dieser|dein|deine|deinen|wähle|erstellen|laden|Datei|Dateien|Modell|Modelle|Bild|Bilder|Video|Videos|Ordner|Fehler|Warteschlange|Einstellungen|Referenz)\b/;
const files = [
  "App.tsx", "ui.tsx", "presets.tsx", "video.tsx", "ModelPicker.tsx", "recipe.ts",
  ...fs.readdirSync(path.join(SRC, "screens")).filter((f) => f.endsWith(".tsx")).map((f) => "screens/" + f),
];
for (const rel of files) {
  const file = path.join(SRC, rel);
  const src = fs.readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, rel.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const inT = (n) => {
    let p = n.parent;
    while (p) {
      if (ts.isCallExpression(p) && ts.isIdentifier(p.expression) && p.expression.text === "T") return true;
      if (ts.isFunctionLike(p) || ts.isSourceFile(p)) return false;
      p = p.parent;
    }
    return false;
  };
  const visit = (n) => {
    if (ts.isImportDeclaration(n)) return;
    let txt = null;
    if (ts.isJsxText(n)) txt = n.text;
    else if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) txt = n.text;
    if (txt && ger.test(txt) && !inT(n) && txt.trim().length > 1 && !/^[a-z0-9_\-./:%]+$/.test(txt.trim())) {
      const { line } = sf.getLineAndCharacterOfPosition(n.getStart(sf));
      console.log(`${rel}:${line + 1}  ${JSON.stringify(txt.trim().slice(0, 120))}`);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
}
