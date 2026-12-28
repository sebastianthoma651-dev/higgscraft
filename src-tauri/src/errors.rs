use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Translated {
    /// "oom" | "missing_node" | "missing_model" | "cuda" | "interrupted" | "validation" | "generic"
    pub kind: String,
    pub title: String,
    pub message: String,
    pub fix: String,
    pub raw: String,
    pub missing_node: Option<String>,
}

pub fn translate(node_type: &str, exception_type: &str, exception_message: &str, traceback: &str) -> Translated {
    let raw = format!(
        "{}{}: {}\n{}",
        if node_type.is_empty() { String::new() } else { format!("[{}] ", node_type) },
        exception_type,
        exception_message,
        traceback
    );
    let msg_l = exception_message.to_lowercase();
    let ty_l = exception_type.to_lowercase();
    let is_oom = msg_l.contains("out of memory")
        || ty_l.contains("outofmemory")
        || msg_l.contains("allocation on device")
        || msg_l.contains("cuda error: out of memory")
        || msg_l.contains("not enough memory");
    if is_oom {
        return Translated {
            kind: "oom".into(),
            title: "Nicht genug Videospeicher (VRAM)".into(),
            message: "Das Modell braucht in dieser Einstellung mehr Speicher, als die Grafikkarte gerade bereitstellen kann.".into(),
            fix: "Wähle eine kleinere Variante (z. B. GGUF Q4/Q3), eine niedrigere Auflösung (480p) oder eine kürzere Dauer. Schließe außerdem andere Programme, die die Grafikkarte belegen (Browser mit Video-Wiedergabe, Spiele).".into(),
            raw,
            missing_node: None,
        };
    }
    if msg_l.contains("cannot execute because node") || msg_l.contains("does not exist") && msg_l.contains("node") || ty_l.contains("nodeexception") && msg_l.contains("node") {
        let missing = extract_node_name(exception_message).or_else(|| {
            if node_type.is_empty() { None } else { Some(node_type.to_string()) }
        });
        return Translated {
            kind: "missing_node".into(),
            title: "Erforderlicher Knoten fehlt".into(),
            message: format!(
                "ComfyUI kennt den Knotentyp „{}“ nicht. Meist fehlt ein Custom-Node-Paket.",
                missing.clone().unwrap_or_else(|| node_type.to_string())
            ),
            fix: "Öffne „Modelle“ → beim Modell steht ein Button „Custom Nodes installieren“. Danach startet ComfyUI neu und der Auftrag kann wiederholt werden.".into(),
            raw,
            missing_node: missing,
        };
    }
    if msg_l.contains("value not in list")
        || msg_l.contains("not in list")
        || msg_l.contains("no such file or directory")
        || msg_l.contains("filenotfounderror")
        || msg_l.contains("does not exist in")
        || msg_l.contains("cannot find")
        || msg_l.contains("file not found")
    {
        return Translated {
            kind: "missing_model".into(),
            title: "Eine Modelldatei fehlt".into(),
            message: format!("ComfyUI konnte eine benötigte Datei nicht finden: {}", first_line(exception_message, 240)),
            fix: "Öffne „Modelle“. Die Modellkarte zeigt genau an, welche Datei fehlt – lade sie mit einem Klick herunter und starte den Auftrag erneut.".into(),
            raw,
            missing_node: None,
        };
    }
    if msg_l.contains("cuda") || msg_l.contains("cudnn") || msg_l.contains("gpu") && msg_l.contains("error") {
        return Translated {
            kind: "cuda".into(),
            title: "Grafikkarten-Fehler".into(),
            message: format!("Die Grafikkarte hat einen Fehler gemeldet: {}", first_line(exception_message, 240)),
            fix: "Starte ComfyUI in den Einstellungen neu. Hilft das nicht, wähle eine kleinere Variante oder eine geringere Auflösung – manche Modelle sind sehr speicherhungrig.".into(),
            raw,
            missing_node: None,
        };
    }
    if ty_l.contains("interrupt") {
        return Translated {
            kind: "interrupted".into(),
            title: "Abgebrochen".into(),
            message: "Der Auftrag wurde abgebrochen.".into(),
            fix: String::new(),
            raw,
            missing_node: None,
        };
    }
    Translated {
        kind: "generic".into(),
        title: "Fehler bei der Generierung".into(),
        message: format!(
            "{}{}{}",
            if node_type.is_empty() { String::new() } else { format!("Knoten „{}“: ", node_type) },
            if exception_type.is_empty() { String::new() } else { format!("{} – ", exception_type) },
            first_line(exception_message, 300)
        ),
        fix: "Prüfe deine Eingaben (Prompt, Bild, Einstellungen) und versuche es erneut. Das vollständige Protokoll findest du eine Klick entfernt unter „Protokoll anzeigen“.".into(),
        raw,
        missing_node: None,
    }
}

