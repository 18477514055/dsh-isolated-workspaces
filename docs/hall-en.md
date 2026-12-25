# Workspaces for DeepSeek Harness (`dsh-isolated-workspaces`)

[简体中文](../README.md) · English · [npm](https://www.npmjs.com/package/dsh-isolated-workspaces) · [Changelog](../CHANGELOG.md)

> **v1.8.0** — Direct Public Resource Pool install & standalone hosting (6 kinds, 4 entry paths, canonical lineage, `0600` isolated secrets & interactive OAuth 2.1), Desktop Adapter v6 (single-line tail hook + in-memory `acorn` AST weaving + zero-touch `preload-app.cjs` & `package.json` + multi-patch coexistence), unified unpatched UI, peer workspaces, bundled Session Hub 1.3.0, and Monitoring Center Main App Rescue.

Run projects in separate DeepSeek Harness (DSH) workspaces with independent chat histories, multi-root directory sandboxes, resource policies and optional enhancements. Switch between **English** and **Simplified Chinese** at any time in **Workspace Hall** or **Workspace Settings**.

---

## Highlights

### Peer Instances, Four Creation Paths & Opt-in Enhancements

- **Four creation paths:** **Quick** (blank models/accounts, copies supported official preferences once), **Custom** (merge matching plugins, skills, JS tools and model names from one or more workspaces without copying credentials or grants), **Template**, and **Copy existing workspace** (reselect project folder; no private credentials or chats copied).
- **Independent experience and runtime modes:**
  - **Classic (default)** keeps the standard DSH interface; **Studio** enables roles, a customizable home page, native preset recipes, workflows and context/knowledge controls per workspace.
  - **Normal (default)** reuses selected main-app plugins and the shared MCP pool with local-first credential fallback; **Isolated** uses separate asset copies, credential snapshots and dedicated ports (`18800+`) with zero shared proxy bridges. Migrate between Normal and Isolated in either direction.
- **Per-instance policies:** Configure outbound collaboration (three tiers) and inbound protection/stealth independently. Disabling an enhancement preserves its data. Official settings added in a workspace survive restarts and profile regeneration. See [Instances and Resource Center](hall-instances.md).

### Public Resource Pool Direct Install, Per-Resource Settings & Online Extensions

- **Direct Pool Install & Standalone Hosting (new in v1.8.0):** Install all 6 resource kinds (**plugins, MCP servers, skills, JS tools, presets, prompts**) directly into the public Resource Pool with zero workspace bindings and standalone storage outside any workspace. Supports **4 entry paths**: online install (DSH community / npm / MCP Registry / GitHub), local import (physical copy with opt-in `--ignore-scripts` dependency install, read-only `devLink`, or paste), manual definition, and dedicated AI tool `workspaces_pool_install` (`collab`+ normal and isolated spaces with mandatory one-time native approval).
- **Lineage Fingerprint, `0600` Secrets & Interactive OAuth 2.1:** Canonical lineage distinguishes same-origin version upgrades from same-name collisions (`LINEAGE_CONFLICT`, hard-refused without overwriting). Pool MCP `env`/`headers` live in `0600` `resource-pool/mcp-secrets.json` (blind `secretHandle` only for AI); interactive OAuth 2.1 grants live in `0600` `resource-pool/mcp-oauth.json` with loopback callback, PKCE/DCR/custom options, background refresh, and zero token copying to `independent` spaces. Pool stdio MCP defaults `cwd` to `resource-pool/runtime/<safeName>`; shared pool plugins link via `dshPoolPlugins` with fail-closed tamper checks (`POOL_PLUGIN_CORRUPT`); deleting/archiving a space purges its pool bindings; templates/copies replay `poolBindings`; Doctor audits pool health and exports redacted manifests.
- **Resource Center:** Browse **All resources**, **Shared pool**, and **Instance resources** from Workspace Hall. Separate publication, attachment, enabled state, online status and session grants. Migrate legacy shared plugin links with verifiable backups and conflict-aware rollback. Compatible pool MCP servers declaring `capabilities.experimental["dsh/instance-scope"].version = 1` support per-instance configuration over one shared process.
- **Separate settings pages:** Plugins, MCP servers, skills, JavaScript tools and models & providers each have dedicated wide pages (up to 1504px), with main allowlists above and workspace-only items below.
- **Online installs:** Browse and install from the DSH community index, npm, MCP Registry and public GitHub repositories directly into a workspace (including multi-file skill folders and isolated dependencies), with digest-verified offline rollback to the previous version. See [Online extensions](hall-online.md#english).
- **Selective plugin settings sync:** Copy one, several or all supported plugin settings from the main app in either runtime mode without copying chat histories or clobbering existing private directories.

### Desktop Adapter v6 (Single-Line Tail Hook + AST Weaving), Coexistence & Main App Rescue

Unpatched and patched desktop views now share the same unified hall launcher and sidebar chooser. With the optional [Windows desktop integration (v6 / rev.6)](hall-desktop.md):

- **Single-line tail hook + in-memory AST weaving + zero-touch `preload-app.cjs` (v1.8.0):** Reduces disk edits from 31 fragments across 2 files to a single self-contained bootstrap hook at the end of `lib/main.js`. Both `package.json` and `lib/preload-app.cjs` remain completely untouched (`preload-bridge.cjs` loads via Electron 44 `session.registerPreloadScript` under `sandbox: true`). Full weaving logic lives inside the plugin (`v6-weaver.js` + `v6-boot.js` with `acorn` AST semantic matching and source-hash caching), so plugin upgrades never require repatching DSH, newer compatible DSH versions work without version locks, and unpacked installations coexist cleanly with other heavy desktop patches without false conflicts (supporting lossless rev.1–rev.5 migration and one-click rebase).
- **Zero-disk-write single-plugin fallback:** If `dsh-isolated-workspaces` is damaged, missing, or fails to boot the standalone hall (or when launched with `--dsh-official-start` / `DSH_HALL_OFF=1`), the built-in tail hook injects a self-contained in-memory Node 24 loader hook that bypasses **only** `dsh-isolated-workspaces` through official `skippedBundles`. It never edits `profiles/desktop/package.json` on disk and keeps all other third-party plugins intact.
- **Monitoring Center & AI-free Main App Rescue:** Formerly Approvals & History, **Monitoring Center** surfaces main-app startup/runtime failures and profile corruption alongside cross-workspace events. Its built-in **Main App Rescue** tab works without any AI model: inspect redacted desktop crash reports and `pnpm.log`, disable or re-enable individual third-party plugins (official `@deepseek-ai/*` bundles are protected, with automatic pre-change backups), restore profile/lockfile backups reversibly, and retry launching the main app.
- **Workspaces survive main-profile corruption:** Even if the main `profiles/desktop/package.json` or `cordis.patch.yml` is corrupted, existing Normal and Isolated workspaces fall back to booting directly from their last valid `profiles/web/` profile without overwriting snapshots or losing plugins.
- **Independent lifecycle:** Choose **Workspace Hall first** or **Main app first**, quit the main app while keeping running workspaces alive (with automatic temporary shared MCP fallback via [the standalone owner](hall-owner.md) and [shared services](hall-services.md)), and manage workspaces from the system tray.

### Reusable Roles, Bundled Session Hub 1.3.0 & Studio

- **Reusable roles:** Full-page wizard and editor (no modal dialogs), live catalog pull from the main app or any workspace, multi-workspace assignments and per-workspace overrides. Selecting a role in an existing chat affects only subsequent model requests and never rewrites history, model or preset. Preference matching uses explicit rules, not embeddings. See [Roles](hall-role.md).
- **Bundled Session Hub 1.3.0:** Tool gate, prompt palette, preset switcher, subagent router (with per-delegation reasoning effort), model search and optional unified composer entry. Yields automatically to an external `dsh-session-hub` enabled in **that specific instance**.
- **Studio & cross-workspace tools:** Customizable [Home](studio-dashboard.md), [Presets & Toolbox](studio-presets.md), [Flows & Skills](studio-flows.md), [Context & Knowledge](studio-knowledge.md), [Team Board & Blind Reviews](studio-teams.md), [Settings Subscriptions](studio-subscriptions.md), and [Selective Migration](studio-portable.md).

### AI Orchestration, Peer Controls, Large-History Search & Security

- **23 main orchestration tools + 8 workspace tools:** Full lifecycle control, direct public pool install (`workspaces_pool_install`), Resource Center (`workspaces_resources`), template overwrite, custom provider discovery and official model hot-sync, parallel delegation (`workspaces_delegate` with model/effort/preset/plan/team controls, `steer`, `fork`, `wait_any`/`wait_all`).
- **One-time human-approved peer controls:** When the desktop hall is running, workspaces with full control plane can request 15 main-equivalent tools targeting `main`, `self`, or another workspace ID, each gated by a native hall confirmation dialog. See [Peer controls & history search](hall-peer.md#english).
- **Streaming large-history search:** Off-thread multi-frame Zstd reader supporting bare UUID lookup across workspaces, pagination and corrupt-archive detection.
- **Masked secret vault & fail-closed approvals:** Collect API keys and tokens via native Windows masked dialogs without exposing plaintext to models or logs (`secretHandle`, zeroed on use or TTL expiry). Writing extensions to the main profile requires explicit one-time approval.
- **Workspace Diagnostics:** Read-only facts, skipped-check reporting, fault IDs and sanitized exports without silent auto-repairs. See [Diagnostics](hall-doctor.md).

---

## Install

Back up `~/.dsh/profiles/desktop` and plugin data, fully quit DSH, then install `dsh-isolated-workspaces` from the DSH plugin manager or run in `~/.dsh/profiles/desktop`:

```sh
pnpm add dsh-isolated-workspaces
```

Verify that `dsh.profile.bundles` includes `dsh-isolated-workspaces`, then restart DSH.

For a local source link:

```powershell
git clone https://github.com/18477514055/dsh-isolated-workspaces.git
cd dsh-isolated-workspaces
npm install --legacy-peer-deps --ignore-scripts
node tools/install-to-desktop.mjs
```

### Optional Windows Desktop Integration (v6 / rev.6)

The plugin works without modifying DSH. To enable native `WebContentsView`, Workspace Hall first startup, tray controls and v6 single-line bootstrap with multi-patch coexistence, fully close DSH and run in the plugin directory:

```powershell
node tools/patch-desktop.mjs --status
node tools/patch-desktop.mjs
# Revert cleanly (restores stock app.asar or marker-strips unpacked main.js):
node tools/unpatch-desktop.mjs
```

Emergency official startup (skips this plugin while keeping all other plugins): launch `"DeepSeek Harness.exe" --dsh-official-start` or set `DSH_HALL_OFF=1`.

---

## Compatibility & Testing

- **DSH:** `>=0.3.0-rc.1 <0.4.0-0` (verified on Windows `0.3.0-rc.4` and `0.3.0-rc.5` for both `app.asar` and unpacked `resources/app` layouts).
- **Node.js:** `>=20.0.0` (Node 24 recommended for development and full test runs).
- **Tests:** Run `npm test`, `npm run test:roles`, `npm run test:studio`, `npm run test:hall`, `npm run test:panels`, or `npm run test:desktop` on Windows. All tests run inside temporary directories without touching `~/.dsh`.

[MIT License](../LICENSE)
