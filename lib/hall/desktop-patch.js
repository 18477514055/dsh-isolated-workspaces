// Windows rc.4 hook points. Each inserted fragment is self-contained between two
// markers; uninstall never needs to infer or rewrite any of the original code.
export const REVISION = 5
export const BEGIN = '/* <<< dsh-workspaces:desktop-patch:start >>> */'
export const END = '/* <<< dsh-workspaces:desktop-patch:end >>> */'
const tag = `/* dsh-workspaces-patch-rev:${REVISION} */`
const wrap = code => `${BEGIN}${tag}${code}${END}`

// Pure in-memory Node 24 loader hook injected ONLY when falling back to official
// startup due to a broken/missing workspaces plugin or explicit official escape.
// Skips dsh-isolated-workspaces via official skippedBundles without touching
// profiles/desktop/package.json or disabling any other third-party plugin.
export const BYPASS_HOOK_SOURCE = [
  'import { registerHooks } from "node:module";',
  'const PKG = "dsh-isolated-workspaces";',
  'const STUB = "data:text/javascript,export const name=%22dsh-isolated-workspaces%22;export function apply(){}";',
  'registerHooks({',
  '  resolve(specifier, ctx, nextResolve) {',
  '    if (specifier === PKG || specifier.startsWith(PKG + "/")) return { url: STUB, shortCircuit: true };',
  '    return nextResolve(specifier, ctx);',
  '  },',
  '  load(url, ctx, nextLoad) {',
  '    const res = nextLoad(url, ctx);',
  '    if (url.endsWith("/@deepseek-ai/dsh-app-boot/lib/index.js") && res.source) {',
  '      const src = typeof res.source === "string" ? res.source : Buffer.from(res.source).toString("utf8");',
  '      const needle = "for (const packageName of bundles) try {";',
  '      if (src.includes(needle)) {',
  '        return { ...res, source: src.replace(needle, needle + " if (packageName === \x27dsh-isolated-workspaces\x27) throw new Error(\x27bypassed by desktop fallback\x27);") };',
  '      }',
  '    }',
  '    return res;',
  '  },',
  '});',
].join('\n')
export const BYPASS_HOOK_DATA_URL = `data:text/javascript;base64,${Buffer.from(BYPASS_HOOK_SOURCE, 'utf8').toString('base64')}`

export function assertDesktopBuild(pkg) {
  if (pkg?.name !== '@deepseek-ai/dsh-desktop' || pkg.version !== '0.3.0-rc.4' || pkg.main !== 'lib/main.js') {
    throw Error('独立大厅仅适配 @deepseek-ai/dsh-desktop 0.3.0-rc.4，未改动桌面。')
  }
}

export function stripPatchedSource(source, kind = 'main') {
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const block = `${esc(BEGIN)}[\\s\\S]*?${esc(END)}`
  if (source.split(BEGIN).length !== source.split(END).length) throw Error('桌面增强标记残缺，请用完整备份还原。')
  if (source.includes(`${BEGIN}/* dsh-workspaces-patch-rev:`)) {
    const stripped = source.replace(new RegExp(block, 'g'), '')
    if (stripped.includes(BEGIN) || stripped.includes(END)) throw Error('桌面增强标记顺序异常。')
    return stripped
  }
  // rev 1–3 put extra newlines outside the block. Inline tray fragments
  // must retain both their surrounding whitespace and the next menu item.
  if (kind === 'preload') {
    source = source.replace(new RegExp(`^${block}\\r?\\n\\r?\\n`), '')
    source = source.replace(new RegExp(`\\r?\\n\\r?\\n${block}\\r?\\n\\r?\\n$`), '')
  } else source = source.replace(new RegExp(`\\r?\\n${block}\\r?\\n`, 'g'), '')
  return source.replace(new RegExp(block, 'g'), '')
}

