/**
 * Electron 44 `WebContentsView` 多标签页桌面增强补丁工具（幂等 + 自动备份 + SHA-256 校验）。
 *
 * 依据 P0-01 实测结论设计：
 * 1. 自动校验 Electron Fuse #4（EnableEmbeddedAsarIntegrityValidation），若未来版本开启则自动拒绝修改；
 * 2. 首次打补丁自动整份备份原版 `app.asar` 到 `_backup/app.asar.orig` 并记录 SHA-256；
 * 3. 采用精确 4 字节对齐 Chromium Pickle 格式读写 ASAR（无需任何第三方依赖，保留全部 unpacked 条目与原二进制数据）；
 * 4. 向 `lib/main.js` 注入自包含 `WebContentsView` 多标签页管理器（y=40 让出 Windows 标题栏，persist: 分区，resize 联动）；
 *    向 `lib/preload-app.cjs` 注入 `window.dshWorkspaceTabs` 桥接对象；
 * 5. 支持 `--target <asarPath>` 与 `--backup-dir <dir>` 供隔离副本干跑测试。
 *
 * 用法：
 *   node tools/patch-desktop.mjs                     # 对本机安装版打补丁（请先退出 DSH 桌面端）
 *   node tools/patch-desktop.mjs --status            # 仅检查当前补丁与 Fuse 状态（绝对只读）
 *   node tools/patch-desktop.mjs --target <副本asar> # 对指定副本打补丁
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const PLUGIN_ROOT = path.resolve(__dirname, '..')

export const PATCH_MARKER_START = '/* <<< dsh-workspaces:desktop-patch:start >>> */'
export const PATCH_MARKER_END = '/* <<< dsh-workspaces:desktop-patch:end >>> */'
const PATCH_REVISION = 3
const PATCH_REV_MARKER = `/* dsh-workspaces-patch-rev:${PATCH_REVISION} */`
const FUSE_SENTINEL = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX', 'ascii')

export function defaultDesktopPaths() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
  const appDir = path.join(localAppData, 'Programs', 'DeepSeek Harness')
  const resourcesDir = path.join(appDir, 'resources')
  return {
    appDir,
    exePath: path.join(appDir, 'DeepSeek Harness.exe'),
    resourcesDir,
    unpackedAppDir: path.join(resourcesDir, 'app'),
    asarPath: path.join(resourcesDir, 'app.asar'),
    backupDir: path.join(PLUGIN_ROOT, '_backup'),
  }
}

/**
 * 解析当前桌面补丁目标模式：
 * - `unpacked`：已解包目录 `resources/app`（如安装了 dsh-purge-community 并应用宿主补丁后的常见布局），
 *   直接修补 `lib/main.js` 与 `lib/preload-app.cjs`，绝不改写 `app.asar`（避免破坏 Purge 的 signedSidecars 校验）。
 * - `asar`：官方密封 `resources/app.asar` 归档布局。
 */
export function resolvePatchTarget(opts = {}) {
  const defaults = defaultDesktopPaths()
  if (opts.appDir) {
    const dir = path.resolve(opts.appDir)
    return { mode: 'unpacked', targetPath: dir, unpackedAppDir: dir, asarPath: null }
  }
  if (opts.asarPath) {
    const p = path.resolve(opts.asarPath)
    try {
      if (fs.existsSync(p) && fs.statSync(p).isDirectory()) {
        return { mode: 'unpacked', targetPath: p, unpackedAppDir: p, asarPath: null }
      }
    } catch {}
    return { mode: 'asar', targetPath: p, asarPath: p, unpackedAppDir: null }
  }

  const hasAsarFile = (() => {
    try {
      return fs.existsSync(defaults.asarPath) && fs.statSync(defaults.asarPath).isFile()
    } catch {
      return false
    }
  })()
  const hasUnpackedMain = fs.existsSync(path.join(defaults.unpackedAppDir, 'lib', 'main.js'))

  if (hasUnpackedMain && !hasAsarFile) {
    return {
      mode: 'unpacked',
      targetPath: defaults.unpackedAppDir,
      unpackedAppDir: defaults.unpackedAppDir,
      asarPath: defaults.asarPath,
    }
  }
  if (hasAsarFile) {
    return {
      mode: 'asar',
      targetPath: defaults.asarPath,
      asarPath: defaults.asarPath,
      unpackedAppDir: defaults.unpackedAppDir,
    }
  }
  if (hasUnpackedMain) {
    return {
      mode: 'unpacked',
      targetPath: defaults.unpackedAppDir,
      unpackedAppDir: defaults.unpackedAppDir,
      asarPath: defaults.asarPath,
    }
  }
  return {
    mode: 'asar',
    targetPath: defaults.asarPath,
    asarPath: defaults.asarPath,
    unpackedAppDir: defaults.unpackedAppDir,
  }
}

/**
 * 流式计算大文件 SHA-256。
 */
export function sha256File(filePath) {
  const hash = crypto.createHash('sha256')
  const fd = fs.openSync(filePath, 'r')
  const buf = Buffer.alloc(4 * 1024 * 1024)
  try {
    let bytesRead
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead))
    }
  } finally {
    fs.closeSync(fd)
  }
  return hash.digest('hex')
}

