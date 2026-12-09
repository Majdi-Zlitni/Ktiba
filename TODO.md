# Public launch checklist

## Prepared locally

- [x] Public README, contributor setup instructions and MIT license.
- [x] GitHub Sponsors configuration for Majdi-Zlitni.
- [x] Windows CI and a manual draft-release workflow, with locked dependencies and an installer checksum.
- [x] Ignore rules for build output, recovery data, credentials and signing material.

Preparation is not a published release or a completed third-party dependency-license audit.

## Before the first public release

- [ ] Review the complete Git diff and prospective tracked files, including the test fixture; confirm repository ownership and the `origin` target.
- [ ] Review third-party dependency and asset licenses, and include all required notices in the distribution.
- [ ] Before release, review the intended `main` commit and its Windows CI results; resolve any failures.
- [ ] Test installation and launch on a clean Windows machine. Verify real image clipboard paste/drop, recovery, Save As and uninstall behavior.
- [ ] On a clean Windows install, verify `.md` and `.txt` Open with and Default apps selection, first and subsequent Explorer opens, preservation of existing defaults, upgrade and uninstall cleanup.
- [ ] Decide the release version, align the package, Cargo and Tauri versions and lockfiles, and create the matching tag at the intended `main` commit when authorized.
- [ ] Decide code signing and SmartScreen handling; sign and independently verify release artifacts before treating them as trusted.
- [ ] When explicitly authorized, run the manual draft-release workflow on the tagged `main` commit; inspect the installer and SHA-256 checksum. Publish the reviewed draft only with separate authorization.
- [ ] Review the GitHub Sponsors profile and tiers before promoting sponsorship.

## Later, if useful

- [ ] Evaluate winget distribution and an update mechanism after a stable, signed release exists.
