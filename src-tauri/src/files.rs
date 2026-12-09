use serde::Serialize;
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Serialize)]
pub struct OpenedFile {
    path: String,
    content: String,
}

pub fn open(path: &Path) -> Result<OpenedFile, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("Could not read file: {e}"))?;
    let content = String::from_utf8(bytes)
        .map_err(|_| "The file is not valid UTF-8; it was not opened.".to_string())?;
    let path = path
        .to_str()
        .ok_or("The file path is not valid Unicode.")?
        .to_owned();
    Ok(OpenedFile { path, content })
}

pub fn save_existing(path: &Path, expected: &str, content: &str) -> Result<(), String> {
    let metadata =
        std::fs::symlink_metadata(path).map_err(|e| format!("Could not inspect file: {e}"))?;
    if !metadata.file_type().is_file() || metadata.permissions().readonly() {
        return Err("The file is not a writable regular file; it was not changed.".into());
    }
    let original = std::fs::read(path).map_err(|e| format!("Could not read existing file: {e}"))?;
    if original != expected.as_bytes() {
        return Err("The file changed outside Ktiba. Your edits were not written; save to a new file instead.".into());
    }
    let parent = path.parent().ok_or("The file has no parent directory.")?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent)
        .map_err(|e| format!("Could not create temporary file: {e}"))?;
    temporary
        .write_all(content.as_bytes())
        .and_then(|_| temporary.as_file().sync_all())
        .map_err(|e| format!("Could not write temporary file: {e}"))?;
    let latest =
        std::fs::read(path).map_err(|e| format!("Could not recheck existing file: {e}"))?;
    if latest != original {
        return Err("The file changed outside Ktiba. Your edits were not written; save to a new file instead.".into());
    }
    replace_file(temporary, path)?;
    Ok(())
}

#[cfg(windows)]
fn replace_file(temporary: tempfile::NamedTempFile, path: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::ReplaceFileW;
    let temporary = temporary.into_temp_path();
    let target: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let source: Vec<u16> = temporary.as_os_str().encode_wide().chain(Some(0)).collect();
    let success = unsafe {
        ReplaceFileW(
            target.as_ptr(),
            source.as_ptr(),
            std::ptr::null(),
            0,
            std::ptr::null(),
            std::ptr::null(),
        )
    };
    if success == 0 {
        return Err(format!(
            "Could not replace the file: {}",
            std::io::Error::last_os_error()
        ));
    }
    Ok(())
}

#[cfg(not(windows))]
fn replace_file(temporary: tempfile::NamedTempFile, path: &Path) -> Result<(), String> {
    temporary
        .persist(path)
        .map_err(|e| format!("Could not replace the file: {}", e.error))?;
    Ok(())
}
pub fn save_new(path: &Path, content: &str) -> Result<(), String> {
    let parent = path.parent().ok_or("The file has no parent directory.")?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent)
        .map_err(|e| format!("Could not create temporary file: {e}"))?;
    temporary
        .write_all(content.as_bytes())
        .and_then(|_| temporary.as_file().sync_all())
        .map_err(|e| format!("Could not write temporary file: {e}"))?;
    temporary.persist_noclobber(path).map_err(|e| {
        format!(
            "Could not create the file (choose a new filename): {}",
            e.error
        )
    })?;
    Ok(())
}

pub fn choose_open() -> Result<Option<OpenedFile>, String> {
    rfd::FileDialog::new()
        .add_filter("Markdown and text", &["md", "markdown", "txt"])
        .pick_file()
        .map(|path| open(&path))
        .transpose()
}

pub fn choose_save_new(content: &str) -> Result<Option<String>, String> {
    let Some(path): Option<PathBuf> = rfd::FileDialog::new()
        .add_filter("Markdown", &["md"])
        .add_filter("Text", &["txt"])
        .save_file()
    else {
        return Ok(None);
    };
    let text_path = path
        .to_str()
        .ok_or("The file path is not valid Unicode.")?
        .to_owned();
    save_new(&path, content)?;
    Ok(Some(text_path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_external_changes_and_preserves_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("note.md");
        std::fs::write(&path, b"old\r\n").unwrap();
        assert!(save_existing(&path, "wrong", "new").is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"old\r\n");
        save_existing(&path, "old\r\n", "new\r\n").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"new\r\n");
    }

    #[test]
    fn new_file_never_overwrites_and_non_utf8_is_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("note.md");
        save_new(&path, "first").unwrap();
        assert!(save_new(&path, "other").is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"first");
        std::fs::write(&path, [0xff]).unwrap();
        assert!(open(&path).is_err());
    }
}
