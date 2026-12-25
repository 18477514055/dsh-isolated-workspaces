// No Electron, PowerShell, desktop installation, or real secrets are needed.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { createDesktop } from '../lib/hall/desktop.js'
import { nativeLanguage, nativeText } from '../lib/native-language.js'
import { createSecretInputToolSpec, createSecretVault, promptSecretViaWindowsDialog } from '../lib/secret-vault.js'
import { parseTargetOptions, patchPreloadSource } from '../tools/patch-desktop.mjs'

function temporaryFolder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tray-language-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function mockSystem(t, locale) {
  t.mock.method(Intl, 'DateTimeFormat', () => ({ resolvedOptions: () => ({ locale }) }))
}

test('tray follows the live host locale, including submenus, IPC and redacted errors', async t => {
  mockSystem(t, 'zh-CN')
  let locale = 'EN-us', handle, hall, blocked = false
  const alerts = []
  const native = {
    locale: () => locale, busy: () => false, mandatory: () => false, blocked: () => blocked,
    mainWindow() {}, primary() {}, facts: () => ({}), onFocus() {}, sessionEnd() {}, relabel() {},
    dialog: { showErrorBox: (_, message) => alerts.push(message) },
    ipcMain: { handle: (_, fn) => { handle = fn }, removeHandler() {} },
    session: { fromPartition: () => ({ setPermissionCheckHandler() {}, setPermissionRequestHandler() {} }) },
    BrowserWindow: class extends EventEmitter {
      contentView = { addChildView() {}, removeChildView() {} }
      getContentSize() { return [960, 720] }
      isMinimized() { return false }
      isDestroyed() { return false }
      setTitle() {} show() {} focus() {} destroy() {}
    },
    WebContentsView: class {
      webContents = Object.assign(new EventEmitter(), {
        isDestroyed: () => false, setWindowOpenHandler() {}, focus() {}, send() {}, close() {},
        async loadURL(url) {
          this.mainFrame = { url, origin: new URL(url).origin }
          hall = { sender: this, senderFrame: this.mainFrame }
          await handle(hall, 'ready')
        },
      })
      setVisible() {} setBounds() {}
    },
  }
  const service = {
    origin: 'http://127.0.0.1:1234', url: 'http://127.0.0.1:1234/#fixture', mainChanged() {}, close() {},
    list: () => [{ id: 'ws-a', name: '原名 & A', state: 'running' }, { id: 'ws-b', name: 'B', state: 'stopped' }],
    stop() { throw Error('private fixture details') }, start() { throw Error('启动超时: private fixture details') },
  }
  const desktop = createDesktop(native, async () => service)
  t.after(() => desktop.close(true))
  await desktop.boot()
  for (const en of [true, false, true]) {
    locale = en ? 'EN-us' : 'zh-Hans'
    const menu = desktop.menu().slice(1)
    assert.deepEqual(menu.map(x => x.label), en ? ['Workspace Hall', 'Workspaces', 'Open main app', 'Quit main app only']
      : ['工作空间大厅', '工作空间', '打开主界面', '只退出主界面'])
    const [a, b] = menu[1].submenu
    assert.equal(a.label, '● 原名 && A')
    assert.deepEqual(a.submenu.map(x => x.label), en ? ['Open workspace', 'Stop workspace'] : ['打开工作空间', '关闭工作空间'])
    assert.equal(b.submenu[1].label, en ? 'Start in background' : '仅在后台启动')
    await a.submenu[1].click()
    assert.match(alerts.at(-1), en ? /pending requests/ : /待确认任务/)
    await b.submenu[1].click()
    assert.match(alerts.at(-1), en ? /\[SPACE_TIMEOUT\] Workspace startup timed out/ : /\[SPACE_TIMEOUT\] 空间启动超时/)
    await assert.rejects(handle({}, 'list'), en ? /Invalid desktop request/ : /桌面请求来源/)
    await assert.rejects(handle(hall, 'unknown'), en ? /Desktop action failed/ : /桌面操作未完成/)
    blocked = true
    assert.deepEqual(desktop.menu(), [])
    await assert.rejects(handle(hall, 'list'), en ? /desktop is unavailable/ : /桌面当前不可操作/)
    blocked = false
  }
  assert.doesNotMatch(alerts.join(' '), /private fixture/)
})

// Run the real dialog builder with a fake Windows process. The mock captures
// only the static command and our own fixture inputs, never the host environment.
function dialogFixture() {
  let script, env
  function spawn(command, args, options) {
    assert.equal(command, 'powershell.exe')
    assert.equal(args.at(-2), '-EncodedCommand')
    script = Buffer.from(args.at(-1), 'base64').toString('utf16le')
    env = options.env
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() })
    queueMicrotask(() => { child.stdout.emit('data', Buffer.from('CANCELED')); child.emit('exit', 0) })
    return child
  }
  const prompt = vm.runInNewContext(`(${promptSecretViaWindowsDialog.toString()})`, {
    process: { platform: 'win32', env: {} }, Buffer, spawn, DEFAULT_TTL_SECONDS: 300, nativeLanguage, t: nativeText,
  })
  return async options => {
    assert.equal((await prompt(options)).canceled, true)
    return { script, env }
  }
}

