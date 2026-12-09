use std::io::Write;
use std::path::{Component, Path, PathBuf};

const MAX_IMAGE_SIZE: usize = 10 * 1024 * 1024;
const ASSETS_DIR: &str = "ktiba-assets";

fn image_extension(bytes: &[u8]) -> Result<&'static str, String> {
    if bytes.len() > MAX_IMAGE_SIZE {
        return Err("The image exceeds the 10 MiB limit.".into());
    }
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Ok("png")
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Ok("jpg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Ok("gif")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Ok("webp")
    } else {
        Err("Only PNG, JPEG, GIF, and WebP images are supported.".into())
    }
}

fn relative_path(value: &str) -> Result<PathBuf, String> {
    let path = Path::new(value);
    if value.is_empty() || value.contains('\\') || value.contains(':')
        || !path.components().all(|part| matches!(part, Component::Normal(_)))
    {
        return Err("Image paths must be relative to the document and cannot contain parent traversal.".into());
    }
    Ok(path.to_path_buf())
}

fn root(data_dir: &Path, document_path: Option<&Path>) -> Result<PathBuf, String> {
    match document_path {
        Some(path) => path.parent().map(Path::to_path_buf).ok_or("The document has no parent directory.".into()),
        None => Ok(data_dir.join("assets")),
    }
}

fn canonical_root(path: &Path) -> Result<PathBuf, String> {
    std::fs::create_dir_all(path).map_err(|e| format!("Could not create image directory: {e}"))?;
    path.canonicalize().map_err(|e| format!("Could not inspect image directory: {e}"))
}

fn within_root(root: &Path, path: &Path) -> Result<PathBuf, String> {
    let canonical = path.canonicalize().map_err(|e| format!("Could not find image {}: {e}", path.display()))?;
    if !canonical.starts_with(root) || !canonical.is_file() {
        return Err("The image is outside the document directory or is not a regular file.".into());
    }
    Ok(canonical)
}

fn safe_directory(root: &Path, relative: &Path) -> Result<PathBuf, String> {
    let mut current = root.to_path_buf();
    for component in relative.components() {
        let Component::Normal(name) = component else { return Err("Invalid image directory.".into()); };
        let next = current.join(name);
        std::fs::create_dir(&next).or_else(|error| {
            if error.kind() == std::io::ErrorKind::AlreadyExists { Ok(()) } else { Err(error) }
        }).map_err(|e| format!("Could not create image directory: {e}"))?;
        current = next.canonicalize().map_err(|e| format!("Could not inspect image directory: {e}"))?;
        if !current.starts_with(root) || !current.is_dir() {
            return Err("The image directory is outside the document directory.".into());
        }
    }
    Ok(current)
}

pub fn store(data_dir: &Path, document_path: Option<&Path>, bytes: &[u8]) -> Result<String, String> {
    let extension = image_extension(bytes)?;
    let root = canonical_root(&root(data_dir, document_path)?)?;
    let directory = safe_directory(&root, Path::new(ASSETS_DIR))?;
    let mut temporary = tempfile::NamedTempFile::new_in(&directory)
        .map_err(|e| format!("Could not create image: {e}"))?;
    temporary.write_all(bytes).and_then(|_| temporary.as_file().sync_all())
        .map_err(|e| format!("Could not write image: {e}"))?;
    let name = format!("{}.{}", temporary.path().file_name().ok_or("Invalid image filename.")?.to_string_lossy(), extension);
    temporary.persist_noclobber(directory.join(&name))
        .map_err(|e| format!("Could not save image: {}", e.error))?;
    Ok(format!("{ASSETS_DIR}/{name}"))
}

pub fn resolve(data_dir: &Path, document_path: Option<&Path>, relative: &str) -> Result<PathBuf, String> {
    let path = relative_path(relative)?;
    let root = root(data_dir, document_path)?.canonicalize()
        .map_err(|e| format!("Could not inspect image directory: {e}"))?;
    let file = within_root(&root, &root.join(path))?;
    let metadata = std::fs::metadata(&file).map_err(|e| format!("Could not inspect image: {e}"))?;
    if metadata.len() > MAX_IMAGE_SIZE as u64 { return Err("The image exceeds the 10 MiB limit.".into()); }
    let bytes = std::fs::read(&file).map_err(|e| format!("Could not read image: {e}"))?;
    image_extension(&bytes)?;
    Ok(file)
}

