# Workspaces for DeepSeek Harness

[简体中文](../README.md) · English · [npm](https://www.npmjs.com/package/dsh-isolated-workspaces) · [Release notes](../CHANGELOG.md)

Run projects in separate DeepSeek Harness (DSH) workspaces. Each workspace has its own chat history, working directories, settings and resource policies. Use **Workspace Hall** to start, inspect or switch workspaces and to manage roles shared across projects.

## Install

Install `dsh-isolated-workspaces` from the DSH plugin manager. For a manual installation, back up the desktop profile and plugin data, fully quit the app, then run the following in the desktop profile directory (normally `~/.dsh/profiles/desktop`):

```sh
pnpm add dsh-isolated-workspaces
```

Make sure `dsh.profile.bundles` includes `dsh-isolated-workspaces`. Restart DSH and select **Workspaces** in the sidebar. A development link may still point to an older checkout; extracting an archive does not change that link.

For a source installation, clone the repository, run `npm install --legacy-peer-deps --ignore-scripts` in the checkout and use `node tools/install-to-desktop.mjs` to install a local link. Keep the checkout in place. Remove the link with `node tools/install-to-desktop.mjs --uninstall`.

**Language:** Use **EN / 中文** in the hall or Workspace Settings. The initial choice follows the browser language. A manual choice is saved per origin, so local windows on different ports can have different preferences. The tray and native dialogs follow the desktop or operating system locale. Switching interface language does not rewrite chats, role text, identifiers, third-party content or original logs.

## Create your first workspace

1. Choose **Create Workspace**, enter a name and select a primary directory. Add other directories only if the workspace needs read and write access to them.
2. Choose the experience and runtime independently:

   | Setting | What it changes |
   | --- | --- |
   | Classic (default) | Keeps the standard chat experience and pauses role features. |
   | Studio | Enables roles, a customizable home page, preset recipes, flows and knowledge controls. |
   | Normal | Reuses selected plugins and the shared MCP pool. Workspace credentials take priority over a read-only fallback. |
   | Isolated | Uses separate assets and ports. By default, credentials are copied at creation and then read locally. Disable the initial snapshot if you want an empty credential store. |

3. Review the plugin, MCP, model, skill and tool allowlists. A workspace can connect directly to an MCP server; a direct connection takes precedence over a shared server of the same name. Use **Models & providers** for workspace-specific providers and model discovery.
4. Start the workspace. Reload it when prompted after configuration changes. Check active chats, jobs and schedules before stopping it. Keep-alive can leave it running after its view closes.

## Roles and workflows

- **Create a role:** Start with a name, a built-in template, a copy or a draft. Apply defaults from the main app or an existing workspace. Choose models, reasoning levels, fallback routes, presets and dependencies from available resources. The standalone hall can use a cached inventory or local declarations without starting the main app. Refresh after the main app starts if entries are missing.
- **Manage roles:** Edit the base role, review effective settings, assign it to workspaces and set local overrides. Resource requirements are not grants. A role cannot expand the workspace allowlist. Classic mode retains saved roles without applying them.
- **Chat:** Open the role page from the input area and return to the same chat. Only a new chat can adopt a role's default model and preset. An existing chat keeps its history and selections. Review preference and experience entries before accepting them. Matching uses explicit rules, not embeddings or a conversation index.
- **Studio:** Build preset recipes, create reusable workflows, review context budgets and knowledge sources, and configure the home page. The bundled Session Hub yields to a separately enabled copy in that workspace, not to one installed only in the main app.
- **Cross-workspace collaboration:** Use the team board for task dependencies, assignments and handoffs. Review material before sharing it. Settings subscriptions, reviews without roles and selective migration are available independently of Studio.

## Sharing, privacy and recovery

A **local template** can include private settings, preset files and environment data. Applying one to an existing workspace takes a snapshot and preserves its directories, chats and ledger. A **shareable template** is deliberately narrower: it contains runtime choices and selected resource IDs, not environment values, private configuration, provider URLs, directory bindings or prompt text. Inspect resource names before sharing. Reconfigure local services on the destination.

Use **Workspace Diagnostics** to inspect findings and skipped checks. Standard checks do not start workspaces or repair them. Active checks require an explicit choice and can contact a model or MCP service. Export a limited report for sharing; use the fault ID to review detailed evidence locally. Role packages include the author's text. Migration archives can contain plaintext chats and project material. Treat both as private until reviewed.

Use masked secret input on Windows instead of pasting credentials into chats. Installing extensions into the main profile from a workspace requires explicit approval. Removing a workspace moves its configuration to the trash, not its project files.

## Automation

The main app provides 21 management tools. For example:

```js
workspaces_list({includeMetrics:false})
workspaces_catalog({kind:'models'})
workspaces_sessions({action:'roles',roleAction:'list'})
workspaces_sessions({action:'roles',roleAction:'create',rolePlan:{role:{name:'Reviewer',description:'Check claims against sources.'}}})
workspaces_sessions({action:'studio',studioModule:'teams',studioArgs:{action:'describe'}})
```

Use `workspaces_delegate` to create, fork or continue a chat and `workspaces_delegate_status` to follow its progress. Continuing a chat retains its model. A role alias is a handle to a chat, not a role definition. Inside a workspace, use `workspace_inspect`, `workspace_catalog`, `workspace_context`, `workspace_dirs`, `workspace_whitelist`, `workspace_extensions` and `workspace_secret_input`.

## Optional Windows desktop integration

The plugin works without patching DSH. The optional desktop integration adds native views, tray controls and the option to open Workspace Hall first. Check compatibility with your installed DSH build and back up the desktop installation first. In the plugin directory, `node tools/patch-desktop.mjs --status` is read-only. With DSH fully closed, use `node tools/patch-desktop.mjs` to apply or `node tools/unpatch-desktop.mjs` to remove the integration. Do not overwrite files modified by other integrations.

**Quit main app only** keeps managed workspaces running but may interrupt main-app jobs and borrowed services. Normal **Quit** closes all managed processes. Before downgrading, switch chats using custom presets back to built-in presets, quit DSH, remove the optional integration and restore the matching package and profile backup.

## Compatibility and development

DSH `>=0.3.0-rc.1 <0.4.0-0`; Node.js 20 or later. Windows is the primary desktop target. Some features require services in newer DSH builds. macOS and Linux support is best effort. Use Node.js 24 for development. After installing development dependencies, run `npm test`, `npm run test:hall` and `npm run test:panels`. The full Windows suite (`npm run test:desktop`) requires an installed DSH desktop runtime. Set `DSH_TEST_BROWSER` to a Playwright module path and `DSH_TEST_CHROME` to a Chromium executable for browser tests.

[MIT license](../LICENSE)
