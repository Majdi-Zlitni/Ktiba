#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod files;
mod store;
mod assets;

use rusqlite::Connection;
use std::sync::{Arc, Mutex};
use store::{Document, Store};
#[cfg(any(not(feature = "isolated-ui-test"), feature = "single-instance-ui-test"))]
use tauri::Emitter;
use tauri::{Manager, State};

struct AppStore(Mutex<Store>);
struct AssetRoot(std::path::PathBuf);
struct OpenRequests(Arc<Mutex<Vec<std::path::PathBuf>>>);

fn file_arguments(args: impl IntoIterator<Item = String>, cwd: &std::path::Path) -> Vec<std::path::PathBuf> {
    args.into_iter().skip(1).filter(|arg| !arg.starts_with('-')).map(|arg| {
        let path = std::path::PathBuf::from(arg);
        if path.is_absolute() { path } else { cwd.join(path) }
    }).collect()
}

#[tauri::command]
fn take_open_requests(requests: State<'_, OpenRequests>) -> Result<Vec<Result<files::OpenedFile, String>>, String> {
    let paths = std::mem::take(&mut *requests.0.lock().map_err(|e| e.to_string())?);
    Ok(paths.iter().map(|path| files::open(path).map_err(|e| format!("{}: {e}", path.display()))).collect())
}

#[tauri::command]
fn load_document(store: State<'_, AppStore>) -> Result<Document, String> {
    store
        .0
        .lock()
        .map_err(|e| e.to_string())?
        .load()
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn save_document(
    content: String,
    revision: i64,
    store: State<'_, AppStore>,
) -> Result<i64, String> {
    store.0.lock().map_err(|e| e.to_string())?
        .save(&content, revision)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "The recovery document changed in another window. Copy your text before closing; it has not been saved.".into())
}

#[tauri::command]
fn load_workspace(store: State<'_, AppStore>) -> Result<Document, String> {
    store
        .0
        .lock()
        .map_err(|e| e.to_string())?
        .load_workspace()
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn save_workspace(
    content: String,
    revision: i64,
    store: State<'_, AppStore>,
) -> Result<i64, String> {
    serde_json::from_str::<serde_json::Value>(&content).map_err(|e| e.to_string())?;
    store.0.lock().map_err(|e| e.to_string())?.save_workspace(&content, revision)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "The recovery workspace changed in another window. Copy your text before closing; it has not been saved.".into())
}

#[tauri::command]
fn open_file() -> Result<Option<files::OpenedFile>, String> {
    files::choose_open()
}

#[tauri::command]
fn save_new_file(content: String) -> Result<Option<String>, String> {
    files::choose_save_new(&content)
}

#[tauri::command]
fn save_existing_file(path: String, expected: String, content: String) -> Result<(), String> {
    files::save_existing(std::path::Path::new(&path), &expected, &content)
}

#[tauri::command]
fn store_image(data: Vec<u8>, document_path: Option<String>, root: State<'_, AssetRoot>) -> Result<String, String> {
    assets::store(&root.0, document_path.as_deref().map(std::path::Path::new), &data)
}

#[tauri::command]
fn resolve_image(app: tauri::AppHandle, relative: String, document_path: Option<String>, root: State<'_, AssetRoot>) -> Result<String, String> {
    let path = assets::resolve(&root.0, document_path.as_deref().map(std::path::Path::new), &relative)?;
    app.asset_protocol_scope().allow_file(&path).map_err(|e| format!("Could not allow image rendering: {e}"))?;
    path.to_str().map(str::to_owned).ok_or("The image path is not valid Unicode.".into())
}

#[tauri::command]
fn save_document_as(content: String, document_path: Option<String>, images: Vec<String>, root: State<'_, AssetRoot>) -> Result<Option<String>, String> {
    let Some(path) = rfd::FileDialog::new()
        .add_filter("Markdown", &["md"])
        .add_filter("Text", &["txt"])
        .save_file() else { return Ok(None); };
    if path.exists() { return Err("The destination already exists; choose a new filename.".into()); }
    assets::copy_for_save_as(&root.0, document_path.as_deref().map(std::path::Path::new), &path, &images)
        .map_err(|e| format!("{e} Previously copied images may remain at the destination."))?;
    files::save_new(&path, &content)
        .map_err(|e| format!("{e} Copied images may remain at the destination."))?;
    path.to_str().map(|value| Some(value.to_owned())).ok_or("The file path is not valid Unicode.".into())
}

fn main() {
    let pending = Arc::new(Mutex::new(file_arguments(
        std::env::args(),
        &std::env::current_dir().expect("Could not determine the launch directory"),
    )));
    let builder = tauri::Builder::default();
    #[cfg(any(not(feature = "isolated-ui-test"), feature = "single-instance-ui-test"))]
    let builder = {
        let pending = Arc::clone(&pending);
        builder.plugin(tauri_plugin_single_instance::init(move |app, args, cwd| {
            match pending.lock() {
                Ok(mut requests) => requests.extend(file_arguments(args, std::path::Path::new(&cwd))),
                Err(error) => { eprintln!("Could not queue file requests: {error}"); return; }
            }
            if let Some(window) = app.get_webview_window("main") {
                if let Err(error) = window.show().and_then(|_| window.set_focus()) {
                    eprintln!("Could not focus existing window: {error}");
                }
            }
            if let Err(error) = app.emit("open-requests", ()) { eprintln!("Could not signal file requests: {error}"); }
        }))
    };
    builder
        .setup(|app| {
            #[cfg(feature = "isolated-ui-test")]
            let dir = std::path::PathBuf::from(
                option_env!("KTIBA_UI_TEST_DIR")
                    .ok_or("KTIBA_UI_TEST_DIR was not configured at build time")?,
            );
            #[cfg(not(feature = "isolated-ui-test"))]
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let store = Store::new(Connection::open(dir.join("ktiba.sqlite3"))?)?;
            app.manage(AppStore(Mutex::new(store)));
            app.manage(AssetRoot(dir));
            app.manage(OpenRequests(pending));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            load_document,
            save_document,
            load_workspace,
            save_workspace,
            take_open_requests,
            open_file,
            save_new_file,
            save_existing_file,
            store_image,
            resolve_image,
            save_document_as
        ])
        .run(tauri::generate_context!())
        .expect("failed to run Ktiba");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_file_arguments_relative_to_the_launch_directory() {
        let cwd = std::env::temp_dir();
        let absolute = cwd.join("other.md");
        let files = file_arguments(
            vec!["ktiba.exe".into(), "--flag".into(), "draft é space.md".into(), absolute.to_string_lossy().into_owned()],
            &cwd,
        );
        assert_eq!(files, vec![cwd.join("draft é space.md"), absolute]);
    }
}