// Serialized into the sandboxed preload. No IPC transport or Electron module
// is exported. Renderer-supplied paths, origins and launch URLs are discarded.
function installBridge(el, kind) {
  const request = (action, ...args) => {
    if (kind === 'space' && !['list', 'refresh', 'tabs'].includes(action) &&
        !(action === 'main' && args[0] === 'status') && !navigator.userActivation?.isActive) {
      return Promise.reject(Error('请使用空间侧栏或托盘执行桌面操作。'))
    }
    return el.ipcRenderer.invoke('dsh-workspaces:hall', action, ...args)
  }
  const listen = (channel, callback) => {
    const onEvent = (_, value) => callback(value)
    el.ipcRenderer.on(channel, onEvent)
    return () => el.ipcRenderer.off(channel, onEvent)
  }
  const api = {
    kind,
    ...(kind === 'hall' && { ready: () => request('ready') }),
    list: () => request('list'),
    main: action => request('main', action),
    showHall: options => request('hall', options?.sidebarWidth),
    openSpace: (id, options) => request('open', id, options?.safeMode === true),
    closeSpace: id => request('close', id),
    reloadSpace: id => request('reload', id),
    onChange: callback => listen('dsh-workspaces:changed', callback),
  }
  el.contextBridge.exposeInMainWorld('dshHallShell', api)
  el.contextBridge.exposeInMainWorld('dshWorkspaceTabs', {
    isPatched: true,
    openOrFocus: tab => api.openSpace(tab?.id, tab),
    switchTo: id => id === 'main' ? api.main('start') : api.openSpace(id),
    openHall: () => api.showHall(),
    close: api.closeSpace,
    list: () => request('tabs'),
    requestReload: api.reloadSpace,
    onRequestReload: cb => listen('dsh-workspaces:request-reload', cb),
    onActiveChanged: cb => listen('dsh-workspaces:active-changed', cb),
    updateTraySpaces: () => request('refresh'),
    onTrayAction: cb => listen('dsh-workspaces:tray-action', cb),
  })
  if (kind === 'hall') listen('dsh-workspaces:navigate', detail => {
    window.dispatchEvent(new CustomEvent('dsh-hall-navigate', { detail }))
  })
  if (kind !== 'main') el.contextBridge.exposeInMainWorld('__DSH_HOST_PATHS__', { pathFor: file => el.webUtils.getPathForFile(file) })
}

export function patchPreloadSource(source, opts = {}) {
  if (!opts.force && source.includes(BEGIN + tag)) return { changed: false, source, cleanSource: null }
  const cleanSource = stripPatchedSource(source, 'preload')
  const snippet = wrap(`\n'use strict';\n{
    const mode = process.argv.find(v => /^--dsh-hall-view=(main|hall|space)$/.test(v));
    if (mode) {
      const kind = mode.slice(mode.indexOf('=') + 1);
      if (process.isMainFrame) (${installBridge.toString()})(require('electron'), kind);
      if (kind !== 'main') return;
    }
  }\n`)
  return { changed: true, source: snippet + cleanSource, cleanSource }
}

