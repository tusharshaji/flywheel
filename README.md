<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/flywheel-logo-dark.png">
    <img alt="Flywheel" src="assets/readme/flywheel-logo-light.png" width="320">
  </picture>
</p>

An unofficial personal fork of [T3 Code](https://github.com/pingdotgg/t3code) that adds an iterative multi-model session controller, quota-reserve model routing, and local prompt framing.

> **Unofficial fork:** Flywheel is an independent personal fork published at [github.com/tusharshaji/flywheel](https://github.com/tusharshaji/flywheel) under the MIT License. It is not affiliated with, endorsed by, or supported by T3 Tools Inc. (Ping Labs). "T3 Code", "T3 Connect", "T3 Tools", and the T3 logos and wordmarks are trademarks of T3 Tools Inc.; Flywheel replaces upstream branding with its own name, application identifiers, and icon assets per [TRADEMARK.md](./TRADEMARK.md) and [NOTICE](./NOTICE).

Upstream base: [T3 Code](https://github.com/pingdotgg/t3code) `v0.1.15`, synced to `v0.1.16` (see [`UPSTREAM.md`](./UPSTREAM.md)).

## Install

**Windows** — in PowerShell:

```powershell
irm https://raw.githubusercontent.com/tusharshaji/flywheel/main/scripts/install-flywheel.ps1 | iex
```

**macOS (Apple silicon)** — in Terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/tusharshaji/flywheel/main/scripts/install-flywheel.sh | sh
```

Both scripts check the installer against the release's `SHA256SUMS.txt` before running it and stop on a mismatch. Run the same command again to update. On Windows, the installed app can also update itself from **Settings → Check for Updates**. You also need at least one coding agent CLI installed and signed in, such as Claude Code or Codex.

You can instead download the installer from the [latest release](https://github.com/tusharshaji/flywheel/releases/latest). It is unsigned, so Windows asks you to choose **More info → Run anyway**, and macOS reports a downloaded copy as damaged; the commands above avoid both.

## What Flywheel adds

### Flywheel button and configuration tray

Clicking **Flywheel** beside the composer's model picker arms a one-shot session for the next message and opens a tray of five menus above the composer:

- **Profile:** Choose `Auto` (matches a profile to your prompt with local keyword heuristics), `Frontend`, `Backend`, `Full stack`, `Debugging`, `Review`, `Writing`, or `Research`. Each profile includes toggleable focus tasks; you can also add custom tasks or clear all tasks so the lead plans freely.
- **Presets:** At the top of **Duration**, apply `Feature` (until done, 12 iterations, Build, commit at milestones), `Quick fix` (until done, 5 iterations, Build, commit at the end), `Overnight` (4h, Build, commit at milestones, balanced usage) or `Audit` (until done, 6 iterations, Consult, no commits). **Save current…** stores the tray's settings as your own preset.
- **Duration:** Pick a time preset (`5 min`, `15 min`, `30 min`, `45 min`, `1h`, `2h`, `4h`, `8h`), set a custom length (`1` to `1440` minutes), or choose `Until done` instead of `Timed`. Includes **Max iterations** (`Off`, `5`, `10`, `20`, or any value up to `500`) and **Autonomy** mode: `Build` (autonomous edits, commands, and tests) or `Consult` (investigate and advise without editing files). In Build, **Commits** sets when the lead commits verified work: `Manual` (never), `End of run` (one commit once checks pass), `Milestones` (each finished feature or fix) or `Every iter` (each passing iteration). Flywheel never pushes unless you ask or the pull-request-per-subagent workflow is on. The Duration chip shows the cadence, for example `CI: Milestones`.
- **Subagents:** Choose `Use subagents as needed`, `Limit subagents` (cap total subagents from `1` to `12` and concurrent subagents), or `Lead only` (no delegation).
- **Usage:** Displays per-provider 5-hour (session) and weekly quota bars with time until reset. Configure untouched **Reserves** (defaults: `10%` in the 5-hour window, `15%` in the weekly window), pick the action **At a reserve** (`Switch model`, `Ask first`, or `Pause`), toggle `Conserve within 5 points of a reserve`, and define an ordered fallback model list across configured providers. The same settings, plus per-provider priority (`Prefer`, `Normal`, `Fallback only`, `Off`), per-tier model and reasoning pins, auto-resume and cross-provider review, live in **Settings → Agent routing**.
- **Team:** The chat's selected model is the **Lead** (coordinates and verifies). Built-in specialist roles (`UI specialist`, `Backend specialist`, `Quality engineer`, and `Reviewer`) can be toggled on or off, custom roles (name and mission) can be added or deleted, and each role can target a specific model on any available provider or use `Auto` for strength-based routing.

### How a session runs

1. Sending a message while armed appends an agent-only `<flywheel-session>` contract (hidden from the rendered user message) covering the profile, autonomy mode, time and iteration budget, subagent policy, exact `delegate_task` targets for enabled Team roles, decision logging format (`Decision: <what>. Why: <reason>`), and a required closing status line (`FLYWHEEL: continue`, `FLYWHEEL: complete`, `FLYWHEEL: exhausted`, or `FLYWHEEL: blocked: <reason>`, also stripped from display).
2. Once the lead and any delegated subagents or background tasks become idle, Flywheel's autopilot parses logged decisions and the status line, checks remaining time, the iteration cap, and live quota reserves, and automatically queues the next `<flywheel-iteration>` continuation turn (or pauses/ends the session).
3. With a timed budget, the lead finishes the objective first and uses remaining time for meaningful improvements and verification; with `Until the task is finished`, the lead can finish after the checks and any requested sign-off below. Time spent paused or awaiting approval extends the deadline when resumed.

The environment server owns the session. You can close the browser or disconnect from a remote or Tailscale host while it works. Reconnecting clients receive the same session state. The host must stay powered on. After a server restart, Flywheel reconciles pending sends against saved thread messages. A stopped or interrupted provider turn may require **Resume**. The first connection imports older browser-local sessions once. Each environment saves its own Flywheel defaults and presets, so a desktop, a browser and a remote host each keep theirs. The first connection to an environment imports the browser's older defaults once. One-shot arming and the verification command stay on the device.

**Consult** uses T3’s plan interaction mode and approval-required runtime on the first turn and every continuation. Delegated tasks inherit these limits and cannot request broader permissions. Provider support for read-only inspection varies. This is an approval boundary, not an OS sandbox. Switching back to **Build** restores the original runtime on the next turn.

### Routing and verification

Each run starts with a copy of your settings. Changes in a live run's tray apply to that run. To change the lead, pause and pick a model or reasoning level in the composer. Pausing alone preserves a lead chosen by quota balancing. If you send an ordinary chat message during a run, Flywheel waits for your turn to finish and pauses until you resume.

The lead chooses **light**, **standard**, or **strong** for each delegated task. Flywheel finds each ready provider's nearest model for that strength, preferring the cheaper tier on a tie. It ranks candidates by quota above your reserves, then considers providers with unknown usage. Providers at either reserve are excluded from automatic delegation. Turning off balancing keeps automatic delegation on the lead's provider. A provider at its five-hour reserve is excluded even for pinned roles.

With **Conserve within 5 points of a reserve** enabled, Flywheel lowers reasoning by one supported level on follow-up turns and delegated tasks when possible. It restores the lead's original setting when usage recovers and records the change in Activity.

With **Switch model**, reaching the five-hour reserve interrupts the current Flywheel turn and hands the work to an eligible lead of the same tier. The server transfers the objective, recent progress, changed paths, decisions and checks alongside the thread history. An explicit fallback list takes priority. Otherwise Flywheel uses your provider preferences and the remaining quota to rank eligible models. If no same-tier target qualifies, Flywheel pauses and, if automatic resume is enabled, resumes once an approved model of that tier has room again (a usage limit reported without a reset time waits for you to resume). Choosing **Pause** at a reserve never resumes automatically. The server checks reported usage periodically, so a fast turn can cross the reserve before the next reading.

Flywheel holds that provider instance out of lead and subagent choices until its five-hour meter shows a new window above the reserve, at least 10 percentage points above the reserve, or a full refill. A missing reading keeps the hold in place across restarts. Flywheel checks new local and linked `delegate_task` requests. Existing children can finish. Provider-native children that bypass the Flywheel server are outside this check.

A hard usage-limit error triggers routing even if the provider returned no reply or its meter still shows room. **Switch model** uses approved fallbacks in order, or a ready alternative such as Gemini Neon or Claude Opus when no list is set. Providers that just failed are excluded until their reset or a manual retry when the reset is unknown. **Ask first** and **Pause** still apply.

In **Usage**, edit reserves to set **Max quota spend**. Zero disables the cap. Flywheel compares observed five-hour quota consumption with this per-provider limit between turns. A single turn can cross it. Account usage by other sessions can count, and providers without usable readings cannot be measured.

**Verification** lists checks observed in the lead's commands. A successful `&&` chain counts as one result. A pipeline ending in `tail` can hide a failure, so rerun the check directly for a reliable result. Edits invalidate earlier passes. A completion report pauses for review if any tracked check failed or is outdated. A passing verification command clears outdated results. Unresolved failures still block completion. A passing base command such as `pnpm test` clears narrower failures for that script in the same directory. Dismiss an irrelevant result with **×** to record the exception in Activity.

In **Duration**, enter a **Verification command** or choose a suggested project check. The field starts empty and clears after sending so a command cannot carry over to another run. When Build reports completion, the server runs the command in the thread’s workspace or worktree before sign-off. Only use trusted commands and repositories. A nonzero exit or five-minute timeout rejects completion and sends a short output excerpt to the lead. Four failed attempts or a spent budget pause the session. Consult skips this command.

Flywheel also pauses after two consecutive replies without a status or four consecutive iterations failing the same check. For manual sign-off in Build mode, start each requirement in your objective with `- [ ]`. Review each item, then choose **Accept and finish** or resume for more work.

### Run monitor (right panel)

While a session is active, a **Flywheel** section in the right-hand thread details panel (also toggled by the composer's **Flywheel** button) displays:

- Active profile, run state (`Iteration n` or `Iteration n/cap`, `Paused`, `Needs approval`, or `Ended`), time left (or elapsed runtime), objective, and status detail.
- **Pause** (after the current turn), **Resume**, **Stop** (lets any active turn finish), and **Clear** controls, plus inline **Switch** / **Pause** approval prompts when `Ask first` triggers a reserve-driven lead model switch.
- Collapsible **Agents** (the Lead plus delegated subagent threads with role, task, live status, and model badge), **Decisions** (per-iteration choices and `Why` reasons), and **Activity** logs.

Each iteration in **Activity** with a captured checkpoint has **Revert**. It restores the workspace to that iteration's checkpoint after you confirm, and pauses the session if it is running.

After a run ends, expand **Run summary** for completed iterations, active time, models, subagent count, observed checks, provider quota changes and linked pull requests when available.

### Desktop widget, tray and notifications

In the desktop app, a small floating wheel appears above other windows while any session is working, waiting for quota or needs you. It spins while sessions work, shows an amber ring when one needs you and pulses dimly while waiting for quota. Drag it anywhere; it snaps to nearby screen edges and remembers its place. Click it for the session list with Pause, Resume and Approve, the five-hour usage of connected providers, **Open Flywheel** and **Hide**. Turn it back on in **Settings → General** (**Floating Flywheel widget**) or from the tray.

While sessions are live, including with the main window closed, a tray icon offers **Open Flywheel**, **Show floating wheel** or **Hide floating wheel**, **Pause all sessions** and **Quit Flywheel**. When the main window is not focused, Flywheel sends a system notification when a session finishes, needs you, asks to approve a lead switch or is ready for acceptance. Clicking it opens that thread.

### Promptmaxxing

Clicking the wand button next to the composer's attach button expands a rough prompt into a structured, role-framed expert brief (`You are a senior ...`) matched to the active or auto-detected profile and autonomy mode. The popover lets you toggle and edit individual sections (`Role`, `Objective`, `Focus`, `Approach`, `Constraints`, `Verify`, and `Deliverable`) before applying. Promptmaxxing uses deterministic templates and makes no model call. When available, it includes the workspace package manager, check scripts, project instruction filenames and thread branch. You can edit these details before applying the brief.

## Everything else from T3 Code

Flywheel builds on [T3 Code](https://github.com/pingdotgg/t3code), inheriting its multi-provider web and Electron desktop GUI for coding agents (Codex, Claude Code, Cursor, OpenCode, Kiro, Pi, and ACP agents including Antigravity), git worktree isolation, diff review, source control and pull request workflows, integrated terminals, shared browser preview, cross-provider `delegate_task` subagent orchestration, and remote environments over LAN, SSH, or Tailscale.

## Build from source

### Prerequisites

- **Node.js `26.14.0`** and **pnpm `12.26.0`** (pinned in [`package.json`](./package.json) `engines` and `packageManager`), plus [Vite+](https://viteplus.dev/guide/) (`vp`, invoked by `prepare` and the dev runner; `vp` can also install the pinned Node version).
- At least one installed and signed-in coding agent CLI (for example Codex CLI or Claude Code).

### Run in development

On Windows PowerShell, enable git long paths when cloning:

```powershell
git clone -c core.longpaths=true https://github.com/tusharshaji/flywheel.git
cd flywheel
pnpm install
pnpm run dev
```

(On macOS and Linux, omit `-c core.longpaths=true`.)

- `pnpm run dev` starts the backend server and web UI. The `[dev-runner]` line shows the ports, and the server prints a `pairingUrl:` line to open in your browser.
- `pnpm run dev:desktop` runs the Electron desktop app in development (`pnpm run dev:server` and `pnpm run dev:web` run either side alone).

### Build the desktop app

Unsigned installers are written to `release/`:

- **Windows, quick path:** if Flywheel or T3 Code is already installed, `.\scripts\install-local.ps1` builds the installer without Rust or Visual Studio (it reuses the installed app's resource monitor), closes Flywheel after asking, installs the new build over it, and starts it again. Your data in `~/.flywheel/userdata` is kept. Add `-SkipInstall` to only build.
- **Windows (NSIS):** Install Rust (`rustup target add x86_64-pc-windows-msvc` or `aarch64-pc-windows-msvc`), Python 3, and Visual Studio Build Tools (Desktop development with C++, Windows SDK, MSVC build tools, and Spectre-mitigated libraries), then run:
  ```powershell
  pnpm run dist:desktop:win
  # Or target a single architecture: dist:desktop:win:x64 / dist:desktop:win:arm64
  ```
- **macOS (DMG):** Install Xcode Command Line Tools (`xcode-select --install`) and Rust, then run `pnpm run dist:desktop:dmg` (or `dist:desktop:dmg:arm64`, `dist:desktop:dmg:x64`).
- **Linux (AppImage):** Build on Linux with Rust, C/C++ build tools, `libsecret` dev headers, `pkg-config`, ImageMagick, and Electron runtime libraries (`gtk3`, `nss`, `alsa`, `gbm`; see [`docs/operations/00_development.md`](./docs/operations/00_development.md) for package names), then run `pnpm run dist:desktop:linux` (x64) or `pnpm run dist:desktop:artifact` with custom `--platform`, `--target`, and `--arch` flags.

### Publish a release

To publish a release, push a version tag such as `v0.2.0` (or run the **Flywheel release** workflow with a tag). [`flywheel-release.yml`](./.github/workflows/flywheel-release.yml) builds the Windows and macOS installers and attaches them to a GitHub Release, where the install commands find them.

## Running alongside T3 Code

Flywheel is isolated from T3 Code so both apps can stay installed and run side by side without touching `~/.t3`:

- **Data directory:** Defaults to `~/.flywheel` (dev-runner state lives in `~/.flywheel/dev`, and packaged app state lives in `~/.flywheel/userdata`). Set `FLYWHEEL_HOME` to override the desktop home directory (the standalone server CLI also accepts `--base-dir` or `T3CODE_HOME`). Linked git worktrees isolate dev state under `<worktree>/.t3`.
- **Desktop identity and links:** Uses desktop application ID `com.tusharshaji.flywheel`, a separate Electron `userData` profile directory, and `flywheel://` URL links (`flywheel-dev://` in development).
- **CLI command:** Packaged desktop builds install the `flywheel` command (`~/.flywheel/bin/flywheel`, or `flywheel.cmd` on Windows) with a Flywheel-only ownership marker, leaving T3 Code's `t3` command untouched.
- **Provider logins:** Providers that store credentials in their own CLI configuration (such as Codex in `~/.codex` and Claude Code in `~/.claude`) carry over automatically. Antigravity keeps a per-instance profile inside Flywheel's own state directory (`~/.flywheel/userdata/providers/antigravity/`), so each Antigravity instance needs its own sign-in in Flywheel.

## Staying up to date with upstream

Flywheel never pulls updates from T3 Code. Release builds on Windows update from this repository's GitHub Releases. On macOS (unsigned builds cannot update themselves) and for apps built locally with `install-local.ps1`, update by running the install command again, or by pulling source changes and rebuilding.

Upstream ([`pingdotgg/t3code`](https://github.com/pingdotgg/t3code)) is tracked in [`UPSTREAM.md`](./UPSTREAM.md). Because this fork started from a `v0.1.15` source snapshot rather than a shared git history, upstream updates are applied as 3-way diffs against the `upstream` git remote (`https://github.com/pingdotgg/t3code.git`):

```powershell
# Windows PowerShell (defaults to latest stable upstream tag, or pass a ref):
.\scripts\sync-upstream.ps1
.\scripts\sync-upstream.ps1 v0.1.16
```

```sh
# macOS, Linux, or Git Bash:
./scripts/sync-upstream.sh
./scripts/sync-upstream.sh v0.1.16
```

The scripts and weekly workflow run `node scripts/rebrand-flywheel.mjs` automatically. Rerun it after resolving conflicts, then check with `node scripts/rebrand-flywheel.mjs --check`. Neither local script commits or pushes automatically. Resolve any conflicts, verify `Last synced` in [`UPSTREAM.md`](./UPSTREAM.md), and commit manually.

Every Monday, the **Flywheel upstream sync** workflow ([`flywheel-upstream-sync.yml`](./.github/workflows/flywheel-upstream-sync.yml)) checks for a newer T3 Code release, applies it the same way on an `upstream-sync/<tag>` branch, commits any conflicts with their markers, and opens a pull request listing them. Resolve the conflicts, merge, then publish a Flywheel version. You can also run it by hand from the Actions tab with a specific tag. Opening the pull request needs **Settings → Actions → General → Allow GitHub Actions to create and approve pull requests**; without it, the workflow opens an issue that links the branch.

## Known limitations

- **Privacy and branding** — Flywheel disables server product analytics by default. Setting `T3CODE_TELEMETRY_ENABLED=true` opts in. T3 Connect, upstream links and integration identifiers retain their original names.
- **Platform testing:** Windows is the primary tested platform; macOS and Linux builds are inherited from upstream and less tested in this fork.
- **Mobile apps:** Both mobile clients show the live session status and iteration in the thread header. Use web or desktop to change session settings. Mobile builds are not published.
- **Project name:** Another project and existing trademarks use the name "Flywheel", so this fork's name may change.

## License and trademarks

Released under the [MIT License](./LICENSE):

- `Copyright (c) 2026 T3 Tools Inc.`
- `Copyright (c) 2026 tushar shaji`

Per [`TRADEMARK.md`](./TRADEMARK.md), the MIT License applies only to the source code and grants no rights to T3 Tools Inc. trademarks, wordmarks, logos, or brand assets (`T3 Code`, `T3 Connect`, `T3 Tools`). See [`NOTICE`](./NOTICE) for fork attribution and a summary of modified areas.