/**
 * 读取 Electron 可执行文件的 Fuse #4（EnableEmbeddedAsarIntegrityValidation）位。
 */
export function inspectElectronAsarIntegrityFuse(exePath) {
  if (!exePath || !fs.existsSync(exePath)) {
    return { checked: false, reason: 'exe not found' }
  }
  const buf = fs.readFileSync(exePath)
  const idx = buf.indexOf(FUSE_SENTINEL)
  if (idx === -1) return { checked: false, reason: 'fuse sentinel not found' }
  const version = buf[idx + FUSE_SENTINEL.length]
  const count = buf[idx + FUSE_SENTINEL.length + 1]
  const bitsStart = idx + FUSE_SENTINEL.length + 2
  const bits = buf.subarray(bitsStart, bitsStart + count).toString('ascii')
  // Fuse #4 = EnableEmbeddedAsarIntegrityValidation ('1' 开启，'0' 关闭)
  const integrityEnabled = bits[4] === '1'
  return {
    checked: true,
    version,
    count,
    bits,
    integrityEnabled,
  }
}

/**
 * 读取 ASAR 头结构与数据区起始偏移（精确 4 字节 Pickle 对齐：`dataOffset = 8 + headerPickleSize`）。
 */
export function readAsarHeader(asarPath) {
  const fd = fs.openSync(asarPath, 'r')
  try {
    const head = Buffer.alloc(16)
    fs.readSync(fd, head, 0, 16, 0)
    const headerPickleSize = head.readUInt32LE(4)
    const headerStrSize = head.readUInt32LE(12)
    const headerBuf = Buffer.alloc(headerStrSize)
    fs.readSync(fd, headerBuf, 0, headerStrSize, 16)
    const header = JSON.parse(headerBuf.toString('utf8'))
    const dataOffset = 8 + headerPickleSize
    return { header, dataOffset, headerPickleSize }
  } finally {
    fs.closeSync(fd)
  }
}

/**
 * 从 ASAR 中读取单个文件的 UTF-8 文本。
 */
export function readAsarEntryUtf8(asarPath, relPath) {
  const { header, dataOffset } = readAsarHeader(asarPath)
  let node = header
  for (const seg of relPath.split('/')) {
    node = node?.files?.[seg]
  }
  if (!node || node.offset === undefined) {
    throw new Error(`ASAR 中未找到条目: ${relPath}`)
  }
  const fd = fs.openSync(asarPath, 'r')
  try {
    const buf = Buffer.alloc(node.size)
    fs.readSync(fd, buf, 0, node.size, dataOffset + Number(node.offset))
    return buf.toString('utf8')
  } finally {
    fs.closeSync(fd)
  }
}

/**
 * 编码 Chromium Pickle ASAR 头并按新文件内容重写 ASAR（保留全部未改文件与 unpacked 条目，无外部依赖）。
 * @param {string} srcAsar 原 ASAR 路径
 * @param {string} destAsar 输出 ASAR 路径（临时文件）
 * @param {Map<string, Buffer>} replacements 相对路径 -> 新内容 Buffer
 */
export function rewriteAsarWithReplacements(srcAsar, destAsar, replacements) {
  const { header: origHeader, dataOffset: origDataOffset } = readAsarHeader(srcAsar)
  const newHeader = structuredClone(origHeader)

  // 收集原文件复制任务与新文件写入任务，重新顺序分配 offset
  const writePlan = [] // { type: 'copy', origOffset, size } | { type: 'buf', buf }
  let nextOffset = 0

  function walk(node, prefix) {
    if (!node || !node.files) return
    for (const key of Object.keys(node.files)) {
      const child = node.files[key]
      const rel = prefix ? `${prefix}/${key}` : key
      if (child.files) {
        walk(child, rel)
      } else if (child.unpacked) {
        // unpacked 文件不占 ASAR 数据区，原样保留
        continue
      } else if (child.link !== undefined) {
        // symlink 条目无数据区
        continue
      } else {
        if (replacements.has(rel)) {
          const buf = replacements.get(rel)
          child.offset = String(nextOffset)
          child.size = buf.length
          if (child.integrity) {
            // 同步刷新 integrity 块哈希（若原条目带有 integrity 字段）
            const digest = crypto.createHash('sha256').update(buf).digest('hex')
            child.integrity = {
              algorithm: 'SHA256',
              hash: digest,
              blockSize: 4 * 1024 * 1024,
              blocks: [digest],
            }
          }
          writePlan.push({ type: 'buf', buf })
          nextOffset += buf.length
        } else {
          const origOff = Number(child.offset)
          child.offset = String(nextOffset)
          writePlan.push({ type: 'copy', origOffset: origOff, size: child.size })
          nextOffset += child.size
        }
      }
    }
  }
  walk(newHeader, '')

  // 构造严格 4 字节对齐的 Chromium Pickle ASAR 头
  const jsonBuf = Buffer.from(JSON.stringify(newHeader), 'utf8')
  const alignedStrLen = (jsonBuf.length + 3) & ~3
  const padLen = alignedStrLen - jsonBuf.length
  const innerPicklePayloadSize = 4 + alignedStrLen // uint32(strLen) + aligned string
  const outerPicklePayloadSize = 4 + innerPicklePayloadSize // uint32(innerSize) + innerPickle

  const headerPrefix = Buffer.alloc(16)
  headerPrefix.writeUInt32LE(4, 0)                      // outer pickle header size = 4
  headerPrefix.writeUInt32LE(outerPicklePayloadSize, 4) // outer pickle payload size
  headerPrefix.writeUInt32LE(innerPicklePayloadSize, 8) // inner pickle payload size
  headerPrefix.writeUInt32LE(jsonBuf.length, 12)        // exact UTF-8 byte length of JSON string

  const srcFd = fs.openSync(srcAsar, 'r')
  const outFd = fs.openSync(destAsar, 'w')
  const copyBuf = Buffer.alloc(4 * 1024 * 1024)
  try {
    fs.writeSync(outFd, headerPrefix)
    fs.writeSync(outFd, jsonBuf)
    if (padLen > 0) fs.writeSync(outFd, Buffer.alloc(padLen))

    for (const item of writePlan) {
      if (item.type === 'buf') {
        fs.writeSync(outFd, item.buf)
      } else if (item.size > 0) {
        let remaining = item.size
        let pos = origDataOffset + item.origOffset
        while (remaining > 0) {
          const chunkLen = Math.min(remaining, copyBuf.length)
          const read = fs.readSync(srcFd, copyBuf, 0, chunkLen, pos)
          if (read <= 0) throw new Error(`读取原 ASAR 数据提前结束 (pos=${pos})`)
          fs.writeSync(outFd, copyBuf, 0, read)
          remaining -= read
          pos += read
        }
      }
    }
  } finally {
    fs.closeSync(srcFd)
    fs.closeSync(outFd)
  }
}

