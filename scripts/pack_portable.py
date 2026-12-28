import zipfile, os, sys

version = sys.argv[1] if len(sys.argv) > 1 else "1.0.0"
name = f"Higgscraft_{version}_portable"
root = os.path.join("release", name)
out = os.path.join("release", name + ".zip")
if os.path.exists(out):
    os.remove(out)
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for dp, dn, fn in os.walk(root):
        for f in fn:
            full = os.path.join(dp, f)
            rel = os.path.relpath(full, root).replace(os.sep, "/")
            z.write(full, name + "/" + rel)
print(out, os.path.getsize(out) // 1024, "KB")