for (const locale of ['en-GB', 'zh-CN']) {
  const en = locale.startsWith('en')
  test(`${locale}: native labels, masking, dialog protocol and separate user input`, async t => {
    mockSystem(t, locale)
    const prompt = dialogFixture()
    const { script, env } = await prompt({ outputFilePath: 'fixture', ttlSeconds: 97 })
    assert.equal(env.DSH_SECRET_LABEL, en ? 'Secret' : '敏感密钥')
    assert.equal(env.DSH_SECRET_TTL, '97')
    for (const label of en ? ['Secure input', 'Enter:', 'Purpose:', 'Suggested variable:', 'Show secret', 'Protected local file', 'Save', 'Cancel']
      : ['安全密钥盲输', '请输入：', '用途：', '建议变量名：', '临时显示明文', '安全说明', '确定写入', '取消']) assert.ok(script.includes(label), label)
    if (en) assert.doesNotMatch(script, /\p{Script=Han}/u)
    assert.match(script, /\$txt.UseSystemPasswordChar = \$true/)
    assert.match(script, /\$notice.Text = .*\$ttlText/)
    assert.deepEqual([...script.matchAll(/Write-Output "(\w+)"/g)].map(m => m[1]), ['EMPTY', 'OK', 'CANCELED'])
    const named = await prompt({ label: '自定义 "name"', purpose: 'A & B', envHint: 'MY_VAR', outputFilePath: 'fixture' })
    assert.equal(named.script, script)
    assert.equal(named.env.DSH_SECRET_LABEL, '自定义 "name"')
    assert.equal(named.env.DSH_SECRET_PURPOSE, 'A & B')
    assert.equal(named.env.DSH_SECRET_ENV_HINT, 'MY_VAR')
    await assert.rejects(prompt({ signal: { aborted: true } }), en ? /canceled/ : /已取消/)
  })

  test(`${locale}: vault cancellation, localized tool descriptions, results and errors`, async t => {
    mockSystem(t, locale)
    const baseDir = temporaryFolder(t)
    const vault = createSecretVault({ baseDir, promptProvider: async () => ({ canceled: true }) })
    t.after(() => vault.dispose())
    const tool = createSecretInputToolSpec({ vault, okResult: (text, data) => ({ text, data }), errResult: text => text })
    assert.match(tool.description, en ? /secure input/ : /盲输密钥/)
    if (en) assert.doesNotMatch(JSON.stringify(tool), /\p{Script=Han}/u)
    const canceled = await tool.handler()
    assert.match(canceled.text, en ? /canceled/ : /已取消/)
    assert.deepEqual(canceled.data, { action: 'prompt', canceled: true })
    assert.deepEqual(fs.readdirSync(baseDir), [])
    assert.match((await tool.handler({ action: 'list' })).text, en ? /metadata only/ : /仅元数据/)
    assert.match((await tool.handler({ action: 'shred_all' })).text, en ? /shredded/ : /彻底粉碎/)
    assert.match(await tool.handler({ action: 'invalid' }), en ? /Unsupported/ : /不支持/)
    assert.throws(() => vault.consumeSecretHandle('../invalid'), en ? /Invalid secret handle format/ : /非法的密钥句柄格式/)
    assert.throws(() => vault.shredSecret('../invalid'), en ? /Only temporary secret files/ : /仅允许粉碎/)
  })

  test(`${locale}: CLI messages in an empty fixture, without changing rev.6 zero-touch preload`, t => {
    mockSystem(t, locale)
    assert.throws(() => parseTargetOptions(['--unknown']), en ? /Desktop unchanged/ : /未修改桌面/)
    const dir = temporaryFolder(t)
    const preload = `data:text/javascript,${encodeURIComponent(`Intl.DateTimeFormat = () => ({ resolvedOptions: () => ({ locale: '${locale}' }) })`)}`
    for (const tool of ['patch', 'unpatch']) {
      const file = fileURLToPath(new URL(`../tools/${tool}-desktop.mjs`, import.meta.url))
      const args = ['--import', preload, file, '--target', path.join(dir, 'missing.asar'), '--backup-dir', path.join(dir, 'backup')]
      if (tool === 'patch') args.push('--status')
      const result = spawnSync(process.execPath, args, { encoding: 'utf8', env: { ...process.env, LOCALAPPDATA: dir } })
      const message = en ? /Desktop files not found/ : /未定位到桌面文件/
      if (tool === 'patch') {
        assert.equal(result.status, 0, result.stderr)
        const status = JSON.parse(result.stdout)
        assert.equal(status.state, 'unknown')
        assert.match(status.details[0], message)
        assert.match(status.suggestion, en ? /Check desktop paths/ : /请核对桌面路径/)
      } else {
        assert.equal(result.status, 1)
        assert.match(result.stderr, message)
      }
    }
    assert.deepEqual(fs.readdirSync(dir), [])
    // v6 leaves clean preload untouched and strips legacy rev.5 markers cleanly
    assert.equal(patchPreloadSource('fixture').source, 'fixture')
    assert.equal(patchPreloadSource('/* <<< dsh-workspaces:desktop-patch:start >>> *//* dsh-workspaces-patch-rev:5 */x/* <<< dsh-workspaces:desktop-patch:end >>> */fixture').source, 'fixture')
  })
}
