# Upstream Sync

Upstream repository: https://github.com/pingdotgg/t3code.git (git remote `upstream`)

Base version: v0.1.15 (synced to v0.1.16)

Last synced: 64fe9a63cd58b36bf61ef950796c1a2f7fcfcbff

## Overview

Flywheel began from a source snapshot of T3 Code `v0.1.15` rather than a shared git history. Upstream updates are applied by diffing the last synced upstream commit against the target upstream commit and applying that patch with a 3-way merge (`git apply -3`).

Do not edit the format of the `Last synced: <sha>` line above; `scripts/sync-upstream.sh` and `scripts/sync-upstream.ps1` read and update that line directly, and so does the weekly workflow below.

Every Monday, the **Flywheel upstream sync** workflow ([`flywheel-upstream-sync.yml`](./.github/workflows/flywheel-upstream-sync.yml)) checks for a newer T3 Code release, applies it this way on an `upstream-sync/<tag>` branch, commits any conflicts with their markers, and opens a pull request listing them. Resolve the conflicts, merge, then publish a Flywheel version. You can also run it by hand from the Actions tab with a specific tag. Opening the pull request needs **Settings → Actions → General → Allow GitHub Actions to create and approve pull requests**; without it, the workflow opens an issue that links the branch.

## Helper scripts

Run from a clean working tree. When no ref argument is given, both scripts default to the latest upstream stable release tag. Neither script commits or pushes automatically.

On macOS, Linux, or Git Bash:

```sh
./scripts/sync-upstream.sh
# Or pass a specific tag, branch, or commit:
./scripts/sync-upstream.sh v0.1.16
```

On Windows PowerShell:

```powershell
.\scripts\sync-upstream.ps1
# Or pass a specific tag, branch, or commit:
.\scripts\sync-upstream.ps1 v0.1.16
```

## Step-by-step sync procedure

1. Make sure the working tree is clean (`git status --porcelain` produces no output).
2. Confirm the `upstream` remote exists (`git remote -v`). If missing, add it:
   ```sh
   git remote add upstream https://github.com/pingdotgg/t3code.git
   ```
3. Fetch upstream commits and tags:
   ```sh
   git fetch upstream --tags
   ```
4. Apply the diff from the `Last synced` commit to the new upstream tag or commit with a 3-way merge:
   ```sh
   git diff <last-synced-commit> <new-upstream-commit> | git apply -3
   ```
   Add `--binary` to `git diff` when the upstream range includes binary asset changes.
5. Inspect any conflicted files (`git diff --name-only --diff-filter=U`) and resolve all conflict markers while preserving Flywheel's composer hooks, isolated data paths, and branding.
6. Update `Last synced: <sha>` at the top of `UPSTREAM.md` to the full 40-character commit SHA of `<new-upstream-commit>` (`git rev-parse <new-upstream-ref>^{commit}`).
7. Review `git status` and `git diff`, run project checks, and commit the result manually.

## Branding and durable sessions

Both sync scripts and the weekly workflow run `node scripts/rebrand-flywheel.mjs`. After manual conflict resolution, rerun it and then run `node scripts/rebrand-flywheel.mjs --check`. The pass skips unmerged files, upstream attribution, mobile app promotion, T3 services and compatibility identifiers. Review new product names and service exceptions. When translated source text changes, regenerate the affected GT catalogs, keep the previous key order, transfer translations to the new message hashes and run `vp run i18n:check`.

Decision: Initialize `flywheel_runs` idempotently in the environment’s existing SQLite database. Why: Flywheel can use T3’s database lifecycle and command receipts without reserving a number in upstream’s migration sequence.

Keep the server service registered in the production orchestration layer and the guarded session RPCs in sync with the client runtime. The shared controller owns continuation decisions. The web store caches server snapshots and keeps local defaults.

## Files where conflicts are likely

- `apps/web/src/components/chat/ChatComposer.tsx`: Flywheel session button beside the model picker, session configuration tray above the composer, and Promptmaxxing wand button.
- `apps/web/src/components/chat/useComposerSend.ts`: Attaching the Flywheel session contract on initial message send.
- `apps/web/src/components/chat/ThreadDetailsPanel.tsx`: Rendering the Flywheel live run card in the thread details side panel.
- `apps/web/src/components/chat/threadDetailsItems.ts`: Registering the Flywheel section item in thread details.
- `apps/web/src/routes/_chat.tsx`: Mounting the Flywheel environment subscriptions.
- `vite.config.ts`: Lint configuration excluding `apps/web/src/flywheel` from translation lint rules.
- `apps/desktop/` identity files: Application ID (`com.tusharshaji.flywheel`), `flywheel://` URL scheme, `~/.flywheel` (`FLYWHEEL_HOME`) data path, separate Electron profile folder, and the `flywheel` CLI launcher name.
- `scripts/build-desktop-artifact.ts`: Desktop installer packaging, app identity metadata and Flywheel branding.
- `apps/server/src/os-jank.ts` and `scripts/dev-runner.ts`: the `~/.flywheel` default home.
- `packages/shared/src/{codexAuthHandoff,providerAuthReturnUrl,remote}.ts` and `apps/server/src/httpCors.ts`: the `flywheel://` scheme.
- `packages/client-runtime/src/userMessage.ts`: hiding the session contract in user messages.
- `assets/` and `apps/web/public/`: icons; regenerate with `node scripts/generate-flywheel-icons.mjs` after an upstream icon change.
