#!/bin/bash
# UI helper: engine/u.sh click 1005 290   |   engine/u.sh shot name
UI='C:\Users\sebas\Projects\filmwerk\engine\ui.ps1'
args=()
for a in "$@"; do args+=("$a"); done
powershell -NoProfile -ExecutionPolicy Bypass -File "$UI" "${args[@]}"
