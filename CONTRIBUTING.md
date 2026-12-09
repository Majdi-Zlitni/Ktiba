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

To calculate a local installer checksum, use `Get-FileHash -Algorithm SHA256 <installer-path>`. Actions artifacts are retained CI output, not the end-user download; a reviewed GitHub Release should provide the installer and `SHA256SUMS.txt`. Docker and GitHub Packages are not required.

When explicitly authorized to prepare a release, align the versions in `package.json`, `package-lock.json`, `src-tauri\Cargo.toml` and `src-tauri\tauri.conf.json`, including relevant lockfile entries. Create the matching `v<version>` tag at the intended `main` commit. The manual **Draft Windows release** workflow must be dispatched on `main` with that existing tag; it verifies the tag and versions, runs tests, builds the installer, uploads an Actions artifact and creates a draft release. Review its provenance, checksum, signing and native installation evidence before any separately authorized publication. It does not publish the draft. See [TODO.md](TODO.md).

## Change safety

Keep editing and file-recovery behavior loss-safe, add focused regression tests, and preserve the CRLF bytes of `src\fixtures\ai103-lesson-exact.md`. Review the diff for private data and generated files before proposing changes. Do not include real documents, local recovery data or credentials in tests.

## Copilot agents

The optional repository profiles are **Ktiba Maintainer** (diagnose and fix),
**Ktiba QA** (independent verification) and **Ktiba Release** (readiness review).
Their shared project and safety context is in
[.github/copilot-instructions.md](.github/copilot-instructions.md).

On GitHub, select this repository and the profile from the agent selector in
the [agents tab](https://github.com/copilot/agents), or choose a custom agent
when assigning Copilot to an issue. In a supported IDE, choose the profile from
the Copilot Chat agents dropdown. In Copilot CLI, use `/agent` in interactive
mode or reference the profile in a prompt. Availability and delegation depend
on the environment; see GitHub's [cloud agent guide](https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/customize-cloud-agent/create-custom-agents), [IDE guide](https://docs.github.com/en/copilot/how-tos/copilot-in-your-ide/use-copilot-agents/use-custom-agents), and [CLI guide](https://docs.github.com/en/copilot/how-tos/copilot-cli/use-copilot-cli/invoke-custom-agents).

For example, ask the maintainer to reproduce and fix a specific reported
Markdown regression with a focused test; request QA independently verify the
change and report native checks separately; then request a release-readiness
review of that exact revision and artifact. Delegate where supported or select
each profile separately. Only the maintainer edits production code, and one
authorized tester owns any native GUI session. Profiles do not schedule work,
trigger Actions, automatically repair failures or merge changes. They do not
authorize installation, OS-default changes, pushes, tags or releases.
