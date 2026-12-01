use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::RwLock;

use libregene_core::project::ProjectManager;

static MEMORY_PROJECT_ID_COUNTER: AtomicU64 = AtomicU64::new(0);

pub(crate) fn new_memory_project_id(prefix: &str) -> String {
    let millis = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let sequence = MEMORY_PROJECT_ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}-{millis}-{sequence}")
}

// ---------------------------------------------------------------------------
// Path validation for filesystem-touching commands
// ---------------------------------------------------------------------------

/// Reject path-traversal and require a sequence-file extension.
/// Returns Ok(normalized lowercase extension without dot) if acceptable.
///
/// We don't lock paths to a fixed directory (users open/save anywhere), but we
/// do refuse parent-directory traversal components and require a known
/// sequence/export extension so a raw path string from an untrusted caller
/// (e.g. the MCP bridge) can't read/write arbitrary files.
pub(crate) fn validate_user_path(path: &str, allowed_exts: &[&str]) -> Result<String, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("path is empty".to_string());
    }
    // Reject any `..` component (works for both separators and mixed forms
    // after we normalize). canonicalize() would also resolve symlinks, but
    // the file may not exist yet (save target), so we inspect components.
    let p = std::path::Path::new(trimmed);
    for comp in p.components() {
        use std::path::Component;
        match comp {
            Component::ParentDir => {
                return Err("parent-directory traversal (..) is not allowed".to_string())
            }
            Component::RootDir
            | Component::Prefix(_)
            | Component::Normal(_)
            | Component::CurDir => {}
        }
    }
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if !allowed_exts.iter().any(|a| *a == ext) {
        return Err(format!(
            "file extension '.{}' is not allowed (allowed: {})",
            ext,
            allowed_exts.join(", ")
        ));
    }
    Ok(ext)
}

pub(crate) fn normalize_project_path(path: &str) -> Result<String, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("path is empty".to_string());
    }
    let input = std::path::PathBuf::from(trimmed);
    let absolute = if input.is_absolute() {
        input
    } else {
        std::env::current_dir()
            .map_err(|e| e.to_string())?
            .join(input)
    };
    let normalized = if absolute.exists() {
        std::fs::canonicalize(&absolute).map_err(|e| e.to_string())?
    } else {
        let parent = absolute
            .parent()
            .ok_or_else(|| "save path has no parent directory".to_string())?;
        let name = absolute
            .file_name()
            .ok_or_else(|| "save path has no file name".to_string())?;
        std::fs::canonicalize(parent)
            .map_err(|e| format!("cannot resolve save directory {}: {}", parent.display(), e))?
            .join(name)
    };
    Ok(normalized.to_string_lossy().into_owned())
}

pub(crate) const SEQ_EXTS: &[&str] = &[
    "gbk", "gb", "genbank", "gbf", "gbff", "dna", "rna", "prot", "gpt", "gp", "gpe", "gpff",
    "fasta", "fa", "fna", "fas", "ffn", "fsa", "faa", "frn", "ab1", "seq",
];
pub(crate) const TEXT_EXPORT_EXTS: &[&str] = &["txt", "csv", "json"];
/// Output extensions accepted by save paths that write a whole project
/// (.gbk/.gb/.genbank → DNA/RNA GenBank, .gpt → protein GenBank,
/// .fa/.fasta → MSA aligned FASTA).
pub(crate) const CODON_OUTPUT_EXTS: &[&str] = &["gbk", "gb", "genbank", "gpt", "fa", "fasta"];
/// Output extensions accepted by MCP `convert_sequence`'s `output_path`:
/// the GenBank set above plus bare-sequence text (.fa/.fasta/.txt).
pub(crate) const CONVERT_OUTPUT_EXTS: &[&str] =
    &["gbk", "gb", "genbank", "gpt", "fa", "fasta", "txt"];

// ---------------------------------------------------------------------------
// Application state
// ---------------------------------------------------------------------------

/// Edit-lock metadata for a project addressed by an MCP agent. The historical
/// type name refers to a lock registry, not a separate kind of sidebar tab.
#[derive(Clone)]
pub struct AgentTabMeta {
    pub locked: bool,
}

/// MCP project edit locks, keyed by project id.
pub type AgentTabs = Arc<RwLock<HashMap<String, AgentTabMeta>>>;

pub struct AppState {
    pub pm: Arc<RwLock<ProjectManager>>,
    /// MCP-controlled project edit locks, keyed by project id. Never take this
    /// lock while holding `pm`.
    pub agent_tabs: AgentTabs,
    /// Agent-only MCP sequence workspace (in-memory): a fragment is removed
    /// when its source project closes, closing the main window removes them
    /// all, and nothing survives process exit. Never hold this lock together
    /// with `pm`.
    pub workspace: crate::mcp::Workspace,
    /// Session-only edit history. Lock order: `pm` before this lock;
    /// never take `pm` while holding it.
    pub session_edit_log: crate::session_log::SessionEditLog,
    /// Paths handed to us by the OS (Open With / double-click / second
    /// instance) that the frontend hasn't consumed yet. The frontend drains
    /// this via `take_pending_opens` on mount so cold-start events that
    /// arrive before the webview is ready are not lost.
    pub pending_opens: Arc<std::sync::Mutex<Vec<String>>>,
    /// The disabled status line at the top of the tray menu, kept so
    /// `set_mcp_config` can refresh its text when the MCP config changes.
    pub tray_status: Arc<std::sync::Mutex<Option<tauri::menu::MenuItem<tauri::Wry>>>>,
}

/// Filter OS-supplied open targets (argv / Opened events) to existing files
/// with a supported sequence extension.
pub(crate) fn collect_open_targets<I: IntoIterator<Item = String>>(args: I) -> Vec<String> {
    args.into_iter()
        .filter(|a| !a.starts_with('-'))
        .filter(|a| {
            let p = std::path::Path::new(a);
            p.is_file()
                && p.extension()
                    .and_then(|e| e.to_str())
                    .map(|e| SEQ_EXTS.contains(&e.to_ascii_lowercase().as_str()))
                    .unwrap_or(false)
        })
        .collect()
}

/// Queue OS-opened paths for the frontend and notify it, then focus the main
/// window. The frontend opens each path through the normal `open_file` path.
pub(crate) fn queue_open_targets(app: &AppHandle, paths: Vec<String>) {
    if paths.is_empty() {
        return;
    }
    let state = app.state::<AppState>();
    if let Ok(mut pending) = state.pending_opens.lock() {
        for p in &paths {
            if !pending.contains(p) {
                pending.push(p.clone());
            }
        }
    }
    for p in paths {
        let _ = app.emit("file-opened", p);
    }
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

#[cfg(test)]
mod memory_project_id_tests {
    use super::*;

    #[test]
    fn ids_are_unique_even_when_created_in_the_same_millisecond() {
        let ids: std::collections::HashSet<String> = (0..1000)
            .map(|_| new_memory_project_id("untitled"))
            .collect();
        assert_eq!(ids.len(), 1000);
        assert!(ids.iter().all(|id| id.starts_with("untitled-")));
    }
}