// Runs in the desktop main() closure. Only resolve the explicitly enabled
// bundle in this profile. No npm/global search path, renderer or URL input.
const connect = `
  if (process.env.DSH_HALL_OFF === '1' || process.argv.includes('--dsh-official-start')) {
    dshHallBypass = true;
  } else if (app.isPackaged && process.platform === 'win32' && tray && manifest.version === '0.3.0-rc.4' &&
      !raiseAfterUpdate) {
    try {
      const bundle = 'dsh-isolated-workspaces';
      const profile = JSON.parse(readFileSync(join(activeProject, 'package.json'), 'utf8'));
      const bundles = profile.dsh?.profile?.bundles;
      if (Array.isArray(bundles) && bundles.includes(bundle) && bundles.includes('@deepseek-ai/dsh-desktop-host')) {
        try {
          const root = realpathSync(join(activeProject, 'node_modules', bundle));
          if (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).name !== bundle) throw Error();
          const entry = realpathSync(join(root, 'lib', 'hall', 'desktop.js'));
          if (entry !== join(root, 'lib', 'hall', 'desktop.js')) throw Error();
          const { createDesktop } = await import(url.pathToFileURL(entry).href);
          dshHall = createDesktop({
            BrowserWindow, WebContentsView, ipcMain, session, dialog, appPreload,
            mainHome: resolveDshHome(), installAnchor: join(resources.dsh, 'package.json'), executablePath: resources.node,
            logsDir: app.getPath('logs'),
            mainWindow: () => mainWindow, primary: () => welcomeWindow ?? mainWindow,
            busy: () => quitting || shuttingDown || shellInstallerOwnsQuit || sessionEnding || requireCleanStop || recovery.active,
            blocked: () => isMandatory() || updateState.phase === 'installing' || Boolean(workspaceRecovery),
            mandatory: isMandatory, policyFocus: () => mandatoryUI?.focus(),
            closeWindow: hide => backgroundNotice.close(hide),
            sessionEnd: () => { sessionEnding = true; },
            relabel: () => tray?.relabel(), onFocus: automaticCheck,
            quit: () => app.quit(), locale: () => locale.id,
            facts: () => backend.host ? { pid: backend.host.pid, origin: new URL(hostUrl).origin } : null,
            async start(show) {
              if (!show) {
                startup ??= backend.start(async () => {
                  await Promise.all([manager.applyRelease(), prepareHostEnvironment()]);
                }).finally(() => { startup = void 0; });
                await startup;
              } else if (mainWindow && !mainWindow.isDestroyed() && backend.host) {
                const front = welcomeWindow ?? mainWindow;
                if (front.isMinimized()) front.restore();
                front.show(); front.focus();
              } else {
                mainWindow ??= createMainWindow();
                mandatoryUI?.sync();
                await reconcileBackend();
              }
            },
            async stop() {
              const stopping = backend.stop();
              stopAccount?.(); stopAccount = void 0;
              if (welcomeWindow && !welcomeWindow.isDestroyed()) welcomeWindow.destroy();
              if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy();
              enteredWorkspace = false;
              refreshApplicationMenu();
              try { await Promise.all([stopping, platformView.closeAndWait()]); }
              finally {
                navigation = hostUrl = hostCookie = welcomeBackend = previousAccountStatus = void 0;
                injections = []; analyticsEnabled = false;
              }
            },
          });
        } catch {
          dshHallBypass = true;
          console.warn('desktop: hall adapter unavailable, using official startup');
        }
      }
    } catch { console.warn('desktop: hall profile check unavailable, using official startup'); }
  }
  if (!dshHall) `

