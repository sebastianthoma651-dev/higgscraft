import re, glob, json, io

ger = re.compile(r'[\u00e4\u00f6\u00fc\u00df\u00c4\u00d6\u00dc]|\b(der|die|das|und|nicht|bitte|wird|werden|konnte|kein|keine|f\u00fcr|mit|von|ist|sind|ein|eine|einen|dem|den|des|oder|auf|aus|bei|nach|\u00fcber|zum|zur|noch|schon|nur|auch|wie|als|wenn|dann|jetzt|hier|alle|mehr|Datei|Dateien|Modell|Modelle|Bild|Bilder|Video|Videos|Ordner|Fehler)\b')
seen = {}
for f in glob.glob('src-tauri/src/*.rs'):
    s = open(f, encoding='utf-8').read()
    for m in re.finditer(r'"((?:[^"\\]|\\.)*)"', s):
        t = m.group(1)
        if ger.search(t) and len(t) > 2 and not t.startswith('http'):
            seen.setdefault(t, []).append(f.split('\\')[-1].split('/')[-1])
print('unique', len(seen))
out = [[t, v[0]] for t, v in seen.items()]
json.dump(out, open('engine/i18n_rust.json', 'w', encoding='utf-8'), ensure_ascii=False, indent=0)
for t, v in out[:25]:
    print(' ', v, '|', t[:110])
