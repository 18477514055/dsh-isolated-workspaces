# Workspaces for DeepSeek Harness · 2.0.0

[简体中文](../README.md) · English · [npm](https://www.npmjs.com/package/dsh-isolated-workspaces) · [Changelog](../CHANGELOG.md) · [Report an issue](https://github.com/18477514055/dsh-isolated-workspaces/issues)

`dsh-isolated-workspaces` gives each project its own conversations, folders, models and tools in DeepSeek Harness (DSH). For example, connect build tools to a development workspace and give a documentation workspace just the resources it needs for writing. Both can work at once. **Workspace Hall** shows which conversations need your input and where something went wrong.

- **Working on a project?** Create a workspace and choose which resources to share and which to copy.
- **Repeating a workflow?** Use templates for settings and personal roles for working methods. Set collaboration permissions separately.
- **Trying a plugin or a model workflow?** Run a project or a desktop replica in Labs before changing your everyday setup.

## Install and start your first conversation

The [package manifest](../package.json) declares DSH `>=0.3.0-rc.1 <0.4.0-0` and Node.js `>=20.0.0`. The desktop adapter and desktop replicas have additional Windows requirements.

1. In the **main DSH app**, use the plugin manager to install and enable the npm package `dsh-isolated-workspaces`. Reload or restart if prompted. You do not need to install it in every project.
2. In the sidebar, choose **Workspaces → Open Workspace Hall → Create Workspace**. Select **Quick create**, enter a name and pick an existing project folder. This creates a Normal workspace with no accounts or models selected. Choose **Custom setup** to set isolation, permissions or resources before creating it.
3. The Hall highlights the new workspace. Select **Open** to start it. Inside the workspace, open **Workspace settings → Models & accounts**, authorize your account as needed, select an available model and save. Restart that workspace if the notice says the change applies on next start.
4. Start a conversation and try: “Look at the top level of this project without making changes. Which three files would you read first, and why?” Check that the files belong to the project you selected before adding more tools or folders.

**Optional Windows desktop adapter:** You can open the Hall from the sidebar and switch workspaces without a patch. To start in the standalone Hall, use tray controls or quit Main separately, refresh **Workspace plugin settings → Desktop patch diagnostics**. If Install or Update is available, review the changes and confirm. When you see “Restart required”, quit fully from the tray and reopen DSH. See [Desktop integration and recovery](hall-desktop.md).

## Upgrading from 1.8

Save your work and back up important settings. Update the same package in Main's plugin manager. If you use **Check for updates** in the standalone Hall instead, review the version and interruption notice first: installation starts or restarts Main. Do not run both update methods at once. Fully quit and reopen the desktop app, then check three things:

- **Access & features:** Individual switches replace the Classic/Studio choice. Review outbound and inbound permissions, roles, context, knowledge and workflows in each workspace. Existing workspaces may retain earlier access settings. Check inbound access in isolated workspaces in particular.
- **Companion plugins:** [Session Axis](https://www.npmjs.com/package/dsh-session-axis) and the [project ledger](https://github.com/18477514055/dsh-ledger-memory) now install separately. If needed, follow the distribution link in the feature panel. Once the source is verified, check that the feature is enabled for the intended instance and save. A detected installation does not mean the plugin has loaded.
- **Desktop adapter:** If you used the adapter, refresh patch diagnostics. Update only when offered. If a conflict appears, check the diagnostics rather than overwriting files. See [Updates and rollback](hall-update.md).

## Choose what to share and who can collaborate

| Mode | Choose it for | Defaults for new workspaces |
|---|---|---|
| Normal | Reusing selected resources from Main or shared MCP servers | Manage outbound, Allow management inbound, status visible |
| Isolated | Independent resource copies and local accounts, without Main's shared MCP pool | Manage outbound, Closed inbound, status hidden |

**Isolation does not turn off collaboration in both directions.** In **Details → Access & features**, choose what the workspace may initiate and what it accepts. For example, to send a review from Development to Documentation, Development must allow outbound collaboration and Documentation must accept it. To work alone, choose “Self only” outbound and “Closed” inbound. Advanced permissions can narrow a tier, not expand it. Status visibility is separate.

Open the **Cross-workspace team board** to see delegations, shared tasks and reviews. Delegated conversations cannot approve requests or pass on privileges. Handle changes across instances in the originating conversation. The target's tool restrictions and host approvals still apply. Two workspaces pointing at the same folder edit the same files. Use separate working copies for independent edits.

**Reuse settings:** A template prefills an editable form. Copying a workspace requires a new folder and leaves private credentials and chats behind. When you **Apply template** to an existing workspace, review New attachments, Turn on, Turn off and Skipped. A template can turn off a local resource that is already on, but it does not replace the runtime mode, permissions, existing parameters or shared sources. Save before leaving settings. Discarding a draft does not undo completed installations or authorizations.

## Resources, roles and monitoring

| Goal | Where to start | What to check |
|---|---|---|
| Add an MCP server or skill | In **Resource Center → Public pool**, choose a resource and attach it to the target instance. | Visibility, attachment, enablement, live status and permission to call a tool in this chat are separate. Independent copies start without source settings, data or credentials. |
| Pause or update a resource | Check attachments and update options on the resource row. | Disabling one attachment affects only that instance. Stopping a shared service affects others. Automatic updates start off. Check monitoring history for results. |
| Reuse a review method | In **Personal roles**, add a name and instructions. Enable roles in the workspace's **Access & features**, then select the role in a chat. | Try “List findings with file locations before suggesting changes.” It applies on the next send, without changing models, tools or permissions. Main chats do not use roles. New chats and forks start without one; continuing a chat keeps its choice. |
| Find work that needs attention | Look for Needs input, Unread, Failed and Working in the Hall. | Counts refer to conversations. Select an indicator to locate the workspace. Check process status separately; missing metrics do not mean idle. |
| Investigate a missing tool or startup failure | Check incidents, approvals and configuration conflicts in **Monitoring Center**. **Tools** distinguishes disabled tools and permission limits from connection failures. | Tool diagnostics query running instances only. A successful action is not a verified recovery. Use [Workspace Diagnostics](hall-doctor.md) to check again and export a sanitized report. |

## Labs: run a check you can verify

In the local Hall, open **Labs → New lab**. Choose **Minimal kernel**, give it a name, create it and start it. Expand **Tasks and file queue**, enter `你好` and select **Run task**. Look for `"count": 2` in the tool result. Then choose **Verify current instance → Read report**. The example uses an offline character counter. `offline-demo` does not mean a model is connected.

Choose a different starting point as needed:

- **Blank project:** Supply your own entry point and configuration to connect a model or design a task workflow. There is no bundled example or desktop window.
- **Desktop replica:** Requires a compatible unpacked Windows desktop installation, its runtime and more than 2 GiB of free space before creation. You can include the workspace plugin, a session bridge, supported installed plugins and selected interface settings. Accounts, chats and projects are not copied. Open the running replica's window from the standalone Hall. After closing it, refresh and select Stop. The workspace plugin check covers creating, starting and stopping a workspace in the replica, not the native tray, updater or entire desktop shell.
- **External project:** A read-only reference runs from a temporary copy. In-place development may change the originals. Removing the registration leaves the external project on disk.

**Who can manage labs:** Direct conversations in Main and in workspaces with full management access and lab permissions can use `workspaces_lab`. Management is not tied to the conversation that created the lab. Delegated chats, subagents and automated tasks do not use this entry point. External applications require separate interactive authorization per app and lab. Review or revoke it under **External grants**. Exports, short-command registration and permanent cleanup still require confirmation where applicable.

**What a check proves:** Stop a managed lab, take a snapshot, edit, start it and repeat the same check. Back up external projects separately. Reports cover only the behaviors listed. Source comparisons cover only selected items. Snapshots cover eligible text files, and archived labs still take up disk space. A lab is not a VM or an operating-system sandbox. Run only trusted projects and plugins, and keep production secrets out.

See [Labs and local CLI](hall-lab.md) and [Local model examples](hall-lab-model.md).

## Further reading (Chinese)

- [Instances and resources](hall-instances.md) · [Shared services](hall-services.md) · [Online extensions](hall-online.md) · [Lifecycle](hall-owner.md)
- [Peer control](hall-peer.md) · [Roles](hall-role.md) · [Team reviews](studio-teams.md) · [Settings subscriptions](studio-subscriptions.md) · [Migration](studio-portable.md)
- [Dashboard](studio-dashboard.md) · [Presets](studio-presets.md) · [Flows](studio-flows.md) · [Context and knowledge](studio-knowledge.md) · [Design](../DESIGN_SYSTEM.md)

## Run offline tests from source

For contributors only. From the repository root, use a network connection to install dependencies and download and verify the public test fixtures:

```sh
npm install --ignore-scripts --legacy-peer-deps --no-package-lock
npm run test:fixtures
```

The fixtures are for tests only and do not ship with the plugin. Once setup is complete, run these suites offline:

```sh
npm test
npm run test:panels
```

Full desktop regression tests require a suitable local installation. Historical regression tests also require archived versions. Neither suite is part of public CI.

[MIT license](../LICENSE)