/** 注入 lib/main.js 的多标签 WebContentsView 管理器代码 */
const MAIN_INJECTION_SNIPPET = `
${PATCH_MARKER_START}
${PATCH_REV_MARKER}
;(function installDshWorkspacesTabs() {
	const WS_TITLEBAR_H = process.platform === "win32" ? 40 : 0;
	const wsViews = new Map();
	let wsActiveId = "main";
	let wsBoundWindow = null;

	function wsNotifyActive() {
		try {
			if (mainWindow && !mainWindow.isDestroyed()) {
				mainWindow.webContents.send("dsh-workspaces:active-changed", wsActiveId);
			}
		} catch {}
	}

	function wsLayoutActive() {
		if (!mainWindow || mainWindow.isDestroyed()) return;
		const [w, h] = mainWindow.getContentSize();
		const top = mainWindow.isFullScreen() ? 0 : WS_TITLEBAR_H;
		const bounds = { x: 0, y: top, width: Math.max(100, w), height: Math.max(100, h - top) };
		for (const [id, entry] of wsViews.entries()) {
			const visible = id === wsActiveId;
			try {
				if (visible) {
					if (!entry.attached) {
						mainWindow.contentView.addChildView(entry.view);
						entry.attached = true;
					}
					entry.view.setBounds(bounds);
					entry.view.setVisible(true);
					entry.view.webContents.focus();
				} else {
					entry.view.setVisible(false);
					entry.view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
					if (entry.attached) {
						mainWindow.contentView.removeChildView(entry.view);
						entry.attached = false;
					}
				}
			} catch {}
		}
		if (wsActiveId === "main") {
			try { mainWindow.webContents.focus(); } catch {}
		}
	}

	function wsBindWindow() {
		if (!mainWindow || mainWindow.isDestroyed() || wsBoundWindow === mainWindow) return;
		wsBoundWindow = mainWindow;
		mainWindow.on("resize", wsLayoutActive);
		mainWindow.on("enter-full-screen", wsLayoutActive);
		mainWindow.on("leave-full-screen", wsLayoutActive);
		mainWindow.on("closed", () => {
			for (const entry of wsViews.values()) {
				try { entry.view.webContents.destroy(); } catch {}
			}
			wsViews.clear();
		});
	}

	ipcMain.handle("dsh-workspaces:tabs:open", (_event, tab) => {
		if (!mainWindow || mainWindow.isDestroyed()) throw new Error("mainWindow unavailable");
		if (!tab || !tab.id || !tab.launchUrl) throw new Error("invalid workspace tab payload");
		wsBindWindow();
		let entry = wsViews.get(tab.id);
		if (!entry) {
			const partition = "persist:dsh-space-" + String(tab.id).replace(/[^a-zA-Z0-9_-]/g, "_");
			const spaceSession = session.fromPartition(partition);
			// 放行空间内语音输入麦克风与剪贴板权限
			spaceSession.setPermissionRequestHandler((_wc, permission, callback) => {
				callback(permission === "media" || permission === "audioCapture" || permission === "clipboard-read" || permission === "clipboard-sanitized-write");
			});
			spaceSession.setPermissionCheckHandler((_wc, permission) => {
				return permission === "media" || permission === "audioCapture" || permission === "clipboard-read" || permission === "clipboard-sanitized-write";
			});
			const view = new WebContentsView({
				webPreferences: {
					partition,
					contextIsolation: true,
					nodeIntegration: false,
					sandbox: true,
					preload: join(app.getAppPath(), "lib", "preload-app.cjs"),
					additionalArguments: ["--dsh-space-view=1"],
				},
			});
			mainWindow.contentView.addChildView(view);
			entry = { id: tab.id, view, launchUrl: tab.launchUrl, attached: true };
			wsViews.set(tab.id, entry);
			void view.webContents.loadURL(tab.launchUrl);
		} else if (entry.launchUrl !== tab.launchUrl) {
			entry.launchUrl = tab.launchUrl;
			void entry.view.webContents.loadURL(tab.launchUrl);
		}
		wsActiveId = tab.id;
		wsLayoutActive();
		wsNotifyActive();
		return { ok: true, activeId: wsActiveId };
	});

	ipcMain.handle("dsh-workspaces:tabs:switch", (_event, tabId) => {
		wsBindWindow();
		wsActiveId = tabId || "main";
		wsLayoutActive();
		wsNotifyActive();
		return { ok: true, activeId: wsActiveId };
	});

	ipcMain.handle("dsh-workspaces:tabs:close", (_event, spaceId) => {
		const entry = wsViews.get(spaceId);
		if (entry) {
			try { if (entry.attached) mainWindow?.contentView?.removeChildView(entry.view); } catch {}
			try { entry.view.webContents.destroy(); } catch {}
			wsViews.delete(spaceId);
		}
		if (wsActiveId === spaceId) wsActiveId = "main";
		wsLayoutActive();
		wsNotifyActive();
		return { ok: true, activeId: wsActiveId };
	});

	ipcMain.handle("dsh-workspaces:tabs:list", () => {
		return { ok: true, activeId: wsActiveId, openIds: [...wsViews.keys()] };
	});
	ipcMain.handle("dsh-workspaces:tabs:open-hall", () => {
		wsBindWindow();
		wsActiveId = "main";
		wsLayoutActive();
		wsNotifyActive();
		try { mainWindow?.webContents?.send("dsh-workspaces:open-hall"); } catch {}
		return { ok: true };
	});
	ipcMain.handle("dsh-workspaces:tabs:request-reload", (_event, spaceId) => {
		wsBindWindow();
		try { mainWindow?.webContents?.send("dsh-workspaces:request-reload", spaceId); } catch {}
		return { ok: true };
	});

	// ── 系统托盘右键菜单：工作空间列表与自由开关（支持启动/切换/关闭，关闭前走活跃与定时任务提醒） ──
	let wsTraySpaces = [];
	function wsDispatchTrayAction(action, spaceId) {
		try {
			if (mainWindow && !mainWindow.isDestroyed()) {
				if (action === "open" || action === "open-hall") {
					try { mainWindow.show(); mainWindow.focus(); } catch {}
				}
				mainWindow.webContents.send("dsh-workspaces:tray-action", { action, spaceId: spaceId || null });
			}
		} catch {}
	}
	globalThis.__dshWorkspacesTrayMenu = () => {
		const list = Array.isArray(wsTraySpaces) ? wsTraySpaces : [];
		const activeCount = list.filter((s) => s && (s.state === "running" || s.state === "keepalive")).length;
		const submenu = [];
		if (list.length === 0) {
			submenu.push({
				label: "暂无工作空间（打开大厅创建）",
				click: () => wsDispatchTrayAction("open-hall", null),
			});
		} else {
			for (const sp of list) {
				const running = sp.state === "running" || sp.state === "keepalive";
				const dot = sp.state === "running" ? "●" : (sp.state === "keepalive" ? "◐" : "○");
				const suffix = sp.state === "running"
					? "（运行中）"
					: (sp.state === "keepalive" ? (sp.keepAlive ? "（常驻）" : "（后台保活）") : "（已停止）");
				const isoTag = sp.isolationMode === "isolated" ? " [隔离]" : "";
				submenu.push({
					label: dot + " " + String(sp.name || sp.id) + isoTag + suffix,
					submenu: running
						? [
							{ label: "↗ 切换到该工作空间", click: () => wsDispatchTrayAction("open", sp.id) },
							{ label: "⏹ 关闭该工作空间", click: () => wsDispatchTrayAction("stop", sp.id) },
						]
						: [
							{ label: "▶ 启动并打开", click: () => wsDispatchTrayAction("open", sp.id) },
							{ label: "▶ 仅在后台启动", click: () => wsDispatchTrayAction("start-bg", sp.id) },
						],
				});
			}
			submenu.push({ type: "separator" });
			submenu.push({
				label: "打开工作空间大厅",
				click: () => wsDispatchTrayAction("open-hall", null),
			});
		}
		return [
			{ type: "separator" },
			{
				label: "工作空间 (" + activeCount + "/" + list.length + ")",
				submenu,
			},
		];
	};
	ipcMain.handle("dsh-workspaces:tray:update-spaces", (_event, spaces) => {
		wsTraySpaces = Array.isArray(spaces)
			? spaces.filter((s) => s && s.id && !s.archived).map((s) => ({
				id: String(s.id),
				name: String(s.name || s.id),
				state: String(s.state || "stopped"),
				keepAlive: Boolean(s.keepAlive),
				isolationMode: s.isolationMode === "isolated" ? "isolated" : "normal",
			}))
			: [];
		try { globalThis.__dshWorkspacesTrayInstance?.relabel?.(); } catch {}
		return { ok: true, count: wsTraySpaces.length };
	});
})();
${PATCH_MARKER_END}
`

