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
- [ ] Commit and push `main` to the existing repository after review.
- [ ] Run and review Windows CI on GitHub; resolve any failures.
- [ ] Test installation and launch on a clean Windows machine. Verify real image clipboard paste/drop, recovery, Save As and uninstall behavior.
- [ ] On a clean Windows install, verify `.md` and `.txt` Open with and Default apps selection, first and subsequent Explorer opens, preservation of existing defaults, upgrade and uninstall cleanup.
- [ ] Decide the release version, update all three version declarations and lockfiles, and create the matching tag at the intended `main` commit.
- [ ] Decide code signing and SmartScreen handling; sign and independently verify release artifacts before treating them as trusted.
- [ ] Run the manual draft-release workflow, inspect the installer and SHA-256 checksum, and publish the reviewed draft.
- [ ] Review the GitHub Sponsors profile and tiers before promoting sponsorship.

## Later, if useful

- [ ] Evaluate winget distribution and an update mechanism after a stable, signed release exists.
