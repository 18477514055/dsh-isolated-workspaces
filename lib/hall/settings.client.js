// Shared by both halls. Reading is the only action on entry. Saving a preference
// never installs a patch, starts a host or writes a workspace configuration.
const diagnostics = {
  '桌面文件和备份已核对。启动设置在下次常规冷启动时生效。': 'Desktop files and backups verified. Startup settings take effect on the next normal cold start.',
  '桌面单行引导与实时内存织入已就绪。启动设置在下次常规冷启动时生效。': 'Desktop single-line bootstrap and in-memory weaving are ready. Startup settings take effect on the next normal cold start.',
  '未发现大厅补丁。确认安装和专属备份目录后，完全退出桌面再手动安装。': 'Hall patch not found. Verify the installation and its backup folder, fully quit the desktop app and install manually.',
  '未发现大厅引导。确认安装和专属备份目录后，完全退出桌面再手动安装。': 'Hall bootstrap not found. Verify the installation and its backup folder, fully quit the desktop app and install manually.',
  '先核对官方版本与插件适配范围。仅在版本支持且备份匹配时，完全退出后手动更新补丁。': 'Check desktop compatibility first. Only if the version is supported and the backup matches, fully quit and update the patch manually.',
  '当前为旧版桌面补丁或桌面结构已变更。完全退出桌面端后可无损迁移至 v6 架构。': 'Older desktop patch or changed desktop layout detected. Fully quit the desktop app to migrate cleanly to v6.',
  '检测到旧版 rev.6 官方启动保底尾钩。完全退出桌面后可更新该片段，保留其他改动。': 'An older rev.6 official fallback hook was detected. Fully quit the desktop app to update only that hook, preserving other edits.',
  '保留现状。核对官方更新、其他补丁和本次安装的专属备份，勿强制覆盖或跨版本还原。': 'Leave files intact. Check desktop updates, other patches and this installation’s backup. Never force an overwrite or restore across versions.',
  '请核对桌面路径与读取权限，用 --status 指定实际目标和专属备份目录复查。': 'Check desktop paths and read permissions. Run --status with the actual target and its backup folder.',
  '主入口当前无大厅引导（可能已被更新或其他补丁覆盖），可直接基于当前文件重新挂接 v6 单行引导。': 'No hall bootstrap in main entry (possibly overwritten by an update or another patch). Reattach the v6 bootstrap directly.',
  '独立大厅仅适配 @deepseek-ai/dsh-desktop（入口 lib/main.js），未改动桌面。': 'The independent hall only supports @deepseek-ai/dsh-desktop (entry lib/main.js). Desktop unchanged.',
  '目标或备份类型异常，可能存在联接或符号链接。': 'Unexpected target or backup type, possibly a junction or symlink.',
  '请只指定一个桌面目标。': 'Specify only one desktop target.',
  '同时发现 app.asar 与解包入口，未自动选择目标。': 'Both app.asar and an unpacked entry were found. No target selected.',
  'ASAR 条目越界或过大。': 'ASAR entry out of bounds or too large.',
  'ASAR 数据不完整。': 'Incomplete ASAR data.',
  'ASAR 头部格式异常。': 'Invalid ASAR header.',
  '不支持的 ASAR 完整性格式。': 'Unsupported ASAR integrity format.',
  'ASAR 缺失所需的内置条目。': 'A required embedded ASAR entry is missing.',
  'ASAR 条目完整性校验失败。': 'ASAR entry integrity check failed.',
  '目标不是可无损恢复的 UTF-8 文件。': 'The target is not losslessly restorable UTF-8.',
  '桌面标记顺序异常。': 'Desktop markers are out of order.',
  '补丁标记残缺或版本混用。': 'Incomplete patch markers or mixed revisions.',
  '桌面锚点缺失或不唯一，可能已升级或与其他补丁冲突。': 'Missing or ambiguous desktop anchor. Check for updates or conflicting patches.',
  '未定位到桌面文件。': 'Desktop files not found.',
  '解包入口缺失或过大。': 'Unpacked entry missing or too large.',
  '主入口和预加载的补丁版本不一致。': 'Main and preload patch revisions differ.',
  '已安装的补丁较新，不执行降级。': 'A newer patch is installed. No downgrade performed.',
  '未能确认 Electron Fuse #4 状态。': 'Electron Fuse #4 state unverified.',
  'Electron Fuse #4 开启，保留官方完整性保护。': 'Electron Fuse #4 is enabled. Built-in integrity protection retained.',
  '检测到未标记的大厅代码残留。': 'Unmarked hall code detected.',
  '补丁片段或所在位置发生变化，无法安全剥离。': 'Patch code or location changed. Removal would be unsafe.',
  '补丁操作进行中或上次操作未完成，请先核对备份。': 'Patch operation in progress or interrupted. Verify backups first.',
  '备份清单异常。': 'Invalid backup manifest.',
  '备份清单损坏。': 'Corrupt backup manifest.',
  '目标或备份目录与原清单不一致。': 'Target or backup folder differs from the original manifest.',
  '桌面清单已变更，请核对更新版本。': 'Desktop manifest changed. Verify the updated version.',
  '补丁版本与备份清单不符。': 'Patch revision differs from the backup manifest.',
  '发现补丁但缺少本次安装的备份清单。': 'Patch detected but this installation’s backup manifest is missing.',
  '发现无清单的历史备份，未覆盖。': 'Previous backup without a manifest detected. Nothing overwritten.',
  '原件备份缺失或 SHA-256 不符。': 'Original backup missing or SHA-256 mismatch.',
  '当前文件与备份清单不符，可能已更新或叠加其他补丁。': 'Files differ from the backup manifest. Check for updates or other patches.',
  '剥离结果与备份不符。': 'Restored content differs from the backup.',
  'ASAR 剥离结果与备份不符。': 'Restored ASAR content differs from the backup.',
  '无法从备份复核原补丁。': 'Could not verify the original patch against the backup.',
  '主入口和预加载均无大厅标记。': 'No hall markers in either the main entry or preload.',
  'desktop 档案未声明大厅或官方桌面 Host。': 'The desktop profile does not declare the hall or the official desktop Host.',
  '读取或解析桌面与备份信息失败。': 'Could not read or parse desktop and backup information.',
  '桌面检查未完成。': 'Desktop check incomplete.',
  '桌面增强标记残缺，请用完整备份还原。': 'Incomplete desktop markers. Restore from a complete backup.',
  '桌面增强标记顺序异常。': 'Desktop enhancement markers are out of order.',
  '桌面适配器可逆校验失败。': 'Desktop adapter reversibility check failed.',
}
// Shared with the CLI. Keep unknown diagnostics and dynamic paths verbatim.
export function patchText(zh, lang) {
  if (lang !== 'en' || typeof zh !== 'string') return zh
  if (Object.hasOwn(diagnostics, zh)) return diagnostics[zh]
  return zh.replace(/^两处入口均为 rev\.(\d+)，备份与当前文件哈希匹配。$/, 'Both entries are rev.$1. Backup and current file hashes verified.')
    .replace(/^检测到旧版 rev\.(\d+) 补丁，可无损剥离旧标记并迁移至 v6 单行尾钩（零改 preload-app\.cjs）。$/, 'Detected legacy rev.$1 patch. You can strip legacy markers cleanly and migrate to the v6 single-line bootstrap (preload-app.cjs untouched).')
    .replace(/^主入口已挂接 rev\.(\d+) 单行尾钩（preload-app\.cjs 零改动），已与外部补丁共存并通过实时 AST 织入核验。$/, 'Main entry uses the rev.$1 single-line bootstrap (preload-app.cjs untouched), coexisting with external patches and verified by live AST weaving.')
    .replace(/^主入口已挂接 rev\.(\d+) 单行尾钩（preload-app\.cjs 零改动），实时 AST 织入核验通过。$/, 'Main entry uses the rev.$1 single-line bootstrap (preload-app.cjs untouched), verified by live AST weaving.')
    .replace(/^ASAR 主入口已挂接 rev\.(\d+) 单行尾钩（preload-app\.cjs 零改动），原厂备份哈希已核验。$/, 'ASAR main entry uses the rev.$1 single-line bootstrap (preload-app.cjs untouched), with verified original backup hash.')
    .replace(/^已只读核验独立备份 (.+)；手动维护需明确指定 --backup-dir。$/, 'Verified separate backup $1 (read-only). Specify --backup-dir for manual maintenance.')
    .replace(/^独立大厅仅适配 (.+)，未改动桌面。$/, 'The independent hall only supports $1. Desktop unchanged.')
    .replace(/^DSH (\S+) 桌面锚点缺失或不唯一：(.+)$/, 'Missing or ambiguous DSH $1 desktop anchor: $2')
}