/** 注入 lib/preload-app.cjs 的 window.dshWorkspaceTabs 桥接代码 */
const PRELOAD_INJECTION_SNIPPET = `
${PATCH_MARKER_START}
${PATCH_REV_MARKER}
try {
	electron.contextBridge.exposeInMainWorld("dshWorkspaceTabs", {
		isPatched: true,
		openOrFocus: (tab) => electron.ipcRenderer.invoke("dsh-workspaces:tabs:open", tab),
		switchTo: (tabId) => electron.ipcRenderer.invoke("dsh-workspaces:tabs:switch", tabId),
		close: (spaceId) => electron.ipcRenderer.invoke("dsh-workspaces:tabs:close", spaceId),
		list: () => electron.ipcRenderer.invoke("dsh-workspaces:tabs:list"),
		openHall: () => electron.ipcRenderer.invoke("dsh-workspaces:tabs:open-hall"),
		requestReload: (spaceId) => electron.ipcRenderer.invoke("dsh-workspaces:tabs:request-reload", spaceId),
		onOpenHall: (cb) => {
			const h = () => { try { cb(); } catch {} };
			electron.ipcRenderer.on("dsh-workspaces:open-hall", h);
			return () => electron.ipcRenderer.off("dsh-workspaces:open-hall", h);
		},
		onActiveChanged: (cb) => {
			const h = (_ev, activeId) => { try { cb(activeId); } catch {} };
			electron.ipcRenderer.on("dsh-workspaces:active-changed", h);
			return () => electron.ipcRenderer.off("dsh-workspaces:active-changed", h);
		},
		onRequestReload: (cb) => {
			const h = (_ev, spaceId) => { try { cb(spaceId); } catch {} };
			electron.ipcRenderer.on("dsh-workspaces:request-reload", h);
			return () => electron.ipcRenderer.off("dsh-workspaces:request-reload", h);
		},
		updateTraySpaces: (spaces) => electron.ipcRenderer.invoke("dsh-workspaces:tray:update-spaces", spaces),
		onTrayAction: (cb) => {
			const h = (_ev, payload) => { try { cb(payload); } catch {} };
			electron.ipcRenderer.on("dsh-workspaces:tray-action", h);
			return () => electron.ipcRenderer.off("dsh-workspaces:tray-action", h);
		},
	});
} catch {}
${PATCH_MARKER_END}
`