pub fn copy_for_save_as(data_dir: &Path, document_path: Option<&Path>, destination: &Path, paths: &[String]) -> Result<(), String> {
    let target_root = canonical_root(destination.parent().ok_or("The destination has no parent directory.")?)?;
    for relative in paths {
        let relative_path = relative_path(relative)?;
        let source = resolve(data_dir, document_path, relative)?;
        let parent = safe_directory(&target_root, relative_path.parent().ok_or("The image has no parent directory.")?)?;
        let target = parent.join(relative_path.file_name().ok_or("The image has no filename.")?);
        let bytes = std::fs::read(source).map_err(|e| format!("Could not read image: {e}"))?;
        if target.exists() {
            let metadata = std::fs::symlink_metadata(&target).map_err(|e| format!("Could not inspect destination image: {e}"))?;
            if !metadata.file_type().is_file() || std::fs::read(&target).map_err(|e| e.to_string())? != bytes {
                return Err(format!("An image already exists at {} with different contents; it was not overwritten.", target.display()));
            }
            continue;
        }
        let mut temporary = tempfile::NamedTempFile::new_in(&parent).map_err(|e| format!("Could not copy image: {e}"))?;
        temporary.write_all(&bytes).and_then(|_| temporary.as_file().sync_all())
            .map_err(|e| format!("Could not copy image: {e}"))?;
        temporary.persist_noclobber(target).map_err(|e| format!("Could not copy image without overwriting: {}", e.error))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stores_and_resolves_images_and_rejects_unsafe_data() {
        let dir = tempfile::tempdir().unwrap();
        let png = b"\x89PNG\r\n\x1a\nexample";
        let relative = store(dir.path(), None, png).unwrap();
        assert_eq!(std::fs::read(resolve(dir.path(), None, &relative).unwrap()).unwrap(), png);
        assert!(store(dir.path(), None, b"not an image").is_err());
        assert!(resolve(dir.path(), None, "../secret.png").is_err());
    }

    #[test]
    fn save_as_copies_assets_without_overwriting_existing_files() {
        let source = tempfile::tempdir().unwrap();
        let target = tempfile::tempdir().unwrap();
        let relative = store(source.path(), None, b"\x89PNG\r\n\x1a\nimage").unwrap();
        let destination = target.path().join("note.md");
        copy_for_save_as(source.path(), None, &destination, &[relative.clone()]).unwrap();
        let path = target.path().join(&relative);
        assert_eq!(std::fs::read(&path).unwrap(), b"\x89PNG\r\n\x1a\nimage");
        std::fs::write(&path, b"different").unwrap();
        assert!(copy_for_save_as(source.path(), None, &destination, &[relative]).is_err());
        assert_eq!(std::fs::read(path).unwrap(), b"different");
    }

    #[test]
    fn save_as_handles_repeated_assets_and_missing_or_unsafe_paths() {
        let source = tempfile::tempdir().unwrap();
        let target = tempfile::tempdir().unwrap();
        let relative = store(source.path(), None, b"\x89PNG\r\n\x1a\nimage").unwrap();
        let destination = target.path().join("note.md");
        copy_for_save_as(source.path(), None, &destination, &[relative.clone(), relative]).unwrap();
        assert!(copy_for_save_as(source.path(), None, &destination, &["missing.png".into()]).is_err());
        assert!(copy_for_save_as(source.path(), None, &destination, &["../outside.png".into()]).is_err());
        assert!(store(source.path(), None, &vec![0; MAX_IMAGE_SIZE + 1]).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlinks_outside_the_asset_roots() {
        use std::os::unix::fs::symlink;
        let source = tempfile::tempdir().unwrap();
        let target = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let relative = store(source.path(), None, b"\x89PNG\r\n\x1a\nimage").unwrap();
        symlink(outside.path(), target.path().join(ASSETS_DIR)).unwrap();
        assert!(copy_for_save_as(source.path(), None, &target.path().join("note.md"), &[relative]).is_err());
        std::fs::write(outside.path().join("image.png"), b"\x89PNG\r\n\x1a\nimage").unwrap();
        symlink(outside.path(), source.path().join("assets").join("escape")).unwrap();
        assert!(resolve(source.path(), None, "escape/image.png").is_err());
    }
}