export default function Settings({ React, h, api, lang, GearIcon }) {
  const t = (zh, en) => lang === 'en' ? en : zh
  const [saved, setSaved] = React.useState(null)
  const [choice, choose] = React.useState('')
  const [busy, setBusy] = React.useState('read')
  const [error, setError] = React.useState('')
  const [notice, setNotice] = React.useState('')
  const [review, setReview] = React.useState(false)
  const committing = React.useRef(false)
  const sequence = React.useRef(0)
  const dirty = !!saved && choice !== saved.startup
  const names = { main: t('主界面', 'Main'), hall: t('独立大厅', 'Independent hall') }
  const messages = {
    PATCH_CHANGED:t('安装或诊断结果已变化，请刷新诊断后重新确认。','Installation or review changed. Refresh diagnostics before confirming again.'),
    PATCH_INVALID:t('请从本机大厅刷新诊断后重试。','Refresh diagnostics from the local hall and retry.'),
    PATCH_BUSY:t('另一个更新正在进行，请完成后刷新诊断。','An update is in progress. Refresh diagnostics after it finishes.'),
    PATCH_INACTIVE:t('当前大厅与已安装的插件或桌面档案不一致。请先完全重启客户端，再刷新诊断。','The running hall does not match the installed plugin or desktop profile. Fully restart the app and refresh diagnostics.'),
    PATCH_UNSUPPORTED:t('当前桌面不支持应用内维护。','This desktop does not support in-app maintenance.'),
    PATCH_FAILED:t('未能确认补丁已生效。请刷新诊断，检查文件占用、访问权限和备份。','Patch installation could not be verified. Refresh diagnostics and check file locks, permissions and backups.'),
    SETTINGS_STALE: t('另一窗口已更新设置。请刷新诊断，核对最新选择后再保存。', 'Settings changed in another window. Refresh diagnostics and review the latest choice before saving.'),
    SETTINGS_INVALID: t('设置或存储位置异常。请核对 hall-settings.json 及其目录后重试。', 'Invalid settings or location. Check hall-settings.json and its folder, then retry.'),
    SETTINGS_BUSY: t('其他窗口正在保存，请稍后刷新诊断。', 'Another window is saving. Refresh diagnostics in a moment.'),
    SETTINGS_FAILED: t('读写设置失败，请检查插件数据目录的访问权限。', 'Could not access settings. Check permissions on the plugin data folder.'),
  }
  async function request(write = false) {
    if(committing.current)return
    setReview(false)
    const id = ++sequence.current
    setBusy(write ? 'write' : 'read'); setError(''); setNotice('')
    try {
      const data = write ? await api({ revision: saved.revision, startup: choice }) : await api()
      if (id !== sequence.current) return
      if (data?.ok !== true || !Number.isSafeInteger(data.revision) || data.revision < 0 || !Object.hasOwn(names, data.startup) ||
          (write && data.startup !== choice)) throw Error()
      // A read is not consent to overwrite a concurrent edit or discard a draft.
      setSaved(data)
      if (write || !dirty) choose(data.startup)
      if (write) setNotice(data.patch?.state==='ready' ? t('已保存。下次完全退出并重新启动桌面端时使用此选择。', 'Saved for the next full desktop launch.') : t('偏好已保存。桌面增强就绪后才会生效。','Preference saved. It takes effect when the desktop adapter is ready.'))
      else if (dirty && data.revision !== saved.revision) setNotice(t('设置已更新，保留了你的选择。请核对后再保存。', 'Settings changed. Your selection was kept for review.'))
    } catch (e) {
      if (id !== sequence.current) return
      const code = e?.data?.code
      setError(Object.hasOwn(messages, code) ? messages[code] : e?.status === 401 ?
        t('大厅连接已过期，请重新打开大厅。', 'Hall session expired. Reopen the hall.') : write ?
        t('未能确认保存结果，请刷新诊断后核对。', 'Save not confirmed. Refresh diagnostics to check.') :
        t('未能读取总设置。请检查插件版本和大厅连接后重试。', 'Settings unavailable. Check the plugin version and hall connection, then retry.'))
    } finally { if (id === sequence.current) setBusy('') }
  }
  React.useEffect(() => { void request(); return () => { sequence.current++ } }, [api])

  const patch = saved?.patch || {}
  const states = {
    ready: t('补丁就绪', 'Patch ready'), missing: t('未安装补丁', 'Patch not installed'),
    outdated: t('版本不匹配', 'Version mismatch'), conflict: t('检测到冲突', 'Conflict detected'),
    unknown: t('无法确认状态', 'Status unknown'),
  }
  const state = Object.hasOwn(states, patch.state) ? patch.state : 'unknown'
  const actionable=['missing','outdated'].includes(state) && !!patch.ticket && !error
  async function installPatch(){
    if (!actionable || !review || busy || committing.current) return
    committing.current=true
    const id=++sequence.current
    setBusy('patch');setError('');setNotice('');setReview(false)
    try {
      const data=await api({action:'applyDesktopPatch',ticket:patch.ticket,confirmed:true})
      if(id!==sequence.current)return
      if(!data?.ok || data.patch?.state!=='ready' || data.patch?.restartRequired!==true)throw Error()
      setSaved({...saved,patch:data.patch})
    } catch(e){
      if(id!==sequence.current)return
      const code=e?.data?.code
      setError(Object.hasOwn(messages,code)?messages[code]:messages.PATCH_FAILED)
    } finally {committing.current=false;if(id===sequence.current)setBusy('')}
  }
  const muted = text => h('p', { className: 'dshws-next-muted' }, text)
  const fact = (key, value) => h('div', { className: 'dshws-next-row' }, h('span', null, key), h('strong', null, value || '—'))
  const option = (key, text) => h('label', null,
    h('input', { type: 'radio', name: 'startup', value: key, disabled: !!busy, checked: choice === key,
      onChange: () => { choose(key); setNotice('') } }),
    h('span', { className: 'dshws-card-body' }, h('strong', null, names[key]), h('span', { className: 'dshws-next-muted' }, text)))
  const details = Array.isArray(patch.details) ? patch.details.filter(s => typeof s === 'string') : []
  const recovery = h('details', null,
    h('summary', null, t('官方或插件更新后如何恢复？', 'Recovery after desktop or plugin updates')),
    h('ol', null,
      h('li', null, t('先刷新诊断，确认桌面版本与插件支持的版本一致。', 'Refresh diagnostics and verify that the plugin supports this desktop version.')),
      h('li', null, t('若提示缺失或有可用更新，在这里确认安装。若检测到冲突，不覆盖当前文件。', 'Confirm installation here for a missing or outdated patch. Conflicting files are never overwritten.')),
      h('li', null, t('看到“等待重启”后从托盘完全退出，重新打开客户端再核对状态。', 'When Restart required appears, quit from the tray and reopen the app to verify.'))),
    muted(t('仅在已安装兼容的桌面增强时，完全退出后可用 --dsh-official-start 跳过大厅。', 'With a compatible adapter installed, fully quit and launch with --dsh-official-start to skip the hall.')))
  return h('div', { className: 'dshws-next dshws-next-stack dshws-startup', 'aria-busy': !!busy },
    h('div', { className: 'dshws-next-head' },
      GearIcon && h('span', { className: 'dshws-card-icon', 'aria-hidden': true }, h(GearIcon, { size: 20 })),
      h('div', { className: 'dshws-card-body' }, h('h2', null, t('工作空间总设置', 'Workspace plugin settings')),
        muted(t('仅管理工作空间插件，不更改各空间或官方应用的设置。', 'These settings affect the plugin only, not individual workspaces or app settings.'))),
      h('button', { type: 'button', className: 'dshws-btn', disabled: !!busy, onClick: () => request() },
        busy === 'read' ? t('正在读取…', 'Loading…') : !saved ? t('重试', 'Retry') : t('刷新诊断', 'Refresh diagnostics'))),
    error && h('p', { role: 'alert', className: 'dshws-next-error' }, error),
    saved && h('section', { className: 'dshws-next-section' },
      h('fieldset', null, h('legend', null, t('桌面启动时先打开', 'Open first on desktop launch')),
        h('div', { className: 'dshws-next-grid' },
          option('main', t('直接进入对话，之后可从托盘打开大厅。', 'Start in chat. Open the hall from the tray later.')),
          option('hall', t('先选择工作空间，按需启动主界面。', 'Choose a workspace first. Start Main when needed.')))),
      muted(state==='ready'?t('下次冷启动生效。请完全退出桌面端后再打开；仅关闭窗口或重启主界面不会切换入口。', 'Applies on cold start. Fully quit and reopen the desktop app. Closing a window or restarting Main is not enough.'):t('未接入桌面增强时，从主界面侧栏进入大厅。独立启动、托盘管理和单独退出主界面需要桌面增强。','Without the adapter, open the hall from the main sidebar. Independent startup, tray controls and stopping Main separately require the adapter.')),
      h('div', { className: 'dshws-next-actions' },
        h('button', { type: 'button', className: 'dshws-btn dshws-btn-primary', disabled: !!busy || !!error || !dirty, onClick: () => request(true) },
          busy === 'write' ? t('保存中…', 'Saving…') : t('保存设置', 'Save settings')),
        dirty && h('button', { type: 'button', className: 'dshws-btn', disabled: !!busy, onClick: () => { choose(saved.startup); setNotice('') } }, t('撤销更改', 'Discard changes')),
        muted(t('已保存：', 'Saved: ') + names[saved.startup])),
      notice && h('p', { role: 'status' }, notice)),
    h('section', { className: 'dshws-next-section' },
      h('div', { className: 'dshws-next-actions' }, h('h3', null, t('桌面补丁诊断', 'Desktop patch diagnostics')),
        saved && h('span', { role: 'status', className: 'dshws-badge' }, patch.restartRequired?t('等待重启','Restart required'):states[state])),
      saved && h('div', { className: 'dshws-next-grid' },
        fact(t('桌面版本', 'Desktop version'), [patch.version, patch.layout === 'asar' ? 'ASAR' : patch.layout === 'unpacked' ? t('解包目录', 'Unpacked') : ''].filter(Boolean).join(' · ')),
        fact(t('补丁版本', 'Patch revision'), patch.revision),
        patch.pluginVersion && fact(t('工作空间插件','Workspace plugin'),patch.pluginVersion)),
      saved && state !== 'ready' && !patch.ticket && !patch.blocked && h('p', { className: 'dshws-next-notice' },
        t('可保存偏好，但未确认桌面端能按此启动。', 'You can save your preference, but startup behavior is not verified. '),
        state === 'conflict' ? t('请先排查冲突，不要覆盖已有补丁。', 'Resolve the conflict without overwriting other patches.') :
        state === 'unknown' ? t('请核对安装目录和读取权限。', 'Check the installation path and read permissions.') :
        t('启动选择需要与当前版本匹配的桌面补丁。', 'A compatible desktop patch is required.')),
      patch.restartRequired && h('p',{role:'status','data-patch-restart':true},t('已写入并核验。请从托盘完全退出客户端再打开，补丁将在下次启动时生效。','Written and verified. Quit from the tray and reopen the desktop app to activate the patch.')),
      patch.blocked && muted(messages[patch.blocked]||messages.PATCH_FAILED),
      busy==='patch' && h('p',{role:'status'},t('正在备份并核验补丁，请勿退出客户端…','Backing up and verifying. Keep the app open…')),
      actionable && !busy && h('div',{'data-patch-maintenance':state},
        muted(state==='missing'?t('桌面入口缺少工作空间补丁，可为当前客户端重新安装。','The desktop entry has no workspace patch. Reinstall it here.'):t('当前插件提供了新版桌面补丁，可保留其他改动并更新。','The plugin provides an updated patch. Other edits are preserved.')),
        review ? h('div',{className:'dshws-next-actions'},
          h('p',null,t('确认备份并更新桌面启动文件？不会自动关闭客户端或重启空间。','Back up and update desktop startup files? The app and workspaces will not be restarted.')),
          h('button',{type:'button',className:'dshws-btn dshws-btn-primary','data-patch-confirm':true,onClick:installPatch},t('确认并应用','Confirm and apply')),
          h('button',{type:'button',className:'dshws-btn',onClick:()=>setReview(false)},t('取消','Cancel')))
        :h('button',{type:'button',className:'dshws-btn dshws-btn-primary','data-patch-review':true,onClick:()=>setReview(true)},state==='missing'?t('安装补丁','Install patch'):t('更新补丁','Update patch'))),
      muted(t('刷新诊断只读。仅在你确认后修改桌面启动文件。','Refresh is read-only. Desktop startup files change only after confirmation.')),
      (details.length > 0 || !!patch.suggestion) && h('details', null,
        h('summary', null, t('检查记录与建议', 'Diagnostic details and advice')),
        h('pre', null, (patch.ticket?[t('兼容性检查通过，目标补丁版本：','Compatible. Target patch revision: ')+patch.targetRevision]:[...details, patch.suggestion]).filter(Boolean).map(line => patchText(line, lang)).join('\n'))),
      recovery))
}
