# Contributing

Ktiba is an early preview. Please discuss significant changes before implementing them and avoid sharing personal documents, recovery databases, credentials or signing keys.

## Windows setup

Use Windows 11 or a compatible Windows development machine with:

- Node.js 24 and npm.
- Rust stable with the `x86_64-pc-windows-msvc` toolchain.
- Visual Studio 2022 or newer C++ build tools, including MSVC and the Windows SDK.
- Microsoft Edge WebView2 Runtime.

From a clean clone, in PowerShell:

```powershell
git clone https://github.com/Majdi-Zlitni/Ktiba.git
Set-Location Ktiba
npm ci
npm run tauri dev
```

Run the frontend and Rust tests:

```powershell
npm test
cargo test --locked --manifest-path src-tauri\Cargo.toml
```

Build the Windows x64 NSIS bundle and executable:

```powershell
npm run tauri -- build -- --locked
```

The executable is `src-tauri\target\release\ktiba.exe` and the installer is `src-tauri\target\release\bundle\nsis\Ktiba_0.1.0_x64-setup.exe` for version 0.1.0. The installer embeds the offline WebView2 installer. The build downloads Tauri packaging dependencies and may require network access; it does not sign the installer. Run the developer shell with MSVC and Windows SDK environment configured if the compiler cannot be found.

To calculate a local installer checksum, use `Get-FileHash -Algorithm SHA256 <installer-path>`. A manual workflow is prepared to build a draft release from an existing version tag on `main`; see [TODO.md](TODO.md). The workflow does not publish the draft.

## Change safety

Keep editing and file-recovery behavior loss-safe, add focused regression tests, and preserve the CRLF bytes of `src\fixtures\ai103-lesson-exact.md`. Review the diff for private data and generated files before proposing changes. Do not include real documents, local recovery data or credentials in tests.
