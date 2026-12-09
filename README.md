# Ktiba

Ktiba is an offline, Windows-first editor for Markdown and developer notes. It combines source editing with a guarded rich-text view in a minimal, tabbed desktop window.

**Early preview:** this is not yet a production-ready editor. Keep independent backups of important work. Preview installers are unsigned and have not been verified on a clean Windows installation.

## Features

- Markdown source, plain-text and limited rich-text editing, with light and dark themes.
- Independent tabs, drag reorder, recently used tab switching and local SQLite workspace recovery.
- UTF-8 file open and save, with checks for external changes.
- Headings, lists, task lists, tables, links, inline code, fenced code blocks and collapsible toggles in supported Markdown. Rich code blocks offer language suggestions and manual selection.
- Local image references and paste/drop support for one PNG, JPEG, GIF or WebP image up to 10 MiB. Native clipboard-image and drop behavior still needs end-to-end verification.
- Searchable commands, customizable shortcuts and local reusable snippets.

## Installation

Download the Windows x64 NSIS installer and SHA-256 checksum from the [Releases page](https://github.com/Majdi-Zlitni/Ktiba/releases), verify the checksum, and run the installer. Version 0.1.2 includes the recovery initialization fix; v0.1.0 predates it and has no installer attached. Preview builds are unsigned; Windows may display a SmartScreen warning. Do not bypass security warnings; use a trusted, signed release when available.

GitHub Actions artifacts are intermediate, retention-limited CI output, not the end-user release channel. Docker and GitHub Packages are not needed for distribution.

In PowerShell, run `Get-FileHash -Algorithm SHA256 <installer-path>` and compare the resulting hash with the installer's entry in `SHA256SUMS.txt`.

Developers can build locally on Windows using the instructions in [CONTRIBUTING.md](CONTRIBUTING.md). The build produces a standalone executable and an unsigned NSIS installer; it includes an offline WebView2 installer.

WinGet distribution is pending submission and catalog approval. Once `winget search --id Majdi-Zlitni.Ktiba --exact` finds the package, use `winget install --id Majdi-Zlitni.Ktiba --exact` to install or `winget upgrade --id Majdi-Zlitni.Ktiba --exact` to update. Until then, use the Releases page. Check the installed version in the **View menu**.

End users installing a release do not need Docker, Node.js or Rust. Those development tools are not required to run the app.

After installing a build that supports file associations, right-click a `.md` file in Explorer and choose **Open with > Choose another app > Ktiba > Always** to make Ktiba its default. Repeat for `.txt`, or select Ktiba for each extension in Windows **Settings > Apps > Default apps**. Installation makes Ktiba available as a handler without changing your chosen defaults. Running the loose executable alone does not register these associations. Installed Explorer and uninstall behavior still needs clean-machine verification.

## Getting started

Create a tab with **+** or Ctrl+T. Type `# Notes`, `- Item`, or `**bold**` in Markdown source, then choose **View > Rich text** to edit supported content visually. **View > Plain text** edits the same content without Markdown highlighting. Use **File > Save As** to create a new file.

| Shortcut | Action |
| --- | --- |
| Ctrl+O / Ctrl+S | Open / save |
| Ctrl+Shift+S | Save As |
| Ctrl+T / Ctrl+W | New / close tab |
| Ctrl+Shift+T / Ctrl+Tab | Reopen closed / cycle recent tabs |
| Ctrl+Shift+P | Search commands |
| Ctrl+B / Ctrl+I / Ctrl+E / Ctrl+Shift+X | Bold / italic / inline code / strikethrough in rich mode |

Use **View > Keyboard shortcuts** to customize commands. In rich text, type `--` then Enter for a divider, or `>>` followed by a space and text for a toggle. Type `/` in an empty paragraph for the block menu.

## Data and safety

Workspace recovery, including unsaved tabs and snippets, is stored in `%APPDATA%\app.ktiba.editor\ktiba.sqlite3`. Recovery is debounced and is **not a backup**: a crash can lose recent edits. Save files and keep separate backups of both documents and their image assets.

If a recovered or merged tab was in Rich text mode but that view cannot preserve its exact Markdown, Ktiba reopens it in Markdown source mode, names the affected tabs and leaves the text unchanged. Such documents remain source-only for Rich editing; damaged recovery data is still reported as an error.

Images pasted into unsaved tabs are stored in the app data directory; images added to saved documents are stored in `ktiba-assets` beside the document. Save As copies referenced local images without overwriting existing files, including when the current view is plain text. Missing or conflicting assets stop Save As, and files copied before a failure may remain. Keep the document and its assets together. Remote images are not fetched.

Save checks for external modifications and refuses an observed conflict, but a simultaneous change can still race with replacement. Save As only creates a new file and will not overwrite an existing one. If recovery fails, copy your text to a safe place; the quit dialog offers cancellation or explicit options that may lose unrecovered changes.

## Limitations

Rich mode is not full GFM or arbitrary HTML. It preserves untouched supported source blocks and rejects documents or edits it cannot safely represent; edited blocks may use canonical Markdown. Mixed line endings, unsupported HTML, and ambiguous or unmappable structures can be rejected. Toggles use a limited multiline `<details>` / `<summary>` format. Some formatted clipboard content is not preserved; HTML-only images, mixed image/text transfers and other embedded objects are rejected.

Local image paths must remain inside the document directory. Plain text containing Markdown image syntax is also checked on Save As, so missing or invalid local references prevent saving to a new path.

Paste or drop one supported image in **Rich text** mode. A copied browser image can include its matching source URL as clipboard metadata, but URL-only images and transfers containing additional text or multiple objects are rejected; paste those separately. Native Windows clipboard behavior remains unverified.

To combine windows, use **File > Export workspace for merge** and **File > Merge workspace from file** only when both versions provide those commands. The export contains document text; keep it private and retain it until recovery is verified. Older versions without these commands cannot be merged this way: save or copy the contents of each unsaved tab to a safe location and verify them before switching versions.

## Contributing and launch

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, tests, builds and the repository's optional Copilot agents, and [TODO.md](TODO.md) for the public launch checklist. Ktiba uses Tauri 2, React/TypeScript, Tiptap/ProseMirror, CodeMirror 6, Rust and SQLite.

## Sponsorship

If you would like to support development, visit [GitHub Sponsors: Majdi-Zlitni](https://github.com/sponsors/Majdi-Zlitni).

## License

Ktiba is licensed under the [MIT License](LICENSE). Dependencies have their own licenses.