/**
 * 清除源码中旧版注入的补丁块（支持跨版本平滑原地升级补丁，还原干净宿主源码）。
 */
export function stripPatchedSource(source, kind = 'main') {
  let out = String(source || '')
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const startRe = esc(PATCH_MARKER_START)
  const endRe = esc(PATCH_MARKER_END)

  if (kind === 'preload') {
    // 顶部空间早退守卫（紧跟 \n\n）
    out = out.replace(new RegExp(`^${startRe}[\\s\\S]*?${endRe}\\r?\\n\\r?\\n`), '')
    // 尾部桥接块（前有 \n\n，后有 \n\n）
    out = out.replace(new RegExp(`\\r?\\n\\r?\\n${startRe}[\\s\\S]*?${endRe}\\r?\\n\\r?\\n$`), '')
  }

  // 清除主块及带标记的行内托盘钩子
  out = out.replace(new RegExp(`\\r?\\n?${startRe}[\\s\\S]*?${endRe}\\r?\\n?`, 'g'), (match) => {
    // 若前后均为紧贴换行，避免误吞原代码换行
    return ''
  })
  return out
}

/**
 * 将补丁幂等注入 `lib/main.js` 源码；若检测到旧版补丁自动先剥离再注入新版。
 */
export function patchMainJsSource(source, opts = {}) {
  const force = Boolean(opts.force)
  if (source.includes(PATCH_MARKER_START)) {
    if (!force && source.includes(PATCH_REV_MARKER)) {
      return { changed: false, source, cleanSource: null }
    }
    source = stripPatchedSource(source, 'main')
  }
  const cleanSource = source
  const anchor = 'ipcMain.handle(DESKTOP_IPC.browserRelease, (event, lease) => {'
  const idx = source.indexOf(anchor)
  if (idx === -1) {
    throw new Error('未在 lib/main.js 中找到预期锚点（DSH 版本可能已变动）')
  }
  // 找到该 handler 的结束 `});`
  const closeIdx = source.indexOf('});', idx)
  if (closeIdx === -1) throw new Error('无法定位 browserRelease 结束位置')
  const insertAt = closeIdx + 3
  let next = source.slice(0, insertAt) + MAIN_INJECTION_SNIPPET + source.slice(insertAt)

  // 顺手挂钩 DesktopTray：注册全局实例引用并在右键菜单模板中动态展开「工作空间」自由开关子菜单
  const trayCtorAnchor = 'this.relabel();\n\t}'
  const trayClassIdx = next.indexOf('var DesktopTray = class')
  if (trayClassIdx !== -1) {
    const relabelCallIdx = next.indexOf(trayCtorAnchor, trayClassIdx)
    if (relabelCallIdx !== -1 && relabelCallIdx - trayClassIdx < 800) {
      const trayInstHook = `${PATCH_MARKER_START}globalThis.__dshWorkspacesTrayInstance = this;\n\t\t${PATCH_MARKER_END}`
      next = `${next.slice(0, relabelCallIdx)}${trayInstHook}${next.slice(relabelCallIdx)}`
    }
    const trayMenuAnchor = '{\n\t\t\t\tlabel: messages.openApplication,\n\t\t\t\tclick: () => {\n\t\t\t\t\tthis.options.open();\n\t\t\t\t}\n\t\t\t},'
    const menuIdx = next.indexOf(trayMenuAnchor, trayClassIdx)
    if (menuIdx !== -1 && menuIdx - trayClassIdx < 1800) {
      const mEnd = menuIdx + trayMenuAnchor.length
      const trayInject = `${PATCH_MARKER_START}\n\t\t\t...(typeof globalThis.__dshWorkspacesTrayMenu === "function" ? globalThis.__dshWorkspacesTrayMenu(this) : []),${PATCH_MARKER_END}`
      next = next.slice(0, mEnd) + trayInject + next.slice(mEnd)
    }
  }

  return { changed: true, source: next, cleanSource }
}