fn first_line(s: &str, max: usize) -> String {
    let line = s.lines().next().unwrap_or("").trim().to_string();
    if line.chars().count() > max {
        line.chars().take(max).collect::<String>() + " …"
    } else {
        line
    }
}

fn extract_node_name(msg: &str) -> Option<String> {
    // "Cannot execute because node Foo does not exist."
    let re = regex::Regex::new(r"node ([A-Za-z0-9_\-\.]+) does not exist").ok()?;
    re.captures(msg).map(|c| c[1].to_string())
}

/// Translates a HTTP 400 validation response body of POST /api/prompt.
pub fn translate_validation(body: &Value, workflow: &Value, obj_info: Option<&Value>) -> Translated {
    let raw = serde_json::to_string_pretty(body).unwrap_or_default();
    if let Some(node_errors) = body.get("node_errors").and_then(|x| x.as_object()) {
        for (nid, ne) in node_errors {
            let ct = ne.get("class_type").and_then(|x| x.as_str()).unwrap_or("");
            if let Some(arr) = ne.get("errors").and_then(|x| x.as_array()) {
                for e in arr {
                    let etype = e.get("type").and_then(|x| x.as_str()).unwrap_or("");
                    let message = e.get("message").and_then(|x| x.as_str()).unwrap_or("");
                    let details = e.get("details").and_then(|x| x.as_str()).unwrap_or("");
                    if etype == "value_not_in_list" {
                        // File not installed: "<input_name>: '<value>' not in [...]" or a bare message
                        let file_hint = e.pointer("/extra_info/received_value").and_then(|x| x.as_str()).map(|s| s.to_string())
                            .or_else(|| details.split(':').next().map(|s| s.trim().to_string()).filter(|s| !s.is_empty() && !s.contains(':')));
                        let missing_input = e.pointer("/extra_info/input_name").and_then(|x| x.as_str()).unwrap_or("");
                        return Translated {
                            kind: "missing_model".into(),
                            title: "Eine Modelldatei fehlt".into(),
                            message: format!(
                                "Knoten „{}“ braucht die Datei {}, die ComfyUI nicht finden kann.",
                                ct,
                                file_hint.clone().map(|f| format!("„{}“", f)).unwrap_or_else(|| format!("(Eingabe {})", missing_input))
                            ),
                            fix: "Öffne „Modelle“: Dort steht bei der passenden Variante, welche Datei fehlt – lade sie herunter und starte den Auftrag erneut.".into(),
                            raw,
                            missing_node: None,
                        };
                    }
                    if etype == "required_input_missing" || etype == "value_not_in_list" {
                        return Translated {
                            kind: "validation".into(),
                            title: "Eingabe passt nicht zum Workflow".into(),
                            message: format!("Knoten „{}“: {}", ct, message),
                            fix: "Setze die Einstellung zurück oder wähle eine andere Option.".into(),
                            raw,
                            missing_node: None,
                        };
                    }
                    return Translated {
                        kind: "validation".into(),
                        title: "Eingabe passt nicht zum Workflow".into(),
                        message: format!("Knoten „{}“ ({}): {}", ct, details, message),
                        fix: "Prüfe die Einstellungen (Auflösung, Dauer, Prompt) und versuche es erneut.".into(),
                        raw,
                        missing_node: None,
                    };
                }
            }
            // node not installed at all
            let _ = (nid, workflow, obj_info);
            if obj_info.map(|o| o.get(ct).is_none()).unwrap_or(false) {
                return Translated {
                    kind: "missing_node".into(),
                    title: "Erforderlicher Knoten fehlt".into(),
                    message: format!("ComfyUI kennt den Knotentyp „{}“ nicht.", ct),
                    fix: "Installiere das passende Custom-Node-Paket über die Schaltfläche „Custom Nodes installieren“ auf der Modellseite.".into(),
                    raw,
                    missing_node: Some(ct.to_string()),
                };
            }
        }
    }
    let msg = body.pointer("/error/message").and_then(|x| x.as_str()).unwrap_or("Ungültige Anfrage").to_string();
    Translated {
        kind: "validation".into(),
        title: "ComfyUI hat den Auftrag abgelehnt".into(),
        message: msg,
        fix: "Prüfe deine Einstellungen und versuche es erneut.".into(),
        raw,
        missing_node: None,
    }
}
