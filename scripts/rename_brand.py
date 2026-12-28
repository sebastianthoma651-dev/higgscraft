import os, json, re

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
changed = []

def sub(path, pairs, literal=False):
    full = os.path.join(root, path)
    s = open(full, encoding="utf-8").read()
    o = s
    for a, b in pairs:
        if literal:
            s = s.replace(a, b)
        else:
            s = re.sub(a, b, s)
    if s != o:
        open(full, "w", encoding="utf-8", newline="").write(s)
        changed.append(path)

# Frontend TS/TSX: brand everywhere
for rel in ["src/App.tsx", "src/ui.tsx", "src/screens/DiscoverScreen.tsx", "src/screens/SettingsScreen.tsx"]:
    sub(rel, [("Filmwerk", "Higgscraft")], literal=True)

sub("index.html", [("Filmwerk", "Higgscraft")], literal=True)
sub("package.json", [('"name": "filmwerk"', '"name": "higgscraft"')], literal=True)

# Cargo / tauri
sub("src-tauri/Cargo.toml", [
    ('name = "filmwerk"', 'name = "higgscraft"'),
    ('name = "filmwerk_lib"', 'name = "higgscraft_lib"'),
    ('"Filmwerk –', '"Higgscraft –'),
    ('authors = ["Filmwerk"]', 'authors = ["Higgscraft"]'),
], literal=True)
sub("src-tauri/src/main.rs", [("filmwerk_lib::run()", "higgscraft_lib::run()")], literal=True)
sub("src-tauri/tauri.conf.json", [
    ('"productName": "Filmwerk"', '"productName": "Higgscraft"'),
    ('"title": "Filmwerk"', '"title": "Higgscraft"'),
], literal=True)

# Rust sources: brand + internal keys, keep keyring SERVICE
for rel in ["src-tauri/src/lib.rs", "src-tauri/src/settings.rs", "src-tauri/src/comfy.rs"]:
    sub(rel, [("Filmwerk", "Higgscraft"), ("filmwerk_", "higgscraft_")], literal=True)
sub("src-tauri/src/settings.rs", [('const SERVICE: &str = "higgscraft";', 'const SERVICE: &str = "filmwerk";')], literal=True)
sub("src-tauri/src/jobs.rs", [('"client_id": "filmwerk"', '"client_id": "higgscraft"'), ("clientId=filmwerk", "clientId=higgscraft")], literal=True)

# Recipes: output folder prefix
for f in sorted(os.listdir(os.path.join(root, "recipes"))):
    if f.endswith(".json"):
        sub("recipes/" + f, [("Filmwerk", "Higgscraft")], literal=True)

# i18n dictionary: keys and values
p = os.path.join(root, "src/i18n_en.json")
d = json.load(open(p, encoding="utf-8"))
d["ui"] = {k.replace("Filmwerk", "Higgscraft"): v.replace("Filmwerk", "Higgscraft") for k, v in d["ui"].items()}
d["backend"] = {k.replace("Filmwerk", "Higgscraft"): v.replace("Filmwerk", "Higgscraft") for k, v in d["backend"].items()}
json.dump(d, open(p, "w", encoding="utf-8"), ensure_ascii=False, indent=0)

# pack script
sub("scripts/pack_portable.py", [('name = f"Filmwerk_{version}_portable"', 'name = f"Higgscraft_{version}_portable"')], literal=True)

print("changed:", changed)
left = []
for dp, dn, fn in os.walk(root):
    dn[:] = [x for x in dn if x not in ("node_modules", "target", "dist", "release", "engine", ".git")]
    for f in fn:
        if f.endswith((".ts", ".tsx", ".rs", ".json", ".toml", ".html", ".py", ".css")):
            fp = os.path.join(dp, f)
            t = open(fp, encoding="utf-8", errors="ignore").read()
            if "Filmwerk" in t or "filmwerk_" in t:
                left.append(os.path.relpath(fp, root))
print("remaining:", left)