/** 注入 lib/preload-app.cjs 的空间专用早期返回守卫（避免给 http://127.0.0.1 空间暴露残缺 window.dshDesktop 触发 dsh-client-shortcuts 报错） */
const PRELOAD_SPACE_GUARD_SNIPPET = `${PATCH_MARKER_START}
if (process.argv.includes("--dsh-space-view=1")) {
	try {
		const _el = require("electron");
		_el.contextBridge.exposeInMainWorld("dshWorkspaceTabs", {
			isPatched: true,
			openOrFocus: (tab) => _el.ipcRenderer.invoke("dsh-workspaces:tabs:open", tab),
			switchTo: (tabId) => _el.ipcRenderer.invoke("dsh-workspaces:tabs:switch", tabId),
			close: (spaceId) => _el.ipcRenderer.invoke("dsh-workspaces:tabs:close", spaceId),
			list: () => _el.ipcRenderer.invoke("dsh-workspaces:tabs:list"),
			openHall: () => _el.ipcRenderer.invoke("dsh-workspaces:tabs:open-hall"),
			requestReload: (spaceId) => _el.ipcRenderer.invoke("dsh-workspaces:tabs:request-reload", spaceId),
		});
		_el.contextBridge.exposeInMainWorld("__DSH_HOST_PATHS__", {
			pathFor: (file) => _el.webUtils.getPathForFile(file),
		});
	} catch {}
	return;
}
${PATCH_MARKER_END}
`

/**
 * 将补丁幂等注入 `lib/preload-app.cjs` 源码：
 * 1. 空间视图（--dsh-space-view=1）走顶部早期返回，仅暴露 window.dshWorkspaceTabs 与 __DSH_HOST_PATHS__，
 *    绝不暴露残缺的 window.dshDesktop（防止 dsh-client-shortcuts 报 Desktop keyboard bridge unavailable）；
 * 2. 主窗口正常执行全部 preload-app.cjs 并在末尾暴露 window.dshWorkspaceTabs。
 */
export function patchPreloadSource(source, opts = {}) {
  const force = Boolean(opts.force)
  if (source.includes(PATCH_MARKER_START)) {
    if (!force && source.includes(PATCH_REV_MARKER)) {
      return { changed: false, source, cleanSource: null }
    }
    source = stripPatchedSource(source, 'preload')
  }
  const cleanSource = source
  const next = `${PRELOAD_SPACE_GUARD_SNIPPET}\n${source}\n${PRELOAD_INJECTION_SNIPPET}\n`
  return { changed: true, source: next, cleanSource }
}

/**
 * 执行补丁安装（自动兼容已解包 `resources/app` 与密封 `app.asar` 双模式；含 Fuse 校验、跨版本升级、自动备份、SHA-256 清单、原子替换）。
 */