export function patchMainJsSource(source, opts = {}) {
  if (!opts.force && source.includes(BEGIN + tag)) return { changed: false, source, cleanSource: null }
  const cleanSource = stripPatchedSource(source, 'main')
  let out = cleanSource
  function insert(anchor, addition, after = false) {
    const index = out.indexOf(anchor)
    if (index < 0 || index !== out.lastIndexOf(anchor)) throw Error(`DSH rc.4 桌面锚点缺失或不唯一：${anchor}`)
    const point = index + (after ? anchor.length : 0)
    out = out.slice(0, point) + wrap(addition) + out.slice(point)
  }
  insert('async function main() {', '\n\tlet dshHall, dshHallBypass = false;', true)
  insert('const child = spawn(this.node, [', `\n\t\t\t...(this.options.bypassWorkspaces?.() ? ["--import", ${JSON.stringify(BYPASS_HOOK_DATA_URL)}] : []),`, true)
  insert('function createWindow(preload, show = false, primary = false', ', hallMain = false', true)
  insert('webviewTag: primary,', '\n\t\t\t...(hallMain ? {additionalArguments:["--dsh-hall-view=main"]} : {}),', true)
  insert('createWindow(appPreload, false, true', ', Boolean(dshHall)', true)
  insert('...hostEnvironment,', '\n\t\t\t\t...dshHall?.mainEnv,', true)
  insert('inspectPort: developmentHostInspectPort(development),', '\n\t\t\tquickStop: () => dshHall?.stopping && !requireCleanStop && !quitting,\n\t\t\tbypassWorkspaces: () => dshHallBypass,', true)
  insert('const graceful = await exitsWithin(exited, ', 'this.options.quickStop?.() ? 500 : ', true)
  insert('inspectQuit: () => host.inspectQuit(),', '\n\t\t\tget pid() { return host.child?.pid; },', true)
  insert('const currentDialogWindow = () => ', 'dshHall?.visibleWindow() ?? ', true)
  insert('label: messages.openApplication,\n\t\t\t\tclick: () => {\n\t\t\t\t\tthis.options.open();\n\t\t\t\t}\n\t\t\t},', '\n\t\t\t...(this.options.hall?.() ?? []),', true)
  insert('tray = new DesktopTray({', '\n\t\t\thall: () => dshHall?.menu(),', true)
  // The confirmation object is created before the adapter is resolved. Wrap
  // the getter lazily so that even a cold, Host-less quit inspects spaces.
  insert('backend.host?.inspectQuit()', 'dshHall ? dshHall.inspectQuit(backend.host?.inspectQuit()) : ')
  insert('mainWindow = createMainWindow();', connect)
  insert('await reconcileBackend().catch(() => void 0);', `if (dshHall) {
    try { await dshHall.boot(); }
    catch {
      console.warn('desktop: hall startup failed, using official startup');
      dshHallBypass = true;
      const failedHall = dshHall;
      dshHall = void 0;
      if (!quitting) mainWindow ??= createMainWindow();
      await failedHall.close(false).catch(() => {});
    }
  }
  if (!dshHall) `)
  insert('focusPrimaryWindow = () => {\n\t\tif (quitting) return;\n\t\tif (isMandatory()) {\n\t\t\tmandatoryUI?.focus();\n\t\t\treturn;\n\t\t}', '\n\t\tif (dshHall?.focusCurrent()) return;', true)
  insert('if (state.error !== "authentication-required") policyAuthenticationQueued = false;', '\n\t\t\tif (state.blocking && !wasBlocking) dshHall?.policy().catch(error => reportFatal(error, "main"));', true)
  insert('await workspaceRecovery;', '\n\t\tif (dshHall) await dshHall.ensureOfficial();', true)
  insert('updateJournal?.action("install-confirmed");', 'if (dshHall) { await dshHall.close(true); dshHall = void 0; }\n\t\t\t')
  insert('backend.close().then(async () => {', '...(dshHall ? [dshHall.close(true)] : []),\n\t\t\t')
  // With no official window, destroying the shell can otherwise dispatch a
  // second app.quit() before finishQuit's asynchronous cleanup has drained.
  insert('app.on("window-all-closed", () => {', '\n\t\tif (quitting && dshHall) return;', true)
  insert('if (!enteredWorkspace && !recovery.active) showWelcome()', 'if (dshHall && !enteredWorkspace) { dshHall.focusCurrent(); return; }\n\t\t\t')
  insert('if (enteredWorkspace || recovery.active) return;', 'if (dshHall?.stopping) return;\n\t\t\t\t')
  insert('window.on("focus", automaticCheck);', '\n\t\twindow.on("focus", () => dshHall?.mainFocused());', true)
  insert('await backend.start(async () => {', 'if (dshHall?.stopping) return;\n\t\t\t')
  insert('reportFatal(state.failure, "host");', 'dshHall?.failed("host", state.failure) || ')
  insert('updateJournal?.action("workspace-failed");', '\n\t\t\tif (dshHall?.failed("startup", error)) throw error;', true)
  insert('reportFatal(new Error(message), "web-boot");', 'dshHall?.failed("web-boot", message) || ')
  insert('reportFatal(/* @__PURE__ */ new Error(`Desktop page failed to load:', 'dshHall?.failed("renderer", `Desktop page failed to load: ${code} ${description}`) || ')
  insert('reportFatal(error, "renderer");', 'dshHall?.failed("renderer", error) || ')
  insert('reportFatal(/* @__PURE__ */ new Error(`Desktop renderer exited:', 'dshHall?.failed("renderer", `Desktop renderer exited: ${details.reason}`) || ')
  if (stripPatchedSource(out) !== cleanSource) throw Error('桌面适配器可逆校验失败。')
  return { changed: true, source: out, cleanSource }
}
