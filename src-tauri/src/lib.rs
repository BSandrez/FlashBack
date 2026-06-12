use serde::{Deserialize, Serialize};
use tauri::Emitter;
use tauri_plugin_shell::process::CommandEvent;
use tauri_plugin_shell::ShellExt;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConvertJob {
    pub id: String,
    pub input_path: String,
    pub output_path: String,
    pub video_bitrate: u32,
    pub audio_bitrate: String,
    pub scale: Option<String>,
    #[serde(default = "default_codec")]
    pub codec: String,
    pub crf: Option<u32>,
}

fn default_codec() -> String {
    "flv1".to_string()
}

#[derive(Clone, Serialize)]
struct ProgressPayload {
    id: String,
    percent: f64,
    time_done: f64,
    speed: String,
}

#[derive(Clone, Serialize)]
struct DonePayload {
    id: String,
    success: bool,
    output_path: String,
    error: Option<String>,
}

fn parse_duration(line: &str) -> Option<f64> {
    let idx = line.find("Duration:")?;
    let rest = &line[idx + 9..];
    let ts = rest.trim().split(',').next()?.trim();
    hms_to_seconds(ts)
}

fn parse_time(line: &str) -> Option<f64> {
    let idx = line.find("time=")?;
    let rest = &line[idx + 5..];
    let ts = rest.trim().split_whitespace().next()?;
    hms_to_seconds(ts)
}

fn parse_speed(line: &str) -> Option<String> {
    let idx = line.find("speed=")?;
    let rest = &line[idx + 6..];
    let s = rest.trim().split_whitespace().next()?;
    Some(s.to_string())
}

fn hms_to_seconds(ts: &str) -> Option<f64> {
    let parts: Vec<&str> = ts.split(':').collect();
    if parts.len() != 3 {
        return None;
    }
    let h: f64 = parts[0].parse().ok()?;
    let m: f64 = parts[1].parse().ok()?;
    let s: f64 = parts[2].parse().ok()?;
    Some(h * 3600.0 + m * 60.0 + s)
}

/// Renvoie, parmi les chemins fournis, ceux qui existent déjà sur le disque.
#[tauri::command]
fn check_conflicts(paths: Vec<String>) -> Vec<String> {
    paths
        .into_iter()
        .filter(|p| std::path::Path::new(p).exists())
        .collect()
}

/// Donne un chemin libre en suffixant « (1) », « (2) »… si le fichier existe déjà.
#[tauri::command]
fn unique_path(path: String) -> String {
    let p = std::path::Path::new(&path);
    if !p.exists() {
        return path;
    }
    let parent = p.parent().unwrap_or_else(|| std::path::Path::new("."));
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("output");
    let ext = p.extension().and_then(|s| s.to_str());
    let mut n = 1;
    loop {
        let name = match ext {
            Some(e) => format!("{stem} ({n}).{e}"),
            None => format!("{stem} ({n})"),
        };
        let candidate = parent.join(name);
        if !candidate.exists() {
            return candidate.to_string_lossy().into_owned();
        }
        n += 1;
    }
}

/// Chemin temporaire (même dossier, même extension) pour une écriture atomique.
fn temp_output_for(final_path: &str) -> String {
    let p = std::path::Path::new(final_path);
    let parent = p.parent().unwrap_or_else(|| std::path::Path::new("."));
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("output");
    let ext = p.extension().and_then(|s| s.to_str()).unwrap_or("flv");
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    parent
        .join(format!(".{stem}.flashback-{nanos}.{ext}"))
        .to_string_lossy()
        .into_owned()
}