export function applyDesktopPatch(opts = {}) {
  const defaults = defaultDesktopPaths()
  const target = resolvePatchTarget(opts)
  const exePath = opts.exePath !== undefined ? opts.exePath : defaults.exePath
  const backupDir = path.resolve(opts.backupDir || defaults.backupDir)
  const force = Boolean(opts.force)

  // ── 分支 A：已解包目录 resources/app 模式（与 dsh-purge-community 天然共存，不改写 app.asar） ──
  if (target.mode === 'unpacked') {
    const appDir = target.targetPath
    const mainPath = path.join(appDir, 'lib', 'main.js')
    const prePath = path.join(appDir, 'lib', 'preload-app.cjs')
    if (!fs.existsSync(mainPath) || !fs.existsSync(prePath)) {
      throw new Error(`未在解包目录中找到 lib/main.js 或 lib/preload-app.cjs: ${appDir}`)
    }

    const mainSrc = fs.readFileSync(mainPath, 'utf8')
    const preSrc = fs.readFileSync(prePath, 'utf8')
    const wasAlreadyPatched = mainSrc.includes(PATCH_MARKER_START) || preSrc.includes(PATCH_MARKER_START)
    const patchedMain = patchMainJsSource(mainSrc, { force })
    const patchedPre = patchPreloadSource(preSrc, { force })

    if (!patchedMain.changed && !patchedPre.changed) {
      return { ok: true, mode: 'unpacked', alreadyPatched: true, patchRevision: PATCH_REVISION, appDir, targetPath: appDir }
    }

    fs.mkdirSync(backupDir, { recursive: true })
    const unpackedOrigDir = path.join(backupDir, 'unpacked-orig')
    fs.mkdirSync(unpackedOrigDir, { recursive: true })
    const stateFile = path.join(backupDir, 'patch-state.json')
    const prevState = fs.existsSync(stateFile)
      ? (() => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')) } catch { return {} } })()
      : {}

    const writeAtomicUtf8 = (dest, content) => {
      const tmp = `${dest}.dshws-patch-${process.pid}.tmp`
      fs.writeFileSync(tmp, content, 'utf8')
      fs.renameSync(tmp, dest)
    }

    const mainClean = patchedMain.cleanSource ?? stripPatchedSource(mainSrc, 'main')
    const preClean = patchedPre.cleanSource ?? stripPatchedSource(preSrc, 'preload')
    const bakMain = path.join(unpackedOrigDir, 'main.js')
    const bakPre = path.join(unpackedOrigDir, 'preload-app.cjs')

    if (!wasAlreadyPatched || !fs.existsSync(bakMain)) {
      writeAtomicUtf8(bakMain, mainClean)
    }
    if (!wasAlreadyPatched || !fs.existsSync(bakPre)) {
      writeAtomicUtf8(bakPre, preClean)
    }

    const origMainSha = sha256File(bakMain)
    const origPreSha = sha256File(bakPre)

    if (patchedMain.changed) writeAtomicUtf8(mainPath, patchedMain.source)
    if (patchedPre.changed) writeAtomicUtf8(prePath, patchedPre.source)

    const patchedMainSha = sha256File(mainPath)
    const patchedPreSha = sha256File(prePath)

    const state = {
      ...prevState,
      version: 2,
      mode: 'unpacked',
      patchRevision: PATCH_REVISION,
      patchedAt: new Date().toISOString(),
      appDir,
      unpackedOrigDir,
      files: {
        'lib/main.js': { originalSha256: origMainSha, patchedSha256: patchedMainSha },
        'lib/preload-app.cjs': { originalSha256: origPreSha, patchedSha256: patchedPreSha },
      },
    }
    fs.writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`, 'utf8')

    return {
      ok: true,
      mode: 'unpacked',
      alreadyPatched: false,
      upgradedFromPrevious: wasAlreadyPatched,
      targetPath: appDir,
      ...state,
    }
  }

  // ── 分支 B：官方密封 app.asar 模式 ──
  const asarPath = target.targetPath
  if (!fs.existsSync(asarPath)) {
    throw new Error(`未找到目标 app.asar 或解包目录 resources/app: ${asarPath}`)
  }

  if (exePath && fs.existsSync(exePath)) {
    const fuse = inspectElectronAsarIntegrityFuse(exePath)
    if (fuse.checked && fuse.integrityEnabled) {
      throw new Error(
        `检测到当前 Electron 已开启 Fuse #4 (EnableEmbeddedAsarIntegrityValidation=1)，`
        + `修改 app.asar 会导致客户端拒绝启动。请直接使用零补丁 <webview> 模式。`,
      )
    }
  }

  const mainSrc = readAsarEntryUtf8(asarPath, 'lib/main.js')
  const preSrc = readAsarEntryUtf8(asarPath, 'lib/preload-app.cjs')
  const wasAlreadyPatched = mainSrc.includes(PATCH_MARKER_START) || preSrc.includes(PATCH_MARKER_START)
  const patchedMain = patchMainJsSource(mainSrc, { force })
  const patchedPre = patchPreloadSource(preSrc, { force })

  if (!patchedMain.changed && !patchedPre.changed) {
    return { ok: true, mode: 'asar', alreadyPatched: true, patchRevision: PATCH_REVISION, asarPath, targetPath: asarPath }
  }

  fs.mkdirSync(backupDir, { recursive: true })
  const backupAsar = path.join(backupDir, 'app.asar.orig')
  const stateFile = path.join(backupDir, 'patch-state.json')
  const prevState = fs.existsSync(stateFile)
    ? (() => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')) } catch { return {} } })()
    : {}

  let origHash
  if (!wasAlreadyPatched) {
    // 当前 app.asar 是干净原版（例如刚升级 DSH 新版）：同步更新原版备份以防保留旧版本备份
    origHash = sha256File(asarPath)
    const needBackup = !fs.existsSync(backupAsar) || sha256File(backupAsar) !== origHash
    if (needBackup) {
      const tmpBak = `${backupAsar}.tmp-${process.pid}`
      fs.copyFileSync(asarPath, tmpBak)
      fs.renameSync(tmpBak, backupAsar)
    }
  } else {
    // 原地升级旧版补丁：若备份缺失或与当前 DSH 版本原哈希不符，则用剥离旧补丁后的纯净版本重建备份
    const backupExists = fs.existsSync(backupAsar)
    const backupHash = backupExists ? sha256File(backupAsar) : null
    if (backupExists && prevState.originalSha256 && backupHash === prevState.originalSha256) {
      origHash = backupHash
    } else {
      const tmpClean = `${backupAsar}.clean-${process.pid}.tmp`
      const cleanReplacements = new Map([
        ['lib/main.js', Buffer.from(patchedMain.cleanSource ?? stripPatchedSource(mainSrc, 'main'), 'utf8')],
        ['lib/preload-app.cjs', Buffer.from(patchedPre.cleanSource ?? stripPatchedSource(preSrc, 'preload'), 'utf8')],
      ])
      rewriteAsarWithReplacements(asarPath, tmpClean, cleanReplacements)
      origHash = sha256File(tmpClean)
      fs.renameSync(tmpClean, backupAsar)
    }
  }

  const tmpAsar = `${asarPath}.dshws-patch-${process.pid}.tmp`
  const replacements = new Map([
    ['lib/main.js', Buffer.from(patchedMain.source, 'utf8')],
    ['lib/preload-app.cjs', Buffer.from(patchedPre.source, 'utf8')],
  ])
  rewriteAsarWithReplacements(asarPath, tmpAsar, replacements)

  const patchedHash = sha256File(tmpAsar)
  fs.renameSync(tmpAsar, asarPath)

  const state = {
    version: 2,
    mode: 'asar',
    patchRevision: PATCH_REVISION,
    patchedAt: new Date().toISOString(),
    asarPath,
    backupAsar,
    originalSha256: origHash,
    patchedSha256: patchedHash,
  }
  fs.writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`, 'utf8')

  return { ok: true, mode: 'asar', alreadyPatched: false, upgradedFromPrevious: wasAlreadyPatched, targetPath: asarPath, ...state }
}

/**
 * 只读检查当前补丁与 Fuse 状态（自动识别解包目录 `resources/app` 与密封 `app.asar`）。
 */
export function checkDesktopPatchStatus(opts = {}) {
  const defaults = defaultDesktopPaths()
  const target = resolvePatchTarget(opts)
  const exePath = opts.exePath !== undefined ? opts.exePath : defaults.exePath
  const fuse = inspectElectronAsarIntegrityFuse(exePath)
  let exists = false
  let patched = false
  let patchRevision = 0
  if (target.mode === 'unpacked') {
    const mainPath = path.join(target.targetPath, 'lib', 'main.js')
    exists = fs.existsSync(mainPath)
    if (exists) {
      const mainSrc = fs.readFileSync(mainPath, 'utf8')
      patched = mainSrc.includes(PATCH_MARKER_START)
      if (patched) {
        const m = mainSrc.match(/dsh-workspaces-patch-rev:(\d+)/)
        patchRevision = m ? Number(m[1]) : 1
      }
    }
  } else {
    exists = fs.existsSync(target.targetPath)
    if (exists) {
      const mainSrc = readAsarEntryUtf8(target.targetPath, 'lib/main.js')
      patched = mainSrc.includes(PATCH_MARKER_START)
      if (patched) {
        const m = mainSrc.match(/dsh-workspaces-patch-rev:(\d+)/)
        patchRevision = m ? Number(m[1]) : 1
      }
    }
  }
  return {
    mode: target.mode,
    targetPath: target.targetPath,
    asarPath: target.asarPath || defaults.asarPath,
    appDir: target.unpackedAppDir || defaults.unpackedAppDir,
    exists,
    patched,
    patchRevision,
    latestRevision: PATCH_REVISION,
    needsUpgrade: patched && patchRevision < PATCH_REVISION,
    fuse,
  }
}

// CLI 入口
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const args = process.argv.slice(2)
  const statusOnly = args.includes('--status')
  const force = args.includes('--force')
  const targetIdx = args.indexOf('--target')
  const backupIdx = args.indexOf('--backup-dir')
  const opts = {
    force,
    ...(targetIdx >= 0 && args[targetIdx + 1] ? { asarPath: args[targetIdx + 1], exePath: null } : {}),
    ...(backupIdx >= 0 && args[backupIdx + 1] ? { backupDir: args[backupIdx + 1] } : {}),
  }
  if (statusOnly) {
    console.log(JSON.stringify(checkDesktopPatchStatus(opts), null, 2))
  } else {
    const res = applyDesktopPatch(opts)
    console.log(JSON.stringify(res, null, 2))
  }
}
