import json, os, sys
base = r"C:\Users\sebas\AppData\Local\Comfy-Desktop\ComfyUI-Installs\ComfyUI (1)\ComfyUI\.venv\Lib\site-packages\comfyui_workflow_templates_json\templates"
name = sys.argv[1]
d = json.load(open(os.path.join(base, name), encoding="utf-8"))
def show_graph(nodes, links, title):
    print("=" * 20, title)
    L = {}
    for l in links:
        if isinstance(l, dict): L[l["id"]] = (l["origin_id"], l["origin_slot"], l["target_id"], l["target_slot"], l.get("type"))
        else: L[l[0]] = (l[1], l[2], l[3], l[4], l[5])
    for nd in nodes:
        wv = nd.get("widgets_values")
        print(f"#{nd['id']} [{nd['type']}] mode={nd.get('mode',0)} title={nd.get('title','')!r}")
        if wv is not None: print("    wv:", json.dumps(wv, ensure_ascii=False)[:300])
        for i in nd.get("inputs") or []:
            lk = i.get("link")
            if lk is not None and lk in L:
                o = L[lk]
                print(f"    in  {i['name']} <- #{o[0]}.{o[1]} ({o[4]})")
            elif i.get("widget") and lk is None and i.get("name") not in ("", None):
                pass
        for idx, o in enumerate(nd.get("outputs") or []):
            print(f"    out {idx}:{o.get('name')} -> {o.get('links')}")
show_graph(d["nodes"], d["links"], "TOP")
for k, v in (d.get("extra") or {}).items(): print("extra.", k, str(v)[:200])
for sg in d.get("definitions", {}).get("subgraphs", []):
    print("#### SUBGRAPH inputs:", [(i.get("name"), i.get("type"), i.get("linkIds")) for i in sg.get("inputs", [])])
    print("#### SUBGRAPH outputs:", [(i.get("name"), i.get("type"), i.get("linkIds")) for i in sg.get("outputs", [])])
    show_graph(sg["nodes"], sg["links"], sg.get("name", "sg"))