#[tauri::command]
async fn convert_video(app: tauri::AppHandle, job: ConvertJob) -> Result<(), String> {
    // FFmpeg écrit dans un fichier temporaire, qu'on renomme ensuite vers la
    // destination finale (écriture atomique). Cela évite d'ouvrir/écraser
    // directement un fichier existant — source d'« Operation not permitted »
    // dans les dossiers protégés (Bureau, Documents…).
    let final_path = job.output_path.clone();
    let temp_path = temp_output_for(&final_path);

    let mut args: Vec<String> = vec!["-y".into(), "-i".into(), job.input_path.clone()];

    if job.codec == "h264" {
        args.push("-c:v".into());
        args.push("libx264".into());
        args.push("-crf".into());
        args.push(job.crf.unwrap_or(23).to_string());
        args.push("-preset".into());
        args.push("fast".into());
    } else {
        args.push("-c:v".into());
        args.push("flv1".into());
        args.push("-b:v".into());
        args.push(format!("{}k", job.video_bitrate));
    }

    if let Some(scale) = &job.scale {
        if !scale.is_empty() {
            args.push("-vf".into());
            args.push(format!("scale={}", scale));
        }
    }

    args.push("-c:a".into());
    args.push("mp3".into());
    args.push("-b:a".into());
    args.push(job.audio_bitrate.clone());
    args.push("-ar".into());
    args.push("44100".into());
    args.push("-ac".into());
    args.push("2".into());
    args.push(temp_path.clone());

    let sidecar = app
        .shell()
        .sidecar("ffmpeg")
        .map_err(|e| format!("FFmpeg introuvable : {}", e))?
        .args(args);

    let (mut rx, _child) = sidecar
        .spawn()
        .map_err(|e| format!("Impossible de lancer FFmpeg : {}", e))?;

    let mut total_duration: f64 = 0.0;
    let mut last_error = String::new();

    while let Some(event) = rx.recv().await {
        match event {
            CommandEvent::Stderr(bytes) | CommandEvent::Stdout(bytes) => {
                let line = String::from_utf8_lossy(&bytes);
                if total_duration == 0.0 {
                    if let Some(d) = parse_duration(&line) {
                        total_duration = d;
                    }
                }
                if let Some(t) = parse_time(&line) {
                    let percent = if total_duration > 0.0 {
                        ((t / total_duration) * 100.0).clamp(0.0, 100.0)
                    } else {
                        0.0
                    };
                    let speed = parse_speed(&line).unwrap_or_else(|| "—".into());
                    let _ = app.emit(
                        "convert-progress",
                        ProgressPayload {
                            id: job.id.clone(),
                            percent,
                            time_done: t,
                            speed,
                        },
                    );
                }
                if line.contains("Error")
                    || line.contains("Invalid")
                    || line.contains("not found")
                    || line.contains("Permission denied")
                    || line.contains("Operation not permitted")
                    || line.contains("Could not")
                    || line.contains("Unable to")
                {
                    last_error = line.trim().to_string();
                }
            }
            CommandEvent::Terminated(payload) => {
                let ffmpeg_ok = payload.code == Some(0);
                let (success, error) = if ffmpeg_ok {
                    // Déplace le temporaire vers la destination finale (atomique).
                    match std::fs::rename(&temp_path, &final_path) {
                        Ok(_) => (true, None),
                        Err(e) => (
                            false,
                            Some(format!("Impossible d'enregistrer le fichier : {}", e)),
                        ),
                    }
                } else {
                    let _ = std::fs::remove_file(&temp_path); // nettoie le temporaire
                    (
                        false,
                        Some(if last_error.is_empty() {
                            format!("FFmpeg a échoué (code {:?})", payload.code)
                        } else {
                            last_error.clone()
                        }),
                    )
                };
                let _ = app.emit(
                    "convert-done",
                    DonePayload {
                        id: job.id.clone(),
                        success,
                        output_path: final_path.clone(),
                        error: error.clone(),
                    },
                );
                if !success {
                    return Err(error.unwrap_or_default());
                }
                break;
            }
            _ => {}
        }
    }

    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            convert_video,
            check_conflicts,
            unique_path
        ])
        .setup(|app| {
            #[cfg(debug_assertions)]
            {
                use tauri::Manager;
                let window = app.get_webview_window("main").unwrap();
                window.open_devtools();
            }
            #[cfg(not(debug_assertions))]
            let _ = app;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("erreur au lancement de l'application Tauri");
}
