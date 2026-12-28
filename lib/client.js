/**
 * dsh-workspaces 客户端半边（DSH 0.3.0-rc.1 经典脚本协议，非 ESM）。
 *
 * 严格遵循 DSH 客户端 UI 铁律：
 * 1. 四处身份位严格等于 'dsh-workspaces'；
 * 2. 仅 require('react') 与 require('react-dom')，不依赖易漂移内部 primitives；
 * 3. 所有 ctx.slots.inject / register 均在 apply(ctx) 内方法调用，绝不解构；
 * 4. 回到常规会话一律调用 ctx.layout.selectPanel(null)，严禁传 'conversation'；
 * 5. 自绘背景元素一律显式声明 color 与真实 --dsw-alias-* CSS 变量；
 * 6. 弹层走 ReactDOM.createPortal(..., document.body) 越过 shell.overlay 的 z-index:20 上下文；
 * 7. 多标签视口严格让开 --dsh-frame-top-clearance（Windows 40px 原生拖拽标题栏）。
 *
 * 完整实现（Q1–Q66 全部交互闭环）：
 * - 统一侧栏「工作空间」导航项 + 拉出切换列表（主界面 / 已打开空间标签含状态灯、悬停×、右键菜单 / 进入大厅）
 * - 空间侧栏真清空（保留品牌拖拽 + 官方新会话 + 工作空间 + 设置 + 白名单插件座位 + 本空间会话列表）
 * - 工作空间大厅（黑底白鲸 logo + 三张卡片：分步创建向导+快速创建 / 快速启动台 / 左列表右六维详情管理）
 * - 双设置面分离（空间侧栏「设置」9 大分区含两层可编辑上下文管理；主界面 settings.section 全局管理）
 * - 会话内多目录徽章 + 本对话上下文快捷编辑按钮 + 插件变更确认重载条 + 安全模式/回滚强自愈
 * - 双模 SpaceViewAdapter（优先原生 Electron WebContentsView 补丁桥，零补丁无缝回退 <webview>）
 * - 内置 zh / en 双语字典
 */
;(function () {
  'use strict'
  if (typeof window === 'undefined' || !window.__ModuleLoader__) return
  if (window.__ModuleLoader__.modules && window.__ModuleLoader__.modules['dsh-isolated-workspaces']) return

  window.__ModuleLoader__.load({
    id: 'dsh-isolated-workspaces',
    factory: function (require) {
      var React = require('react')
      var ReactDOM = require('react-dom')
      var h = React.createElement

      var PLUGIN_ID = 'dsh-isolated-workspaces'
      var API = '/' + PLUGIN_ID
      var HALL_PANEL_ID = 'dsh-workspaces-hall'
      var SPACE_SETTINGS_PANEL_ID = 'dsh-workspaces-space-settings'
      var SESSION_ROLE_PANEL_ID = 'dsh-workspaces-session-role'
      var STYLE_ID = 'dsh-workspaces-style-v1'
      const MENU_SIGNAL = 'dsh-workspaces:show-chooser:v2'

      // ── 双语字典（zh / en，Q64） ───────────────────────────────────────
      var I18N = {
        zh: {
          workspaces: '工作空间',
          mainView: '主界面',
          spaceSettings: '空间设置',
          openHall: '打开工作空间大厅',
          hallSub: '按白名单隔离插件、MCP、模型、Skills、多目录与两层上下文的独立工作空间',
          cardCreate: '创建工作空间',
          cardCreateDesc: '快速创建、详细定制、套用模板，或复制已有空间的设置。',
          cardSelect: '选择工作空间',
          cardSelectDesc: '快速启动台：实时查看运行中、任务中与休眠状态，一键切换标签页。',
          cardDetails: '查看各工作空间详情页',
          cardDetailsDesc: '六维总览与管理：台账摘要、白名单、磁盘占用、克隆、归档、模板导出与自愈。',
          quickCreate: '快速创建',
          wizardCreate: '分步向导',
          importTpl: '导入模板 JSON',
          exportTpl: '导出脱敏模板',
          refresh: '刷新',
          backHall: '← 返回大厅',
          enter: '进入空间',
          safeModeOpen: '安全模式打开',
          restart: '重启空间',
          stopHost: '停止后台进程',
          closeTab: '关闭标签页',
          clone: '克隆空间',
          rename: '重命名',
          archive: '归档',
          unarchive: '取消归档',
          del: '删除',
          rollback: '回滚上一份配置',
          relocate: '重新定位目录',
          running: '运行中',
          busy: '任务进行中',
          keepalive: '保活待机',
          stopped: '已休眠',
          crashed: '异常停止',
          archived: '已归档',
          dirMissing: '目录丢失',
          needsReload: '配置已保存，重载本空间后生效（不影响主界面和其它空间）',
          panelError: '此面板显示出错。可重新打开首页，未保存的编辑将丢失。',
          recoverPanel: '重新打开首页',
          reloadNow: '立即重载',
          dismiss: '稍后',
          busyCloseTitle: '空间有任务正在运行',
          busyCloseBody: '当前空间存在正在执行的 Agent 任务。你可以选择让它在后台继续运行，或强制中止并关闭。',
          keepBackground: '后台继续运行',
          forceClose: '中止并关闭',
          cancel: '取消',
          save: '保存更改',
          saved: '已保存并热生效',
          dirsBadge: '空间目录',
          sessionCtxBtn: '本对话上下文',
          spaceCtxTab: '空间必注层',
          sessionCtxTab: '单对话层',
          noSpaces: '还没有创建任何工作空间，点击「创建工作空间」开始。',
          archivedGroup: '已归档空间',
          step1: '1. 名称与目录',
          step2: '2. 模板与白名单',
          step3: '3. 指令与台账',
          nextStep: '下一步 →',
          prevStep: '← 上一步',
          createAndEnter: '创建并立即进入',
          viewModeNative: '原生 WebContentsView 满血模式',
          viewModeWebview: '零补丁 WebView 兼容模式',
          globalSettingsTitle: '工作空间全局管理（dsh-workspaces）',
          patchHintTitle: '桌面多视图补丁状态',
          patchHintDesc: '大厅和空间切换无需安装补丁。独立启动、托盘管理和只退出主界面需要桌面增强。请在工作空间总设置中查看诊断。',
        },
        en: {
          workspaces: 'Workspaces',
          mainView: 'Main app',
          spaceSettings: 'Workspace Settings',
          openHall: 'Open Workspace Hall',
          hallSub: 'Isolate plugins, MCP, models and skills with allowlists. Use multiple directories and two layers of context.',
          cardCreate: 'Create Workspace',
          cardCreateDesc: 'Start clean, customize, use a template or copy an existing workspace.',
          cardSelect: 'Select Workspace',
          cardSelectDesc: 'See which workspaces are running, busy or sleeping, and switch tabs.',
          cardDetails: 'Workspace Details',
          cardDetailsDesc: 'Review the ledger, allowlists and disk usage. Clone, archive or repair a workspace and export templates.',
          quickCreate: 'Quick Create',
          wizardCreate: 'Guided Wizard',
          importTpl: 'Import Template JSON',
          exportTpl: 'Export Sanitized Template',
          refresh: 'Refresh',
          backHall: '← Back to Workspace Hall',
          enter: 'Open Workspace',
          safeModeOpen: 'Open in Safe Mode',
          restart: 'Restart Workspace',
          stopHost: 'Stop Host',
          closeTab: 'Close Tab',
          clone: 'Clone',
          rename: 'Rename',
          archive: 'Archive',
          unarchive: 'Unarchive',
          del: 'Delete',
          rollback: 'Restore Previous Settings',
          relocate: 'Relocate Directory',
          running: 'Running',
          busy: 'Task Active',
          keepalive: 'Keep-Alive',
          stopped: 'Sleeping',
          crashed: 'Crashed',
          archived: 'Archived',
          dirMissing: 'Directory Missing',
          needsReload: 'Settings saved. Reload this workspace to apply them. The main app and other workspaces are unaffected.',
          panelError: 'This panel failed to render. Reopening its home page discards unsaved edits.',
          recoverPanel: 'Reopen home page',
          reloadNow: 'Reload Now',
          dismiss: 'Later',
          busyCloseTitle: 'Task in progress',
          busyCloseBody: 'An agent is working in this workspace. Keep it running in the background or stop it and close the workspace?',
          keepBackground: 'Run in Background',
          forceClose: 'Abort & Close',
          cancel: 'Cancel',
          save: 'Save Changes',
          saved: 'Saved & Applied',
          dirsBadge: 'Workspace Directories',
          sessionCtxBtn: 'Session Context',
          spaceCtxTab: 'Required Workspace Context',
          sessionCtxTab: 'Session Layer',
          noSpaces: 'No workspaces yet. Click "Create Workspace" to start.',
          archivedGroup: 'Archived Workspaces',
          step1: '1. Name & Directories',
          step2: '2. Templates & Allowlists',
          step3: '3. Prompt & Ledger',
          nextStep: 'Next →',
          prevStep: '← Back',
          createAndEnter: 'Create & Enter',
          viewModeNative: 'Native WebContentsView Mode',
          viewModeWebview: 'Zero-Patch WebView Mode',
          globalSettingsTitle: 'Workspaces Global Settings (dsh-workspaces)',
          patchHintTitle: 'Desktop Multi-View Patch Status',
          patchHintDesc: 'The hall and switcher work without a patch. Independent startup, tray controls and stopping Main separately need the desktop adapter. See plugin settings for diagnostics.',
        },
      }

      function detectLang() {
        try {
          var saved = window.localStorage && window.localStorage.getItem('dsh-workspaces/lang')
          if (saved === 'zh' || saved === 'en') return saved
        } catch {} // A restricted WebView may still expose navigator.language.
        const language = typeof navigator !== 'undefined' && navigator.language
        return !language || /^zh/i.test(language) ? 'zh' : 'en'
      }
      function changeLanguage(next, persist=true) {
        if (!['zh','en'].includes(next)) return
        if (persist) try { window.localStorage?.setItem('dsh-workspaces/lang',next) } catch {}
        if (window.__DSH_INDEPENDENT_HALL__ && typeof document !== 'undefined') {
          document.documentElement.lang=next==='en'?'en':'zh-CN'
          document.title=next==='en'?'Workspace Hall · DeepSeek Harness':I18N.zh.workspaces+' · DeepSeek Harness'
        }
        if (store.state.lang===next) return
        store.set({lang:next})
        if (typeof window.CustomEvent==='function') window.dispatchEvent(new window.CustomEvent('dsh-workspaces-language',{detail:next}))
      }
      function watchLanguage() {
        const sync=e=>{if(e.key==='dsh-workspaces/lang'||e.key===null)changeLanguage(detectLang(),false)}
        window.addEventListener('storage',sync)
        return ()=>window.removeEventListener('storage',sync)
      }
      function languageButton(lang) {
        return h('button',{type:'button',className:'dshws-btn dshws-btn-sm','data-ws-language':lang,
          title:roleText('切换到英文','Switch to Chinese'),onClick:()=>changeLanguage(lang==='zh'?'en':'zh')},lang==='zh'?'EN':'中文')
      }

      // Translate only known service messages. Never walk arbitrary response text:
      // names, drafts, user prompts, paths, identifiers and approval payloads are data.
      const serviceMessages = {
        '未选择同步内容':'No settings selected for sync', '插件不在本空间同步清单中或选择为空':'Select at least one plugin from this workspace’s sync list',
        '插件配置路径无效':'Invalid plugin settings path',
        '大厅请求无效或连接已关闭':'The hall request is invalid or the connection has closed.',
        '空间不存在':'Workspace not found', '未找到空间配置':'Workspace configuration not found', '空间已归档':'Workspace archived',
        '未找到工作空间':'Workspace not found', '缺少主目录路径':'Missing home directory', '缺少路径信息':'Missing path information',
        '无法读取当前空间或主界面路径':'Cannot read the workspace or main app directory', '无法读取主界面路径':'Cannot read the main app directory',
        '工作空间名称不能为空':'Enter a workspace name', '新名称不能为空':'Enter a new name', '模板名称不能为空':'Enter a template name',
        '模板 JSON 格式无效':'Invalid template JSON', '请选择要套用的模板':'Choose a template to apply',
        '资源名称含本地路径或疑似私有标识，已取消分享':'Sharing cancelled: a resource name contains a local path or a potentially private identifier.',
        '提供商地址已变化，请重新输入密钥':'The endpoint changed. Enter a key for the new endpoint.', '拉取模型超时':'Model discovery timed out.',
        '拉取模型失败，请检查提供商地址、连接和密钥':'Model discovery failed. Check the endpoint, connection and API key.',
        '请填写 API Base URL 以拉取远端模型列表':'Enter the API base URL to discover models.', '请先填写 API Base URL（或已有 Provider ID）再拉取模型':'Enter a base URL or existing provider ID first.',
        'Provider ID 不能为空':'Enter a provider ID', '缺少 providerId':'Missing provider ID', 'API Base URL 不能为空':'Enter an API base URL',
        '预设切换桥接未就绪':'Preset switching is not ready', '当前模式不可切换':'This preset cannot be switched', '切换预设失败':'Preset switch failed',
        '空间增强未启用，切换后请重载空间':'Studio is off. Enable it and reload the workspace.', '当前入口不支持该模块':'This module is not available here.',
        '该模块已停用，重新开启后请重载空间':'This module is disabled. Enable it and reload the workspace.', '工作台参数必须是对象':'Studio expects an options object.',
        '未知工作台入口':'Unknown Studio endpoint', '当前模式未开放此模块':'This module is unavailable in the current mode.', '请求方式错误':'Unsupported request method',
        '请从当前工作台操作':'Use the current Studio page.', '未加载':'Not loaded', '空间管理器正在退出':'The workspace manager is shutting down.',
        '未确认空间进程已退出，拒绝重复启动':'Cannot confirm the previous process exited. A duplicate was not started.',
        '空间正在工作或无法确认空闲，请先在空间列表确认并停止该空间':'The workspace is busy or its state is unknown. Check and stop it from the workspace list first.',
        '旧实例尚未确认退出或管理器正在关闭':'The previous instance is still exiting or the manager is shutting down.',
        '空间 host 启动已被停止':'Workspace startup was cancelled.', '空间标识无效':'Invalid workspace ID', '独立大厅空间可能仍在运行或状态未确认，拒绝重复启动':'The independent hall may still be running this workspace. A duplicate was not started.',
        '空间不存在或无权分配':'Workspace missing or assignment not allowed', '请填写角色名称':'Enter a role name', '请使用完整的 provider/model':'Use a full provider/model ID.',
        '请勿在角色库中保存凭据':'Do not save credentials in roles.', '请勿在角色条目中保存凭据':'Do not save credentials in a role entry.',
        '模型路由过多或格式错误':'Too many routes or invalid route format', '模型路由需唯一且起点和终点不同':'Use unique source models and distinct destinations.',
        '角色已更新，请重新预览再切换':'The role changed. Preview it again before switching.', '角色库已变化，请刷新后核对差异再保存':'The library changed. Refresh and review the changes before saving.',
        '角色库已变化，请刷新后重新选择':'The library changed. Refresh and select again.', '角色库数据异常，拒绝覆盖':'The role library is invalid and was not overwritten.',
        '角色配置正在写入，请刷新后重试':'The library is being updated. Refresh and try again.', '角色数据过大，请精简配置':'The role library is too large. Reduce its size.',
        '角色不存在或不可见':'Role not found or not visible', '角色未分配到此空间':'Role not assigned to this workspace', '角色未分配到这个空间':'Role not assigned to this workspace',
        '角色不存在':'Role not found', '角色模板不存在':'Role template not found', '团队不存在':'Team not found', '记录不存在':'Record not found', '草稿不存在':'Draft not found',
        '本空间未启用角色增强':'Roles are disabled here', '简洁空间未启用角色':'Roles are disabled in Classic mode', '简洁或归档空间：不可分配角色':'Roles cannot be assigned to Classic or archived workspaces.',
        '目标空间未启用角色':'Roles are disabled in this workspace', '空间已暂停角色':'Roles are paused in this workspace', '团队角色未分配':'Team role not assigned',
        '会话忙碌，请等本轮结束后更换角色':'Wait until this turn finishes to change roles.', '会话忙碌，请稍后再试':'The chat is busy. Try again later.',
        '请先打开并恢复该对话':'Open and restore the chat first.', '正在更换角色，请稍后重试':'A role change is in progress. Try again shortly.',
        '当前没有可申请的工具组，请核对连接、技能或本对话设置':'No groups can be requested. Check connections, skills and chat settings.',
        '待处理申请过多，请先在审批中心处理':'Review pending requests in Monitoring Center before adding more.', '申请已失效':'Request expired', '角色申请已过期，请重新检查':'Role request expired. Review it again.',
        '每组最多 12 个短语':'Use at most 12 phrases per group.', '请移除空短语':'Remove empty phrases.', '工作区需为绝对路径或留空':'Enter an absolute folder path or leave it blank.',
        '请填写条目内容':'Enter the rule text.', '条目类型或状态无效':'Invalid entry type or status', '条目空间无效':'Invalid workspace for this entry',
        '角色条目已变化，请刷新后核对再保存':'Entries changed. Refresh and review before saving.', '条目不存在，请刷新':'Entry not found. Refresh the list.',
        '已有相同条目，请在大厅核对原条目':'Duplicate entry. Check the original in the hall.', '每个角色最多 256 条，请编辑已有条目':'Limit: 256 entries per role. Edit an existing one.',
        '核对空间':'Review workspace', '核对配置':'Review settings', '核对空间配置':'Review workspace settings', '前往重新定位':'Relocate directories', '忽略':'Dismiss',
        '从空间白名单移除':'Remove from allowlist', '保持现状（知晓并忽略）':'Keep as is and dismiss', '确认仅留在本空间':'Keep only in this workspace',
        '从该空间彻底移除':'Remove from this workspace', '转为本空间独立直连':'Use a direct connection', '为该空间开启长期常驻':'Keep this workspace alive', '暂不开启':'Not now',
        '重新启动空间':'Restart workspace', '回滚上一份快照':'Restore previous snapshot', '拒绝本次申请':'Reject request', '保留本地':'Keep local', '采用主界面':'Use main settings',
        '前往主界面救援':'Open Main App Rescue', '尝试启动主界面':'Try starting main app', '主界面':'Main App',
        '拒绝申请':'Reject request', '同步一次':'Sync once', '同步并订阅':'Sync and subscribe', '取消订阅':'Unsubscribe', '撤销':'Undo', '回滚失败':'Rollback failed',
        '差异已变化，请拒绝此申请后重新预览。':'The differences changed. Reject this request and preview again.', '已标记为已处理/忽略':'Marked as handled or dismissed',
        '请到空间详情核对设置差异和档案。未自动覆盖配置。':'Check settings and profile differences in Workspace Details. Nothing was overwritten.',
        '可选择将该插件从本空间复用名单移除，或保留为空间独立副本（不影响其他空间）。':'Remove the plugin from the shared list or keep a separate copy in this workspace.',
        '主界面已不再包含该插件依赖；建议从空间复用名单移除，或在空间官方「插件市场」单独重新安装。':'The main app no longer has this plugin. Remove it from the list or reinstall it from the workspace plugin marketplace.',
        '可一键将该 MCP 配置导入到本空间独立直连（不影响主界面保持关闭），或从空间共享池名单中移除。':'Import this MCP configuration as a direct connection or remove it from the shared list. The main app will remain unchanged.',
        '已批准列出的工具组。请在本空间重新核对连接、权限与实际可用性。':'Groups approved. Check connections, permissions and availability in this workspace.'
      }
      const servicePatterns = [
        [/^目标插件数据格式错误，未写入：(.+)$/,'Invalid destination plugin data. No changes written: $1'],
        [/^未找到工作空间: (.+)$/,'Workspace not found: $1'], [/^未找到工作空间模板: (.+)$/,'Template not found: $1'],
        [/^拉取模型失败：HTTP (\d+)$/,'Model discovery failed: HTTP $1'], [/^模块 (\w+) 不可用：(.+)$/,(_,key,err,d)=>`${key} unavailable: ${feedback(err,d+1)}`],
        [/^空间 host 启动超时（>(\d+)ms）$/,'Workspace startup timed out after $1 ms'], [/^空间 host (?:提前|意外)退出 (.*)$/,'Workspace stopped unexpectedly $1'],
        [/^子进程启动失败: (.*)$/,'Process failed to start: $1'], [/^工作空间 "(.*)" 已归档，请先取消归档再启动$/,'Unarchive "$1" before starting it.'],
        [/^条目字段格式错误或超过 (\d+) 字符$/,'Invalid entry or more than $1 characters'], [/^角色数据 (.*) 无法读取，已保留原件$/,'Cannot read $1. The original was preserved.'],
        [/^技能 (.+) 未启用，相关步骤不可用$/,'Skill $1 is disabled. Steps requiring it are unavailable.'], [/^工具 (.+) 未加载或被关闭$/,'Tool $1 is not loaded or is disabled.'],
        [/^工具 (.+) 须在目标空间核对$/,'Verify tool $1 in the target workspace.'], [/^流程 (.+) 未启用或未找到$/,'Flow $1 is disabled or missing.'],
        [/^模型偏好 (.+) 不在白名单$/,'Preferred model $1 is not on the allowlist.'], [/^模型 (.+) 不可用，且没有匹配的允许路由$/,'Model $1 is unavailable and no permitted route matches.'],
        [/^模型 (.+) 不可用，请手动检查当前对话的模型$/,'Model $1 is unavailable. Check the current chat model.'], [/^(.+) 已在本对话关闭$/,'$1 is disabled in this chat.'],
        [/^(.+) 未安装或未加载，相关工具步骤不可用$/,'$1 is missing or not loaded. Dependent steps are unavailable.'], [/^(.+) 被空间关闭，相关工具步骤不可用$/,'$1 is disabled in the workspace. Dependent steps are unavailable.'],
        [/^(.+) 未连接或不可用，需检查来源$/,'$1 is disconnected or unavailable. Check the source.'], [/^(.+) 须在目标空间核对预设$/,'Verify preset $1 in the target workspace.'],
        [/^(.+) 未在本空间注册$/,'$1 is not registered here.'], [/^角色绑定未完成（.+），请在会话选择器检查配置$/,'The role was not applied. Check the role selector in this chat.'],
        [/^角色会话模型 "(.+)" 不可用，按显式路由切换至 "(.+)"。$/,'Model "$1" is unavailable. Switched to "$2" using the configured route.'],
        [/^空间「(.+)」有 (\d+) 个绑定目录丢失$/,'$1 · Missing directories: $2'], [/^缺失路径：(.+)。请前往详情页重新定位目录。$/,'Missing: $1. Relocate the directories in Workspace Details.'],
        [/^主界面已移除插件「(.+)」，但空间「(.+)」仍在使用$/,'$2 still uses $1, which was removed from the main app.'], [/^空间「(.+)」新安装了独占插件「(.+)」$/,'$1 installed a workspace-only plugin: $2'],
        [/^当前仅在该工作空间生效（来源：(.+)），主界面未受影响。重载空间时将自动保留。$/,(_,src)=>`Workspace only (${src==='内置/市场'?'built-in/marketplace':src}). Retained on reload. The main app is unchanged.`],
        [/^共享 MCP「(.+)」在主界面未启用，但空间「(.+)」已勾选它$/,'$2 selected shared MCP server $1, which is disabled in the main app.'],
        [/^空间「(.+)」有 (\d+) 个启用的定时任务，但未开启长期常驻$/,'$1 · Active schedules: $2. Keep-alive is off.'],[/^定时任务：(.+)。开启「长期常驻」.*$/,'Schedules: $1. Keep this workspace alive to run them when its window closes.'],
        [/^空间「(.+)」上次运行异常退出$/,'$1 stopped unexpectedly'], [/^(.+)。可尝试以安全模式启动或一键回滚至上一份配置快照。$/,(_,msg,d)=>`${feedback(msg,d+1)}. Try safe mode or restore the previous snapshot.`],
        [/^(.+) · 无法检查订阅$/,'$1 · Subscription check failed'], [/^(.+) · 无法读取角色申请$/,'$1 · Cannot read role requests'], [/^(.+) 申请处理角色冲突$/,'$1 · Role conflict request'],
        [/^允许工具组：(.+)$/,'Allow groups: $1'], [/^申请启用：(.+)$/,'Requested groups: $1'], [/^(.+) · 订阅冲突：(.+)$/,'$1 · Subscription conflict: $2'],
        [/^(.+) · AI 申请：(.+)$/,(_,space,action,d)=>`${space} · AI request: ${feedback(action,d+1)}`], [/^批准(.+)$/,(_,action,d)=>`Approve: ${feedback(action,d+1)}`],
        [/^(.+)，请手动重载空间$/,(_,msg,d)=>`${feedback(msg,d+1)}. Reload the workspace manually.`], [/^(.+)，已处理$/,(_,msg,d)=>`${feedback(msg,d+1)}. Done.`],
        [/^上次主值 (.*)，本地 (.*)，主界面 (.*)。两种选择都保留订阅；采用后请手动重载。$/,(_,old,local,main)=>`Previous: ${old}; local: ${local}; main: ${main}. Both choices keep the subscription. Reload after applying.`.replaceAll('未显式设置','unset')],
        [/^(.+)。修改设置后请手动重载。$/,(_,changes)=>`${changes.replaceAll('未显式设置','unset')}. Reload after applying.`],
        [/^已从空间「(.+)」彻底移除(?:独占)?插件「(.+)」$/,'Removed plugin $2 from $1'], [/^已将 MCP「(.+)」导入至空间「(.+)」独立直连$/,'Imported $1 as a direct connection in $2'],
        [/^已从空间「(.+)」移除共享 MCP「(.+)」$/,'Removed shared MCP $2 from $1'],[/^已为空间「(.+)」开启长期常驻保活$/,'Keep-alive enabled for $1'],[/^已回滚至快照 (.+)$/,'Restored snapshot $1'],[/^已重新启动空间「(.+)」（port=(.+)）$/,'Restarted $1 (port $2)']
      ]
      function feedback(value, depth=0) {
        if (store.state.lang!=='en' || typeof value!=='string' || value.length>4096 || depth>4) return value
        if (Object.hasOwn(serviceMessages,value)) return serviceMessages[value]
        for (const [pattern,replacement] of servicePatterns) if (pattern.test(value)) {
          if (typeof replacement==='function') return replacement(...value.match(pattern), depth)
          return value.replace(pattern,replacement)
        }
        return value
      }
      function localizeFeedback(route,data) {
        if (typeof data.error==='string') data.error=feedback(data.error)
        if (route==='/events/resolve' && data.message) data.message=feedback(data.message)
        if (route!=='/roles') return
        for (const row of [data,data.session,...(Array.isArray(data.rows)?data.rows:[]),...(Array.isArray(data.pending)?data.pending:[])]) {
          if (!row || typeof row!=='object') continue
          if (Array.isArray(row.conflicts)) row.conflicts=row.conflicts.map(text=>feedback(text))
          for (const k of ['reason','routeNotice','roleNotice','blocked']) if(typeof row[k]==='string') row[k]=feedback(row[k])
        }
      }

      // ── HTTP 请求封装（永远 .text() 再 parse、永远不 reject） ──────────────
      function requestJson(route, init) {
        return fetch(API + route, Object.assign({ credentials: 'same-origin' }, init || {})).then(function (res) {
          return res.text().then(function (raw) {
            var data = null
            try { data = raw ? JSON.parse(raw) : null } catch (_e) { data = null }
            if (data && store.state.lang==='en') localizeFeedback(route,data)
            if (!res.ok || !data || data.ok === false) {
              return {
                ok: false,
                status: res.status,
                data: data,
                error: (data && data.error) || ('HTTP ' + res.status),
              }
            }
            return { ok: true, status: res.status, data: data }
          })
        }).catch(function (err) {
          return { ok: false, status: 0, data: null, error: String(err && err.message ? err.message : err) }
        })
      }

      function postJson(route, body) {
        return requestJson(route, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body || {}),
        })
      }

      // Shared request adapter for the inlined phase-2 panels: GET passes only
      // the route, POST passes the body, and both resolve to the unwrapped JSON.
      function panelRequest(route, body) {
        var pending = body === undefined ? requestJson(route) : postJson(route, body)
        return pending.then(function (r) {
          if (r.ok) return r.data || { ok: true }
          var data = r.data && typeof r.data === 'object' && !Array.isArray(r.data) ? r.data : {}
          return Object.assign({}, data, { ok: false, error: r.error || data.error || ('HTTP ' + r.status) })
        })
      }

      function formatBytes(n) {
        if (!n || n <= 0) return '0 B'
        if (n < 1024) return n + ' B'
        if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
        return (n / (1024 * 1024)).toFixed(1) + ' MB'
      }

      // ── 统一原生文件夹选择器（桌面原生桥优先，后端 Windows FolderBrowserDialog 兜底） ──
      function pickDirectory(initialDir, title) {
        try {
          if (window.__DSH_DIRECTORY_PICKER__ && typeof window.__DSH_DIRECTORY_PICKER__.pick === 'function') {
            return Promise.resolve(window.__DSH_DIRECTORY_PICKER__.pick()).then(function (picked) {
              if (!picked) return null
              if (typeof picked === 'string') return picked.trim() || null
              if (typeof picked === 'object') {
                var p = picked.path || picked.directory || (Array.isArray(picked.filePaths) ? picked.filePaths[0] : null)
                return typeof p === 'string' && p.trim() ? p.trim() : null
              }
              return null
            }).catch(function () {
              return postJson('/pick-directory', { initialDir: initialDir || '', title: title || roleText('选择工作目录', 'Select a working directory') }).then(function (r) {
                return (r.ok && r.data && !r.data.canceled && r.data.path) ? r.data.path : null
              })
            })
          }
        } catch (_e) {}
        return postJson('/pick-directory', { initialDir: initialDir || '', title: title || roleText('选择工作目录', 'Select a working directory') }).then(function (r) {
          return (r.ok && r.data && !r.data.canceled && r.data.path) ? r.data.path : null
        })
      }

      // ── 共享客户端状态容器（订阅发布，零额外依赖） ─────────────────────────
      var store = {
        state: {
          mode: 'loading', // 'main' | 'space'
          lang: detectLang(),
          ctx: null,
          // 主界面态
          spaces: [],
          events: [], // 大厅变更事件与审批中心待处理列表
          eventHistory: [], // 变更审批中心过往处理历史记录
          doctorReports: [], // 插件目录持久化保存的历史体检报告摘要
          doctorReportsDir: '', // 体检报告磁盘保存目录
          spaceMetrics: {}, // 各空间实时硬件指标（memoryMB / cpuPercent / processCount / uptimeMs / diskBytes）
          catalog: { plugins: [], mcp: { servers: [], tools: [] }, models: [], skills: [], templates: [], externalToolGateTemplates: [] },
          openTabs: [], // [{ id, name, launchUrl, origin, state, busy, safeMode }]
          activeTabId: 'main', // 'main' | <spaceId>
          hallSubView: 'home', // 'home' | 'create' | 'select' | 'details'
          selectedDetailId: null,
          switcherOpen: false,
          switcherAnchorRect: null,
          contextMenu: null, // { x, y, spaceId }
          busyConfirm: null, // { spaceId, name }
          // 空间态
          spaceInfo: null,
          needsReload: false,
          sessionCtxDrawerOpen: false,
          activeSessionId: '',
          roleSessionId: '',
          roleRefresh: 0,
          promptDialog: null, // { owner, title, description, placeholder, defaultValue, multiline, confirmText, resolve }
          toast: null,
        },
        listeners: [],
        set: function (patch) {
          this.state = Object.assign({}, this.state, typeof patch === 'function' ? patch(this.state) : patch)
          for (var i = 0; i < this.listeners.length; i++) {
            try { this.listeners[i](this.state) } catch (_e) {}
          }
        },
        subscribe: function (fn) {
          this.listeners.push(fn)
          var self = this
          return function () {
            var idx = self.listeners.indexOf(fn)
            if (idx >= 0) self.listeners.splice(idx, 1)
          }
        },
        toast: function (msg, kind) {
          var self = this
          self.set({ toast: { msg: String(msg), kind: kind || 'info', ts: Date.now() } })
          setTimeout(function () {
            if (self.state.toast && Date.now() - self.state.toast.ts >= 3000) {
              self.set({ toast: null })
            }
          }, 3200)
        },
        // 统一异步输入弹窗（替代 Electron 不支持的 window.prompt）
        prompt: function (opts) {
          var self = this
          var prev = self.state.promptDialog
          if (prev && typeof prev.resolve === 'function') {
            try { prev.resolve(null) } catch (_e) {}
          }
          return new Promise(function (resolve) {
            self.set({
              promptDialog: {
                owner: (opts && opts.owner) || 'hall',
                title: (opts && opts.title) || roleText('请输入', 'Enter a value'),
                description: (opts && opts.description) || '',
                placeholder: (opts && opts.placeholder) || '',
                defaultValue: (opts && opts.defaultValue != null) ? String(opts.defaultValue) : '',
                multiline: Boolean(opts && opts.multiline),
                confirmText: (opts && opts.confirmText) || roleText('确定', 'OK'),
                allowEmpty: Boolean(opts && opts.allowEmpty),
                resolve: resolve,
              },
            })
          })
        },
      }

      // 通用输入弹窗组件（按 owner 挂载，零 window.prompt 依赖）
      function PromptModal(props) {
        var st = useWsStore()
        var dlg = st.promptDialog
        var active = Boolean(dlg && dlg.owner === props.owner)
        var _val = React.useState('')
        var val = _val[0], setVal = _val[1]
        var inputRef = React.useRef(null)

        React.useEffect(function () {
          if (active && dlg) {
            setVal(dlg.defaultValue || '')
            setTimeout(function () {
              if (inputRef.current) {
                try {
                  inputRef.current.focus()
                  if (!dlg.multiline && typeof inputRef.current.select === 'function') inputRef.current.select()
                } catch (_e) {}
              }
            }, 10)
          }
        }, [active, dlg])

        if (!active || !dlg) return null

        function closeWith(result) {
          var resolver = dlg.resolve
          store.set({ promptDialog: null })
          if (typeof resolver === 'function') resolver(result)
        }

        function submit() {
          if (!dlg.allowEmpty && !val.trim()) return
          closeWith(val)
        }

        return h('div', {
          className: 'dshws-modal-mask',
          style: { zIndex: 1450 },
          onClick: function () { closeWith(null) },
        },
          h('div', {
            className: 'dshws-modal',
            style: { width: dlg.multiline ? 520 : 420 },
            onClick: function (e) { e.stopPropagation() },
          },
            h('h3', { style: { margin: '0 0 8px', fontSize: 15.5 } }, dlg.title),
            dlg.description && h('p', { style: { margin: '0 0 12px', fontSize: 12.5, lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary,#9ca3af)', whiteSpace: 'pre-wrap' } }, dlg.description),
            dlg.multiline
              ? h('textarea', {
                  ref: inputRef,
                  className: 'dshws-textarea',
                  style: { minHeight: 130, marginBottom: 14 },
                  placeholder: dlg.placeholder,
                  value: val,
                  onChange: function (e) { setVal(e.target.value) },
                  onKeyDown: function (e) {
                    if (e.key === 'Escape') { e.preventDefault(); closeWith(null) }
                  },
                })
              : h('input', {
                  ref: inputRef,
                  className: 'dshws-input',
                  style: { marginBottom: 14 },
                  placeholder: dlg.placeholder,
                  value: val,
                  onChange: function (e) { setVal(e.target.value) },
                  onKeyDown: function (e) {
                    if (e.key === 'Enter') { e.preventDefault(); submit() }
                    else if (e.key === 'Escape') { e.preventDefault(); closeWith(null) }
                  },
                }),
            h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8 } },
              h('button', { type: 'button', className: 'dshws-btn', onClick: function () { closeWith(null) } }, roleText('取消', 'Cancel')),
              h('button', {
                type: 'button',
                className: 'dshws-btn dshws-btn-primary',
                disabled: !dlg.allowEmpty && !val.trim(),
                onClick: submit,
              }, dlg.confirmText)
            )
          )
        )
      }

      function useWsStore() {
        return React.useSyncExternalStore(subscribeStore, getSnapshot, getSnapshot)
      }
      function subscribeStore(listener) { return store.subscribe(listener) }
      function getSnapshot() { return store.state }

      // Keep a child render failure inside this panel, before the host retires its slot.
      class PanelBoundary extends React.Component {
        state = { failed: false }
        static getDerivedStateFromError() { return { failed: true } }
        componentDidCatch(error, info) {
          console.error('[' + PLUGIN_ID + '] ' + this.props.panelKey, error.name, info.componentStack)
        }
        render() {
          if (!this.state.failed) return this.props.children
          return h('div', { className: 'dshws-root', role: 'alert', style: { padding: 24 } },
            h('p', null, t('panelError')),
            h('button', { type: 'button', className: 'dshws-btn', onClick: () => {
              store.set({ hallSubView: 'home', activeSessionId: '' })
              this.setState({ failed: false })
            } }, t('recoverPanel')))
        }
      }
      function guardedPanel(key, Panel) {
        return function WorkspacePanel(props) {
          return h(PanelBoundary, { panelKey: key }, h(Panel, props))
        }
      }

      function t(key) {
        var dict = I18N[store.state.lang] || I18N.zh
        return dict[key] || I18N.zh[key] || key
      }

      // ── 注入样式（支持浅/深主题，且包含空间侧栏真清空 CSS 作用域） ───────────
      function injectStyles() {
        if (document.getElementById(STYLE_ID)) return
        var css = [
          '/* Workspace styles: see DESIGN_SYSTEM.md. */',
          '.dshws-root{flex:1 1 auto;min-height:0;overflow:auto;background:var(--dsw-alias-bg-base,#101217);color:var(--dsw-alias-label-primary,#f3f4f6);font-family:var(--dsw-font-family,"Segoe UI Variable","Microsoft YaHei UI",system-ui,-apple-system,sans-serif);box-sizing:border-box;-webkit-font-smoothing:antialiased}',
          '.dshws-root *{box-sizing:border-box}',
          '.dshws-root :focus-visible{outline:2px solid #3b82f6;outline-offset:1px}',
          '.dshws-hall{max-width:1060px;margin:0 auto;padding:28px 28px 64px}',
          '.dshws-topbar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:24px;padding-bottom:14px;border-bottom:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.14))}',
          '.dshws-stat-strip{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
          '.dshws-hero{display:flex;align-items:center;gap:18px;text-align:left;margin-bottom:24px;padding:20px 22px;border-radius:12px;background:var(--dsw-alias-bg-layer-1,#161922);border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.16));box-shadow:0 2px 8px rgba(0,0,0,0.10)}',
          '.dshws-whale{width:54px;height:54px;flex-shrink:0;border-radius:12px;background:var(--dsw-alias-bg-base,#101217);color:var(--dsw-alias-label-primary,#f3f4f6);border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.20));display:flex;align-items:center;justify-content:center}',
          '.dshws-ws-space-dot{position:absolute;top:-2px;right:-3px;width:7px;height:7px;border-radius:50%;background:#22c55e;border:1.5px solid var(--dsw-specific-sidebar-fill,var(--dsw-alias-bg-base,#101217));pointer-events:none}',
          '.dshws-hero-title{font-size:21px;font-weight:600;letter-spacing:-0.015em;margin:0 0 4px;color:var(--dsw-alias-label-primary,#f3f4f6)}',
          '.dshws-hero-sub{font-size:13px;color:var(--dsw-alias-label-secondary,#9ca3af);line-height:1.55;margin:0}',
          '.dshws-cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;margin-top:16px}',
          '@media(max-width:780px){.dshws-cards{grid-template-columns:1fr}}',
          '.dshws-card{background:var(--dsw-alias-bg-layer-1,#161922);border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.16));border-radius:10px;padding:18px 20px;cursor:pointer;transition:border-color 120ms cubic-bezier(0.2,0,0,1),background-color 120ms cubic-bezier(0.2,0,0,1),box-shadow 120ms cubic-bezier(0.2,0,0,1);display:flex;align-items:flex-start;gap:14px;text-align:left;color:var(--dsw-alias-label-primary,#f3f4f6)}',
          '.dshws-card-col{flex-direction:column;align-items:stretch;gap:10px}',
          '.dshws-card:hover{border-color:rgba(59,130,246,0.55);background:var(--dsw-alias-interactive-bg-hover,rgba(148,163,184,0.09));box-shadow:0 4px 14px rgba(0,0,0,0.14)}',
          '.dshws-card-icon{width:36px;height:36px;flex-shrink:0;border-radius:8px;background:var(--dsw-alias-bg-base,#101217);border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.18));display:flex;align-items:center;justify-content:center;font-size:16px;font-weight:600;color:var(--dsw-alias-label-primary,#f3f4f6)}',
          '.dshws-card-body{display:flex;flex-direction:column;gap:4px;min-width:0;flex:1}',
          '.dshws-card-title{font-size:14.5px;font-weight:600;color:var(--dsw-alias-label-primary,#f3f4f6);display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
          '.dshws-cards .dshws-card{min-width:0;overflow-wrap:anywhere}.dshws-cards .dshws-card:active{box-shadow:inset 0 0 0 1px currentColor}',
          '.dshws-cards .dshws-badge{color:var(--dsw-alias-label-primary,#f3f4f6);white-space:normal}.dshws-cards .dshws-badge-isolated{background:rgba(37,99,235,.12);border-color:rgba(37,99,235,.4)}',
          '@media(prefers-reduced-motion:reduce){.dshws-root :is(.dshws-card,.dshws-btn,.dshws-nav-item){transition:none}}',
          '.dshws-card-desc{font-size:12.5px;line-height:1.55;color:var(--dsw-alias-label-secondary,#9ca3af)}',
          // Transparent controls must change text with the section surface on a theme switch.
          '.dshws-next.dshws-startup :is(label,summary){transition-property:background-color,border-color,box-shadow}',
          '.dshws-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:32px;padding:0 12px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.22));background:var(--dsw-alias-bg-layer-2,#1c202c);color:var(--dsw-alias-label-primary,#f3f4f6);font-size:12.5px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background-color 120ms cubic-bezier(0.2,0,0,1),border-color 120ms cubic-bezier(0.2,0,0,1),color 120ms cubic-bezier(0.2,0,0,1)}',
          '.dshws-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(148,163,184,0.14));border-color:var(--dsw-alias-label-tertiary,#64748b)}',
          '.dshws-btn:disabled{opacity:0.45;cursor:not-allowed}',
          '.dshws-btn-primary{background:#2563eb;border-color:#2563eb;color:#ffffff}',
          '.dshws-btn-primary:hover:not(:disabled){background:#1d4ed8;border-color:#1d4ed8}',
          '.dshws-btn-danger{border-color:rgba(220,38,38,0.42);color:#ef4444;background:transparent}',
          '.dshws-btn-danger:hover:not(:disabled){background:rgba(220,38,38,0.12);border-color:rgba(220,38,38,0.65)}',
          '.dshws-btn-sm{min-height:28px;padding:0 10px;font-size:12px;border-radius:6px}',
          '.dshws-input,.dshws-textarea,.dshws-select{width:100%;padding:8px 10px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.22));background:var(--dsw-alias-bg-base,#101217);color:var(--dsw-alias-label-primary,#f3f4f6);font-size:13px;font-family:inherit;outline:none;transition:border-color 120ms ease}',
          '.dshws-input:focus,.dshws-textarea:focus,.dshws-select:focus{border-color:#3b82f6;box-shadow:0 0 0 2px rgba(59,130,246,0.18)}',
          '.dshws-textarea{min-height:92px;resize:vertical;font-family:"Cascadia Mono",ui-monospace,Consolas,monospace;font-size:12.5px;line-height:1.55}',
          '.dshws-panel{background:var(--dsw-alias-bg-layer-1,#161922);border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.16));border-radius:10px;padding:18px}',
          '.dshws-badge{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;font-size:11.5px;font-weight:500;white-space:nowrap;flex-shrink:0;background:var(--dsw-alias-bg-base,#101217);border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.18));color:var(--dsw-alias-label-secondary,#9ca3af)}',
          '.dshws-badge-warn{border-color:rgba(217,119,6,0.5);color:#d97706;background:rgba(217,119,6,0.12)}',
          '.dshws-badge-danger{border-color:rgba(220,38,38,0.5);color:#ef4444;background:rgba(220,38,38,0.12)}',
          '.dshws-badge-isolated{border-color:rgba(139,92,246,0.55);color:#a78bfa;background:rgba(139,92,246,0.14)}',
          '.dshws-mode-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}',
          '.dshws-cc{container-type:inline-size;margin-bottom:16px}.dshws-cc .dshws-mode-grid{grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}.dshws-cc .dshws-mode-card:hover{border-color:var(--dsw-alias-label-secondary,currentColor)}.dshws-cc .dshws-mode-card:focus-visible{outline:2px solid currentColor;outline-offset:2px}@container (max-width:860px){.dshws-cc .dshws-mode-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}@container (max-width:440px){.dshws-cc .dshws-mode-grid{grid-template-columns:1fr}}',
          '.dshws-mode-card{padding:11px 13px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.20));background:var(--dsw-alias-bg-base,#101217);cursor:pointer;text-align:left;display:flex;flex-direction:column;gap:4px;transition:border-color 140ms ease,background-color 140ms ease}',
          '.dshws-mode-card[data-active="true"]{border-color:#3b82f6;background:rgba(59,130,246,0.10)}',
          '.dshws-mode-card[data-active="true"][data-isolated="true"]{border-color:#8b5cf6;background:rgba(139,92,246,0.12)}',
          '.dshws-adv-box{border-radius:9px;border:1px dashed var(--dsw-alias-border-l2,rgba(148,163,184,0.26));background:var(--dsw-alias-bg-base,#101217);padding:10px 12px;display:flex;flex-direction:column;gap:8px}',
          '.dshws-dot{width:7px;height:7px;border-radius:50%;display:inline-block;flex-shrink:0}',
          '.dshws-dot-running{background:#22c55e}',
          '.dshws-dot-busy{background:#3b82f6;animation:dshws-pulse 1.4s infinite}',
          '.dshws-dot-keepalive{background:#eab308}',
          '.dshws-dot-stopped{background:#6b7280}',
          '.dshws-dot-crashed,.dshws-dot-error{background:#ef4444}',
          '@keyframes dshws-pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:0.45;transform:scale(1.25)}}',
          '@media(prefers-reduced-motion:reduce){.dshws-root *{transition:none !important;animation:none !important}}',
          '.dshws-switcher-backdrop{position:fixed;inset:0;z-index:1190;background:transparent}',
          '.dshws-switcher-pop{position:fixed;z-index:1200;width:284px;max-height:72vh;overflow:auto;border-radius:12px;padding:8px;background:var(--dsw-alias-bg-layer-2,#1c202c);color:var(--dsw-alias-label-primary,#f3f4f6);border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.20));box-shadow:0 16px 40px rgba(0,0,0,0.42)}',
          '.dshws-switcher-row{display:flex;align-items:center;gap:8px;min-height:32px;padding:6px 10px;border-radius:7px;cursor:pointer;font-size:13px;color:var(--dsw-alias-label-primary,#f3f4f6);position:relative;transition:background-color 120ms ease}',
          '.dshws-switcher-row:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(148,163,184,0.12))}',
          '.dshws-switcher-row[data-active="true"]{background:var(--dsw-alias-interactive-bg-hover,rgba(59,130,246,0.16));font-weight:600}',

          '.dshws-views-layer{position:absolute;left:0;right:0;bottom:0;top:var(--dsh-frame-top-clearance,40px);z-index:25;pointer-events:none}',
          '.dshws-view-slot{position:absolute;inset:0;visibility:hidden;pointer-events:none;background:var(--dsw-alias-bg-base,#101217)}',
          '.dshws-view-slot[data-active="true"]{visibility:visible;pointer-events:auto}',
          '.dshws-webview{width:100%;height:100%;border:0;display:flex;background:var(--dsw-alias-bg-base,#101217)}',
          '.dshws-view-slot{display:flex;flex-direction:column}.dshws-view-slot .dshws-webview{flex:1;min-height:0}.dshws-view-slot .dshws-return{align-self:flex-start;margin:4px 8px;min-height:32px}',
          '.dshws-space-state-mask{position:absolute;inset:0;z-index:35;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;background:var(--dsw-alias-bg-base,#101217);color:var(--dsw-alias-label-primary,#f3f4f6);padding:24px;text-align:center}',
          '.dshws-input-row{display:flex;gap:8px;align-items:center}',
          '.dshws-input-row > .dshws-input,.dshws-input-row > .dshws-select{flex:1 1 auto;min-width:0}',
          '.dshws-budget-bar{display:flex;height:10px;border-radius:5px;overflow:hidden;border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.16));background:var(--dsw-alias-bg-base,#101217)}',
          '.dshws-budget-bar>span{display:block;height:100%;transition:width 160ms ease}',
          '.dshws-budget-legend{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:12px;color:var(--dsw-alias-label-secondary,#9ca3af)}',
          '.dshws-budget-legend i{display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:5px;vertical-align:middle}',
          '.dshws-ctx-card{border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.14));border-radius:10px;background:var(--dsw-alias-bg-layer-1,#161922);overflow:hidden}',
          '.dshws-ctx-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 12px;background:rgba(148,163,184,0.06);cursor:pointer;user-select:none}',
          '.dshws-ctx-card-body{padding:10px 12px;display:flex;flex-direction:column;gap:8px}',
          '.dshws-ctx-pre{margin:0;padding:8px 10px;border-radius:6px;background:var(--dsw-alias-bg-base,#101217);font-family:"Cascadia Mono",ui-monospace,Consolas,monospace;font-size:12px;line-height:1.55;white-space:pre-wrap;word-break:break-word;color:var(--dsw-alias-label-primary,#f3f4f6)}',
          '.dshws-ctx-more{border:0;background:transparent;color:#3b82f6;font-size:11.5px;cursor:pointer;padding:2px 0;text-align:left}',
          '.dshws-checklist-box{display:flex;flex-direction:column;gap:8px;padding:10px;border-radius:8px;background:var(--dsw-alias-bg-base,#101217);border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.14));max-height:280px;overflow-y:auto}',
          '.dshws-checklist-grid{display:flex;flex-wrap:wrap;gap:7px}',
          '.dshws-sharing .dshws-checklist-grid label{max-width:100%;white-space:normal;overflow-wrap:anywhere}',
          '.dshws-plugin-list{display:flex;flex-direction:column;gap:8px;width:100%}',
          '.dshws-plugin-row{display:flex;align-items:flex-start;gap:12px;width:100%;padding:12px 14px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.15));background:var(--dsw-alias-bg-base,#101217);cursor:pointer;transition:border-color 120ms ease,background-color 120ms ease;text-align:left}',
          '.dshws-plugin-row:hover{border-color:rgba(148,163,184,0.45);background:var(--dsw-alias-interactive-bg-hover,rgba(148,163,184,0.06))}',
          '.dshws-plugin-row[data-checked="true"]{border-color:#2563eb;background:rgba(37,99,235,0.09)}',
          '.dshws-plugin-row input[type="checkbox"]{margin-top:3px;width:16px;height:16px;flex-shrink:0;cursor:pointer}',
          '.dshws-plugin-body{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:4px}',
          '.dshws-plugin-head{display:flex;align-items:center;gap:7px;flex-wrap:wrap}',
          '.dshws-plugin-title{font-size:13.5px;font-weight:600;color:var(--dsw-alias-label-primary,#f3f4f6)}',
          '.dshws-plugin-pkg{font-family:"Cascadia Mono",ui-monospace,Consolas,monospace;font-size:11.5px;color:var(--dsw-alias-label-tertiary,#6b7280)}',
          '.dshws-plugin-desc{font-size:12.5px;line-height:1.55;color:var(--dsw-alias-label-secondary,#9ca3af);word-break:break-word}',
          '.dshws-tag-official{border-color:rgba(59,130,246,0.45);color:#3b82f6;background:rgba(59,130,246,0.10)}',
          '.dshws-tag-community{border-color:rgba(168,85,247,0.45);color:#a855f7;background:rgba(168,85,247,0.10)}',
          '.dshws-tag-main{border-color:rgba(22,163,74,0.5);color:#15803d;background:rgba(34,197,94,0.13)}',
          '.dshws-modal-mask{position:fixed;inset:0;z-index:1250;background:rgba(0,0,0,0.48);backdrop-filter:blur(2px);display:flex;align-items:center;justify-content:center;padding:20px}',
          '.dshws-modal,.dshws-modal-box{width:min(760px,96vw);max-height:86vh;overflow:auto;border-radius:12px;padding:20px;background:var(--dsw-alias-bg-layer-2,#1c202c);color:var(--dsw-alias-label-primary,#f3f4f6);border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.20));box-shadow:0 20px 56px rgba(0,0,0,0.48)}',
          '.dshws-modal.dshws-sync{width:min(920px,100%);font-size:13px;line-height:1.55;overflow-wrap:anywhere;display:flex;flex-direction:column;gap:12px}',
          '.dshws-sync-bar,.dshws-sync-row{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px}',
          '.dshws-sync-bar .dshws-btn,.dshws-sync .dshws-badge,.dshws-btn.dshws-sync-entry{white-space:normal;max-width:100%}',
          '.dshws-sync-list{overflow:auto;min-height:min(108px,25vh);max-height:48vh;overscroll-behavior:contain;padding:3px}',
          '.dshws-sync-row{padding:8px 12px;border-radius:7px}.dshws-sync-row[data-selected=true]{background:rgba(37,99,235,.12)}',
          '.dshws-sync label{display:flex;align-items:center;gap:8px;min-height:28px;cursor:pointer;border-radius:6px}.dshws-sync label:has(:disabled){cursor:not-allowed}.dshws-sync label:hover:has(:enabled){background:var(--dsw-alias-interactive-bg-hover,rgba(148,163,184,.10))}',
          '.dshws-sync-row label{flex:1 1 320px;min-width:0}.dshws-sync-row code{display:block;font-size:12px;color:var(--dsw-alias-label-secondary,#9ca3af)}',
          '.dshws-sync [role=alert]{padding:8px 12px;border-radius:7px;background:rgba(217,119,6,.14)}',
          '.dshws-banner{position:fixed;top:calc(var(--dsh-frame-top-clearance,40px) + 8px);left:50%;transform:translateX(-50%);z-index:1180;display:flex;align-items:center;gap:10px;padding:8px 14px;border-radius:10px;background:#1e3a8a;color:#eff6ff;border:1px solid #3b82f6;box-shadow:0 10px 28px rgba(0,0,0,0.35);font-size:12.5px}',
          '.dshws-toast{position:fixed;right:20px;bottom:20px;z-index:1300;padding:10px 14px;border-radius:9px;background:var(--dsw-alias-bg-layer-2,#1f2937);color:var(--dsw-alias-label-primary,#f9fafb);border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.20));box-shadow:0 12px 30px rgba(0,0,0,0.35);font-size:12.5px}',
          '.dshws-settings-grid{display:grid;grid-template-columns:216px minmax(0,1fr);gap:24px;max-width:1504px;margin:0 auto;padding:24px clamp(16px,2.2vw,32px);align-items:start}',
          '.wsx{--wsx-stroke:var(--dsw-alias-border-default,rgba(130,144,164,.32));--wsx-hover:var(--dsw-alias-interactive-bg-hover,rgba(120,144,170,.13));--wsx-bg:var(--dsw-alias-bg-base,#101217);font-size:13px;line-height:1.55;min-width:0;overflow-wrap:anywhere}',
          '.wsx :is(h2,h3,h4,p){margin:0}.wsx h2{font-size:18px}.wsx h3{font-size:15px}.wsx h4{font-size:13px}.wsx :is(h2,h3,h4){font-weight:600}',
          '.wsx-stack,.wsx-grid,.wsx-panel{display:grid;grid-template-columns:minmax(0,1fr);align-content:start;gap:12px;min-width:0}.wsx-row{display:flex;align-items:center;flex-wrap:wrap;gap:8px;min-width:0}.wsx-grid{grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr));align-items:start}.wsx-panel{padding:16px;border:1px solid var(--wsx-stroke);border-radius:8px}.wsx :is(label,fieldset){min-width:0;max-width:100%}.wsx fieldset{border:1px solid var(--wsx-stroke);border-radius:6px;padding:12px;margin:0}',
          '.wsx :is(button,input,textarea,select){box-sizing:border-box;max-width:100%;min-width:0;font:inherit;color:inherit;accent-color:#2563eb}.wsx :is(button,input:not([type=checkbox],[type=radio],[type=range],[type=color]),textarea,select){padding:5px 10px;min-height:32px;background:var(--wsx-bg);border:1px solid var(--wsx-stroke);border-radius:5px}.wsx textarea{display:block;width:100%;resize:vertical;min-height:80px}.wsx :is(button,summary,input[type=checkbox],select){cursor:pointer}.wsx :is(button,summary):hover:not(:disabled){background:var(--wsx-hover)}.wsx :disabled{opacity:.52;cursor:not-allowed}.wsx button.wsx-primary,.wsx button.wsx-primary:hover:not(:disabled){background:#155ebb;color:white;border-color:transparent}.wsx button.wsx-primary:hover:not(:disabled){background:#124e99}',
          '.wsx .wsx-note{font-size:12px;color:var(--dsw-alias-label-secondary,#9ca3af)}.wsx .wsx-error{padding:8px 12px;border-inline-start:3px solid #d13438;background:rgba(209,52,56,.10)}.wsx pre{font:12px/1.6 ui-monospace,Consolas,monospace;white-space:pre-wrap;overflow:auto;max-height:22rem;margin:0;background:var(--wsx-hover);border-radius:6px;padding:12px}.wsx table{width:100%;border-collapse:collapse}.wsx :is(td,th){text-align:start;border-bottom:1px solid var(--wsx-stroke);padding:6px 8px;vertical-align:top}.wsx tr:hover{background:var(--wsx-hover)}',
          '.wsx .wsx-nav{border-bottom:1px solid var(--wsx-stroke);padding-bottom:8px;margin-bottom:4px}.wsx .wsx-nav button{border-color:transparent;background:transparent}.wsx .wsx-nav button[aria-current=page],.wsx .wsx-choice[aria-pressed=true]{background:var(--wsx-hover);box-shadow:inset 0 -3px var(--wsx-accent,#3986ec);font-weight:600}.wsx .wsx-brand{display:inline-grid;place-items:center;min-width:32px;height:32px;border-radius:8px;background:var(--wsx-hover);border-inline-start:4px solid var(--wsx-accent,#3986ec)}.wsx .wsx-choice{text-align:start;padding:8px 16px;min-height:44px}.wsx .wsx-choice:disabled{opacity:1}.wsx .wsx-choice:disabled:not([aria-pressed=true]){opacity:.6}',
          '@media(max-width:820px){.dshws-settings-grid{grid-template-columns:1fr}}',
          '.dshws-nav-item{display:flex;align-items:center;gap:8px;width:100%;min-height:34px;padding:7px 11px;border-radius:7px;border:0;background:transparent;color:var(--dsw-alias-label-secondary,#9ca3af);cursor:pointer;text-align:left;font-size:13px;transition:background-color 120ms ease,color 120ms ease}',
          '.dshws-nav-item:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(148,163,184,0.10));color:var(--dsw-alias-label-primary,#f3f4f6)}',
          '.dshws-nav-item[data-active="true"]{background:var(--dsw-alias-interactive-bg-hover,rgba(59,130,246,0.15));color:var(--dsw-alias-label-primary,#f3f4f6);font-weight:600}',
          '.dshws-row-disabled{opacity:0.55;cursor:not-allowed}',
          '.dshws-roles{font:inherit;font-size:13px;line-height:1.55;overflow-wrap:anywhere;min-width:0;color:var(--dsw-alias-label-primary,#f3f4f6)}',
          '.dshws-roles h2{font-size:17px;font-weight:600;margin:0}.dshws-roles strong{font-size:13.5px;font-weight:600}',
          '.dshws-role-row,.dshws-role-actions{display:flex;align-items:center;flex-wrap:wrap;gap:8px}.dshws-role-row{justify-content:space-between;gap:12px}',
          '.dshws-role-stack{display:grid;grid-template-columns:minmax(0,1fr);gap:12px}.dshws-role-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:12px}',
          '.dshws-role-item{border-top:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,.16));padding:12px 0}.dshws-role-summary{flex:1 1 220px;min-width:0}',
          '.dshws-role-note,.dshws-roles dt{font-size:12px;color:var(--dsw-alias-label-secondary,#9ca3af)}.dshws-role-notice{background:rgba(217,119,6,.14);padding:8px 12px;border-radius:7px}',
          '.dshws-roles dl{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,3fr);gap:6px 12px;margin:0}.dshws-roles dd{margin:0;white-space:pre-wrap;max-height:10em;overflow:auto}',
          '.dshws-roles .dshws-role-diff{grid-template-columns:minmax(0,1fr) repeat(2,minmax(0,2fr))}.dshws-role-diff dd{background:var(--dsw-alias-bg-base,#101217);border-radius:5px;padding:4px 8px}',
          '.dshws-roles fieldset{border:0;margin:0;padding:0;min-width:0}.dshws-roles legend{padding:0}.dshws-role-field{display:grid;gap:4px;min-width:0;align-content:start}',
          '.dshws-roles :is(summary,.dshws-role-check){cursor:pointer;min-height:28px;padding:4px;border-radius:5px}.dshws-role-check{display:inline-flex;gap:6px;align-items:center}.dshws-role-check input{flex:none}',
          '.dshws-roles :is(summary,.dshws-role-check):hover{background:var(--dsw-alias-interactive-bg-hover,rgba(148,163,184,.1))}.dshws-roles :is(input,textarea,select):hover{border-color:var(--dsw-alias-label-secondary,#9ca3af)}',
          '.dshws-roles :is(input,textarea,select){min-width:0}.dshws-roles :is(select,input[type=checkbox]){cursor:pointer}.dshws-roles :is(button,select,input,textarea):disabled{cursor:not-allowed;opacity:.55}',
          '.dshws-roles :focus-visible,.dshws-role-pill:focus-visible{outline:2px solid #3b82f6;outline-offset:1px}.dshws-roles :is(summary,button,.dshws-role-check):active,.dshws-role-pill:active{opacity:.8}',
          '.dshws-role-pill span{max-width:14ch;overflow:hidden;text-overflow:ellipsis}.dshws-role-pill[data-notice=true]{border-color:#d97706}',
          '.dshws-role-page,.dshws-role-page *{box-sizing:border-box}.dshws-roles .dshws-btn{white-space:normal;max-width:100%;overflow-wrap:anywhere}',
          '.dshws-settings-nav{display:flex;flex-direction:column;gap:4px}.dshws-root .dshws-settings-grid:has([data-role-detail]){grid-template-columns:minmax(0,1fr);max-width:1504px}.dshws-settings-grid:has([data-role-detail])>.dshws-settings-nav,.wsx:has([data-role-detail])>.wsx-row{display:none}',
          '@media(prefers-reduced-motion:no-preference){.dshws-roles :is(summary,.dshws-role-check){transition:background-color 120ms cubic-bezier(.2,0,0,1)}}',
          '@media(prefers-reduced-motion:reduce){.dshws-roles *,.dshws-role-pill{transition:none !important}}',
          '/* Keep the native sidebar and settings available in the workspace. */',
        ].join('\n')
        var el = document.createElement('style')
        el.id = STYLE_ID
        el.textContent = css
        document.head.appendChild(el)
        const theme = document.createElement('link')
        theme.rel = 'stylesheet'
        theme.href = API + '/hall/theme.css'
        document.head.appendChild(theme)
        return function () { el.remove(); theme.remove() }
      }

      // ── SVG 图标（100% 复用官方 FishLogo.tsx 矢量路径 + 统一侧栏线性图标，Q68） ──
      var OFFICIAL_FISH_LOGO_PATH = 'M22.9168 1.43018C22.6713 1.31018 22.5658 1.53918 22.4223 1.65519C22.3733 1.69269 22.3318 1.74169 22.2903 1.78669C21.9317 2.1697 21.5127 2.42121 20.9657 2.39121C20.1657 2.34621 19.4827 2.59771 18.8787 3.20973C18.7502 2.45521 18.3236 2.0047 17.6746 1.71569C17.3351 1.56568 16.9916 1.41518 16.7536 1.08867C16.5876 0.856163 16.5421 0.597155 16.4591 0.341647C16.4061 0.187643 16.3536 0.0301382 16.1761 0.00363739C15.9836 -0.0263635 15.9081 0.135141 15.8326 0.270145C15.5306 0.822162 15.4136 1.43018 15.4251 2.0462C15.4516 3.43174 16.0366 4.53527 17.1991 5.3203C17.3311 5.4103 17.3651 5.5003 17.3236 5.63181C17.2441 5.90231 17.1501 6.16482 17.0671 6.43533C17.0141 6.60784 16.9351 6.64584 16.7501 6.57033C16.1121 6.30383 15.5611 5.90931 15.074 5.4328C14.2475 4.63328 13.5 3.75075 12.568 3.05973C12.349 2.89822 12.13 2.74822 11.9034 2.60522C10.9524 1.68169 12.028 0.923165 12.277 0.833162C12.5375 0.739159 12.3675 0.41615 11.5259 0.42015C10.6844 0.42365 9.91439 0.705658 8.93286 1.08117C8.78935 1.13767 8.63835 1.17867 8.48384 1.21267C7.59332 1.04367 6.66829 1.00617 5.70226 1.11517C3.88321 1.31768 2.43016 2.1777 1.36213 3.64575C0.0790928 5.4103 -0.222916 7.41536 0.146595 9.50642C0.535106 11.7105 1.66014 13.535 3.38869 14.9616C5.18125 16.4406 7.24581 17.1657 9.60138 17.0266C11.0319 16.9441 12.6245 16.7526 14.421 15.2321C14.874 15.4576 15.3496 15.5476 16.1381 15.6151C16.7456 15.6716 17.3306 15.5851 17.7836 15.4911C18.4931 15.3411 18.4441 14.6841 18.1876 14.5636C16.1081 13.595 16.5646 13.9891 16.1496 13.67C17.2061 12.42 18.8202 10.1979 19.3182 7.17235C19.3672 6.83834 19.4297 6.36783 19.4222 6.09732C19.4182 5.93231 19.4562 5.86831 19.6447 5.84931C20.1657 5.78931 20.6712 5.64681 21.1357 5.3913C22.4833 4.65528 23.0268 3.44624 23.1548 1.9972C23.1738 1.77569 23.1508 1.54668 22.9168 1.43018ZM11.1749 14.4736C9.15936 12.889 8.18184 12.3675 7.77832 12.39C7.40081 12.4125 7.46881 12.8445 7.55182 13.126C7.63882 13.404 7.75182 13.5955 7.91033 13.8396C8.01983 14.0011 8.09533 14.2411 7.80083 14.4216C7.15181 14.8231 6.02327 14.2866 5.97027 14.2601C4.65673 13.4865 3.5587 12.4655 2.78467 11.069C2.03715 9.72493 1.60314 8.28289 1.53164 6.74384C1.51264 6.37233 1.62214 6.24082 1.99215 6.17332C2.47916 6.08332 2.98118 6.06432 3.46769 6.13582C5.52476 6.43633 7.27581 7.35586 8.74385 8.8129C9.58188 9.64243 10.2159 10.634 10.8689 11.6025C11.5634 12.631 12.3105 13.611 13.262 14.4146C13.598 14.6961 13.866 14.9101 14.1225 15.0681C13.349 15.1546 12.058 15.1731 11.1749 14.4746L11.1749 14.4736ZM12.141 8.25988C12.141 8.09488 12.273 7.96338 12.439 7.96338C12.4765 7.96338 12.5105 7.97088 12.541 7.98188C12.5825 7.99688 12.6205 8.01938 12.6505 8.05338C12.7035 8.10588 12.7335 8.18088 12.7335 8.25988C12.7335 8.42489 12.6015 8.55639 12.4355 8.55639C12.2695 8.55639 12.141 8.42489 12.141 8.25988ZM15.1415 9.79893C14.949 9.87793 14.7565 9.94544 14.5715 9.95294C14.2845 9.96794 13.9715 9.85143 13.8015 9.70893C13.5375 9.48742 13.3485 9.36342 13.2695 8.97691C13.2355 8.8119 13.2545 8.55639 13.2845 8.40989C13.3525 8.09438 13.277 7.89187 13.0545 7.70787C12.8735 7.55786 12.643 7.51636 12.39 7.51636C12.2955 7.51636 12.209 7.47486 12.1445 7.44136C12.039 7.38886 11.9519 7.25735 12.035 7.09585C12.0615 7.04335 12.19 6.91584 12.22 6.89334C12.5635 6.69784 12.9595 6.76184 13.326 6.90834C13.6655 7.04735 13.9225 7.30236 14.292 7.66287C14.6695 8.09838 14.7375 8.21838 14.9525 8.54539C15.1225 8.8009 15.277 9.06341 15.3831 9.36392C15.4471 9.55142 15.3641 9.70493 15.1415 9.79893Z'

      function WhaleLogoSvg(props) {
        var sz = (props && props.size) || 38
        return h('svg', {
          width: sz,
          height: (sz * 17.04) / 23.16,
          viewBox: '0 0 23.16 17.04',
          fill: 'none',
          'aria-hidden': 'true',
        },
          h('path', {
            d: OFFICIAL_FISH_LOGO_PATH,
            fill: 'currentColor',
          }),
        )
      }

      function WorkspacesIcon(props) {
        var sz = (props && props.size) || 18
        return h('svg', { width: sz, height: sz, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
          h('rect', { x: 3, y: 3, width: 7, height: 7, rx: 1.5 }),
          h('rect', { x: 14, y: 3, width: 7, height: 7, rx: 1.5 }),
          h('rect', { x: 3, y: 14, width: 7, height: 7, rx: 1.5 }),
          h('rect', { x: 14, y: 14, width: 7, height: 7, rx: 1.5 })
        )
      }

      function GearIcon(props) {
        var sz = (props && props.size) || 18
        return h('svg', { width: sz, height: sz, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
          h('circle', { cx: 12, cy: 12, r: 3.2 }),
          h('path', { d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z' })
        )
      }

      // ── 双模多视图控制器（原生 WebContentsView 补丁优先，零补丁 <webview> 兜底） ──
      function hasNativeTabsBridge() {
        return Boolean(window.dshWorkspaceTabs && typeof window.dshWorkspaceTabs.switchTo === 'function')
      }

      var hydratedRunningTabs = false

      function triggerSpaceSelfReload() {
        var spId = store.state.spaceInfo && store.state.spaceInfo.spaceId
        store.toast(roleText('正在重启空间 Host 并切换到新视图...', 'Restarting the workspace host and switching to the new view…'), 'info')
        if (spId && window.dshHallShell?.reloadSpace) return shellAction(shell=>shell.reloadSpace(spId))
        if (spId && window.dshWorkspaceTabs && typeof window.dshWorkspaceTabs.requestReload === 'function') {
          try {
            window.dshWorkspaceTabs.requestReload(spId)
            return
          } catch (_e) {}
        }
        void postJson('/space-reload', {}).then(function (r) {
          if (!r.ok) {
            store.toast(r.error || roleText('重载空间失败，请返回主界面重试', 'Could not reload the workspace. Return to the main app and try again.'), 'error')
          }
        })
      }
      function entryBusy(id) {
        const st=store.state, current=st.spaces.find(s=>s.id===id)?.runtime || st.openTabs.find(s=>s.id===id)
        // Last-known attention can survive disconnection. Never use it as
        // evidence for a lifecycle decision. HostManager rechecks live work.
        return !!(current?.busy || ['starting','stopping'].includes(current?.state))
      }
      function entryBusyMessage() {
        const error=roleText('空间正忙或正在切换状态。本次没有重启，请空闲后重试。','Workspace busy or changing state. No restart was scheduled. Retry when idle.')
        store.toast(error,'error')
        return {ok:false,error}
      }
      function reloadSpaceById(spaceId) {
        if (!spaceId) return Promise.resolve()
        if (entryBusy(spaceId)) return Promise.resolve(entryBusyMessage())
        store.toast(roleText('正在重启空间 Host...', 'Restarting the workspace host…'), 'info')
        return postJson('/spaces/reload', { id: spaceId }).then(function (r) {
          if (!r.ok) {
            if(r.data?.blocked || r.data?.code==='SPACE_BUSY') return entryBusyMessage()
            store.toast(roleText('重启失败: ', 'Restart failed: ') + r.error, 'error')
            return r
          }
          var rt = r.data && r.data.runtime
          if (window.dshHallShell) return openSpaceTab(spaceId)
          if (rt && rt.launchUrl) {
            var sp = store.state.spaces.find(function (s) { return s.id === spaceId })
            var updatedTab = {
              id: spaceId,
              name: (sp && sp.name) || spaceId,
              launchUrl: rt.launchUrl,
              origin: rt.origin,
              port: rt.port,
              state: rt.state || 'running',
              busy: Boolean(rt.busy),
              safeMode: Boolean(rt.safeMode),
            }
            var nextTabs = store.state.openTabs.filter(function (x) { return x.id !== spaceId })
            nextTabs.push(updatedTab)
            store.set({ openTabs: nextTabs, activeTabId: spaceId, switcherOpen: false, contextMenu: null })
            if (hasNativeTabsBridge()) {
              try { window.dshWorkspaceTabs.openOrFocus(updatedTab) } catch (_e) {}
            }
          }
          void refreshMainData()
          return r
        })
      }

      function activateTab(tabId) {
        if (window.dshHallShell && (store.state.mode === 'space' || tabId !== 'main')) {
          store.set({ switcherOpen: false, contextMenu: null })
          return tabId === 'main' ? shellAction(shell => shell.main('start')) : openSpaceTab(tabId)
        }
        if (store.state.mode === 'space') {
          // 空间视图内点击切换：通知外层主窗口执行标签页切换
          store.set({ switcherOpen: false, contextMenu: null })
          try {
            if (window.dshWorkspaceTabs && typeof window.dshWorkspaceTabs.switchTo === 'function') {
              window.dshWorkspaceTabs.switchTo(tabId)
              return
            }
            store.toast(roleText('请从打开此空间的窗口切换。','Switch from the window that opened this workspace.'),'info')
          } catch (_e) {}
          return
        }

        store.set({ activeTabId: tabId, switcherOpen: false, contextMenu: null })
        if (hasNativeTabsBridge()) {
          if (tabId === 'main') {
            try { window.dshWorkspaceTabs.switchTo('main') } catch (_e) {}
          } else {
            var targetTab = store.state.openTabs.find(function (x) { return x.id === tabId })
            if (targetTab && targetTab.launchUrl) {
              try { window.dshWorkspaceTabs.openOrFocus(targetTab) } catch (_e) {}
            } else {
              void openSpaceTab(tabId)
            }
          }
        }
        if (tabId === 'main') {
          try {
            var layout = store.state.ctx && store.state.ctx.get('layout')
            if (layout && typeof layout.selectPanel === 'function') {
              layout.selectPanel(null) // P0-01 铁律：回主会话一律传 null，严禁传 'conversation'
            }
          } catch (_e) {}
        }
      }

      function openHallView(subView) {
        if (store.state.mode === 'space') {
          if (window.dshHallShell) {
            const sidebarWidth = store.state.sidebarWidth
            store.set({switcherOpen:false,contextMenu:null})
            const focus=subView==='events'?(store.state.monitorFocus==='tools'?'tools':'overview'):null
            return shellAction(shell => shell.showHall({...(sidebarWidth?{sidebarWidth}:{}),...(focus?{monitorFocus:focus}:{})}))
          }
          try {
            if (window.dshWorkspaceTabs && typeof window.dshWorkspaceTabs.openHall === 'function') {
              window.dshWorkspaceTabs.openHall(subView || 'home')
              return
            }
            store.toast(roleText('请从主界面打开大厅。','Open the hall from the main app.'),'info')
          } catch (_e) {}
          return
        }
        // The standalone hall already is the hall. Never start Main from here.
        if (window.dshHallShell && window.dshHallShell.kind === 'hall') {
          store.set({ activeTabId: 'main', hallSubView: subView || 'home', switcherOpen: false, contextMenu: null })
          return
        }
        store.set({ activeTabId: 'main', hallSubView: subView || 'home', switcherOpen: false, contextMenu: null })
        if (hasNativeTabsBridge()) {
          try { window.dshWorkspaceTabs.switchTo('main') } catch (_e) {}
        }
        try {
          var layout = store.state.ctx && store.state.ctx.get('layout')
          if (layout && typeof layout.selectPanel === 'function') {
            layout.selectPanel(HALL_PANEL_ID)
          }
        } catch (_e) {}
      }

      // The host owns reading marks. Only report an actual, visible, opened
      // main view to retire a *previous Host's* reminder. No event log reads.
      function followEntryView(ctx) {
        if (!ctx || typeof document==='undefined') return
        let id='', binding, offBody, offList, acknowledged='', pending=false, closed=false
        function check() {
          if(closed || pending || !id || acknowledged===id || document.visibilityState!=='visible' || !document.hasFocus?.()) return
          if(binding?.session?.getSnapshot?.()?.openState!=='open') return
          const viewed=id
          pending=true
          void postJson('/attention/open',{sessionId:viewed}).then(result=>{
            pending=false
            if(closed)return
            if(result.ok){acknowledged=viewed;void refreshEntryCounts()}
            if(viewed!==id)check()
          })
        }
        function sync() {
          let sessions
          try { sessions=ctx.get?.('sessions') || ctx.sessions } catch { return }
          if(!sessions?.list?.getSnapshot || !sessions.binding) return
          if(!offList)offList=sessions.list.subscribe(sync)
          const next=Object.values(sessions.list.getSnapshot().byId||{}).find(row=>row.retainedBy?.mainView>0)?.id || ''
          const body=next?sessions.binding(next):undefined
          if(next!==id || body!==binding){
            offBody?.(); id=next; binding=body; acknowledged=''
            offBody=body?.session?.subscribe?.(check)
          }
          check()
        }
        sync()
        document.addEventListener?.('visibilitychange',sync)
        window.addEventListener?.('focus',sync)
        const timer=typeof setInterval==='function' && setInterval(sync,5000)
        return ()=>{
          closed=true;offList?.();offBody?.()
          if(timer)clearInterval(timer)
          document.removeEventListener?.('visibilitychange',sync);window.removeEventListener?.('focus',sync)
        }
      }
      let entryRequest=null
      function refreshEntryCounts(){
        if(entryRequest)return entryRequest
        entryRequest=requestJson('/attention',{cache:'no-store'}).then(r=>{
          if(!r.ok || !r.data?.counts || typeof r.data.counts!=='object')return
          const next=Object.create(null)
          for(const [id,count] of Object.entries(r.data.counts)){
            if(count && entryKinds.every(k=>Number.isSafeInteger(count[k]) && count[k]>=0))next[id]=count
            else if(count===null && store.state.entryCounts?.[id])next[id]=store.state.entryCounts[id]
          }
          if(JSON.stringify(next)!==JSON.stringify(store.state.entryCounts))store.set({entryCounts:next})
        }).finally(()=>{entryRequest=null})
        return entryRequest
      }
      function useEntryCounts() {
        React.useEffect(()=>{
          const tick=()=>{if(typeof document==='undefined'||document.visibilityState!=='hidden')void refreshEntryCounts()}
          tick();window.addEventListener?.('focus',tick)
          const timer=typeof setInterval==='function' && setInterval(tick,3000)
          return ()=>{if(timer)clearInterval(timer);window.removeEventListener?.('focus',tick)}
        },[])
      }
      // ── 主 Host 数据刷新与空间启停操作 ───────────────────────────────────
      var spacesSeq = 0, catalogSeq = 0, infoSeq = 0, refreshing = 0
      function refreshMainData() {
        var seq = ++catalogSeq
        return Promise.all([
          refreshSpaces(false),
          requestJson('/catalog').then(function (res) {
            if (seq !== catalogSeq) return
            if (res.ok) store.set({ catalog: res.data })
            else store.toast(res.error, 'error')
          }),
          requestJson('/events').then(function (res) {
            if (seq !== catalogSeq) return
            if (res.ok && res.data && Array.isArray(res.data.events)) {
              store.set({
                events: res.data.events,
                eventHistory: Array.isArray(res.data.history) ? res.data.history : [],
              })
            }
          }),
          requestJson('/spaces/metrics').then(function (res) {
            if (seq !== catalogSeq) return
            if (res.ok && res.data && res.data.metrics) {
              store.set({ spaceMetrics: res.data.metrics })
            }
          }),
          requestJson('/doctor/reports?limit=100').then(function (res) {
            if (seq !== catalogSeq) return
            if (res.ok && res.data && Array.isArray(res.data.reports)) {
              store.set({
                doctorReports: res.data.reports,
                doctorReportsDir: res.data.reportsDir || '',
              })
            }
          }),
        ])
      }

      function refreshSpaceMetrics() {
        return requestJson('/spaces/metrics').then(function (res) {
          if (res.ok && res.data && res.data.metrics) {
            store.set({ spaceMetrics: res.data.metrics })
          }
        })
      }

      function formatBytesCompact(bytes) {
        if (typeof bytes !== 'number' || !isFinite(bytes) || bytes < 0) return '—'
        if (bytes < 1024) return bytes + ' B'
        if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
        if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
        return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB'
      }

      function formatUptimeCompact(ms) {
        if (typeof ms !== 'number' || !isFinite(ms) || ms < 0) return '—'
        var sec = Math.floor(ms / 1000)
        if (sec < 60) return sec + 's'
        var min = Math.floor(sec / 60)
        if (min < 60) return min + 'm'
        var hr = Math.floor(min / 60)
        var remMin = min % 60
        return hr + 'h ' + remMin + 'm'
      }

      function syncTraySpaces(spacesList) {
        if (!hasNativeTabsBridge() || typeof window.dshWorkspaceTabs.updateTraySpaces !== 'function') return
        try {
          var payload = (spacesList || []).filter(function (s) { return s && !s.archived }).map(function (s) {
            return {
              id: s.id,
              name: s.name,
              state: (s.runtime && s.runtime.state) || 'stopped',
              keepAlive: Boolean(s.keepAlive),
              isolationMode: (s.isolationMode === 'isolated' || (s.runtime && s.runtime.isolationMode === 'isolated')) ? 'isolated' : 'normal',
            }
          })
          // The desktop can close while the in-flight listing is resolving.
          void Promise.resolve(window.dshWorkspaceTabs.updateTraySpaces(payload)).catch(()=>{})
        } catch (_e) {}
      }

      function refreshSpaces(light) {
        if (light && refreshing) return Promise.resolve()
        var seq = ++spacesSeq
        refreshing++
        return requestJson(light ? '/spaces?runtime=1' : '/spaces').then(function (sRes) {
          if (seq !== spacesSeq) return
          var patch = {}
          if (sRes.ok && Array.isArray(sRes.data.spaces)) {
            patch.entryLoaded=true
            patch.entryLoadError=''
            var rows = sRes.data.spaces
            // 同步更新已打开标签页的状态灯，并在首次加载主界面时自动恢复后台运行中的空间标签
            var byId = Object.create(null)
            for (var i = 0; i < rows.length; i++) byId[rows[i].id] = rows[i]
            patch.spaces = light ? store.state.spaces.map(function (s) {
              return byId[s.id] ? Object.assign({}, s, { runtime: byId[s.id].runtime }) : s
            }) : rows
            var baseTabs = store.state.openTabs.filter(function (tab) {
              if (byId[tab.id] && !byId[tab.id].archived) return true
              if (store.state.activeTabId === tab.id) patch.activeTabId = 'main'
              if (store.state.busyConfirm?.spaceId === tab.id) patch.busyConfirm = null
              if (store.state.contextMenu?.spaceId === tab.id) patch.contextMenu = null
              if (hasNativeTabsBridge()) {
                try { window.dshWorkspaceTabs.close(tab.id) } catch (_e) {}
              }
              return false
            })
            if (!hydratedRunningTabs && !window.dshHallShell && !window.__DSH_INDEPENDENT_HALL__) {
              hydratedRunningTabs = true
              var existingIds = {}
              for (var ei = 0; ei < baseTabs.length; ei++) existingIds[baseTabs[ei].id] = true
              var extra = []
              for (var si = 0; si < patch.spaces.length; si++) {
                var spItem = patch.spaces[si]
                var spRt = spItem.runtime || {}
                if (!spItem.archived && !existingIds[spItem.id] && (spRt.state === 'running' || spRt.state === 'keepalive') && spRt.launchUrl) {
                  extra.push({
                    id: spItem.id,
                    name: spItem.name,
                    launchUrl: spRt.launchUrl,
                    origin: spRt.origin,
                    port: spRt.port,
                    state: spRt.state,
                    busy: Boolean(spRt.busy),
                    safeMode: Boolean(spRt.safeMode),
                  })
                }
              }
              if (extra.length > 0) baseTabs = baseTabs.concat(extra)
            }
            patch.openTabs = baseTabs.map(function (tab) {
              var latest = byId[tab.id]
              if (!latest) return tab
              var rt = latest.runtime || {}
              var portChanged = Boolean(rt.port && rt.launchUrl && (rt.port !== tab.port || rt.launchUrl !== tab.launchUrl) && rt.state === 'running')
              var updatedTab = Object.assign({}, tab, {
                name: latest.name,
                state: rt.state || tab.state,
                busy: Boolean(rt.busy),
                safeMode: Boolean(rt.safeMode),
                port: portChanged ? rt.port : tab.port,
                origin: portChanged ? rt.origin : tab.origin,
                launchUrl: portChanged ? rt.launchUrl : tab.launchUrl,
              })
              // 若空间在内部触发了「重载空间」导致端口变更，自动把原生 WebContentsView 切到新端口 launchUrl
              if (portChanged && store.state.activeTabId === tab.id && hasNativeTabsBridge()) {
                try { window.dshWorkspaceTabs.openOrFocus(updatedTab) } catch (_e) {}
              }
              return updatedTab
            })
            store.set(patch)
            syncTraySpaces(patch.spaces)
          } else if (!light) {
            const error=sRes.error || roleText('空间列表格式错误', 'Invalid workspace list format')
            store.set({entryLoadError:error});store.toast(error,'error')
          }
        }).finally(function () { refreshing-- })
      }

      function refreshSpaceInfo() {
        var seq = ++infoSeq
        return requestJson('/space-info').then(function (res) {
          if (seq !== infoSeq) return
          if (res.ok && res.data) {
            store.set({ spaceInfo: res.data, needsReload: res.data.needsReload ?? store.state.needsReload })
          } else store.toast(res.error, 'error')
        })
      }

      function openSpaceTab(spaceId, opts) {
        opts = opts || {}
        if(opts.safeMode && entryBusy(spaceId))return Promise.resolve(entryBusyMessage())
        if (window.dshHallShell) {
          store.set({switcherOpen:false,contextMenu:null})
          store.toast(roleText('正在打开空间…','Opening workspace…'))
          const toast=store.state.toast
          return shellAction(shell => shell.openSpace(spaceId,{safeMode:!!opts.safeMode})).then(result=>{
            if (toast===store.state.toast)store.set({toast:null})
            return result
          })
        }
        const existing=store.state.openTabs.find(item=>item.id===spaceId)
        if (['running','keepalive'].includes(existing?.state) && (!opts.safeMode || existing.safeMode) && !window.__DSH_INDEPENDENT_HALL__) {
          activateTab(spaceId)
          return Promise.resolve({ok:true})
        }
        store.toast(roleText('正在打开空间…','Opening workspace…'), 'info')
        const rtBefore=store.state.spaces.find(sp=>sp.id===spaceId)?.runtime
        const safeMode=!!(opts.safeMode || (['running','keepalive','starting'].includes(rtBefore?.state) && rtBefore.safeMode))
        return postJson('/spaces/start', { id: spaceId, safeMode }).then(function (res) {
          if (!res.ok) {
            store.toast(roleText('启动失败: ', 'Could not start the workspace: ') + res.error, 'error')
            return res
          }
          var rt = res.data?.runtime
          if (!rt?.launchUrl) {
            const error=roleText('未取得空间入口，请刷新后重试。','Workspace URL unavailable. Refresh and retry.')
            store.toast(error,'error');return {ok:false,error}
          }
          if (window.__DSH_INDEPENDENT_HALL__) {
            void refreshMainData()
            if (rt?.launchUrl && /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\//.test(rt.launchUrl)) {
              window.open(rt.launchUrl, '_blank', 'noopener,noreferrer')
            } else store.toast(roleText('已启动，未取得本地入口。','Started without a local entry URL.'),'error')
            return res
          }
          var sp = store.state.spaces.find(function (s) { return s.id === spaceId })
          var tabObj = {
            id: spaceId,
            name: (sp && sp.name) || spaceId,
            launchUrl: rt.launchUrl,
            origin: rt.origin,
            port: rt.port,
            state: rt.state || 'running',
            busy: Boolean(rt.busy),
            safeMode: Boolean(rt.safeMode),
          }
          var nextTabs = store.state.openTabs.filter(function (x) { return x.id !== spaceId })
          nextTabs.push(tabObj)
          store.set({ openTabs: nextTabs, activeTabId: spaceId, switcherOpen: false, contextMenu:null, toast:null })
          if (hasNativeTabsBridge()) {
            try { window.dshWorkspaceTabs.openOrFocus(tabObj) } catch (_e) {}
          }
          void refreshMainData()
          return res
        })
      }

      function requestCloseTab(spaceId, force, immediate) {
        var endpoint = immediate ? '/spaces/stop' : '/spaces/close-tab'
        return postJson(endpoint, { id: spaceId, force: Boolean(force), immediate: Boolean(immediate) }).then(function (res) {
          if (res.data && res.data.blocked) {
            var sp = store.state.openTabs.find(function (x) { return x.id === spaceId })
              || store.state.spaces.find(function (x) { return x.id === spaceId })
            store.set({
              switcherOpen:false,contextMenu:null,
              busyConfirm: {
                spaceId: spaceId,
                name: (sp && sp.name) || spaceId,
                reason: res.data.reason || 'busy',
                activity: res.data.activity || null,
                immediate: Boolean(immediate),
              },
            })
            return
          }
          if (!res.ok) {
            store.toast(roleText('关闭失败: ', 'Could not close the workspace: ') + res.error, 'error')
            return
          }
          var nextTabs = store.state.openTabs.filter(function (x) { return x.id !== spaceId })
          var wasActive = store.state.activeTabId === spaceId
          var nextActive = wasActive ? 'main' : store.state.activeTabId
          store.set({ openTabs: nextTabs, activeTabId: nextActive, busyConfirm: null, switcherOpen:false, contextMenu:null })
          if (window.dshHallShell?.closeSpace) return shellAction(shell=>shell.closeSpace(spaceId))
          if (hasNativeTabsBridge()) {
            try { window.dshWorkspaceTabs.close(spaceId) } catch (_e) {}
          }
          if (wasActive) activateTab('main')
          void refreshMainData()
        })
      }

      // ── 组件 1：统一「工作空间」下拉切换列表 + 右键菜单 + 繁忙关闭弹窗（Portal） ──
      function reloadNotice(inSettings=false){
        return h('div',{key:'reload-banner',className:inSettings?'wsa-reload wsa-row':'dshws-banner',role:'status'},
          h('span',{className:'wsa-body'},inSettings?roleText('请在空闲时重载本空间以应用更改，其他空间不受影响。','Reload this workspace when idle to apply changes. Other workspaces are unaffected.'):t('needsReload')),
          h('button',{type:'button',className:'dshws-btn dshws-btn-sm dshws-btn-primary',onClick:()=>entryBusy(store.state.spaceInfo?.spaceId)?entryBusyMessage():triggerSpaceSelfReload()},t('reloadNow')),
          h('button',{type:'button',className:'dshws-btn dshws-btn-sm',onClick:()=>store.set({needsReload:false})},t('dismiss')))
      }

      function SwitcherOverlay() {
        var st = useWsStore()
        var els = []
        React.useEffect(()=>followEntryView(st.ctx),[st.ctx])
        const chooser=React.useRef(null)
        React.useLayoutEffect(()=>{
          if(!st.switcherOpen || typeof document==='undefined')return
          const prior=document.activeElement
          chooser.current?.querySelector?.('button')?.focus()
          return ()=>{if(prior?.isConnected)prior.focus?.({preventScroll:true})}
        },[st.switcherOpen])

        if (st.switcherOpen) {
          const rect=st.switcherAnchorRect || {left:12,top:48}
          const close=()=>store.set({switcherOpen:false,contextMenu:null})
          const width=Math.max(232,Math.min(300,Math.round(rect.width||st.sidebarWidth-24||256)))
          const popStyle={left:Math.max(4,Math.min(rect.left,(window.innerWidth||width+8)-width-4)),top:Math.max(4,Math.min(rect.top,(window.innerHeight||520)-508)),width,maxWidth:'calc(100vw - 8px)',boxSizing:'border-box',maxHeight:'min(500px,calc(100vh - 8px))',overflowY:'auto',fontSize:rect.fontSize||'14px',fontFamily:rect.fontFamily||'inherit',fontWeight:rect.fontWeight||400,
            '--ws-seat-size':rect.fontSize||'14px','--ws-seat-weight':rect.fontWeight||400,'--ws-seat-face':rect.fontFamily||'inherit',boxShadow:'0 6px 22px rgba(0,0,0,.15)'}
          els.push(h('div',{key:'shadow',className:'dshws-switcher-backdrop',onClick:close}),
            h('div',{key:'switcher',ref:chooser,className:'dshws-switcher-pop',style:popStyle,role:'dialog','aria-label':t('workspaces'),
              onKeyDown:e=>{if(e.key==='Escape'){e.preventDefault();close()}}},
              h('button',{type:'button',className:'dshws-switcher-row',onClick:()=>openHallView('home')},t('openHall')),
              h(LaunchBar,{side:true,popup:true})))
        }

        // 右键菜单（重启空间 / 停止 host / 安全模式 / 打开详情）
        if (st.contextMenu) {
          var cm = st.contextMenu
          els.push(
            h('div', {
              key: 'cm-pop',
              className: 'dshws-switcher-pop',
              style: { left: Math.max(4,Math.min(cm.x, window.innerWidth - 200)), top: Math.max(4,Math.min(cm.y, window.innerHeight - 220)), width: 186, maxWidth:'calc(100vw - 8px)',maxHeight:'min(212px,calc(100vh - 8px))',zIndex: 1220 },
            },
              h('button', {type:'button',autoFocus:true,
                className: 'dshws-switcher-row',
                onClick: function () {
                  store.set({ contextMenu: null, switcherOpen: false })
                  void reloadSpaceById(cm.spaceId)
                },
              }, t('restart')),
              h('button', {type:'button',
                className: 'dshws-switcher-row',
                onClick: function () {
                  store.set({ contextMenu: null, switcherOpen: false })
                  void openSpaceTab(cm.spaceId, { safeMode: true })
                },
              }, t('safeModeOpen')),
              h('button', {type:'button',
                className: 'dshws-switcher-row',
                onClick: function () {
                  store.set({ contextMenu: null, switcherOpen: false, selectedDetailId: cm.spaceId })
                  openHallView('details')
                },
              }, t('cardDetails')),
              h('button', {type:'button',
                className: 'dshws-switcher-row',
                'data-danger':true,
                onClick: function () {
                  store.set({ contextMenu: null, switcherOpen: false })
                  void requestCloseTab(cm.spaceId, false, true)
                },
              }, t('stopHost'))
            )
          )
        }

        // 活跃后台任务 / 定时任务关闭确认弹窗（Q11 + Q40）
        if (st.busyConfirm) {
          var bc = st.busyConfirm
          var act = bc.activity || {}
          var schedList = Array.isArray(act.scheduledTasks) ? act.scheduledTasks : []
          var jobList = Array.isArray(act.activeJobs) ? act.activeJobs : []
          var hasSched = schedList.length > 0
          els.push(
            h('div', { key: 'busy-modal', className: 'dshws-modal-mask', style: { zIndex: 1460 } },
              h('div', { className: 'dshws-modal-box', role:'alertdialog','aria-modal':true,'aria-label':t('busyCloseTitle')+' · '+bc.name,
                onKeyDown:e=>{
                  if(e.key==='Escape'){e.preventDefault();store.set({busyConfirm:null});return}
                  if(e.key!=='Tab')return
                  const list=e.currentTarget.querySelectorAll('button:enabled'), first=list[0], last=list[list.length-1]
                  if(e.shiftKey && e.target===first){e.preventDefault();last.focus()}
                  if(!e.shiftKey && e.target===last){e.preventDefault();first.focus()}
                },style: { width: 460,maxWidth:'calc(100vw - 16px)',maxHeight:'calc(100vh - 16px)',overflowY:'auto' } },
                h('h3', { style: { margin: '0 0 8px', fontSize: 16 } }, (hasSched && !act.busy ? roleText('存在运行中的定时任务', 'Scheduled tasks are enabled') : t('busyCloseTitle')) + ' · ' + bc.name),
                h('p', { style: { margin: '0 0 10px', fontSize: 13, color: 'var(--dsw-alias-label-secondary,#9ca3af)', lineHeight: 1.55 } },
                  hasSched
                    ? roleText('该工作空间当前存在后台任务或已启用的定时任务，直接关闭会导致任务中断或定时任务暂停执行。', 'This workspace has background jobs or enabled schedules. Closing it will interrupt running jobs or pause scheduled tasks.')
                    : t('busyCloseBody')),
                (act.activeTurns > 0 || jobList.length > 0 || schedList.length > 0) && h('div', {
                  style: {
                    padding: '10px 12px',
                    marginBottom: 14,
                    borderRadius: 8,
                    background: 'var(--dsw-alias-bg-base,#101217)',
                    border: '1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.16))',
                    fontSize: 12,
                    lineHeight: 1.65,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                  },
                },
                  act.activeTurns > 0 && h('div', null, roleText('• 正在进行的对话回合：', '• Active conversation turns: ') + act.activeTurns + roleText(' 个', '')),
                  jobList.length > 0 && h('div', null, roleText('• 活跃后台任务（', '• Active background jobs (') + jobList.length + roleText('）：', '): ') + jobList.slice(0, 3).map(function (j) { return j.label }).join(roleText('、', ', '))),
                  schedList.length > 0 && h('div', null, roleText('• 已启用定时任务（', '• Enabled scheduled tasks (') + schedList.length + roleText('）：', '): ') + schedList.slice(0, 3).map(function (s) { return s.title }).join(roleText('、', ', ')))
                ),
                h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' } },
                  h('button', { type: 'button', autoFocus:true,className: 'dshws-btn', onClick: function () { store.set({ busyConfirm: null }) } }, roleText('取消（不关闭）', 'Cancel and keep open')),
                  h('button', {
                    type: 'button',
                    className: 'dshws-btn dshws-btn-primary',
                    onClick: function () {
                      store.set({ busyConfirm: null, activeTabId: 'main' })
                      activateTab('main')
                    },
                  }, t('keepBackground')),
                  h('button', {
                    type: 'button',
                    className: 'dshws-btn dshws-btn-danger',
                    onClick: function () { void requestCloseTab(bc.spaceId, true, Boolean(bc.immediate)) },
                  }, roleText('强制中断并关闭', 'Force stop and close'))
                )
              )
            )
          )
        }

        // Both view adapters route sidebar navigation to the shared chooser.

        // 空间内插件变更提示条（Q37）
        if (st.mode === 'space' && st.needsReload && !st.entrySettingsOpen) {
          els.push(reloadNotice())
        }

        // Toast 轻提示
        if (st.toast) {
          els.push(h('div', { key: 'toast', className: 'dshws-toast', role:st.toast.kind==='error'?'alert':'status' }, st.toast.msg))
        }

        if (els.length === 0) return null
        return typeof ReactDOM.createPortal === 'function'
          ? ReactDOM.createPortal(h(React.Fragment, null, els), document.body)
          : h(React.Fragment, null, els)
      }

      // Each compatibility view owns its lease; navigation stays in the host.
      function SpaceWebViewPane(props) {
        var tab = props.tab
        var active = props.active
        var wvRef = React.useRef(null)
        var _lease = React.useState(null) // { lease, partition }
        var leaseInfo = _lease[0], setLeaseInfo = _lease[1]
        var _phase = React.useState('acquiring') // 'acquiring' | 'loading' | 'ready' | 'error'
        var phase = _phase[0], setPhase = _phase[1]
        var _errText = React.useState('')
        var errText = _errText[0], setErrText = _errText[1]
        var navigatedRef = React.useRef(false)
        var [attempt, retry] = React.useReducer(function (n) { return n + 1 }, 0)
        const [linked,setLinked]=React.useState(false)
        function chooser(left=12,top=48) {
          const st=store.state
          if(st.activeTabId!==tab.id || st.busyConfirm || st.promptDialog || st.switcherOpen)return
          store.set({switcherOpen:true,contextMenu:null,switcherAnchorRect:{left,top}})
        }

        // 1. 获取官方 DesktopBrowserGuests 租约（main.js:24229-24247），卸载时自动 release
        React.useEffect(function () {
          var cancelled = false
          var activeLease = null
          navigatedRef.current = false
          setLinked(false);setLeaseInfo(null)
          setPhase('acquiring')
          setErrText('')

          var browserApi = window.dshDesktop && window.dshDesktop.browser
          if (!browserApi || typeof browserApi.acquire !== 'function') {
            setPhase('error')
            setErrText(roleText('当前窗口无法嵌入空间，请返回主界面检查桌面环境。','This window cannot embed a workspace. Return to Main and check the desktop environment.'))
            return
          }

          var acquireTimer = setTimeout(function () {
            cancelled = true
            setPhase('error')
            setErrText(roleText('申请空间视图租约超时，请重新加载', 'The workspace view request timed out. Reload to try again.'))
          }, 18000)
          function release(lease) {
            if (lease && typeof browserApi.release === 'function') {
              Promise.resolve().then(function () { return browserApi.release(lease) }).catch(function () {})
            }
          }
          Promise.resolve().then(function () {
            if (!cancelled) return browserApi.acquire('dsh-space-' + tab.id)
          }).then(function (res) {
            clearTimeout(acquireTimer)
            if (cancelled || !res || !res.lease || !res.partition) {
              release(res?.lease)
              if (cancelled) return
              setPhase('error')
              setErrText(roleText('获取空间视图租约失败（返回空租约）', 'Could not open the workspace view: the host returned an empty lease.'))
              return
            }
            activeLease = res.lease
            setLeaseInfo(res)
            setPhase('loading')
          }).catch(function (err) {
            clearTimeout(acquireTimer)
            if (!cancelled) {
              setPhase('error')
              setErrText(roleText('申请空间视图租约失败: ', 'Could not acquire the workspace view lease: ') + String(err && err.message ? err.message : err))
            }
          })

          return function () {
            cancelled = true
            clearTimeout(acquireTimer)
            release(activeLease)
          }
        }, [tab.id, tab.launchUrl, attempt])

        // 2. 监听 <webview> dom-ready 握手：在 about:blank#<lease> 绑定完成后立刻导航到 tab.launchUrl
        React.useEffect(function () {
          var el = wvRef.current
          if (!el || !leaseInfo) return

          var navigationTimer, cancelled = false
          var loadTimeout = setTimeout(function () {
            setPhase('error')
            setErrText(roleText('空间页面加载超时（请检查是否有异常插件阻塞前端启动，可点击「安全模式打开」排查）', 'The workspace took too long to load. A plugin may be blocking startup. Try Open in Safe Mode to investigate.'))
          }, 18000)

          function onDomReady() {
            if (!navigatedRef.current) {
              navigatedRef.current = true
              // 留 30ms 给主进程 did-attach-webview 的 guest.once('dom-ready') 完成 lease.guest 绑定
              navigationTimer = setTimeout(async function () {
                try {
                  if (el && typeof el.loadURL === 'function') {
                    await el.loadURL(tab.launchUrl)
                  } else if (el) {
                    el.setAttribute('src', tab.launchUrl)
                  }
                } catch (err) {
                  if (cancelled || err?.errno === -3 || err?.code === 'ERR_ABORTED') return
                  clearTimeout(loadTimeout)
                  setPhase('error')
                  setErrText(roleText('导航空间 URL 失败: ', 'Could not open the workspace URL: ') + String(err && err.message ? err.message : err))
                }
              }, 30)
            }
          }

          // Electron guests are top-level documents, not iframes. Only accept a
          // request to show host-owned UI. Guests cannot select an action, a
          // workspace, a URL, or bypass the host's confirmation flow.
          const local=()=>{
            try {const u=new URL(el.getURL());return u.origin===tab.origin && u.protocol==='http:' && ['127.0.0.1','localhost','[::1]'].includes(u.hostname)} catch {return false}
          }
          const announce=()=>{
            if(typeof el.executeJavaScript!=='function')return
            Promise.resolve(el.executeJavaScript("window.dispatchEvent(new Event('dsh-ws-chooser-host'))")).catch(()=>{})
          }
          let guestReadyForMenu=false
          function onMenu(e, level, text){
            if(cancelled || !guestReadyForMenu)return
            const message=typeof e?.message==='string'?e.message:(typeof text==='string'?text:(typeof e?.details?.message==='string'?e.details.message:''))
            if(!message.startsWith(MENU_SIGNAL+':')||!local())return
            const tail=message.slice(MENU_SIGNAL.length+1)
            if(tail==='ready'){setLinked(true);return}
            if(tail==='hello'){announce();return}
            const match=/^(\d{1,5}):(\d{1,5})$/.exec(tail)
            if(!match)return
            const bounds=el.getBoundingClientRect()
            chooser(bounds.left+Number(match[1]),bounds.top+Number(match[2]))
          }
          function onNavigate(e, urlArg, inPlaceArg, mainArg){
            if(cancelled || (e?.isMainFrame ?? mainArg)===false || (e?.isSameDocument ?? e?.isInPlace ?? inPlaceArg))return
            // The old document can still send console events before the new one loads.
            guestReadyForMenu=false
            setLinked(false)
          }
          function onFinishLoad() {
            try {
              var curUrl = typeof el.getURL === 'function' ? el.getURL() : ''
              if (curUrl && curUrl.indexOf('about:blank') !== 0) {
                clearTimeout(loadTimeout)
                setPhase('ready')
                // Fixed DOM event only. No runtime values, credentials, or host
                // API are passed into the guest. If unsupported keep a real exit.
                guestReadyForMenu=local()
                if(guestReadyForMenu)announce();else setLinked(false)
              }
            } catch (_e) {
              if (navigatedRef.current) {
                clearTimeout(loadTimeout)
                setPhase('ready')
              }
            }
          }

          function onFailLoad(ev) {
            if (ev && ev.isMainFrame === false) return
            if (ev && ev.errorCode === -3) return // -3 = ERR_ABORTED（303 重定向正常中止）
            clearTimeout(loadTimeout)
            setPhase('error')
            setErrText(roleText('空间视图加载失败 (', 'Workspace view failed to load (') + (ev ? (ev.errorCode + ': ' + ev.errorDescription) : 'unknown') + ')')
          }

          function onCrashed() {
            clearTimeout(loadTimeout)
            setPhase('error')
            setErrText(roleText('空间渲染进程意外崩溃', 'The workspace renderer crashed unexpectedly.'))
          }

          el.addEventListener('console-message', onMenu)
          el.addEventListener('did-start-navigation', onNavigate)
          el.addEventListener('render-process-gone',onCrashed)
          el.addEventListener('dom-ready', onDomReady)
          el.addEventListener('did-finish-load', onFinishLoad)
          el.addEventListener('did-fail-load', onFailLoad)
          el.addEventListener('crashed', onCrashed)
          return function () {
            cancelled = true
            clearTimeout(navigationTimer)
            clearTimeout(loadTimeout)
            el.removeEventListener('console-message', onMenu)
            el.removeEventListener('did-start-navigation', onNavigate)
            el.removeEventListener('render-process-gone',onCrashed)
            el.removeEventListener('dom-ready', onDomReady)
            el.removeEventListener('did-finish-load', onFinishLoad)
            el.removeEventListener('did-fail-load', onFailLoad)
            el.removeEventListener('crashed', onCrashed)
          }
        }, [leaseInfo, tab.launchUrl])

        function reloadView() {
          retry()
        }


        return h('div', {
          className: 'dshws-view-slot',
          'data-active': active ? 'true' : 'false',
        },
          !linked && phase==='ready' && h('button',{type:'button',className:'dshws-return dshws-btn',onClick:()=>chooser()},t('workspaces')),
          leaseInfo && h('webview', {
            key: leaseInfo.lease,
            ref: wvRef,
            className: 'dshws-webview',
            src: 'about:blank#' + leaseInfo.lease,
            partition: leaseInfo.partition,
          }),

          (phase === 'acquiring' || phase === 'loading') && h('div', { className: 'dshws-space-state-mask' },
            h('div', { style: { fontSize: 15, fontWeight: 600 } }, roleText('正在加载工作空间「', 'Loading workspace “') + tab.name + roleText('」...', '”…')),
            h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, roleText('独立 Host 已就绪 (', 'Dedicated host ready (') + (tab.origin || '') + roleText(')，正在完成安全鉴权与界面初始化', '). Authenticating and initializing the interface…')),
            h('div', { style: { display: 'flex', gap: 8, marginTop: 6 } },
              h('button', { type: 'button', className: 'dshws-btn', onClick: function () { activateTab('main') } }, roleText('← 先返回主界面', '← Return to main app')),
              h('button', { type: 'button', className: 'dshws-btn', onClick: function () { void openSpaceTab(tab.id, { safeMode: true }) } }, t('safeModeOpen'))
            )
          ),

          phase === 'error' && h('div', { className: 'dshws-space-state-mask' },
            h('div', { style: { fontSize: 16, fontWeight: 700, color: '#ef4444' } }, roleText('工作空间视图未能正常显示', 'Could not display the workspace')),
            h('div', { style: { fontSize: 13, maxWidth: 520, color: 'var(--dsw-alias-label-secondary,#9ca3af)', lineHeight: 1.6 } }, errText),
            h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center', marginTop: 8 } },
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-primary', onClick: reloadView }, roleText('重新加载', 'Reload')),
              h('button', { type: 'button', className: 'dshws-btn', onClick: function () { void openSpaceTab(tab.id, { safeMode: true }) } }, t('safeModeOpen')),
              h('button', { type: 'button', className: 'dshws-btn', onClick: function () { activateTab('main') } }, roleText('← 返回主界面', '← Back to main app'))
            )
          )
        )
      }

      function SpaceViewsOverlay() {
        var st = useWsStore()
        if (st.mode !== 'main' || window.dshHallShell || hasNativeTabsBridge() || window.__DSH_INDEPENDENT_HALL__) return null
        if (!st.openTabs || st.openTabs.length === 0) return null
        return h('div', { className: 'dshws-views-layer', 'data-dshws-views': '' },
          st.openTabs.map(function (tab) {
            return h(SpaceWebViewPane, {
              key: tab.id,
              tab: tab,
              active: st.activeTabId === tab.id,
            })
          })
        )
      }

      // ── 通用可搜索复选框名单选择器（彻底消灭所有名单类手动输入！） ──
      function ChecklistSelector(props) {
        var title = props.title
        var items = props.items || [] // [{ id, label, desc?, disabled?, tag? }]
        var selected = props.selected || []
        var emptyText = props.emptyText || roleText('暂无可选项', 'No options available')
        const selectable = props.countEnabledOnly ? items.filter(it => !it.disabled) : items
        const checkedCount = props.countEnabledOnly ? selectable.filter(it => selected.includes(it.id)).length : selected.length
        var _kw = React.useState('')
        var kw = _kw[0], setKw = _kw[1]

        var q = kw.trim().toLowerCase()
        var filtered = items.filter(function (it) {
          if (!q) return true
          return String(it.id).toLowerCase().indexOf(q) >= 0
            || String(it.label || '').toLowerCase().indexOf(q) >= 0
            || String(it.desc || '').toLowerCase().indexOf(q) >= 0
        })

        function toggleOne(id) {
          var exists = selected.indexOf(id) >= 0
          props.onChange(exists ? selected.filter(function (x) { return x !== id }) : selected.concat([id]))
        }

        function selectAllVisible() {
          var addIds = filtered.filter(function (it) { return !it.disabled }).map(function (it) { return it.id })
          var next = selected.slice()
          for (var i = 0; i < addIds.length; i++) {
            if (next.indexOf(addIds[i]) === -1) next.push(addIds[i])
          }
          props.onChange(next)
        }

        function clearAll() {
          props.onChange([])
        }

        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 } },
            h('div', { style: { fontSize: 13, fontWeight: 600 } }, title + roleText('（已选 ', ' (selected: ') + checkedCount + roleText(' / 共 ', ' / ') + selectable.length + roleText('）', ')')),
            h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
              h('input', {
                className: 'dshws-input',
                style: { width: 170, height: 26, padding: '3px 8px', fontSize: 12 },
                placeholder: roleText('搜索过滤...', 'Filter…'),
                value: kw,
                onChange: function (e) { setKw(e.target.value) },
              }),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: selectAllVisible }, roleText('全选', 'Select all')),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: clearAll }, roleText('清空', 'Clear'))
            )
          ),
          filtered.length === 0
            ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)', padding: '6px 0' } }, emptyText)
            : h('div', { className: 'dshws-checklist-box' },
                h('div', { className: 'dshws-checklist-grid' },
                  filtered.map(function (it) {
                    var checked = selected.indexOf(it.id) >= 0
                    return h('label', {
                      key: it.id,
                      title: it.desc || it.id,
                      className: 'dshws-badge ' + (it.disabled ? 'dshws-row-disabled' : ''),
                      style: {
                        padding: '5px 10px',
                        cursor: it.disabled ? 'not-allowed' : 'pointer',
                        borderColor: checked ? '#3b82f6' : undefined,
                        background: checked ? 'rgba(37,99,235,0.14)' : undefined,
                        color: checked ? 'var(--dsw-alias-label-primary,#f3f4f6)' : undefined,
                      },
                    },
                      h('input', {
                        type: 'checkbox',
                        disabled: Boolean(it.disabled),
                        checked: checked,
                        onChange: function () { toggleOne(it.id) },
                      }),
                      h('span', null, it.label || it.id),
                      it.tag && h('span', { style: { fontSize: 11, opacity: 0.72 } }, '· ' + it.tag)
                    )
                  })
                )
              )
        )
      }

      // ── 宽敞单列两行插件白名单选择器（支持官方系统插件 + 社区/自制插件，每行一个独立大选项） ──
      function PluginCardSelector(props) {
        var rawItems = props.plugins || []
        var selected = props.selected || []
        var _filter = React.useState('all') // 'all' | 'official' | 'community' | 'selected'
        var filter = _filter[0], setFilter = _filter[1]
        var _kw = React.useState('')
        var kw = _kw[0], setKw = _kw[1]

        // 兼容对象数组与旧字符串数组
        var normalized = []
        var seen = Object.create(null)
        for (var i = 0; i < rawItems.length; i++) {
          var it = rawItems[i]
          if (typeof it === 'string') {
            if (!seen[it]) {
              seen[it] = true
              normalized.push({ id: it, name: it, title: it, description: '', source: it.indexOf('@deepseek-ai/') === 0 ? 'official' : 'community', installedInMain: true })
            }
          } else if (it && it.id && !seen[it.id]) {
            seen[it.id] = true
            normalized.push(it)
          }
        }
        // 把当前已选但不在目录中的插件也补上，防止丢失可见性
        for (var j = 0; j < selected.length; j++) {
          var sid = selected[j]
          if (sid && !seen[sid]) {
            seen[sid] = true
            normalized.push({ id: sid, name: sid, title: sid, description: roleText('（主界面当前未安装此插件）', '(Not installed in the main app)'), source: sid.indexOf('@deepseek-ai/') === 0 ? 'official' : 'community', installedInMain: false })
          }
        }

        var officialCount = normalized.filter(function (p) { return p.source === 'official' }).length
        var communityCount = normalized.filter(function (p) { return p.source !== 'official' }).length
        var q = kw.trim().toLowerCase()

        var visible = normalized.filter(function (p) {
          if (filter === 'official' && p.source !== 'official') return false
          if (filter === 'community' && p.source === 'official') return false
          if (filter === 'selected' && selected.indexOf(p.id) === -1) return false
          if (q) {
            return String(p.title || '').toLowerCase().indexOf(q) >= 0
              || String(p.id || '').toLowerCase().indexOf(q) >= 0
              || String(p.description || '').toLowerCase().indexOf(q) >= 0
          }
          return true
        })

        function toggleOne(id) {
          var exists = selected.indexOf(id) >= 0
          props.onChange(exists ? selected.filter(function (x) { return x !== id }) : selected.concat([id]))
        }

        function selectVisible() {
          var next = selected.slice()
          for (var k = 0; k < visible.length; k++) {
            if (next.indexOf(visible[k].id) === -1) next.push(visible[k].id)
          }
          props.onChange(next)
        }

        function clearVisible() {
          var visSet = Object.create(null)
          for (var k = 0; k < visible.length; k++) visSet[visible[k].id] = true
          props.onChange(selected.filter(function (id) { return !visSet[id] }))
        }

        function selectMainOfficial() {
          var next = selected.slice()
          for (var k = 0; k < normalized.length; k++) {
            var p = normalized[k]
            if (p.source === 'official' && p.installedInMain && next.indexOf(p.id) === -1) {
              next.push(p.id)
            }
          }
          props.onChange(next)
        }

        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12, width: '100%' } },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 } },
            h('div', { style: { fontSize: 13.5, fontWeight: 600 } },
              (props.title || roleText('插件白名单（含官方系统插件与社区/自制插件，未勾选插件不会加载）', 'Plugin allowlist (only selected official, community and custom plugins will load)')) + roleText(' · 已选 ', ' · Selected: ') + selected.length + ' / ' + normalized.length),
            props.extraAction || null
          ),

          // 分类筛选栏 + 搜索框 + 快捷操作
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 } },
            h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
              [
                { id: 'all', label: roleText('全部 (', 'All (') + normalized.length + ')' },
                { id: 'official', label: roleText('官方系统插件 (', 'Official (') + officialCount + ')' },
                { id: 'community', label: roleText('社区与自制 (', 'Community & custom (') + communityCount + ')' },
                { id: 'selected', label: roleText('已勾选 (', 'Selected (') + selected.length + ')' },
              ].map(function (tabItem) {
                return h('button', {
                  key: tabItem.id,
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm ' + (filter === tabItem.id ? 'dshws-btn-primary' : ''),
                  onClick: function () { setFilter(tabItem.id) },
                }, tabItem.label)
              })
            ),
            h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
              h('input', {
                className: 'dshws-input',
                style: { width: 210, height: 28, padding: '4px 9px', fontSize: 12 },
                placeholder: roleText('按插件名 / 包名 / 说明搜索...', 'Search by plugin, package or description…'),
                value: kw,
                onChange: function (e) { setKw(e.target.value) },
              }),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: selectMainOfficial }, roleText('勾选主界面官方插件', 'Select official main app plugins')),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: selectVisible }, roleText('全选当前', 'Select visible')),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: clearVisible }, roleText('清空当前', 'Clear visible'))
            )
          ),

          // 宽敞单列列表（一行一个独立大选项：第一行名字 + 来源标，第二行说明）
          visible.length === 0
            ? h('div', { style: { padding: '20px 12px', textAlign: 'center', fontSize: 12.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, roleText('当前筛选下没有匹配的插件', 'No plugins match the current filters.'))
            : h('div', { className: 'dshws-plugin-list' },
                visible.map(function (p) {
                  var checked = selected.indexOf(p.id) >= 0
                  var isOfficial = p.source === 'official'
                  return h('label', {
                    key: p.id,
                    className: 'dshws-plugin-row',
                    'data-checked': checked ? 'true' : 'false',
                  },
                    h('input', {
                      type: 'checkbox',
                      checked: checked,
                      onChange: function () { toggleOne(p.id) },
                    }),
                    h('div', { className: 'dshws-plugin-body' },
                      h('div', { className: 'dshws-plugin-head' },
                        h('span', { className: 'dshws-plugin-title' }, p.title || p.id),
                        h('span', { className: 'dshws-badge ' + (isOfficial ? 'dshws-tag-official' : 'dshws-tag-community') }, isOfficial ? roleText('官方系统', 'Official') : roleText('社区/自制', 'Community/custom')),
                        p.installedInMain && p.mainEnabled !== false && h('span', { className: 'dshws-badge dshws-tag-main' }, roleText('主界面已启用', 'Enabled in main app')),
                        p.installedInMain && p.mainEnabled === false && h('span', { className: 'dshws-badge dshws-badge-warn' }, roleText('主界面已装未启用（可单连）', 'Installed but disabled in main app (can connect directly)')),
                        p.title !== p.id && h('span', { className: 'dshws-plugin-pkg' }, p.id)
                      ),
                      h('div', { className: 'dshws-plugin-desc' },
                        p.description || (isOfficial ? roleText('DeepSeek Harness 官方内置可选功能包。', 'Optional feature bundled with DeepSeek Harness.') : roleText('暂无功能说明。', 'No description available.')))
                    )
                  )
                })
              )
        )
      }

      // ── 通用模型白名单分组选择器 + 子代理选模开关组件（创建向导 & 空间设置共用） ──
      function ModelWhitelistEditor(props) {
        var models = props.models || []
        var selected = props.selected || []
        const localKeys=new Set(models.filter(Boolean).map(x=>x.key||x.provider+'/'+(x.id||x.model||x.name)))
        if(props.assetRows&&!props.privateOnly) {
          models=models.concat(selected.filter(k=>!localKeys.has(k)&&!props.privateIds?.has(k.split('/')[0])).map(key=>({key,provider:key.split('/')[0],name:key,missing:true})))
          for(const x of models)localKeys.add(x.key||x.provider+'/'+x.id)
        }
        var defaultModel = props.defaultModel || (selected[0] || null)
        var allowSubagentOther = Boolean(props.allowSubagentOther)
        var subagentSelected = props.subagentSelected || []
        var _search = React.useState('')
        var search = _search[0], setSearch = _search[1]
        var _manual = React.useState('')
        var manual = _manual[0], setManual = _manual[1]

        // 按 provider 分组
        var groups = Object.create(null)
        var kw = search.trim().toLowerCase()
        for (var i = 0; i < models.length; i++) {
          var m = models[i]
          if (!m || typeof m !== 'object') continue
          var key = m.key || ((m.provider ? m.provider + '/' : '') + (m.id || m.model || m.name))
          var label = m.name || m.id || key
          if (kw && key.toLowerCase().indexOf(kw) === -1 && String(label).toLowerCase().indexOf(kw) === -1) continue
          var pKey = m.providerName || m.provider || 'other'
          if (!groups[pKey]) groups[pKey] = []
          groups[pKey].push({ key: key, label: label, provider: m.provider || pKey, id: m.id || key,info:m })
        }
        var groupNames = Object.keys(groups).sort()

        function changeAllowed(next) {
          var nextDef = (defaultModel && next.indexOf(defaultModel) >= 0) ? defaultModel : (next[0] || null)
          var nextSub = subagentSelected.filter(function (x) { return next.indexOf(x) >= 0 })
          props.onChange({ allowed: next, defaultModel: nextDef, allowSubagentOtherModels: allowSubagentOther, subagentAllowedModels: nextSub })
        }

        function toggleModel(key) {
          changeAllowed(selected.includes(key) ? selected.filter(function (x) { return x !== key }) : selected.concat([key]))
        }

        function addManualModel() {
          var v = manual.trim()
          if (!v) return
          var next = selected.indexOf(v) >= 0 ? selected : selected.concat([v])
          props.onChange({ allowed: next, defaultModel: defaultModel || v, allowSubagentOtherModels: allowSubagentOther, subagentAllowedModels: subagentSelected })
          setManual('')
        }

        function toggleSubModel(key) {
          var base = subagentSelected.length > 0 ? subagentSelected : selected
          var exists = base.indexOf(key) >= 0
          var nextSub = exists ? base.filter(function (x) { return x !== key }) : base.concat([key])
          props.onChange({ allowed: selected, defaultModel: defaultModel, allowSubagentOtherModels: allowSubagentOther, subagentAllowedModels: nextSub })
        }

        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 } },
            h('div', { style: { fontSize: 13, fontWeight: 600 } },
              (props.privateOnly?roleText('专属模型（已选 ','Local models (selected: '):roleText('模型白名单（已选 ', 'Model allowlist (selected: ')) + selected.filter(k=>localKeys.has(k)).length + ' / ' + models.length + (props.assetRows?roleText('；两区均不选则不限制）', '; empty in both sections means unrestricted)'):roleText('；留空则不限制）','; empty means unrestricted)'))),
            h('div', { style: { display: 'flex', gap: 6 } },
              h('input', {
                className: 'dshws-input',
                style: { width: 190, height: 28, padding: '4px 8px', fontSize: 12 },
                placeholder: roleText('搜索 provider / 模型名...', 'Search by provider or model…'),
                value: search,
                onChange: function (e) { setSearch(e.target.value) },
              }),
              selected.some(k=>localKeys.has(k)) && h('button', {
                type: 'button',
                className: 'dshws-btn dshws-btn-sm',
                onClick: function () {
                  if(props.assetRows)return changeAllowed(selected.filter(k=>!localKeys.has(k)))
                  props.onChange({ allowed: [], defaultModel: null, allowSubagentOtherModels: false, subagentAllowedModels: [] })
                },
              }, roleText('清空', 'Clear'))
            )
          ),

          groupNames.length === 0
            ? h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)', padding: '8px 0' } },
                models.length === 0 ? roleText('未自动探测到模型（可在下方手动输入 provider/model 添加，或先在主界面设置配置模型提供方）', 'No models detected. Enter provider/model below or configure a provider in the main app settings.') : roleText('没有匹配搜索条件的模型', 'No models match your search.'))
            : h('div', props.assetRows?{className:'wsa-list'}:{ style: { display: 'flex', flexDirection: 'column', gap: 10, maxHeight: 260, overflow: 'auto', padding: 10, borderRadius: 8, background: 'var(--dsw-alias-bg-base,#111318)', border: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1))' } },
                groupNames.map(function (gName) {
                  var items = groups[gName]
                  return h('div', { key: gName },
                    h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 } },
                      h('span', { style: { fontSize: 12, fontWeight: 600, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, gName + ' (' + items.length + ')'),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm',
                        style: { height: 22, fontSize: 11 },
                        onClick: function () {
                          var keys = items.map(function (x) { return x.key })
                          var allIn = keys.every(function (k) { return selected.indexOf(k) >= 0 })
                          var next = allIn
                            ? selected.filter(function (k) { return keys.indexOf(k) === -1 })
                            : selected.concat(keys.filter(function (k) { return selected.indexOf(k) === -1 }))
                          changeAllowed(next)
                        },
                      }, roleText('全选/反选本组', 'Select or clear group'))
                    ),
                    h('div', props.assetRows?{}:{ style: { display: 'flex', flexWrap: 'wrap', gap: 6 } },
                      items.map(function (item) {
                        var checked = selected.indexOf(item.key) >= 0
                        var isDef = checked && defaultModel === item.key
                        if(props.assetRows){
                          const info=item.info
                          const desc=[item.key,info.missing&&roleText('当前目录未找到','Not in catalog'),info.contextWindow&&`${info.contextWindow} ctx`,info.inputModalities?.join?.(' + '),info.defaultReasoningEffort].filter(Boolean).join(' · ')
                          return h('div',{className:'wsa-row',key:item.key,'data-selected':checked},
                            h('label',{className:'wsa-access wsa-body'},h('input',{type:'checkbox',checked,onChange:()=>toggleModel(item.key)}),h('span',{className:'wsa-body'},h('strong',null,item.label),h('span',{className:'wsa-desc'},desc))),
                            checked&&h('button',{type:'button',className:'dshws-btn',disabled:isDef,onClick:()=>props.onChange({allowed:selected,defaultModel:item.key,allowSubagentOtherModels:allowSubagentOther,subagentAllowedModels:subagentSelected})},isDef?roleText('默认','Default'):roleText('设为默认','Set default')))
                        }
                        return h('div', {
                          key: item.key,
                          className: 'dshws-badge',
                          style: {
                            padding: '4px 8px',
                            borderColor: checked ? '#3b82f6' : undefined,
                            background: checked ? 'rgba(37,99,235,0.14)' : undefined,
                          },
                        },
                          h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' } },
                            h('input', { type: 'checkbox', checked: checked, onChange: function () { toggleModel(item.key) } }),
                            h('span', { title: item.key, style: { color: checked ? 'var(--dsw-alias-label-primary,#f3f4f6)' : undefined } }, item.label)
                          ),
                          checked && h('button', {
                            type: 'button',
                            title: isDef ? roleText('当前默认回退模型', 'Current default fallback model') : roleText('设为默认回退模型', 'Set as default fallback model'),
                            style: { marginLeft: 4, border: 0, background: 'transparent', cursor: 'pointer', color: isDef ? '#facc15' : '#9ca3af', fontSize: 11, padding: '0 2px' },
                            onClick: function () {
                              props.onChange({ allowed: selected, defaultModel: item.key, allowSubagentOtherModels: allowSubagentOther, subagentAllowedModels: subagentSelected })
                            },
                          }, isDef ? roleText('★默认', '★ Default') : '☆')
                        )
                      })
                    )
                  )
                })
              ),

          // 手动补充任意 provider/model
          !props.privateOnly && h('div', { className: 'dshws-input-row' },
            h('input', {
              className: 'dshws-input',
              style: { height: 30, fontSize: 12 },
              placeholder: roleText('手动添加模型：provider/modelId', 'Add a model: provider/modelId'),
              value: manual,
              onChange: function (e) { setManual(e.target.value) },
              onKeyDown: function (e) { if (e.key === 'Enter') { e.preventDefault(); addManualModel() } },
            }),
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: addManualModel }, roleText('＋ 添加', '+ Add'))
          ),

          // 子代理可选空间白名单模型配置（用户新需求）
          !props.privateOnly && h('div', { style: { padding: 10, borderRadius: 8, background: 'var(--dsw-alias-bg-base,#111318)', border: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1))' } },
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 12.5, fontWeight: 600 } },
              h('input', {
                type: 'checkbox',
                checked: allowSubagentOther,
                onChange: function (e) {
                  props.onChange({
                    allowed: selected,
                    defaultModel: defaultModel,
                    allowSubagentOtherModels: e.target.checked,
                    subagentAllowedModels: e.target.checked ? (subagentSelected.length > 0 ? subagentSelected : selected.slice()) : [],
                  })
                },
              }),
              h('span', null, roleText('允许主模型调用子代理时使用自己以外的模型（从本空间模型白名单中选择）', 'Allow subagents to use other models from this workspace’s allowlist'))
            ),
            h('div', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)', marginTop: 4 } },
              allowSubagentOther
                ? (selected.length === 0
                    ? roleText('请先在上方至少勾选 1 个空间白名单模型；勾选后主模型即可为子代理选择这些模型。', 'Select at least one model above so the main agent can assign it to subagents.')
                    : roleText('已启用：主模型调派子代理时，可在下方勾选的白名单子集里自由指定子代理模型（严禁越权出白名单）。', 'The main agent can assign only the models selected below to subagents.'))
                : roleText('未勾选：子代理默认强制沿用当前主对话所使用的模型。', 'Subagents must use the same model as the current conversation.')),
            allowSubagentOther && selected.length > 0 && h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 } },
              selected.map(function (k) {
                var effectiveSub = subagentSelected.length > 0 ? subagentSelected : selected
                var subOn = effectiveSub.indexOf(k) >= 0
                return h('label', { key: k, className: 'dshws-badge', style: { padding: '4px 8px', cursor: 'pointer', borderColor: subOn ? '#22c55e' : undefined } },
                  h('input', { type: 'checkbox', checked: subOn, onChange: function () { toggleSubModel(k) } }),
                  h('span', null, k)
                )
              })
            )
          )
        )
      }

      function renderIsolationBadge(mode, compact) {
        if (mode !== 'isolated') return null
        return h('span', {
          className: 'dshws-badge dshws-badge-isolated',
          style: compact ? { fontSize: 10.5, padding: '1px 6px' } : undefined,
          title: roleText('隔离模式：MCP 与插件完全单开、零业务进程共享', 'Isolated mode: MCP servers and plugins run in separate processes with no shared application processes.'),
        }, compact ? roleText('隔离', 'Isolated') : roleText('🛡 隔离模式', '🛡 Isolated mode'))
      }

      // 插件配置同步与白名单、共享 MCP 池各自独立，入口不提交任何设置草稿。
      function PluginConfigSyncButton({ onClick, disabled }) {
        return h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-sync-entry', onClick, disabled },
          roleText('⚙ 从主界面同步插件配置（按需勾选）', '⚙ Sync plugin settings from the main app'))
      }

      function PluginConfigSyncModal(props) {
        const tr = roleText
        const [items, setItems] = React.useState(null)
        const [selected, setSelected] = React.useState([])
        const [syncCordis, setSyncCordis] = React.useState(true)
        const [syncData, setSyncData] = React.useState(true)
        const [submitting, setSubmitting] = React.useState(false)
        const [error, setError] = React.useState('')
        const [retry, setRetry] = React.useState(0)
        const dialog = React.useRef(null)
        const title = tr('从主界面按需同步插件配置', 'Sync plugin settings from the main app')
        const names = {
          'dsh-session-axis': tr('会话中枢', 'Session Axis'),
          'dsh-int-model-router': tr('模型路由与路由模板', 'Model routing and route templates'),
          'dsh-prompt-palette': tr('提示词面板', 'Prompt palette'),
          'dsh-int-tool-visibility-gate': tr('工具可见性门控', 'Tool visibility gate'),
          'dsh-int-model-search': tr('模型收藏', 'Favorite models'),
        }
        function isShared(it) { return it.shared || (!it.viaHub && props.linked?.has(it.id)) }
        function hasData(it) { return it.hasPluginData && !isShared(it) }
        function available(it) { return it.hasCordisConfig || hasData(it) }
        function skipReason(reason) {
          switch (reason) {
            case 'unchanged': return tr('配置相同', 'unchanged')
            case 'protected': return tr('含受保护内容', 'protected content')
            case 'invalid-or-linked': return tr('格式无效或文件为联接', 'invalid or linked file')
            case 'shared-or-linked': return tr('共享或联接目录', 'shared or linked folder')
            case 'no-settings': return tr('没有可同步的配置', 'no settings available')
            default: return tr('未同步', 'not synced')
          }
        }
        const eligible = (items || []).filter(it => (syncCordis && it.hasCordisConfig) || (syncData && hasData(it)))
        const allIds = eligible.map(it => it.id)
        const selectedIds = allIds.filter(id => selected.includes(id))

        React.useEffect(function () {
          const previous = dialog.current?.ownerDocument.activeElement
          dialog.current?.querySelector('button')?.focus()
          return () => previous?.focus?.()
        }, [])

        React.useEffect(function () {
          let cancelled = false
          const url = props.spaceId
            ? ('/spaces/syncable-plugin-configs?id=' + encodeURIComponent(props.spaceId))
            : '/syncable-plugin-configs'
          requestJson(url).then(function (r) {
            if (cancelled) return
            if (!r.ok || !Array.isArray(r.data?.items)) {
              setError(tr('读取插件配置失败：', 'Could not load plugin settings: ') + (r.error || tr('清单格式不正确', 'Invalid settings list')))
              return
            }
            const list = r.data.items.filter(it => typeof it?.id === 'string' && it.id.trim())
            setItems(list)
            setSelected(list.filter(available).map(it => it.id))
          })
          return () => { cancelled = true }
        }, [props.spaceId, retry])

        function onKeyDown(e) {
          if (e.key === 'Escape') {
            e.stopPropagation()
            if (!submitting) props.onClose()
          } else if (e.key === 'Tab') {
            const controls = e.currentTarget.querySelectorAll('button:enabled,input:enabled')
            const first = controls[0], last = controls[controls.length - 1]
            if (!first || e.target === (e.shiftKey ? first : last)) {
              e.preventDefault()
              ;(e.shiftKey ? last : first)?.focus()
            }
          }
        }

        function doSync(ids) {
          // 不传空数组：旧协议会将其解释为整个白名单。共享数据只读，仍可单独同步 Cordis。
          const targets = eligible.filter(it => ids.includes(it.id))
          if (submitting || !targets.length) return
          setError('')
          setSubmitting(true)
          const url = props.spaceId ? '/spaces/sync-plugin-configs' : '/sync-plugin-configs'
          const body = {
            mode: 'settings',
            pluginIds: targets.map(it => it.id),
            syncCordisConfig: syncCordis && targets.some(it => it.hasCordisConfig),
            syncPluginData: syncData && targets.some(hasData),
          }
          if (props.spaceId) body.id = props.spaceId
          postJson(url, body).then(function (r) {
            setSubmitting(false)
            if (!r.ok) {
              setError(tr('同步插件配置失败：', 'Could not sync plugin settings: ') + r.error)
              return
            }
            const d = r.data || {}
            const cordisCount = d.syncedCordisIds?.length || 0
            const fileCount = d.filesCopied || d.syncedDataIds?.length || 0
            const skipped = Array.isArray(d.skipped) ? d.skipped : []
            const skipText = skipped.length ? tr(' 跳过 ', ' Skipped ') + skipped.length + tr(' 项：', ': ') +
              skipped.slice(0, 4).map(it => it.id + ' (' + skipReason(it.reason) + ')').join(', ') + (skipped.length > 4 ? '…' : '') : ''
            if (d.changed === false || (!cordisCount && !fileCount)) {
              setError(tr('没有可更新的配置。', 'No settings changed.') + skipText)
              return
            }
            const reload = d.needsReload ? tr(' 请先重载空间，再编辑配置。', ' Reload the workspace before editing settings.') : ''
            const summary = tr('已更新 Cordis 设置：', 'Cordis settings updated: ') + cordisCount + tr('，配置文件：', ' · Settings files: ') + fileCount + reload
            props.onDone(d)
            if (skipped.length) {
              setError(summary + skipText)
              return
            }
            store.toast(summary)
            props.onClose()
          })
        }

        function renderItem(it) {
          const enabled = allIds.includes(it.id)
          const checked = enabled && selected.includes(it.id)
          const name = Object.hasOwn(names, it.id) ? names[it.id] : it.title || it.id
          const labels = Array.isArray(it.dataLabels) ? it.dataLabels.join(', ') : ''
          return h('div', { key: it.id, className: 'dshws-sync-row', 'data-selected': checked },
            h('label', null,
              h('input', { type: 'checkbox', value: it.id, checked, disabled: submitting || !enabled,
                onChange: () => setSelected(checked ? selected.filter(id => id !== it.id) : selected.concat(it.id)) }),
              h('span', { style: { minWidth: 0 } },
                h('strong', null, name),
                it.viaHub && h('span', null, tr('（外置会话中枢）', ' (Session Axis)')),
                it.id !== name && h('code', null, it.id),
                hasData(it) && labels && h('code', null, labels)
              )
            ),
            it.hasCordisConfig && h('span', { className: 'dshws-badge' }, tr('Cordis 设置', 'Cordis settings')),
            hasData(it) && h('span', { className: 'dshws-badge' }, tr('配置文件：', 'Files: ') + (it.pluginDataFiles ?? it.dataLabels?.length ?? 0)),
            isShared(it) && h('span', { className: 'dshws-badge' }, tr('共享或联接目录，不复制数据', 'Shared or linked folder, data not copied')),
            !!it.skipped?.length && h('span', { className: 'dshws-badge' }, skipReason(it.skipped[0])),
            !isShared(it) && !available(it) && !it.skipped?.length && h('span', { className: 'dshws-badge' }, tr('主界面无配置', 'No settings in main app')),
            !!it.assignedPort && h('span', { className: 'dshws-badge' }, tr('端口 ', 'Port ') + it.assignedPort + tr(' 已保护', ' protected')),
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', disabled: submitting || !enabled,
              'aria-label': tr('只同步此项：', 'Sync only: ') + name, onClick: () => doSync([it.id]) }, tr('只同步此项', 'Sync only this'))
          )
        }

        return h('div', {
          className: 'dshws-modal-mask',
          onClick: function (ev) { if (!submitting && ev.target === ev.currentTarget) props.onClose() },
        },
          h('div', { className: 'dshws-modal dshws-sync', ref: dialog, role: 'dialog', 'aria-label': title, 'aria-modal': true, onKeyDown },
            h('div', { className: 'dshws-sync-bar' },
              h('strong', { style: { fontSize: 17 } }, title, props.spaceName && ' → ' + props.spaceName),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', disabled: submitting, 'aria-label': tr('关闭', 'Close'), onClick: props.onClose }, '×')
            ),
            h('div', null,
              h('strong', null, tr('主界面会覆盖同名设置和同 ID 或同名模板。', 'Main app settings replace matching settings and templates with the same ID or name.')),
              tr(' 保留空间独有模板和已有默认模板选择。提示词按文本去重，编号冲突时保留本地条目并追加新词条。', ' Workspace-only templates and the current default selection are kept. Duplicate prompt text is skipped. Number conflicts keep the local prompt and append the new one.'),
              h('div', null, tr('只复制设置和模板，不复制整个数据目录，不启用插件，也不更改 MCP 连接。', 'Only settings and templates are copied, not entire data folders. No plugins are enabled or MCP connections changed.'))),
            h('div', { className: 'dshws-sync-bar', style: { justifyContent: 'flex-start', gap: 16 } },
              h('label', null, h('input', { type: 'checkbox', checked: syncCordis, disabled: submitting, onChange: e => setSyncCordis(e.target.checked) }), tr('插件设置（Cordis）', 'Plugin settings (Cordis)')),
              h('label', null, h('input', { type: 'checkbox', checked: syncData, disabled: submitting, onChange: e => setSyncData(e.target.checked) }), tr('配置文件与模板（含路由、提示词）', 'Settings files and templates (routes, prompts)'))
            ),
            items && items.length > 0 && h('div', { className: 'dshws-sync-bar' },
              h('span', null, tr('已选 ', 'Selected ') + selectedIds.length + tr(' / 可同步 ', ' / available ') + allIds.length),
              h('div', { className: 'dshws-sync-bar' },
                roleButton(tr('全选', 'Select all'), () => setSelected(allIds), submitting || !allIds.length),
                roleButton(tr('清空', 'Clear'), () => setSelected([]), submitting || !selectedIds.length))
            ),
            items && items.length > 0 && h('div', { className: 'dshws-sync-list' }, items.map(renderItem)),
            error && h('div', { role: 'alert' }, error),
            !items && !error && h('div', { role: 'status' }, tr('正在读取主界面插件配置…', 'Loading plugin settings from the main app…')),
            !items && error && roleButton(tr('重试', 'Retry'), () => { setError(''); setRetry(retry + 1) }),
            items && !allIds.length && h('div', { role: 'status' },
              !items.some(available)
                ? tr('暂无可同步的插件配置。请检查主界面是否已保存配置，以及本空间已保存的插件白名单和共享状态。', 'No plugin settings available to sync. Check saved settings in the main app and the workspace’s saved plugin allowlist and sharing status.')
                : tr('没有匹配的配置，请调整上方同步内容。', 'No matching settings. Change the options above.')),
            h('div', { className: 'dshws-sync-bar' },
              roleButton(tr('取消', 'Cancel'), props.onClose, submitting),
              h('div', { className: 'dshws-sync-bar' },
                roleButton(tr('一键同步全部', 'Sync all'), () => doSync(allIds), submitting || !allIds.length),
                roleButton(submitting ? tr('同步中…', 'Syncing…') : tr('确认同步选中项', 'Sync selected'), () => doSync(selectedIds), submitting || !selectedIds.length, true))
            )
          )
        )
      }

      // ── 模板全维度摘要格式化助手 ──────────────────────────────────────────
      function formatTemplateSummary(tpl) {
        const tr=roleText
        if(!tpl)return ''
        return [tpl.isolationMode==='isolated'?tr('隔离','Isolated'):tr('普通','Normal'),
          tr('插件 ','Plugins: ')+(tpl.plugins||[]).length,tr('模型 ','Models: ')+(tpl.models?.allowed||[]).length,
          tr('技能 ','Skills: ')+(tpl.allowedSkills||[]).length,tr('公共池 ','Pool: ')+(tpl.poolBindings||[]).length].join(' · ')
      }

      function CreateWorkspaceView({templateMode=false,onBack}) {
        const st=useWsStore(), tr=roleText, catalog=st.catalog||{}
        const [mode,setMode]=React.useState(templateMode?'custom':'')
        const [page,setPage]=React.useState('basic'), [draft,setDraft]=React.useState(null)
        const [busy,setBusy]=React.useState(false), [error,setError]=React.useState('')
        const [companions,setCompanions]=React.useState(null), [pool,setPool]=React.useState([])
        const [poolError,setPoolError]=React.useState('')
        const seq=React.useRef(0), writing=React.useRef(false), heading=React.useRef(null)
        const templates=catalog.templates||[], spaces=(st.spaces||[]).filter(s=>!s.archived)
        const ways=[
          ['quick',tr('快速创建','Quick create'),tr('只填名称和目录，账号和模型留空。','Enter a name and folder. Accounts and models start empty.')],
          ['custom',tr('详细定制','Custom setup'),tr('自己选择运行方式、权限和资源。','Choose runtime mode, permissions and resources.')],
          ['template',tr('套模板','From a template'),tr('用已保存的用途预设填好表单，再按需修改。','Start with a saved preset and adjust it.')],
          ['copy',tr('从已有空间复制','Copy a workspace'),tr('沿用实际权限和微调，重选目录，不复制私有凭据。','Keep permissions and adjustments. Choose a folder; private credentials stay behind.')],
        ]
        const sections=[['basic',tr('名称与目录','Name and folders')],['policy',tr('运行方式与权限','Runtime and permissions')],['assets',tr('资源与工具','Resources and tools')],['models',tr('模型与账号','Models and accounts')],['context',tr('指令与环境','Instructions and environment')]]
        const note=text=>h('div',{className:'wsc-note'},text)
        const button=(text,fn,opts={})=>h('button',{type:'button',className:'dshws-btn',disabled:busy,onClick:fn,...opts},text)
        const check=(text,value,fn,disabled=false)=>h('label',{className:'wsc-check'},h('input',{type:'checkbox',checked:!!value,onChange:e=>fn(e.target.checked),disabled:disabled||busy}),text)
        const field=(label,value,fn,props={})=>h('label',{className:'wsc-field'},label,h('input',{className:'dshws-input',value,onChange:e=>fn(e.target.value),...props}))
        const select=(label,value,options,fn)=>h('label',{className:'wsc-field'},label,h('select',{className:'dshws-select',value,onChange:e=>fn(e.target.value),disabled:busy},options.map(([id,text])=>h('option',{key:id,value:id},text))))
        const patch=values=>setDraft(prev=>({...prev,...values}))
        const update=(key,index,change)=>patch({[key]:draft[key].map((x,i)=>i===index?change:x)})
        const remove=(key,index)=>patch({[key]:draft[key].filter((_,i)=>i!==index)})
        const merge=(a,b)=>Array.from(new Set([...a,...b]))
        function seed(source={},kind='custom',id='',installed=companions){
          const isolated=source.isolationMode==='isolated', isolationMode=isolated?'isolated':'normal'
          const instancePolicy=policyFieldsValue(source.instancePolicy||(source.experienceMode==='studio'?{features:{roles:true}}:null),isolationMode)
          for(const k of ['ledger','hub'])if(!installed?.[k]?.available)instancePolicy.features[k]='off'
          const list=k=>Array.isArray(source[k])?source[k].slice():[]
          const refs=[...list('poolBindings'),...list('mainBindings')]
          const alias=(kind,name)=>refs.some(x=>x.id.endsWith(':'+kind+':'+encodeURIComponent(name)))
          const defaults=['builtin:core','builtin:filesystem','builtin:shell','builtin:subagent','builtin:skills','plugin:dsh-isolated-workspaces','plugin:*']
          const m=source.models||{},ctx=source.context||{}
          setDraft({name:kind==='copy'?(spaces.find(x=>x.id===id)?.name||id)+tr(' 副本',' copy'):'',primaryDir:'',extraDirs:[],webPort:'',
            templateRef:kind==='template'?id:'',copyFrom:kind==='copy'?id:'',confirmAccountReuse:false,instancePolicy,isolationMode,
            isolationOptions:{smartConflictAvoidance:true,controlPlaneScope:'full',...source.isolationOptions,initialCredentialsSnapshot:false,physicalCopyAssets:true,credentialsPolicy:'isolated-snapshot'},
            keepAlive:!!source.keepAlive,studioDisabled:list('studioDisabled'),seedAbilities:false,refs,
            ledger:{mode:source.ledger?.mode||'shared-primary',protocol:source.ledger?.protocol||'v3',autoInit:false},
            plugins:list('plugins').filter(n=>!alias('plugin',n)),pluginConfigsSnapshot:source.pluginConfigsSnapshot||{},
            allowedGroups:(Array.isArray(source.allowedGroups)?list('allowedGroups'):defaults).filter(n=>!n.startsWith('mcp:')||!alias('mcp',n.slice(4))),
            allowedSkills:list('allowedSkills').filter(n=>!alias('skill',n)),allowedLocalTools:list('allowedLocalTools').filter(n=>!alias('tool',n)),
            sharedPluginData:list('sharedPluginData'),guideSkillExtra:source.guideSkillExtra||'',
            models:{...m,allowed:m.allowed||[],defaultModel:m.defaultModel||null,subagentAllowedModels:m.subagentAllowedModels||[],defaultParams:m.defaultParams||{}},
            spacePrompt:ctx.spacePrompt||'',mandatoryBlocks:ctx.mandatoryBlocks||[],sourceOverrides:ctx.sourceOverrides||{},
            envRows:Object.entries(source.env||{}),appSettings:source.appSettings||null,includeTemplateAppSettings:!!source.appSettings})
          setPage('basic');setError('')
        }
        React.useEffect(()=>{
          let active=true
          if(templateMode)seed()
          void requestJson('/companions').then(r=>{if(active)setCompanions(r.ok?r.data:{})})
          return ()=>{active=false;seq.current++}
        },[])
        React.useEffect(()=>{
          if(!mode||mode==='quick')return
          let active=true
          void requestJson('/resource-center').then(r=>{
            if(!active)return
            if(!r.ok||!Array.isArray(r.data?.rows)){setPoolError(r.error||tr('未读取到资源清单','No resource list'));return}
            setPoolError('');setPool(r.data.rows.filter(row=>row.sourceId==='pool'&&row.visibility==='public'))
          })
          return ()=>{active=false}
        },[mode])
        React.useEffect(()=>{heading.current?.focus?.()},[page,mode,!!draft])
        function choose(kind){
          seq.current++;setMode(kind);setError('');setDraft(null);setBusy(false)
          if(kind==='custom'||kind==='quick')seed({},kind)
        }
        async function prefill(id){
          const ticket=++seq.current
          setDraft(null);setError('')
          if(!id)return
          setBusy(true)
          const r=mode==='copy'?await requestJson('/spaces/copy-source?id='+encodeURIComponent(id)):{ok:true,data:{source:templates.find(t=>t.name===id)}}
          if(ticket!==seq.current)return
          setBusy(false)
          if(!r.ok||!r.data.source){setError(r.error||tr('来源不可用，请重选。','Source unavailable. Select another.'));return}
          seed(r.data.source,mode,id)
        }
        async function save(asTemplate=false){
          if(writing.current||!draft||busy)return
          const d=draft, saving=templateMode||asTemplate
          let name=d.name.trim()
          if(asTemplate&&!templateMode){
            const value=await store.prompt({owner:'hall',title:tr('将当前配置存为模板','Save these settings as a template'),defaultValue:name?name+tr('模板',' template'):'',placeholder:tr('模板名称','Template name'),confirmText:tr('保存','Save')})
            if(!value?.trim()||writing.current)return
            name=value.trim()
          }
          if(!name||(!saving&&!d.primaryDir.trim())){setPage('basic');setError(saving?tr('请填写模板名称。','Enter a template name.'):tr('请填写空间名称与主目录。','Enter the workspace name and primary folder.'));return}
          if(!saving&&!validWebPort(d.webPort)){setPage('basic');setError(portError());return}
          const {refs,copyFrom,templateRef,envRows,spacePrompt,mandatoryBlocks,sourceOverrides,webPort,primaryDir,extraDirs,confirmAccountReuse,includeTemplateAppSettings,seedAbilities,appSettings,...settings}=d
          delete settings.name
          const f=d.instancePolicy.features
          const data={...settings,experienceMode:['roles','preferences','knowledge','flows'].some(k=>f[k])?'studio':'classic',
            poolBindings:refs.filter(x=>x.id.startsWith('pool:')),mainBindings:refs.filter(x=>x.id.startsWith('main:')),
            env:Object.fromEntries(envRows.map(([k,v])=>[k.trim(),v]).filter(([k])=>k)),context:{spacePrompt,mandatoryBlocks,sourceOverrides},
            ...(includeTemplateAppSettings&&appSettings?{appSettings}:{})}
          if(d.isolationMode==='isolated')data.sharedPluginData=[]
          const basic={name,creationMode:mode,primaryDir:primaryDir.trim()}
          const body=saving?{name,template:data}:mode==='quick'?basic:{...basic,...data,extraDirs:extraDirs.map(x=>x.trim()).filter(Boolean),
            ...(webPort?{webPort:Number(webPort)}:{}),...(mode==='template'?{templateRef,includeTemplateAppSettings}:{}),
            ...(mode==='copy'?{copyFrom,confirmAccountReuse:confirmAccountReuse&&d.isolationMode!=='isolated'}:{}),...(mode==='custom'?{seedAbilities}:{})}
          writing.current=true;setBusy(true);setError('')
          const r=await postJson(saving?'/templates/save':'/spaces/create',body)
          writing.current=false;setBusy(false)
          if(!r.ok){setError(r.error);return}
          if(saving){store.toast(tr('模板已保存：','Saved template: ')+name);void refreshMainData();if(templateMode)onBack();return}
          if(!r.data?.space?.id){setError(tr('未收到空间编号。请返回大厅核对，勿重复提交。','Missing workspace ID. Check the hall before submitting again.'));return}
          goHall('home',{focusSpaceId:r.data.space.id})
        }
        async function deleteTemplate(name){
          if(!name||busy||!window.confirm(tr('删除模板？','Delete template?')+' '+name))return
          setBusy(true)
          const r=await postJson('/templates/delete',{name});setBusy(false)
          if(!r.ok){setError(r.error);return}
          setDraft(null);void refreshMainData()
        }
        const d=draft, quick=mode==='quick', isolated=d?.isolationMode==='isolated'
        function basic(){
          return h('div',{className:'wsc-stack'},
            field(templateMode?tr('模板名称 *','Template name *'):tr('空间名称 *','Workspace name *'),d.name,name=>patch({name}),{required:true}),
            !templateMode&&h('div',{className:'wsc-line'},field(tr('主工作目录 *','Primary folder *'),d.primaryDir,primaryDir=>patch({primaryDir}),{required:true,placeholder:'D:\\work\\project'}),
              button(tr('选择文件夹','Choose folder'),async()=>{const p=await pickDirectory(d.primaryDir,tr('选择主工作目录','Choose primary folder'));if(p)patch({primaryDir:p})})),
            !quick&&!templateMode&&h(React.Fragment,null,h(WorkspacePortField,{value:d.webPort,change:webPort=>patch({webPort})}),
              h('strong',null,tr('附加目录（同样可读写）','Additional folders (read and write)')),
              d.extraDirs.map((dir,i)=>h('div',{className:'wsc-line',key:i},field(tr('目录 ','Folder ')+(i+1),dir,x=>update('extraDirs',i,x)),
                button(tr('浏览','Browse'),async()=>{const p=await pickDirectory(dir||d.primaryDir,tr('选择目录','Choose folder'));if(p)update('extraDirs',i,p)}),button(tr('移除','Remove'),()=>remove('extraDirs',i)))),
              h('div',{className:'wsc-line'},button(tr('添加目录','Add folder'),()=>patch({extraDirs:[...d.extraDirs,'']})),button(tr('浏览并添加','Browse and add'),async()=>{const p=await pickDirectory(d.primaryDir,tr('选择附加目录','Choose additional folder'));if(p)patch({extraDirs:merge(d.extraDirs,[p])})}))),
            !quick&&check(tr('保持常驻','Keep alive'),d.keepAlive,keepAlive=>patch({keepAlive})),
            !quick&&mode==='custom'&&!templateMode&&check(tr('仅在创建时沿用主端并行、子代理、网页和终端限额，不同步权限','Copy main concurrency, subagent, web and terminal limits once, excluding permissions'),d.seedAbilities,seedAbilities=>patch({seedAbilities})),
            d.appSettings&&check(tr('沿用模板的应用设置与预设','Use template app settings and presets'),d.includeTemplateAppSettings,includeTemplateAppSettings=>patch({includeTemplateAppSettings})),
            mode==='template'&&h('div',null,button(tr('删除此模板','Delete this template'),()=>deleteTemplate(d.templateRef))),
            mode==='copy'&&h(React.Fragment,null,note(tr('目录需重选。不带入临时审批、任务、对话或私有凭据。请核对下方复制的权限。','Choose a folder. Temporary approvals, tasks, chats and private credentials stay behind. Review copied permissions below.')),policy()))
        }
        function policy(){
          const opts=d.isolationOptions, option=patchOpts=>patch({isolationOptions:{...opts,...patchOpts}})
          return h('div',{className:'wsc-stack'},
            select(tr('运行方式','Runtime mode'),d.isolationMode,[['normal',tr('普通','Normal')],['isolated',tr('隔离','Isolated')]],isolationMode=>patch({isolationMode,instancePolicy:policyFieldsValue(d.instancePolicy,isolationMode),confirmAccountReuse:false})),
            isolated&&h(React.Fragment,null,note(tr('使用独立副本，不读取主端凭据。','Uses independent copies and no main credentials.')),
              check(tr('自动避让端口冲突','Avoid port conflicts'),opts.smartConflictAvoidance,v=>option({smartConflictAvoidance:v})),
              check(tr('创建时继承主端插件配置','Copy main plugin settings on creation'),opts.inheritPluginConfigsOnCreate,v=>option({inheritPluginConfigsOnCreate:v})),
              select(tr('管理控制面','Control plane'),opts.controlPlaneScope,[['full',tr('完整','Full')],['minimal',tr('最小','Minimal')]],v=>option({controlPlaneScope:v}))),
            h(PolicyFields,{value:d.instancePolicy,onChange:instancePolicy=>patch({instancePolicy}),isolationMode:d.isolationMode,companions:companions||{},disabled:busy}),
            note(tr('创建时不初始化项目台账。','No ledger is initialized during creation.')))
        }
        function resources(){
          const groups=d.allowedGroups
          const replaceMcp=names=>patch({allowedGroups:groups.filter(g=>!g.startsWith('mcp:')).concat(names)})
          const servers=catalog.mcp?.servers||[],plugins=catalog.plugins||[]
          const protectedIds=['dsh-isolated-workspaces','dsh-workspaces','dsh-ledger-memory','dsh-session-axis',companions?.hub?.id,companions?.ledger?.id]
          const checklist=(title,items,selected,onChange)=>h(ChecklistSelector,{title,items,selected,onChange,countEnabledOnly:true,emptyText:tr('暂无可选项','No choices available')})
          const available=pool.filter(row=>!d.refs.some(r=>r.id===row.id)&&!(row.kind==='plugin'&&protectedIds.includes(row.name)))
          return h('div',{className:'wsc-stack'},
            h(CreationSources,{spaces,catalog,onMerge:items=>patch({plugins:merge(d.plugins,items.plugins.filter(n=>!protectedIds.includes(n))),allowedSkills:merge(d.allowedSkills,items.skills),allowedLocalTools:merge(d.allowedLocalTools,items.tools),models:{...d.models,allowed:merge(d.models.allowed,items.models)}})}),
            h('strong',null,tr('资源接入','Resource attachments')),poolError&&note(poolError),
            d.refs.map((ref,i)=>{
              const row=pool.find(r=>r.id===ref.id), modes=isolated?['independent']:row?.modes||[ref.mode]
              return h('div',{className:'wsc-line',key:ref.id},h('code',null,ref.id),check(tr('开启','On'),ref.enabled!==false,enabled=>update('refs',i,{...ref,enabled})),
                select(tr('接入方式','Attachment'),isolated?'independent':ref.mode,modes.map(k=>[k,({shared:tr('共享','Shared'),scoped:tr('分范围','Scoped'),independent:tr('独立','Independent')})[k]]),mode=>update('refs',i,{...ref,mode})),
                button(tr('移除','Remove'),()=>remove('refs',i)))
            }),
            select(tr('从公共池添加','Add from pool'),'',[[ '',tr('选择资源','Choose a resource')],...available.map(r=>[r.id,r.name+' · '+r.id])],id=>{
              const row=available.find(x=>x.id===id);if(row)patch({refs:[...d.refs,{id,enabled:row.enabled===true,mode:isolated?'independent':row.modes[0]}]})
            }),
            (catalog.externalToolGateTemplates||[]).length>0&&h('details',null,h('summary',null,tr('从工具门控导入 MCP 选择','Import MCP choices from Tool Gate')),catalog.externalToolGateTemplates.map(t=>button(t.name,()=>replaceMcp(servers.filter(s=>s.connected&&(Array.isArray(t.allowedGroups)?t.allowedGroups.includes(s.groupId):!t.hiddenGroups?.includes(s.groupId))).map(s=>s.groupId)),{key:t.name}))),
            checklist(tr('主端 MCP','Main MCP'),servers.map(s=>({id:s.groupId,label:s.server,disabled:!s.connected,tag:s.connected?String(s.toolCount||0):tr('未连接','Disconnected')})),groups.filter(g=>g.startsWith('mcp:')),replaceMcp),
            check(tr('默认放行已加载插件工具（不含 MCP）','Allow loaded plugin tools by default, excluding MCP'),groups.includes('plugin:*'),v=>patch({allowedGroups:groups.filter(g=>!['plugin:*','policy:explicit-plugins'].includes(g)).concat(v?'plugin:*':'policy:explicit-plugins')})),
            h(CompanionFields,{value:d.instancePolicy,companions:companions||{},readOnly:true,onManage:()=>setPage('policy')}),
            h(PluginCardSelector,{title:tr('主端插件','Main plugins'),plugins:plugins.filter(p=>!protectedIds.includes(p.id)),selected:d.plugins,onChange:plugins=>patch({plugins})}),
            checklist(tr('可选技能','Optional skills'),(catalog.skills||[]).filter(s=>(s.name||s)!=='computer-use').map(s=>({id:s.name||s,label:s.name||s,desc:s.description})),d.allowedSkills.filter(n=>n!=='deny:computer-use'),items=>patch({allowedSkills:items.concat(d.allowedSkills.filter(n=>n==='deny:computer-use'))})),
            checklist(tr('轻量工具','Local tools'),(catalog.localTools||[]).map(x=>({id:x.name,label:x.name,desc:x.description})),d.allowedLocalTools,allowedLocalTools=>patch({allowedLocalTools})),
            !isolated&&checklist(tr('共享主端插件数据目录','Share main plugin data folders'),plugins.filter(p=>p.source!=='official'&&!protectedIds.includes(p.id)).map(p=>({id:p.id,label:p.title||p.id,disabled:catalog.bridgeManagedPlugins?.includes(p.id)})),d.sharedPluginData,sharedPluginData=>patch({sharedPluginData})))
        }
        function models(){
          const m=d.models, choices=catalog.models||[]
          const missing=m.defaultModel&&!choices.some(x=>(x.key||x.provider+'/'+(x.id||x.model||x.name))===m.defaultModel)
          return h('div',{className:'wsc-stack'},
            m.defaultModel&&note(tr('目标模型：','Target model: ')+m.defaultModel+(missing||mode==='copy'&&!d.confirmAccountReuse?tr('。待配置或登录，可先创建，不会自动替换。','. Configure or sign in later. You can create now without a substitution.'):'')),
            mode==='copy'&&!isolated&&check(tr('复用模型提供方与账号引用，不复制私有凭据','Reuse provider and account references without copying private credentials'),d.confirmAccountReuse,confirmAccountReuse=>patch({confirmAccountReuse})),
            h(ModelWhitelistEditor,{models:choices,selected:m.allowed,defaultModel:m.defaultModel,allowSubagentOther:m.allowSubagentOtherModels,subagentSelected:m.subagentAllowedModels,onChange:next=>patch({models:{...m,...next}})}),
            field(tr('默认思考强度（可留空）','Default reasoning effort (optional)'),m.defaultParams.reasoningEffort||'',v=>{const defaultParams={...m.defaultParams};if(v)defaultParams.reasoningEffort=v;else delete defaultParams.reasoningEffort;patch({models:{...m,defaultParams}})}))
        }
        function context(){
          const area=(title,value,change)=>h('label',{className:'wsc-field'},title,h('textarea',{className:'dshws-textarea',value,onChange:e=>change(e.target.value)}))
          return h('div',{className:'wsc-stack'},area(tr('空间指令','Workspace instructions'),d.spacePrompt,spacePrompt=>patch({spacePrompt})),
            d.mandatoryBlocks.map((b,i)=>h('div',{className:'wsc-stack',key:b.id||i},h('div',{className:'wsc-line'},field(tr('必注块标题','Block title'),b.title||'',title=>update('mandatoryBlocks',i,{...b,title})),check(tr('启用','Enable'),b.enabled!==false,enabled=>update('mandatoryBlocks',i,{...b,enabled})),button(tr('移除','Remove'),()=>remove('mandatoryBlocks',i))),area(tr('必注内容','Required text'),b.text||'',text=>update('mandatoryBlocks',i,{...b,text})))),
            button(tr('新增必注块','Add required block'),()=>patch({mandatoryBlocks:[...d.mandatoryBlocks,{id:'blk-'+Date.now().toString(36),title:tr('自定义规则','Custom rules'),text:'',enabled:true,order:d.mandatoryBlocks.length}]})),
            area(tr('管理指南补充','Additional workspace guidance'),d.guideSkillExtra,guideSkillExtra=>patch({guideSkillExtra})),
            h('strong',null,tr('环境变量（不要填写密钥）','Environment variables (no credentials)')),
            d.envRows.map(([k,v],i)=>h('div',{className:'wsc-line',key:i},field(tr('名称','Name'),k,key=>update('envRows',i,[key,v])),field(tr('值','Value'),v,value=>update('envRows',i,[k,value])),button(tr('移除','Remove'),()=>remove('envRows',i)))),
            button(tr('新增变量','Add variable'),()=>patch({envRows:[...d.envRows,['','']]})))
        }
        const title=templateMode?tr('创建通用模板','Create a reusable template'):ways.find(x=>x[0]===mode)?.[1]||tr('创建工作空间','Create a workspace')
        const body={basic,policy,assets:resources,models,context}
        return h('div',{className:'dshws-hall wsc-create','data-creation-panel':mode||'choose'},
          h('div',{className:'wsc-line'},button(!mode||templateMode?t('backHall'):tr('返回创建方式','Back to creation methods'),()=>!mode||templateMode?onBack():choose('')),
            h('h2',{tabIndex:-1,ref:heading},title),languageButton(st.lang)),
          !mode&&h('div',{className:'wsc-ways','data-component':'creation-chooser'},ways.map(([key,label,desc])=>button(h(React.Fragment,null,h('strong',null,label),note(desc)),()=>choose(key),{key,'data-mode':key,className:'wsc-way'}))),
          mode&&!d&&(mode==='template'||mode==='copy')&&h('div',{className:'wsc-stack'},companions===null?note(tr('正在核对配套插件…','Checking companion plugins…')):
            mode==='copy'?select(tr('复制来源','Copy from'),'',[['',spaces.length?tr('选择空间','Choose a workspace'):tr('暂无可复制空间','No workspaces to copy')],...spaces.map(s=>[s.id,s.name+' · '+s.id])],prefill):
            select(tr('模板','Template'),'',[['',templates.length?tr('选择模板','Choose a template'):tr('暂无模板','No templates yet')],...templates.map(x=>[x.name,x.name+' · '+formatTemplateSummary(x)])],prefill),busy&&note(tr('正在预填…','Loading settings…'))),
          d&&h('div',{className:quick?'wsc-stack':'wsc-layout'},
            !quick&&h('nav',{'aria-label':tr('创建设置','Creation settings')},sections.map(([key,title])=>button(title,()=>setPage(key),{key,'aria-current':page===key?'page':undefined}))),
            h('fieldset',{className:'wsc-content',disabled:busy},!quick&&h('legend',null,sections.find(s=>s[0]===page)[1]),body[page]()),
            h('div',{className:'wsc-footer'},!quick&&!templateMode&&button(tr('另存为模板','Save as template'),()=>save(true)),
              button(busy?tr('正在保存…','Saving…'):templateMode?tr('保存模板','Save template'):tr('创建工作空间','Create workspace'),()=>save(false),{className:'dshws-btn dshws-btn-primary','data-action':'create-submit'}))),
          error&&h('div',{role:'alert'},error))
      }
      function entryState(state){
        const tr=roleText
        if(['running','keepalive','crashed'].includes(state))return t(state)
        return state==='stopped'?tr('已停止','Stopped'):state==='starting'?tr('启动中…','Starting…'):state==='stopping'?tr('停止中…','Stopping…'):tr('状态未知','Unknown')
      }
      function EntryRow({sp,active,side,popup,select,busy,canMain,choose,details,diagnose,duplicate,issues,counts,metric}){
        const tr=roleText, id=sp.id, main=id==='main', state=sp.state||sp.runtime?.state||'unknown'
        const live=['running','keepalive'].includes(state), missing=!main && sp.dirHealth?.ok===false
        const disabled=!!busy || (main&&!canMain), open=()=>choose(sp)
        const status=busy===id?tr('处理中…','Working…'):entryState(state)
        const label=duplicate?sp.name+' ('+id+')':sp.name||id
        const kinds=entryKinds.filter(k=>counts?.[k]>0)
        const extra=sp.runtime?.safeMode?tr('安全模式','Safe mode'):''
        const summary=issues.map(i=>(store.state.lang==='en'?i.titleEn:i.title)||i.title).filter(Boolean).join(' · ')
        const measure=(value,unit)=>live&&Number.isFinite(value)?value+unit:'—'
        const canManage=!main && live && (!side || popup)
        const chooseLifecycle=action=>choose(sp,action)
        const openDetails=()=>details(id)
        const context=popup && !main && store.state.mode==='main'?e=>{
          e.preventDefault();store.set({contextMenu:{x:e.clientX,y:e.clientY,spaceId:id}})
        }:undefined
        if(side){
          const info=[status,extra,missing?t('dirMissing'):'',...kinds.map(k=>entryLabel(k)+' '+counts[k])].filter(Boolean).join(' · ')
          const control=(action,text,d)=>h('button',{type:'button',disabled:!!busy,['data-entry-'+action]:id,title:text,'aria-label':text+' · '+label,onClick:()=>chooseLifecycle(action)},
            h('svg',{width:16,height:16,viewBox:'0 0 20 20',fill:'none',stroke:'currentColor',strokeWidth:1.6,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},h('path',{d})))
          return h('div',{className:'ws-entry-row ws-quick-row','data-entry-id':id,'data-entry-current':active===id},
            h('button',{type:'button',className:'ws-entry-name ws-quick-open','data-main':main?'true':undefined,'data-launch-id':main?undefined:id,
              'data-active':id===active,disabled,onContextMenu:context,onClick:open,title:label+' · '+info,'aria-label':label+' · '+info},
              h('span',{className:'ws-quick-title'},label),
              h('span',{className:'ws-quick-status'},[status,extra,missing?t('dirMissing'):''].filter(Boolean).join(' · '),
                kinds.map(k=>h('span',{key:k,title:entryLabel(k)+' '+counts[k]},h('i',{'data-entry-light':k}),counts[k])))),
            canManage&&h('div',{className:'ws-quick-actions'},control('reload',tr('重启','Restart'),'M16 8a6.5 6.5 0 1 0 0 5M16 3v5h-5'),control('stop',tr('停止','Stop'),'M5 5h10v10H5z')))
        }
        return h('div',{className:'ws-entry-row','data-entry-id':id,'data-entry-current':active===id},
          h('div',{className:'ws-entry-identity'},
            h('button',{type:'button',className:'ws-entry-name','data-main':main?'true':undefined,'data-launch-id':main?undefined:id,
              'data-active':id===active,disabled,onContextMenu:context,onClick:open,title:label},label),
            h('span',{className:'ws-entry-meta'},[status,extra,missing?t('dirMissing'):''].filter(Boolean).join(' · ')),
            !main && !side && h('span',{className:'ws-entry-meta'},[sp.isolationMode==='isolated'?tr('隔离','Isolated'):tr('普通','Normal'),
              sp.keepAlive?tr('常驻','Keep alive'):tr('按需','On demand')].join(' · '))),
          h('div',{className:'ws-entry-indicators'},kinds.length?kinds.map(k=>h('button',{type:'button',key:k,'data-entry-kind':k,disabled,onClick:open,
            'aria-label':label+' · '+entryLabel(k)+' '+counts[k]},h('i',{'data-entry-light':k}),entryLabel(k)+' '+counts[k])):
            h('span',{className:'ws-entry-meta'},counts?tr('空闲','Idle'):tr('暂无状态','No status'))),
          !side && h('div',{className:'ws-entry-metric'},
            h('span',null,tr('内存 ','Memory ')+measure(metric?.memoryMB,' MB')),
            h('span',null,'CPU '+measure(metric?.cpuPercent,'%'))),
          !side && h('div',{className:'ws-entry-issue'},issues.length?
            h('button',{type:'button',title:summary,'data-entry-issue':id,onClick:()=>diagnose(id)},tr('异常 ','Issues ')+issues.length,
              h('span',null,summary)) : h('span',{className:'ws-entry-meta'},store.state.entryQueue?tr('无异常','No issues'):'—')),
          h('div',{className:'ws-entry-controls'},
            !side && h('button',{type:'button',className:'dshws-btn dshws-btn-primary','data-entry-open':id,disabled,onClick:open},
              missing?tr('修复目录','Fix folder'):main&&!canMain?tr('无入口','Unavailable'):tr('进入','Open')),
            !side && h('button',{type:'button','data-entry-details':id,onClick:openDetails},tr('详情','Details')),
            canManage && h('button',{type:'button',disabled:!!busy,'data-entry-reload':id,onClick:()=>chooseLifecycle('reload')},tr('重启','Restart')),
            canManage && h('button',{type:'button',disabled:!!busy,'data-entry-stop':id,onClick:()=>chooseLifecycle('stop')},tr('停止','Stop'))),
          select && h('details',{className:'ws-entry-extra'},
            h('summary',null,tr('目录、资源和用量','Folders, resources and usage')),
            h('div',null,sp.primaryDir),
            h('div',null,[tr('目录 ','Folders ')+(1+(sp.extraDirs?.length||0)),tr('插件 ','Plugins ')+(sp.plugins?.length||0),
              tr('工具组 ','Tool groups ')+(sp.allowedGroups?.length||0),sp.isolationMode==='isolated'&&Object.values(sp.isolatedPorts||{}).length?tr('独立端口 ','Ports ')+Object.values(sp.isolatedPorts).join('/'):'',
              live&&metric?.processCount?tr('进程 ','Processes ')+metric.processCount:'',live&&metric?tr('运行时长 ','Uptime ')+formatUptimeCompact(metric.uptimeMs):'',
              tr('磁盘 ','Disk ')+formatBytesCompact(metric?.diskBytes)].filter(Boolean).join(' · '))))
      }
      function EntryReview({request}){
        const st=useWsStore(), tr=roleText, cancel=()=>store.set({entryLifecycle:null})
        if(!request || !['stop','reload'].includes(request.action))return null
        const sp=st.spaces.find(s=>!s.archived&&s.id===request.id)
        const restart=request.action==='reload'
        const valid=sp&&['running','keepalive'].includes(sp.runtime?.state)
        function commit(){
          if(!valid || store.state.entryLifecycle!==request)return
          cancel()
          return restart?reloadSpaceById(sp.id):requestCloseTab(sp.id,false,true)
        }
        return h('div',{className:'dshws-next ws-entry-review',role:'group','aria-label':tr('确认空间操作','Confirm workspace action'),onKeyDown:e=>{if(e.key==='Escape')cancel()}},
          h('strong',null,(restart?tr('重启空间：','Restart workspace: '):tr('停止空间：','Stop workspace: '))+(sp?.name||'')+' ('+request.id+')'),
          h('span',null,valid?tr('操作会结束当前空间进程。请确认目标。','This ends the workspace process. Verify the target.'):tr('未确认空间正在运行，请刷新后重试。','Workspace not confirmed running. Refresh and retry.')),
          h('button',{type:'button',autoFocus:true,onClick:cancel},t('cancel')),
          h('button',{type:'button',disabled:!valid,'data-entry-confirm':request.id,onClick:commit},restart?tr('确认重启','Confirm restart'):tr('确认停止','Confirm stop')))
      }
      function SelectWorkspaceView(props){
        const st=useWsStore(),tr=roleText
        return h('div',{className:'dshws-hall'},
          h('div',{className:'ws-entry-head'},
            h('button',{type:'button',className:'dshws-btn',onClick:props.onBack},t('backHall')),
            h('h2',null,tr('进入工作空间','Open workspace')),
            h('button',{type:'button',className:'dshws-btn',onClick:()=>refreshMainData()},t('refresh'))),
          h('label',{className:'ws-entry-filter'},tr('查找空间','Find a workspace'),
            h('input',{type:'search',className:'dshws-input',value:st.entryQuery||'',onChange:e=>store.set({entryQuery:e.target.value})})),
          h(LaunchBar,{select:true}))
      }
      function ApplyTemplateModal(props) {
        return props.open ? h(TemplateReview,{...props,key:props.spaceId}) : null
      }

      function TemplateReview({spaceId,spaceName,endpoint='/spaces/apply-template',templatesUrl='/templates',initialTemplates=[],onClose,onApplied}) {
        const tr=roleText
        const [templates,setTemplates]=React.useState(initialTemplates)
        const [selected,select]=React.useState(''), [review,setReview]=React.useState(null)
        const [busy,setBusy]=React.useState('load'), [error,setError]=React.useState('')
        const dialog=React.useRef(null), sequence=React.useRef(0), writing=React.useRef(false)
        const base=endpoint==='/apply-template'?{}:{id:spaceId}
        function preview(name){
          const seq=++sequence.current
          select(name);setReview(null);setError('');setBusy(name?'preview':'')
          if(!name)return
          void postJson(endpoint,{...base,templateName:name,preview:true}).then(r=>{
            if(seq!==sequence.current)return
            setBusy('')
            if(!r.ok||!r.data?.previewToken){setError(r.error||tr('未收到差异，请刷新。','No preview received. Refresh to try again.'));return}
            setReview(r.data)
          })
        }
        React.useEffect(()=>{
          const el=dialog.current, previous=typeof document==='object'?document.activeElement:null
          el?.querySelector('select')?.focus()
          const seq=++sequence.current
          void requestJson(templatesUrl).then(r=>{
            if(seq!==sequence.current)return
            setBusy('')
            if(!r.ok||!Array.isArray(r.data.templates)){setError(r.error||tr('未能加载模板','Could not load templates'));return}
            setTemplates(r.data.templates)
            if(r.data.templates.length)preview(r.data.templates[0].name)
          })
          return ()=>{sequence.current++;previous?.focus?.()}
        },[templatesUrl])
        const calls=review?.calls||[]
        function cancel(){if(!writing.current){sequence.current++;onClose?.()}}
        async function commit(){
          if(writing.current||busy||!review?.previewToken)return
          writing.current=true;setBusy('commit');setError('')
          const r=await postJson(endpoint,{...base,templateName:selected,previewToken:review.previewToken,interrupt:calls.length>0})
          writing.current=false;setBusy('')
          if(!r.ok||r.data?.preview!==false){setReview(null);setError(r.error||tr('提交未确认，请重新核对。','Changes not confirmed. Review again.'));return}
          store.toast(r.data.needsReload?tr('已保存本地开关。重载空间后验证运行状态。','Local choices saved. Reload to verify runtime status.'):tr('已应用增量。','Changes applied.'))
          onApplied?.(r.data);onClose?.()
        }
        function keydown(e){
          if(e.key==='Escape'){e.preventDefault();cancel()}
          if(e.key!=='Tab')return
          const targets=Array.from(dialog.current.querySelectorAll('button:not(:disabled),select:not(:disabled),summary'))
          const first=targets[0],last=targets[targets.length-1]
          if(!first){e.preventDefault();return}
          if(e.shiftKey&&e.target===first){e.preventDefault();last.focus()}
          else if(!e.shiftKey&&e.target===last){e.preventDefault();first.focus()}
        }
        const reason={unavailable:tr('不可用','Unavailable'),different_origin:tr('来源不同','Different source'),managed_switch:tr('由功能开关管理','Managed separately'),source_off:tr('来源已停用','Source disabled'),unsupported_mode:tr('不支持当前运行方式','Unsupported mode'),not_installed:tr('未安装，保持关闭','Not installed; remains off')}
        function rows(key,title){
          const items=review[key]||[]
          return h(key==='kept'?'details':'section',{key,'data-delta':key},
            h(key==='kept'?'summary':'strong',null,title+' ('+items.length+')'),
            items.map(item=>h('div',{key:item.id,className:'wsc-line'},h('span',null,item.name),h('code',null,item.id),
              item.reason?h('span',null,reason[item.reason]||item.reason):key==='added'&&h('span',null,item.enabled?tr('开启','On'):tr('接入但关闭','Attached, off')))))
        }
        const applying=busy==='commit'
        const box=h('div',{className:'dshws-modal-mask',onClick:e=>{if(e.target===e.currentTarget)cancel()}},
          h('div',{className:'dshws-modal-box wsc-review',role:'dialog','aria-modal':true,'aria-label':tr('核对模板增量','Review template changes'),ref:dialog,onKeyDown:keydown},
            h('h2',null,tr('套用模板：','Apply template: '),spaceName||spaceId),
            h('p',null,tr('只补接入和调整明确列出的本地开关。运行方式、权限、原有参数与共享来源不变。','Adds attachments and adjusts only listed local switches. Runtime mode, permissions, existing settings and shared sources stay unchanged.')),
            h('label',null,tr('模板','Template'),h('select',{className:'dshws-select',disabled:applying,value:selected,onChange:e=>preview(e.target.value)},
              h('option',{value:''},tr('选择模板','Choose a template')),templates.map(t=>h('option',{key:t.name,value:t.name},t.name)))),
            busy&&!applying&&h('div',{role:'status'},tr('正在核对…','Checking…')),
            !busy&&!templates.length&&!error&&h('p',null,tr('暂无模板。可从空间详情保存。','No templates yet. Save one in workspace details.')),
            error&&h('div',{role:'alert'},error),
            review&&h('div',{className:'wsc-stack'},rows('added',tr('新增接入','New attachments')),rows('enabled',tr('开启','Turn on')),rows('disabled',tr('关闭','Turn off')),rows('skipped',tr('跳过','Skipped')),rows('kept',tr('保留','Kept')),
              calls.length>0&&h('div',{role:'alert'},h('strong',null,tr('以下调用将在本空间中断，其他空间不受影响。','These calls will be interrupted here only. Other workspaces are unaffected.')),calls.map(c=>h('div',{key:c.id},c.name+' · '+c.id+' × '+c.inFlight)))),
            h('div',{className:'wsc-footer'},h('button',{type:'button',className:'dshws-btn',disabled:applying,onClick:cancel},tr('取消','Cancel')),
              selected&&h('button',{type:'button',className:'dshws-btn',disabled:!!busy,onClick:()=>preview(selected)},tr('重新核对','Refresh preview')),
              h('button',{type:'button',className:'dshws-btn '+(calls.length?'dshws-btn-danger':'dshws-btn-primary'),disabled:!review||!!busy,onClick:commit},applying?tr('应用中…','Applying…'):calls.length?tr('中断本空间调用并应用','Interrupt calls here and apply'):tr('应用全部增量','Apply all changes')))))
        return typeof document!=='undefined'&&document.body&&typeof ReactDOM.createPortal==='function'?ReactDOM.createPortal(box,document.body):box
      }
      function validWebPort(value) { return value==='' || (/^\d{4,5}$/.test(value) && Number(value)>=1024 && Number(value)<=65535) }
      function portError(){return roleText('请输入 1024–65535 的整数，或留空自动分配。','Enter an integer from 1024 to 65535, or leave blank for automatic assignment.')}
      function WorkspacePortField({value,change}) {
        return h('label',{style:{display:'grid',gap:6}},
          h('strong',null,roleText('空间 Web 端口','Workspace web port')),
          h('input',{className:'dshws-input',type:'text',inputMode:'numeric',maxLength:5,'data-web-port':true,value,
            placeholder:roleText('自动分配并复用','Automatic · reuse on restart'), 'aria-invalid':!validWebPort(value),onChange:e=>change(e.target.value.trim())}),
          h('span',{className:'dshws-next-muted'},validWebPort(value)?roleText('留空时自动避让冲突。固定端口被占用时会提示，不会切换到其他端口。','Automatic ports move on conflict. A fixed port reports a conflict instead of switching.'):portError()))
      }
      function WorkspaceOperations({cur,dirty,onApply}) {
        function doSaveAsTemplate() {
          if (!cur) return
          void store.prompt({
            owner: 'hall',
            title: roleText('将工作空间「', 'Save workspace “') + cur.name + roleText('」存为模板', '” as a template'),
            description: roleText('将完整保存该空间的全部配置（插件、MCP/工具白名单、模型与子代理、Skills、轻量工具、上下文指令、环境变量、台账与独立 App 设置）。', 'This saves all workspace settings, including plugins, MCP and tool allowlists, models and subagents, skills, lightweight tools, context instructions, environment variables, the ledger and app settings.'),
            placeholder: roleText('输入模板名称', 'Enter a template name'),
            defaultValue: cur.name + roleText('模板', ' template'),
            confirmText: roleText('保存模板', 'Save template'),
          }).then(function (tplName) {
            if (!tplName || !tplName.trim()) return
            void postJson('/templates/save-from-space', { spaceId: cur.id, name: tplName.trim(), includeAppSettings: true }).then(function (r) {
              store.toast(r.ok ? (roleText('已将「', 'Saved “') + cur.name + roleText('」存为模板「', '” as template “') + tplName.trim() + roleText('」', '”.')) : (r.error || roleText('保存失败', 'Could not save the template.')), r.ok ? 'info' : 'error')
              void refreshMainData()
            })
          })
        }

        function doExportTemplate() {
          if (!cur) return
          void postJson('/spaces/export-template', { id: cur.id }).then(function (r) {
            if (!r.ok) { store.toast(r.error, 'error'); return }
            var json = JSON.stringify(r.data.template, null, 2)
            var fallbackShow = function () {
              void store.prompt({
                owner: 'hall',
                title: roleText('脱敏配置模板 JSON（请全选复制）', 'Sanitized template JSON (select all and copy)'),
                defaultValue: json,
                multiline: true,
                confirmText: roleText('关闭', 'Close'),
                allowEmpty: true,
              })
            }
            if (navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard.writeText(json).then(function () {
                store.toast(roleText('已复制分享模板，发送前请核对资源名称', 'Shareable template copied. Check the resource names before sending it.'))
              }).catch(fallbackShow)
            } else {
              fallbackShow()
            }
          })
        }

        function doDelete() {
          if (!cur) return
          if (!window.confirm(roleText('确定删除工作空间「', 'Delete workspace “') + cur.name + roleText('」？\n（项目代码与项目台账绝对保留不被删，仅将该空间的配置与会话移入回收区）', '”?\nOnly the workspace settings and sessions will move to the trash. Your project code and ledger will stay intact.'))) return
          void postJson('/spaces/delete', { id: cur.id }).then(function (r) {
            if (!r.ok) return store.toast(r.error, 'error')
            store.toast(roleText('已移入回收区', 'Workspace moved to the trash.'))
            store.set({ selectedDetailId: null })
            void refreshMainData()
          })
        }
        const tr=roleText
        function act(route,body){
          void postJson(route,{id:cur.id,...body}).then(r=>{
            if(!r.ok)return store.toast(r.error,'error')
            store.toast(tr('操作完成','Done'));void refreshMainData()
          })
        }
        return h('div',{className:'ws2-actions'},
          !cur.archived&&roleButton(t('enter'),()=>openSpaceTab(cur.id),dirty),
          !cur.archived&&roleButton(t('safeModeOpen'),()=>openSpaceTab(cur.id,{safeMode:true}),dirty),
          !cur.archived&&roleButton(tr('设置同步与订阅','Settings sync'),()=>goHall('subscriptions',{selectedDetailId:cur.id}),dirty),
          !cur.archived&&roleButton(tr('独立运行与迁移','Portable workspaces'),()=>goHall('portable',{selectedDetailId:cur.id}),dirty),
          !cur.archived&&roleButton(tr('存为模板','Save as template'),doSaveAsTemplate,dirty),
          !cur.archived&&roleButton(tr('增量套用模板','Apply template'),onApply,dirty),
          roleButton(t('exportTpl'),doExportTemplate,dirty),
          roleButton(t('rollback'),()=>act('/spaces/rollback'),dirty),
          roleButton(cur.archived?t('unarchive'):t('archive'),()=>act('/spaces/archive',{archived:!cur.archived}),dirty),
          roleButton(t('del'),doDelete,dirty))
      }
      function DependencyHealth() {
        const [report,setReport]=React.useState(null),[busy,setBusy]=React.useState(false)
        const [preview,setPreview]=React.useState(null),[message,setMessage]=React.useState('')
        const [query,setQuery]=React.useState(''),[only,setOnly]=React.useState(false)
        const pending=React.useRef(false),tr=roleText
        const labels={
          manifest:tr('依赖清单不可读','Unreadable manifest'),lock_missing:tr('缺少配套锁','Missing lockfile'),
          lock_invalid:tr('锁结构异常','Invalid lockfile'),lock_orphan:tr('残留本地来源','Orphaned local source'),
          limit:tr('超出检查上限','Inspection limit reached'),lock_specifier:tr('锁内声明不符','Stale specifier'),
          lock_version:tr('锁内解析结果不符','Stale resolution'),lock_entry:tr('缺少导入项','Missing importer entry'),
          link_target:tr('实际联接不符','Wrong link target'),installed_manifest:tr('安装包清单不可读','Unreadable installed package'),
          package_name:tr('包名不符','Wrong package'),package_version:tr('实装版本不符','Version mismatch'),
          archive:tr('压缩包异常','Invalid archive'),integrity:tr('摘要不符','Integrity mismatch'),
          lock_package:tr('包记录异常','Invalid package record'),lock_tarball:tr('压缩包来源不符','Wrong tarball'),
          lock_snapshot:tr('缺少快照','Missing snapshot'),lock_package_version:tr('锁内包版本不符','Incorrect package version'),
          registered:tr('已注册','Registered'),unregistered:tr('未见运行入口','No live entry'),failed:tr('加载异常','Load error'),
          partial:tr('部分注册','Partially registered'),disabled:tr('管理器已停用','Disabled in manager'),unknown:tr('未核实','Not verified')
        }
        const label=k=>labels[k]||k
        const inspect=async(body={action:'inspect'})=>{
          if(pending.current)return
          pending.current=true;setBusy(true);setMessage('');setPreview(null)
          const send=payload=>postJson('/main-rescue/dependencies',payload)
          try {
            const r=await send(body)
            if(!r.ok){setMessage(r.data?.backupId?tr('请人工核对备份：','Review backup: ')+r.data.backupId:tr('检查未完成或现场已变化。请从本机大厅重新检查。','Not completed or files changed. Recheck in the local Hall.'));return}
            if(body.action==='preview'){setPreview(r.data);return}
            if(body.action==='repair'){
              setMessage(tr('已修复并备份：','Repaired. Backup: ')+r.data.backupId)
              const fresh=await send({action:'inspect'});setReport(fresh.data?.health||null)
            }else setReport(r.data.health)
          }finally{pending.current=false;setBusy(false)}
        }
        React.useEffect(()=>{void inspect()},[])
        const attention=r=>r.issues.length||['failed','unregistered','partial'].includes(r.runtime)
        const rows=report?.rows||[],alerts=rows.filter(attention).length
        const shown=rows.filter(r=>(!only||attention(r))&&(r.name+' '+r.version).toLowerCase().includes(query.trim().toLowerCase()))
        const btn=(txt,run,props={})=>h('button',{type:'button',className:'dshws-btn dshws-btn-sm',disabled:busy,onClick:run,...props},txt)
        return h('section',{className:'dshws-next-section dshws-next-stack dep-health','data-dependency-health':true,'aria-busy':busy},
          h('div',{className:'dshws-next-head'},h('strong',null,tr('主界面插件依赖','Main plugin dependencies')),
            h('div',{className:'dshws-next-actions'},report&&h('span',{className:'dshws-next-muted'},new Date(report.checkedAt).toLocaleTimeString()),btn(busy?tr('检查中…','Checking…'):tr('重新检查','Recheck'),()=>inspect()))),
          h('div',{className:'dshws-next-muted'},tr('对照桌面声明、两份 pnpm 锁与安装目录。运行注册来自官方管理器，主端离线或无可核对条目时显示「未核实」。','Checks the manifest, pnpm lock pair and installed files. Registration comes from the official manager; offline or unverifiable entries are labelled separately.')),
          message&&h('div',{role:'status',className:'dshws-next-notice',style:{overflowWrap:'anywhere'}},message),
          report?.issues.length>0&&h('div',{role:'alert',className:'dshws-next-error'},report.issues.map(label).join(' · ')),
          preview&&h('div',{className:'dshws-next-notice','data-dep-preview':true},h('strong',null,preview.names.join(', ')),h('p',null,
            tr('已确认声明、联接与包名一致。仅将两份锁中的本地来源对齐到现有声明，修改 '+preview.count+' 个字段。自动备份，不替换插件，不重启。','The manifest, link and package name agree. Align '+preview.count+' fields in the two locks with the manifest. Back up first; no package replacement or restart.')),
            h('div',{className:'dshws-next-actions'},btn(tr('确认修复','Confirm repair'),()=>inspect({action:'repair',ticket:preview.ticket,confirmed:true}),{'data-dep-apply':true,className:'dshws-btn dshws-btn-primary'}),btn(tr('取消','Cancel'),()=>setPreview(null)))),
          report&&h('div',{className:'dshws-next-head'},h('div',{className:'dshws-next-actions'},btn(tr('全部 ','All ')+rows.length,()=>setOnly(false),{'aria-pressed':!only}),btn(tr('需关注 ','Needs attention ')+alerts,()=>setOnly(true),{'aria-pressed':only})),
            h('input',{className:'dshws-input',type:'search',placeholder:tr('查找包名或版本','Find package or version'),'aria-label':tr('查找依赖','Find dependency'),value:query,onChange:e=>setQuery(e.target.value)})),
          report&&h('div',{className:'dep-list'},h('div',{className:'dep-line dshws-next-muted'},h('span',null,tr('包名 / 版本','Package / version')),h('span',null,tr('声明','Manifest')),h('span',null,tr('依赖检查','Dependency checks')),h('span',null,tr('运行注册','Registration'))),
            shown.map(r=>h('div',{key:r.name,className:'dep-line','data-dep-row':r.name},
              h('div',null,h('strong',null,r.name),h('div',{className:'dshws-next-muted'},(r.version||'—')+' · '+r.kind)),
              h('span',null,r.enabled?tr('已启用','Enabled'):tr('未启用','Not enabled')),
              h('div',null,r.issues.length?h('strong',null,r.issues.map(label).join(' · ')):report.issues.length?tr('检查不完整','Incomplete'):tr('一致','Consistent'),
                !report.issues.length&&r.kind==='link'&&r.issues.length>0&&r.issues.every(k=>k==='lock_specifier'||k==='lock_version')?h('div',null,btn(tr('预览修复','Review fix'),()=>inspect({action:'preview',name:r.name}),{'data-dep-fix':r.name})):null),
              h('span',null,label(r.runtime||'unknown')))),
            !shown.length&&h('p',{className:'dshws-next-muted'},tr('没有符合条件的依赖。','No matching dependencies.'))))
      }

      const runtimeLabels = tr => [
        ['heapUsed',tr('已用堆','Heap used'),'MiB'], ['rss',tr('常驻内存','RSS'),'MiB'],
        ['cpuPct',tr('CPU（单核 100%）','CPU (100% per core)')], ['lagMs',tr('采样延迟','Sampling delay'),'ms'],
        ['eluPct',tr('事件循环利用率','Event loop utilization'),'%'], ['freeRam',tr('系统可用内存','Free system RAM'),'MiB'],
        ['heapTotal',tr('已分配堆','Heap allocated'),'MiB'], ['heapLimit',tr('堆上限','Heap limit'),'MiB'],
        ['external',tr('外部内存','External memory'),'MiB'], ['arrayBuffers',tr('数组缓冲区','Array buffers'),'MiB'],
        ['totalRam',tr('系统总内存','Total system RAM'),'MiB'], ['handles',tr('活动资源','Active resources')],
        ['gcCount',tr('垃圾回收次数','GC cycles')], ['gcMs',tr('垃圾回收耗时','GC time'),'ms'], ['majorGc',tr('主要回收次数','Major GC cycles')],
        ['tools',tr('工具调用','Tool calls')], ['turns',tr('结束的回合','Turns ended')], ['steps',tr('完成的步骤','Steps completed')],
        ['errors',tr('工具与回合错误','Tool and turn errors')], ['mcpChanges',tr('连接器状态变更','MCP state changes')], ['events',tr('会话事件','Session events')]
      ]

      function RuntimeMonitor({initialId='main'}={}) {
        const tr=roleText, [id,select]=React.useState(initialId), [run,setRun]=React.useState('points')
        const [data,setData]=React.useState(null), [busy,setBusy]=React.useState(true), [error,setError]=React.useState(false)
        const refresh=React.useRef(null)
        React.useEffect(()=>{
          let stopped=false, timer, active=false, controller
          async function load(){
            if(stopped||active)return
            active=true; clearTimeout(timer); setBusy(true)
            controller=typeof AbortController==='function'?new AbortController():null
            if(controller) timer=setTimeout(()=>controller.abort(),15000)
            try {
              const r=await requestJson('/runtime-monitor?id='+encodeURIComponent(id),controller?{signal:controller.signal}:undefined)
              if(stopped)return
              const d=r.data
              if(!r.ok||!d||d.id!==id||!Array.isArray(d.instances)||!Array.isArray(d.points)||!Array.isArray(d.previous))throw Error('runtime-monitor')
              setData(d); setError(false)
            } catch (_) { if(!stopped)setError(true) }
            finally {
              active=false; clearTimeout(timer)
              if(!stopped){setBusy(false); timer=setTimeout(load,10000)}
            }
          }
          refresh.current=load; setError(false); void load()
          return ()=>{stopped=true; clearTimeout(timer); if(controller)controller.abort(); refresh.current=null}
        },[id])
        const d=data&&data.id===id?data:null, previous=run==='previous', samples=d?d[run]:[]
        const first=samples[0], last=samples[samples.length-1], failure=d&&d.failure
        const date=at=>new Date(at).toLocaleString(tr('zh-CN','en-US'),{hour12:false})
        const instances=data?data.instances:[{id:'main'}]
        const runtimeMetrics=React.useMemo(()=>runtimeLabels(tr),[store.state.lang])
        const rows=React.useMemo(()=>{
          if(!last)return null
          const fmt=new Intl.NumberFormat(tr('zh-CN','en-US'),{maximumFractionDigits:2})
          const value=n=>Number.isFinite(n)?fmt.format(n):'—'
          return runtimeMetrics.map(([key,title,unit])=>{
            const values=samples.map(p=>p[key]).filter(Number.isFinite), peak=values.length?Math.max(...values):null
            const low=values.length?Math.min(...values):null
            let path='', connected=false, prevTime=0
            for(const p of samples){
              if(!Number.isFinite(p[key])){connected=false;continue}
              if(p.at-prevTime>25000)connected=false
              prevTime=p.at
              const x=last.at===first.at?100:200*(p.at-first.at)/(last.at-first.at)
              const y=peak===low?12:22-20*(p[key]-low)/(peak-low)
              path+=(connected?'L':'M')+x.toFixed(1)+' '+y.toFixed(1)+(connected?'':'h0.1'); connected=true
            }
            const label=title+(unit?' ('+unit+')':'')
            return h('tr',{key,'data-monitor-metric':key},h('th',{scope:'row'},label),
              h('td',null,value(last[key])),h('td',null,path?h('svg',{viewBox:'-2 0 204 24',preserveAspectRatio:'none','aria-hidden':true},
                h('path',{d:path,fill:'none',stroke:'currentColor',strokeWidth:2,strokeLinecap:'round',vectorEffect:'non-scaling-stroke'})):'—'),
              h('td',null,value(low)),h('td',null,value(peak)))
          })
        },[samples,store.state.lang])
        function download(){
          const keys=['at','uptimeSec',...runtimeMetrics.map(m=>m[0])]
          const points=samples.map(p=>Object.fromEntries(keys.map(k=>[k,Number.isFinite(p[k])?p[k]:null])))
          const report={run,intervalMs:10000,points}
          if(failure&&Number.isFinite(Date.parse(failure.at)))report.lastInstanceFailure={at:new Date(failure.at).toISOString(),kind:['oom','fatal','host','renderer','startup','web-boot'].includes(failure.kind)?failure.kind:'other'}
          const a=document.createElement('a')
          a.href=URL.createObjectURL(new Blob([JSON.stringify(report)],{type:'application/json'})); a.download='runtime-'+run+'.json'
          try {a.click()} finally {setTimeout(()=>URL.revokeObjectURL(a.href),1000)}
        }
        return h('section',{className:'dshws-runtime dshws-next-section','aria-label':tr('运行监测','Runtime')},
          h('div',{className:'dshws-runtime-bar'},
            h('label',null,tr('实例','Instance'),h('select',{'data-monitor-instance':'',value:id,onChange:e=>{select(e.target.value);setRun('points')}},
              instances.map(i=>h('option',{key:i.id,value:i.id},(i.id==='main'?tr('主界面','Main'):i.name||i.id)+(i.state?' · '+tr(({running:'运行中',stopped:'已停止',starting:'启动中',crashed:'异常退出',stopping:'停止中',keepalive:'常驻',unknown:'未知'})[i.state]||i.state,i.state):''))))),
            h('label',null,tr('运行记录','Run'),h('select',{'data-monitor-run':'',value:run,onChange:e=>setRun(e.target.value)},
              h('option',{value:'points'},tr('本次 / 最近一次','Current / latest')),h('option',{value:'previous'},tr('上次','Previous')))),
            h('button',{type:'button',className:'dshws-btn dshws-btn-sm',disabled:busy,onClick:()=>refresh.current&&refresh.current()},busy?tr('读取中…','Loading…'):t('refresh')),
            h('button',{type:'button',className:'dshws-btn dshws-btn-sm','data-monitor-export':'',disabled:!last,onClick:download},tr('导出脱敏 JSON','Export redacted JSON'))),
          error&&h('div',{role:'alert'},tr('读取失败，请刷新重试。','Load failed. Refresh to retry. '),d&&tr('保留上次读取结果。','Showing saved results.')),
          failure&&h('div',{className:'dshws-runtime-note'},tr('实例最近故障：','Last instance failure: '),date(failure.at),' · ',failure.kind==='oom'?tr('内存耗尽 (OOM)','Out of memory (OOM)'):failure.kind,failure.stage?' · '+failure.stage:''),
          d&&last&&!previous&&d.stale&&h('strong',{role:'status'},tr('采样已过期，以下为历史记录。','Samples are stale. Showing historical data.')),
          !d?null:!last?h('p',null,previous?tr('没有上次运行记录，请切回本次。','No previous run. Switch to the latest run.'):tr('暂无采样。实例运行后每 10 秒自动刷新。','No samples yet. Refreshes every 10 seconds once running.')):
          h(React.Fragment,null,
            h('div',{className:'dshws-runtime-bar'},h('strong',null,date(first.at)+' → '+date(last.at)),h('span',null,samples.length+tr(' 个采样',' samples')),h('span',null,'PID '+(last.pid??'—')),h('span',null,tr('运行 ','Uptime ')+(last.uptimeSec??'—')+' s')),
            last.heapLimit>0&&h('div',{className:'dshws-runtime-bar'},h('strong',null,tr('堆占用 ','Heap usage ')+(100*last.heapUsed/last.heapLimit).toFixed(1)+'%'),tr('剩余堆空间约 ','Approx. heap headroom ')+Math.max(0,last.heapLimit-last.heapUsed).toFixed(0)+' MiB',last.heapUsed>=.85*last.heapLimit&&h('strong',{role:'status'},tr('堆压力较高，查看主要回收后的变化','High heap pressure. Check the trend after major GC.'))),
            h('div',{className:'dshws-runtime-key'},tr('每 10 秒刷新，每次运行保留最近 720 点。各行独立缩放，计数按采样区间统计，— 表示缺测。','Refreshes every 10 s. Last 720 samples per run. Each row scales independently. Counts are per interval; — means unavailable.')),
            h('table',null,h('thead',null,h('tr',null,[tr('指标','Metric'),tr('末值','Last'),tr('趋势','Trend'),tr('最低','Min'),tr('峰值','Peak')].map(s=>h('th',{key:s,scope:'col'},s)))),h('tbody',null,rows))))
      }

      function moduleLabels(tr) {
        return {
          key:{gate:tr('工具门控','Tool gate'),prompts:tr('提示词','Prompts'),presets:tr('预设','Presets'),router:tr('路由','Router'),context:tr('上下文','Context'),search:tr('搜索','Search'),tags:tr('标签','Tags'),singleEntry:tr('统一入口','Single entry'),workspaces:tr('工作空间','Workspaces'),plugins:tr('插件','Plugins')},
          state:{ready:tr('就绪','Ready'),disabled:tr('已停用','Disabled'),pending:tr('等待启动','Pending'),conflict:tr('冲突','Conflict'),error:tr('异常','Error'),unknown:tr('未知','Unknown')},
          host:{running:tr('运行中','Running'),keepalive:tr('保活中','Kept alive'),stopped:tr('未运行','Stopped'),starting:tr('启动中','Starting'),stopping:tr('停止中','Stopping'),crashed:tr('异常退出','Crashed'),error:tr('异常','Error'),unknown:tr('运行状态未知','Run state unknown')},
          code:{ok:tr('已就绪','Ready'),disabled:tr('已停用','Disabled'),starting:tr('正在启动','Starting'),legacy_active:tr('旧插件仍在运行','Legacy plugin still active'),storage:tr('存储异常','Storage error'),config:tr('配置异常','Configuration error'),
            legacy_link:tr('旧目录是联接，未直接导入','Legacy directory is linked. Direct import skipped.'),legacy_invalid:tr('旧数据格式无效','Invalid legacy data'),legacy_read:tr('读取旧数据失败','Could not read legacy data'),legacy_receipt:tr('旧数据导入凭证异常','Import receipt error'),legacy_partial:tr('旧数据仅部分导入','Partial legacy import'),start_failed:tr('启动失败','Startup failed'),unknown:tr('未检测到有效信息','No verified data')}
        }
      }

      // Normalize before rendering or exporting. Never serialize the source response.
      function moduleReport(d,labels) {
        const pick=(group,k)=>typeof k==='string'&&Object.hasOwn(labels[group],k)?k:'unknown'
        const stamp=n=>Number.isSafeInteger(n)&&n>0&&n<=8640000000000000?n:null
        const item=m=>({key:pick('key',m?.key),code:pick('code',m?.code)})
        const host=pick('host',d.instances.find(i=>i?.id===d.id)?.state)
        return {host,at:stamp(d.at),stale:d.stale!==false||!stamp(d.at)||!['running','keepalive'].includes(host),
          modules:d.modules.map(m=>({...item(m),state:pick('state',m?.state)})),
          history:d.history.map(m=>({...item(m),firstAt:stamp(m?.firstAt),lastAt:stamp(m?.lastAt),recoveredAt:stamp(m?.recoveredAt),count:Number.isSafeInteger(m?.count)&&m.count>0?m.count:null}))}
      }

      function ModuleHealth({id,select}) {
        const tr=roleText, labels=moduleLabels(tr), [data,setData]=React.useState(null)
        const [error,setError]=React.useState(false), [message,setMessage]=React.useState('')
        const [busy,setBusy]=React.useState(true), [revision,reload]=React.useState(0)
        const mounted=React.useRef(false), writing=React.useRef(false)
        React.useEffect(()=>{
          let active=true,controller,timer,next,lastIssues
          mounted.current=true
          async function load(sample=false){
            if(!active||writing.current)return
            controller=typeof AbortController==='function'?new AbortController():null
            timer=setTimeout(()=>controller?.abort(),15000)
            const r=await requestJson('/module-health?id='+encodeURIComponent(id)+(sample?'&sample=1':''),{cache:'no-store',signal:controller?.signal})
            clearTimeout(timer)
            if(!active||writing.current)return
            const d=r.data
            const valid=r.ok&&d?.id===id&&Array.isArray(d.instances)&&d.instances.some(i=>i?.id===id)&&Array.isArray(d.modules)&&Array.isArray(d.history)
            setData(old=>valid?(sample?{...d,repair:old?.id===id&&old.pid===d.pid?old.repair:null}:d):old&&{...old,stale:true,repair:null})
            setError(!valid);setBusy(false)
            if(valid){
              const signature=JSON.stringify([d.instances.map(i=>[i?.id,i?.issues]),d.modules.map(m=>[m?.key,m?.state,m?.code])])
              if(signature!==lastIssues){
                const seq=catalogSeq
                timer=setTimeout(()=>controller?.abort(),8000)
                const events=await requestJson('/events',{cache:'no-store',signal:controller?.signal})
                clearTimeout(timer)
                if(!active||writing.current)return
                if(seq===catalogSeq&&events.ok&&Array.isArray(events.data?.events)){
                  lastIssues=signature;store.set({events:events.data.events})
                }
              }
            }
            next=setTimeout(()=>load(true),10000)
          }
          load()
          return ()=>{active=false;mounted.current=false;clearTimeout(timer);clearTimeout(next);controller?.abort()}
        },[id,revision])
        function refresh(){setBusy(true);setError(false);reload(n=>n+1)}
        const d=data?.id===id?data:null, report=d&&moduleReport(d,labels)
        const instances=d?d.instances.filter(i=>typeof i?.id==='string'&&i.id):id==='main'?[{id}]:[{id},{id:'main'}]
        const current=instances.find(i=>i.id===id)
        const name=i=>i.id==='main'?tr('主界面','Main'):(typeof i.name==='string'&&i.name?i.name+' · '+i.id:i.id)
        const date=n=>n?new Date(n).toLocaleString(tr('zh-CN','en-US'),{hour12:false}):'—'
        const repair=id!=='main'&&d?.repair?.ok===true?d.repair:null
        const token=typeof repair?.fingerprint==='string'&&repair.fingerprint.trim()?repair.fingerprint:null
        const action=token&&(repair.canUndo===true?'rollback':repair.status==='available'?'apply':null)
        const undo=action==='rollback', count=Number.isSafeInteger(repair?.count)&&repair.count>=0?repair.count:null
        const impact=undo?tr('仅撤回本次复制的提示词，保留旧源。','Undo only this prompt copy. The original data stays intact.'):
          tr('仅从主界面旧目录复制提示词到此空间，不改旧源。','Copy only prompts from the main app’s legacy directory into this workspace. The source stays intact.')
        const restart=tr('不会自动重启。运行中请等任务结束后再重载。','No automatic restart. If running, reload after tasks finish.')
        const blocked=action&&(current?.busy===true||repair.busy===true||!['running','keepalive','stopped','crashed'].includes(report.host)||undo&&!['stopped','crashed'].includes(report.host)||count===null)
        async function change(){
          if(!action||blocked||busy||writing.current)return
          if(!window.confirm([name(current),impact,tr('提示词数量：','Prompts: ')+count,restart,tr('确定继续？','Continue?')].join('\n')))return
          writing.current=true;setBusy(true);setMessage('')
          const r=await postJson('/module-health/repair',{id,action,fingerprint:token})
          writing.current=false
          if(!mounted.current)return
          setMessage(r.status===409?'conflict':r.ok&&r.data?.status===(undo?'restored':'applied')?action:'failed')
          refresh()
        }
        function download(){
          const a=document.createElement('a')
          a.href=URL.createObjectURL(new Blob([JSON.stringify(report)],{type:'application/json'}));a.download='module-health.json'
          try{a.click()}finally{setTimeout(()=>URL.revokeObjectURL(a.href),1000)}
        }
        const title=m=>labels.key[m.key]||tr('未知模块','Unknown module')
        return h('section',{className:'dshws-modules dshws-next-section','aria-label':tr('模块健康','Module health')},
          h('div',{className:'dshws-runtime-bar'},
            h('label',null,tr('实例','Instance'),h('select',{'data-module-instance':'',value:id,disabled:writing.current,onChange:e=>select(e.target.value)},
              instances.map(i=>h('option',{key:i.id,value:i.id},name(i)+(Number.isSafeInteger(i.issues)&&i.issues>0?' · '+i.issues+tr(' 项异常或冲突',' errors or conflicts'):''))))),
            h('button',{type:'button',className:'dshws-btn dshws-btn-sm',disabled:busy,onClick:refresh,'data-module-action':'refresh'},busy?(writing.current?tr('处理中…','Working…'):tr('读取中…','Loading…')):t('refresh')),
            h('button',{type:'button',className:'dshws-btn dshws-btn-sm',disabled:busy||!report,onClick:download,'data-module-action':'export'},tr('导出脱敏 JSON','Export redacted JSON'))),
          message&&h('div',{role:['failed','conflict'].includes(message)?'alert':'status'},message==='conflict'?tr('状态已变化或任务尚未结束。请等任务结束后刷新再试。','State changed or tasks are active. Wait for tasks to finish, then refresh and retry.'):message==='failed'?tr('未确认操作结果，请刷新核对。','Result not confirmed. Refresh to verify.'): (message==='rollback'?tr('已撤回复制。','Copy undone. '):tr('已复制提示词。','Prompts copied. '))+restart),
          error&&h('div',{role:'alert'},tr('读取模块状态失败。请刷新或切换实例。','Could not load module status. Refresh or change instance.')),
          report&&h(React.Fragment,null,
            h('div',{className:'dshws-runtime-bar'},h('strong',null,labels.host[report.host]),h('span',null,tr('最近采样：','Last sample: ')+date(report.at)),
              typeof d.version==='string'&&/^\d+\.\d+\.\d+$/.test(d.version)&&h('span',null,tr('中枢版本 ','Hub version ')+d.version)),
            report.at&&report.stale?h('div',{role:'status'},tr('采样已过期，当前状态未知。下方记录仅供回顾。','Stale sample. Current status unknown. Records below are historical.')):
              (!report.at||!report.modules.length)&&h('div',{role:'status'},tr('暂无有效采样，模块状态未知。请在实例启动后刷新。','No valid samples. Module status is unknown. Refresh after startup.')),
            !!report.at&&!!report.modules.length&&h('ul',{className:'dshws-module-list'},report.modules.map((m,index)=>
              h('li',{key:index,'data-module-key':m.key,'data-state':report.stale?'stale':m.state},h('strong',null,title(m)),
                h('span',null,(report.stale?tr('上次：','Last: '):'')+labels.state[m.state]),h('span',null,['ok','disabled','starting'].includes(m.code)?'—':labels.code[m.code])))),
            action&&h('div',{className:'dshws-module-repair'},h('strong',null,tr('提示词数量：','Prompts: ')+(count??'—')),h('div',null,impact+' '+restart),
              blocked&&h('div',null,(repair.busy||current.busy?tr('实例有任务正在执行。','Tasks are running. '):''),undo?tr('请等任务结束，停止实例后刷新。','Finish tasks, stop the instance and refresh.'):tr('请等任务结束、实例状态稳定后刷新。','Wait for tasks and state transitions to finish, then refresh.')),
              h('button',{type:'button','data-module-action':action,disabled:busy||blocked,onClick:change,className:'dshws-btn dshws-btn-sm'},undo?tr('撤回提示词复制','Undo prompt copy'):tr('复制提示词','Copy prompts'))),
            h('strong',null,tr('故障与恢复记录','Incident and recovery history')),
            !report.history.length?h('div',null,tr('暂无故障记录。','No recorded incidents.')):h('ol',{className:'dshws-module-list'},report.history.map((m,index)=>
              h('li',{key:index},h('strong',null,title(m)),h('span',null,labels.code[m.code]),h('div',null,
                tr('首次：','First: ')+date(m.firstAt)+' · '+tr('最近：','Last: ')+date(m.lastAt)+' · '+tr('次数：','Count: ')+(m.count??'—'),
                h('div',null,m.recoveredAt?tr('已恢复：','Recovered: ')+date(m.recoveredAt):tr('尚无恢复记录','No recovery recorded'))))))))
      }

      // ── 2.0 监测中心：六领域概览、统一队列、操作历史与资源更新 ───────────────
      const MONITOR_DOMAIN_LIST = [
        {id:'runtime',zh:'运行与性能',en:'Runtime & performance'},
        {id:'modules',zh:'插件与模块',en:'Plugins & modules'},
        {id:'mcp',zh:'MCP 与连接',en:'MCP & connections'},
        {id:'models',zh:'模型与账号',en:'Models & accounts'},
        {id:'data',zh:'目录与数据',en:'Directories & data'},
        {id:'tasks',zh:'任务与协作',en:'Tasks & collaboration'}
      ]
      const MONITOR_KIND_LABELS = {
        fault:{zh:'故障',en:'Fault',cls:'mon-badge-danger'},
        approval:{zh:'管理审批',en:'Approval',cls:'mon-badge-warn'},
        conflict:{zh:'配置冲突',en:'Conflict',cls:'mon-badge-warn'}
      }
      const MONITOR_HISTORY_FILTERS = [
        {id:'all',zh:'全部',en:'All'},
        {id:'updates',zh:'资源更新',en:'Resource updates'},
        {id:'creation',zh:'创建结果',en:'Creation results'},
        {id:'approval',zh:'审批与配置',en:'Approvals & configuration'},
        {id:'fault',zh:'故障处理',en:'Fault handling'},
        {id:'recovery',zh:'已验证恢复',en:'Verified recovery'}
      ]
      const MONITOR_UPDATE_FILTERS = [
        {id:'all',zh:'全部更新记录',en:'All updates'},
        {id:'update',zh:'更新',en:'Updates'},
        {id:'rollback',zh:'回滚',en:'Rollbacks'},
        {id:'failed',zh:'失败',en:'Failed'},
        {id:'auto',zh:'自动',en:'Automatic'}
      ]
      const MONITOR_CAUSES = {
        'legacy-link':['旧数据目录中含联接，迁移已暂停','The legacy directory contains a link; migration is paused'],
        'subscription-conflict':['主端、本地与上次记录的订阅值不一致','Main, local and previous subscribed values differ']
      }
      function monitorSelectionSnapshot(value){
        const raw=value&&typeof value==='object'&&!Array.isArray(value)?value:{}
        const domain=MONITOR_DOMAIN_LIST.some(item=>item.id===raw.domain)?raw.domain:''
        const kind=['all','fault','approval','conflict'].includes(raw.kind)?raw.kind:'all'
        const historyFilter=MONITOR_HISTORY_FILTERS.some(item=>item.id===raw.historyFilter)?raw.historyFilter:'all'
        const updateFilter=MONITOR_UPDATE_FILTERS.some(item=>item.id===raw.updateFilter)?raw.updateFilter:'all'
        const historyQuery=typeof raw.historyQuery==='string'?raw.historyQuery.slice(0,200):''
        return {domain:domain,kind:kind,blockingOnly:raw.blockingOnly===true,historyFilter:historyFilter,updateFilter:updateFilter,historyQuery:historyQuery}
      }
      function rememberMonitorSelection(patch){
        store.set(function(previous){
          const current=previous.monitorSelection&&typeof previous.monitorSelection==='object'&&!Array.isArray(previous.monitorSelection)?previous.monitorSelection:{}
          return {monitorSelection:Object.assign({},current,patch)}
        })
      }

      function monitorActionLabel(act, tr) {
        const id=act?.id||''
        if(store.state.lang!=='en')return feedback(act?.label||id)
        const map={
          'enable-keepalive':'Enable keep-alive for this workspace','retry-main':'Try starting the main app',
          'retry-start':'Restart workspace','rollback-space':'Restore previous snapshot',
          'remove-space-plugin':'Remove from workspace allowlist','remove-exclusive-plugin':'Remove from workspace',
          'convert-mcp-direct':'Convert to workspace-only direct connection','remove-space-mcp':'Remove from workspace pool list',
          'open-main-rescue':'Open Main App Rescue','open-details':'Review workspace configuration',
          'subscription-approve':'Approve','subscription-take':'Use main value','subscription-keep':'Keep local value',
          'subscription-reject':'Reject request','open-tools':'View tool diagnostics'
        }
        if(id==='approve-role-groups'){
          const raw=String(act?.label||'')
          return raw.replace(/^允许工具组：/,'Allow tool groups: ')
        }
        if(map[id])return map[id]
        if(id==='dismiss'){
          const raw=String(act?.label||'')
          if(/暂不开启/.test(raw))return 'Not now'
          if(/拒绝本次申请/.test(raw))return 'Reject request'
          if(/保持现状/.test(raw))return 'Keep as is'
          if(/确认仅留在本空间/.test(raw))return 'Keep in this workspace'
          return 'Dismiss'
        }
        return feedback(act?.label||id)
      }

      function monitorClassification(evt) {
        const category=evt?.category||'general', textValue=(evt?.title||'')+' '+(evt?.detail||'')
        let domain='tasks', kind='approval', blocking=false
        if(category==='main-runtime'||category==='runtime'){domain='runtime';kind='fault';blocking=true}
        else if(category==='module-health'){domain='modules';kind=String(evt?.severity||'')==='danger'?'fault':'conflict';blocking=true}
        else if(category==='plugin'||category==='exclusive-plugin'){domain='modules';kind='approval'}
        else if(category==='mcp'){domain='mcp';kind='fault';blocking=true}
        else if(category==='directory'){domain='data';kind='fault';blocking=true}
        else if(category==='settings-subscription'){domain='models';kind=/订阅冲突|subscription conflict/i.test(textValue)?'conflict':'approval'}
        else if(category==='subscription-data'){domain='models';kind='fault'}
        else if(category==='role-data'){domain='tasks';kind='fault'}
        else if(category==='role'||category==='schedule'){domain='tasks';kind='approval'}
        else if(category==='tool'){domain='modules';kind='fault'}
        return {domain,kind,blocking}
      }

      // The new endpoint is authoritative. This local adapter is only for an
      // older host or a transient read failure: it never adds incidents that
      // were not already returned by /events, and it suppresses untrusted raw
      // module-health text.
      function monitorLegacyQueue(events, history) {
        const now=Date.now(), list=Array.isArray(events)?events:[]
        const queue=[]
        list.forEach(function(evt,index){
          if(!evt||typeof evt!=='object')return
          const category=String(evt.category||'general'), cls=monitorClassification(evt)
          const rawSpace=typeof evt.spaceId==='string'&&evt.spaceId?evt.spaceId:null
          const spaceId=rawSpace||(category==='main-runtime'?'main':null)
          let spaceName=typeof evt.spaceName==='string'&&evt.spaceName?evt.spaceName:(spaceId||'')
          let title=typeof evt.title==='string'?evt.title:(evt.id||''), detail=typeof evt.detail==='string'?evt.detail:''
          let diagnostic=null
          if(category==='module-health'){
            const labels=moduleLabels(roleText), payload=evt.payload||{}
            title=(spaceId==='main'?roleText('主界面','Main'):spaceName||roleText('实例','Instance'))+' · '+(labels.key[payload.key]||roleText('未知模块','Unknown module'))
            detail=labels.code[payload.code]||labels.code.unknown
            diagnostic={view:'modules',spaceId:spaceId||'main'}
          }else if(category==='main-runtime')diagnostic={view:'rescue',spaceId:'main'}
          else if(category==='runtime')diagnostic={view:'runtime',spaceId:spaceId||'main'}
          else if(category==='tool')diagnostic={view:'tools',spaceId:spaceId||'main'}
          else if(spaceId&&['mcp','plugin','exclusive-plugin','directory','role','settings-subscription','subscription-data','role-data','schedule'].includes(category))diagnostic={view:'details',spaceId:spaceId}
          const id=typeof evt.id==='string'&&evt.id?evt.id:'legacy-'+index
          const actions=(Array.isArray(evt.actions)?evt.actions:[]).filter(a=>a&&typeof a.id==='string').map(a=>({id:a.id,label:a.label||a.id,style:a.style||'ghost'}))
          const member={eventId:id,storageKey:id,eventSpaceId:rawSpace,spaceId:spaceId,spaceName:spaceName,category:category,severity:evt.severity||'info',title:title,titleEn:'',detail:detail,detailEn:'',actions:actions,payload:evt.payload&&typeof evt.payload==='object'?evt.payload:{},diagnostic:diagnostic}
          queue.push({id:id,domain:cls.domain,kind:cls.kind,blocking:typeof evt.blocking==='boolean'?evt.blocking:cls.blocking,pinned:false,firstSeen:now-index,lastSeen:now,targetId:spaceId,targetName:spaceName,affected:spaceId?[{id:spaceId,name:spaceId==='main'?roleText('主界面','Main'):spaceName||spaceId}]:[],title:title,titleEn:'',detail:detail,detailEn:'',impactZh:'',impactEn:'',cause:null,severity:member.severity,sourceCategory:category,diagnostic:diagnostic,grouped:false,members:[member]})
        })
        queue.sort(function(a,b){return b.firstSeen-a.firstSeen})
        const domains=MONITOR_DOMAIN_LIST.map(function(d){
          const rows=queue.filter(function(i){return i.domain===d.id})
          return {id:d.id,total:rows.length,fault:rows.filter(i=>i.kind==='fault').length,approval:rows.filter(i=>i.kind==='approval').length,conflict:rows.filter(i=>i.kind==='conflict').length,blocking:rows.filter(i=>i.blocking).length}
        })
        const countKind=kind=>queue.filter(i=>i.kind===kind).length
        const operations=Array.isArray(history)?history:[]
        return {ok:true,generatedAt:new Date(now).toISOString(),scope:null,instances:[{id:'main',name:'Main'}],counts:{total:queue.length,fault:countKind('fault'),approval:countKind('approval'),conflict:countKind('conflict'),blocking:queue.filter(i=>i.blocking).length,pinned:0},domains:domains,queue:queue,history:operations,operations:operations,outcomes:[],tools:{ok:true,items:[],counts:{total:0,available:0,restricted:0,faults:0,unknown:0}},doctor:{reports:[]}}
      }

      function monitorItemTitle(item,tr,lang){
        if(lang==='en'&&item.titleEn)return item.titleEn
        return feedback(item.title||'')
      }
      function monitorItemDetail(item,tr,lang){
        if(lang==='en'&&item.detailEn)return item.detailEn
        return feedback(item.detail||'')
      }
      function monitorItemImpact(item,tr,lang){
        if(lang==='en')return item.impactEn||''
        return feedback(item.impactZh||'')
      }
      function monitorOutcomeInfo(row,tr){
        if(row._outcome==='verified-recovery')return {label:tr('已验证恢复','Verified recovery'),cls:'mon-badge-ok'}
        if(row._outcome==='action-success')return {label:row._needsReload?tr('操作成功 · 待重载后核验','Action succeeded · reload to verify'):tr('操作成功','Action succeeded'),cls:'mon-badge-info'}
        if(row._outcome==='dismissed')return {label:tr('已忽略','Dismissed'),cls:''}
        const action=String(row.actionId||'')
        if(['workspace-created','workspace-creation','creation'].includes(row.category)||/^create-workspace/.test(action))return {label:row.severity==='warning'?tr('创建完成 · 请查看说明','Created · review notes'):tr('创建结果','Creation result'),cls:'mon-badge-info'}
        return {label:tr('操作记录','Operation recorded'),cls:''}
      }
      function monitorHistoryRows(operations,outcomes){
        const ops=Array.isArray(operations)?operations.filter(x=>x&&typeof x==='object'):[]
        const outs=Array.isArray(outcomes)?outcomes.filter(x=>x&&typeof x==='object'):[]
        const used=new Set(), rows=[]
        ops.forEach(function(op){
          let match=null
          for(const candidate of outs){
            if(used.has(candidate.id)||candidate.outcome==='verified-recovery')continue
            if(candidate.actionId===op.actionId&&(candidate.eventId===op.eventId||(!candidate.eventId&&candidate.incidentId===op.eventId))){match=candidate;break}
          }
          if(match)used.add(match.id)
          const at=Date.parse(op.at)
          rows.push(Object.assign({},op,{_at:Number.isFinite(at)?at:0,_outcome:match?.outcome||'',_needsReload:match?.needsReload===true,_kind:match?.kind||'',_titleEn:match?.titleEn||''}))
        })
        outs.forEach(function(out){
          if(used.has(out.id))return
          // Successful actions/dismissals are shown through their persistent
          // operation-history row. Only evidence-verified recoveries have no
          // registry operation row of their own.
          if(out.outcome!=='verified-recovery')return
          const at=Number.isFinite(out.at)?out.at:(Date.parse(out.at)||0)
          rows.push({id:out.id,eventId:out.eventId||out.incidentId,spaceId:out.spaceId||null,spaceName:out.spaceName||'',title:out.titleZh||'',titleEn:out.titleEn||'',actionId:out.actionId||'',actionLabel:out.actionLabel||'',message:out.message||'',at:out.at,_at:at,_outcome:out.outcome||'',_needsReload:out.needsReload===true,_kind:out.kind||'',_titleEn:out.titleEn||'',_synthetic:true})
        })
        rows.sort(function(a,b){return b._at-a._at})
        return rows
      }
      function monitorHistoryType(row){
        if(row._outcome==='verified-recovery')return 'recovery'
        const action=String(row.actionId||'')
        if(['workspace-created','workspace-creation','creation'].includes(row.category)||/^create-workspace/.test(action))return 'creation'
        if(row._kind==='fault'||row._outcome==='action-success'&&row._kind==='fault')return 'fault'
        if(row._outcome==='action-success'&&row._kind&&row._kind!=='fault')return 'approval'
        if(['runtime','main-runtime','module-health','mcp','directory'].includes(row.category)||['retry-main','retry-start','rollback-space'].includes(action)||/rollback|repair/.test(action))return 'fault'
        return 'approval'
      }

      function MonitorHistoryView({operations,outcomes,onChanged}){
        const tr=roleText, lang=store.state.lang
        const savedSelection=monitorSelectionSnapshot(store.state.monitorSelection)
        const [updates,setUpdates]=React.useState([])
        const [updatesState,setUpdatesState]=React.useState('loading')
        const [,setUpdatesError]=React.useState('')
        const [filter,setFilter]=React.useState(savedSelection.historyFilter)
        const [updateFilter,setUpdateFilter]=React.useState(savedSelection.updateFilter)
        const [query,setQuery]=React.useState(savedSelection.historyQuery)
        const [busyKey,setBusyKey]=React.useState('')
        const mounted=React.useRef(true)
        const liveSelection=store.state.monitorSelection
        const selectionRef=React.useRef(liveSelection)
        React.useEffect(function(){mounted.current=true;return function(){mounted.current=false}},[])
        React.useEffect(function(){
          if(liveSelection===selectionRef.current)return
          selectionRef.current=liveSelection
          const next=monitorSelectionSnapshot(liveSelection)
          setFilter(next.historyFilter);setUpdateFilter(next.updateFilter);setQuery(next.historyQuery)
        },[liveSelection])
        function chooseHistoryFilter(next){setFilter(next);rememberMonitorSelection({historyFilter:next})}
        function chooseUpdateFilter(next){setUpdateFilter(next);rememberMonitorSelection({updateFilter:next})}
        function changeHistoryQuery(next){const text=typeof next==='string'?next.slice(0,200):'';setQuery(text);rememberMonitorSelection({historyQuery:text})}
        function loadUpdates(){
          setUpdatesState('loading');setUpdatesError('')
          return postJson('/pool-updates',{action:'list'}).then(function(r){
            if(!mounted.current)return
            if(r.ok&&r.data&&Array.isArray(r.data.history)){setUpdates(r.data.history);setUpdatesState('ready');return}
            if(r.ok&&r.data&&!Array.isArray(r.data.history)){setUpdates([]);setUpdatesState('ready');return}
            setUpdatesError(r.error||'unavailable');setUpdatesState('error')
          })
        }
        React.useEffect(function(){void loadUpdates()},[])
        const rows=React.useMemo(function(){return monitorHistoryRows(operations,outcomes)},[operations,outcomes])
        const needle=query.trim().toLowerCase()
        const orderedUpdates=React.useMemo(function(){return updates.slice().sort(function(a,b){return (Number(b.at)||0)-(Number(a.at)||0)})},[updates])
        const shownUpdates=orderedUpdates.filter(function(row){
          if(updateFilter==='failed'&&row.ok!==false)return false
          if(updateFilter==='auto'&&row.auto!==true)return false
          if(['update','rollback'].includes(updateFilter)&&row.operation!==updateFilter)return false
          if(!needle)return true
          return [row.name,row.id,row.from,row.to,row.operation].join(' ').toLowerCase().includes(needle)
        })
        const shownRows=rows.filter(function(row){
          if(filter!=='all'&&monitorHistoryType(row)!==filter)return false
          if(!needle)return true
          return [row.title,row.titleEn,row.actionLabel,row.spaceName,row.message].join(' ').toLowerCase().includes(needle)
        })
        const count=function(id){return id==='all'?rows.length:rows.filter(row=>monitorHistoryType(row)===id).length}
        function formatTime(value){
          try{return new Date(value).toLocaleString(tr('zh-CN','en-US'),{hour12:false})}catch(_e){return ''}
        }
        async function rollback(row){
          if(busyKey||!row.key||row.canRollback!==true)return
          const name=row.name||row.id||tr('此资源','this resource')
          const msg=roleText('将「'+name+'」从 '+(row.to||'—')+' 回滚到更新前 '+(row.from||'—')+'？只回滚这次已核实的更新前制品，不自动逆转第三方数据格式。','Roll back "'+name+'" from '+(row.to||'—')+' to '+(row.from||'—')+'? Only the verified pre-update artifact is restored; third-party data formats are not reversed automatically.')
          if(!window.confirm(msg))return
          setBusyKey(row.key)
          let r
          try{r=await postJson('/pool-updates',{action:'rollback',key:row.key,confirmed:true})}
          finally{if(mounted.current)setBusyKey('')}
          if(!mounted.current)return
          if(!r||!r.ok||!r.data||r.data.ok===false||r.data.ok===undefined){
            store.toast((r&&r.data&&r.data.error)||(r&&r.error)||roleText('回滚失败，未确认成功。','Rollback failed; success was not confirmed.'),'error')
            await loadUpdates();return
          }
          store.toast((r.data&&r.data.message)||roleText('已回滚到更新前。','Rolled back to the previous version.'),'info')
          await loadUpdates()
          if(typeof onChanged==='function')onChanged()
        }
        const showUpdates=filter==='all'||filter==='updates', showRows=filter!=='updates'
        return h('section',{className:'mon-center mon-history','data-monitor-history':true},
          h('div',{className:'mon-toolbar'},
            h('div',{className:'mon-chips',role:'group','aria-label':tr('筛选操作历史','Filter operation history')},
              MONITOR_HISTORY_FILTERS.map(function(item){
                const n=item.id==='updates'?(updatesState==='ready'?updates.length:0):count(item.id)
                return h('button',{key:item.id,type:'button',className:'mon-chip'+(filter===item.id?' is-active':''),'aria-pressed':filter===item.id,'data-history-filter':item.id,onClick:function(){chooseHistoryFilter(item.id)}},tr(item.zh,item.en)+' '+n)
              })),
            h('input',{className:'dshws-input mon-search',type:'search',value:query,onChange:function(e){changeHistoryQuery(e.target.value)},placeholder:tr('搜索名称、动作或结果','Search names, actions or results'),'aria-label':tr('搜索操作历史','Search operation history')})),
          showUpdates&&h('section',{className:'mon-panel','data-monitor-updates':true,'aria-label':tr('资源更新记录','Resource update history')},
            h('div',{className:'mon-panel-head'},
              h('div',null,h('h3',null,tr('资源更新记录','Resource update history')),h('p',{className:'mon-muted'},tr('独立列在操作历史中；成功的更新不占用待处理队列。自动更新也会记在这里。','Listed separately in history; successful updates never occupy the pending queue. Automatic updates are recorded here too.'))),
              h('button',{type:'button',className:'dshws-btn dshws-btn-sm',disabled:updatesState==='loading',onClick:function(){void loadUpdates()}},updatesState==='loading'?tr('读取中…','Loading…'):t('refresh'))),
            updatesState==='ready'&&updates.length>0&&h('div',{className:'mon-chips','data-update-filters':true},
              MONITOR_UPDATE_FILTERS.map(function(item){return h('button',{key:item.id,type:'button',className:'mon-chip'+(updateFilter===item.id?' is-active':''),'aria-pressed':updateFilter===item.id,'data-update-filter':item.id,onClick:function(){chooseUpdateFilter(item.id)}},tr(item.zh,item.en))})),
            updatesState==='error'&&h('div',{className:'mon-muted','data-updates-error':true},tr('资源更新记录暂不可用，稍后重试。','Resource update history is unavailable; try again later.'),' ',h('button',{type:'button',className:'dshws-btn dshws-btn-sm',onClick:function(){void loadUpdates()}},tr('重试','Retry'))),
            updatesState==='ready'&&shownUpdates.length===0&&h('div',{className:'mon-empty-soft'},updates.length?tr('没有符合筛选的更新记录。','No update records match the filters.'):tr('暂无资源更新记录。','No resource updates recorded yet.')),
            updatesState==='ready'&&shownUpdates.map(function(row,index){
              const key=row.key||('update-'+index), failed=row.ok===false, canRollback=row.canRollback===true&&typeof row.key==='string'&&row.key.length>0
              return h('div',{key:key,className:'mon-update-row', 'data-update-key':key,'data-update-ok':String(row.ok===true),'data-update-operation':row.operation||''},
                h('div',{className:'mon-update-main'},
                  h('strong',null,row.name||row.id||tr('未命名资源','Unnamed resource')),
                  h('span',{className:'mon-version'},(row.from||'—')+' → '+(row.to||'—')),
                  h('span',{className:'mon-badge '+(row.operation==='rollback'?'mon-badge-info':'mon-badge-ok')},row.operation==='rollback'?tr('回滚','Rollback'):tr('更新','Update')),
                  row.auto===true&&h('span',{className:'mon-badge'},tr('自动','Automatic')),
                  failed&&h('span',{className:'mon-badge mon-badge-danger'},tr('失败','Failed'))),
                h('div',{className:'mon-update-side'},h('span',{className:'mon-muted mon-time'},formatTime(row.at)),
                  canRollback&&h('button',{type:'button',className:'dshws-btn dshws-btn-sm',disabled:!!busyKey||!row.from,'data-update-rollback':key,onClick:function(){void rollback(row)}},busyKey===key?tr('回滚中…','Rolling back…'):(row.operation==='update'?tr('回滚到更新前','Roll back to pre-update'):tr('回滚','Roll back')))))
            })),
          showRows&&h('section',{className:'mon-panel','data-monitor-operations':true,'aria-label':tr('操作历史','Operation history')},
            h('div',{className:'mon-panel-head'},h('div',null,h('h3',null,tr('操作与处理结果','Operations and outcomes')),h('p',{className:'mon-muted'},tr('创建结果、审批与故障处理都按时间记录；只有新证据确认后才标为「已验证恢复」。','Creation results, approvals and fault handling are recorded by time. “Verified recovery” appears only when new evidence confirms it.')))),
            shownRows.length===0&&h('div',{className:'mon-empty-soft'},rows.length?tr('没有符合筛选的操作记录。','No operation records match the filters.'):tr('暂无操作记录。','No operations recorded yet.')),
            shownRows.map(function(row,index){
              const info=monitorOutcomeInfo(row,tr), title=(lang==='en'&&row._titleEn)?row._titleEn:feedback(row.title||row.titleEn||row.eventId||row.actionLabel||'')
              const actionLabel=row.actionLabel?feedback(row.actionLabel):row.actionId
              return h('div',{key:row.id||('op-'+index),className:'mon-history-row','data-history-row':row.id||'','data-history-type':monitorHistoryType(row)},
                h('div',{className:'mon-history-head'},
                  h('div',{className:'mon-badges'},h('span',{className:'mon-badge '+info.cls},info.label),actionLabel&&h('span',{className:'mon-badge'},actionLabel),row.spaceName&&h('span',{className:'mon-badge'},feedback(row.spaceName)),h('strong',{className:'mon-history-title'},title)),
                  h('span',{className:'mon-muted mon-time'},formatTime(row.at))),
                row.message&&h('div',{className:'mon-history-msg'},tr('结果：','Result: ')+feedback(row.message)))
            })))
      }

      function EventsCenterView(props) {
        const st=useWsStore(), tr=roleText, lang=st.lang
        const initialTab=st.monitorFocus==='tools'?'tools':'overview'
        const initialSelection=monitorSelectionSnapshot(st.monitorSelection)
        const [subTab,setSubTab]=React.useState(initialTab)
        const [moduleId,setModuleId]=React.useState('main')
        const [runtimeId,setRuntimeId]=React.useState('main')
        const [rescue,setRescue]=React.useState(null)
        const [rescueLoading,setRescueLoading]=React.useState(false)
        const [rescueBusy,setRescueBusy]=React.useState('')
        const [openLogId,setOpenLogId]=React.useState('')
        const [showFailDetail,setShowFailDetail]=React.useState(false)
        const [scope,setScope]=React.useState(st.monitorSpaceId||'')
        const [domain,setDomain]=React.useState(initialSelection.domain)
        const [kindFilter,setKindFilter]=React.useState(initialSelection.kind)
        const [blockingOnly,setBlockingOnly]=React.useState(initialSelection.blockingOnly)
        const [queue,setQueue]=React.useState(null)
        const [queueBusy,setQueueBusy]=React.useState(true)
        const [queueError,setQueueError]=React.useState('')
        const [queueReload,setQueueReload]=React.useState(0)
        const [queueAction,setQueueAction]=React.useState('')
        const selectionRef=React.useRef(st.monitorSelection)
        const list=st.events||[], history=st.eventHistory||[]
        const hasMainAlert=list.some(function(evt){return evt&&evt.category==='main-runtime'})||(rescue&&((rescue.profileHealth&&!rescue.profileHealth.ok)||!!rescue.mainFailure))

        React.useEffect(function(){setScope(st.monitorSpaceId||'')},[st.monitorSpaceId])
        React.useEffect(function(){
          if(['tools','history','overview'].includes(st.monitorFocus))setSubTab(st.monitorFocus)
        },[st.monitorFocus])
        React.useEffect(function(){
          if(st.monitorSelection===selectionRef.current)return
          selectionRef.current=st.monitorSelection
          const next=monitorSelectionSnapshot(st.monitorSelection)
          setDomain(next.domain);setKindFilter(next.kind);setBlockingOnly(next.blockingOnly)
        },[st.monitorSelection])
        function chooseDomain(next){setDomain(next);rememberMonitorSelection({domain:next})}
        function chooseKind(next){setKindFilter(next);rememberMonitorSelection({kind:next})}
        function toggleBlockingOnly(){const next=!blockingOnly;setBlockingOnly(next);rememberMonitorSelection({blockingOnly:next})}
        React.useEffect(function(){
          let stopped=false,next
          async function load(manual){
            if(stopped)return
            if(manual)setQueueBusy(true)
            try{
              const r=await requestJson('/monitor-queue'+(scope?'?spaceId='+encodeURIComponent(scope):''),{cache:'no-store'})
              if(stopped)return
              if(r.ok&&r.data&&r.data.ok!==false&&Array.isArray(r.data.queue)){setQueue(r.data);setQueueError('')}
              else setQueueError(r.error||'unavailable')
            }finally{
              if(!stopped){setQueueBusy(false);next=setTimeout(function(){void load(false)},10000);if(next&&typeof next.unref==='function')next.unref()}
            }
          }
          void load(true)
          return function(){stopped=true;clearTimeout(next)}
        },[scope,queueReload])

        const effective=(queue&&Array.isArray(queue.queue))?queue:monitorLegacyQueue(st.events||[],st.eventHistory||[])
        const counts=effective.counts||{total:0,fault:0,approval:0,conflict:0,blocking:0,pinned:0}
        const operations=Array.isArray(effective.operations)?effective.operations:(Array.isArray(effective.history)?effective.history:history)
        const outcomes=Array.isArray(effective.outcomes)?effective.outcomes:[]
        const domainMap=new Map((Array.isArray(effective.domains)?effective.domains:[]).map(function(row){return [row.id,row]}))
        const sourceQueue=Array.isArray(effective.queue)?effective.queue:[]
        const visibleQueue=sourceQueue.filter(function(item){
          if(domain&&item.domain!==domain)return false
          if(kindFilter!=='all'&&item.kind!==kindFilter)return false
          if(blockingOnly&&item.blocking!==true)return false
          return true
        })
        const scopeName=scope? (scope==='main'?tr('主界面','Main'):((effective.instances||[]).find(function(i){return i.id===scope})?.name||(st.spaces||[]).find(function(i){return i.id===scope})?.name||scope)) : ''

        function loadRescue(){
          setRescueLoading(true)
          return requestJson('/main-rescue').then(function(r){
            setRescueLoading(false)
            if(r.ok&&r.data)setRescue(r.data)
            else store.toast(r.error||roleText('读取主界面状态失败','Failed to inspect main app status.'),'error')
          })
        }
        React.useEffect(function(){if(subTab==='rescue'&&!rescue&&!rescueLoading)void loadRescue()},[subTab])

        function handleToggleMainPlugin(plug){
          var nextEnabled=!plug.enabled
          var confirmMsg=nextEnabled?roleText('确定在主界面重新启用插件「'+plug.name+'」？操作前会自动备份主端配置。','Re-enable "'+plug.name+'" in the main app? A backup will be created first.'):roleText('确定在主界面停用插件「'+plug.name+'」？（仅停用这一项，保留其他插件；操作前会自动备份主端配置）','Disable "'+plug.name+'" in the main app? Other plugins stay intact and a backup is created first.')
          if(!window.confirm(confirmMsg))return
          setRescueBusy('plugin:'+plug.name)
          void postJson('/main-rescue/toggle-plugin',{pkgName:plug.name,enabled:nextEnabled}).then(function(r){
            setRescueBusy('')
            store.toast(r.ok?((r.data&&r.data.message)||roleText('已更新主界面插件状态','Main app plugin updated.')):(r.error||roleText('操作失败','Action failed.')),r.ok?'info':'error')
            void loadRescue();void refreshMainData()
          })
        }
        function handleRestoreMainBackup(bk){
          const install=bk.kind==='install'
          if(install&&(!bk.canRestore||!bk.planHash))return
          var confirmMsg=roleText('确定从备份「'+bk.name+'」恢复主界面配置文件（'+(bk.files||[]).join('、')+'）？恢复前会先为当前现场另存一份保护备份。','Restore main app files ('+(bk.files||[]).join(', ')+') from backup "'+bk.name+'"? Current files will be backed up first.')
          if(install)confirmMsg=roleText('整包回退：','Roll back installation: ')+bk.fromVersion+' → '+bk.toVersion+roleText('。同时恢复清单、两份锁文件与插件联接。下次冷启动生效，确定继续？','. Restore the manifest, both lockfiles and plugin link. Applies on cold start. Continue?')
          if(!window.confirm(confirmMsg))return
          setRescueBusy('backup:'+bk.id)
          void postJson('/main-rescue/restore-backup',{backupId:bk.id,...(install?{kind:'install',planHash:bk.planHash}:{})}).then(function(r){
            setRescueBusy('')
            store.toast(r.ok?(install?roleText('已回退，下次冷启动生效。','Rolled back. Applies on cold start.'):((r.data&&r.data.message)||roleText('已恢复主界面备份','Main app backup restored.'))):(r.error||roleText('恢复失败','Restore failed.')),r.ok?'info':'error')
            void loadRescue();void refreshMainData()
          })
        }
        function handleStartMainFromRescue(){
          setRescueBusy('start-main')
          void postJson('/main-rescue/start-main',{}).then(function(r){
            setRescueBusy('')
            store.toast(r.ok?((r.data&&r.data.message)||roleText('已尝试启动主界面','Attempted to start main app.')):(r.error||roleText('主界面启动失败，请查看下方崩溃日志','Main app failed to start. Check crash logs below.')),r.ok?'info':'error')
            void loadRescue();void refreshMainData()
          })
        }
        function refreshCurrent(){
          void refreshMainData()
          if(subTab==='rescue')void loadRescue()
          setQueueBusy(true);setQueueReload(n=>n+1)
        }
        function openDetails(spaceId){
          if(spaceId&&spaceId!=='main'&&typeof goHall==='function'){goHall('details',{selectedDetailId:spaceId});return true}
          return false
        }
        function openDiagnostic(item){
          const d=item&&item.diagnostic
          if(!d)return
          if(d.view==='modules'){setModuleId(d.spaceId||'main');setSubTab('modules')}
          else if(d.view==='runtime'){setRuntimeId(d.spaceId||'main');setSubTab('runtime')}
          else if(d.view==='rescue'){setSubTab('rescue');void loadRescue()}
          else if(d.view==='tools')setSubTab('tools')
          else if(d.view==='details'){
            if(openDetails(d.spaceId))return
            setSubTab('rescue');void loadRescue()
          }else if(d.view==='doctor'&&typeof goHall==='function')goHall('doctor')
        }
        async function togglePin(item){
          if(queueAction)return
          const action=item.pinned?'unpin':'pin'
          setQueueAction('pin:'+item.id)
          const r=await postJson('/monitor-queue',{action:action,id:item.id,spaceId:scope||''})
          setQueueAction('')
          if(r.ok&&r.data&&r.data.ok!==false){
            if(Array.isArray(r.data.queue)){setQueue(r.data);setQueueError('')}
            else setQueueReload(n=>n+1)
          }else store.toast((r.data&&r.data.error)||r.error||tr('置顶操作未完成，请刷新后重试。','Pin was not saved; refresh and try again.'),'error')
        }
        async function handleResolve(item,member,act){
          if(queueAction)return
          if(act.id==='open-details'){
            if(openDetails(member.spaceId))return
            store.toast(tr('请从空间详情核对此事项。','Review this item in Workspace Details.'),'info');return
          }
          if(act.id==='open-main-rescue'){setSubTab('rescue');void loadRescue();return}
          if(act.id==='open-tools'){setSubTab('tools');return}
          setQueueAction(item.id)
          const rawSpace=Object.hasOwn(member,'eventSpaceId')?(member.eventSpaceId||null):(member.spaceId==='main'?null:(member.spaceId||null))
          const r=await postJson('/events/resolve',{eventId:member.eventId,actionId:act.id,actionLabel:act.label||act.id,eventMeta:{spaceId:rawSpace,spaceName:member.spaceName||null,category:member.category||'general',severity:member.severity||'info',title:member.title||member.eventId},spaceId:rawSpace,payload:member.payload||{}})
          setQueueAction('')
          if(r.ok){
            store.toast((r.data&&r.data.message)||tr('已处理。','Done.'),'info')
            void refreshMainData();setQueueReload(n=>n+1)
            if(subTab==='rescue')void loadRescue()
          }else store.toast((r.data&&r.data.error)||r.error||tr('执行失败。','Action failed.'),'error')
        }
        function formatHistoryTime(iso){if(!iso)return '';try{return new Date(iso).toLocaleString(roleText('zh-CN','en-US'),{hour12:false})}catch(_e){return String(iso)}}

        function renderRescuePanel(){
          if(rescueLoading&&!rescue)return h('div',{className:'dshws-panel',style:{textAlign:'center',padding:32,color:'var(--dsw-alias-label-secondary,#9ca3af)'}},roleText('正在扫描主界面状态、崩溃日志与配置备份…','Scanning main app status, crash logs and backups…'))
          var r=rescue||{mainStatus:{},mainFailure:null,profileHealth:{ok:true,issues:[]},plugins:[],logs:[],backups:[],canStartMain:false}
          var health=r.profileHealth||{ok:true,issues:[]}
          var thirdParty=(r.plugins||[]).filter(function(p){return !p.official})
          var officialCount=(r.plugins||[]).filter(function(p){return p.official}).length
          return h('div',{style:{display:'flex',flexDirection:'column',gap:14}},
            h('div',{className:'dshws-next-section dshws-next-stack'},
              h('div',{style:{display:'flex',alignItems:'center',justifyContent:'space-between',gap:10,flexWrap:'wrap'}},
                h('div',{style:{display:'flex',alignItems:'center',gap:8,flexWrap:'wrap'}},h('strong',{style:{fontSize:14}},roleText('主界面状态与档案健康','Main App Status & Profile Health')),h('span',{className:'dshws-badge '+(r.mainStatus&&r.mainStatus.state==='running'?'dshws-tag-main':(r.mainFailure?'dshws-badge-danger':''))},roleText('运行状态：','State: ')+((r.mainStatus&&r.mainStatus.state)||'unknown')),h('span',{className:'dshws-badge '+(health.ok?'dshws-tag-official':'dshws-badge-danger')},health.ok?roleText('主端档案完好','Profile OK'):roleText('主端档案异常','Profile Damaged'))),
                h('div',{style:{display:'flex',gap:8,flexWrap:'wrap'}},r.canStartMain&&h('button',{type:'button',className:'dshws-btn dshws-btn-sm dshws-btn-primary',disabled:rescueBusy==='start-main',onClick:handleStartMainFromRescue},rescueBusy==='start-main'?roleText('启动中…','Starting…'):roleText('尝试启动主界面','Try starting main app')),h('button',{type:'button',className:'dshws-btn dshws-btn-sm',disabled:rescueLoading,onClick:function(){void loadRescue()}},t('refresh')))),
              h('div',{style:{fontSize:12.5,color:'var(--dsw-alias-label-secondary,#9ca3af)',lineHeight:1.6}},roleText('本面板直接读取本机档案与日志，不依赖 AI 模型。主界面故障期间各工作空间可继续使用；所有修改前都会自动拍保护快照。','This panel works directly on local files and logs without requiring any AI model. Workspaces remain usable while the main app is down; every change creates a backup first.')),
              !health.ok&&h('div',{style:{display:'flex',flexDirection:'column',gap:6,padding:10,borderRadius:8,border:'1px solid rgba(239,68,68,0.45)',background:'rgba(239,68,68,0.08)'}},(health.issues||[]).map(function(iss,idx){return h('div',{key:idx,style:{fontSize:12.5,color:'#fca5a5'}},'• ['+iss.file+'] '+iss.message)})),
              r.mainFailure&&h('div',{style:{display:'flex',flexDirection:'column',gap:6,padding:10,borderRadius:8,border:'1px solid rgba(239,68,68,0.45)',background:'rgba(239,68,68,0.08)'}},
                h('div',{style:{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,flexWrap:'wrap'}},h('strong',{style:{fontSize:13,color:'#fca5a5'}},roleText('最近主界面报错 [','Last main app error [')+(r.mainFailure.code||'MAIN_START')+']'),h('span',{style:{fontSize:11.5,color:'var(--dsw-alias-label-tertiary,#6b7280)'}},formatHistoryTime(r.mainFailure.at))),
                h('div',{style:{fontSize:12.5,wordBreak:'break-word'}},r.mainFailure.summary||''),
                r.mainFailure.detail&&r.mainFailure.detail!==r.mainFailure.summary&&h('div',null,h('button',{type:'button',className:'dshws-btn dshws-btn-sm',onClick:function(){setShowFailDetail(!showFailDetail)}},showFailDetail?roleText('收起诊断详情','Hide detail'):roleText('展开诊断详情','Show detail')),showFailDetail&&h('pre',{style:{marginTop:8,padding:10,borderRadius:6,background:'rgba(0,0,0,0.35)',fontSize:11.5,whiteSpace:'pre-wrap',wordBreak:'break-word',maxHeight:280,overflow:'auto'}},r.mainFailure.detail)))),
            h('div',{className:'dshws-next-section dshws-next-stack'},
              h('div',{style:{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,flexWrap:'wrap'}},h('strong',{style:{fontSize:14}},roleText('主界面第三方插件（逐项停用 / 启用）','Main App Third-Party Plugins')),h('span',{className:'dshws-badge'},roleText('第三方 '+thirdParty.length+' 项 · 官方核心 '+officialCount+' 项受保护',thirdParty.length+' third-party · '+officialCount+' official protected'))),
              thirdParty.length===0?h('div',{style:{fontSize:12.5,color:'var(--dsw-alias-label-secondary,#9ca3af)'}},roleText('未发现第三方插件或主界面 package.json 尚未恢复。','No third-party plugins found or package.json is unreadable.')):h('div',{style:{display:'flex',flexDirection:'column',gap:8}},thirdParty.map(function(plug){var busyKey='plugin:'+plug.name;return h('div',{key:plug.name,className:'dshws-next-row',style:{display:'flex',alignItems:'center',justifyContent:'space-between',gap:10,flexWrap:'wrap'}},h('div',{style:{display:'flex',alignItems:'center',gap:8,flexWrap:'wrap',minWidth:0}},h('span',{className:'dshws-badge '+(plug.enabled?'dshws-tag-main':'dshws-badge-warn')},plug.enabled?roleText('已启用','Enabled'):roleText('已停用','Disabled')),h('strong',{style:{fontSize:13}},plug.name),plug.spec&&h('span',{style:{fontSize:11.5,color:'var(--dsw-alias-label-tertiary,#6b7280)',wordBreak:'break-all'}},plug.spec)),h('button',{type:'button',className:'dshws-btn dshws-btn-sm '+(plug.enabled?'dshws-btn-danger':'dshws-btn-primary'),disabled:rescueBusy===busyKey,onClick:function(){handleToggleMainPlugin(plug)}},plug.enabled?roleText('停用此插件','Disable'):roleText('重新启用','Enable')))}))),
            h('div',{className:'dshws-next-section dshws-next-stack'},
              h('div',{style:{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,flexWrap:'wrap'}},h('strong',{style:{fontSize:14}},roleText('主界面配置与锁文件备份回滚','Main Profile & Lockfile Backups')),h('span',{className:'dshws-badge'},(r.backups||[]).length+roleText(' 份备份',' backups'))),
              (!r.backups||r.backups.length===0)?h('div',{style:{fontSize:12.5,color:'var(--dsw-alias-label-secondary,#9ca3af)'}},roleText('暂未发现可恢复的自动备份。','No restorable backups found yet.')):h('div',{style:{display:'flex',flexDirection:'column',gap:8}},r.backups.map(function(bk){const install=bk.kind==='install',blocked=install&&(!bk.canRestore||!['failed','stopped'].includes(r.mainStatus?.state));return h('div',{key:bk.id,className:'dshws-next-row',style:{display:'flex',alignItems:'center',justifyContent:'space-between',gap:10,flexWrap:'wrap'}},h('div',{style:{display:'flex',flexDirection:'column',gap:3,minWidth:0}},h('div',{style:{display:'flex',alignItems:'center',gap:8,flexWrap:'wrap'}},h('strong',{style:{fontSize:13}},bk.name),install&&h('span',null,roleText('整包回退：','Installation: ')+(bk.fromVersion||'?')+' → '+(bk.toVersion||'?')),blocked&&h('span',null,bk.blockedReason||roleText('请在独立大厅停止主界面后重试。','Stop Main from the standalone Hall first.')),h('span',{className:'dshws-badge'},(bk.files||[]).join(' + '))),h('div',{style:{fontSize:11.5,color:'var(--dsw-alias-label-tertiary,#6b7280)'}},(bk.reason||'')+(bk.at?' · '+formatHistoryTime(bk.at):''))),h('button',{type:'button',className:'dshws-btn dshws-btn-sm',disabled:!!rescueBusy||blocked,onClick:function(){handleRestoreMainBackup(bk)}},install?roleText('整包回退','Roll back installation'):roleText('恢复此备份','Restore')))}))),
            h('div',{className:'dshws-next-section dshws-next-stack'},
              h('div',{style:{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,flexWrap:'wrap'}},h('strong',{style:{fontSize:14}},roleText('崩溃日志与插件操作记录（已脱敏）','Crash & Plugin Operation Logs (Redacted)')),h('span',{className:'dshws-badge'},(r.logs||[]).length+roleText(' 份',''))),
              (!r.logs||r.logs.length===0)?h('div',{style:{fontSize:12.5,color:'var(--dsw-alias-label-secondary,#9ca3af)'}},roleText('未发现近期桌面崩溃报告或插件操作日志。','No recent desktop crash reports or plugin operation logs found.')):h('div',{style:{display:'flex',flexDirection:'column',gap:8}},r.logs.map(function(lg){var expanded=openLogId===lg.id;return h('div',{key:lg.id,className:'dshws-next-row',style:{display:'flex',flexDirection:'column',gap:6}},h('div',{style:{display:'flex',alignItems:'center',justifyContent:'space-between',gap:8,flexWrap:'wrap'}},h('div',{style:{display:'flex',alignItems:'center',gap:8,flexWrap:'wrap'}},h('span',{className:'dshws-badge '+(lg.source==='plugin-manager'?'dshws-badge-warn':'dshws-tag-official')},lg.source==='plugin-manager'?'pnpm':roleText('桌面日志','Desktop')),h('strong',{style:{fontSize:12.5}},lg.name),h('span',{style:{fontSize:11.5,color:'var(--dsw-alias-label-tertiary,#6b7280)'}},formatHistoryTime(lg.at))),h('button',{type:'button',className:'dshws-btn dshws-btn-sm',onClick:function(){setOpenLogId(expanded?'':lg.id)}},expanded?roleText('收起','Hide'):roleText('查看日志','View log'))),expanded&&h('pre',{style:{margin:0,padding:10,borderRadius:6,background:'rgba(0,0,0,0.35)',fontSize:11.5,whiteSpace:'pre-wrap',wordBreak:'break-word',maxHeight:320,overflow:'auto'}},lg.content||roleText('（日志为空）','(Empty log)')))})))
          )
        }

        function renderDiagButton(item){
          if(!item.diagnostic)return null
          const isModule=item.sourceCategory==='module-health'
          const label=item.diagnostic.view==='modules'?tr('查看模块健康','View module health'):
            item.diagnostic.view==='runtime'?tr('查看运行监测','View runtime'):
            item.diagnostic.view==='rescue'?tr('打开主界面救援','Open Main App Rescue'):
            item.diagnostic.view==='tools'?tr('查看工具诊断','View tool diagnostics'):
            tr('查看诊断入口','Open diagnostics')
          const attrs={type:'button',className:'dshws-btn dshws-btn-sm mon-diagnostic','data-monitor-diagnostic':item.id,onClick:function(){openDiagnostic(item)}}
          if(isModule)attrs['data-module-open']=item.targetId||item.affected?.[0]?.id||'main'
          return h('button',attrs,label)
        }
        function renderMemberActions(item,member){
          const actions=Array.isArray(member.actions)?member.actions:[]
          if(!actions.length)return null
          return h('div',{className:'mon-actions'},actions.map(function(act){
            const cls='dshws-btn dshws-btn-sm'+(act.style==='primary'?' dshws-btn-primary':act.style==='danger'?' dshws-btn-danger':'')
            return h('button',{key:act.id,type:'button',className:cls,disabled:!!queueAction,'data-monitor-action':act.id,onClick:function(){void handleResolve(item,member,act)}},monitorActionLabel(act,tr))
          }))
        }
        function renderIncident(item){
          const kind=MONITOR_KIND_LABELS[item.kind]||MONITOR_KIND_LABELS.fault
          const affected=Array.isArray(item.affected)?item.affected:[]
          const title=monitorItemTitle(item,tr,lang)
          const detail=monitorItemDetail(item,tr,lang)
          const impact=monitorItemImpact(item,tr,lang)
          const cause=item.cause&&MONITOR_CAUSES[item.cause]?MONITOR_CAUSES[item.cause]:null
          const pinnedBusy=queueAction==='pin:'+item.id
          const members=Array.isArray(item.members)?item.members:[]
          return h('article',{key:item.id,className:'mon-card'+(item.pinned?' is-pinned':''),'data-monitor-item':item.id,'data-kind':item.kind,'data-domain':item.domain},
            h('div',{className:'mon-card-head'},
              h('div',{className:'mon-badges'},
                h('span',{className:'mon-badge '+kind.cls},tr(kind.zh,kind.en)),
                h('span',{className:'mon-badge mon-domain-tag'},tr((MONITOR_DOMAIN_LIST.find(d=>d.id===item.domain)||{}).zh||item.domain,(MONITOR_DOMAIN_LIST.find(d=>d.id===item.domain)||{}).en||item.domain)),
                item.blocking&&h('span',{className:'mon-badge mon-badge-blocking'},tr('阻塞','Blocking')),
                item.pinned&&h('span',{className:'mon-badge mon-badge-pin'},tr('已置顶','Pinned'))),
              h('button',{type:'button',className:'dshws-btn dshws-btn-sm mon-pin','data-monitor-pin':item.id,'aria-pressed':item.pinned===true,disabled:!!queueAction,onClick:function(){void togglePin(item)}},pinnedBusy?tr('保存中…','Saving…'):(item.pinned?tr('取消置顶','Unpin'):tr('置顶','Pin')))),
            h('h3',{className:'mon-card-title'},title),
            affected.length>0&&h('div',{className:'mon-affected'},h('span',{className:'mon-label'},tr('影响实例','Affected instances')),affected.map(function(a){return h('span',{key:a.id,className:'mon-instance-pill'},a.id==='main'?tr('主界面','Main'):(a.name||a.id))})),
            detail&&h('p',{className:'mon-detail'},detail),
            impact&&h('div',{className:'mon-impact'},h('strong',null,tr('影响：','Impact: ')),impact),
            (item.kind==='fault'||cause)&&h('div',{className:'mon-cause'+(cause?'':' is-unknown')},h('strong',null,tr('原因：','Cause: ')),cause?tr(cause[0],cause[1]):tr('原因未确认；请查看现象、影响与诊断入口。','Cause not confirmed. Review the symptom, impact and diagnostics.')),
            h('div',{className:'mon-card-foot'},(item.diagnostic||members.length===1)&&h('div',{className:'mon-diagnostics'},renderDiagButton(item),h('span',{className:'mon-muted mon-time'},tr('首次出现：','First seen: ')+formatHistoryTime(item.firstSeen))),
              members.length>1?h('div',{className:'mon-members'},members.map(function(member){return h('div',{key:member.storageKey||member.eventId,className:'mon-member'},h('div',{className:'mon-member-head'},h('strong',null,feedback(member.spaceName||member.spaceId||tr('受影响实例','Affected instance'))),member.title&&member.title!==title&&h('span',{className:'mon-muted'},feedback(member.title))),renderMemberActions(item,member))})):members.length===1&&renderMemberActions(item,members[0])))
        }

        function renderOverview(){
          const domains=MONITOR_DOMAIN_LIST
          const kindCounts=effective.counts||counts
          return h('section',{className:'mon-center mon-overview','data-monitor-view':'overview'},
            scope&&h('div',{className:'mon-scope','data-monitor-scope':scope},h('span',null,tr('当前只显示影响实例：','Showing incidents affecting: ')+scopeName),h('button',{type:'button',className:'dshws-btn dshws-btn-sm',onClick:function(){setScope('');store.set({monitorSpaceId:null})}},tr('查看全部实例','Show all instances'))),
            queueError&&!queue&&h('div',{className:'mon-muted','role':'status'},tr('实时队列读取失败，先显示最近一次事件扫描；审批动作仍会重新核对。','Live queue unavailable; showing the latest event scan. Actions are still revalidated.')),
            h('div',{className:'mon-domains','role':'group','aria-label':tr('按领域筛选待处理事项','Filter pending items by domain')},
              domains.map(function(def){
                const row=domainMap.get(def.id)||{total:0,fault:0,approval:0,conflict:0,blocking:0}
                const active=domain===def.id
                return h('button',{key:def.id,type:'button',className:'mon-domain'+(active?' is-active':''),'data-monitor-domain':def.id,'aria-pressed':active,onClick:function(){chooseDomain(active?'':def.id)}},
                  h('span',{className:'mon-domain-name'},tr(def.zh,def.en)),
                  h('span',{className:'mon-domain-total'},String(row.total||0)),
                  h('span',{className:'mon-domain-sub'},tr('阻塞 ','Blocking ')+(row.blocking||0)+' · '+tr('故障 ','Faults ')+(row.fault||0)+' · '+tr('审批/冲突 ','Review ')+((row.approval||0)+(row.conflict||0))))
              })),
            h('div',{className:'mon-toolbar mon-queue-toolbar'},
              h('div',{className:'mon-chips',role:'group','aria-label':tr('筛选事项类型','Filter incident type')},
                [['all',tr('全部','All'),counts.total],['fault',tr('故障','Faults'),kindCounts.fault||0],['approval',tr('管理审批','Approvals'),kindCounts.approval||0],['conflict',tr('配置冲突','Conflicts'),kindCounts.conflict||0]].map(function(row){
                  return h('button',{key:row[0],type:'button',className:'mon-chip'+(kindFilter===row[0]?' is-active':''),'aria-pressed':kindFilter===row[0],'data-monitor-kind':row[0],onClick:function(){chooseKind(row[0])}},row[1]+' '+row[2])
                }),
                h('button',{type:'button',className:'mon-chip'+(blockingOnly?' is-active':''),'aria-pressed':blockingOnly,'data-monitor-blocking':'',onClick:toggleBlockingOnly},tr('仅看阻塞','Blocking only')+' '+(counts.blocking||0)),
                domain&&h('button',{type:'button',className:'mon-chip is-active',onClick:function(){chooseDomain('')}},tr('领域：','Domain: ')+tr((domains.find(d=>d.id===domain)||{}).zh||domain,(domains.find(d=>d.id===domain)||{}).en||domain)+' ×')),
              h('button',{type:'button',className:'dshws-btn dshws-btn-sm',disabled:queueBusy,onClick:refreshCurrent,'data-monitor-refresh':true},queueBusy?tr('刷新中…','Refreshing…'):t('refresh'))),
            h('div',{className:'mon-section-title'},h('h3',null,tr('统一待处理队列','Unified pending queue')),h('span',{className:'mon-muted'},tr('置顶优先，其余按首次出现时间倒序；重复心跳不改变位置。','Pinned first, then by first-seen time. Repeated heartbeats do not move an item.'))),
            visibleQueue.length===0?h('div',{className:'mon-empty'},
              h('strong',null,tr('当前没有符合条件的待处理事项','Nothing pending for these filters')),
              h('p',null,tr('管理审批、配置冲突和故障会在这里统一呈现；普通对话的等待提示不计入。筛选口径变化时可清除领域或阻塞筛选。','Management approvals, configuration conflicts and faults appear here together. Ordinary chat waiting indicators are not counted. Clear a domain or blocking filter to widen the view.'))):h('div',{className:'mon-queue'},visibleQueue.map(renderIncident)),
            h('div',{className:'mon-doctor-link'},h('span',{className:'mon-muted'},tr('体检医生已纳入监测中心，空间详情仍可直接发起体检。','The doctor is part of Monitoring Center; individual workspaces can still start a checkup from Workspace Details.')),h('button',{type:'button',className:'dshws-btn dshws-btn-sm','data-monitor-doctor':true,onClick:function(){if(typeof goHall==='function')goHall('doctor')}},tr('打开体检医生','Open doctor'))))
        }

        function renderTools(){
          const data=effective.tools||{items:[],counts:{}}, items=Array.isArray(data.items)?data.items:[], tc=data.counts||{}, targets=Array.isArray(data.targets)?data.targets:[]
          return h('section',{className:'mon-center mon-tools','data-monitor-tools':true},
            h('div',{className:'dshws-next-section dshws-next-stack'},
              h('div',{className:'mon-panel-head'},h('div',null,h('h3',null,tr('工具可用性诊断','Tool availability diagnostics')),h('p',{className:'mon-muted'},tr('工具不可用的原因在这里统一查。只读取已经运行实例的实时工具目录，不启动或唤醒目标，不读取历史或会话正文，只返回固定的脱敏原因。主动关闭、正常限制与连接故障分开：限制不显示为故障，也不计入待处理故障数。','Unavailable tool reasons are checked here. Only the live tool catalog of already-running instances is read: no target is started or woken, no history or message body is read, and only fixed redacted reasons are returned. Intentional off, normal restriction and connection faults are separated; restrictions are not faults and never enter the pending fault count.'))),h('button',{type:'button',className:'dshws-btn dshws-btn-sm',onClick:function(){if(typeof goHall==='function')goHall('doctor')}},tr('运行体检医生','Run doctor'))),
              h('div',{className:'mon-chips'},h('span',{className:'mon-badge mon-badge-ok'},tr('可用 ','Available ')+(tc.available||0)),h('span',{className:'mon-badge'},tr('主动关闭/正常限制 ','Off or restricted ')+(tc.restricted||0)),h('span',{className:'mon-badge mon-badge-danger'},tr('连接或加载故障 ','Connection/load faults ')+(tc.faults||0)),h('span',{className:'mon-badge'},tr('未核实 ','Not verified ')+(tc.unknown||0))),
              targets.length>0&&h('div',{className:'mon-chips','data-tool-targets':true,role:'status'},targets.map(function(target){
                const label=target.id==='main'?tr('主界面','Main'):target.name||target.id
                const stateLabel=target.queried?tr('已查询','Queried'):tr('未查询','Not queried')
                const reason=target.reasonCode?(lang==='en'?(target.reasonEn||target.reason||target.reasonCode):(target.reason||target.reasonCode)):''
                const cls=target.queried?'mon-badge-ok':target.reasonCode==='target-not-running'?'':'mon-badge-warn'
                return h('div',{key:target.id,className:'mon-tool-target','data-tool-target':target.id,'data-tool-queried':target.queried===true,style:{display:'inline-flex',flexWrap:'wrap',alignItems:'center',gap:'4px 8px',maxWidth:'100%',padding:'6px 9px',border:'1px solid var(--hall-line, rgba(148,163,184,.22))',borderRadius:'8px',background:'var(--hall-control, var(--dsw-alias-bg-layer-2,#1c202c))'}},h('strong',null,label),h('span',{className:'mon-badge '+cls},stateLabel),reason&&h('span',{className:'mon-muted'},reason))
              })),
              items.length===0?h('div',{className:'mon-empty-soft'},targets.length?tr('没有可显示的工具可用性事实。只查询已运行实例；未运行目标未被唤醒。','No tool availability facts to show. Only running instances are queried; stopped targets are not woken.'):tr('当前没有可读的工具可用性事实。可打开体检医生查看会话工具缺口；工具列表中的诊断入口会带实例范围回到这里。','No tool availability facts are available yet. Open the doctor to inspect tool gaps; the tool-list diagnostics entry returns here with the affected instance.')):h('div',{className:'mon-tool-list'},items.map(function(item){
                const cls=item.fault?'mon-badge-danger':item.intentional?'':'mon-badge-ok'
                const stateLabel=item.available?tr('可用','Available'):item.fault?tr('故障','Fault'):item.intentional?tr('主动关闭/正常限制','Off or restricted'):tr('未核实','Not verified')
                return h('div',{key:item.id,className:'mon-tool-row','data-monitor-tool':item.id,'data-tool-fault':item.fault===true},h('div',{className:'mon-tool-main'},h('strong',null,item.name),h('span',{className:'mon-muted'},tr('实例：','Instance: ')+(item.instanceId==='main'?tr('主界面','Main'):item.instanceName||item.instanceId)),item.group&&h('span',{className:'mon-muted mon-tool-group'},item.group)),h('span',{className:'mon-badge '+cls},stateLabel),item.reason&&h('div',{className:'mon-history-msg'},lang==='en'?(item.reasonEn||item.reason):item.reason))
              }))))
        }

        const topHistoryCount=operations.length
        return h('div',{className:'dshws-hall dshws-next dshws-approval mon-center-root'},
          h('div',{className:'dshws-next-head'},
            h('div',{style:{display:'flex',alignItems:'center',gap:10,flexWrap:'wrap'}},
              h('button',{type:'button',className:'dshws-btn',onClick:props.onBack},t('backHall')),
              h('h2',{style:{margin:0,fontSize:18}},roleText('监测中心','Monitoring Center')),
              h('span',{className:'dshws-badge '+(hasMainAlert||(counts.fault||0)>0?'dshws-badge-danger':(counts.total>0?'dshws-badge-warn':''))},counts.total+roleText(' 条待处理',' pending')),
              h('span',{className:'dshws-badge'},roleText('历史 '+topHistoryCount+' 条','History: '+topHistoryCount))),
            h('div',{style:{display:'flex',gap:8,flexWrap:'wrap'}},
              subTab==='overview'&&h('button',{type:'button',className:'dshws-btn dshws-btn-sm',onClick:function(){void postJson('/events/reset-dismissed',{}).then(function(r){if(!r.ok)return store.toast(r.error,'error');store.toast(roleText('已重置忽略记录并重新扫描','Dismissals reset and items rescanned.'));void refreshMainData();setQueueReload(n=>n+1)})}},roleText('重新扫描全部忽略项','Rescan dismissed items')),
              subTab==='history'&&history.length>0&&h('button',{type:'button',className:'dshws-btn dshws-btn-sm dshws-btn-danger',onClick:function(){if(!window.confirm(roleText('清空全部监测操作历史？资源更新记录与已验证恢复记录不会删除。','Clear all operation history? Resource updates and verified recovery records are not deleted.')))return;void postJson('/events/history/clear',{}).then(function(r){if(!r.ok)return store.toast(r.error,'error');store.toast(roleText('已清空操作历史记录','Operation history cleared.'));void refreshMainData();setQueueReload(n=>n+1)})}},roleText('清空历史记录','Clear history')),
              subTab!=='overview'&&subTab!=='history'&&h('button',{type:'button',className:'dshws-btn dshws-btn-sm',onClick:refreshCurrent},t('refresh')))),
          h('div',{className:'mon-tabs',role:'tablist','aria-label':roleText('监测视图','Monitoring views')},
            h('button',{type:'button','data-monitor-tab':'overview','aria-pressed':subTab==='overview',className:'dshws-btn dshws-btn-sm '+(subTab==='overview'?'dshws-btn-primary':''),onClick:function(){setSubTab('overview');setQueueReload(n=>n+1)}},roleText('待处理事件 (','Pending events (')+counts.total+')'),
            h('button',{type:'button','data-monitor-tab':'runtime','aria-pressed':subTab==='runtime',className:'dshws-btn dshws-btn-sm '+(subTab==='runtime'?'dshws-btn-primary':''),onClick:function(){setRuntimeId('main');setSubTab('runtime')}},roleText('运行监测','Runtime')),
            h('button',{type:'button','data-monitor-tab':'modules','aria-pressed':subTab==='modules',className:'dshws-btn dshws-btn-sm '+(subTab==='modules'?'dshws-btn-primary':''),onClick:function(){setSubTab('modules')}},roleText('模块健康','Module health')),
            h('button',{type:'button','data-monitor-tab':'rescue','aria-pressed':subTab==='rescue',className:'dshws-btn dshws-btn-sm '+(subTab==='rescue'?'dshws-btn-primary':(hasMainAlert?'dshws-btn-danger':'')) ,onClick:function(){setSubTab('rescue')}},roleText('主界面救援','Main App Rescue')+(hasMainAlert?roleText(' · 异常',' · Alert'):'')),
            h('button',{type:'button','data-monitor-tab':'dependencies','aria-pressed':subTab==='dependencies',className:'dshws-btn dshws-btn-sm '+(subTab==='dependencies'?'dshws-btn-primary':''),onClick:function(){setSubTab('dependencies')}},roleText('插件依赖','Dependencies')),
            h('button',{type:'button','data-monitor-tab':'tools','aria-pressed':subTab==='tools',className:'dshws-btn dshws-btn-sm '+(subTab==='tools'?'dshws-btn-primary':''),onClick:function(){setSubTab('tools')}},roleText('工具诊断','Tools')),
            h('button',{type:'button','data-monitor-tab':'history','aria-pressed':subTab==='history',className:'dshws-btn dshws-btn-sm '+(subTab==='history'?'dshws-btn-primary':''),onClick:function(){setSubTab('history');setQueueReload(n=>n+1)}},roleText('过往历史记录 (','History (')+topHistoryCount+')')),
          subTab==='overview'?renderOverview():subTab==='runtime'?h(RuntimeMonitor,{key:runtimeId,initialId:runtimeId}):subTab==='modules'?h(ModuleHealth,{key:moduleId,id:moduleId,select:setModuleId}):subTab==='dependencies'?h(DependencyHealth):subTab==='rescue'?renderRescuePanel():subTab==='tools'?renderTools():h(MonitorHistoryView,{operations:operations,outcomes:outcomes,onChanged:function(){void refreshMainData();setQueueReload(n=>n+1)}}))
      }

      // ── 组件 4.7：大厅第 7 卡「跨空间团队看板」（活跃委托角色 + 跨空间任务板 + 全局与单空间策略设置，Q11/Q12） ──
      function TeamBoardView(props) {
        var st = useWsStore()
        var _tab = React.useState('board') // 'board' | 'global' | 'per-space'
        var tab = _tab[0], setTab = _tab[1]
        var _loading = React.useState(false)
        var loading = _loading[0], setLoading = _loading[1]
        var _board = React.useState({ aliases: [], tasks: [], settings: { global: {}, perSpace: {} }, effectiveBySpace: {} })
        var board = _board[0], setBoard = _board[1]
        var _newSubj = React.useState('')
        var newSubj = _newSubj[0], setNewSubj = _newSubj[1]
        var _newDesc = React.useState('')
        var newDesc = _newDesc[0], setNewDesc = _newDesc[1]
        var _newSpaceId = React.useState('')
        var newSpaceId = _newSpaceId[0], setNewSpaceId = _newSpaceId[1]
        var _newAlias = React.useState('')
        var newAlias = _newAlias[0], setNewAlias = _newAlias[1]
        var _globalDraft = React.useState(null)
        var globalDraft = _globalDraft[0], setGlobalDraft = _globalDraft[1]
        var _selSpaceId = React.useState('')
        var selSpaceId = _selSpaceId[0], setSelSpaceId = _selSpaceId[1]
        var _spaceDraft = React.useState({ mode: 'inherit' })
        var spaceDraft = _spaceDraft[0], setSpaceDraft = _spaceDraft[1]
        var _busy = React.useState(false)
        var busy = _busy[0], setBusy = _busy[1]

        var activeSpaces = (st.spaces || []).filter(function (s) { return s && !s.archived })

        function loadBoard() {
          setLoading(true)
          return requestJson('/team-board').then(function (r) {
            setLoading(false)
            if (r.ok && r.data) {
              setBoard(r.data)
              var g = (r.data.settings && r.data.settings.global) || {}
              setGlobalDraft(Object.assign({
                injectRoutingCard: true,
                sessionReusePolicy: 'tri-mode',
                workspaceRoutingPolicy: 'five-tier',
                sandboxBoundaryPolicy: 'auto-inside-decide-outside',
                newSessionModelPolicy: 'whitelist-session-only',
                inputRequiredPolicy: 'tiered',
                autoStartSleepingOnWrite: true,
                defaultWaitSeconds: 180,
              }, g))
              var pickId = selSpaceId || (activeSpaces[0] && activeSpaces[0].id) || ''
              if (pickId) {
                setSelSpaceId(pickId)
                var ov = (r.data.settings && r.data.settings.perSpace && r.data.settings.perSpace[pickId]) || { mode: 'inherit' }
                setSpaceDraft(Object.assign({ mode: 'inherit' }, ov))
              }
            }
          })
        }

        React.useEffect(function () {
          void loadBoard()
        }, [])

        function onSelectSpaceForPolicy(sid) {
          setSelSpaceId(sid)
          var ov = (board.settings && board.settings.perSpace && board.settings.perSpace[sid]) || { mode: 'inherit' }
          setSpaceDraft(Object.assign({ mode: 'inherit' }, ov))
        }

        function createBoardTask() {
          if (!newSubj.trim()) return store.toast(roleText('请输入任务标题', 'Enter a task title.'), 'error')
          setBusy(true)
          postJson('/team-board/tasks/create', {
            subject: newSubj.trim(),
            description: newDesc.trim(),
            ownerSpaceId: newSpaceId || null,
            ownerAlias: newAlias.trim() || null,
          }).then(function (r) {
            setBusy(false)
            if (!r.ok) return store.toast(r.error || roleText('创建任务失败', 'Could not create the task.'), 'error')
            setNewSubj(''); setNewDesc(''); setNewAlias('')
            store.toast(roleText('已添加到跨空间共享任务板', 'Task added to the shared board.'))
            void loadBoard()
          })
        }

        function setTaskStatus(taskId, status) {
          postJson('/team-board/tasks/update', { id: taskId, patch: { status: status } }).then(function (r) {
            if (!r.ok) return store.toast(r.error || roleText('更新失败', 'Could not update the task.'), 'error')
            void loadBoard()
          })
        }

        function archiveDoneTasks() {
          postJson('/team-board/tasks/archive-completed', {}).then(function (r) {
            if (!r.ok) return store.toast(r.error || roleText('归档失败', 'Could not archive completed tasks.'), 'error')
            store.toast(roleText('已归档 ' + ((r.data && r.data.archivedCount) || 0) + ' 条已完成任务', 'Completed tasks archived: ' + ((r.data && r.data.archivedCount) || 0)))
            void loadBoard()
          })
        }

        function saveGlobalPolicy() {
          if (!globalDraft) return
          setBusy(true)
          postJson('/team-board/settings/global', { settings: globalDraft }).then(function (r) {
            setBusy(false)
            if (!r.ok) return store.toast(r.error || roleText('保存失败', 'Could not save the global policy.'), 'error')
            store.toast(roleText('已保存跨空间团队全局策略（所有「跟随全局」的空间立即可用）', 'Global team policy saved. All workspaces that inherit it now use the new settings.'))
            void loadBoard()
          })
        }

        function savePerSpacePolicy() {
          if (!selSpaceId) return
          setBusy(true)
          postJson('/team-board/settings/space', { spaceId: selSpaceId, override: spaceDraft }).then(function (r) {
            setBusy(false)
            if (!r.ok) return store.toast(r.error || roleText('保存失败', 'Could not save the workspace policy.'), 'error')
            store.toast(spaceDraft.mode === 'custom' ? roleText('已保存该空间的自定义团队策略', 'Custom team policy saved for this workspace.') : roleText('已切换该空间为跟随全局策略', 'This workspace now uses the global policy.'))
            void loadBoard()
          })
        }

        var aliases = Array.isArray(board.aliases) ? board.aliases : []
        var tasks = Array.isArray(board.tasks) ? board.tasks : []

        return h('div', { className: 'dshws-hall' },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16, flexWrap: 'wrap', gap: 10 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
              h('button', { type: 'button', className: 'dshws-btn', onClick: props.onBack }, t('backHall')),
              h('h2', { style: { margin: 0, fontSize: 18 } }, roleText('跨空间团队看板', 'Cross-workspace team board')),
              h('span', { className: 'dshws-badge' }, roleText('活跃角色 ', 'Active roles: ') + aliases.length),
              h('span', { className: 'dshws-badge' }, roleText('活跃任务 ', 'Active tasks: ') + tasks.length)
            ),
            h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm ' + (tab === 'board' ? 'dshws-btn-primary' : ''), onClick: function () { setTab('board') } }, roleText('角色与任务板', 'Roles and tasks')),
              roleButton(roleText('分工与评审','Team review'),()=>goHall('teams')),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm ' + (tab === 'global' ? 'dshws-btn-primary' : ''), onClick: function () { setTab('global') } }, roleText('全局团队策略', 'Global team policy')),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm ' + (tab === 'per-space' ? 'dshws-btn-primary' : ''), onClick: function () { setTab('per-space') } }, roleText('按空间策略覆写', 'Workspace overrides')),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', disabled: loading, onClick: loadBoard }, loading ? roleText('刷新中...', 'Refreshing…') : roleText('↻ 刷新', '↻ Refresh'))
            )
          ),

          tab === 'board' && h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } },
            st.teamTemplate && h('div',{className:'dshws-next dshws-next-stack'},
              h('div',{className:'dshws-next-head'},h('h2',null,st.teamTemplate.name),
                roleButton(roleText('按模板分工','Plan with template'),()=>goHall('teams'),false,true),
                roleButton(roleText('移除模板','Detach template'),()=>{setNewDesc('');store.set({teamTemplate:null})})),
              roleNote(roleText('进入分工与评审后点击「载入团队模板」，核对草案后再派发。','Select Load team template in Team review and verify the draft before sending.')),
              st.teamTemplate.members.map(m=>h('div',{className:'dshws-next-row',key:m.id},
                [m.id,st.spaces.find(s=>s.id===m.spaceId)?.name || m.spaceId,m.duty].filter(Boolean).join(' · '),
                roleButton(roleText('填入任务草稿','Fill task draft'),()=>{
                  setNewSpaceId(m.spaceId);setNewAlias('');setNewSubj((st.teamTemplate.name+' · '+(m.duty || m.id)).slice(0,120))
                  setNewDesc([m.duty,st.teamTemplate.handoff,st.teamTemplate.summary].filter(Boolean).join('\n'))
                })))),
            h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 10 } },
              h('strong', { style: { fontSize: 14 } }, roleText('活跃委托角色别名句柄（像智能体团队一样按角色名跨空间协作）', 'Active role aliases for cross-workspace delegation')),
              aliases.length === 0
                ? h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, roleText('暂无已绑定的角色别名。当主对话使用 workspaces_delegate(..., alias: "后端排查员") 派发任务后，将自动持久化显示在这里。', 'No role aliases yet. When the main session delegates a task using workspaces_delegate(..., alias: "Backend reviewer"), the alias is saved and shown here.'))
                : h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(280px,1fr))', gap: 10 } },
                    aliases.map(function (a) {
                      var dotCls = a.spaceRuntimeState === 'running' ? 'dshws-dot-running' : (a.spaceRuntimeState === 'keepalive' ? 'dshws-dot-keepalive' : 'dshws-dot-stopped')
                      return h('div', {
                        key: a.alias,
                        style: { padding: '10px 12px', borderRadius: 9, background: 'var(--dsw-alias-bg-base,#101217)', border: '1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.16))', display: 'flex', flexDirection: 'column', gap: 6 },
                      },
                        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 } },
                          h('strong', { style: { fontSize: 13.5 } }, '@' + a.alias),
                          h('span', { className: 'dshws-badge' }, h('span', { className: 'dshws-dot ' + dotCls }), a.spaceName)
                        ),
                        h('div', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                          roleText('会话: ', 'Session: ') + a.sessionId + (a.model ? (roleText(' · 模型: ', ' · Model: ') + a.model) : '') + roleText(' · 状态: ', ' · Status: ') + (a.status || 'idle')),
                        a.lastReplySnippet && h('div', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)', maxHeight: 42, overflow: 'hidden' } }, a.lastReplySnippet),
                        h('div', { style: { display: 'flex', gap: 6, justifyContent: 'flex-end', marginTop: 2 } },
                          h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', onClick: function () { void openSpaceTab(a.spaceId) } }, roleText('↗ 打开空间', '↗ Open workspace')),
                          h('button', {
                            type: 'button',
                            className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                            onClick: function () {
                              postJson('/team-board/aliases/remove', { alias: a.alias }).then(function () { void loadBoard() })
                            },
                          }, roleText('移除', 'Remove'))
                        )
                      )
                    })
                  )
            ),

            h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 12 } },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 } },
                h('strong', { style: { fontSize: 14 } }, roleText('共享跨空间任务板（持久化 team-board.json）', 'Shared task board (saved in team-board.json)')),
                h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: archiveDoneTasks }, roleText('归档已完成任务', 'Archive completed tasks'))
              ),
              h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                h('input', { className: 'dshws-input', style: { flex: '2 1 180px' }, placeholder: roleText('新任务标题（如：核查后端接口并发锁）', 'Task title (e.g. Check API concurrency locks)'), value: newSubj, onChange: function (e) { setNewSubj(e.target.value) } }),
                h('select', { className: 'dshws-select', style: { flex: '1 1 140px' }, value: newSpaceId, onChange: function (e) { setNewSpaceId(e.target.value) } },
                  h('option', { value: '' }, roleText('未指定归属空间', 'No workspace assigned')),
                  activeSpaces.map(function (s) { return h('option', { key: s.id, value: s.id }, s.name) })
                ),
                h('input', { className: 'dshws-input', style: { flex: '1 1 120px' }, placeholder: roleText('角色别名（可选）', 'Role alias (optional)'), value: newAlias, onChange: function (e) { setNewAlias(e.target.value) } }),
                h('button', { type: 'button', className: 'dshws-btn dshws-btn-primary', disabled: busy, onClick: createBoardTask }, roleText('＋ 添加任务', '＋ Add task'))
              ),
              st.teamTemplate && h('label',{className:'dshws-role-field'},roleText('任务说明（提交前核对交接内容）','Task details (review before submitting)'),
                h('textarea',{className:'dshws-textarea',rows:3,value:newDesc,onChange:e=>setNewDesc(e.target.value)})),
              tasks.length === 0
                ? h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, roleText('当前没有活跃跨空间任务。主对话调用 workspaces_team_tasks 或在上方添加即可协作追踪。', 'No active cross-workspace tasks. Add one above or call workspaces_team_tasks from the main session to track work together.'))
                : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                    tasks.map(function (tk) {
                      var stBadge = tk.status === 'completed' ? 'dshws-tag-main' : (tk.status === 'in_progress' ? 'dshws-tag-official' : (tk.status === 'blocked' ? 'dshws-badge-danger' : ''))
                      var stLabel = tk.status === 'completed' ? roleText('已完成', 'Completed') : (tk.status === 'in_progress' ? roleText('进行中', 'In progress') : (tk.status === 'blocked' ? roleText('阻塞中', 'Blocked') : roleText('待办', 'To do')))
                      return h('div', {
                        key: tk.id,
                        style: { padding: '10px 12px', borderRadius: 8, background: 'var(--dsw-alias-bg-base,#101217)', border: '1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.16))', display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' },
                      },
                        h('div', { style: { flex: 1, minWidth: 220 } },
                          h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 3 } },
                            h('span', { className: 'dshws-badge ' + stBadge }, stLabel),
                            tk.ready && h('span', { className: 'dshws-badge', style: { borderColor: 'rgba(34,197,94,0.45)', color: '#22c55e' } }, roleText('就绪', 'Ready')),
                            h('strong', { style: { fontSize: 13 } }, tk.subject),
                            tk.ownerSpaceName && h('span', { className: 'dshws-badge' }, tk.ownerSpaceName),
                            tk.ownerAlias && h('span', { className: 'dshws-badge dshws-badge-isolated' }, '@' + tk.ownerAlias)
                          ),
                          (tk.description || tk.resultSummary) && h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, tk.resultSummary || tk.description)
                        ),
                        h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                          tk.ownerSpaceId && h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { void openSpaceTab(tk.ownerSpaceId) } }, roleText('↗ 空间', '↗ Workspace')),
                          tk.status !== 'in_progress' && tk.status !== 'completed' && h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { setTaskStatus(tk.id, 'in_progress') } }, roleText('开始', 'Start')),
                          tk.status !== 'completed' && h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', onClick: function () { setTaskStatus(tk.id, 'completed') } }, roleText('✓ 完成', '✓ Complete'))
                        )
                      )
                    })
                  )
            )
          ),

          tab === 'global' && globalDraft && h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 820 } },
            h('div', null,
              h('strong', { style: { fontSize: 14.5 } }, roleText('全局跨空间团队编排策略（所有「跟随全局」的工作空间共享此默认配置）', 'Global team policy for all workspaces that inherit it')),
              h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)', marginTop: 4 } },
                roleText('此设置集中管理在团队看板中，不侵入创建工作空间流程；各项默认值已严格按团队编排对齐规范预设。', 'Manage these settings on the team board, not during workspace creation. The defaults follow the team coordination rules.'))
            ),
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13 } },
              h('input', { type: 'checkbox', checked: globalDraft.injectRoutingCard !== false, onChange: function (e) { setGlobalDraft(Object.assign({}, globalDraft, { injectRoutingCard: e.target.checked })) } }),
              h('span', null, h('strong', null, roleText('主界面常驻注入「跨空间团队路由速查卡」', 'Always include the cross-workspace routing guide in the main app')), roleText('（约 250 tok，固化 5 级路由与选模铁律）', ' (about 250 tokens covering five-tier routing and model selection)'))
            ),
            h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(280px,1fr))', gap: 12 } },
              h('div', null,
                h('label', { style: { display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 } }, roleText('对话复用策略（旧对话 / 分叉 / 新开）', 'Session reuse (resume, fork or start new)')),
                h('select', { className: 'dshws-select', value: globalDraft.sessionReusePolicy, onChange: function (e) { setGlobalDraft(Object.assign({}, globalDraft, { sessionReusePolicy: e.target.value })) } },
                  h('option', { value: 'tri-mode' }, roleText('三分法标准（推荐默认：同主题复用 / 分支 fork / 新任务或换模新开）', 'Standard (default): resume the same topic, fork a branch, start fresh for a new task or model')),
                  h('option', { value: 'conservative' }, roleText('保守复用（默认优先新开，明确续聊才复用）', 'Conservative: start fresh unless asked to resume')),
                  h('option', { value: 'aggressive' }, roleText('激进复用（同区有未归档对话优先续聊）', 'Aggressive: resume an unarchived session in the same folder if available'))
                )
              ),
              h('div', null,
                h('label', { style: { display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 } }, roleText('空间与工作区路由策略', 'Workspace and folder routing')),
                h('select', { className: 'dshws-select', value: globalDraft.workspaceRoutingPolicy, onChange: function (e) { setGlobalDraft(Object.assign({}, globalDraft, { workspaceRoutingPolicy: e.target.value })) } },
                  h('option', { value: 'five-tier' }, roleText('五级阶梯决策（推荐默认：目录归属 → 隔离边界 → 最小变动）', 'Five tiers (default): folder ownership → isolation boundaries → fewest changes')),
                  h('option', { value: 'prefer-extend' }, roleText('优先复用已有空间并扩展 extraDirs', 'Reuse a workspace and extend extraDirs when possible')),
                  h('option', { value: 'one-project-one-space' }, roleText('严格一项目一空间', 'One workspace per project'))
                )
              ),
              h('div', null,
                h('label', { style: { display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 } }, roleText('空间内沙箱边界联动策略', 'Workspace sandbox boundaries')),
                h('select', { className: 'dshws-select', value: globalDraft.sandboxBoundaryPolicy, onChange: function (e) { setGlobalDraft(Object.assign({}, globalDraft, { sandboxBoundaryPolicy: e.target.value })) } },
                  h('option', { value: 'auto-inside-decide-outside' }, roleText('沙箱内自动建区、沙箱外先决策（默认）', 'Auto-add folders inside the sandbox; decide first outside (default)')),
                  h('option', { value: 'auto-extend' }, roleText('超出沙箱自动追加 extraDir 并重载', 'Automatically add an extraDir and reload for outside paths')),
                  h('option', { value: 'strict-reject' }, roleText('严格静态边界（超出直接拒绝）', 'Reject all paths outside the sandbox'))
                )
              ),
              h('div', null,
                h('label', { style: { display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 } }, roleText('新建委托对话选模作用范围', 'Model selection for new delegated sessions')),
                h('select', { className: 'dshws-select', value: globalDraft.newSessionModelPolicy, onChange: function (e) { setGlobalDraft(Object.assign({}, globalDraft, { newSessionModelPolicy: e.target.value })) } },
                  h('option', { value: 'whitelist-session-only' }, roleText('仅作用于本次新对话、不改空间默认（默认）', 'Use only for the new session (default)')),
                  h('option', { value: 'whitelist-and-save-default' }, roleText('同时保存为空间全局默认模型', 'Also save as the workspace default model'))
                )
              ),
              h('div', null,
                h('label', { style: { display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 } }, roleText('子空间触发 input-required 授权策略', 'When a workspace requests input (input-required)')),
                h('select', { className: 'dshws-select', value: globalDraft.inputRequiredPolicy, onChange: function (e) { setGlobalDraft(Object.assign({}, globalDraft, { inputRequiredPolicy: e.target.value })) } },
                  h('option', { value: 'tiered' }, roleText('分级授权（普通提问有依据可代答；权限审批一律转用户 · 默认）', 'Tiered: answer routine questions with evidence; always ask the user for approval (default)')),
                  h('option', { value: 'always-escalate' }, roleText('全部人工拍板（任何提问与审批一律转用户）', 'Ask the user for every question and approval'))
                )
              ),
              h('div', null,
                h('label', { style: { display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 } }, roleText('同步委托默认等待秒数（5–600）', 'Default wait for synchronous delegation (5–600 seconds)')),
                h('input', { type: 'number', min: 5, max: 600, className: 'dshws-input', value: globalDraft.defaultWaitSeconds, onChange: function (e) { setGlobalDraft(Object.assign({}, globalDraft, { defaultWaitSeconds: Number(e.target.value) || 180 })) } })
              )
            ),
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13 } },
              h('input', { type: 'checkbox', checked: globalDraft.autoStartSleepingOnWrite !== false, onChange: function (e) { setGlobalDraft(Object.assign({}, globalDraft, { autoStartSleepingOnWrite: e.target.checked })) } }),
              h('span', null, roleText('写操作 / 委托任务遇休眠空间时默认自动按需拉起（只读查询保持离线直读）', 'Start sleeping workspaces for writes and delegated tasks. Read-only queries stay offline.'))
            ),
            h('div', { style: { display: 'flex', justifyContent: 'flex-end' } },
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-primary', disabled: busy, onClick: saveGlobalPolicy }, busy ? roleText('保存中...', 'Saving…') : roleText('保存全局团队策略', 'Save global team policy'))
            )
          ),

          tab === 'per-space' && h('div', { className: 'dshws-settings-grid' },
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
              activeSpaces.map(function (sp) {
                var isCustom = Boolean(board.settings && board.settings.perSpace && board.settings.perSpace[sp.id] && board.settings.perSpace[sp.id].mode === 'custom')
                return h('button', {
                  key: sp.id,
                  type: 'button',
                  className: 'dshws-nav-item',
                  'data-active': selSpaceId === sp.id ? 'true' : 'false',
                  onClick: function () { onSelectSpaceForPolicy(sp.id) },
                },
                  h('span', { style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, sp.name),
                  h('span', { className: 'dshws-badge ' + (isCustom ? 'dshws-badge-isolated' : ''), style: { fontSize: 10, padding: '1px 6px' } }, isCustom ? roleText('自定义', 'Custom') : roleText('跟随全局', 'Global'))
                )
              })
            ),
            !selSpaceId
              ? h('div', { className: 'dshws-panel' }, roleText('暂无可配置的工作空间', 'No workspaces to configure'))
              : h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 12 } },
                  h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 } },
                    h('strong', { style: { fontSize: 14 } }, roleText('单空间策略模式：', 'Policy for ') + ((activeSpaces.find(function (x) { return x.id === selSpaceId }) || {}).name || selSpaceId)),
                    h('select', {
                      className: 'dshws-select',
                      style: { width: 220 },
                      value: spaceDraft.mode === 'custom' ? 'custom' : 'inherit',
                      onChange: function (e) { setSpaceDraft(Object.assign({}, spaceDraft, { mode: e.target.value })) },
                    },
                      h('option', { value: 'inherit' }, roleText('跟随全局策略（默认）', 'Use global policy (default)')),
                      h('option', { value: 'custom' }, roleText('本空间自定义覆写', 'Custom overrides'))
                    )
                  ),
                  spaceDraft.mode !== 'custom'
                    ? h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)', lineHeight: 1.6 } },
                        roleText('当前空间完全继承「全局团队策略」中的全部规则；切换到「本空间自定义覆写」即可为该空间单独定制委托开关、首选模型、边界策略或授权规则。', 'This workspace inherits all rules from Global team policy. Choose “Custom overrides” to change delegation, the preferred model, sandbox boundaries or approvals for this workspace.'))
                    : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
                        h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13 } },
                          h('input', { type: 'checkbox', checked: spaceDraft.allowDelegation !== false, onChange: function (e) { setSpaceDraft(Object.assign({}, spaceDraft, { allowDelegation: e.target.checked })) } }),
                          h('span', null, roleText('允许主对话向该空间派发跨空间远程委托任务', 'Allow the main session to delegate tasks to this workspace'))
                        ),
                        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(240px,1fr))', gap: 10 } },
                          h('div', null,
                            h('label', { style: { display: 'block', fontSize: 12, marginBottom: 4 } }, roleText('对话复用策略（留空跟随全局）', 'Session reuse (leave blank to inherit)')),
                            h('select', { className: 'dshws-select', value: spaceDraft.sessionReusePolicy || '', onChange: function (e) { setSpaceDraft(Object.assign({}, spaceDraft, { sessionReusePolicy: e.target.value || undefined })) } },
                              h('option', { value: '' }, roleText('跟随全局', 'Use global policy')),
                              h('option', { value: 'tri-mode' }, roleText('三分法标准', 'Standard: resume, fork or start new')),
                              h('option', { value: 'conservative' }, roleText('保守优先新开', 'Conservative: prefer new sessions')),
                              h('option', { value: 'aggressive' }, roleText('激进优先复用', 'Aggressive: prefer reuse'))
                            )
                          ),
                          h('div', null,
                            h('label', { style: { display: 'block', fontSize: 12, marginBottom: 4 } }, roleText('沙箱边界联动', 'Sandbox boundaries')),
                            h('select', { className: 'dshws-select', value: spaceDraft.sandboxBoundaryPolicy || '', onChange: function (e) { setSpaceDraft(Object.assign({}, spaceDraft, { sandboxBoundaryPolicy: e.target.value || undefined })) } },
                              h('option', { value: '' }, roleText('跟随全局', 'Use global policy')),
                              h('option', { value: 'auto-inside-decide-outside' }, roleText('沙箱内自动建区、沙箱外先决策', 'Auto-add folders inside; decide first outside')),
                              h('option', { value: 'auto-extend' }, roleText('自动追加 extraDir', 'Automatically add an extraDir')),
                              h('option', { value: 'strict-reject' }, roleText('严格拒绝越界', 'Reject paths outside the sandbox'))
                            )
                          ),
                          h('div', null,
                            h('label', { style: { display: 'block', fontSize: 12, marginBottom: 4 } }, roleText('input-required 授权策略', 'Input policy (input-required)')),
                            h('select', { className: 'dshws-select', value: spaceDraft.inputRequiredPolicy || '', onChange: function (e) { setSpaceDraft(Object.assign({}, spaceDraft, { inputRequiredPolicy: e.target.value || undefined })) } },
                              h('option', { value: '' }, roleText('跟随全局', 'Use global policy')),
                              h('option', { value: 'tiered' }, roleText('分级授权', 'Tiered approvals')),
                              h('option', { value: 'always-escalate' }, roleText('全部人工拍板', 'Always ask the user'))
                            )
                          ),
                          h('div', null,
                            h('label', { style: { display: 'block', fontSize: 12, marginBottom: 4 } }, roleText('新建委托首选模型（白名单内 provider/model，可选）', 'Preferred model for new delegations (allowed provider/model, optional)')),
                            h('input', { className: 'dshws-input', placeholder: roleText('留空使用空间默认或每次指定', 'Leave blank for the workspace default or choose per task'), value: spaceDraft.preferredModel || '', onChange: function (e) { setSpaceDraft(Object.assign({}, spaceDraft, { preferredModel: e.target.value })) } })
                          )
                        )
                      ),
                  h('div', { style: { display: 'flex', justifyContent: 'flex-end' } },
                    h('button', { type: 'button', className: 'dshws-btn dshws-btn-primary', disabled: busy, onClick: savePerSpacePolicy }, busy ? roleText('保存中...', 'Saving…') : roleText('保存该空间策略', 'Save workspace policy'))
                  )
                )
          )
        )
      }

      // 个人角色：本体、空间覆盖、对话快照分开写。只展示服务端解析的模型与权限结果。
/* Instructions editor and observed-only read view (embedded classic-script fragment).
 *
 * Contract: lead inlines this file inside lib/client.js factory, where React,
 * h (= React.createElement) and roleText(zh, en) already exist. Nothing is
 * imported or exported and no globals are created.
 *
 * Component: InstructionsPanel({ request, readOnly, sessions?, sessionId?, observed? })
 *   request(route, body?) -> Promise<{ ok, ... }>; GET calls pass only the route.
 *   GET  /instance-instructions          -> { ok, targets, ... }
 *   GET  /instance-instructions?id=user  -> { ok, content, revision, requiresAck, affected, ... }
 *   POST /instance-instructions          -> { id, baseRevision, content, acknowledgeImpact? }
 *   GET  /instance-policy                -> { ok, sessions?: [{ id, title }], ... }
 *   GET  /context/preview?sessionId=...  -> { ok, blocks, readOnly?, observedOnly?, ... }
 *
 * readOnly=true never calls /instance-instructions: it renders only blocks the
 * server actually observed as effective, with no next-turn prediction or token
 * estimation. Editable mode guards against lost updates with CONFLICT re-read,
 * and asks for explicit impact confirmation before writing a shared project original.
 */
function InstructionsPanel(props) {
  'use strict'

  props = props || {}
  var tr = roleText
  var readOnly = props.readOnly === true
  var requestRef = React.useRef(props.request)
  requestRef.current = props.request
  var aliveRef = React.useRef(true)
  var editSeq = React.useRef(0)
  var obsSeq = React.useRef(0)

  var targetsState = React.useState([])
  var targets = targetsState[0], setTargets = targetsState[1]
  var selectedState = React.useState('')
  var selectedId = selectedState[0], setSelectedId = selectedState[1]
  var listLoadingState = React.useState(false)
  var listLoading = listLoadingState[0], setListLoading = listLoadingState[1]
  var listErrorState = React.useState('')
  var listError = listErrorState[0], setListError = listErrorState[1]

  var docState = React.useState(null)
  var doc = docState[0], setDoc = docState[1]
  var draftState = React.useState('')
  var draft = draftState[0], setDraft = draftState[1]
  var docLoadingState = React.useState(false)
  var docLoading = docLoadingState[0], setDocLoading = docLoadingState[1]
  var docErrorState = React.useState('')
  var docError = docErrorState[0], setDocError = docErrorState[1]
  var savingState = React.useState(false)
  var saving = savingState[0], setSaving = savingState[1]
  var conflictState = React.useState(null)
  var conflict = conflictState[0], setConflict = conflictState[1]
  var ackState = React.useState(null)
  var ack = ackState[0], setAck = ackState[1]
  var feedbackState = React.useState(null)
  var feedback = feedbackState[0], setFeedback = feedbackState[1]

  var obsSessionsState = React.useState([])
  var obsSessions = obsSessionsState[0], setObsSessions = obsSessionsState[1]
  var obsSessionState = React.useState(props.sessionId ? String(props.sessionId) : '')
  var obsSessionId = obsSessionState[0], setObsSessionId = obsSessionState[1]
  var obsBlocksState = React.useState([])
  var obsBlocks = obsBlocksState[0], setObsBlocks = obsBlocksState[1]
  var obsLoadingState = React.useState(readOnly)
  var obsLoading = obsLoadingState[0], setObsLoading = obsLoadingState[1]
  var obsLoadedState = React.useState(false)
  var obsLoaded = obsLoadedState[0], setObsLoaded = obsLoadedState[1]
  var obsErrorState = React.useState('')
  var obsError = obsErrorState[0], setObsError = obsErrorState[1]

  var INS_CSS = [
    '.dshws-ins-root{display:grid;grid-template-columns:minmax(0,1fr);gap:14px;align-content:start}',
    '.dshws-ins-root .dshws-ins-head{gap:12px;align-items:flex-start}',
    '.dshws-ins-root .dshws-ins-head h2{font-size:22px}',
    '.dshws-ins-root .dshws-ins-context{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}',
    '.dshws-ins-root h3{font-size:13.5px;font-weight:600;margin:0;color:var(--hall-text,#f3f4f6);overflow-wrap:anywhere}',
    '.dshws-ins-root code{font:11.5px/1.5 var(--hall-mono,Consolas,monospace);overflow-wrap:anywhere}',
    '.dshws-ins-root .dshws-ins-toolbar{display:flex;flex-wrap:wrap;align-items:flex-end;gap:10px}',
    '.dshws-ins-root .dshws-ins-field{display:grid;gap:4px;flex:1 1 220px;min-width:0;font-size:12px;font-weight:500;color:var(--hall-muted,#9ca3af)}',
    '.dshws-ins-root .dshws-ins-field .dshws-select,.dshws-ins-root .dshws-ins-field .dshws-textarea{width:100%;box-sizing:border-box}',
    '.dshws-ins-root .dshws-ins-card{display:grid;gap:10px;padding:14px 16px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:10px;background:var(--hall-surface,#161922);min-width:0}',
    '.dshws-ins-root .dshws-ins-tabs{display:flex;flex-wrap:wrap;gap:6px}',
    '.dshws-ins-root .dshws-ins-target[aria-pressed="true"]{background:var(--hall-selection,rgba(59,130,246,.12));border-color:var(--hall-ring,#3b82f6)}',
    '.dshws-ins-root .dshws-ins-meta{display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;font-size:12px;line-height:1.55;color:var(--hall-muted,#9ca3af);min-width:0}',
    '.dshws-ins-root .dshws-ins-muted{font-size:12px;line-height:1.55;color:var(--hall-muted,#9ca3af)}',
    '.dshws-ins-root .dshws-ins-actions{display:flex;flex-wrap:wrap;align-items:center;gap:6px}',
    '.dshws-ins-root .dshws-ins-editor{min-height:260px;resize:vertical;font:12.5px/1.6 var(--hall-mono,Consolas,monospace);tab-size:2;white-space:pre}',
    '.dshws-ins-root .dshws-ins-pill{display:inline-flex;align-items:center;max-width:100%;padding:1px 8px;border-radius:999px;border:1px solid var(--hall-line,rgba(148,163,184,.22));font-size:11.5px;font-weight:500;line-height:1.55;white-space:normal;overflow-wrap:anywhere}',
    '.dshws-ins-root .dshws-ins-pill[data-tone="accent"]{color:var(--hall-text,#f3f4f6);background:var(--hall-selection,rgba(59,130,246,.12))}',
    '.dshws-ins-root .dshws-ins-pill[data-tone="warn"]{color:var(--hall-text,#f3f4f6);background:var(--hall-attention,rgba(217,119,6,.12))}',
    '.dshws-ins-root .dshws-ins-pill[data-tone="muted"]{color:var(--hall-muted,#9ca3af)}',
    '.dshws-ins-root .dshws-ins-conflict{display:grid;gap:6px;padding:10px 12px;border-radius:8px;background:var(--hall-error,rgba(220,38,38,.10));border:1px solid rgba(220,38,38,.28);font-size:12.5px;line-height:1.55;color:var(--hall-text,#f3f4f6)}',
    '.dshws-ins-root .dshws-ins-conflict strong{font-size:13px}',
    '.dshws-ins-root .dshws-ins-conflict p,.dshws-ins-root .dshws-ins-confirm p{margin:0}',
    '.dshws-ins-root .dshws-ins-confirm{display:grid;gap:8px;padding:10px 12px;border-radius:8px;background:var(--hall-attention,rgba(217,119,6,.12));border:1px solid rgba(217,119,6,.28);font-size:12.5px;line-height:1.55;color:var(--hall-text,#f3f4f6)}',
    '.dshws-ins-root .dshws-ins-confirm strong{font-size:13px}',
    '.dshws-ins-root .dshws-ins-affected{margin:0;padding-inline-start:20px;display:grid;gap:3px;font-size:12px}',
    '.dshws-ins-root .dshws-ins-affected code{color:var(--hall-muted,#9ca3af)}',
    '.dshws-ins-root .dshws-ins-feedback{font-size:12.5px;line-height:1.55;overflow-wrap:anywhere}',
    '.dshws-ins-root .dshws-ins-hint{margin:0;font-size:12px;line-height:1.6;color:var(--hall-muted,#9ca3af)}',
    '.dshws-ins-root .dshws-ins-empty{padding:18px;border:1px dashed var(--hall-line,rgba(148,163,184,.24));border-radius:10px;font-size:12.5px;line-height:1.6;color:var(--hall-muted,#9ca3af);text-align:center}',
    '.dshws-ins-root .dshws-ins-empty p{margin:4px 0 0}',
    '.dshws-ins-root .dshws-ins-summary{font-size:12px;color:var(--hall-muted,#9ca3af)}',
    '.dshws-ins-root .dshws-ins-observed-list{display:grid;gap:10px}',
    '.dshws-ins-root .dshws-ins-block{display:grid;gap:7px;padding:12px 14px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:10px;background:var(--hall-surface,#161922);min-width:0}',
    '.dshws-ins-root .dshws-ins-block-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px}',
    '.dshws-ins-root .dshws-ins-block-head h3{flex:1 1 220px;min-width:0}',
    '.dshws-ins-root .dshws-ins-text{margin:0;padding:10px 12px;border-radius:8px;background:var(--hall-control,#1c202c);white-space:pre-wrap;overflow-wrap:anywhere;font:12.5px/1.6 var(--hall-mono,Consolas,monospace);color:var(--hall-text,#f3f4f6);max-height:320px;overflow:auto}',
    '.dshws-ins-root .dshws-ins-alert{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;font-size:12.5px;line-height:1.55}',
    '@media (max-width:620px){.dshws-ins-root .dshws-ins-card,.dshws-ins-root .dshws-ins-block{padding:12px}.dshws-ins-root .dshws-ins-actions .dshws-btn{flex:1 1 auto}}',
    '@media (prefers-reduced-motion:reduce){.dshws-ins-root *{transition:none!important}}',
  ].join('\n')

  React.useEffect(function () {
    aliveRef.current = true
    return function () {
      aliveRef.current = false
      editSeq.current++
      obsSeq.current++
    }
  }, [])

  React.useEffect(function () {
    editSeq.current++
    obsSeq.current++
    setConflict(null)
    setAck(null)
    setFeedback(null)
    if (readOnly) {
      setTargets([])
      setSelectedId('')
      setDoc(null)
      setDraft('')
      setListLoading(false)
      setDocLoading(false)
      setListError('')
      setDocError('')
      setSaving(false)
      void bootstrapObserved()
    } else {
      setObsSessions([])
      setObsSessionId('')
      setObsBlocks([])
      setObsLoading(false)
      setObsLoaded(false)
      setObsError('')
      void bootstrapEditable()
    }
  }, [readOnly])

  function errorText(e, fallback) {
    if (e && typeof e === 'object' && typeof e.message === 'string' && e.message) return e.message
    if (typeof e === 'string' && e) return e
    return fallback
  }

  function normalizeResponse(res) {
    if (!res || typeof res !== 'object' || Array.isArray(res)) return res
    if (res.data && typeof res.data === 'object' && !Array.isArray(res.data) &&
      res.targets === undefined && res.content === undefined && res.revision === undefined && res.blocks === undefined) {
      var out = Object.assign({}, res.data)
      if (out.ok === undefined && typeof res.ok === 'boolean') out.ok = res.ok
      if (res.error && out.error === undefined) out.error = res.error
      return out
    }
    return res
  }

  function normalizeTargets(raw) {
    var list = []
    if (!Array.isArray(raw)) return list
    for (var i = 0; i < raw.length; i++) {
      var t = raw[i]
      if (!t || typeof t !== 'object' || typeof t.id !== 'string' || !t.id) continue
      list.push(Object.assign({}, t))
    }
    return list
  }

  function dirNameOf(p) {
    if (typeof p !== 'string' || !p) return ''
    var clean = p.replace(/[\\/]+$/, '')
    var parts = clean.split(/[\\/]/)
    return parts.length > 1 ? parts[parts.length - 2] : ''
  }

  function targetTitle(t) {
    if (!t) return ''
    if (t.id === 'user' || t.kind === 'user' || t.scope === 'self-user') return tr('本实例用户指令', 'This instance’s user instructions')
    if (t.kind === 'project' || t.scope === 'project-original') {
      var name = dirNameOf(t.path)
      var kind = t.role === 'extra' ? tr('附加目录项目指令', 'Additional directory original') : tr('主目录项目指令', 'Primary directory original')
      return kind + (name ? ' · ' + name : '')
    }
    return t.label || t.name || t.id
  }

  function affectedOf(docObj) {
    var raw = docObj && Array.isArray(docObj.affected) ? docObj.affected : (docObj && docObj.impact && Array.isArray(docObj.impact.affected) ? docObj.impact.affected : [])
    var out = []
    for (var i = 0; i < raw.length; i++) {
      var r = raw[i]
      if (!r || typeof r !== 'object' || r.id === undefined || r.id === null) continue
      out.push({ id: String(r.id), name: typeof r.name === 'string' && r.name ? r.name : String(r.id), self: r.self === true })
    }
    return out
  }

  function requiresAck(docObj) {
    if (!docObj) return false
    if (docObj.requiresAck === true) return true
    return (docObj.kind === 'project' || docObj.scope === 'project-original') && docObj.requiresAck !== false
  }

  function impactNotice(info) {
    var zh = info && typeof info.notice === 'string' ? info.notice : ''
    var en = info && typeof info.noticeEn === 'string' ? info.noticeEn : ''
    if (zh || en) return tr(zh || en, en || zh)
    return tr('项目原件可能被多个实例共用，保存后这些实例都会读到新内容。', 'This project original may be shared by several instances; saving makes the new content visible to them.')
  }

  function shortRevision(rev) {
    if (typeof rev !== 'string' || !rev) return tr('未知', 'Unknown')
    if (rev === 'missing') return tr('尚未创建', 'Not created')
    return rev.length > 25 ? rev.slice(0, 22) + '…' : rev
  }

  async function loadDoc(id, token, options) {
    options = options || {}
    if (token === undefined || token === null) token = editSeq.current
    setDocLoading(true)
    setDocError('')
    setConflict(null)
    setAck(null)
    if (!options.keepFeedback) setFeedback(null)
    var req = requestRef.current
    if (typeof req !== 'function') {
      if (aliveRef.current && token === editSeq.current) {
        setDoc(null)
        setDraft('')
        setDocLoading(false)
        setDocError(tr('缺少请求函数，无法读取指令原件。', 'Request function is unavailable; the instruction original cannot be loaded.'))
      }
      return false
    }
    try {
      var res = normalizeResponse(await req('/instance-instructions?id=' + encodeURIComponent(id)))
      if (!aliveRef.current || token !== editSeq.current) return false
      if (!res || res.ok === false) {
        setDoc(null)
        setDraft('')
        setDocError((res && typeof res.error === 'string' && res.error) || tr('读取指令原件失败，请重试。', 'Could not load the instruction original. Try again.'))
        setDocLoading(false)
        return false
      }
      var nextDoc = Object.assign({}, res)
      if (nextDoc.id === undefined) nextDoc.id = id
      if (typeof nextDoc.content !== 'string') nextDoc.content = ''
      setDoc(nextDoc)
      setDraft(nextDoc.content)
      setDocLoading(false)
      return true
    } catch (e) {
      if (aliveRef.current && token === editSeq.current) {
        setDoc(null)
        setDraft('')
        setDocLoading(false)
        setDocError(errorText(e, tr('读取指令原件失败，请重试。', 'Could not load the instruction original. Try again.')))
      }
      return false
    }
  }

  async function bootstrapEditable() {
    var token = ++editSeq.current
    setListError('')
    setListLoading(true)
    var req = requestRef.current
    if (typeof req !== 'function') {
      if (aliveRef.current && token === editSeq.current) {
        setListLoading(false)
        setListError(tr('缺少请求函数，无法读取指令原件。', 'Request function is unavailable; the instruction originals cannot be loaded.'))
      }
      return
    }
    try {
      var res = normalizeResponse(await req('/instance-instructions'))
      if (!aliveRef.current || token !== editSeq.current) return
      if (!res || res.ok === false || !Array.isArray(res.targets)) {
        setListLoading(false)
        setListError((res && typeof res.error === 'string' && res.error) || tr('读取指令原件列表失败，请重试。', 'Could not load the instruction originals. Try again.'))
        return
      }
      var list = normalizeTargets(res.targets)
      setTargets(list)
      setListLoading(false)
      if (!list.length) {
        setSelectedId('')
        setDoc(null)
        setDraft('')
        return
      }
      var initial = list.some(function (t) { return t.id === 'user' }) ? 'user' : list[0].id
      setSelectedId(initial)
      await loadDoc(initial, token)
    } catch (e) {
      if (aliveRef.current && token === editSeq.current) {
        setListLoading(false)
        setListError(errorText(e, tr('读取指令原件列表失败，请重试。', 'Could not load the instruction originals. Try again.')))
      }
    }
  }

  function selectTarget(id) {
    if (saving || !id || (id === selectedId && doc && !docError)) return
    var token = ++editSeq.current
    setSelectedId(id)
    setFeedback(null)
    setConflict(null)
    setAck(null)
    void loadDoc(id, token)
  }

  async function reloadDoc(message) {
    if (saving || !selectedId) return
    var token = ++editSeq.current
    var ok = await loadDoc(selectedId, token, { keepFeedback: true })
    if (ok && aliveRef.current && token === editSeq.current) {
      setFeedback({
        kind: 'notice',
        text: message || tr('已重新读取最新原件，草稿已替换为磁盘内容。', 'Reloaded the latest original; the draft now contains the file on disk.'),
      })
    }
  }

  async function save(acknowledged) {
    if (saving || !doc || docLoading || conflict) return
    if (typeof draft !== 'string') return
    var currentContent = typeof doc.content === 'string' ? doc.content : ''
    if (draft === currentContent) return
    if (requiresAck(doc) && acknowledged !== true) {
      setAck({
        affected: affectedOf(doc),
        notice: typeof doc.notice === 'string' ? doc.notice : '',
        noticeEn: typeof doc.noticeEn === 'string' ? doc.noticeEn : '',
      })
      return
    }
    var req = requestRef.current
    if (typeof req !== 'function') {
      setFeedback({ kind: 'error', text: tr('缺少请求函数，无法保存原件。', 'Request function is unavailable; the original cannot be saved.') })
      return
    }
    var token = editSeq.current
    var id = doc.id
    var content = draft
    var baseRevision = doc.revision
    setSaving(true)
    setFeedback(null)
    try {
      var payload = { id: id, content: content, baseRevision: baseRevision }
      if (acknowledged === true) payload.acknowledgeImpact = true
      var res = normalizeResponse(await req('/instance-instructions', payload))
      if (!aliveRef.current || token !== editSeq.current) return
      if (res && res.ok === true) {
        var nextRev = typeof res.revision === 'string' && res.revision ? res.revision : baseRevision
        var nextAffected = Array.isArray(res.affected) ? res.affected : undefined
        setDoc(function (prev) {
          if (!prev || prev.id !== id) return prev
          return Object.assign({}, prev, {
            content: content,
            revision: nextRev,
            exists: res.exists !== undefined ? res.exists : true,
            changed: res.changed,
            modifiedAt: res.modifiedAt || prev.modifiedAt,
            size: res.size !== undefined ? res.size : prev.size,
            affected: nextAffected || prev.affected,
            affectedIds: Array.isArray(res.affectedIds) ? res.affectedIds : prev.affectedIds,
            notice: typeof res.notice === 'string' && res.notice ? res.notice : prev.notice,
            noticeEn: typeof res.noticeEn === 'string' && res.noticeEn ? res.noticeEn : prev.noticeEn,
            requiresAck: res.requiresAck !== undefined ? res.requiresAck === true : prev.requiresAck,
          })
        })
        setDraft(content)
        setAck(null)
        setConflict(null)
        setTargets(function (list) {
          return list.map(function (t) {
            if (t.id !== id) return t
            return Object.assign({}, t, {
              exists: res.exists !== undefined ? res.exists : true,
              revision: nextRev,
              modifiedAt: res.modifiedAt || t.modifiedAt,
              status: 'ok',
            })
          })
        })
        setFeedback({
          kind: 'ok',
          text: res.changed === false
            ? tr('内容与原件一致，无需保存。', 'The content already matches the original; nothing was saved.')
            : tr('已保存原件。', 'Saved the original.'),
        })
      } else if (res && (res.code === 'CONFLICT' || res.conflict === true)) {
        setConflict({
          message: (typeof res.error === 'string' && res.error) || tr('原件已在别处被修改，已拒绝覆盖。请重新读取后再保存。', 'The original changed elsewhere; the overwrite was refused. Reload and review before saving.'),
          current: res.current || null,
        })
        setAck(null)
      } else if (res && res.code === 'IMPACT_ACK_REQUIRED') {
        var nextAck = {
          affected: Array.isArray(res.affected) ? res.affected : affectedOf(doc),
          notice: typeof res.notice === 'string' ? res.notice : (typeof doc.notice === 'string' ? doc.notice : ''),
          noticeEn: typeof res.noticeEn === 'string' ? res.noticeEn : (typeof doc.noticeEn === 'string' ? doc.noticeEn : ''),
        }
        setDoc(function (prev) {
          if (!prev || prev.id !== id) return prev
          return Object.assign({}, prev, {
            requiresAck: true,
            affected: nextAck.affected,
            notice: nextAck.notice,
            noticeEn: nextAck.noticeEn,
          })
        })
        setAck(nextAck)
      } else {
        setFeedback({
          kind: 'error',
          text: (res && typeof res.error === 'string' && res.error) || tr('保存失败，草稿仍保留。', 'Save failed; your draft is still here.'),
        })
      }
    } catch (e) {
      if (aliveRef.current && token === editSeq.current) {
        setFeedback({ kind: 'error', text: errorText(e, tr('保存请求失败，草稿仍保留。', 'The save request failed; your draft is still here.')) })
      }
    } finally {
      if (aliveRef.current) setSaving(false)
    }
  }

  function normalizeSessions(raw) {
    var out = []
    if (!Array.isArray(raw)) return out
    for (var i = 0; i < raw.length; i++) {
      var s = raw[i]
      if (typeof s === 'string' && s) out.push({ id: s, title: s })
      else if (s && typeof s === 'object' && typeof s.id === 'string' && s.id) out.push({ id: s.id, title: typeof s.title === 'string' && s.title ? s.title : s.id })
    }
    return out
  }

  function mergeSessions(current, extra) {
    var out = []
    var index = {}
    for (var i = 0; i < current.length; i++) {
      if (!current[i] || !current[i].id || index[current[i].id] !== undefined) continue
      index[current[i].id] = out.length
      out.push({ id: current[i].id, title: current[i].title || current[i].id })
    }
    for (var j = 0; j < extra.length; j++) {
      var s = extra[j]
      if (!s || !s.id) continue
      var at = index[s.id]
      if (at === undefined) {
        index[s.id] = out.length
        out.push({ id: s.id, title: s.title || s.id })
      } else if (out[at].title === out[at].id && s.title && s.title !== s.id) {
        out[at].title = s.title
      }
    }
    return out
  }

  function filterObservedBlocks(blocks) {
    var out = []
    if (!Array.isArray(blocks)) return out
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i]
      if (!b || typeof b !== 'object' || b.enabled === false) continue
      var observed = b.observed === true || b.layer === 'observed' || (b.readOnly === true && b.editableKind === 'observed')
      if (observed) out.push(b)
    }
    return out
  }

  function blockText(b) {
    if (!b || typeof b !== 'object') return ''
    if (typeof b.effectiveText === 'string') return b.effectiveText
    if (typeof b.originalText === 'string') return b.originalText
    return ''
  }

  function providedObserved() {
    var source = props.observed !== undefined ? props.observed : (props.preview !== undefined ? props.preview : props.contextPreview)
    if (Array.isArray(source)) return source
    if (source && typeof source === 'object' && Array.isArray(source.blocks)) return source.blocks
    return null
  }

  async function loadObservedFor(sid, token) {
    setObsLoading(true)
    setObsError('')
    var req = requestRef.current
    if (typeof req !== 'function') {
      var fallback = providedObserved()
      if (fallback) {
        setObsBlocks(filterObservedBlocks(fallback))
        setObsLoaded(true)
        setObsLoading(false)
        setObsError('')
      } else {
        setObsBlocks([])
        setObsLoaded(false)
        setObsLoading(false)
        setObsError(tr('缺少请求函数，无法读取已观测内容。', 'Request function is unavailable; observed content cannot be loaded.'))
      }
      return
    }
    try {
      var route = '/context/preview' + (sid ? '?sessionId=' + encodeURIComponent(sid) : '')
      var res = normalizeResponse(await req(route))
      if (!aliveRef.current || token !== obsSeq.current) return
      if (!res || res.ok === false || !Array.isArray(res.blocks)) {
        setObsBlocks([])
        setObsLoaded(false)
        setObsLoading(false)
        setObsError((res && typeof res.error === 'string' && res.error) || tr('读取已观测内容失败，请重试。', 'Could not load observed content. Try again.'))
        return
      }
      if (Array.isArray(res.knownSessions) && res.knownSessions.length) {
        var known = normalizeSessions(res.knownSessions)
        if (known.length) setObsSessions(function (prev) { return mergeSessions(prev, known) })
      }
      setObsBlocks(filterObservedBlocks(res.blocks))
      setObsLoaded(true)
      setObsLoading(false)
      setObsError('')
    } catch (e) {
      if (!aliveRef.current || token !== obsSeq.current) return
      setObsBlocks([])
      setObsLoaded(false)
      setObsLoading(false)
      setObsError(errorText(e, tr('读取已观测内容失败，请重试。', 'Could not load observed content. Try again.')))
    }
  }

  async function bootstrapObserved() {
    var token = ++obsSeq.current
    setObsLoading(true)
    setObsError('')
    setObsLoaded(false)
    setObsBlocks([])
    var req = requestRef.current
    var sessionsList = normalizeSessions(props.sessions)
    if (!Array.isArray(props.sessions) && typeof req === 'function') {
      try {
        var policyRes = normalizeResponse(await req('/instance-policy'))
        if (!aliveRef.current || token !== obsSeq.current) return
        if (policyRes && policyRes.ok !== false && Array.isArray(policyRes.sessions)) sessionsList = normalizeSessions(policyRes.sessions)
      } catch (e) { /* Observed preview can still load without the session list. */ }
    }
    if (!aliveRef.current || token !== obsSeq.current) return
    setObsSessions(sessionsList)
    var preferred = props.sessionId ? String(props.sessionId) : ''
    var hasPreferred = preferred && sessionsList.some(function (s) { return s.id === preferred })
    var chosen = hasPreferred ? preferred : (sessionsList.length ? sessionsList[0].id : '')
    setObsSessionId(chosen)
    await loadObservedFor(chosen, token)
  }

  function changeObservedSession(next) {
    if (obsLoading || next === undefined || next === null) return
    var token = ++obsSeq.current
    setObsSessionId(next)
    void loadObservedFor(next, token)
  }

  function refreshObserved() {
    if (obsLoading) return
    var token = ++obsSeq.current
    void loadObservedFor(obsSessionId, token)
  }

  var isDirty = !!doc && draft !== (typeof doc.content === 'string' ? doc.content : '')
  var ackNeeded = requiresAck(doc)
  var canSave = !!doc && !docLoading && !saving && isDirty && !conflict && !ack
  var reloadLabel = conflict
    ? tr('重新读取最新原件', 'Reload latest original')
    : (isDirty ? tr('放弃草稿并重读', 'Discard draft & reload') : tr('重新读取', 'Reload'))

  function onReloadClick() {
    var msg
    if (conflict) msg = tr('已重新读取最新原件，草稿已替换为磁盘内容。请确认后再编辑保存。', 'Reloaded the latest original; the draft now contains the file on disk. Review and edit before saving.')
    else if (isDirty) msg = tr('已重新读取原件，未保存的草稿已丢弃。', 'Reloaded the original; the unsaved draft was discarded.')
    else msg = tr('已重新读取原件。', 'Reloaded the original.')
    void reloadDoc(msg)
  }

  if (readOnly) {
    var observedChars = 0
    for (var oc = 0; oc < obsBlocks.length; oc++) observedChars += blockText(obsBlocks[oc]).length
    return h('section', {
      className: 'dshws-next dshws-next-stack dshws-ins-root',
      'data-ins-root': true,
      'data-ins-mode': 'readonly',
      'aria-busy': obsLoading ? true : undefined,
      'aria-label': tr('指令与原件（只读）', 'Instructions & originals (read-only)'),
    },
      h('style', { key: 'ins-style' }, INS_CSS),
      h('div', { className: 'dshws-next-head dshws-ins-head' },
        h('div', { className: 'dshws-card-body' },
          h('h2', null, tr('指令与原件', 'Instructions & originals')),
          h('p', { className: 'dshws-next-muted' }, tr('上下文增强已关闭。这里只展示已实际观测到的生效内容，不读取当前文件、不预测下一轮，也不额外注入。', 'Context enhancement is off. Only content actually observed as effective is shown; current files are not read, the next turn is not predicted, and nothing extra is injected.')),
          h('div', { className: 'dshws-ins-context' },
            h('span', { className: 'dshws-badge', 'data-ins-role': 'readonly' }, tr('只读 · 仅已观测', 'Read-only · Observed only')),
            h('span', { className: 'dshws-badge' }, tr('不读取原件文件', 'Originals are not read')))))
      ,
      h('div', { className: 'dshws-ins-toolbar' },
        obsSessions.length > 0 ? h('label', { className: 'dshws-ins-field' },
          h('span', null, tr('选择对话', 'Conversation')),
          h('select', {
            className: 'dshws-select',
            'data-ins-session': true,
            value: obsSessionId,
            disabled: obsLoading,
            'aria-label': tr('选择对话以查看已观测内容', 'Choose a conversation to view observed content'),
            onChange: function (e) { changeObservedSession(e.target.value) },
          },
            obsSessionId === '' ? h('option', { key: '__recent-observed__', value: '' }, tr('最近观测到的内容', 'Recently observed content')) : null,
            obsSessions.map(function (s) {
              return h('option', { key: s.id, value: s.id }, s.title === s.id ? s.id : s.title + ' (' + s.id + ')')
            }))) : null,
        h('button', {
          type: 'button',
          className: 'dshws-btn dshws-btn-sm',
          'data-ins-action': 'refresh-observed',
          disabled: obsLoading,
          onClick: refreshObserved,
        }, obsLoading ? tr('刷新中…', 'Refreshing…') : tr('刷新观测', 'Refresh observed')))
      ,
      obsError ? h('div', { role: 'alert', className: 'dshws-next-error dshws-ins-alert', 'data-ins-error': true },
        h('span', null, obsError),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-ins-action': 'retry-observed', disabled: obsLoading, onClick: refreshObserved,
        }, tr('重试', 'Retry'))) : null
      ,
      obsLoading && !obsLoaded ? h('div', { role: 'status', className: 'dshws-next-muted', 'data-ins-loading': true }, tr('正在读取已观测内容…', 'Loading observed content…')) : null
      ,
      !obsLoading && obsLoaded && obsBlocks.length === 0 ? h('div', { className: 'dshws-ins-empty', role: 'status', 'data-ins-empty': true },
        h('strong', null, tr('尚未观测到已生效内容', 'No effective content has been observed yet')),
        h('p', null, tr('开始对话后，实际进入模型上下文的观测内容会显示在这里；不会读取当前文件或估算下一轮用量。', 'After a conversation runs, content actually observed entering the model context appears here. Current files are not read and next-turn usage is not estimated.'))) : null
      ,
      obsLoaded && obsBlocks.length > 0 ? h('div', { className: 'dshws-ins-observed-list', 'data-ins-observed-list': true },
        h('div', { className: 'dshws-ins-summary', 'data-ins-role': 'observed-summary' }, tr('已观测 ' + obsBlocks.length + ' 块 · 共 ' + observedChars + ' 字符', obsBlocks.length + ' observed block(s) · ' + observedChars + ' characters')),
        obsBlocks.map(function (b, index) {
          var sid = typeof b.sourceId === 'string' && b.sourceId ? b.sourceId : ('observed-' + index)
          var title = typeof b.title === 'string' && b.title ? b.title : sid
          var text = blockText(b)
          return h('article', { key: sid + '|' + index, className: 'dshws-ins-block', 'data-ins-observed': sid },
            h('div', { className: 'dshws-ins-block-head' },
              h('h3', null, title),
              h('span', { className: 'dshws-ins-pill', 'data-tone': 'accent' }, tr('已观测', 'Observed')),
              h('span', { className: 'dshws-ins-pill', 'data-tone': 'muted' }, tr('只读', 'Read-only'))),
            h('div', { className: 'dshws-ins-meta' },
              h('span', null, tr('来源：', 'Source: '), h('code', null, sid)),
              h('span', null, tr('字符数：', 'Characters: ') + text.length)),
            h('pre', { className: 'dshws-ins-text', 'data-ins-observed-text': true }, text || tr('（无文本）', '(No text)')))
        })) : null
      ,
      h('p', { className: 'dshws-ins-hint' }, tr('只读模式不会调用指令原件接口，也不会把已保存但当前未生效的配置当作生效内容。', 'Read-only mode never calls the instruction original endpoints and never presents saved but currently inactive configuration as effective content.'))
    )
  }

  return h('section', {
    className: 'dshws-next dshws-next-stack dshws-ins-root',
    'data-ins-root': true,
    'data-ins-mode': 'edit',
    'aria-busy': listLoading || docLoading || saving ? true : undefined,
    'aria-label': tr('指令与原件', 'Instructions & originals'),
  },
    h('style', { key: 'ins-style' }, INS_CSS),
    h('div', { className: 'dshws-next-head dshws-ins-head' },
      h('div', { className: 'dshws-card-body' },
        h('h2', null, tr('指令与原件', 'Instructions & originals')),
        h('p', { className: 'dshws-next-muted' }, tr('编辑本实例的官方用户指令，或查看并修改已授权目录的项目原件。保存前会核对磁盘版本；项目原件可能被多个实例共用。', 'Edit this instance’s official user instructions or an authorized project original. Saves check the on-disk revision; a project original may be shared by several instances.')),
        h('div', { className: 'dshws-ins-context' },
          h('span', { className: 'dshws-badge', 'data-ins-role': 'editable' }, tr('可编辑原件', 'Editable originals')),
          doc ? h('span', { className: 'dshws-badge' }, (doc.kind === 'project' || doc.scope === 'project-original') ? tr('项目原件', 'Project original') : tr('本实例用户指令', 'This instance’s user instructions')) : null)))
    ,
    feedback ? h('div', {
      role: feedback.kind === 'error' ? 'alert' : 'status',
      className: (feedback.kind === 'error' ? 'dshws-next-error ' : 'dshws-next-notice ') + 'dshws-ins-feedback',
      'data-ins-feedback': feedback.kind,
    }, feedback.text) : null
    ,
    listLoading ? h('div', { role: 'status', className: 'dshws-next-muted', 'data-ins-list-loading': true }, tr('正在读取指令原件列表…', 'Loading instruction originals…')) : null
    ,
    listError ? h('div', { role: 'alert', className: 'dshws-next-error dshws-ins-alert', 'data-ins-list-error': true },
      h('span', null, listError),
      h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-ins-action': 'retry-list', disabled: listLoading, onClick: function () { void bootstrapEditable() } }, tr('重试', 'Retry'))) : null
    ,
    targets.length > 0 ? h('div', { className: 'dshws-ins-tabs', role: 'group', 'aria-label': tr('选择指令原件', 'Choose an instruction original') },
      targets.map(function (t) {
        var active = t.id === selectedId
        var sharedProject = (t.kind === 'project' || t.scope === 'project-original') && t.requiresAck === true
        return h('button', {
          key: t.id,
          type: 'button',
          className: 'dshws-btn dshws-btn-sm dshws-ins-target',
          'data-ins-target': t.id,
          'aria-pressed': active,
          disabled: saving || docLoading,
          onClick: function () { selectTarget(t.id) },
        }, targetTitle(t) + (t.exists === false ? ' · ' + tr('未创建', 'Not created') : '') + (sharedProject ? ' · ' + tr('共享原件', 'Shared original') : ''))
      })) : null
    ,
    !listLoading && !listError && targets.length === 0 ? h('div', { className: 'dshws-ins-empty', role: 'status', 'data-ins-empty': true },
      h('strong', null, tr('没有可编辑的指令目标', 'No editable instruction targets')),
      h('p', null, tr('本实例未提供用户指令文件或已授权目录。', 'No user instruction file or authorized directory is available for this instance.'))) : null
    ,
    docLoading ? h('div', { role: 'status', className: 'dshws-next-muted', 'data-ins-doc-loading': true }, tr('正在读取原件…', 'Loading the original…')) : null
    ,
    docError ? h('div', { role: 'alert', className: 'dshws-next-error dshws-ins-alert', 'data-ins-doc-error': true },
      h('span', null, docError),
      h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-ins-action': 'retry-doc', disabled: docLoading || saving || !selectedId, onClick: onReloadClick }, tr('重试', 'Retry'))) : null
    ,
    doc && !docLoading ? h('div', { className: 'dshws-ins-card', 'data-ins-editor-card': true, 'data-ins-revision': typeof doc.revision === 'string' ? doc.revision : '' },
      h('div', { className: 'dshws-ins-meta' },
        h('span', null, tr('原件：', 'Original: '), h('code', { 'data-ins-path': true }, typeof doc.path === 'string' ? doc.path : '')),
        h('span', null, tr('版本：', 'Revision: '), h('code', { title: typeof doc.revision === 'string' ? doc.revision : '' }, shortRevision(doc.revision))),
        doc.exists === false ? h('span', { className: 'dshws-ins-pill', 'data-tone': 'muted' }, tr('尚未创建', 'Not created')) : null,
        ackNeeded ? h('span', { className: 'dshws-ins-pill', 'data-tone': 'warn' }, tr('影响多个实例前需确认', 'Impact confirmation required')) : null,
        doc.modifiedAt ? h('span', null, tr('修改时间：', 'Modified: ') + doc.modifiedAt) : null)
      ,
      conflict ? h('div', { role: 'alert', className: 'dshws-ins-conflict', 'data-ins-conflict': true },
        h('strong', null, tr('原件已被修改，未覆盖', 'Original changed; not overwritten')),
        h('p', null, conflict.message),
        h('p', { className: 'dshws-ins-muted' }, tr('你的草稿仍保留在编辑框中。请使用下方「重新读取最新原件」，确认内容后再保存。', 'Your draft is still in the editor. Use “Reload latest original” below, review the content, then save.'))) : null
      ,
      h('label', { className: 'dshws-ins-field' },
        h('span', null, tr('指令内容', 'Instruction content')),
        h('textarea', {
          className: 'dshws-textarea dshws-ins-editor',
          'data-ins-editor': true,
          value: draft,
          disabled: saving,
          spellCheck: false,
          'aria-label': tr('指令内容', 'Instruction content'),
          'aria-invalid': conflict ? true : undefined,
          onChange: function (e) {
            setDraft(e.target.value)
            setAck(null)
            setFeedback(null)
          },
        }))
      ,
      h('div', { className: 'dshws-ins-meta' },
        h('span', { 'data-ins-role': 'char-count' }, tr(draft.length + ' 字符', draft.length + ' characters')),
        isDirty ? h('span', { className: 'dshws-ins-pill', 'data-tone': 'warn', 'data-ins-role': 'dirty' }, tr('未保存的草稿', 'Unsaved draft')) : h('span', { className: 'dshws-ins-pill', 'data-tone': 'muted', 'data-ins-role': 'clean' }, tr('与原件一致', 'In sync with original')),
        saving ? h('span', { role: 'status' }, tr('正在保存…', 'Saving…')) : null)
      ,
      ack ? h('div', { className: 'dshws-ins-confirm', role: 'region', 'aria-label': tr('确认修改影响', 'Confirm edit impact'), 'data-ins-ack': true },
        h('strong', null, tr('确认修改共享项目原件？', 'Edit this shared project original?')),
        h('p', { 'data-ins-ack-notice': true }, impactNotice(ack)),
        affectedOf(ack).length > 0 ? h('ul', { className: 'dshws-ins-affected' },
          affectedOf(ack).map(function (r) {
            return h('li', { key: r.id, 'data-ins-affected': r.id }, r.name + ' ', h('code', null, '(' + r.id + ')'), r.self ? ' · ' + tr('当前实例', 'this instance') : '')
          })) : null,
        h('p', { className: 'dshws-ins-muted' }, tr('确认后才会写入项目原件；其他使用该目录的实例也会读到新内容。', 'Nothing is written until you confirm. Other instances using this directory will also read the new content.')),
        h('div', { className: 'dshws-ins-actions' },
          h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-ins-action': 'confirm-save', disabled: saving,
            onClick: function () { return save(true) },
          }, saving ? tr('保存中…', 'Saving…') : tr('确认影响并保存', 'Confirm impact and save')),
          h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-ins-action': 'cancel-ack', disabled: saving,
            onClick: function () { setAck(null) },
          }, tr('取消', 'Cancel')))) : null
      ,
      h('div', { className: 'dshws-ins-actions' },
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-ins-action': 'save', disabled: !canSave,
          onClick: function () { return save(false) },
        }, saving ? tr('保存中…', 'Saving…') : tr('保存原件', 'Save original')),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-ins-action': 'reload', disabled: saving || docLoading,
          onClick: onReloadClick,
        }, reloadLabel),
        conflict ? h('span', { className: 'dshws-ins-muted' }, tr('冲突未解决前不能保存。', 'Saving is disabled until the conflict is resolved.')) : null)) : null
    ,
    h('p', { className: 'dshws-ins-hint' }, tr('保存用户指令只影响本实例；修改项目原件前会列出受影响的实例并要求确认。原件在其他入口被改动时会拒绝覆盖，不会在未确认时写盘。', 'Saving user instructions affects only this instance. Editing a project original lists every affected instance and asks for confirmation. If the original changed elsewhere, the overwrite is refused and nothing is written without confirmation.'))
  )
}

/* Configuration sync / diff / backup rollback panel (embedded classic-script fragment).
 *
 * Contract: lead inlines this file inside lib/client.js factory, where React,
 * h (= React.createElement) and roleText(zh, en) already exist. Nothing is
 * imported or exported and no globals are created.
 *
 * Component: ConfigSyncPanel({ request, spaceId, spaces })
 *   POST /center-sync with center-sync.js request fields:
 *     preview:  { sourceId, targetIds, action:'preview', fields?, names?, includeData?, overwrite? }
 *     apply:    { sourceId, targetIds, action:'apply', fields?, names?, includeData?, overwrite? }
 *     rollback: { action:'rollback', backupId? }
 *   GET /resource-center is used only as a fallback to learn workspace names when
 *   spaces was not supplied. In a workspace, targetIds is always [spaceId].
 *   Diffs contain paths and change kinds only; values, secrets and raw config are
 *   never rendered. Applying and rolling back both require an explicit confirmation.
 */
function ConfigSyncPanel(props) {
  'use strict'

  props = props || {}
  var tr = roleText
  var requestRef = React.useRef(props.request)
  requestRef.current = props.request
  var aliveRef = React.useRef(true)
  var lockRef = React.useRef(false)
  var seqRef = React.useRef(0)
  var radioName = React.useId() + '-sync-mode'
  var spaceId = props.spaceId === undefined || props.spaceId === null ? '' : String(props.spaceId).trim()
  var spaceMode = !!spaceId && spaceId !== 'main'

  var serverSpacesState = React.useState([])
  var serverSpaces = serverSpacesState[0], setServerSpaces = serverSpacesState[1]
  var spacesLoadingState = React.useState(false)
  var spacesLoading = spacesLoadingState[0], setSpacesLoading = spacesLoadingState[1]
  var sourceState = React.useState('main')
  var sourceId = sourceState[0], setSourceId = sourceState[1]
  var targetsState = React.useState(function () { return spaceMode ? [spaceId] : [] })
  var targetIds = targetsState[0], setTargetIds = targetsState[1]
  var syncModeState = React.useState('selective')
  var syncMode = syncModeState[0], setSyncMode = syncModeState[1]
  var includeDataState = React.useState(false)
  var includeData = includeDataState[0], setIncludeData = includeDataState[1]
  var namesState = React.useState('')
  var namesText = namesState[0], setNamesText = namesState[1]
  var previewState = React.useState(null)
  var preview = previewState[0], setPreview = previewState[1]
  var overridesState = React.useState({})
  var overrides = overridesState[0], setOverrides = overridesState[1]
  var previewErrorState = React.useState('')
  var previewError = previewErrorState[0], setPreviewError = previewErrorState[1]
  var busyState = React.useState('')
  var busy = busyState[0], setBusy = busyState[1]
  var feedbackState = React.useState(null)
  var feedback = feedbackState[0], setFeedback = feedbackState[1]
  var confirmState = React.useState(null)
  var confirm = confirmState[0], setConfirm = confirmState[1]
  var rollbackIdState = React.useState('')
  var rollbackId = rollbackIdState[0], setRollbackId = rollbackIdState[1]
  var lastBackupState = React.useState('')
  var lastBackupId = lastBackupState[0], setLastBackupId = lastBackupState[1]

  var SYNC_CSS = [
    '.dshws-sync-root{display:grid;grid-template-columns:minmax(0,1fr);gap:14px;align-content:start}',
    '.dshws-sync-root .dshws-sync-head{gap:12px;align-items:flex-start}',
    '.dshws-sync-root .dshws-sync-head h2{font-size:22px}',
    '.dshws-sync-root .dshws-sync-head h3{font-size:13.5px;font-weight:600;margin:0;color:var(--hall-text,#f3f4f6)}',
    '.dshws-sync-root .dshws-sync-context{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}',
    '.dshws-sync-root code{font:11.5px/1.5 var(--hall-mono,Consolas,monospace);overflow-wrap:anywhere}',
    '.dshws-sync-root .dshws-sync-card,.dshws-sync-root .dshws-sync-preview{display:grid;gap:12px;padding:14px 16px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:10px;background:var(--hall-surface,#161922);min-width:0}',
    '.dshws-sync-root .dshws-sync-preview-head,.dshws-sync-root .dshws-sync-plan-head{display:flex;flex-wrap:wrap;align-items:flex-start;justify-content:space-between;gap:8px 14px}',
    '.dshws-sync-root .dshws-sync-preview-head p{margin:4px 0 0}',
    '.dshws-sync-root .dshws-sync-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:10px;align-items:start}',
    '.dshws-sync-root .dshws-sync-field{display:grid;gap:4px;min-width:0;font-size:12px;font-weight:500;color:var(--hall-muted,#9ca3af)}',
    '.dshws-sync-root .dshws-sync-field .dshws-select,.dshws-sync-root .dshws-sync-field .dshws-input{width:100%;box-sizing:border-box}',
    '.dshws-sync-root .dshws-sync-fieldset{border:0;margin:0;padding:0;min-width:0}',
    '.dshws-sync-root .dshws-sync-fieldset>legend{padding:0;margin-bottom:5px;font-size:12px;font-weight:500;color:var(--hall-muted,#9ca3af)}',
    '.dshws-sync-root .dshws-sync-target-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,180px),1fr));gap:6px}',
    '.dshws-sync-root .dshws-sync-check{display:flex;align-items:flex-start;gap:8px;min-height:28px;padding:6px 9px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:7px;background:var(--hall-control,#1c202c);font-size:12.5px;line-height:1.5;color:var(--hall-text,#f3f4f6);cursor:pointer;overflow-wrap:anywhere}',
    '.dshws-sync-root .dshws-sync-check[data-checked="true"]{background:var(--hall-selection,rgba(59,130,246,.12));border-color:var(--hall-ring,#3b82f6)}',
    '.dshws-sync-root .dshws-sync-check input{margin-top:3px;flex:0 0 auto}',
    '.dshws-sync-root .dshws-sync-check code{color:var(--hall-muted,#9ca3af);font-size:11px}',
    '.dshws-sync-root .dshws-sync-fixed{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;padding:8px 10px;border-radius:7px;background:var(--hall-control,#1c202c);font-size:12.5px;line-height:1.55}',
    '.dshws-sync-root .dshws-sync-mode-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:8px}',
    '.dshws-sync-root .dshws-sync-mode{display:flex;align-items:flex-start;gap:8px;padding:9px 10px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:7px;background:var(--hall-control,#1c202c);cursor:pointer;min-height:28px}',
    '.dshws-sync-root .dshws-sync-mode[data-checked="true"]{background:var(--hall-selection,rgba(59,130,246,.12));border-color:var(--hall-ring,#3b82f6)}',
    '.dshws-sync-root .dshws-sync-mode input{margin-top:3px;flex:0 0 auto}',
    '.dshws-sync-root .dshws-sync-mode>span{display:grid;gap:2px;min-width:0}',
    '.dshws-sync-root .dshws-sync-mode strong{font-size:12.5px;font-weight:600;color:var(--hall-text,#f3f4f6)}',
    '.dshws-sync-root .dshws-sync-mode span span{font-size:12px;line-height:1.5;color:var(--hall-muted,#9ca3af)}',
    '.dshws-sync-root .dshws-sync-options{display:grid;gap:8px}',
    '.dshws-sync-root .dshws-sync-details{font-size:12px;color:var(--hall-muted,#9ca3af)}',
    '.dshws-sync-root .dshws-sync-details summary{cursor:pointer;min-height:26px;display:flex;align-items:center;color:var(--hall-text,#f3f4f6)}',
    '.dshws-sync-root .dshws-sync-details[open] summary{margin-bottom:6px}',
    '.dshws-sync-root .dshws-sync-muted{font-size:12px;line-height:1.55;color:var(--hall-muted,#9ca3af)}',
    '.dshws-sync-root .dshws-sync-actions{display:flex;flex-wrap:wrap;align-items:center;gap:6px}',
    '.dshws-sync-root .dshws-sync-pill{display:inline-flex;align-items:center;max-width:100%;padding:1px 8px;border-radius:999px;border:1px solid var(--hall-line,rgba(148,163,184,.22));font-size:11.5px;font-weight:500;line-height:1.55;white-space:normal;overflow-wrap:anywhere}',
    '.dshws-sync-root .dshws-sync-pill[data-tone="ok"]{color:var(--hall-text,#f3f4f6);background:var(--hall-success,rgba(22,163,74,.12))}',
    '.dshws-sync-root .dshws-sync-pill[data-tone="accent"]{color:var(--hall-text,#f3f4f6);background:var(--hall-selection,rgba(59,130,246,.12))}',
    '.dshws-sync-root .dshws-sync-pill[data-tone="warn"]{color:var(--hall-text,#f3f4f6);background:var(--hall-attention,rgba(217,119,6,.12))}',
    '.dshws-sync-root .dshws-sync-pill[data-tone="bad"]{color:var(--hall-danger,#ef4444);background:var(--hall-error,rgba(220,38,38,.10))}',
    '.dshws-sync-root .dshws-sync-pill[data-tone="muted"]{color:var(--hall-muted,#9ca3af)}',
    '.dshws-sync-root .dshws-sync-counts{display:flex;flex-wrap:wrap;gap:6px}',
    '.dshws-sync-root .dshws-sync-toolbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding-top:8px;border-top:1px solid var(--hall-line,rgba(148,163,184,.22))}',
    '.dshws-sync-root .dshws-sync-plan{display:grid;gap:10px;padding-top:10px;border-top:1px solid var(--hall-line,rgba(148,163,184,.22));min-width:0}',
    '.dshws-sync-root .dshws-sync-plan:first-of-type{border-top:0;padding-top:0}',
    '.dshws-sync-root .dshws-sync-plan-title{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;min-width:0}',
    '.dshws-sync-root .dshws-sync-plan-title strong{font-size:13.5px;font-weight:600;color:var(--hall-text,#f3f4f6);overflow-wrap:anywhere}',
    '.dshws-sync-root .dshws-sync-items{display:grid;gap:8px}',
    '.dshws-sync-root .dshws-sync-item{display:grid;gap:7px;padding:10px 12px;border-radius:8px;background:var(--hall-control,#1c202c);min-width:0}',
    '.dshws-sync-root .dshws-sync-item-head{display:flex;flex-wrap:wrap;align-items:center;gap:5px 8px}',
    '.dshws-sync-root .dshws-sync-item-head strong{font-size:12.5px;font-weight:600;color:var(--hall-text,#f3f4f6);overflow-wrap:anywhere}',
    '.dshws-sync-root .dshws-sync-item-head code{color:var(--hall-muted,#9ca3af)}',
    '.dshws-sync-root .dshws-sync-fields{display:grid;gap:4px}',
    '.dshws-sync-root .dshws-sync-field-row{display:flex;flex-wrap:wrap;align-items:center;gap:5px 8px;min-height:26px;font-size:12px;line-height:1.5}',
    '.dshws-sync-root .dshws-sync-field-row input[type="checkbox"]{margin:0;flex:0 0 auto}',
    '.dshws-sync-root .dshws-sync-field-row code{padding:1px 5px;border-radius:4px;background:var(--hall-surface,#161922);color:var(--hall-text,#f3f4f6)}',
    '.dshws-sync-root .dshws-sync-empty-inline{padding:10px 12px;border:1px dashed var(--hall-line,rgba(148,163,184,.24));border-radius:8px;font-size:12px;line-height:1.55;color:var(--hall-muted,#9ca3af)}',
    '.dshws-sync-root .dshws-sync-apply{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding-top:10px;border-top:1px solid var(--hall-line,rgba(148,163,184,.22))}',
    '.dshws-sync-root .dshws-sync-confirm{display:grid;gap:8px;padding:10px 12px;border-radius:8px;background:var(--hall-attention,rgba(217,119,6,.12));border:1px solid rgba(217,119,6,.28);font-size:12.5px;line-height:1.55;color:var(--hall-text,#f3f4f6)}',
    '.dshws-sync-root .dshws-sync-confirm strong{font-size:13px}',
    '.dshws-sync-root .dshws-sync-confirm p{margin:0}',
    '.dshws-sync-root .dshws-sync-alert{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;font-size:12.5px;line-height:1.55}',
    '.dshws-sync-root .dshws-sync-feedback{font-size:12.5px;line-height:1.55;overflow-wrap:anywhere}',
    '.dshws-sync-root .dshws-sync-feedback-body{display:grid;gap:6px}',
    '.dshws-sync-root .dshws-sync-outcomes{margin:0;padding-inline-start:20px;display:grid;gap:3px;font-size:12px}',
    '.dshws-sync-root .dshws-sync-rollback-row{display:flex;flex-wrap:wrap;align-items:flex-end;gap:8px}',
    '.dshws-sync-root .dshws-sync-rollback-row .dshws-sync-field{flex:1 1 280px}',
    '.dshws-sync-root .dshws-sync-hint{margin:0;font-size:12px;line-height:1.6;color:var(--hall-muted,#9ca3af)}',
    '@media (max-width:620px){.dshws-sync-root .dshws-sync-card,.dshws-sync-root .dshws-sync-preview{padding:12px}.dshws-sync-root .dshws-sync-actions .dshws-btn{flex:1 1 auto}}',
    '@media (prefers-reduced-motion:reduce){.dshws-sync-root *{transition:none!important}}',
  ].join('\n')

  React.useEffect(function () {
    aliveRef.current = true
    var req = requestRef.current
    var propHasSpaces = Array.isArray(props.spaces)
      ? props.spaces.length > 0
      : (props.spaces && typeof props.spaces === 'object' && Object.keys(props.spaces).length > 0)
    if (!propHasSpaces && typeof req === 'function') {
      setSpacesLoading(true)
      Promise.resolve().then(function () { return req('/resource-center') }).then(function (raw) {
        if (!aliveRef.current) return
        var res = normalizeResponse(raw)
        if (res && res.ok !== false && Array.isArray(res.spaces)) setServerSpaces(normalizeSpaces(res.spaces))
      }).catch(function () { /* Workspace names are optional; sync requests still validate IDs. */ }).then(function () {
        if (aliveRef.current) setSpacesLoading(false)
      })
    }
    return function () {
      aliveRef.current = false
      seqRef.current++
      lockRef.current = false
    }
  }, [])

  React.useEffect(function () {
    seqRef.current++
    lockRef.current = false
    setSourceId('main')
    setTargetIds(spaceMode ? [spaceId] : [])
    setSyncMode('selective')
    setIncludeData(false)
    setNamesText('')
    setPreview(null)
    setOverrides({})
    setPreviewError('')
    setBusy('')
    setFeedback(null)
    setConfirm(null)
    setRollbackId('')
    setLastBackupId('')
  }, [spaceId, spaceMode])

  function normalizeResponse(res) {
    if (!res || typeof res !== 'object' || Array.isArray(res)) return res
    if (res.data && typeof res.data === 'object' && !Array.isArray(res.data) &&
      res.targets === undefined && res.rows === undefined && res.spaces === undefined && res.summary === undefined) {
      var out = Object.assign({}, res.data)
      if (out.ok === undefined && typeof res.ok === 'boolean') out.ok = res.ok
      if (res.error && out.error === undefined) out.error = res.error
      return out
    }
    return res
  }

  function errorText(e, fallback) {
    if (e && typeof e === 'object' && typeof e.message === 'string' && e.message) return e.message
    if (typeof e === 'string' && e) return e
    return fallback
  }

  function normalizeSpaces(input) {
    var out = []
    var seen = {}
    function push(id, name, raw) {
      if (id === undefined || id === null) return
      var key = String(id).trim()
      if (!key || seen[key] || key === 'main' || key === 'pool' || key === 'blank' || key === 'default') return
      seen[key] = true
      var item = { id: key, name: typeof name === 'string' && name ? name : key }
      if (raw && raw.archived === true) item.archived = true
      out.push(item)
    }
    if (Array.isArray(input)) {
      for (var i = 0; i < input.length; i++) {
        var item = input[i]
        if (!item) continue
        if (typeof item === 'string') push(item, item)
        else if (typeof item === 'object') push(item.id !== undefined ? item.id : item.spaceId, item.name || item.spaceName || item.title, item)
      }
    } else if (input && typeof input === 'object') {
      var keys = Object.keys(input)
      for (var k = 0; k < keys.length; k++) {
        var key = keys[k], value = input[key]
        if (value && typeof value === 'object') push(value.id !== undefined ? value.id : key, value.name || value.spaceName || value.title || key, value)
        else if (typeof value === 'string') push(key, value)
        else push(key, key)
      }
    }
    return out
  }

  var spaceMap = new Map()
  function addSpace(item) {
    if (!item || !item.id || spaceMap.has(item.id)) return
    spaceMap.set(item.id, item)
  }
  var propSpaces = normalizeSpaces(props.spaces)
  for (var ps = 0; ps < propSpaces.length; ps++) addSpace(propSpaces[ps])
  for (var ss = 0; ss < serverSpaces.length; ss++) addSpace(serverSpaces[ss])
  if (spaceMode) addSpace({ id: spaceId, name: spaceId })

  function sourceLabel(id) {
    var key = id === undefined || id === null ? '' : String(id)
    if (key === 'main') return tr('主界面', 'Main')
    if (key === 'default' || key === 'pool' || key === 'public') return tr('公共默认', 'Public default')
    if (key === 'blank' || key === 'empty' || key === 'none') return tr('空白起点', 'Blank baseline')
    var found = spaceMap.get(key)
    return found ? found.name : (key || tr('未知来源', 'Unknown source'))
  }

  function spaceLabel(id) {
    var key = id === undefined || id === null ? '' : String(id)
    if (key === 'main') return tr('主界面', 'Main')
    var found = spaceMap.get(key)
    return found ? found.name : (key || tr('未命名空间', 'Unnamed workspace'))
  }

  var sourceOptions = [
    { id: 'main', label: tr('主界面', 'Main') },
    { id: 'default', label: tr('公共默认', 'Public default') },
    { id: 'blank', label: tr('空白起点', 'Blank baseline') },
  ]
  spaceMap.forEach(function (sp, id) {
    if (id !== spaceId && sp.archived !== true) sourceOptions.push({ id: id, label: sp.name || id })
  })
  if (!sourceOptions.some(function (o) { return o.id === sourceId })) sourceOptions.push({ id: sourceId, label: sourceLabel(sourceId) })

  var targetOptions = []
  spaceMap.forEach(function (sp, id) {
    if (id === 'main' || sp.archived === true) return
    if (id === sourceId && sourceId !== spaceId) return
    targetOptions.push({ id: id, name: sp.name || id })
  })

  var effectiveTargetIds = spaceMode
    ? [spaceId]
    : targetIds.filter(function (id) { return targetOptions.some(function (t) { return t.id === id }) })

  function parseNamesInput() {
    var out = []
    var parts = String(namesText || '').split(/[,，\n]/)
    for (var i = 0; i < parts.length; i++) {
      var v = parts[i].trim()
      if (v && out.indexOf(v) === -1) out.push(v)
    }
    return out
  }

  function fieldSelectable(field) {
    return !!field && field.protected !== true && field.change !== 'protected' && ['add', 'modify', 'remove'].indexOf(field.change) >= 0
  }

  function slugOf(item) {
    var id = item && item.id !== undefined && item.id !== null ? String(item.id) : ''
    return id + (item && item.label ? '/' + String(item.label) : '')
  }

  function selectorFor(item, field) {
    var path = field && field.path !== undefined && field.path !== null ? String(field.path) : ''
    return String(item.group) + ':' + slugOf(item) + (path ? '#' + path : '')
  }

  function isFieldChecked(item, field, ov) {
    var selector = selectorFor(item, field)
    if (Object.prototype.hasOwnProperty.call(ov, selector)) return ov[selector] === true
    return field.selected === true
  }

  function selectedSelectors(pv, ov) {
    var out = [], seen = Object.create(null)
    if (!pv || !Array.isArray(pv.targets)) return out
    for (var ti = 0; ti < pv.targets.length; ti++) {
      var plan = pv.targets[ti]
      var items = plan && Array.isArray(plan.items) ? plan.items : []
      for (var ii = 0; ii < items.length; ii++) {
        var item = items[ii]
        var fields = item && Array.isArray(item.fields) ? item.fields : []
        for (var fi = 0; fi < fields.length; fi++) {
          var field = fields[fi]
          if (!fieldSelectable(field) || !isFieldChecked(item, field, ov)) continue
          var selector = selectorFor(item, field)
          if (!seen[selector]) { seen[selector] = true; out.push(selector) }
        }
      }
    }
    return out
  }

  function allSelectableSelectors(pv) {
    var out = [], seen = Object.create(null)
    if (!pv || !Array.isArray(pv.targets)) return out
    for (var ti = 0; ti < pv.targets.length; ti++) {
      var plan = pv.targets[ti]
      var items = plan && Array.isArray(plan.items) ? plan.items : []
      for (var ii = 0; ii < items.length; ii++) {
        var item = items[ii]
        var fields = item && Array.isArray(item.fields) ? item.fields : []
        for (var fi = 0; fi < fields.length; fi++) {
          var field = fields[fi]
          if (!fieldSelectable(field)) continue
          var selector = selectorFor(item, field)
          if (!seen[selector]) { seen[selector] = true; out.push(selector) }
        }
      }
    }
    return out
  }

  function previewHasChanges(pv) {
    if (!pv) return false
    if (pv.summary && typeof pv.summary.changes === 'number') return pv.summary.changes > 0
    return Array.isArray(pv.targets) && pv.targets.some(function (t) { return t && t.status === 'ready' })
  }

  var selectedFields = preview && syncMode === 'selective' ? selectedSelectors(preview, overrides) : []
  var selectedCount = selectedFields.length
  var hasChanges = previewHasChanges(preview)
  var canApply = !!preview && hasChanges && (syncMode === 'overwrite' || selectedCount > 0)

  function clearPreviewForChange() {
    setPreview(null)
    setOverrides({})
    setPreviewError('')
    setConfirm(null)
    setFeedback(null)
  }

  function changeSource(value) {
    if (busy || value === sourceId) return
    setSourceId(value)
    if (!spaceMode) {
      setTargetIds(function (list) { return list.filter(function (id) { return id !== value }) })
    }
    clearPreviewForChange()
  }

  function toggleTarget(id, checked) {
    if (busy || spaceMode) return
    setTargetIds(function (list) {
      var has = list.indexOf(id) >= 0
      if (checked === true && !has) return list.concat([id])
      if (checked === false && has) return list.filter(function (x) { return x !== id })
      return list
    })
    clearPreviewForChange()
  }

  function changeMode(next) {
    if (busy || next === syncMode) return
    setSyncMode(next === 'overwrite' ? 'overwrite' : 'selective')
    clearPreviewForChange()
  }

  function changeIncludeData(checked) {
    if (busy) return
    setIncludeData(checked === true)
    clearPreviewForChange()
  }

  function changeNames(value) {
    if (busy) return
    setNamesText(value)
    clearPreviewForChange()
  }

  function toggleSelector(selector, checked) {
    if (busy) return
    setOverrides(function (prev) {
      var next = Object.assign({}, prev)
      next[selector] = checked === true
      return next
    })
    setConfirm(null)
    setFeedback(null)
  }

  function selectAllFields(flag) {
    if (busy || !preview || syncMode !== 'selective') return
    var all = allSelectableSelectors(preview)
    var next = {}
    for (var i = 0; i < all.length; i++) next[all[i]] = flag === true
    setOverrides(next)
    setConfirm(null)
    setFeedback(null)
  }

  function basePayload(action) {
    var payload = { sourceId: sourceId, targetIds: effectiveTargetIds.slice(), action: action }
    var names = parseNamesInput()
    if (names.length) payload.names = names
    return payload
  }

  function buildPreviewPayload() {
    var payload = basePayload('preview')
    if (syncMode === 'overwrite') {
      payload.overwrite = true
      payload.includeData = includeData === true
    } else if (preview) {
      payload.fields = selectedFields.slice()
    } else {
      payload.includeData = includeData === true
    }
    return payload
  }

  function buildApplyPayload() {
    var payload = basePayload('apply')
    if (syncMode === 'overwrite') {
      payload.overwrite = true
      payload.includeData = includeData === true
    } else {
      payload.fields = selectedFields.slice()
    }
    return payload
  }

  async function runPreview() {
    if (lockRef.current || busy) return
    setConfirm(null)
    setFeedback(null)
    setPreviewError('')
    var req = requestRef.current
    if (typeof req !== 'function') {
      setPreviewError(tr('缺少请求函数，无法读取差异。', 'Request function is unavailable; differences cannot be loaded.'))
      return
    }
    if (!sourceId) {
      setPreviewError(tr('请选择来源。', 'Choose a source.'))
      return
    }
    if (!effectiveTargetIds.length) {
      setPreviewError(tr('请先选择至少一个目标空间。', 'Select at least one target workspace first.'))
      return
    }
    var payload = buildPreviewPayload()
    lockRef.current = true
    setBusy('preview')
    try {
      var res = normalizeResponse(await req('/center-sync', payload))
      if (!aliveRef.current) return
      if (!res || res.ok !== true || !Array.isArray(res.targets) || (res.action && res.action !== 'preview')) {
        setPreview(null)
        setOverrides({})
        setPreviewError((res && typeof res.error === 'string' && res.error) || tr('生成差异失败，请重试。', 'Could not generate differences. Try again.'))
        return
      }
      setPreview(res)
      setOverrides({})
      setPreviewError('')
      setConfirm(null)
    } catch (e) {
      if (aliveRef.current) {
        setPreview(null)
        setOverrides({})
        setPreviewError(errorText(e, tr('生成差异失败，请重试。', 'Could not generate differences. Try again.')))
      }
    } finally {
      lockRef.current = false
      if (aliveRef.current) setBusy('')
    }
  }

  function askApply() {
    if (lockRef.current || busy || !preview || !canApply) return
    var payload = buildApplyPayload()
    if (!payload.targetIds.length) return
    setFeedback(null)
    setConfirm({
      kind: 'apply',
      payload: payload,
      mode: syncMode,
      targetIds: payload.targetIds.slice(),
      fieldCount: syncMode === 'selective' ? selectedCount : null,
    })
  }

  async function confirmApply() {
    if (lockRef.current || !confirm || confirm.kind !== 'apply') return
    var req = requestRef.current
    if (typeof req !== 'function') {
      setFeedback({ kind: 'error', text: tr('缺少请求函数，无法应用同步。', 'Request function is unavailable; the sync cannot be applied.') })
      return
    }
    var payload = confirm.payload
    lockRef.current = true
    setBusy('apply')
    setFeedback(null)
    try {
      var res = normalizeResponse(await req('/center-sync', payload))
      if (!aliveRef.current) return
      if (!res || res.ok !== true || (res.action && res.action !== 'apply')) {
        var failId = res && typeof res.backupId === 'string' && res.backupId ? res.backupId : ''
        if (failId) setRollbackId(failId)
        setFeedback({
          kind: 'error',
          text: ((res && typeof res.error === 'string' && res.error) || tr('同步失败，未确认完成。', 'Sync failed; completion was not confirmed.')) + (failId ? ' · ' + tr('备份编号：', 'Backup ID: ') + failId : ''),
          targets: res && Array.isArray(res.targets) ? res.targets : undefined,
        })
        setConfirm(null)
        return
      }
      var backupId = typeof res.backupId === 'string' && res.backupId ? res.backupId : ''
      if (backupId) {
        setLastBackupId(backupId)
        setRollbackId(backupId)
      }
      var applied = res.summary && typeof res.summary.applied === 'number'
        ? res.summary.applied
        : (Array.isArray(res.targets) ? res.targets.filter(function (t) { return t && t.status === 'applied' }).length : 0)
      var unchanged = res.summary && typeof res.summary.unchanged === 'number' ? res.summary.unchanged : 0
      var msg
      if (res.changed === false) msg = tr('没有需要应用的更改。', 'Nothing needed to be applied.')
      else if (backupId) msg = tr('同步完成：已应用到 ' + applied + ' 个目标，' + unchanged + ' 个未变更。备份编号：', 'Sync complete: applied to ' + applied + ' target(s), ' + unchanged + ' unchanged. Backup ID: ') + backupId
      else msg = tr('同步完成。', 'Sync complete.')
      setFeedback({ kind: 'ok', text: msg, backupId: backupId, targets: res.targets, applied: applied, unchanged: unchanged })
      setPreview(null)
      setOverrides({})
      setPreviewError('')
      setConfirm(null)
    } catch (e) {
      if (aliveRef.current) {
        setFeedback({ kind: 'error', text: errorText(e, tr('同步请求失败。', 'The sync request failed.')) })
        setConfirm(null)
      }
    } finally {
      lockRef.current = false
      if (aliveRef.current) setBusy('')
    }
  }

  function askRollback(idOverride) {
    if (lockRef.current || busy) return
    var id = idOverride !== undefined && idOverride !== null ? String(idOverride).trim() : String(rollbackId || '').trim()
    if (idOverride !== undefined && idOverride !== null) setRollbackId(id)
    setFeedback(null)
    setConfirm({ kind: 'rollback', backupId: id })
  }

  async function confirmRollback() {
    if (lockRef.current || !confirm || confirm.kind !== 'rollback') return
    var req = requestRef.current
    if (typeof req !== 'function') {
      setFeedback({ kind: 'error', text: tr('缺少请求函数，无法回滚。', 'Request function is unavailable; rollback is not possible.') })
      return
    }
    var payload = { action: 'rollback' }
    if (confirm.backupId) payload.backupId = confirm.backupId
    lockRef.current = true
    setBusy('rollback')
    setFeedback(null)
    try {
      var res = normalizeResponse(await req('/center-sync', payload))
      if (!aliveRef.current) return
      if (!res || res.ok !== true || (res.action && res.action !== 'rollback')) {
        setFeedback({
          kind: 'error',
          text: (res && typeof res.error === 'string' && res.error) || tr('回滚失败，未确认恢复。', 'Rollback failed; restoration was not confirmed.'),
          targets: res && Array.isArray(res.targets) ? res.targets : undefined,
        })
        setConfirm(null)
        return
      }
      var restored = typeof res.restoredCount === 'number' ? res.restoredCount : 0
      setFeedback({
        kind: 'ok',
        text: tr('回滚完成：已恢复 ' + restored + ' 个目标。', 'Rollback complete: restored ' + restored + ' target(s).'),
        targets: res.targets,
        rollback: true,
      })
      if (confirm.backupId && lastBackupId === confirm.backupId) setLastBackupId('')
      setPreview(null)
      setOverrides({})
      setPreviewError('')
      setConfirm(null)
    } catch (e) {
      if (aliveRef.current) {
        setFeedback({ kind: 'error', text: errorText(e, tr('回滚请求失败。', 'The rollback request failed.')) })
        setConfirm(null)
      }
    } finally {
      lockRef.current = false
      if (aliveRef.current) setBusy('')
    }
  }

  function cancelConfirm() {
    if (busy) return
    setConfirm(null)
  }

  function groupLabel(group) {
    var map = {
      appSettings: tr('通用设置', 'App settings'),
      pluginConfig: tr('插件配置', 'Plugin config'),
      pluginData: tr('插件数据', 'Plugin data'),
      presets: tr('预设文件', 'Preset files'),
      context: tr('提示词与指令', 'Prompts & instructions'),
      templates: tr('模板', 'Templates'),
      prompts: tr('提示词方案', 'Prompt palette'),
      favorites: tr('模型收藏', 'Model favorites'),
    }
    return map[group] || String(group || '')
  }

  function changeLabel(change) {
    if (change === 'add') return tr('新增', 'Add')
    if (change === 'modify') return tr('修改', 'Modify')
    if (change === 'remove') return tr('移除', 'Remove')
    if (change === 'protected') return tr('受保护（不复制）', 'Protected (not copied)')
    if (change === 'same') return tr('一致', 'Same')
    return String(change || tr('未报告', 'Not reported'))
  }

  function changeTone(change) {
    if (change === 'add') return 'ok'
    if (change === 'modify') return 'accent'
    if (change === 'remove' || change === 'protected') return change === 'protected' ? 'warn' : 'bad'
    return 'muted'
  }

  function planStatusLabel(status) {
    if (status === 'ready') return tr('有变更', 'Changes')
    if (status === 'unchanged') return tr('无变更', 'No changes')
    return String(status || tr('未报告', 'Not reported'))
  }

  function reasonText(reason) {
    if (reason === 'same-source') return tr('来源与目标相同，不执行同步。', 'Source and target are the same; nothing is synced.')
    if (reason === 'no-matching-items') return tr('没有符合名称过滤或所选字段的项。', 'No items match the name filter or selected fields.')
    return typeof reason === 'string' ? reason : ''
  }

  function outcomeLabel(status) {
    if (status === 'restored') return tr('已恢复', 'Restored')
    if (status === 'unchanged') return tr('未变化', 'Unchanged')
    if (status === 'conflict') return tr('冲突', 'Conflict')
    if (status === 'applied') return tr('已应用', 'Applied')
    if (status === 'failed') return tr('失败', 'Failed')
    return String(status || tr('未报告', 'Not reported'))
  }

  function num(value) {
    return typeof value === 'number' && isFinite(value) ? value : 0
  }

  function pill(text, tone, role) {
    return h('span', { className: 'dshws-sync-pill', 'data-tone': tone || 'muted', 'data-sync-role': role || undefined }, text)
  }

  function renderTargetOptions() {
    if (spaceMode) {
      return h('div', { className: 'dshws-sync-fixed', 'data-sync-fixed-target': spaceId },
        h('strong', null, spaceLabel(spaceId)),
        h('span', { className: 'dshws-sync-muted' }, tr('空间设置内只允许拉取到当前空间，不能选择其他目标。', 'Workspace settings can only pull into this workspace; other targets cannot be selected.')))
    }
    if (spacesLoading && targetOptions.length === 0) {
      return h('div', { role: 'status', className: 'dshws-sync-muted', 'data-sync-spaces-loading': true }, tr('正在读取工作空间列表…', 'Loading workspaces…'))
    }
    if (!targetOptions.length) {
      return h('div', { className: 'dshws-sync-empty-inline', role: 'status', 'data-sync-targets-empty': true },
        tr('暂无可作为目标的普通空间；主界面不能作为同步目标。', 'No target workspaces are available; Main cannot be a sync target.'))
    }
    return h(React.Fragment, null,
      h('div', { className: 'dshws-sync-target-list' }, targetOptions.map(function (t) {
        var checked = targetIds.indexOf(t.id) >= 0
        return h('label', { key: t.id, className: 'dshws-sync-check', 'data-checked': checked ? 'true' : 'false' },
          h('input', {
            type: 'checkbox',
            'data-sync-target': t.id,
            checked: checked,
            disabled: !!busy,
            onChange: function (e) { toggleTarget(t.id, e.target.checked) },
          }),
          h('span', null, t.name, t.name !== t.id ? h('span', null, ' ', h('code', null, t.id)) : null))
      })),
      targetIds.length === 0 ? h('p', { className: 'dshws-sync-muted', 'data-sync-target-hint': true }, tr('请选择至少一个目标空间后再预览差异。', 'Select at least one target workspace before previewing differences.')) : null)
  }

  function renderFieldRow(plan, item, field, targetName) {
    var selector = selectorFor(item, field)
    var selectable = fieldSelectable(field)
    var checked = selectable ? isFieldChecked(item, field, overrides) : false
    var itemTitle = item.name || item.label || item.id || ''
    var label = tr('同步字段：', 'Sync field: ') + targetName + ' · ' + itemTitle + ' · ' + (field.path || tr('整项', 'whole item'))
    return h('div', { key: field.path || 'whole', className: 'dshws-sync-field-row', 'data-sync-field-row': selector },
      syncMode === 'selective' && selectable ? h('input', {
        type: 'checkbox',
        'data-sync-field': selector,
        'data-sync-for': String(plan.id),
        'aria-label': label,
        checked: checked,
        disabled: !!busy,
        onChange: function (e) { toggleSelector(selector, e.target.checked) },
      }) : null,
      h('code', null, field.path || tr('整项', 'whole item')),
      pill(changeLabel(field.change), changeTone(field.change), 'field-change'),
      syncMode === 'overwrite' && selectable && field.selected === true
        ? h('span', { className: 'dshws-sync-muted' }, tr('将覆盖', 'Will overwrite'))
        : null)
  }

  function renderPlan(plan) {
    var pid = String(plan.id !== undefined && plan.id !== null ? plan.id : '')
    var name = plan.name || spaceLabel(pid)
    var items = Array.isArray(plan.items) ? plan.items : []
    var visibleItems = []
    for (var i = 0; i < items.length; i++) {
      var item = items[i]
      if (!item || typeof item !== 'object') continue
      var fields = Array.isArray(item.fields) ? item.fields : []
      var visibleFields = fields.filter(function (f) { return f && f.change !== 'same' })
      if (!visibleFields.length) continue
      visibleItems.push({ item: item, fields: visibleFields })
    }
    var c = plan.counts || {}
    return h('article', { key: pid, className: 'dshws-sync-plan', 'data-sync-plan': pid, 'data-sync-plan-status': plan.status || '' },
      h('div', { className: 'dshws-sync-plan-head' },
        h('div', { className: 'dshws-sync-plan-title' },
          h('strong', null, name),
          name !== pid ? h('code', null, pid) : null,
          pill(planStatusLabel(plan.status), plan.status === 'ready' ? 'accent' : 'muted', 'plan-status')),
        plan.counts ? h('div', { className: 'dshws-sync-muted', 'data-sync-role': 'plan-counts' },
          tr('新增 ' + num(c.add) + ' · 修改 ' + num(c.modify) + ' · 移除 ' + num(c.remove) + ' · 受保护 ' + num(c.protected),
            'Add ' + num(c.add) + ' · Modify ' + num(c.modify) + ' · Remove ' + num(c.remove) + ' · Protected ' + num(c.protected))) : null),
      visibleItems.length === 0
        ? h('div', { className: 'dshws-sync-empty-inline', role: 'status', 'data-sync-plan-empty': true },
          reasonText(plan.reason) || tr('此目标没有可显示的差异项。', 'No differences to show for this target.'))
        : h('div', { className: 'dshws-sync-items' }, visibleItems.map(function (entry, itemIndex) {
          var item = entry.item
          var title = item.name || item.label || item.id || tr('未命名项', 'Unnamed item')
          var secondary = item.label && item.label !== title ? String(item.label) : ''
          var idText = item.id !== undefined && item.id !== null && String(item.id) !== title && String(item.id) !== secondary ? String(item.id) : ''
          return h('div', {
            key: (item.group || '') + '|' + slugOf(item) + '|' + itemIndex,
            className: 'dshws-sync-item',
            'data-sync-item': pid + '|' + (item.group || '') + '|' + slugOf(item),
          },
            h('div', { className: 'dshws-sync-item-head' },
              h('strong', null, title),
              pill(groupLabel(item.group), 'muted', 'group'),
              secondary ? h('code', null, secondary) : null,
              idText ? h('code', null, idText) : null,
              pill(changeLabel(item.change), changeTone(item.change), 'item-change')),
            h('div', { className: 'dshws-sync-fields' }, entry.fields.map(function (field) {
              return renderFieldRow(plan, item, field, name)
            })))
        })))
  }

  function renderTargetNames(ids) {
    return ids.map(function (id) { return spaceLabel(id) }).join(tr('、', ', '))
  }

  function renderApplyConfirm() {
    if (!confirm || confirm.kind !== 'apply') return null
    var names = renderTargetNames(confirm.targetIds || [])
    var overwrite = confirm.mode === 'overwrite'
    var detail = overwrite
      ? tr('将用“' + sourceLabel(sourceId) + '”覆盖 ' + (confirm.targetIds || []).length + ' 个目标（' + names + '）的可迁移配置，并在写入前自动备份。端口、身份、凭据与托管块仍受保护；模板、提示词方案与收藏不包含在覆盖模式中。',
        'Overwrite migratable configuration on ' + (confirm.targetIds || []).length + ' target(s) (' + names + ') from “' + sourceLabel(sourceId) + '”, after an automatic backup. Ports, identity, credentials and managed blocks stay protected; templates, prompt palettes and favorites are not included in overwrite mode.')
      : tr('将向 ' + (confirm.targetIds || []).length + ' 个目标（' + names + '）应用 ' + num(confirm.fieldCount) + ' 个选中的字段。写入前会自动备份；未选中的本地改动、凭据、端口、身份与托管块不会复制。',
        'Apply ' + num(confirm.fieldCount) + ' selected field(s) to ' + (confirm.targetIds || []).length + ' target(s) (' + names + '). An automatic backup is taken first; unselected local changes, credentials, ports, identity and managed blocks are not copied.')
    return h('div', { className: 'dshws-sync-confirm', role: 'region', 'aria-label': tr('确认应用同步', 'Confirm applying sync'), 'data-sync-confirm': 'apply' },
      h('strong', null, overwrite ? tr('确认备份并覆盖这些目标？', 'Back up and overwrite these targets?') : tr('确认应用这些差异？', 'Apply these differences?')),
      h('p', null, detail),
      h('div', { className: 'dshws-sync-actions' },
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-sync-action': 'confirm-apply', disabled: !!busy,
          onClick: confirmApply,
        }, busy === 'apply' ? tr('正在应用…', 'Applying…') : (overwrite ? tr('确认覆盖并备份', 'Overwrite after backup') : tr('确认应用', 'Confirm apply'))),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-sync-action': 'cancel-confirm', disabled: !!busy,
          onClick: cancelConfirm,
        }, tr('取消', 'Cancel'))))
  }

  function renderOutcomes(list) {
    if (!Array.isArray(list) || !list.length) return null
    return h('ul', { className: 'dshws-sync-outcomes', 'data-sync-outcomes': true }, list.map(function (t, index) {
      if (!t || typeof t !== 'object') return null
      var id = t.id !== undefined && t.id !== null ? String(t.id) : ('target-' + index)
      var name = t.name || spaceLabel(id)
      return h('li', { key: id + '|' + index, 'data-sync-outcome': id },
        name + ' · ' + outcomeLabel(t.status) + (t.reason ? ' · ' + String(t.reason) : ''))
    }))
  }

  function renderPreview() {
    if (!preview) return null
    var src = preview.source && typeof preview.source === 'object' ? preview.source : { id: sourceId, name: sourceLabel(sourceId) }
    var srcName = src.name || sourceLabel(src.id)
    var targetsList = Array.isArray(preview.targets) ? preview.targets : []
    var targetNames = targetsList.map(function (t) { return t.name || spaceLabel(t.id) }).join(tr('、', ', '))
    var summary = preview.summary && typeof preview.summary === 'object' ? preview.summary : {}
    var protectedFields = typeof summary.protectedFields === 'number' ? summary.protectedFields : 0
    return h('section', { className: 'dshws-sync-preview', 'data-sync-preview': true, 'aria-label': tr('差异预览', 'Difference preview') },
      h('div', { className: 'dshws-sync-preview-head' },
        h('div', null,
          h('h3', null, tr('差异预览', 'Difference preview')),
          h('p', { className: 'dshws-sync-muted', 'data-sync-role': 'summary' }, tr('来源：', 'Source: ') + srcName + ' → ' + tr('目标：', 'Targets: ') + targetNames)),
        pill(tr('只读预览 · 不回显配置值', 'Read-only preview · no values shown'), 'accent', 'preview-kind')),
      h('div', { className: 'dshws-sync-counts' },
        pill(tr('目标 ' + num(summary.targets), 'Targets ' + num(summary.targets)), 'muted', 'count-targets'),
        pill(tr('有变更 ' + num(summary.changes), 'With changes ' + num(summary.changes)), num(summary.changes) > 0 ? 'accent' : 'muted', 'count-changes'),
        pill(tr('无变更 ' + num(summary.unchanged), 'No changes ' + num(summary.unchanged)), 'muted', 'count-unchanged'),
        pill(tr('受保护字段 ' + protectedFields, 'Protected fields ' + protectedFields), protectedFields > 0 ? 'warn' : 'muted', 'count-protected')),
      syncMode === 'selective' ? h('div', { className: 'dshws-sync-toolbar' },
        h('span', { className: 'dshws-sync-muted', 'data-sync-role': 'selection-count' }, tr('已选 ' + selectedCount + ' 个字段', selectedCount + ' field(s) selected')),
        h('div', { className: 'dshws-sync-actions' },
          h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-sync-action': 'select-all', disabled: !!busy,
            onClick: function () { selectAllFields(true) },
          }, tr('全选可同步项', 'Select all syncable')),
          h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-sync-action': 'clear-selection', disabled: !!busy,
            onClick: function () { selectAllFields(false) },
          }, tr('清除选择', 'Clear selection')))) : h('p', { className: 'dshws-sync-muted' }, tr('覆盖模式将按来源覆盖下列可迁移项；受保护项不会写入。模板、提示词方案与收藏请切换到按字段勾选模式单独选择。', 'Overwrite mode replaces the migratable items below from the source; protected items are never written. For templates, prompt palettes or favorites, switch to Pick fields and select them explicitly.')),
      h('div', { className: 'dshws-sync-plans' }, targetsList.length > 0
        ? targetsList.map(renderPlan)
        : h('div', { className: 'dshws-sync-empty-inline', role: 'status', 'data-sync-plans-empty': true }, tr('没有目标结果。', 'No target results.'))),
      renderApplyConfirm(),
      h('div', { className: 'dshws-sync-apply' },
        h('span', { className: 'dshws-sync-muted', 'data-sync-role': 'apply-hint' },
          !canApply
            ? (hasChanges ? tr('请至少勾选一个可同步字段。', 'Select at least one syncable field.') : tr('没有可应用的变更。', 'No changes to apply.'))
            : (syncMode === 'overwrite'
              ? tr('将覆盖可迁移配置，写入前自动备份。', 'Migratable configuration will be overwritten after an automatic backup.')
              : tr('只应用勾选的字段，未选中的本地改动会保留。', 'Only checked fields are applied; unselected local changes stay.'))),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-sync-action': 'apply',
          disabled: !!busy || !canApply || !!(confirm && confirm.kind === 'apply'), onClick: askApply,
        }, syncMode === 'overwrite' ? tr('备份并覆盖…', 'Back up and overwrite…') : tr('应用选中项…', 'Apply selected…'))))
  }

  function renderRollbackConfirm() {
    if (!confirm || confirm.kind !== 'rollback') return null
    var id = typeof confirm.backupId === 'string' ? confirm.backupId : ''
    return h('div', { className: 'dshws-sync-confirm', role: 'region', 'aria-label': tr('确认回滚', 'Confirm rollback'), 'data-sync-confirm': 'rollback' },
      h('strong', null, id ? tr('确认回滚这个备份？', 'Roll back this backup?') : tr('确认回滚最近一次备份？', 'Roll back the latest backup?')),
      id ? h('p', null, tr('备份编号：', 'Backup ID: '), h('code', null, id)) : null,
      h('p', { className: 'dshws-sync-muted' }, tr('若目标配置在同步后又被修改，服务端会报告冲突并停止回滚，不会强行覆盖或部分恢复。', 'If target configuration changed after the sync, the server reports a conflict and stops; nothing is overwritten or partially restored.')),
      h('div', { className: 'dshws-sync-actions' },
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-sync-action': 'confirm-rollback', disabled: !!busy,
          onClick: confirmRollback,
        }, busy === 'rollback' ? tr('正在回滚…', 'Rolling back…') : tr('确认回滚', 'Confirm rollback')),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-sync-action': 'cancel-confirm', disabled: !!busy,
          onClick: cancelConfirm,
        }, tr('取消', 'Cancel'))))
  }

  return h('section', {
    className: 'dshws-next dshws-next-stack dshws-sync-root',
    'data-sync-root': true,
    'data-sync-space': spaceMode ? spaceId : '',
    'aria-busy': busy || spacesLoading ? true : undefined,
    'aria-label': tr('配置同步', 'Configuration sync'),
  },
    h('style', { key: 'sync-style' }, SYNC_CSS),
    h('div', { className: 'dshws-next-head dshws-sync-head' },
      h('div', { className: 'dshws-card-body' },
        h('h2', null, tr('配置同步', 'Configuration sync')),
        h('p', { className: 'dshws-next-muted' }, tr('比较来源与目标的可迁移配置差异，按字段勾选并保留本地未选改动；覆盖前自动备份，可回滚。差异只显示字段路径与变更类型，不回显配置值或凭据。', 'Compare migratable configuration between a source and its targets. Pick fields to keep unselected local changes; overwrites are backed up and can be rolled back. Diffs show field paths and change kinds only—never values or credentials.')),
        h('div', { className: 'dshws-sync-context' },
          h('span', { className: 'dshws-badge', 'data-sync-role': 'mode' }, spaceMode
            ? tr('当前空间：', 'Current workspace: ') + spaceLabel(spaceId) + ' · ' + tr('仅拉取到本空间', 'pull to this workspace only')
            : tr('大厅视图 · 可向多个空间推送；主界面不可作为目标', 'Hall view · push to one or more workspaces; Main cannot be a target')))))
    ,
    feedback ? h('div', {
      role: feedback.kind === 'error' ? 'alert' : 'status',
      className: (feedback.kind === 'error' ? 'dshws-next-error ' : 'dshws-next-notice ') + 'dshws-sync-feedback',
      'data-sync-feedback': feedback.kind,
    }, h('div', { className: 'dshws-sync-feedback-body' },
      h('span', { className: 'dshws-sync-feedback-text', 'data-sync-role': 'feedback-text' }, feedback.text),
      renderOutcomes(feedback.targets),
      feedback.kind === 'ok' && feedback.backupId ? h('div', { className: 'dshws-sync-actions' },
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-sync-action': 'undo-last', disabled: !!busy,
          onClick: function () { askRollback(feedback.backupId) },
        }, tr('撤销刚应用的同步…', 'Undo last sync…'))) : null)) : null
    ,
    h('section', { className: 'dshws-sync-card', 'data-sync-form': true, 'aria-label': tr('同步范围与差异', 'Sync scope and differences') },
      h('div', { className: 'dshws-sync-grid' },
        h('label', { className: 'dshws-sync-field' },
          h('span', null, tr('来源', 'Source')),
          h('select', {
            className: 'dshws-select', 'data-sync-source': true, value: sourceId, disabled: !!busy,
            'aria-label': tr('选择配置来源', 'Choose configuration source'),
            onChange: function (e) { changeSource(e.target.value) },
          }, sourceOptions.map(function (o) {
            var extra = o.id !== 'main' && o.id !== 'default' && o.id !== 'blank' && o.label !== o.id ? ' (' + o.id + ')' : ''
            return h('option', { key: o.id, value: o.id }, o.label + extra)
          })))),
      h('fieldset', { className: 'dshws-sync-fieldset' },
        h('legend', null, tr('目标空间', 'Target workspaces')),
        renderTargetOptions()),
      h('fieldset', { className: 'dshws-sync-fieldset' },
        h('legend', null, tr('同步方式', 'Sync mode')),
        h('div', { className: 'dshws-sync-mode-list' },
          h('label', { className: 'dshws-sync-mode', 'data-checked': syncMode === 'selective' ? 'true' : 'false' },
            h('input', {
              type: 'radio', name: radioName, 'data-sync-mode': 'selective', checked: syncMode === 'selective', disabled: !!busy,
              onChange: function () { changeMode('selective') },
            }),
            h('span', null,
              h('strong', null, tr('按字段勾选', 'Pick fields')),
              h('span', null, tr('只同步勾选的差异字段，保留本地未选改动；模板、方案与收藏可单独勾选。', 'Sync only checked differing fields and keep unselected local changes; templates, prompt palettes and favorites can be selected separately.')))),
          h('label', { className: 'dshws-sync-mode', 'data-checked': syncMode === 'overwrite' ? 'true' : 'false' },
            h('input', {
              type: 'radio', name: radioName, 'data-sync-mode': 'overwrite', checked: syncMode === 'overwrite', disabled: !!busy,
              onChange: function () { changeMode('overwrite') },
            }),
            h('span', null,
              h('strong', null, tr('一键覆盖可迁移配置', 'Overwrite migratable configuration')),
              h('span', null, tr('先自动备份，再按来源覆盖可迁移配置；端口、身份、凭据与托管块仍受保护。单列数据不随覆盖。', 'Take an automatic backup, then overwrite migratable configuration from the source; ports, identity, credentials and managed blocks stay protected. Separate data is excluded.')))))),
      h('div', { className: 'dshws-sync-options' },
        h('label', { className: 'dshws-sync-check', 'data-checked': includeData ? 'true' : 'false' },
          h('input', {
            type: 'checkbox', 'data-sync-option': 'includeData', checked: includeData, disabled: !!busy,
            onChange: function (e) { changeIncludeData(e.target.checked) },
          }),
          h('span', null, tr('包含插件数据（默认关闭；预览后仍可逐项取消）', 'Include plugin data (off by default; individual fields can still be unchecked after preview)'))),
        h('details', { className: 'dshws-sync-details' },
          h('summary', null, tr('高级：按名称过滤（names）', 'Advanced: filter by name (names)')),
          h('label', { className: 'dshws-sync-field' },
            h('span', null, tr('只处理名称匹配的配置项', 'Only process matching item names')),
            h('input', {
              type: 'text', className: 'dshws-input', 'data-sync-names': true, value: namesText, disabled: !!busy,
              placeholder: tr('留空为全部；逗号分隔，例如 locale, @example/hello', 'Empty means all; comma-separated, e.g. locale, @example/hello'),
              onChange: function (e) { changeNames(e.target.value) },
            })),
          h('p', { className: 'dshws-sync-hint' }, tr('过滤不会扩大所选字段；模板、方案与收藏仍需显式勾选。', 'Filtering never widens selected fields; templates, prompt palettes and favorites still require explicit selection.')))),
      h('div', { className: 'dshws-sync-actions' },
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-sync-action': 'preview',
          disabled: !!busy || effectiveTargetIds.length === 0 || !sourceId, onClick: runPreview,
        }, busy === 'preview' ? tr('正在生成差异…', 'Generating differences…') : tr('预览差异', 'Preview differences')),
        preview ? h('span', { className: 'dshws-sync-muted' }, tr('修改字段勾选后可再次预览以刷新差异；应用前请确认。', 'After changing field checkboxes you may preview again to refresh; confirm before applying.')) : null))
    ,
    previewError ? h('div', { role: 'alert', className: 'dshws-next-error dshws-sync-alert', 'data-sync-preview-error': true },
      h('span', null, previewError),
      h('button', {
        type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-sync-action': 'retry-preview', disabled: !!busy || effectiveTargetIds.length === 0, onClick: runPreview,
      }, tr('重试', 'Retry'))) : null
    ,
    renderPreview()
    ,
    h('section', { className: 'dshws-sync-card', 'data-sync-rollback-section': true, 'aria-label': tr('回滚', 'Rollback') },
      h('h3', null, tr('回滚', 'Rollback')),
      h('p', { className: 'dshws-sync-muted' }, tr('每次应用前服务端都会生成备份。应用成功后可直接点“撤销刚应用的同步”，也可输入备份编号回滚到更早的同步前状态；同步后配置若又被修改，服务端会报告冲突并停止，不会部分恢复。', 'The server creates a backup before every apply. After a successful apply, use “Undo last sync” or enter an earlier backup ID to roll back; if configuration changed after the sync, the server reports a conflict and stops without partial restoration.')),
      lastBackupId ? h('div', { className: 'dshws-sync-muted', 'data-sync-role': 'last-backup' }, tr('最近应用的备份：', 'Last applied backup: '), h('code', null, lastBackupId)) : null,
      h('div', { className: 'dshws-sync-rollback-row' },
        h('label', { className: 'dshws-sync-field' },
          h('span', null, tr('备份编号（可选）', 'Backup ID (optional)')),
          h('input', {
            type: 'text', className: 'dshws-input', 'data-sync-rollback-id': true, value: rollbackId, disabled: !!busy,
            placeholder: tr('留空回滚最新备份', 'Leave empty to roll back the latest backup'),
            'aria-label': tr('备份编号', 'Backup ID'),
            onChange: function (e) {
              setRollbackId(e.target.value)
              if (confirm && confirm.kind === 'rollback') setConfirm(null)
            },
          })),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-sync-action': 'rollback', disabled: !!busy || !requestRef.current,
          onClick: function () { askRollback() },
        }, tr('回滚…', 'Roll back…'))),
      renderRollbackConfirm())
  )
}

      function roleText(zh, en) { return store.state.lang === 'en' ? en : zh }
// Classic client fragment. Keep this value projection in sync with instance-policy.js.
function policyFieldsValue(raw, isolationMode, main) {
  const src = raw && typeof raw==='object' && !Array.isArray(raw) ? raw : {}
  const own = k => Object.prototype.hasOwnProperty.call(src,k)
  const isolated = isolationMode==='isolated' && !main
  const legacy = src.legacy===true
  const outbound = main || !own('outbound') ? 'manage' : ['self','collab','manage'].includes(src.outbound) ? src.outbound : 'self'
  const explicit = ['inbound','inboundActions','showStatus'].some(own)
  const inboundOrigin = main ? 'default' : ['manual','default','legacy'].includes(src.inboundOrigin) ? src.inboundOrigin : legacy ? 'legacy' : explicit ? 'manual' : 'default'
  const reset = inboundOrigin==='default'
  const inbound = reset || !own('inbound') ? (isolated && !legacy ? 'hidden' : 'open') : ['open','protected','hidden'].includes(src.inbound) ? src.inbound : 'hidden'
  const showStatus = reset ? !isolated : own('showStatus') ? src.showStatus===true : (!isolated || legacy) && inbound!=='hidden'
  const narrow = (defaults,mask) => {
    if(mask===undefined) return defaults
    for(const k of Object.keys(defaults)) defaults[k] = !!(defaults[k] && mask && typeof mask==='object' && !Array.isArray(mask) && (!Object.hasOwn(mask,k) || mask[k]===true))
    return defaults
  }
  const outboundActions = narrow({main:outbound!=='self',pool:outbound!=='self',spaces:outbound==='manage',collab:outbound!=='self'},main?undefined:src.outboundActions)
  const inboundActions = narrow({collab:inbound!=='hidden',settings:inbound==='open'},reset?undefined:src.inboundActions)
  const f = src.features || {}, features = {guide:f.guide!==false}
  for(const k of ['context','roles','preferences','knowledge','flows']) features[k] = typeof f[k]==='boolean' ? f[k] : legacy && !main && k==='context'
  if(main) features.roles=false
  for(const k of ['gate','preset']) features[k] = ['off','external','auto','builtin'].includes(f[k]) ? f[k] : legacy && !main ? 'auto' : 'off'
  for(const k of ['ledger','hub']) features[k] = ['external','auto','builtin'].includes(f[k]) || (f[k]===undefined && legacy && !main) ? 'external' : 'off'
  const labs = !main && own('labsEnabled') && src.labsEnabled!==true ? {labsEnabled:false} : {}
  return {outbound,inbound,showStatus,inboundOrigin,outboundActions,inboundActions,...labs,features,legacy}
}

function policyTierLabels(tr) {
  return {
    outbound:{self:tr('仅自己','Self only'),collab:tr('协作','Collaborate'),manage:tr('管理','Manage')},
    inbound:{hidden:tr('不开放','Closed'),protected:tr('允许协作','Allow collaboration'),open:tr('允许管理','Allow management')}
  }
}

function PolicyFields({value,onChange,isolationMode,main=false,companions,disabled=false}) {
  const tr=roleText, labels=policyTierLabels(tr)
  const p=policyFieldsValue(value,isolationMode,main)
  const defaults=policyFieldsValue({outbound:p.outbound,inbound:p.inbound},isolationMode,main)
  const emit=next=>{if(!disabled && typeof onChange==='function') onChange({...next,legacy:false})}
  const note=text=>h('div',{className:'dshws-next-muted'},text)
  const section={minInlineSize:0,margin:0,border:0,padding:0,overflowWrap:'anywhere'}
  const checkbox=(key,title,checked,change,locked=false,attrs={})=>h('label',{key,className:'dshws-next-row',style:{minHeight:32,display:'flex',gap:8,alignItems:'center',justifyContent:'flex-start',cursor:locked?'default':'pointer'}},
    h('input',{type:'checkbox',checked,disabled:disabled||locked,onChange:e=>{if(!locked) change(e.target.checked)},...attrs}),h('span',null,title))
  function tier(dir,title) {
    const mask=dir+'Actions', incoming=dir==='inbound'
    const custom=Object.keys(defaults[mask]).some(k=>p[mask][k]!==defaults[mask][k]) || (incoming ? p.showStatus!==(isolationMode!=='isolated') : p.labsEnabled===false)
    return h('fieldset',{style:section,'data-section':dir},
      h('legend',null,h('strong',null,title),custom && h('span',{className:'dshws-badge','data-customized':dir},tr('已自定义','Customized'))),
      h('div',{className:'dshws-next-actions',style:{flexWrap:'wrap'}},Object.entries(labels[dir]).map(([key,name])=>
        h('button',{type:'button',key,className:'dshws-btn'+(p[dir]===key?' dshws-btn-primary':''),'data-policy':dir,'data-value':key,'aria-pressed':p[dir]===key,disabled,
          onClick:()=>{
            if(key===p[dir]) return
            const base=policyFieldsValue({[dir]:key},isolationMode,false)
            emit({...p,[dir]:key,[mask]:base[mask],...(incoming?{inboundOrigin:'manual'}:{})})
          }},name))))
  }
  function option(dir,key,text) {
    const mask=dir+'Actions', name=dir+'-'+key
    return checkbox(name,text,p[mask][key],next=>emit({...p,[mask]:{...p[mask],[key]:next},...(dir==='inbound'?{inboundOrigin:'manual'}:{})}),!defaults[mask][key],{'data-policy-action':name})
  }
  const feature=(key,label)=>checkbox(key,label,p.features[key],next=>emit({...p,features:{...p.features,[key]:next}}),false,{'data-feature':key})
  const provider=(key,label)=>h('label',{className:'dshws-next-row',style:{flexWrap:'wrap',gap:8}},h('span',null,label),
    h('select',{className:'dshws-select',disabled,value:p.features[key],'data-feature':key,style:{minWidth:0,maxWidth:'100%',width:'auto'},onChange:e=>emit({...p,features:{...p.features,[key]:e.target.value}})},
      [['off',tr('关闭','Off')],['builtin',tr('内置','Built-in')],['external',tr('外置','External')],['auto',tr('自动，优先外置','Auto, prefer external')]].map(([id,text])=>h('option',{key:id,value:id},text))))
  return h('div',{className:'dshws-next dshws-next-stack','data-policy-fields':main?'main':'space',style:{minWidth:0,overflowWrap:'anywhere'}},
    !main && tier('outbound',tr('对外 · 本空间能做什么','Outbound · What this workspace can do')),
    !main && tier('inbound',tr('对内 · 接受其他空间的操作','Inbound · What other workspaces can do here')),
    !main && note(tr('协作包括查阅对话、派新任务和续聊。协作与管理均可申请改主界面和维护公共池；只有管理可申请改其他空间。实际操作还须符合目标权限与宿主审批。','Collaboration covers reading chats, assigning tasks and continuing chats. Both tiers can request main app and pool changes. Only Manage can request changes to other workspaces. Target permissions and host approvals still apply.')),
    !main && h('details',null,h('summary',{style:{cursor:'pointer',minHeight:32}},tr('高级权限','Advanced permissions')),
      note(tr('可在当前档内收紧。换档仅重置该方向的动作，不改变状态展示。','Turn off individual actions within a tier. Changing tiers resets only that direction, not status visibility.')),
      h('fieldset',{style:section},h('legend',null,tr('对外','Outbound')),
        option('outbound','collab',tr('查阅对话、派新任务和续聊','Read chats, assign tasks and continue chats')),
        option('outbound','spaces',tr('申请修改其他空间设置','Request settings changes in other workspaces')),
        checkbox('labsEnabled',tr('管理实验室（需允许修改其他空间设置）','Manage labs (requires workspace settings access)'),p.outboundActions.spaces && p.labsEnabled!==false,
          next=>emit({...p,labsEnabled:next}),!p.outboundActions.spaces,{'data-policy-action':'labsEnabled'}),
        option('outbound','main',tr('申请修改主界面','Request main app changes')),
        option('outbound','pool',tr('申请维护公共池','Request shared pool maintenance'))),
      h('fieldset',{style:section},h('legend',null,tr('对内','Inbound')),
        p.inboundOrigin==='legacy' && note(tr('沿用旧设置：旧记录未标明是否手动调整。','Previous settings retained: the old record has no edit history.')),
        option('inbound','collab',tr('接受查阅、派新任务和续聊','Allow reading, new tasks and continued chats')),
        option('inbound','settings',tr('接受设置修改申请','Accept requests to change settings')),
        checkbox('showStatus',tr('展示运行状态与能力简介','Show status and capability summary'),p.showStatus,next=>emit({...p,showStatus:next,inboundOrigin:'manual'}),false,{'data-policy-action':'showStatus'})),
      note(tr('本人直接在主界面发起的管理仍受宿主限制。受托对话不能代批或转授权限；跨实例修改回传原对话。','Direct main app requests remain subject to host controls. Delegated chats cannot approve or transfer privileges; changes go back to the originating chat.'))),
    h('fieldset',{style:section,'data-section':'features',disabled},h('legend',null,h('strong',null,tr('功能开关','Features'))),
      note(tr('关闭功能保留已有数据。','Turning a feature off keeps its data.')),
      !main && feature('roles',tr('个人角色','Personal roles')),
      h(CompanionFields,{value:p,onChange:emit,companions}),
      feature('context',tr('空间与会话上下文','Workspace and conversation context')),
      feature('preferences',tr('偏好与经验','Preferences and experience')),
      feature('knowledge',tr('知识库','Knowledge')),
      feature('flows',tr('工作流','Workflows')),
      feature('guide',tr('管理指南与路由提示','Guide and routing hints')),
      provider('gate',tr('工具门控','Tool gate')),provider('preset',tr('预设切换','Preset switching'))))
}

function InstancePolicyPanel(props) {
  const main=!props.spaceId||props.spaceId==='main'
  if(typeof props.onChange==='function') return h(PolicyFields,{...props,main,value:props.initial || props.value})
  return h(StoredInstancePolicy,{...props,key:props.spaceId || 'main',main})
}
// Post only edited fields. A stale panel must not restore an unrelated switch
// changed through the other entry point while it was open.
function policyFieldsPatch(before,after,main) {
  const patch={}
  for(const key of main ? ['features'] : ['features','outboundActions','inboundActions']) {
    const tier=key==='features' ? null : key.replace('Actions','')
    const changed=!!tier && before[tier]!==after[tier]
    const diff=Object.fromEntries(Object.entries(after[key]).filter(([k,v])=>changed || before[key][k]!==v))
    if(Object.keys(diff).length) patch[key]=diff
  }
  if(!main) for(const k of ['outbound','inbound','showStatus','inboundOrigin']) if(before[k]!==after[k]) patch[k]=after[k]
  if(!main && (before.labsEnabled===false)!==(after.labsEnabled===false)) patch.labsEnabled=after.labsEnabled!==false
  return patch
}
function StoredInstancePolicy({main,request,isolationMode,companions}) {
  const tr=roleText
  const [attempt,retry]=React.useState(0), [value,setValue]=React.useState(null), [info,setInfo]=React.useState({})
  const [status,setStatus]=React.useState('loading'), [message,setMessage]=React.useState('')
  const inFlight=React.useRef(false)
  const baseline=React.useRef(null)
  React.useEffect(()=>{
    let active=true
    setStatus('loading');setMessage('')
    Promise.resolve().then(()=>request('/instance-policy')).then(res=>{
      if(!active) return
      if(!res?.policy || res.ok!==true) throw Error(res?.error || tr('策略读取失败','Could not load policy'))
      baseline.current=policyFieldsValue(res.policy,isolationMode || res.isolationMode,main)
      setInfo({companions:res.companions,isolationMode:res.isolationMode});setValue(baseline.current);setStatus('ready')
    }).catch(err=>{if(active){setStatus('load-error');setMessage(String(err?.message||err))}})
    return ()=>{active=false}
  },[attempt])
  async function save(){
    if(inFlight.current || !value || !['dirty','save-error'].includes(status)) return
    inFlight.current=true;setStatus('saving');setMessage('')
    try {
      const res=await request('/instance-policy',{instancePolicy:policyFieldsPatch(baseline.current,value,main)})
      if(res?.ok!==true || !res.policy) throw Error(res?.error || tr('未收到保存回执，请核对设置。','No receipt. Check the saved policy.'))
      baseline.current=policyFieldsValue(res.policy,isolationMode || res.isolationMode || info.isolationMode,main)
      setValue(baseline.current);setStatus('ready');setMessage(res.needsReload?tr('已保存。部分功能需重载后生效。','Saved. Reload to apply some features.'):tr('已保存。','Saved.'))
    }catch(err){setStatus('save-error');setMessage(String(err?.message||err))}finally{inFlight.current=false}
  }
  return h('section',{className:'dshws-next dshws-next-stack','data-panel':'instance-policy','data-main':String(main),'aria-busy':status==='loading'||status==='saving'},
    h('h2',null,main?tr('主界面功能','Main app features'):tr('实例权限与功能','Permissions and features')),
    status==='loading' && h('div',{role:'status'},tr('正在读取…','Loading…')),
    message && h('div',{role:status.endsWith('error')?'alert':'status',className:status.endsWith('error')?'dshws-next-error':'dshws-next-muted'},message),
    status==='load-error' && h('button',{type:'button',className:'dshws-btn','data-action':'retry-policy',onClick:()=>retry(n=>n+1)},tr('重试','Retry')),
    value && h(PolicyFields,{value,main,companions:companions || info.companions,isolationMode:isolationMode || info.isolationMode,disabled:status==='saving',onChange:p=>{setValue(p);setStatus(Object.keys(policyFieldsPatch(baseline.current,p,main)).length?'dirty':'ready');setMessage('')}}),
    value && h('div',{className:'dshws-next-actions'},h('button',{type:'button',className:'dshws-btn dshws-btn-primary','data-action':'save-policy',onClick:save,disabled:!['dirty','save-error'].includes(status)},status==='saving'?tr('保存中…','Saving…'):tr('保存设置','Save settings'))))
}

// Compatibility for older embedded creation panels; the new wizard owns its own navigation.
function CreationChooser({mode='quick',spaces=[],copyFrom='',onSelect,onSource}) {
  const tr=roleText, available=spaces.filter(s=>s?.id && !s.archived), source=available.find(s=>s.id===copyFrom)
  const p=source && policyFieldsValue(source.instancePolicy || {legacy:true},source.isolationMode)
  const labels=policyTierLabels(tr)
  return h('fieldset',{className:'dshws-next dshws-cc','data-component':'creation-chooser'},h('legend',null,tr('选择创建方式','Choose how to create')),
    h('div',{className:'dshws-mode-grid'},[['quick',tr('快速创建','Quick create')],['custom',tr('详细定制','Custom setup')],['template',tr('从模板创建','From a template')],['copy',tr('从已有空间复制','Copy a workspace')]].map(([id,title])=>
      h('button',{type:'button',key:id,className:'dshws-mode-card','data-mode':id,'aria-pressed':mode===id,'data-active':String(mode===id),onClick:()=>onSelect(id)},title))),
    mode==='copy' && h('label',null,tr('复制来源','Copy from'),h('select',{className:'dshws-select',disabled:!available.length,value:source?source.id:'',onChange:e=>onSource(e.target.value)},
      h('option',{value:''},tr('请选择已有空间','Select a workspace')),available.map(s=>h('option',{key:s.id,value:s.id},s.name||s.id))),
      p && h('span',{role:'status'},labels.outbound[p.outbound]+' · '+labels.inbound[p.inbound]),
      h('span',{className:'dshws-next-muted'},tr('请重选项目目录。不会复制对话、业务记录或私有凭据。','Select a new project folder. Chats, activity and private credentials are not copied.'))))
}

// Import selections, not the source's private files, accounts or tool grants.
function CreationSources({ spaces, catalog, onMerge }) {
  const tr = roleText
  const [choice,select] = React.useState('')
  const [merged,setMerged] = React.useState([])
  const options = (spaces || []).filter(s=>s && !s.archived)
  if (!options.length) return null
  const source = options.find(s=>s.id===choice)
  const take = (values,items,key)=>{
    const available = new Set((items||[]).map(key).filter(Boolean))
    return (Array.isArray(values)?values:[]).filter(v=>typeof v==='string' && v!=='*' && available.has(v))
  }
  const items = source && {
    plugins: take(source.plugins,catalog.plugins,p=>p.id),
    skills: take(source.allowedSkills,catalog.skills,s=>s.name||s).filter(n=>n!=='computer-use'),
    tools: take(source.allowedLocalTools,catalog.localTools,t=>t.name),
    models: take(source.models?.allowed,catalog.models,m=>m.provider+'/'+m.id),
  }
  const labels = items ? Object.values(items).flat() : []
  return h('section',{className:'wsx wsx-panel','data-creation-sources':true},
    h('strong',null,tr('从多个空间合并选择','Combine selections from workspaces')),
    h('div',{className:'wsx-note'},tr('仅追加当前目录中可选的插件、技能、轻量工具与模型名称。不会带入账号、私有文件、工具权限或共享目录。可重复选择，合并后仍可逐项取消。','Adds only catalog plugin, skill, local tool and model names. No accounts, private files, tool grants or shared directories. Repeat for other sources, then adjust below.')),
    h('div',{className:'wsx-row'},h('select',{className:'dshws-select','aria-label':tr('选择要合并的空间','Source for selections'),value:choice,onChange:e=>select(e.target.value)},
      h('option',{value:''},tr('选择来源空间','Choose a workspace')),options.map(s=>h('option',{key:s.id,value:s.id},s.name||s.id))),
      h('button',{type:'button',className:'dshws-btn',disabled:!labels.length,onClick:()=>{onMerge(items);setMerged(prev=>Array.from(new Set([...prev,source.name||choice])));select('')}},tr('合并选择','Merge selections')+' ('+labels.length+')')),
    source && h('div',{style:{overflowWrap:'anywhere'}},labels.join(' · ')||tr('没有匹配的目录项','No matching catalog entries')),
    merged.length>0 && h('div',{role:'status'},tr('已合并：','Merged: ')+merged.join(' · ')))
}
function ResourceCenterPanel(props) {
  'use strict'

  var MODES = ['shared', 'scoped', 'independent']
  var KINDS = ['plugin', 'mcp', 'skill', 'tool', 'model', 'preset', 'prompt']
  // Honest base tiers. A pool-owned MCP may add scoped only when its row
  // explicitly advertises it after backend protocol verification. Plugin
  // allowlists are compatibility imports, never same-runtime isolation.
  var KIND_MODES = {
    plugin: ['shared', 'independent'],
    mcp: ['shared', 'independent'],
    skill: ['shared', 'independent'],
    tool: ['shared', 'independent'],
    model: ['shared', 'independent'],
    preset: ['shared', 'independent'],
    prompt: ['shared', 'independent'],
  }

  var RC_CSS = [
    '.rc-root{display:grid;grid-template-columns:minmax(0,1fr);gap:14px;align-content:start}',
    '.rc-root .rc-head{gap:12px;align-items:flex-start}',
    '.rc-root .rc-head h2{font-size:22px}',
    '.rc-root .rc-context{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}',
    '.rc-root .rc-tabs{display:flex;flex-wrap:wrap;gap:6px;padding-bottom:8px;border-bottom:1px solid var(--hall-line,rgba(148,163,184,.2))}',
    '.rc-root .rc-tabs button{border-radius:7px}',
    '.rc-root .rc-filters{display:flex;flex-wrap:wrap;align-items:flex-end;gap:10px}',
    '.rc-root .rc-field{display:grid;gap:4px;flex:1 1 170px;min-width:0;font-size:12px;font-weight:500;color:var(--hall-muted,#9ca3af)}',
    '.rc-root .rc-search{flex:2 1 240px}',
    '.rc-root .rc-filters .dshws-input,.rc-root .rc-filters .dshws-select{width:100%;box-sizing:border-box}',
    '.rc-root .rc-summary{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;font-size:12px}',
    '.rc-root .rc-feedback{display:flex;flex-wrap:wrap;gap:4px 8px;align-items:baseline}',
    '.rc-root .rc-reload{font-weight:600}',
    '.rc-root .rc-load-error{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px}',
    '.rc-root .rc-list{display:grid;gap:10px}',
    '.rc-root .rc-list-inner{display:grid;gap:10px}',
    '.rc-root .rc-group{display:grid;gap:8px}',
    '.rc-root .rc-group-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px 10px}',
    '.rc-root .rc-group-title{font-size:13.5px;font-weight:600;margin:2px 0 0;color:var(--hall-text,#f3f4f6)}',
    '.rc-root .rc-item{display:grid;gap:10px;padding:14px 16px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:10px;background:var(--hall-surface,#161922);min-width:0}',
    '.rc-root .rc-item-head{display:flex;flex-wrap:wrap;align-items:flex-start;justify-content:space-between;gap:10px 16px}',
    '.rc-root .rc-item-title{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;flex:1 1 280px;min-width:0}',
    '.rc-root .rc-item-title h3{font-size:14.5px;font-weight:600;margin:0;overflow-wrap:anywhere}',
    '.rc-root .rc-meta{display:flex;flex-wrap:wrap;gap:4px 12px;font-size:12px;color:var(--hall-muted,#9ca3af)}',
    '.rc-root .rc-meta code{font:11.5px/1.5 var(--hall-mono,Consolas,monospace);overflow-wrap:anywhere}',
    '.rc-root .rc-desc{margin:0;font-size:12.5px;line-height:1.55;color:var(--hall-muted,#9ca3af);overflow-wrap:anywhere}',
    '.rc-root .rc-pill{display:inline-flex;align-items:center;max-width:100%;padding:1px 8px;border-radius:999px;border:1px solid var(--hall-line,rgba(148,163,184,.22));font-size:11.5px;font-weight:500;line-height:1.55;white-space:normal;overflow-wrap:anywhere}',
    '.rc-root .rc-pill[data-tone="ok"]{color:var(--hall-text,#f3f4f6);background:var(--hall-success,rgba(22,163,74,.12))}',
    '.rc-root .rc-pill[data-tone="accent"]{color:var(--hall-text,#f3f4f6);background:var(--hall-selection,rgba(59,130,246,.12))}',
    '.rc-root .rc-pill[data-tone="warn"]{color:var(--hall-text,#f3f4f6);background:var(--hall-attention,rgba(217,119,6,.12))}',
    '.rc-root .rc-pill[data-tone="bad"]{color:var(--hall-danger,#ef4444);background:var(--hall-error,rgba(220,38,38,.10))}',
    '.rc-root .rc-pill[data-tone="muted"]{color:var(--hall-muted,#9ca3af)}',
    '.rc-root .rc-actions{display:flex;flex-wrap:wrap;align-items:center;gap:6px}',
    '.rc-root .rc-row-actions{flex:1 1 100%}',
    '.rc-root .rc-bindings{display:grid;gap:8px;padding-top:10px;border-top:1px solid var(--hall-line,rgba(148,163,184,.22))}',
    '.rc-root .rc-bindings-head{display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600}',
    '.rc-root .rc-binding{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px;padding:8px 10px;border-radius:8px;background:var(--hall-control,#1c202c)}',
    '.rc-root .rc-binding-info{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;flex:1 1 280px;min-width:0;font-size:12.5px}',
    '.rc-root .rc-bind-mode{color:var(--hall-muted,#9ca3af)}',
    '.rc-root .rc-editor{display:grid;gap:10px;padding:12px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:8px;background:var(--hall-control,#1c202c)}',
    '.rc-root .rc-editor h3{font-size:13.5px;font-weight:600;margin:0}',
    '.rc-root .rc-editor-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,200px),1fr));gap:10px;align-items:end}',
    '.rc-root .rc-editor label.rc-field{display:grid;color:var(--hall-muted,#9ca3af)}',
    '.rc-root .rc-mode-field{border:0;margin:0;padding:0;min-width:0}',
    '.rc-root .rc-mode-field legend{padding:0;margin-bottom:6px;font-size:12px;font-weight:500;color:var(--hall-muted,#9ca3af)}',
    '.rc-root .rc-mode-list{display:grid;gap:6px}',
    '.rc-root .rc-editor label.rc-mode{display:flex;align-items:flex-start;gap:8px;min-height:0;padding:8px 10px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:7px;background:var(--hall-surface,#161922);cursor:pointer;flex-wrap:nowrap}',
    '.rc-root .rc-editor label.rc-mode[data-checked="true"]{border-color:var(--hall-ring,#3b82f6);background:var(--hall-selection,rgba(59,130,246,.12))}',
    '.rc-root .rc-editor label.rc-mode[data-disabled="true"]{opacity:.6;cursor:not-allowed}',
    '.rc-root .rc-editor label.rc-mode input{margin-top:3px}',
    '.rc-root .rc-mode-body{display:grid;gap:2px;min-width:0}',
    '.rc-root .rc-mode-body strong{font-size:12.5px;font-weight:600}',
    '.rc-root .rc-mode-body span{font-size:12px;line-height:1.5}',
    '.rc-root .rc-impact{display:grid;gap:3px;font-size:12px;line-height:1.5;padding:8px 10px;border-radius:7px;background:var(--hall-selection,rgba(59,130,246,.12));color:var(--hall-text,#f3f4f6)}',
    '.rc-root .rc-confirm{display:grid;gap:8px;padding:10px 12px;border-radius:8px;background:var(--hall-attention,rgba(217,119,6,.12));font-size:12.5px;line-height:1.55}',
    '.rc-root .rc-confirm p{margin:0}',
    '.rc-root .rc-warn{display:block;font-size:12px;line-height:1.5;color:var(--hall-text,#f3f4f6);padding:4px 8px;border-radius:6px;background:var(--hall-attention,rgba(217,119,6,.12))}',
    '.rc-root .rc-form{display:grid;gap:10px;padding:14px 16px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:10px;background:var(--hall-surface,#161922)}',
    '.rc-root .rc-form h3{font-size:13.5px;font-weight:600;margin:0}',
    '.rc-root .rc-form-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,160px),1fr));gap:10px}',
    '.rc-root .rc-help{font-size:12px;color:var(--hall-muted,#9ca3af)}',
    '.rc-root .rc-help ul{margin:4px 0 0;padding-inline-start:20px;display:grid;gap:4px}',
    '.rc-root .rc-help strong{color:var(--hall-text,#f3f4f6)}',
    '.rc-root .rc-empty{padding:18px;border:1px dashed var(--hall-line,rgba(148,163,184,.24));border-radius:10px;font-size:12.5px;color:var(--hall-muted,#9ca3af);text-align:center}',
    '.rc-root .rc-connectors{display:grid;gap:8px;padding:12px 14px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:10px;background:var(--hall-surface,#161922)}',
    '.rc-root .rc-connectors h3{font-size:13.5px;font-weight:600;margin:0}',
    '.rc-root .rc-connector{display:grid;gap:6px;padding:8px 10px;border-radius:8px;background:var(--hall-control,#1c202c)}',
    '.rc-root .rc-connector-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px}',
    '.rc-root .rc-versions{display:grid;gap:8px;padding-top:10px;border-top:1px solid var(--hall-line,rgba(148,163,184,.22))}',
    '.rc-root .rc-versions-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;font-size:12.5px;font-weight:600}',
    '.rc-root .rc-version{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px;padding:8px 10px;border-radius:8px;background:var(--hall-control,#1c202c)}',
    '.rc-root .rc-version-info{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;flex:1 1 260px;min-width:0;font-size:12.5px}',
    '.rc-root .rc-pending{display:grid;gap:6px;padding:8px 10px;border-radius:8px;background:var(--hall-attention,rgba(217,119,6,.12));font-size:12.5px}',
    '.rc-root .rc-migration{display:grid;gap:6px;padding:8px 10px;border-radius:8px;background:var(--hall-surface,#161922);border:1px dashed var(--hall-line,rgba(148,163,184,.28))}',
    '.rc-root .rc-migration-item{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px 10px;font-size:12.5px}',
    '.rc-root .rc-ack{display:flex;align-items:flex-start;gap:8px;font-size:12.5px;line-height:1.5;color:var(--hall-text,#f3f4f6)}',
    '.rc-root .rc-ack input{margin-top:3px}',
    '.rc-root textarea.rc-args{width:100%;box-sizing:border-box;min-height:64px;resize:vertical;font:12px/1.5 var(--hall-mono,Consolas,monospace)}',
    '.rc-root .rc-note{font-size:12px;line-height:1.5;color:var(--hall-muted,#9ca3af);margin:0}',
    '.rc-root .rc-sync-guide{font-size:12px;line-height:1.5;color:var(--hall-muted,#9ca3af)}',
    '.rc-root .rc-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:6px}',
    '@media (max-width:620px){.rc-root .rc-item{padding:12px}.rc-root .rc-row-actions .dshws-btn{flex:1 1 auto}.rc-root .rc-editor{padding:10px}}',
    '@media (prefers-reduced-motion:reduce){.rc-root *{transition:none!important}}',
  ].join('\n')

  function listSpaces(input) {
    var out = []
    function push(id, name, source) {
      if (id === undefined || id === null) return
      var key = String(id)
      if (!key) return
      var item = { id: key, name: typeof name === 'string' && name ? name : key }
      if (source && source.archived === true) item.archived = true
      if (source && (source.isolationMode === 'isolated' || source.isolationMode === 'normal')) item.isolationMode = source.isolationMode
      out.push(item)
    }
    if (Array.isArray(input)) {
      for (var i = 0; i < input.length; i++) {
        var item = input[i]
        if (!item) continue
        if (typeof item === 'string') push(item, item)
        else if (typeof item === 'object') push(item.id !== undefined ? item.id : item.spaceId, item.name || item.spaceName || item.title, item)
      }
    } else if (input && typeof input === 'object') {
      var keys = Object.keys(input)
      for (var k = 0; k < keys.length; k++) {
        var key = keys[k], value = input[key]
        if (value && typeof value === 'object') push(value.id !== undefined ? value.id : key, value.name || value.spaceName || value.title || key, value)
        else if (typeof value === 'string') push(key, value)
        else push(key, key)
      }
    }
    return out
  }

  function initialDraft() {
    return {
      transport: 'stdio', name: '', version: '', description: '', visibility: 'private',
      command: '', args: '', url: '', ack: false, scopedProtocol: false,
    }
  }

    var safeProps = props || {}
    var requestRef = React.useRef(safeProps.request)
    requestRef.current = safeProps.request
    var onChangedRef = React.useRef(safeProps.onChanged)
    onChangedRef.current = safeProps.onChanged
    var spaceId = safeProps.spaceId ? String(safeProps.spaceId) : ''
    const inlineMcp = !!spaceId && safeProps.inlineMcp === true
    var tr = roleText

    var rowsState = React.useState([]), rows = rowsState[0], setRows = rowsState[1]
    var connectorsState = React.useState([]), connectors = connectorsState[0], setConnectors = connectorsState[1]
    var serverSpacesState = React.useState([]), serverSpaces = serverSpacesState[0], setServerSpaces = serverSpacesState[1]
    var loadedState = React.useState(false), loaded = loadedState[0], setLoaded = loadedState[1]
    var loadingState = React.useState(true), loading = loadingState[0], setLoading = loadingState[1]
    var loadErrorState = React.useState(''), loadError = loadErrorState[0], setLoadError = loadErrorState[1]
    var viewState = React.useState('pool'), view = viewState[0], setView = viewState[1]
    const [originFilter,setOriginFilter]=React.useState('all')
    const [statusFilter,setStatusFilter]=React.useState('all')
    const [attachedTo,setAttachedTo]=React.useState('')
    const [sortMode,setSortMode]=React.useState('default')
    const searchField=React.useRef(null)
    const [poolBrowseKind,setPoolBrowseKind]=React.useState('')
    const [actionRow,setActionRow]=React.useState('')
    const [actionTarget,setActionTarget]=React.useState('')
    const [following,setFollowing]=React.useState(null)
    const [followChoice,chooseFollow]=React.useState(null)
    const [followMessage,showFollowMessage]=React.useState(null)
    var queryState = React.useState(''), query = queryState[0], setQuery = queryState[1]
    var sourceFilterState = React.useState('all'), sourceFilter = sourceFilterState[0], setSourceFilter = sourceFilterState[1]
    var kindFilterState = React.useState('all'), kindFilter = kindFilterState[0], setKindFilter = kindFilterState[1]
    var busyState = React.useState(''), busy = busyState[0], setBusy = busyState[1]
    var feedbackState = React.useState(null), feedback = feedbackState[0], setFeedback = feedbackState[1]
    var editorState = React.useState(null), editor = editorState[0], setEditor = editorState[1]
    var confirmState = React.useState(null), confirm = confirmState[0], setConfirm = confirmState[1]
    var addingState = React.useState(false), adding = addingState[0], setAdding = addingState[1]
    var addDraftState = React.useState(initialDraft), addDraft = addDraftState[0], setAddDraft = addDraftState[1]
    var addErrorState = React.useState(''), addError = addErrorState[0], setAddError = addErrorState[1]
    var poolOpenState = React.useState(false), poolOpen = poolOpenState[0]
    var poolRevision = React.useRef(0), poolPending = React.useRef(null)
    function setPoolOpen(next) { discardPoolPlan(); poolOpenState[1](next) }
    var poolTabState = React.useState('online'), poolTab = poolTabState[0], setPoolTab = poolTabState[1]
    var poolKindState = React.useState('mcp'), poolKind = poolKindState[0], setPoolKind = poolKindState[1]
    var poolSourceState = React.useState(''), poolSource = poolSourceState[0], setPoolSource = poolSourceState[1]
    var poolQueryState = React.useState(''), poolQuery = poolQueryState[0], setPoolQuery = poolQueryState[1]
    var poolPathState = React.useState(''), poolPath = poolPathState[0], setPoolPath = poolPathState[1]
    var poolNameState = React.useState(''), poolName = poolNameState[0], setPoolName = poolNameState[1]
    var poolVersionState = React.useState(''), poolVersion = poolVersionState[0], setPoolVersion = poolVersionState[1]
    var poolDescState = React.useState(''), poolDesc = poolDescState[0], setPoolDesc = poolDescState[1]
    var poolBinState = React.useState(''), poolBin = poolBinState[0], setPoolBin = poolBinState[1]
    var poolArgsState = React.useState(''), poolArgs = poolArgsState[0], setPoolArgs = poolArgsState[1]
    var poolCwdState = React.useState(''), poolCwd = poolCwdState[0], setPoolCwd = poolCwdState[1]
    var poolModeState = React.useState('copy'), poolMode = poolModeState[0], setPoolMode = poolModeState[1]
    var poolLocalPathState = React.useState(''), poolLocalPath = poolLocalPathState[0], setPoolLocalPath = poolLocalPathState[1]
    var poolPasteState = React.useState(''), poolPaste = poolPasteState[0], setPoolPaste = poolPasteState[1]
    var poolInstallDepsState = React.useState(false), poolInstallDeps = poolInstallDepsState[0], setPoolInstallDeps = poolInstallDepsState[1]
    var poolTransportState = React.useState('stdio'), poolTransport = poolTransportState[0], setPoolTransport = poolTransportState[1]
    var poolCmdState = React.useState(''), poolCmd = poolCmdState[0], setPoolCmd = poolCmdState[1]
    var poolUrlState = React.useState(''), poolUrl = poolUrlState[0], setPoolUrl = poolUrlState[1]
    var poolScopedState = React.useState(false), poolScoped = poolScopedState[0], setPoolScoped = poolScopedState[1]
    var poolOAuthOnState = React.useState(false), poolOAuthOn = poolOAuthOnState[0], setPoolOAuthOn = poolOAuthOnState[1]
    var poolOAuthClientIdState = React.useState(''), poolOAuthClientId = poolOAuthClientIdState[0], setPoolOAuthClientId = poolOAuthClientIdState[1]
    var poolOAuthScopeState = React.useState(''), poolOAuthScope = poolOAuthScopeState[0], setPoolOAuthScope = poolOAuthScopeState[1]
    var poolOAuthPortState = React.useState(''), poolOAuthPort = poolOAuthPortState[0], setPoolOAuthPort = poolOAuthPortState[1]
    const [poolSearchRows,setPoolSearchRows]=React.useState(null)
    const [poolLimit,setPoolLimit]=React.useState(8)
    const [healthOpen,setHealthOpen]=React.useState(false)
    const [poolPages,setPoolPages]=React.useState({page:1,more:false})
    const [releases,setReleases]=React.useState(null)
    var poolPreviewState = React.useState(null), poolPreview = poolPreviewState[0], setPoolPreview = poolPreviewState[1]
    var poolMsgState = React.useState(null), poolMsg = poolMsgState[0], setPoolMsg = poolMsgState[1]
    var poolConflictState = React.useState(null), poolConflict = poolConflictState[0], setPoolConflict = poolConflictState[1]
    var poolBusyState = React.useState(''), poolBusy = poolBusyState[0], setPoolBusy = poolBusyState[1]
    var secretRowState = React.useState(null), secretRow = secretRowState[0], setSecretRow = secretRowState[1]
    var secretTypeState = React.useState('env'), secretType = secretTypeState[0], setSecretType = secretTypeState[1]
    var secretKeyState = React.useState(''), secretKey = secretKeyState[0], setSecretKey = secretKeyState[1]
    var secretValState = React.useState(''), secretVal = secretValState[0], setSecretVal = secretValState[1]
    var manifestJsonState = React.useState(''), manifestJson = manifestJsonState[0], setManifestJson = manifestJsonState[1]

    var alive = React.useRef(true)
    var sequence = React.useRef(0)
    var lock = React.useRef(false)

    React.useEffect(function () {
      alive.current = true
      return function () { alive.current = false; sequence.current++ }
    }, [])

    var load = React.useCallback(async function (options) {
      var quiet = !!(options && options.quiet)
      var token = ++sequence.current
      if (!quiet) setLoading(true)
      var req = requestRef.current
      if (typeof req !== 'function') {
        if (alive.current) {
          setLoadError(roleText('缺少请求函数，无法读取资源清单。', 'Request function is unavailable. The resource list cannot be loaded.'))
          setLoading(false)
        }
        return false
      }
      try {
        var res = await req('/resource-center')
        if (!alive.current || token !== sequence.current) return false
        if (!res || res.ok === false || !Array.isArray(res.rows)) {
          setLoadError((res && typeof res.error === 'string' && res.error) || roleText('资源清单响应无效，请重试。', 'The resource list response was invalid. Try again.'))
          setLoading(false)
          return false
        }
        setRows(res.rows.filter(function (row) { return row && typeof row === 'object' && row.pluginGroup!=='builtin' }))
        setFollowing(res.follow||null);chooseFollow(null)
        setConnectors(Array.isArray(res.connectors) ? res.connectors.filter(function (item) {
          return item && typeof item === 'object' && !Array.isArray(item)
        }) : [])
        setServerSpaces(listSpaces(res.spaces))
        setLoaded(true)
        setLoadError('')
        setLoading(false)
        return true
      } catch (e) {
        if (!alive.current || token !== sequence.current) return false
        setLoadError((e && typeof e.message === 'string' && e.message) || roleText('无法读取资源清单，请重试。', 'Could not load the resource list. Try again.'))
        setLoading(false)
        return false
      }
    }, [])

    React.useEffect(function () {
      setEditor(null)
      setConfirm(null)
      setFeedback(null)
      setLoaded(false)
      setLoadError('')
      setLoading(true)
      setRows([]);setServerSpaces([]);setAttachedTo('')
      setConnectors([])
      void load()
    }, [load, spaceId])

    function errorText(e, fallback) {
      if (e && typeof e === 'object' && typeof e.message === 'string' && e.message) return e.message
      if (typeof e === 'string' && e) return e
      return fallback
    }

    async function manualRefresh() {
      if (lock.current) return
      lock.current = true
      setBusy('refresh')
      setActionRow('');showFollowMessage(null)
      setConfirm(null)
      setEditor(null)
      setFeedback(null)
      try { await load() }
      finally {
        lock.current = false
        if (alive.current) setBusy('')
      }
    }

    async function runAction(payload, options) {
      if (lock.current) return
      lock.current = true
      setBusy(payload.action)
      setActionRow(String(payload.id||''))
      setActionTarget(payload.action)
      setFeedback(null)
      var opts = options || {}
      let interruptPrompt = null
      try {
        var req = requestRef.current
        if (typeof req !== 'function') throw new Error(tr('缺少请求函数。', 'Request function is unavailable.'))
        var res = await req('/resource-center', payload)
        if (!alive.current) return
        if (!res || res.ok !== true) {
          if (res?.code === 'mcp-in-flight' && res.needsConfirmation && !payload.interrupt) {
            const item = rows.find(r => r.id === payload.id)
            const scope = payload.targetId ? targetName(payload.targetId) : tr('整个共享服务','the entire shared service')
            const consequence = payload.action === 'remove-all' && item ? removalLabel(item) :
              payload.action === 'unbind' ? tr('仅解除接入','Detach only') : payload.action === 'bind' ? tr('切换接入方式','Switch attachment') : tr('立即停用','Disable now')
            interruptPrompt = {anchor:String(payload.id || 'source:'+payload.sourceId),payload:{...payload,interrupt:true},opts,
              text: [item?.name || sourceLabel(payload.sourceId),scope,consequence].join(' · ') + tr('。将中断 '+res.inFlight+' 个正在进行的调用，且不会重发。继续吗？',' — interrupt '+res.inFlight+' running call(s) without replay?')}
            return
          }
          setFeedback({ kind: 'error', text: (res && typeof res.error === 'string' && res.error) || opts.fail || tr('操作未完成，请重试。', 'The operation did not complete. Try again.') })
          return
        }
        var needsReload = res.needsReload === true
        var message = (typeof res.message === 'string' && res.message) || opts.done || tr('操作已提交。', 'Submitted.')
        if (payload.action==='reconnect' || payload.action==='test') {
          const parts=[]
          if(Array.isArray(res.reconnected) && res.reconnected.length) parts.push(tr('已重连：','Reconnected: ')+res.reconnected.map(targetName).join(', '))
          if(Array.isArray(res.manual) && res.manual.length) parts.push(tr('需手动处理：','Manual action: ')+res.manual.map(targetName).join(', '))
          if(Array.isArray(res.skipped) && res.skipped.length) parts.push(tr('已跳过：','Skipped: ')+res.skipped.length)
          if(Number.isInteger(res.toolCount)) parts.push(tr('工具数：','Tools: ')+res.toolCount)
          if(!res.message && !parts.length && res.reachable===true) message=tr('来源可达，未报告接入端重连结果。','Source reachable. No attachment reconnection was reported.')
          if(parts.length)message=[res.message,...parts].filter(Boolean).join(' · ')
        }
        if (res.deferred === true) message += tr(' 已排队，将在引用它的实例空闲后生效。', ' Queued; it applies once attached instances are idle.')
        setFeedback({
          kind: 'status', text: message, needsReload: needsReload,
          degraded: res.degraded === true || opts.degraded === true,
        })
        if (opts.resetAdd) {
          setAdding(false)
          setAddDraft(initialDraft())
          setAddError('')
        }
        setEditor(null)
        var changed = onChangedRef.current
        if (typeof changed === 'function') changed(res)
        await load({ quiet: true })
      } catch (e) {
        if (alive.current) setFeedback({ kind: 'error', text: errorText(e, tr('请求失败，请重试。', 'The request failed. Try again.')) })
      } finally {
        lock.current = false
        if (alive.current) { setBusy(''); setConfirm(interruptPrompt) }
      }
    }

    function askConfirm(anchor, payload, text, options) {
      if (lock.current) return
      setConfirm({ anchor: anchor, payload: payload, text: text, opts: options || {} })
    }

    function srcOf(row) {
      return typeof row.sourceId === 'string' && row.sourceId ? row.sourceId : 'unknown'
    }

    function kindLabel(kind) {
      var labels = {
        plugin: tr('插件', 'Plugin'), mcp: tr('MCP 连接器', 'MCP server'), skill: tr('技能', 'Skill'),
        tool: tr('轻量工具', 'JavaScript tool'), model: tr('模型', 'Model'), preset: tr('预设', 'Preset'),
        prompt: tr('提示词方案', 'Prompt'),
      }
      return Object.prototype.hasOwnProperty.call(labels, kind) ? labels[kind] : String(kind || tr('未知类型', 'Unknown kind'))
    }

    function isCompatibilityWhitelist(row, mode) {
      return !!(row && row.kind === 'plugin' && (mode === 'shared' || mode === 'scoped'))
    }

    function modeLabel(mode, row) {
      if (mode === 'shared') {
        if (isCompatibilityWhitelist(row, mode)) return tr('兼容引入（目标实例白名单）', 'Compatibility import (target allowlist)')
        return tr('完全共享', 'Full sharing')
      }
      if (mode === 'scoped') {
        if (isCompatibilityWhitelist(row, mode)) return tr('兼容引入（目标实例白名单）', 'Compatibility import (target allowlist)')
        if (row && !isPoolScopedMcp(row)) return tr('旧版 scoped（未验证）', 'Legacy scoped (unverified)')
        return tr('实例共享（配置分开）', 'Instance sharing (separate config)')
      }
      if (mode === 'independent') return tr('独立副本', 'Separate copy')
      return String(mode || tr('未选择档位', 'No mode selected'))
    }

    function modeDescription(mode, row) {
      if (mode === 'shared') {
        if (isCompatibilityWhitelist(row, mode)) return tr('兼容引入：各实例各自加载插件。同源联接可双向跟随官方设置，不含凭据、权限、端口及业务记录。', 'Compatibility import: each instance loads its own runtime. Linked copies can follow eligible settings, excluding credentials, permissions, ports and user data.')
        return tr('共享运行服务，可能共用缓存、登录身份与额度。仅明确共用的配置会联动。', 'Share the running service and potentially its cache, identity and quota. Only explicitly shared settings propagate.')
      }
      if (mode === 'scoped') {
        if (isCompatibilityWhitelist(row, mode)) return tr('兼容引入：旧版 scoped 只把插件名写入目标实例白名单，由目标实例自己的进程加载，不复制来源配置；这不是同进程配置隔离。', 'Compatibility import: legacy scoped only adds the plugin name to the target instance allowlist; the target instance loads it in its own runtime. It copies no source configuration and is not same-runtime configuration isolation.')
        if (row && !isPoolScopedMcp(row)) return tr('此档只适用于公共池自有、经协议验证并显式声明支持的 MCP；当前资源不能作为同进程分实例档。', 'This tier is only for pool-owned MCP servers with verified protocol support; this resource cannot use same-runtime per-instance sharing.')
        return tr('实例共享（同进程、配置与身份分开）：仅对公共池自有且经协议验证声明支持的 MCP 可用；每个实例使用自己的身份与可选配置，实际隔离范围由该 MCP 服务端决定。', 'Instance sharing (same runtime, separate config and identity): only for pool-owned MCP servers with verified protocol support. Each instance uses its own identity and optional configuration; the MCP server decides what is isolated.')
      }
      if (mode === 'independent') return tr('独立副本：仅复制版本，配置与数据空白起步；不复制现有配置、凭据或业务记录。', 'Separate copy: version only; configuration and data start empty. Existing configuration, credentials and records are not copied.')
      return ''
    }

    function modeWarningText(row, mode) {
      if (isCompatibilityWhitelist(row, mode)) return tr('兼容引入：各自运行，同一来源的可共享设置可双向联动；独立副本不跟随。', 'Compatibility import warning: not same-runtime full sharing or isolated configuration. Linked copies may sync eligible settings; independent copies do not.')
      if (mode === 'scoped' && row && !isPoolScopedMcp(row)) return tr('旧版 scoped 未经验证，不能当作同进程分实例档；仅按兼容记录展示。', 'Legacy scoped is unverified and is not the same-runtime per-instance tier; it is shown only as a legacy record.')
      return ''
    }

    function statusInfo(status) {
      if (status === undefined || status === null || status === '') return { text: tr('状态未报告', 'Status not reported'), tone: 'muted' }
      if (typeof status === 'object') {
        if (typeof status.label === 'string' && status.label.trim()) {
          return { text: status.label, tone: status.online === true ? 'ok' : status.online === false ? 'warn' : 'muted' }
        }
        if (typeof status.online === 'boolean') {
          return { text: status.online ? tr('在线', 'Online') : tr('离线', 'Offline'), tone: status.online ? 'ok' : 'warn' }
        }
        status = status.state !== undefined ? status.state : (status.status !== undefined ? status.status : status.code)
        if (status === undefined || status === null || status === '') return { text: tr('状态未报告', 'Status not reported'), tone: 'muted' }
      }
      var raw = String(status)
      var key = raw.toLowerCase()
      if (key === 'available') return { text: tr('可用', 'Available'), tone: 'ok' }
      if (key === 'active') return { text: tr('生效中', 'Active'), tone: 'ok' }
      if (key === 'online' || key === 'connected') return { text: tr('在线', 'Online'), tone: 'ok' }
      if (key === 'ready') return { text: tr('就绪', 'Ready'), tone: 'ok' }
      if (key === 'running') return { text: tr('运行中', 'Running'), tone: 'ok' }
      if (key === 'ok') return { text: tr('正常', 'OK'), tone: 'ok' }
      if (key === 'offline' || key === 'disconnected' || key === 'stopped') return { text: tr('离线', 'Offline'), tone: 'warn' }
      if (key === 'paused' || key === 'suspended') return { text: tr('已暂停', 'Paused'), tone: 'warn' }
      if (key === 'pending' || key === 'connecting' || key === 'starting') return { text: tr('连接中', 'Connecting'), tone: 'warn' }
      if (key === 'disabled') return { text: tr('已停用', 'Disabled'), tone: 'muted' }
      if (key === 'off' || key === 'closed') return { text: tr('已关闭', 'Off'), tone: 'warn' }
      if (key === 'manual' || key === 'manual-recovery') return { text: tr('需手动恢复', 'Manual recovery needed'), tone: 'warn' }
      if (key === 'conflict') return { text: tr('名称冲突', 'Name conflict'), tone: 'bad' }
      if (key === 'unsupported') return { text: tr('能力不支持', 'Unsupported'), tone: 'bad' }
      if (key === 'blocked') return { text: tr('被阻止', 'Blocked'), tone: 'warn' }
      if (['error', 'failed', 'fault', 'unhealthy'].indexOf(key) !== -1) return { text: tr('异常', 'Error'), tone: 'bad' }
      if (['degraded', 'limited', 'partial'].indexOf(key) !== -1) return { text: tr('受限', 'Degraded'), tone: 'warn' }
      if (['unknown', 'unreported'].indexOf(key) !== -1) return { text: tr('未知', 'Unknown'), tone: 'muted' }
      return { text: raw, tone: 'muted' }
    }

    var spaceMap = new Map()
    function addSpace(space) {
      if (!space || !space.id) return
      var id = String(space.id)
      if (!spaceMap.has(id)) {
        var item = { id: id, name: space.name || id }
        if (space.archived === true) item.archived = true
        if (space.isolationMode === 'isolated' || space.isolationMode === 'normal') item.isolationMode = space.isolationMode
        spaceMap.set(id, item)
      }
    }
    addSpace({ id: 'main', name: tr('主界面', 'Main') })
    var propSpaces = listSpaces(safeProps.spaces)
    for (var ps = 0; ps < propSpaces.length; ps++) addSpace(propSpaces[ps])
    for (var ss = 0; ss < serverSpaces.length; ss++) addSpace(serverSpaces[ss])
    if (spaceId) addSpace({ id: spaceId, name: spaceId })

    // The selector, impact text and confirmation must distinguish namesakes.
    const spaceNames=new Map()
    for(const {name} of spaceMap.values())spaceNames.set(name,(spaceNames.get(name)||0)+1)
    for(const item of spaceMap.values())if(spaceNames.get(item.name)>1)item.name+=' ('+item.id+')'

    var targetOptions = []
    spaceMap.forEach(function (space) { if (space.id !== 'pool' && space.archived !== true) targetOptions.push(space) })
    if (!targetOptions.length) targetOptions.push({ id: 'main', name: tr('主界面', 'Main') })

    function targetName(id) {
      var key = String(id === undefined || id === null ? '' : id)
      var found = spaceMap.get(key)
      if (found) return found.name
      if (key === 'main') return tr('主界面', 'Main')
      if (key === 'pool') return tr('公共池', 'Public pool')
      return key || tr('未知实例', 'Unknown instance')
    }

    function sourceLabel(id) {
      var key = id === undefined || id === null ? '' : String(id)
      if (key === 'main') return tr('主界面', 'Main')
      if (key === 'pool') return tr('公共池', 'Public pool')
      if (!key || key === 'unknown') return tr('未知来源', 'Unknown source')
      var found = spaceMap.get(key)
      return found ? found.name : key
    }

    var sourceOptions = [
      { id: 'all', label: tr('全部实例与公共池', 'All instances and pool') },
      { id: 'pool', label: sourceLabel('pool') },
      { id: 'main', label: sourceLabel('main') },
    ]
    var knownSources = { all: true, pool: true, main: true }
    spaceMap.forEach(function (space, id) {
      if (space.archived === true) return
      if (!knownSources[id] && id !== 'pool') {
        knownSources[id] = true
        sourceOptions.push({ id: id, label: space.name })
      }
    })
    for (var sr = 0; sr < rows.length; sr++) {
      var sid = srcOf(rows[sr])
      if (sid !== 'unknown' && !knownSources[sid]) {
        knownSources[sid] = true
        sourceOptions.push({ id: sid, label: sourceLabel(sid) })
      }
    }
    var filterSources = view === 'spaces' ? sourceOptions.filter(function (o) { return o.id !== 'pool' }) : sourceOptions
    if (sourceFilter !== 'all' && !filterSources.some(function (o) { return o.id === sourceFilter })) {
      filterSources = filterSources.concat([{ id: sourceFilter, label: sourceLabel(sourceFilter) }])
    }

    function bindingsOf(row) {
      return Array.isArray(row.bindings) ? row.bindings.filter(function (b) { return b && typeof b === 'object' }) : []
    }
    function isPoolScopedMcp(row) {
      return !!(row && row.kind === 'mcp' && srcOf(row) === 'pool' &&
        Array.isArray(row.modes) && row.modes.indexOf('scoped') !== -1)
    }
    function realModesFor(row) {
      var kind = row && row.kind
      if (kind === 'mcp' && isPoolScopedMcp(row)) return ['shared', 'scoped', 'independent']
      return Object.prototype.hasOwnProperty.call(KIND_MODES, kind) ? KIND_MODES[kind] : ['shared', 'independent']
    }
    function rowModes(row) {
      // Only a pool-owned MCP whose row explicitly advertises scoped after
      // backend protocol verification gets that choice. Legacy plugin scoped
      // bindings stay visible as compatibility imports, never as true isolation.
      var real = realModesFor(row)
      var raw = Array.isArray(row && row.modes) ? row.modes : real
      return MODES.filter(function (m) { return real.indexOf(m) !== -1 && raw.indexOf(m) !== -1 })
    }
    function modeUnsupportedReason(row, mode) {
      var kind = row && row.kind
      if (mode === 'scoped' && kind === 'mcp' && srcOf(row) !== 'pool') {
        return tr('仅公共池自有的 MCP 可声明此档；此来源不支持，不能伪造同进程配置隔离。', 'Only pool-owned MCP servers can declare this tier; this source does not support it and no in-runtime isolation is simulated.')
      }
      if (mode === 'scoped' && kind === 'mcp') {
        return tr('该 MCP 未声明经协议验证的 scoped 支持；此资源不支持此档位，不能伪造同进程配置隔离。', 'This MCP server has not declared verified scoped support; it does not support this tier and no in-runtime isolation is simulated.')
      }
      if (mode === 'scoped' && kind === 'plugin') {
        return tr('插件白名单只能作为兼容引入，由目标实例自己的进程加载，不是同进程配置隔离；此档位不适用。', 'Plugin allowlists are compatibility imports loaded by the target instance in its own runtime, not same-runtime configuration isolation; this tier does not apply.')
      }
      return realModesFor(row).indexOf(mode) === -1
        ? tr('此类型不支持此档位，不能伪造同进程配置隔离。', 'This resource kind does not support this tier; no simulated in-runtime isolation.')
        : tr('该资源未报告支持此档位', 'This resource does not report support for this mode')
    }
    function isHall() {
      return !spaceId
    }
    function versionsOf(row) {
      if (!Array.isArray(row.versions)) return []
      return row.versions.filter(function (v) {
        return v && typeof v === 'object' && typeof v.archiveId === 'string' && v.archiveId
      })
    }
    function pendingOf(row) {
      var p = row.pending
      if (!p || typeof p !== 'object' || Array.isArray(p)) return null
      if (typeof p.kind !== 'string' && typeof p.version !== 'string' && typeof p.fromVersion !== 'string') return null
      return p
    }
    const mcpNameCounts=new Map(), connectorCache=new Map()
    for(const row of rows) if(row.kind==='mcp')mcpNameCounts.set(row.name,(mcpNameCounts.get(row.name)||0)+1)
    function connectorsFor(row) {
      if(connectorCache.has(row))return connectorCache.get(row)
      var out = []
      var rid = String(row.id)
      for (var i = 0; i < connectors.length; i++) {
        var c = connectors[i]
        if (!c || typeof c !== 'object') continue
        if (typeof c.rowId === 'string' && c.rowId === rid) { out.push(c); continue }
        if (!c.rowId && row.kind === 'mcp' && typeof c.server === 'string' && c.server === row.name &&
            (c.sourceId || mcpNameCounts.get(row.name)===1) &&
            (c.sourceId === undefined || c.sourceId === null || c.sourceId === srcOf(row))) out.push(c)
      }
      connectorCache.set(row,out)
      return out
    }
    function versionLabel(value) {
      return (value === undefined || value === null || value === '') ? tr('未标注', 'unversioned') : String(value)
    }
    function timeLabel(value) {
      if (value === undefined || value === null || value === '') return ''
      var date = new Date(value)
      if (isNaN(date.getTime())) return ''
      try { return date.toISOString().replace('T', ' ').slice(0, 16) + ' UTC' } catch (_e) { return '' }
    }
    function bindingFor(row, targetId) {
      var list = bindingsOf(row)
      for (var i = 0; i < list.length; i++) if (String(list[i].spaceId) === String(targetId)) return list[i]
      return null
    }
    function preferredModeFor(row, targetId) {
      if (spaceMap.get(targetId)?.isolationMode === 'isolated') return rowModes(row).includes('independent') ? 'independent' : ''
      var existing = bindingFor(row, targetId)
      if (existing && typeof existing.mode === 'string' && existing.mode) return existing.mode
      var supported = rowModes(row)
      var pref = ['scoped', 'independent', 'shared']
      for (var i = 0; i < pref.length; i++) if (supported.indexOf(pref[i]) !== -1) return pref[i]
      return ''
    }
    function targetsFor(row) {
      var own = srcOf(row)
      return targetOptions.filter(function (t) {
        // The backend rejects binding a non-pool row to its own source space.
        return (!spaceId || t.id === spaceId) && (own === 'pool' || t.id !== own) &&
          (t.id !== 'main' || row.kind === 'mcp' || row.kind === 'prompt')
      })
    }
    function defaultTargetFor(row) {
      var list = targetsFor(row)
      if (spaceId && list.some(function (t) { return t.id === spaceId })) return spaceId
      return list.length ? list[0].id : ''
    }
    var viewCounts = {
      all: rows.length,
      pool: rows.filter(function (r) { return r.visibility === 'public' }).length,
      spaces: rows.filter(function (r) { return srcOf(r) !== 'pool' }).length,
    }
    var viewDefs = [
      ['pool', tr('公共池', 'Public pool')],
      ['all', tr('全部资源', 'All resources')],
      ['spaces', tr('各实例资源', 'Instance resources')],
    ]

    var inView = rows.filter(function (row) {
      if (inlineMcp) return row.kind === 'mcp' && row.visibility === 'public' && srcOf(row) !== spaceId
      if (view === 'pool') return row.visibility === 'public'
      if (view === 'spaces') return srcOf(row) !== 'pool'
      return true
    })
    const searchTerms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
    const originLabels={official:tr('官方','Official'),community:tr('社区','Community'),local:tr('本地','Local')}
    const poolKinds=KINDS.map(kind=>({kind,count:inView.filter(row=>row.kind===kind).length}))
    const activeKind=inlineMcp?'mcp':view==='pool'?(poolBrowseKind||poolKinds.find(item=>item.count)?.kind||'plugin'):kindFilter
    function dismissRowActions(){
      setConfirm(null); setEditor(null); chooseFollow(null)
      if (secretRow) { setSecretRow(null); setSecretKey(''); setSecretVal('') }
      if (renameDraft) { renameEpoch.current++; renameSet(null) }
    }
    function chooseKind(kind){
      if(view==='pool')setPoolBrowseKind(kind)
      else setKindFilter(kind)
      setOriginFilter('all');dismissRowActions()
    }
    function originOf(row){
      if (Object.hasOwn(originLabels,row.originType)) return row.originType
      if (row.kind==='plugin' && (['official','experimental'].includes(row.pluginGroup)||/^@deepseek-ai\//.test(row.name))) return 'official'
      return row.pluginGroup==='community' ? 'community' : 'local'
    }
    function originLabel(row){
      return row.pluginGroup==='experimental' ? tr('官方 · 实验性','Official · Experimental') : originLabels[originOf(row)]
    }
    // Filter only the catalog returned to this viewer. Never infer bindings from
    // a provider, or treat a disabled resource / missing report as a live fault.
    const boundIds=new Set()
    for(const row of rows) for(const b of bindingsOf(row)) if(b.spaceId) boundIds.add(String(b.spaceId))
    if(attachedTo) boundIds.add(attachedTo) // keep a now-empty selection visible after unbind
    const statusLabels={all:tr('全部状态','All states'),enabled:tr('已启用','Enabled'),disabled:tr('已停用','Disabled'),
      bound:tr('有接入','Attached'),unbound:tr('无可见接入','No visible attachments'),pending:tr('待生效','Pending switch'),
      attention:tr('需关注','Needs attention')}
    const statusCounts=Object.fromEntries(Object.keys(statusLabels).map(key=>[key,0]))
    const originCounts={all:0,official:0,community:0,local:0}
    const visibleRows=[]
    const needsAttention=status=>['bad','warn'].includes(statusInfo(status).tone)
    for(const row of inView){
      if(sourceFilter!=='all' && srcOf(row)!==sourceFilter)continue
      if(activeKind!=='all' && row.kind!==activeKind)continue
      const bindings=bindingsOf(row)
      if(attachedTo && !bindings.some(b=>String(b.spaceId)===attachedTo))continue
      if(searchTerms.length){
        const hay=[row.name,row.description,row.id,row.version,row.kind,kindLabel(row.kind),originLabel(row),srcOf(row),sourceLabel(srcOf(row)),
          ...bindings.flatMap(b=>[b.spaceId,targetName(b.spaceId)])].join(' ').toLowerCase()
        if(!searchTerms.every(term=>hay.includes(term)))continue
      }
      const states=['all']
      if(typeof row.enabled==='boolean')states.push(row.enabled?'enabled':'disabled')
      if(Array.isArray(row.bindings))states.push(bindings.length?'bound':'unbound')
      if(pendingOf(row))states.push('pending')
      if(statusInfo(row.status).tone==='bad' || (row.enabled!==false && needsAttention(row.status)) ||
        bindings.some(b=>b.enabled!==false && needsAttention(b.status)) ||
        (row.kind==='mcp' && connectorsFor(row).some(c=>c.notify===true || needsAttention(c.state))))states.push('attention')
      // Each facet counts after the other filters, not after itself.
      const origin=originOf(row), originMatches=originFilter==='all'||originFilter===origin
      if(originMatches)for(const state of states)statusCounts[state]++
      if(!states.includes(statusFilter))continue
      originCounts.all++;originCounts[origin]++
      if(originMatches)visibleRows.push(row)
    }
    if(sortMode==='name'){
      const collator=new Intl.Collator(tr('zh-CN','en'),{numeric:true,sensitivity:'base'})
      visibleRows.sort((a,b)=>collator.compare(a.name||a.id,b.name||b.id))
    }else if(sortMode==='bindings')visibleRows.sort((a,b)=>bindingsOf(b).length-bindingsOf(a).length)
    var hasFilters = searchTerms.length>0 || sourceFilter !== 'all' || (view!=='pool' && kindFilter !== 'all') || originFilter!=='all' || statusFilter!=='all' || !!attachedTo

    function clearFilters() {
      if (busy) return
      setQuery('')
      setOriginFilter('all')
      setSourceFilter('all')
      setKindFilter('all')
      setStatusFilter('all');setAttachedTo('');setSortMode('default')
      dismissRowActions()
      searchField.current?.focus()
    }

    function switchView(next) {
      if (busy || next === view) return
      setView(next)
      setOriginFilter('all')
      dismissRowActions()
      if (next === 'spaces' && sourceFilter === 'pool') setSourceFilter('all')
    }

    function openBind(row) {
      if (busy) return
      var rid = String(row.id)
      if (editor && String(editor.id) === rid && editor.kind === 'bind') { setEditor(null); return }
      var targetId = defaultTargetFor(row)
      setConfirm(null)
      setEditor({
        kind: 'bind', id: row.id, rid: rid, targetId: targetId,
        mode: preferredModeFor(row, targetId),
        scopeText: '', scopeError: '',
      })
    }

    function openEdit(row, binding) {
      if (busy) return
      var rid = String(row.id)
      var targetId = String(binding.spaceId)
      if (editor && editor.kind === 'edit' && String(editor.id) === rid && String(editor.targetId) === targetId) { setEditor(null); return }
      setConfirm(null)
      setEditor({
        kind: 'edit', id: row.id, rid: rid, targetId: targetId,
        mode: preferredModeFor(row,targetId),
        scopeText: '', scopeError: '',
      })
    }

    function changeEditorTarget(row, targetId) {
      var existing = bindingFor(row, targetId)
      setEditor(Object.assign({}, editor, {
        targetId: targetId,
        mode: preferredModeFor(row, targetId),
        scopeText: '', scopeError: '',
      }))
      if (confirm) setConfirm(null)
    }

    function targetWithId(id) {
      const name=targetName(id)
      return name===id || name.endsWith(' ('+id+')') ? name : name+' ('+id+')'
    }

    function toggleVisibility(row) {
      if (busy || lock.current) return
      var next = row.visibility === 'public' ? 'private' : 'public'
      var payload = { action: 'visibility', id: row.id, visibility: next, confirmed: true }
      var text = next === 'public'
        ? tr('将“' + row.name + '”设为公开？其他实例可在资源中心看到并入池接入。公开不会直接发布凭据或历史，但共享档位仍可能共用账号与插件内记录。', 'Make "' + row.name + '" public? Other instances can discover and attach it from the Resource Center. Credentials and history are not published directly, but shared modes can still share accounts and in-plugin records.')
        : tr('将“' + row.name + '”设为私有？其他实例将不再能从公共池发现或接入它；已有接入的后续可用性由服务端按来源保护核对。', 'Make "' + row.name + '" private? Other instances will no longer discover or attach it from the public pool. The server checks source protection for existing attachments.')
      return askConfirm(String(row.id), payload, text, { done: tr('共享范围已更新。', 'Visibility updated.') })
    }

    function toggleRowEnabled(row) {
      if (busy || lock.current) return
      var next = !(row.enabled === true)
      var payload = { action: 'enable', id: row.id, enabled: next }
      if (row.kind === 'mcp') return runAction(payload)
      if (next) { return runAction(payload, { done: tr('已启用。', 'Enabled.') }) }
      var list = bindingsOf(row)
      if (list.length) {
        return askConfirm(String(row.id), Object.assign({}, payload, { confirmed: true }),
          tr('停用“' + row.name + '”？共享接入会暂停，独立副本不变。', 'Disable "' + row.name + '"? Shared attachments pause; independent copies stay unchanged.'),
          { done: tr('已停用。', 'Disabled.') })
      } else {
        return runAction(payload, { done: tr('已停用。', 'Disabled.') })
      }
    }

    function toggleBindingEnabled(row, binding) {
      if (busy || lock.current) return
      var next = !(binding.enabled === true)
      var target = targetName(binding.spaceId)
      var payload = { action: 'enable', id: row.id, targetId: String(binding.spaceId), enabled: next }
      if (row.kind === 'mcp') return runAction(payload)
      if (next) { return runAction(payload, { done: tr('接入已启用。', 'Attachment enabled.') }) }
      return askConfirm(String(row.id), Object.assign({}, payload, { confirmed: true }),
        tr('停用“' + target + '”对“' + row.name + '”的接入？正在使用该资源的任务可能受影响。', 'Disable "' + row.name + '" for "' + target + '"? Running tasks using this resource may be affected.'),
        { done: tr('接入已停用。', 'Attachment disabled.') })
    }

    function askRemove(row) {
      if (busy || lock.current) return
      return askConfirm(String(row.id), { action: 'remove', id: row.id, confirmed: true },
        tr('从公共池移除独立条目“' + row.name + '”？仅移除池内登记、共享范围和绑定记录，不会卸载或改写任何来源空间中的资源；仍有绑定时不能移除。', 'Remove standalone pool entry "' + row.name + '"? Only the pool registration, visibility and binding records are removed; nothing in source workspaces is uninstalled or rewritten. Entries with attachments cannot be removed.'),
        { done: tr('已从公共池移除。', 'Removed from the public pool.') })
    }

    function askPublish(row) {
      if (busy || lock.current) return
      return askConfirm(String(row.id), { action: 'publish', id: row.id, confirmed: true },
        tr('将“' + row.name + '”发布到公共池？会按来源当前版本与来源保护规则登记为池条目，其他实例可发现并接入；不会自动安装到任何实例，也不会复制凭据或历史。', 'Publish "' + row.name + '" to the public pool? A pool entry is registered from the source\'s current version under its source protection rules. Other instances can discover and attach it; nothing is installed automatically, and credentials or history are not copied.'),
        { done: tr('已发布到公共池。', 'Published to the public pool.') })
    }

    function toggleSourceEnabled(sourceId, enabled) {
      if (busy || lock.current) return
      if (!sourceId || sourceId === 'unknown' || sourceId === 'pool') return
      if (enabled) {
        return runAction({ action: 'source', sourceId: sourceId, enabled: true },
          { done: tr('来源级开关已恢复；单独停用的资源仍需逐个启用。', 'The source-level switch is restored; individually disabled resources still need enabling.') })
      }
      const fromSource=rows.filter(r=>srcOf(r)===sourceId)
      return askConfirm('source:' + sourceId, { action: 'source', sourceId: sourceId, enabled: false, confirmed: true },
        tr('停用来源“' + sourceLabel(sourceId) + '”？会停用整个来源，不限于筛选结果。该来源可见资源共 '+fromSource.length+' 项。相关接入及依赖此来源的池内 MCP 可能暂停，不会卸载或删除资源。', 'Disable source "' + sourceLabel(sourceId) + '"? This affects the entire source, not just filtered results. Visible resources: '+fromSource.length+'. Attachments and pool MCP servers that rely on it may pause. Nothing is uninstalled, deleted or rewritten.')+
        tr(' 独立副本不变。',' Independent copies stay unchanged.'),
        { done: tr('来源已停用。', 'Source disabled.') })
    }

    function askUnbind(row, binding) {
      if (busy || lock.current) return
      if (row.kind === 'mcp') return runAction({action:'unbind',id:row.id,targetId:String(binding.spaceId),mode:binding.mode})
      var target = targetName(binding.spaceId)
      return askConfirm(String(row.id), { action: 'unbind', id: row.id, targetId: String(binding.spaceId), confirmed: true },
        tr('断开“' + target + '”对“' + row.name + '”的接入？该实例将无法继续使用此资源；来源副本与本地数据不会被删除。', 'Disconnect "' + row.name + '" from "' + target + '"? The instance will no longer be able to use this resource. The source copy and local data will not be deleted.'),
        { done: tr('已断开接入。', 'Attachment removed.') })
    }

    function guideSync(row, binding) {
      if (busy || lock.current) return
      var target = targetName(binding.spaceId)
      setConfirm(null)
      setFeedback({
        kind: 'status', syncGuide: true,
        text: tr('“' + row.name + '”→“' + target + '”的可迁移配置请在本页下方的「配置同步」面板（Configuration sync）中预览并应用：先选来源与目标，再按字段勾选或回滚。资源行不会直接提交覆盖，也不会复制凭据或历史。', 'Migratable configuration for "' + row.name + '" → "' + target + '" is previewed and applied in the Configuration sync panel on this page: pick a source and targets, then select fields or roll back. Resource rows never submit overwrites or copy credentials or history.'),
      })
    }

    function askRestoreVersion(row, record) {
      if (!isHall() || busy || lock.current) return
      var target = versionLabel(record && record.version)
      var current = versionLabel(row.version)
      return askConfirm(String(row.id), { action: 'restoreVersion', id: row.id, archiveId: String(record.archiveId), confirmed: true },
        tr('将“' + row.name + '”恢复到归档版本 v' + target + '？当前版本 v' + current + ' 会先归档且可再恢复；若被已接入实例引用，会排队等待这些实例空闲后切换，不会中断正在运行的任务。', 'Restore "' + row.name + '" to archived version v' + target + '? Current version v' + current + ' is archived first and can be restored again. When attached instances reference it, the switch queues until they are idle and does not interrupt running work.'),
        { done: tr('版本恢复已提交。', 'Version restore submitted.') })
    }

    function askDeleteVersion(row, record) {
      if (!isHall() || busy || lock.current) return
      var target = versionLabel(record && record.version)
      return askConfirm(String(row.id), { action: 'deleteVersion', id: row.id, archiveId: String(record.archiveId), confirmed: true },
        tr('永久删除“' + row.name + '”的归档版本 v' + target + '？此操作不可撤销，不会卸载当前版本；若该版本仍被引用或被待生效迁移引用，服务端会拒绝并列出引用者。', 'Permanently delete archived version v' + target + ' of "' + row.name + '"? This cannot be undone; the active version is not uninstalled. If the release is still referenced or targeted by a pending switch, the server refuses and lists the references.'),
        { done: tr('归档版本已删除。', 'Archived version deleted.') })
    }

    function askCancelUpdate(row, pending) {
      if (!isHall() || busy || lock.current) return
      return askConfirm(String(row.id), { action: 'cancelUpdate', id: row.id, confirmed: true },
        tr('取消“' + row.name + '”排队中的版本迁移（v' + versionLabel(pending.fromVersion) + ' → v' + versionLabel(pending.version) + '）？当前版本保持不变，之后可重新发起。', 'Cancel the queued version switch for "' + row.name + '" (v' + versionLabel(pending.fromVersion) + ' → v' + versionLabel(pending.version) + ')? The current version stays unchanged and you can request it again later.'),
        { done: tr('排队迁移已取消。', 'Queued switch cancelled.') })
    }

    function modeImpact(mode, row, targetId) {
      var target = targetName(targetId)
      var suffix = ''
      if (mode === 'shared') {
        if (isCompatibilityWhitelist(row, mode)) {
          return tr('影响范围：“' + target + '”的插件接入。各自运行，同源联接可跟随设置，凭据和业务数据不随设置传播。', 'Impact: the target instance allowlist of "' + target + '". This is not same-runtime full sharing. Linked instances can sync eligible settings, not credentials or user data.') + suffix
        }
        return tr('“' + target + '”使用共享来源。只有明确共用的配置会联动；共用进程不代表共用全部设置。', '“' + target + '” uses this source. Only explicitly shared settings propagate; sharing a runtime alone does not share every setting.')
      }
      if (mode === 'scoped') {
        if (isCompatibilityWhitelist(row, mode)) {
          return tr('影响范围：这是旧版 scoped 的兼容引入路径，仅写入“' + target + '”的目标实例白名单，由该实例自己的进程加载，不是同进程分实例配置隔离，也不复制来源配置。', 'Impact: this is the compatibility-import path for legacy scoped; it only updates the target instance allowlist of "' + target + '", loaded by that instance in its own runtime. It is not same-runtime per-instance configuration isolation and copies no source configuration.') + suffix
        }
        if (!isPoolScopedMcp(row)) {
          return tr('当前资源未声明经验证的 scoped 支持，不能作为同进程分实例档接入。', 'This resource has not declared verified scoped support and cannot use the same-runtime per-instance tier.') + suffix
        }
        return tr('影响范围：仅“' + target + '”使用此绑定自己的身份与可选 scopeConfig；与同一公共池 MCP 服务的其他实例共用 owner 进程，隔离范围由服务端声明决定。scopeConfig 仅保存于本绑定、不在公有清单披露；这不是独立进程副本。', 'Impact: only "' + target + '" uses its own identity and optional scopeConfig for this attachment. It shares the owner runtime of this pool MCP server with other attached instances, with isolation determined by the server declaration. scopeConfig is stored only on this attachment and is not disclosed in the public catalog; this is not a separate runtime copy.') + suffix
      }
      if (mode === 'independent') {
        return tr('影响范围：仅“' + target + '”的独立副本；切换到此档不会复制现有配置，安装、授权与数据从各自起点开始。', 'Impact: only the separate copy in "' + target + '". Switching to this mode does not copy existing configuration; installation, authorization and data start fresh.') + suffix
      }
      return tr('此资源未报告支持任何共享档位，无法接入。', 'This resource reports no supported sharing mode and cannot be attached.')
    }

    function parseScopeConfig(text) {
      var raw = typeof text === 'string' ? text.trim() : ''
      if (!raw) return { ok: true, empty: true }
      var parsed
      try { parsed = JSON.parse(raw) } catch (_e) {
        return { ok: false, error: tr('作用域配置必须是有效的 JSON 对象文本。', 'Scope config must be valid JSON object text.') }
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, error: tr('作用域配置必须是平面 JSON 对象，不能是数组或 null。', 'Scope config must be a flat JSON object, not an array or null.') }
      }
      var keys = Object.keys(parsed)
      if (keys.length > 32) return { ok: false, error: tr('作用域配置最多包含 32 个字段。', 'Scope config may contain at most 32 fields.') }
      var out = {}
      var keyPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/
      var secretKey = /(?:secret|token|password|passwd|pwd|credential|authorization|cookie|private[_-]?key|api[_-]?key|access[_-]?key|bearer|session)/i
      var pathKey = /(?:^|[_-])(?:path|file|filepath|dir|directory|cwd|url|uri|command|cmd|env|headers|args)(?:$|[_-])/i
      var stringPattern = /^[A-Za-z0-9][A-Za-z0-9._:@+-]*$/
      var sensitiveValue = /(?:-----BEGIN|bearer\s+\S|(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,}|(?:AKIA|ASIA)[0-9A-Z]{12,}|xox[baprs]-[A-Za-z0-9-]{8,}|AIza[0-9A-Za-z_-]{10,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}|(?:api[-_]?key|apikey|password|passwd|pwd|secret|token|authorization|cookie|credential|access[-_]?key|secret[-_]?key)\s*[:=：]\s*\S)/i
      for (var i = 0; i < keys.length; i++) {
        var key = keys[i]
        var normalizedKey = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        if (!keyPattern.test(key) || key === 'constructor' || key === 'prototype' || secretKey.test(key) || pathKey.test(normalizedKey)) {
          return { ok: false, error: tr('作用域配置字段名必须是简短字母数字标识，且不得指向凭据、路径、命令或环境数据。', 'Scope config field names must be short alphanumeric identifiers and must not refer to credentials, paths, commands or environment data.') }
        }
        var value = parsed[key]
        if (typeof value === 'string') {
          if (value.length > 128 || /[\u0000-\u001f\u007f]/.test(value) || /[\\/]/.test(value) || value.indexOf('..') !== -1 || value.indexOf('://') !== -1 || /^[A-Za-z]:/.test(value) || value.charAt(0) === '~' || !stringPattern.test(value) || sensitiveValue.test(value)) {
            return { ok: false, error: tr('作用域配置的字符串值必须是简短标识，且不得像凭据或路径（最长 128 个字符）。', 'Scope config string values must be short labels and must not look like credentials or paths (at most 128 characters).') }
          }
          out[key] = value
        } else if (typeof value === 'number') {
          if (!isFinite(value)) return { ok: false, error: tr('作用域配置的数值必须是有限数字。', 'Scope config numbers must be finite.') }
          out[key] = value
        } else if (typeof value === 'boolean' || value === null) {
          out[key] = value
        } else {
          return { ok: false, error: tr('作用域配置的值只能是字符串、有限数字、布尔值或 null；不允许嵌套对象或数组。', 'Scope config values must be strings, finite numbers, booleans or null; nested objects and arrays are not allowed.') }
        }
      }
      var serialized = ''
      try { serialized = JSON.stringify(out) } catch (_e) { serialized = '' }
      if (!serialized) return { ok: false, error: tr('作用域配置无法序列化。', 'Scope config could not be serialized.') }
      if (serialized.length > 2048) return { ok: false, error: tr('作用域配置过大：序列化后最多 2048 个字符。', 'Scope config is too large: serialized JSON may be at most 2048 characters.') }
      return { ok: true, value: out }
    }

    function submitEditor(row) {
      if (!editor || busy || lock.current) return
      var supported = rowModes(row)
      var existing = bindingFor(row, editor.targetId)
      var allowed = supported.indexOf(editor.mode) !== -1 || !!(existing && existing.mode === editor.mode)
      if (!editor.targetId || !editor.mode || !allowed || row.visibility !== 'public') return
      var compatibility = isCompatibilityWhitelist(row, editor.mode)
      if (spaceMap.get(editor.targetId)?.isolationMode === 'isolated' && editor.mode !== 'independent') return
      var payload = { action: 'bind', id: row.id, targetId: String(editor.targetId), mode: editor.mode, confirmed: true }
      if (editor.mode === 'scoped' && isPoolScopedMcp(row)) {
        var scopeResult = parseScopeConfig(editor.scopeText)
        if (!scopeResult.ok) {
          setFeedback(null)
          setEditor(Object.assign({}, editor, { scopeError: scopeResult.error }))
          return
        }
        if (!scopeResult.empty) payload.scopeConfig = scopeResult.value
      }
      var opts = { done: tr('接入已保存。', 'Attachment saved.'), degraded: compatibility }
      if (editor.mode === 'shared' || compatibility) {
        var confirmText = compatibility
          ? tr('兼容引入：将插件“' + row.name + '”接入“' + targetName(editor.targetId) + '”？各自运行。共享联接的后续可共享设置会双向传播，可按插件退出。', 'Compatibility import: attach plugin "' + row.name + '" to "' + targetName(editor.targetId) + '"? This is not same-runtime full sharing or isolated configuration. Subsequent eligible settings edits sync both ways on shared links unless opted out.')
          : tr('将“' + row.name + '”接入“' + targetName(editor.targetId) + '”？可能使用来源账号和额度，仅明确共用的配置会联动。', 'Attach "' + row.name + '" to "' + targetName(editor.targetId) + '"? The provider account and quota may be shared. Only explicitly shared settings propagate.')
        return askConfirm(String(row.id), payload, confirmText, opts)
      } else {
        return runAction(payload, opts)
      }
    }

    function updateDraft(field, value) {
      var patch = {}
      patch[field] = value
      setAddDraft(Object.assign({}, addDraft, patch))
      setAddError('')
      if (confirm && confirm.anchor === 'add') setConfirm(null)
    }

    function toggleAdd() {
      if (busy) return
      if (adding) {
        setAdding(false); setAddError('')
        if (confirm && confirm.anchor === 'add') setConfirm(null)
      } else {
        setAdding(true); setAddError('')
        setEditor(null)
        if (confirm) setConfirm(null)
      }
    }

    function closeAdd() {
      if (busy) return
      setAdding(false); setAddError('')
      if (confirm && confirm.anchor === 'add') setConfirm(null)
    }

    function parseArgs(text) {
      return String(text || '').split(/\r?\n/).map(function (line) { return line.trim() }).filter(function (line) { return line.length > 0 })
    }

    function validHttpUrl(value) {
      return /^https?:\/\/\S+$/i.test(String(value || ''))
    }

    function validMcpName(name) {
      return /^[A-Za-z0-9_-]{1,32}$/.test(name) && !name.includes('__') && !name.endsWith('_') && name !== 'prototype' && !Object.prototype.hasOwnProperty.call(Object.prototype,name)
    }
    function submitAdd() {
      if (!isHall() || busy || lock.current) return
      var name = addDraft.name.trim()
      var version = addDraft.version.trim()
      var description = addDraft.description.trim()
      var transport = addDraft.transport === 'url' ? 'url' : 'stdio'
      if (!name) { setAddError(tr('请填写资源名称。', 'Enter a resource name.')); return }
      if (!validMcpName(name)) { setAddError(tr('连接器名称限 1–32 位字母、数字、短横线和下划线，不可含双下划线或以下划线结尾，请避开保留名称。','Use 1–32 letters, digits, hyphens or underscores. Avoid reserved names, double or trailing underscores.')); return }
      if (!version) { setAddError(tr('请填写版本号。', 'Enter a version.')); return }
      var mcpConfig
      if (transport === 'url') {
        var url = addDraft.url.trim()
        if (!validHttpUrl(url)) { setAddError(tr('请填写有效的 HTTP(S) 地址（url）。', 'Enter a valid HTTP(S) URL (url).')); return }
        mcpConfig = { url: url }
      } else {
        var command = addDraft.command.trim()
        if (!command) { setAddError(tr('请填写启动命令（command）。', 'Enter the startup command.')); return }
        mcpConfig = { command: command, args: parseArgs(addDraft.args) }
      }
      if (addDraft.ack !== true) {
        setAddError(tr('请先勾选确认：不支持 env、headers、账号或凭据等字段，只提交受支持的 command/args 或 url。', 'Confirm first: env, headers, accounts and credentials are not supported; only the supported command/args or url are submitted.'))
        return
      }
      var visibility = addDraft.visibility === 'public' ? 'public' : 'private'
      var resource = { kind: 'mcp', name: name, version: version, visibility: visibility, mcpConfig: mcpConfig }
      if (description) resource.description = description
      var scopedRequested = addDraft.scopedProtocol === true
      if (scopedRequested) resource.scopedProtocol = true
      var payload = { action: 'publish', resource: resource, confirmed: addDraft.ack === true }
      var done = visibility === 'public'
        ? tr('MCP 连接器已发布到公共池。', 'MCP server published to the public pool.')
        : tr('MCP 连接器已添加到资源中心。', 'MCP server added to the Resource Center.')
      var configLabel = transport === 'url' ? 'URL' : 'stdio: ' + mcpConfig.command
      var scopedNote = scopedRequested
        ? tr(' 已请求 scoped 同进程分实例档：发布前会真实连接核验服务端协议声明，未声明则拒绝发布该档。', ' Scoped same-runtime sharing was requested: publishing first performs a real connection probe to verify the server declaration; an undeclared server is rejected for this tier.')
        : ''
      setAddError('')
      if (visibility === 'public') {
        return askConfirm('add', Object.assign({}, payload, { confirmed: true }),
          tr('将独立 MCP 连接器“' + name + ' v' + version + '”（' + configLabel + '）公开到公共池？其他实例可以发现并接入；公开不等于授权任何账号或凭据。仅支持 command/args 或 url，不支持 env、headers、账号、凭据等字段。', 'Publish standalone MCP server "' + name + ' v' + version + '" (' + configLabel + ') to the public pool? Other instances can discover and attach it; visibility does not grant accounts or credentials. Only command/args or url are supported; env, headers, accounts and credentials are not.') + scopedNote,
          { done: done, resetAdd: true })
      } else {
        return runAction(payload, { done: done, resetAdd: true })
      }
    }

    function renderConfirmBlock(anchor) {
      if (!confirm || confirm.anchor !== anchor) return null
      return h('div', { className: 'rc-confirm', role: 'group', 'aria-label': tr('确认操作', 'Confirm action'), 'data-rc-confirm': anchor },
        h('p', null, confirm.text),
        h('div', { className: 'rc-actions' },
          h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'confirm', 'data-rc-id': anchor, disabled: !!busy, onClick: function () { if (lock.current) return; return runAction(confirm.payload, confirm.opts) } }, tr('确认', 'Confirm')),
          h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'cancel-confirm', 'data-rc-id': anchor, disabled: !!busy, onClick: function () { if (lock.current) return; setConfirm(null) } }, tr('取消', 'Cancel'))))
    }

    function pill(text, tone, role, extra) {
      var props = { className: 'rc-pill', 'data-tone': tone || 'muted', 'data-rc-role': role }
      if (extra) Object.assign(props, extra)
      return h('span', props, text)
    }

    // BEGIN managed pool controls
    var renameState = React.useState(null), renameDraft = renameState[0], renameSet = renameState[1]
    var renameEpoch = React.useRef(0)
    React.useEffect(function () { renameEpoch.current++; renameSet(null) }, [spaceId])

    function renameEdit(patch) {
      renameEpoch.current++
      renameSet(function (previous) { return previous && Object.assign({}, previous, patch, { preview: null, error: '' }) })
    }

    async function renameRequest(payload) {
      if (!isHall() || lock.current || poolBusy) return
      lock.current = true
      var epoch = ++renameEpoch.current
      setBusy('rename-' + payload.action)
      setFeedback(null)
      try {
        var result = await requestRef.current('/mcp-rename', payload)
        if (!alive.current || epoch !== renameEpoch.current) return
        if (!result || !result.ok) {
          var parts = String(result && result.error || '').split(' / ')
          throw new Error(parts.length === 2 ? tr(parts[0], parts[1]) : tr('操作失败，请刷新后重试。', 'Refresh the list and try again.'))
        }
        if (payload.action === 'inspect') {
          renameSet({ info: result, newName: result.name, candidateId: '', replacement: '' })
        } else if (payload.action === 'preview') {
          renameSet(Object.assign({}, renameDraft, { preview: result, error: '' }))
        } else {
          renameSet(null)
          setFeedback({ kind: 'status', text: tr('已保留接入并更新 MCP：', 'Updated MCP and retained attachments: ') + result.newName, needsReload: result.needsReload })
          await load({ quiet: true })
          if (typeof onChangedRef.current === 'function') onChangedRef.current(result)
        }
      } catch (e) {
        if (alive.current && epoch === renameEpoch.current) {
          var message = errorText(e, tr('请求失败，请重试。', 'Request failed. Try again.'))
          if (payload.action === 'inspect' || !renameDraft) setFeedback({ kind: 'error', text: message })
          else renameSet(Object.assign({}, renameDraft, { preview: null, error: message }))
        }
      } finally {
        lock.current = false
        if (alive.current) setBusy('')
      }
    }

    function renderRenameAction(row) {
      if (!isHall() || row.kind !== 'mcp') return null
      var label = srcOf(row) === 'pool' ? tr('更名 / 更新', 'Rename / update') : tr('找回旧接入', 'Recover attachments')
      return rowButton('mcp-rename', label, row.id, null, function () {
        if (poolBusy || lock.current) return
        setEditor(null); setConfirm(null); setPoolOpen(false); setAdding(false); renameSet(null)
        return renameRequest({ action: 'inspect', id: row.id })
      })
    }

    function renderRenamePanel() {
      if (!isHall()) return null
      if (busy === 'rename-inspect') return h('p', { role: 'status' }, tr('正在核对 MCP 来源…', 'Checking MCP sources…'))
      if (!renameDraft) return null
      var d = renameDraft, info = d.info, preview = d.preview, disabled = !!(busy || poolBusy)
      var source = info.type === 'source', reference = info.type === 'reference'
      var changed = source ? !!d.candidateId : !!(d.newName.trim() && (d.newName.trim() !== info.name || d.candidateId || d.replacement.trim()))
      function previewChange() {
        var body = { action: 'preview', id: info.id }
        if (!source) body.newName = d.newName.trim()
        if (d.candidateId) body.candidateId = d.candidateId
        if (info.edit === 'args' && d.replacement.trim()) {
          try { body.args = JSON.parse(d.replacement); if (!Array.isArray(body.args)) throw new Error() }
          catch { renameSet(Object.assign({}, d, { error: tr('请使用 JSON 数组，例如 ["server.js", "--stdio"]。', 'Enter a JSON array such as ["server.js", "--stdio"].') })); return }
        }
        if (info.edit === 'url' && d.replacement.trim()) body.url = d.replacement.trim()
        return renameRequest(body)
      }
      function matchLabel(match) {
        return match === 'exact' ? tr('端点一致', 'Same endpoint') : match === 'similar' ? tr('配置相近，需核对', 'Similar; review') : tr('旧记录无指纹，需核对', 'Legacy; unverified')
      }
      return h('section', { className: 'rc-form', 'data-rc-rename': info.id, 'aria-busy': disabled },
        h('h3', null, (source ? tr('找回旧接入：', 'Recover attachments: ') : tr('更名 / 更新 MCP：', 'Rename / update MCP: ')) + info.name),
        h('p', { className: 'rc-note' }, source
          ? tr('选择改名前的记录。仅迁移已有接入和对应工具组，不改写官方配置。', 'Choose the previous record. Only existing attachments and their tool groups move; official definitions stay intact.')
          : tr('池 ID 和接入保持不变。更换端点不迁移凭据。', 'The pool ID and attachments stay unchanged. Credentials never move to another endpoint.')),
        reference ? h('p', { className: 'rc-note' }, tr('原来源：', 'Previous source: ') + info.source + ' / ' + info.previous) : null,
        h('div', { className: 'rc-form-grid' },
          (source || reference) && info.candidates.length ? h('label', { className: 'rc-field' },
            h('span', null, source ? tr('旧接入（必选）', 'Previous attachment (required)') : tr('更新来源（可选）', 'Update source (optional)')),
            h('select', { className: 'dshws-select', autoFocus: true, disabled: disabled, 'data-rc-rename-field': 'candidate', value: d.candidateId,
              onChange: function (e) { renameEdit({ candidateId: e.target.value }) } },
              h('option', { value: '' }, source ? tr('请选择旧名称', 'Choose previous name') : tr('保留原引用', 'Keep current reference')),
              info.candidates.map(function (c) { return h('option', { key: c.id, value: c.id }, c.name + ' · ' + matchLabel(c.match)) }))) : null,
          !source ? h('label', { className: 'rc-field' }, h('span', null, tr('池内名称（必填）', 'Pool name (required)')),
            h('input', { type: 'text', className: 'dshws-input', autoFocus: !reference || !info.candidates.length, 'data-rc-rename-field': 'name', disabled: disabled, value: d.newName,
              onChange: function (e) { renameEdit({ newName: e.target.value }) } })) : null,
          info.edit ? h('label', { className: 'rc-field' }, h('span', null, info.edit === 'args' ? tr('替换参数（JSON 数组，可选）', 'Replace arguments (JSON array, optional)') : tr('同站新地址（可选）', 'New URL on same origin (optional)')),
            h('input', { type: info.edit === 'args' ? 'text' : 'url', className: 'dshws-input', autoComplete: 'off', 'data-rc-rename-field': 'replacement', disabled: disabled, value: d.replacement,
              onChange: function (e) { renameEdit({ replacement: e.target.value }) } }),
            h('span', null, tr('留空不变。请勿填写密钥。', 'Leave blank to keep current settings. Do not enter secrets.'))) : null),
        (source || reference) && !info.candidates.length ? h('p', { className: 'rc-warn' }, tr('未找到可沿用的记录，请检查来源、公开和启用状态。', 'No candidate found. Check the source, visibility and enablement.')) : null,
        info.candidates.length > 1 ? h('p', { className: 'rc-warn' }, tr('有多个候选，请核对名称后选择，不会自动合并。', 'Multiple candidates. Check the name before choosing; nothing is merged automatically.')) : null,
        preview ? h('div', { className: 'rc-impact', role: 'status' },
          h('strong', null, preview.oldName + ' → ' + preview.newName),
          preview.candidate ? h('span', null, preview.candidate + ' · ' + matchLabel(preview.match)) : null,
          h('span', null, tr('工具组变更：', 'Tool groups changed: ') + preview.groups)) : null,
        d.error ? h('p', { role: 'alert', className: 'dshws-next-error' }, d.error) : null,
        h('div', { className: 'rc-actions' },
          changed ? h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', disabled: disabled,
            'data-rc-action': preview ? 'rename-apply' : 'rename-preview',
            onClick: preview ? function () { return renameRequest({ action: 'apply', id: info.id, token: preview.token, confirmed: true }) } : previewChange },
          busy === 'rename-apply' ? tr('正在保存…', 'Saving…') : busy === 'rename-preview' ? tr('正在核对…', 'Checking…') : preview ? tr('确认更新', 'Confirm update') : tr('预览变更', 'Preview changes')) : null,
          h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', disabled: disabled, onClick: function () { renameEpoch.current++; renameSet(null) } }, tr('取消', 'Cancel'))))
    }
    // Source + package + version always stay together, including at confirmation.
    var updOpenState = React.useState(false), updOpen = updOpenState[0], updSetOpen = updOpenState[1]
    const [updFilter,setUpdFilter]=React.useState('all'),[updSource,setUpdSource]=React.useState('all')
    const [categories,setCategories]=React.useState(null)
    var updItemsState = React.useState(null), updItems = updItemsState[0], updSetItems = updItemsState[1]
    var updWorkState = React.useState(''), updWork = updWorkState[0], updSetWork = updWorkState[1]
    var updAskState = React.useState(null), updAsk = updAskState[0], updSetAsk = updAskState[1]
    var updNoteState = React.useState(null), updNote = updNoteState[0], updSetNote = updNoteState[1]
    var updRequest = React.useRef(0)
    React.useEffect(function () {
      updRequest.current++
      setCategories(null)
      updSetAsk(null); updSetOpen(false); updSetItems(null); updSetNote(null); updSetWork('')
    }, [spaceId])

    function updMessage(value) {
      var parts = typeof value === 'string' ? value.split(' / ') : []
      return parts.length === 2 ? tr(parts[0], parts[1]) : tr('请求失败，请刷新状态后重试。', 'Request failed. Refresh status and try again.')
    }
    async function updRun(body) {
      if (!isHall() || lock.current || updWork) return
      lock.current = true
      var seq = ++updRequest.current
      updSetWork(body.action); updSetNote(null); updSetAsk(null)
      try {
        var result = await requestRef.current('/pool-updates', body)
        if (!alive.current || seq !== updRequest.current) return
        if (result && Array.isArray(result.items)) updSetItems(result.items)
        if (result?.categories) setCategories(result.categories)
        if (!result || result.ok !== true || !Array.isArray(result.items)) {
          updSetNote({ error: true, text: updMessage(result && result.error) }); return
        }
        var row = result.items.find(function (r) { return r.id === body.id })
        var errors = result.items.filter(function (r) { return r.error }).length
        if (body.action === 'category-update' || body.action === 'category-auto') {
          const batch = result.result
          if (batch?.failed) updSetNote({error:true,text:tr('已更改 '+batch.changed+'，跳过 '+batch.skipped+'，失败 '+batch.failed+'。','Changed '+batch.changed+', skipped '+batch.skipped+', failed '+batch.failed+'.')})
          if (body.action === 'category-update') await load({quiet:true})
        } else if (body.action === 'check') {
          updSetNote({ error: !!errors, text: errors ? tr('检查完成，列表中有失败项，请逐项重试。', 'Check finished with errors. Retry the affected items below.') : tr('检查完成。', 'Check complete.') })
        } else if (body.action === 'auto') {
          updSetNote({ text: body.enabled ? tr('已保存自动更新设置。', 'Automatic updates enabled.') : tr('已关闭自动更新。', 'Automatic updates disabled.') })
        } else if (body.action === 'cancel') {
          updSetNote({ text: tr('已取消排队。', 'Queued update cancelled.') })
        } else if (body.action === 'update') {
          if (row && (row.pending || row.queued)) updSetNote({ text: tr('已排队，等待安全切换。','Queued for a safe switch.') })
          if (typeof onChangedRef.current === 'function') onChangedRef.current(result)
          await load({ quiet: true })
        } else if (result.running) updSetNote({ text: tr('后台正在更新，稍后刷新状态。', 'Background updates are running. Refresh status later.') })
      } catch (e) {
        if (alive.current && seq === updRequest.current) updSetNote({ error: true, text: updMessage(e && e.message) })
      } finally {
        lock.current = false
        if (alive.current && seq === updRequest.current) updSetWork('')
      }
    }
    function updButton(action, text, click, item, primary, disabled) {
      return h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm' + (primary ? ' dshws-btn-primary' : ''),
        'data-rc-action': 'updates-' + action, 'data-rc-id': item ? item.id : undefined,
        'aria-expanded': action === 'open' ? updOpen : undefined,
        'aria-pressed': action === 'auto' || action === 'category-auto' ? !!item.auto : undefined,
        disabled: !!(busy || updWork || disabled), onClick: click }, text)
    }
    function updRow(item) {
      var place = item.sourceId === 'main' ? tr('主界面', 'Main app') : tr('公共池', 'Pool')
      var body = { id: item.id, stamp: item.stamp, proof: item.proof, version: item.latest }
      var waiting = item.queued || item.pending
      var asking = updAsk && updAsk.id === item.id
      var status = !item.stamp ? tr('本地、开发联接或来源未验证，不在线更新', 'Local, linked or unverified source; not updated online') :
        item.pending ? tr('资源池等待切换至 ', 'Pool switch pending: ') + item.pending :
        item.queued ? tr('主界面排队中，等待空闲', 'Main app queued until idle') :
        item.error ? updMessage(item.error) : item.available ? tr('可更新', 'Update available') :
        item.applied ? tr('已写入磁盘', 'Installed on disk') :
        item.latest ? (item.current === item.latest ? tr('已是最新版', 'Up to date') : tr('本地版本不低于 latest', 'Not older than latest')) : tr('未检查', 'Not checked')
      return h('div', { key: item.id, className: 'rc-group rc-update-row', 'data-update-row': item.id },
        h('div', { className: 'rc-version' },
          h('div', { className: 'rc-version-info', style: { overflowWrap: 'anywhere' } },
            h('strong', null, place+' · '+kindLabel(item.kind||'plugin')), h('span', null, item.name),
            h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, (item.current || '—') + (item.available ? ' → ' + item.latest : '')),
            h('span', { className: item.error ? 'rc-warn' : undefined }, status),
            item.checkedAt ? h('time', { className: 'rc-note' }, new Date(item.checkedAt).toLocaleString(tr('zh-CN', 'en-US'), { hour12: false })) : null,
            item.backupId ? h('span', { className: 'rc-note' }, tr('备份 ', 'Backup ') + item.backupId) : null),
          item.stamp ? h('div', { className: 'rc-actions' },
            updButton('check', tr('检查', 'Check'), function () { updRun(Object.assign({}, body, { action: 'check' })) }, item, false, waiting),
            item.available && !waiting ? updButton('apply', tr('更新', 'Update'), function () { updSetAsk(Object.assign({}, body, { action: 'update' })) }, item, true) : null,
            item.queued ? updButton('cancel', tr('取消排队', 'Cancel queue'), function () { updSetAsk(Object.assign({}, body, { action: 'cancel' })) }, item) : null,
            item.auto || (!waiting && item.proof) ? updButton('auto', item.auto ? tr('自动更新：开', 'Auto-update: on') : tr('自动更新：关', 'Auto-update: off'), function () {
              updSetAsk(Object.assign({}, body, { action: 'auto', enabled: !item.auto }))
            }, item) : null) : null),
        asking ? h('div', { className: 'rc-confirm', role: 'group' },
          h('strong', null, place + ' · ' + item.name + ' ' + (item.current || '') + (updAsk.action === 'update' ? ' → ' + item.latest : '')),
          h('p', null, updAsk.action === 'auto' ? (updAsk.enabled ?
            tr('允许后台检查此来源并自动安装更新？', 'Check this source in the background and install updates automatically?') :
            tr('关闭此项自动更新？已交给资源池的版本切换需在版本记录中单独取消。', 'Disable automatic updates? Cancel any pending pool switch separately in version history.')) :
            updAsk.action === 'cancel' ? tr('取消排队？如为自动排队，同时关闭该项自动更新。', 'Cancel this queue? Automatically queued updates will also be switched off.') :
            tr('仅更新此来源，保留旧版。忙时排队，不会自动重启。', 'Update this source only and keep the previous release. Queue if busy; never restart automatically.')),
          h('div', { className: 'rc-actions' },
            updButton('confirm', tr('确认', 'Confirm'), function () { updRun(Object.assign({}, updAsk, { confirmed: true })) }, item, true),
            updButton('dismiss', tr('返回', 'Back'), function () { updSetAsk(null) }, item))) : null)
    }
    function renderUpdatesPanel() {
      if (!isHall()) return null
      const items=(updItems||[]).filter(i=>updSource==='all'||i.sourceId===updSource)
      const filters=[['all',tr('全部','All'),()=>true],['available',tr('可更新','Available'),i=>i.available&&!i.pending&&!i.queued&&!i.error],
        ['queued',tr('排队中','Queued'),i=>i.pending||i.queued],['error',tr('异常','Errors'),i=>i.error],['auto',tr('自动更新','Automatic'),i=>i.auto],
        ['unchecked',tr('未检查','Not checked'),i=>i.stamp&&!i.latest&&!i.error&&!i.pending&&!i.queued]]
      const filtered=items.filter(filters.find(f=>f[0]===updFilter)[2])
      return h('section', { className: 'rc-group rc-updates', 'data-rc-updates': true },
        h('div', { className: 'rc-toolbar' },
          updButton('open', updOpen ? tr('收起资源更新', 'Hide resource updates') : tr('资源更新', 'Resource updates'), function () {
            updSetOpen(!updOpen); updSetAsk(null)
            if (!updOpen) updRun({ action: 'list' })
          }),
          updOpen ? updButton('check-all', tr('检查全部更新', 'Check all updates'), function () { updRun({ action: 'check' }) }, null, true) : null,
          updOpen ? updButton('refresh', tr('刷新状态', 'Refresh status'), function () { updRun({ action: 'list' }) }) : null),
        updOpen ? h('div', { className: 'rc-group rc-update-items', 'aria-busy': !!updWork },
          view === 'pool' && h('p', { className: 'rc-note' }, tr('分类操作只改共享来源，不改独立副本。自动更新默认关闭，整类开关覆盖该类已有选择，之后可再单独调整。手动更新不受开关或下方筛选限制。', 'Category actions apply to shared sources only. Automatic updates start off. A category switch replaces individual choices, which you can adjust again. Manual updates ignore these switches and list filters.')),
          view === 'pool' && ['plugin','mcp','skill'].map(kind=>{
            const label=kindLabel(kind), auto=categories?.[kind]===true, unavailable=typeof categories?.[kind]!=='boolean'
            return h('div',{key:kind,className:'rc-update-class','data-update-kind':kind},h('strong',null,label),
              updButton('category-auto',label+tr('自动更新：',' auto: ')+(unavailable?'—':auto?tr('开','On'):tr('关','Off')),
                ()=>updRun({action:'category-auto',kind,enabled:!auto,confirmed:true}),{id:kind,auto},false,unavailable),
              updButton('category-update',tr('一键更新全部','Update all ')+label,
                ()=>updRun({action:'category-update',kind,confirmed:true}),{id:kind},false,unavailable))
          }),
          updWork ? h('div', { role: 'status' }, updWork === 'check' ? tr('正在检查版本…', 'Checking versions…') : updWork === 'update' ? tr('正在校验并更新…', 'Verifying and updating…') : tr('正在读取或保存状态…', 'Reading or saving status…')) : null,
          updNote ? h('div', { className: updNote.error ? 'rc-warn' : 'rc-impact', role: updNote.error ? 'alert' : 'status' }, updNote.text) : null,
          updItems && !updItems.length ? h('div', { className: 'rc-empty' }, tr('尚无可检查的资源。', 'No resources to check yet.')) : null,
          !!updItems?.length&&h('div',{className:'rc-actions'},
            h('select',{className:'dshws-select','aria-label':tr('更新来源','Update source'),'data-update-source':true,value:updSource,onChange:e=>{updSetAsk(null);setUpdSource(e.target.value)}},
              h('option',{value:'all'},tr('全部来源','All sources')),h('option',{value:'main'},tr('主界面','Main app')),h('option',{value:'pool'},tr('公共池','Pool'))),
            h('select',{className:'dshws-select','aria-label':tr('更新状态','Update status'),'data-update-filter':true,value:updFilter,onChange:e=>{updSetAsk(null);setUpdFilter(e.target.value)}},
              filters.map(([key,label,match])=>h('option',{key,value:key},label+' ('+items.filter(match).length+')')))),
          !!updItems?.length&&!filtered.length&&h('div',{className:'rc-note'},tr('没有符合条件的更新项。','No matching updates.')),
          filtered.map(updRow)) : null)
    }
    // END managed pool controls
    function rowResult(id) {
      if(actionRow!==String(id) || !['test','reconnect','enable'].includes(actionTarget)) return null
      const pending=busy===actionTarget
      if(!feedback && !pending)return null
      return h('div',{'data-rc-result':String(id),role:feedback?.kind==='error'?'alert':'status',className:feedback?.kind==='error'?'dshws-next-error':'dshws-next-notice'},
        pending?(actionTarget==='reconnect'?tr('正在重连，请稍候…','Reconnecting…'):tr('正在处理…','Working…')):feedback.text,
        '')
    }
    function followLabel(mode){
      return mode==='pool'?tr('跟随公共池','Follow pool'):mode==='main'?tr('跟随主界面','Follow Main'):tr('本地独立','Local only')
    }
    async function applyFollow(choice){
      if(lock.current || !isHall() || !following?.revision)return
      lock.current=true;setBusy('follow');showFollowMessage(null);setActionRow('')
      try {
        const response=await requestRef.current('/resource-follow',{...choice,confirmed:true,revision:following.revision})
        if(!alive.current)return
        if(!response?.ok)throw Error(response?.error||tr('配置已变化，请刷新。','Settings changed. Refresh first.'))
        setFollowing(response);chooseFollow(null)
        showFollowMessage({id:choice.id,text:tr('已保存。','Saved.')})
      } catch(e){if(alive.current)showFollowMessage({id:choice.id,error:true,text:e.message})}
      finally {lock.current=false;if(alive.current)setBusy('')}
    }
    function renderFollow(row){
      if(row.kind!=='plugin' || !Array.isArray(following?.rows))return null
      const items=following.rows.filter(v=>v.id===row.id)
      if(!items.length)return null
      const choice=followChoice?.id===row.id?followChoice:null
      const conflict=items.find(v=>v.status==='conflict')
      const button=(label,action,key)=>h('button',{key,type:'button',className:'dshws-btn dshws-btn-sm',disabled:!!busy,onClick:action},label)
      return h('div',{'data-follow-id':row.id,className:'rc-group'},
        h('strong',null,tr('插件设置来源','Plugin settings source')),
        items.map(v=>h('div',{key:v.targetId,className:'rc-actions'},h('span',null,targetName(v.targetId)),
          pill(followLabel(v.mode),v.mode==='local'?'muted':'accent','config-source'),
          v.status==='blocked'?h('span',{className:'rc-note'},tr('独立、停用、受保护或无法核实挂载','Separate, disabled, protected or unverified mount')):null,
          isHall() && v.choices.filter(m=>m!==v.mode).map(mode=>button(followLabel(mode),()=>chooseFollow({id:row.id,action:'set',mode,targetId:v.targetId}),mode)))),
        conflict && h('div',{className:'rc-warn',role:'status'},tr('差异字段未同步。可在大厅选择一方的全部可共享设置：','Conflicting fields not synced. Choose a source for all eligible settings in the Hall:'),
          isHall() && conflict.conflictIds.map(targetId=>button(targetName(targetId),()=>chooseFollow({id:row.id,action:'resolve',targetId}),targetId))),
        choice && h('div',{className:'rc-confirm'},h('strong',null,targetName(choice.targetId)+' · '+(choice.action==='resolve'?tr('采用此实例的设置','Use settings from this instance'):followLabel(choice.mode))),
          h('p',null,choice.mode==='local'?tr('保留现有设置，以后独立修改。','Keep the current settings and stop following.'):tr('将同步同一来源的可共享字段，后续修改会双向传播。凭据、端口、权限和业务数据不参与。','Eligible fields will sync both ways within this source. Credentials, ports, permissions and plugin data stay separate.')),
          button(tr('确认','Confirm'),()=>applyFollow(choice)),button(tr('取消','Cancel'),()=>chooseFollow(null))),
        followMessage?.id===row.id && h('span',{role:followMessage.error?'alert':'status'},followMessage.text))
    }
    function rowButton(action, text, id, target, extra, variant) {
      if((action==='reconnect'||action==='connector-reconnect') && busy==='reconnect' && actionRow===String(id))text=tr('重连中…','Reconnecting…')
      var props = {
        type: 'button',
        className: 'dshws-btn dshws-btn-sm' + (variant === 'primary' ? ' dshws-btn-primary' : '') + (variant === 'danger' ? ' dshws-btn-danger' : ''),
        'data-rc-action': action,
        'data-rc-id': String(id),
        disabled: !!busy,
        onClick: extra,
      }
      if (target !== undefined && target !== null) props['data-rc-target'] = String(target)
      return h('button', props, text)
    }

    function renderEditor(row, rid, supported, existing) {
      if (!editor || String(editor.id) !== rid) return null
      var editing = editor.kind === 'edit'
      var targets = targetsFor(row)
      if (editing && editor.targetId && !targets.some(function (t) { return t.id === String(editor.targetId) })) targets.push({ id: String(editor.targetId), name: targetName(editor.targetId) })
      const isolated = spaceMap.get(editor.targetId)?.isolationMode === 'isolated'
      var isAllowed = (!isolated || editor.mode === 'independent') && (supported.indexOf(editor.mode) !== -1 || !!(existing && existing.mode === editor.mode))
      var isPublic = row.visibility === 'public'
      var warning = modeWarningText(row, editor.mode)
      var showScope = isPoolScopedMcp(row) && editor.mode === 'scoped'
      return h('div', { className: 'rc-editor', 'data-rc-editor': rid },
        h('h3', null, editing ? tr('编辑接入：', 'Edit attachment: ') + row.name : tr('接入到实例：', 'Attach resource: ') + row.name),
        h('div', { className: 'rc-editor-grid' },
          h('label', { className: 'rc-field' },
            h('span', null, tr('目标实例', 'Target instance')),
            h('select', { className: 'dshws-select', 'data-rc-editor-target': rid, value: String(editor.targetId || ''), disabled: !!busy || editing, 'aria-label': tr('目标实例', 'Target instance'), onChange: function (e) { changeEditorTarget(row, e.target.value) } },
              targets.map(function (t) { return h('option', { key: t.id, value: t.id }, t.name + (t.id === spaceId ? ' · ' + tr('当前空间', 'This workspace') : '')) })))),
        h('fieldset', { className: 'rc-mode-field' },
          h('legend', null, isolated ? tr('隔离空间仅支持独立副本','Isolated workspaces require independent copies') : tr('共享档位', 'Sharing mode')),
          h('div', { className: 'rc-mode-list' },
            MODES.filter(m => !isolated || m === 'independent').map(function (m) {
              var supportedMode = supported.indexOf(m) !== -1
              var keepExisting = !!(existing && existing.mode === m)
              var allowed = supportedMode || keepExisting
              return h('label', { key: m, className: 'rc-mode', 'data-checked': editor.mode === m, 'data-disabled': !allowed, 'data-rc-mode-option': m, title: allowed ? undefined : modeUnsupportedReason(row, m) },
                h('input', { type: 'radio', name: 'rc-mode-' + rid, value: m, checked: editor.mode === m, disabled: !!busy || !allowed, 'data-rc-mode-input': m, onChange: function () { setEditor(Object.assign({}, editor, { mode: m, scopeError: '' })); setConfirm(null) } }),
                h('span', { className: 'rc-mode-body' }, h('strong', null, modeLabel(m, row)), h('span', { className: 'dshws-next-muted' }, modeDescription(m, row))))
            }))),
        warning ? h('div', { className: 'rc-confirm', role: 'note', 'data-rc-mode-warning': rid, 'data-rc-warning-mode': editor.mode },
          h('span', null, warning)) : null,
        showScope ? h('label', { className: 'rc-field', 'data-rc-scope-field': rid },
          h('span', null, tr('实例配置（可选 JSON 对象）', 'Instance scope config (optional JSON object)')),
          h('textarea', {
            className: 'dshws-input rc-args', 'data-rc-scope-config': rid, 'data-rc-role': 'scope-config',
            rows: 3, value: editor.scopeText || '', disabled: !!busy,
            'aria-label': tr('实例配置 JSON 对象', 'Instance scope config JSON object'),
            'aria-invalid': editor.scopeError ? true : undefined,
            placeholder: '{ "tenant": "blue", "shard": 1 }',
            onChange: function (e) { setEditor(Object.assign({}, editor, { scopeText: e.target.value, scopeError: '' })); if (confirm) setConfirm(null) },
          }),
          h('span', { className: 'rc-note', 'data-rc-role': 'scope-config-note' }, tr('可选。仅保存到本绑定，不在公有清单披露；留空则不提交、不覆盖已有配置。仅限平面 JSON 对象：短字母数字字段、字符串/数字/布尔/null 原始标量，禁止凭据和路径，最多 32 个字段、2 KB。', 'Optional. Saved only on this attachment and never disclosed in the public catalog. Leave blank to omit it and keep any existing setting unchanged. Flat JSON object only: short alphanumeric field names, string/number/boolean/null scalars, no credentials or paths, at most 32 fields and 2 KB.'))) : null,
        editor.scopeError ? h('p', { role: 'alert', className: 'dshws-next-error', 'data-rc-scope-error': rid }, editor.scopeError) : null,
        h('div', { className: 'rc-impact', role: 'note', 'data-rc-impact': rid },
          h('strong', null, tr('授权与影响', 'Authorization and impact')),
          h('span', null, !isPublic ? tr('当前资源为私有，需先开放共享后才能接入。', 'This resource is private. Share it publicly before attaching.')
            : !editor.targetId ? tr('没有可接入的目标实例；该资源属于当前来源，不能接回自己。', 'No eligible target instance is available. A row cannot be attached back to its own source.')
            : modeImpact(isAllowed ? editor.mode : '', row, editor.targetId)),
          h('span', { className: 'dshws-next-muted' }, tr('保存绑定会启用该接入；要暂停请使用绑定行的「停用」。服务端仍会核对权限、来源保护和待审批，提交不会自动批准。', 'Saving an attachment enables it; use Disable on the binding row to pause it. The server still checks permissions, source protection and approvals; submitting never auto-approves.'))),
        h('div', { className: 'rc-actions' },
          h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'submit-bind', 'data-rc-id': rid, disabled: !!busy || !editor.targetId || !editor.mode || !isAllowed || !isPublic, onClick: function () { return submitEditor(row) } }, editing ? tr('保存绑定', 'Save binding') : tr('确认接入', 'Confirm attach')),
          h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'close-editor', 'data-rc-id': rid, disabled: !!busy, onClick: function () { setEditor(null); setConfirm(null) } }, tr('取消', 'Cancel'))))
    }

    function renderEditorSection(row, rid) {
      var list = bindingsOf(row).filter(b=>!spaceId || b.spaceId === spaceId)
      var supported = rowModes(row)
      var existing = editor && String(editor.id) === rid ? bindingFor(row, editor.targetId) : null
      return h(React.Fragment, null,
        list.length > 0 && h('div', { className: 'rc-bindings', 'data-rc-bindings': rid },
          h('div', { className: 'rc-bindings-head' }, h('span', null, tr('已接入实例', 'Attached instances')), h('span', { className: 'dshws-badge' }, String(list.length))),
          list.map(function (b, index) {
            var targetId = String(b.spaceId === undefined || b.spaceId === null ? '' : b.spaceId)
            var st = statusInfo(b.status)
            var bindingWarning = modeWarningText(row, b.mode)
            return h('div', { key: targetId || ('binding-' + index), className: 'rc-binding', 'data-rc-binding': targetId, 'data-rc-binding-id': rid },
              h('div', { className: 'rc-binding-info' },
                h('strong', null, targetName(b.spaceId)),
                targetId === spaceId && spaceId ? pill(tr('本空间', 'This workspace'), 'accent', 'current-target') : null,
                h('span', { className: 'rc-bind-mode', 'data-rc-role': 'binding-mode', title: bindingWarning || undefined }, modeLabel(b.mode, row)),
                bindingWarning ? pill(isCompatibilityWhitelist(row, b.mode) ? tr('非真实同进程', 'Not same-runtime') : tr('未验证', 'Unverified'), 'warn', 'binding-mode-warning', { title: bindingWarning }) : null,
                pill(b.enabled === true ? tr('已启用', 'Enabled') : b.enabled === false ? tr('已停用', 'Disabled') : tr('启用未报告', 'Enablement not reported'), b.enabled === true ? 'ok' : 'muted', 'binding-enabled'),
                pill(st.text, st.tone, 'binding-status')),
              h('div', { className: 'rc-actions' },
                rowButton('edit-binding', tr('编辑', 'Edit'), row.id, targetId, function () { openEdit(row, b) }),
                srcOf(row) !== 'pool' ? rowButton('sync', tr('同步配置', 'Sync config'), row.id, targetId, function () { return guideSync(row, b) }) : null,
                rowButton('binding-enable', b.enabled === true ? tr('停用'+targetName(targetId)+'的接入', 'Disable for '+targetName(targetId)) : tr('启用'+targetName(targetId)+'的接入', 'Enable for '+targetName(targetId)), row.id, targetId, function () { return toggleBindingEnabled(row, b) }),
                rowButton('unbind', tr('仅解除'+targetName(targetId)+'接入', 'Detach only '+targetName(targetId)), row.id, targetId, function () { return askUnbind(row, b) }, 'danger')))
          })),
        list.length === 0 && h('p', { className: 'dshws-next-muted', 'data-rc-bindings-empty': rid }, tr('尚未接入任何实例。', 'Not attached to any instance.')),
        renderEditor(row, rid, supported, existing),
        renderConfirmBlock(rid))
    }

    function archiveButton(action, text, rid, archiveId, onClick, variant) {
      return h('button', {
        type: 'button',
        className: 'dshws-btn dshws-btn-sm' + (variant === 'primary' ? ' dshws-btn-primary' : '') + (variant === 'danger' ? ' dshws-btn-danger' : ''),
        'data-rc-action': action,
        'data-rc-id': String(rid),
        'data-rc-archive-id': String(archiveId),
        disabled: !!busy,
        onClick: onClick,
      }, text)
    }

    function renderVersionSection(row, rid) {
      if (srcOf(row) !== 'pool') return null
      var pending = pendingOf(row)
      var versions = versionsOf(row)
      var hall = isHall()
      if (!hall && !pending && !versions.length) return null
      var pendingTitle = pending
        ? (pending.kind === 'restore'
          ? tr('待生效恢复：v' + versionLabel(pending.fromVersion) + ' → v' + versionLabel(pending.version), 'Queued restore: v' + versionLabel(pending.fromVersion) + ' → v' + versionLabel(pending.version))
          : tr('待生效迁移：v' + versionLabel(pending.fromVersion) + ' → v' + versionLabel(pending.version), 'Queued switch: v' + versionLabel(pending.fromVersion) + ' → v' + versionLabel(pending.version)))
        : ''
      return h('div', { className: 'rc-versions', 'data-rc-versions': rid },
        h('div', { className: 'rc-versions-head' },
          h('strong', null, tr('版本与迁移', 'Versions and migration')),
          hall
            ? h('span', { className: 'dshws-next-muted' }, tr('仅大厅可恢复、删除或取消排队', 'Restore, delete and cancel are hall-only'))
            : h('span', { className: 'dshws-next-muted' }, tr('只读：变更请到大厅', 'Read-only: make changes in the Hall'))),
        pending ? h('div', { className: 'rc-pending', 'data-rc-pending': rid },
          h('strong', null, pendingTitle),
          pending.requestedAt && timeLabel(pending.requestedAt)
            ? h('span', { className: 'rc-meta', 'data-rc-role': 'pending-requested' }, tr('请求时间：', 'Requested: ') + timeLabel(pending.requestedAt))
            : null,
          typeof pending.archiveId === 'string' && pending.archiveId
            ? h('span', { className: 'rc-meta', 'data-rc-role': 'pending-archive' }, tr('归档引用：', 'Archive: ') + pending.archiveId)
            : null,
          h('span', { className: 'dshws-next-muted' }, tr('等待引用此资源的现有实例空闲后切换，不会自动中断任务。', 'Applies once attached instances are idle; running work is never interrupted automatically.')),
          hall ? h('div', { className: 'rc-actions' },
            rowButton('cancel-update', tr('取消排队', 'Cancel queued switch'), row.id, null, function () { return askCancelUpdate(row, pending) }, 'danger')) : null) : null,
        versions.length ? h('div', { 'data-rc-version-list': rid }, versions.map(function (v, index) {
          var stamp = timeLabel(v.archivedAt)
          return h('div', { key: String(v.archiveId) + '-' + index, className: 'rc-version', 'data-rc-version': String(v.archiveId) },
            h('div', { className: 'rc-version-info' },
              h('strong', null, 'v' + versionLabel(v.version)),
              pill(tr('归档版本', 'Archived release'), 'muted', 'version-state'),
              stamp ? h('span', { className: 'rc-meta', 'data-rc-role': 'version-archived-at' }, tr('归档时间：', 'Archived: ') + stamp) : null),
            hall ? h('div', { className: 'rc-actions' },
              archiveButton('restore-version', tr('恢复此版本', 'Restore version'), row.id, v.archiveId, function () { return askRestoreVersion(row, v) }, 'primary'),
              archiveButton('delete-version', tr('删除此版本', 'Delete version'), row.id, v.archiveId, function () { return askDeleteVersion(row, v) }, 'danger')) : null)
        })) : (hall ? h('p', { className: 'rc-note', 'data-rc-versions-empty': rid }, tr('尚无归档版本。', 'No archived versions yet.')) : null))
    }

    function renderMigrationPreview(row, rid, list) {
      if (!isHall() || row.kind !== 'plugin') return null
      // Bound plugins only: first pass is a list derived from the current
      // attachments with per-item operations. Never invent same-runtime
      // isolation for a resource kind that cannot provide it.
      if (srcOf(row) !== 'pool' && !list.length) return null
      return h('div', { className: 'rc-migration', 'data-rc-migration': rid },
        h('strong', null, tr('迁移预览', 'Migration preview')),
        h('p', { className: 'rc-note' }, tr('基于当前已接入的实例（现有绑定）列出；可逐项编辑档位、停用或断开以释放引用。只有公共池自有且经协议验证声明支持的 MCP 可使用 scoped 同进程分实例档；插件白名单只是兼容引入，由目标实例自己的进程加载，不冒充同进程。', 'Derived from the currently attached instances (existing bindings). Edit a tier, disable or disconnect each item to release references. Only pool-owned MCP servers with verified scoped protocol support may use the same-runtime per-instance tier; plugin allowlists are compatibility imports loaded by the target instance in its own runtime, never presented as same-runtime sharing.')),
        list.length ? h('div', { 'data-rc-migration-list': rid }, list.map(function (b, index) {
          var targetId = String(b.spaceId === undefined || b.spaceId === null ? '' : b.spaceId)
          var bst = statusInfo(b.status)
          var migrationWarning = modeWarningText(row, b.mode)
          return h('div', { key: 'mig-' + targetId + '-' + index, className: 'rc-migration-item', 'data-rc-migration-item': targetId },
            h('div', { className: 'rc-binding-info' },
              h('strong', null, targetName(b.spaceId)),
              h('span', { className: 'rc-bind-mode', title: migrationWarning || undefined }, modeLabel(b.mode, row)),
              migrationWarning ? pill(isCompatibilityWhitelist(row, b.mode) ? tr('非真实同进程', 'Not same-runtime') : tr('未验证', 'Unverified'), 'warn', 'migration-mode-warning', { title: migrationWarning }) : null,
              pill(b.enabled === true ? tr('已启用', 'Enabled') : b.enabled === false ? tr('已停用', 'Disabled') : tr('启用未报告', 'Enablement not reported'), b.enabled === true ? 'ok' : 'muted', 'migration-enabled'),
              pill(bst.text, bst.tone, 'migration-status')),
            h('div', { className: 'rc-actions' },
              rowButton('migration-edit', tr('改档', 'Edit tier'), row.id, targetId, function () { openEdit(row, b) }),
              rowButton('migration-enable', b.enabled === true ? tr('停用', 'Disable') : tr('启用', 'Enable'), row.id, targetId, function () { return toggleBindingEnabled(row, b) }),
              rowButton('migration-unbind', tr('断开', 'Disconnect'), row.id, targetId, function () { return askUnbind(row, b) }, 'danger')))
        })) : h('p', { className: 'rc-note', 'data-rc-migration-empty': rid }, tr('目前没有已接入的实例，迁移无需等待。', 'Nothing is attached, so a migration does not wait.')))
    }

    function renderConnectors() {
      if (!loaded || !connectors.length) return null
      const matched=hasFilters||view==='pool'?new Set(visibleRows.filter(r=>r.kind==='mcp').flatMap(connectorsFor)):null
      const shown=matched?connectors.filter(c=>matched.has(c)):connectors
      if (!shown.length) return null
      return h('section', { className: 'rc-connectors', 'data-rc-connectors': true, 'aria-label': tr('真实连接状态', 'Live connector status') },
        h('h3', null, tr('真实连接状态（' + shown.length + '）', 'Live connector status (' + shown.length + ')')),
        h('p', { className: 'rc-note' }, tr('来自实际服务报告的连接器状态，与是否启用、开放或已接入无关；离线时不会自动重载宿主，可按需手动重连。', 'Reported by the live service, separate from enabled, public or attached state. Offline connectors never reload a host automatically; reconnect manually when needed.')),
        shown.map(function (c, index) {
          var server = typeof c.server === 'string' && c.server ? c.server : '?'
          var cst = statusInfo(c.state)
          var host = typeof c.host === 'string' && c.host ? c.host : ''
          var code = typeof c.code === 'string' && c.code ? c.code : ''
          var reason = typeof c.reason === 'string' && c.reason ? c.reason : ''
          var source = typeof c.sourceId === 'string' && c.sourceId ? sourceLabel(c.sourceId) : tr('未报告', 'Not reported')
          var rowId = typeof c.rowId === 'string' && c.rowId ? c.rowId : ''
          var canReconnect = c.recoverable === true && rowId !== ''
          return h('div', { key: String(server) + '-' + index, className: 'rc-connector', 'data-rc-connector': server, 'data-rc-connector-index': String(index) },
            h('div', { className: 'rc-connector-head' },
              h('strong', null, server),
              pill(cst.text, cst.tone, 'connector-state'),
              typeof c.mode === 'string' && c.mode ? pill(modeLabel(c.mode, c.mode === 'scoped' ? { kind: 'mcp', sourceId: 'pool', modes: ['scoped'] } : null), 'muted', 'connector-mode') : null,
              host ? h('span', { className: 'rc-meta', 'data-rc-role': 'connector-host' }, tr('宿主：', 'Host: ') + host) : null,
              c.recoverable === true ? pill(tr('可手动重连', 'Recoverable'), 'warn', 'connector-recoverable') : null,
              c.notify === true ? pill(tr('需要提醒', 'Needs attention'), 'warn', 'connector-notify') : null),
            h('div', { className: 'rc-meta' },
              h('span', { 'data-rc-role': 'connector-source' }, tr('来源：', 'Source: ') + source),
              rowId ? h('span', null, 'ID ', h('code', null, rowId)) : null,
              code ? h('span', { 'data-rc-role': 'connector-code' }, tr('代码：', 'Code: ') + code) : null),
            reason ? h('p', { className: 'rc-desc', 'data-rc-role': 'connector-reason' }, reason) : null,
            rowId ? rowResult(rowId) : null,
            canReconnect ? h('div', { className: 'rc-actions' },
              rowButton('connector-reconnect', tr('手动重连', 'Reconnect'), rowId, null, function () {
                return runAction({ action: 'reconnect', id: rowId }, { done: tr('重连请求已提交。', 'Reconnect requested.') })
              })) : null)
        }))
    }

    function removalLabel(row) {
      const control = row.mcpControl
      return control?.sourceId === 'pool'
        ? tr('全部解除并卸载池内安装（含配置和本地授权）','Detach all and uninstall pool copy, configuration and local authorization')
        : tr('全部解除并删除'+sourceLabel(control?.sourceId || srcOf(row))+'原始连接','Detach all and delete original connector in '+sourceLabel(control?.sourceId || srcOf(row)))
    }
    function mcpCommands(row) {
      const c = row.mcpControl
      if (!isHall() && !c?.canStop) return null
      const reason = !c?.originId ? tr('无法核对来源，请刷新。','Cannot verify source. Refresh first.') :
        !c.canStop ? tr('缺少停止共享服务的权限。','Permission to stop the service is missing.') :
        !c.canDelete ? (c.sourceId==='pool'?tr('缺少卸载池内安装的权限。','Permission to uninstall the pool copy is missing.'):tr('缺少删除原始连接的权限。','Permission to delete the original connector is missing.')) : ''
      const contents = h('div',{className:'rc-actions rc-mcp-global'},
        h('button',{type:'button',className:'dshws-btn dshws-btn-sm','data-rc-action':'row-enable','data-rc-id':row.id,disabled:!!busy || !c?.canStop,
          onClick:()=>toggleRowEnabled(row)},row.enabled?tr('停止整个共享服务（保留接入）','Stop shared service; keep attachments'):tr('开启共享服务','Start shared service')),
        h('button',{type:'button',className:'dshws-btn dshws-btn-sm dshws-btn-danger','data-rc-action':'remove-all','data-rc-id':row.id,title:reason||undefined,
          disabled:!!busy || !c?.canDelete,onClick:()=>runAction({action:'remove-all',id:row.id,originId:c.originId,revision:c.revision})},removalLabel(row)),
        h('span',{className:'rc-note'},reason || tr('包括主界面；其他独立副本不变。','Includes Main; other independent copies are unchanged.')))
      return isHall() ? contents : h('details',{className:'rc-more'},h('summary',null,tr('更多','More')),contents)
    }
    function renderRow(row) {
      var id = row.id
      var rid = String(id)
      var src = srcOf(row)
      var st = statusInfo(row.status)
      var pending = pendingOf(row)
      var live = connectorsFor(row)
      var isPublic = row.visibility === 'public'
      var visibilityText = row.visibility === 'public' ? tr('公开', 'Public') : row.visibility === 'private' ? tr('私有', 'Private') : tr('共享范围未报告', 'Visibility not reported')
      var enabledText = row.enabled === true ? tr('已启用', 'Enabled') : row.enabled === false ? tr('已停用', 'Disabled') : tr('启用未报告', 'Enablement not reported')
      var list = bindingsOf(row)
      var hasEditor = !!(editor && String(editor.id) === rid)
      var canRemove = isHall() && src === 'pool' && row.removable !== false && (row.kind!=='mcp' || (row.mcpControl?.originId && row.mcpControl.sourceId!=='pool'))
      var removeBlocked = list.length > 0
      return h('article', { key: rid, className: 'rc-item', 'data-rc-row': rid, 'data-rc-kind': row.kind || '', 'data-rc-source': src, 'data-rc-origin':originOf(row) },
        h('div', { className: 'rc-item-head' },
          h('div', { className: 'rc-item-title' },
            h('h3', null, row.name || rid),
            pill(kindLabel(row.kind), 'accent', 'kind'),
            pill(originLabel(row),originOf(row)==='official'?'accent':'muted','origin'),
            pill(visibilityText, isPublic ? 'ok' : 'muted', 'visibility', src === 'main' ? { title: tr('主端资源始终共享，不能设为私有。', 'Main resources are always shared and cannot be made private.') } : null),
            pill(enabledText, row.enabled === true ? 'ok' : 'muted', 'enabled'),
            pill(st.text, st.tone, 'status'),
            pending ? pill(pending.kind === 'restore'
              ? tr('待恢复：v' + versionLabel(pending.version), 'Queued restore: v' + versionLabel(pending.version))
              : tr('待生效：v' + versionLabel(pending.version), 'Queued: v' + versionLabel(pending.version)), 'warn', 'pending') : null,
            live.map(function (c, index) {
              var ci = statusInfo(c.state)
              var host = typeof c.host === 'string' && c.host ? ' · ' + c.host : ''
              return pill(tr('连接：', 'Live: ') + ci.text + host, ci.tone, 'connector', {
                key: 'live-connector-' + index,
                'data-rc-server': typeof c.server === 'string' ? c.server : '',
              })
            }))),
        h('div', { className: 'rc-meta' },
          h('span', { 'data-rc-role': 'source' }, tr('来源：', 'Source: ') + sourceLabel(src)),
          h('span', { 'data-rc-role': 'version' }, tr('版本：', 'Version: ') + (row.version === undefined || row.version === null || row.version === '' ? tr('未报告', 'Not reported') : String(row.version))),
          row.managedBy === 'pool-install' ? pill(row.devLink ? tr('开发联接（非自包含）', 'Dev link (external)') : tr('池独立托管', 'Pool-hosted'), row.devLink ? 'warn' : 'ok', 'pool-managed') : null,
          row.lineageSummary ? h('span', { 'data-rc-role': 'lineage' }, tr('血统：', 'Lineage: ') + String(row.lineageSummary)) : null,
          row.secretSummary && row.secretSummary.count > 0 ? pill(tr('隔离凭据：', 'Secrets: ') + row.secretSummary.count, 'accent', 'secrets-count') : null,
          row.oauthStatus && row.oauthStatus.enabled ? pill(row.oauthStatus.authorized ? tr('OAuth 已授权', 'OAuth authorized') : tr('OAuth 待登录', 'OAuth sign-in needed'), row.oauthStatus.authorized ? 'ok' : 'warn', 'oauth-status') : null,
          h('span', null, 'ID ', h('code', null, rid))),
        row.description ? h('p', { className: 'rc-desc', 'data-rc-role': 'description' }, String(row.description)) : null,
        row.companionReadOnly ? h('span',{className:'rc-note'},tr('配套插件 · 请在功能开关中管理。','Companion · Managed by its feature switch.')) : h('div', { className: 'rc-actions rc-row-actions' },
          renderRenameAction(row),
          rowButton('open-bind', hasEditor ? tr('收起接入', 'Close attachment form') : (list.length ? tr('管理接入', 'Manage attachments') : tr('接入到实例', 'Attach to instance')), id, null, function () { openBind(row) }, hasEditor ? undefined : 'primary'),
          !inlineMcp && (isHall() || src===spaceId) && src !== 'pool' && isPublic ? rowButton('publish-to-pool', tr('发布到公共池', 'Publish to pool'), id, null, function () { return askPublish(row) }) : null,
          row.kind === 'mcp' ? rowButton('test', tr('测试', 'Test'), id, null, function () { return runAction({ action: 'test', id: row.id }, { done: tr('测试请求已提交。', 'Test request submitted.') }) }) : null,
          row.kind === 'mcp' ? rowButton('reconnect', tr('重连', 'Reconnect'), id, null, function () { return runAction({ action: 'reconnect', id: row.id }, { done: tr('重连请求已提交。', 'Reconnect requested.') }) }) : null,
          isHall() && src === 'pool' && row.kind === 'mcp' ? rowButton('open-pool-secrets', secretRow === rid ? tr('收起凭据/OAuth', 'Close secrets/OAuth') : tr('凭据 / OAuth', 'Secrets / OAuth'), id, null, function () { setSecretRow(secretRow === rid ? null : rid); setSecretKey(''); setSecretVal('') }) : null,
          (isHall() || src===spaceId) && src !== 'main' && row.managedBy !== 'pool-install' ? rowButton('visibility', isPublic ? tr('设为私有', 'Make private') : tr('开放共享', 'Share publicly'), id, null, function () { return toggleVisibility(row) }) : null,
          row.kind==='mcp' ? mcpCommands(row) : (isHall() || src===spaceId) && rowButton('row-enable', row.enabled === true ? tr('停用', 'Disable') : tr('启用', 'Enable'), id, null, function () { return toggleRowEnabled(row) }),
          canRemove ? h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-danger', 'data-rc-action': 'remove', 'data-rc-id': String(id), disabled: !!busy || removeBlocked, title: removeBlocked ? tr('请先解除全部接入', 'Unbind all attachments first') : undefined, onClick: function () { if (removeBlocked) return; return askRemove(row) } }, tr('移除', 'Remove')) : null),
        rowResult(rid),
        !row.companionReadOnly && renderFollow(row),
        renameDraft?.info?.id===rid && renderRenamePanel(),
        secretRow === rid && isHall() && src === 'pool' && row.kind === 'mcp' ? renderPoolSecretsDrawer(row) : null,
        !row.companionReadOnly && isHall() && row.kind==='plugin' && (src==='pool' || list.length>0) ? h('details',{className:'rc-migration-detail'},
          h('summary',null,tr('迁移预览','Migration preview')+' ('+list.length+')'),renderMigrationPreview(row, rid, list)) : null,
        renderVersionSection(row, rid),
        !row.companionReadOnly && renderEditorSection(row, rid))
    }

    function renderList() {
      if (!visibleRows.length) {
        var emptyText
        if (!rows.length) emptyText = tr('资源中心尚未收录任何资源。', 'No resources are registered in the Resource Center yet.')
        else if (view === 'pool' && !rows.some(function (r) { return r.visibility === 'public' })) emptyText = tr('公共池中还没有公开的资源。可将资源设为公开，或发布一个 MCP 连接器。', 'The public pool has no shared resources yet. Make a resource public or publish an MCP server.')
        else if (view==='pool' && !inView.some(row=>row.kind===activeKind)) emptyText=tr('公共池暂无此类资源。','No public resources of this kind yet.')
        else if (hasFilters) emptyText = tr('没有符合筛选条件的资源。', 'No resources match these filters.')
        else if (view === 'spaces') emptyText = tr('尚无实例来源的资源。', 'No instance-owned resources yet.')
        else emptyText = tr('没有可显示的资源。', 'No resources to display.')
        return h('div', { className: 'rc-empty', role: 'status', 'data-rc-empty': true }, emptyText)
      }
      if (view === 'pool') {
        const sections=new Map()
        for(const row of visibleRows){
          const key=originOf(row)
          if(!sections.has(key))sections.set(key,[])
          sections.get(key).push(row)
        }
        return h('div',{className:'rc-list'},Object.keys(originLabels).filter(key=>sections.has(key)).map(key=>[key,sections.get(key)]).map(([key,items])=>h('section',{key,className:'rc-group','data-rc-pool-group':key},
          h('h3',{className:'rc-group-title'},originLabels[key]+' · '+items.length),
          h('div',{className:'rc-list-inner'},items.map(renderRow)))))
      }
      if (view !== 'spaces') {
        const families = new Map()
        for (const row of visibleRows) {
          const key = row.kind === 'plugin' && row.displayFamily ? 'family:'+row.displayFamily : 'id:'+row.id
          if (!families.has(key)) families.set(key,[])
          families.get(key).push(row)
        }
        return h('div',{className:'rc-list'},Array.from(families,([key,items])=>items.length===1 ? renderRow(items[0]) :
          h('details',{key,className:'rc-family','data-rc-family':key},
            h('summary',null,h('strong',null,items[0].name),tr(' · '+items.length+' 份安装',' · '+items.length+' installations')),
            h('div',{className:'rc-list-inner'},items.map(renderRow)))))
      }
      var order = []
      var groups = new Map()
      for (var i = 0; i < visibleRows.length; i++) {
        var key = srcOf(visibleRows[i])
        if (!groups.has(key)) { groups.set(key, []); order.push(key) }
        groups.get(key).push(visibleRows[i])
      }
      var ordered = []
      for (var o = 0; o < sourceOptions.length; o++) {
        var optId = sourceOptions[o].id
        if (optId !== 'all' && optId !== 'pool' && groups.has(optId)) ordered.push(optId)
      }
      for (var j = 0; j < order.length; j++) if (ordered.indexOf(order[j]) === -1) ordered.push(order[j])
      return h('div', { className: 'rc-list' }, ordered.map(function (groupId) {
        var items = groups.get(groupId)
        var sourceRows = rows.filter(function (r) { return srcOf(r) === groupId })
        var allDisabled = sourceRows.length > 0 && sourceRows.every(function (r) { return r.enabled === false })
          var sourceControl = (!spaceId || groupId === spaceId) && groupId !== 'unknown' && groupId !== 'pool' ? h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm',
          'data-rc-action': 'source-toggle', 'data-rc-source': groupId, 'data-rc-enabled': allDisabled ? 'true' : 'false',
          disabled: !!busy,
          onClick: function () { return toggleSourceEnabled(groupId, allDisabled) },
        }, allDisabled ? tr('恢复来源', 'Allow source') : tr('停用来源', 'Disable source')) : null
        return h('section', { key: 'group-' + groupId, className: 'rc-group', 'data-rc-group': groupId },
          h('div', { className: 'rc-group-head' },
            h('h3', { className: 'rc-group-title' }, sourceLabel(groupId) + ' · ' + items.length + tr(' 项', ' items')),
            sourceControl),
          sourceControl && items.length < sourceRows.length && h('p',{className:'rc-note','data-rc-source-scope':groupId},
            tr('来源开关也会影响筛选外的 '+(sourceRows.length-items.length)+' 项资源。','The source switch also affects resources outside these filters: '+(sourceRows.length-items.length)+'.')),
          sourceControl ? renderConfirmBlock('source:' + groupId) : null,
          h('div', { className: 'rc-list-inner' }, items.map(renderRow)))
      }))
    }

    function discardPoolPlan() {
      poolRevision.current++
      setPoolPreview(null); setPoolMsg(null); setPoolConflict(null)
      if (poolPending.current?.readOnly) { poolPending.current = null; setPoolBusy('') }
    }

    async function callPoolInstall(payload, route) {
      if (poolPending.current || !alive.current) return null
      var req = requestRef.current
      if (typeof req !== 'function') { setPoolMsg({ kind: 'error', text: tr('请求函数不可用', 'Request unavailable') }); return null }
      var pending = { readOnly: payload.previewDiffOnly === true || ['preview', 'search', 'versions', 'export_manifest'].includes(payload.action) }
      poolPending.current = pending
      setPoolBusy(String(payload.action || 'busy'))
      setPoolMsg(null)
      setPoolConflict(null)
      try {
        var res = await req(route || '/pool-install', payload)
        if (!alive.current || poolPending.current !== pending) return null
        if (!res || res.ok === false) {
          if (res && res.code === 'LINEAGE_CONFLICT') setPoolConflict(res)
          setPoolMsg({ kind: 'error', text: (res && res.error) || tr('池安装操作失败', 'Pool install failed') })
          return res
        }
        return res
      } catch (e) {
        if (alive.current && poolPending.current === pending) setPoolMsg({ kind: 'error', text: (e && e.message) || tr('请求失败', 'Request failed') })
        return { ok: false, error: (e && e.message) || 'failed' }
      } finally {
        if (poolPending.current === pending) {
          poolPending.current = null
          if (alive.current) setPoolBusy('')
        }
      }
    }

    function renderPoolSecretsDrawer(row) {
      var sum = row.secretSummary || { envKeys: [], headerKeys: [], hasOAuthClientSecret: false }
      var oauth = row.oauthStatus || null
      return h('div', { className: 'rc-editor', 'data-rc-pool-secrets': row.id },
        h('h4', null, tr('池自有 MCP 隔离凭据与 OAuth（0600 独立存储 · 永不回显明文）', 'Pool MCP Isolated Secrets & OAuth (0600 store · write-only)')),
        h('div', { className: 'rc-meta' },
          h('span', null, tr('已存环境变量键：', 'Env keys: ') + ((sum.envKeys && sum.envKeys.length) ? sum.envKeys.join(', ') : tr('无', 'None'))),
          h('span', null, tr('已存请求头键：', 'Header keys: ') + ((sum.headerKeys && sum.headerKeys.length) ? sum.headerKeys.join(', ') : tr('无', 'None')))),
        h('div', { className: 'rc-form-grid' },
          h('label', { className: 'rc-field' }, h('span', null, tr('凭据类型', 'Secret type')),
            h('select', { className: 'dshws-select', 'data-rc-secret-type': row.id, value: secretType, onChange: function (e) { setSecretType(e.target.value) } },
              h('option', { value: 'env' }, tr('环境变量 (env)', 'Environment variable (env)')),
              h('option', { value: 'header' }, tr('HTTP 请求头 (headers)', 'HTTP header (headers)')),
              h('option', { value: 'oauthClientSecret' }, tr('OAuth clientSecret', 'OAuth clientSecret')))),
          secretType !== 'oauthClientSecret' ? h('label', { className: 'rc-field' }, h('span', null, tr('键名', 'Key')),
            h('input', { type: 'text', className: 'dshws-input', 'data-rc-secret-key': row.id, value: secretKey, placeholder: secretType === 'env' ? 'MY_ENV_VAR' : 'Authorization', onChange: function (e) { setSecretKey(e.target.value) } })) : null,
          h('label', { className: 'rc-field' }, h('span', null, tr('密钥值（掩码输入）', 'Secret value (masked)')),
            h('input', { type: 'password', className: 'dshws-input', 'data-rc-secret-val': row.id, value: secretVal, autoComplete: 'new-password', onChange: function (e) { setSecretVal(e.target.value) } }))),
        h('div', { className: 'rc-actions' },
          h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'save-pool-secret', disabled: !!poolBusy,
            onClick: async function () {
              var body = { action: 'set_mcp_secrets', id: row.id }
              if (secretType === 'env') body.env = Object.fromEntries([[secretKey.trim(), secretVal]])
              else if (secretType === 'header') body.headers = Object.fromEntries([[secretKey.trim(), secretVal]])
              else body.oauthClientSecret = secretVal
              var res = await callPoolInstall(body)
              if (res && res.ok) {
                setSecretKey(''); setSecretVal('')
                setFeedback({ kind: 'ok', text: tr('池 MCP 凭据已安全保存（独立副本不会复制凭据）。', 'Pool MCP secret saved safely.') })
                await load({ quiet: true })
              }
            },
          }, tr('保存凭据', 'Save secret')),
          h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'clear-pool-secrets', disabled: !!poolBusy,
            onClick: async function () {
              var res = await callPoolInstall({ action: 'clear_mcp_secrets', id: row.id, all: true })
              if (res && res.ok) {
                setFeedback({ kind: 'ok', text: tr('已清空该池 MCP 全部隔离凭据。', 'Cleared all pool MCP secrets.') })
                await load({ quiet: true })
              }
            },
          }, tr('清空全部凭据', 'Clear all secrets')),
          oauth && oauth.enabled ? h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'pool-oauth-login', disabled: !!poolBusy,
            onClick: async function () {
              var res = await callPoolInstall({ action: 'oauth_login', id: row.id })
              if (res && res.ok) {
                setFeedback({ kind: 'ok', text: tr('OAuth 授权已完成并独立保存至资源池。', 'OAuth authorization saved to pool.') })
                await load({ quiet: true })
              }
            },
          }, oauth.authorized ? tr('重新 OAuth 授权', 'Re-authorize OAuth') : tr('打开浏览器 OAuth 登录', 'Sign in with OAuth')) : null,
          oauth && oauth.authorized ? h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-danger', 'data-rc-action': 'pool-oauth-revoke', disabled: !!poolBusy,
            onClick: async function () {
              var res = await callPoolInstall({ action: 'oauth_revoke', id: row.id })
              if (res && res.ok) {
                setFeedback({ kind: 'ok', text: tr('已撤回并销毁池 OAuth 授权令牌。', 'Revoked pool OAuth token.') })
                await load({ quiet: true })
              }
            },
          }, tr('撤回 OAuth 授权', 'Revoke OAuth')) : null))
    }

    function renderPoolInstallPanel() {
      if (!poolOpen || !isHall()) return null
      async function requestPage(page) {
        discardPoolPlan()
        const revision=poolRevision.current
        const res=await callPoolInstall({action:'search',kind:poolKind,source:poolSource||undefined,query:poolQuery,path:poolPath||undefined,page,lang:tr('zh','en')})
        if (revision===poolRevision.current&&res&&res.ok!==false&&Array.isArray(res.items)) {
          setPoolPages({page,more:res.more===true});setPoolLimit(8);setPoolSearchRows(res.items)
        }
      }
      function poolInputKey() {
        return JSON.stringify([poolTab, poolKind, poolName, poolSource, poolQuery, poolVersion, poolPath, poolBin,
          poolArgs, poolDesc, poolPaste, poolMode, poolLocalPath, poolOAuthOn, poolOAuthClientId, poolOAuthScope, poolOAuthPort, manifestJson])
      }
      function currentPlan() {
        return poolPreview && poolPreview.revision === poolRevision.current && poolPreview.key === poolInputKey()
      }
      function consumePlan() {
        if (!currentPlan() || poolPending.current) return false
        discardPoolPlan()
        return true
      }
      async function previewPoolPlan(payload, route) {
        discardPoolPlan()
        var revision = poolRevision.current, key = poolInputKey()
        var res = await callPoolInstall(payload, route)
        if (alive.current && revision === poolRevision.current && res?.ok) setPoolPreview({ ...res, revision, key })
      }
      function renderPromptAction(local) {
        var body = local ? { action: 'import_local', kind: 'prompt', mode: poolMode, name: poolName.trim(), paste: poolPaste, localPath: poolLocalPath.trim() || undefined }
          : { action: 'define_prompt', name: poolName.trim(), text: poolPaste, description: poolDesc.trim() || undefined }
        if (!currentPlan() || !poolPreview.diffToken) {
          return h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', disabled: !!poolBusy,
            'data-rc-action': local ? 'pool-import-local' : 'pool-define-submit',
            onClick: function () { return previewPoolPlan({ ...body, previewDiffOnly: true }) }
          }, poolBusy ? tr('处理中…', 'Working…') : tr('预览提示词差异', 'Preview prompt changes'))
        }
        return h('div', { className: 'rc-confirm', 'data-rc-prompt-diff': true },
          h('strong', null, poolPreview.isUpdate ? (poolPreview.changed ? tr('同名提示词正文有变化', 'Existing prompt text will change') : tr('同名提示词正文相同', 'Existing prompt text is unchanged')) : tr('新提示词', 'New prompt')),
          h('div', { className: 'rc-form-grid' },
            poolPreview.isUpdate ? h('label', { className: 'rc-field' }, tr('当前正文', 'Current text'), h('textarea', { className: 'dshws-input rc-args', readOnly: true, rows: 5, value: poolPreview.previousText })) : null,
            h('label', { className: 'rc-field' }, tr('待写入正文', 'Proposed text'), h('textarea', { className: 'dshws-input rc-args', readOnly: true, rows: 5, value: poolPreview.incomingText }))),
          h('div', { className: 'rc-actions' },
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'pool-confirm-prompt', disabled: !!poolBusy,
              onClick: async function () {
                if (!consumePlan()) return
                var res = await callPoolInstall({ ...body, confirmed: true, diffToken: poolPreview.diffToken })
                if (!res?.ok) return
                setFeedback({ kind: 'ok', text: tr('提示词已保存到公共资源池。', 'Prompt saved to pool.') })
                await load({ quiet: true })
              }
            }, poolPreview.isUpdate ? tr('确认更新提示词', 'Confirm prompt update') : tr('确认新增提示词', 'Confirm new prompt')),
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: discardPoolPlan }, tr('取消', 'Cancel'))))
      }
      function renderManifestPlan() {
        if (!currentPlan() || !Array.isArray(poolPreview.rows)) return null
        var labels = {
          ready: tr('将新增', 'Add'), manual: tr('需手动补装', 'Install manually'), exists: tr('已存在，跳过', 'Already exists; skipped'),
          invalid: tr('来源或版本未通过校验', 'Source or version not verified'), duplicate: tr('清单内重名，已跳过', 'Duplicate; skipped'),
          installed: tr('已重建', 'Restored'), failed: tr('重建失败，请重新预览', 'Failed; preview again')
        }
        return h('div', { className: 'rc-confirm', 'data-rc-manifest-results': true },
          h('p', { role: 'status' }, poolPreview.installed != null
            ? tr('已重建 / 失败 / 跳过：', 'Restored / failed / skipped: ') + [poolPreview.installed, poolPreview.failed, poolPreview.skipped].join(' / ')
            : poolPreview.ready ? tr('将公开新增以下通过校验的资源，不覆盖已有项。请核对来源、启动参数和提示词正文；第三方代码可能在使用时运行。', 'Verified entries will be added publicly, never overwritten. Review sources, arguments and prompt text. Third-party code may run when used.')
              : tr('没有可新增的资源。', 'No new resources to add.')),
          h('ol', null, poolPreview.rows.map(function (row, i) {
            return h('li', { key: i, 'data-rc-manifest-status': row.status },
              h('strong', null, labels[row.status]), ' ', [row.kind, row.name, row.version, row.source, row.path,
                row.bin && 'bin: ' + row.bin, row.args?.length ? JSON.stringify(row.args) : '',
                row.oauth && tr('需重新授权 OAuth：', 'Sign in to OAuth again: ') + JSON.stringify(row.oauth)].filter(Boolean).join(' · '))
          })),
          poolPreview.token ? h('div', { className: 'rc-actions' },
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'pool-confirm-manifest', disabled: !!poolBusy,
              onClick: async function () {
                if (!consumePlan()) return
                var revision = poolRevision.current
                var result = await callPoolInstall({ action: 'confirm', token: poolPreview.token, confirmed: true }, '/pool-manifest')
                if (!result?.ok) return
                if (poolRevision.current === revision) setPoolPreview({ ...result, revision, key: poolInputKey() })
                setFeedback({ kind: result.failed ? 'error' : 'ok', text: tr('清单重建：成功 / 失败 / 跳过 ', 'Manifest restore: restored / failed / skipped ') + [result.installed, result.failed, result.skipped].join(' / ') })
                await load({ quiet: true })
              }
            }, tr('确认批量重建', 'Confirm restore') + ' (' + poolPreview.ready + ')'),
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: discardPoolPlan }, tr('取消', 'Cancel'))) : null)
      }
      var buildOAuth = function () {
        if (!poolOAuthOn) return undefined
        var out = { enabled: true }
        if (poolOAuthClientId.trim()) out.clientId = poolOAuthClientId.trim()
        if (poolOAuthScope.trim()) out.scope = poolOAuthScope.trim()
        if (poolOAuthPort.trim()) out.redirectPort = Number(poolOAuthPort.trim())
        return out
      }
      return h('section', { className: 'rc-form', 'data-rc-pool-install': true, 'aria-label': tr('安装到公共资源池', 'Install directly to Resource Pool') },
        h('h3', null, tr('安装到公共资源池（完全独立托管 · 不挂靠任何空间）', 'Install directly into Public Resource Pool (standalone · zero workspace required)')),
        h('p', { className: 'dshws-next-muted' }, tr('资源池与主界面同构：装入资源始终公开共享在池中，0 绑定待命或懒启动；同名同源走版本升级，同名异物强制拦截不覆盖。', 'Pool-installed resources stay public in the pool with zero workspace attachments; same lineage upgrades cleanly while conflicting same-name assets are refused.')),
        h('div', { className: 'dshws-next-steps rc-tabs', role: 'group' },
          [['online', tr('在线安装', 'Online')], ['local', tr('本地导入 / 开发联接', 'Local / Dev link')], ['manual', tr('手动定义（MCP / 提示词）', 'Manual (MCP / Prompt)')], ['manifest', tr('清单导出与重建', 'Export / restore')]].map(function (pair) {
            return h('button', { key: pair[0], type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-pool-tab': pair[0], 'aria-pressed': poolTab === pair[0], onClick: function () {
              discardPoolPlan(); setPoolTab(pair[0]); setPoolSearchRows(null)
              if ((pair[0] === 'online' && ['preset', 'prompt'].includes(poolKind)) || (pair[0] === 'manual' && poolKind !== 'prompt')) setPoolKind('mcp')
            } }, pair[1])
          })),
        poolTab === 'online' ? h('div', { className: 'dshws-next-stack' },
          h('div', { className: 'rc-form-grid' },
            h('label', { className: 'rc-field' }, h('span', null, tr('资源类型', 'Kind')),
              h('select', { className: 'dshws-select', 'data-rc-pool-field': 'kind', value: poolKind, onChange: function (e) { discardPoolPlan(); setPoolKind(e.target.value); setPoolSearchRows(null) } },
                h('option', { value: 'mcp' }, tr('MCP 连接器（Registry / npm / HTTPS）', 'MCP server')),
                h('option', { value: 'plugin' }, tr('插件（社区市场 / npm）', 'Plugin (market / npm)')),
                h('option', { value: 'skill' }, tr('技能（GitHub）', 'Skill (GitHub)')),
                h('option', { value: 'tool' }, tr('轻量 JS 工具（GitHub）', 'JS tool (GitHub)')))),
            h('label', { className: 'rc-field' }, h('span', null, tr('搜索词', 'Search query')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-pool-field': 'query', value: poolQuery, placeholder: tr('输入关键字搜索市场 / GitHub', 'Search keyword'), onChange: function (e) { discardPoolPlan(); setPoolQuery(e.target.value); setPoolSearchRows(null) } })),
            h('label', { className: 'rc-field' }, h('span', null, tr('或直接填写来源（包名 / 仓库 / URL）', 'Or enter source (npm / repo / URL)')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-pool-field': 'source', value: poolSource, placeholder: poolKind === 'skill' ? 'anthropics/skills' : 'package-name or https://...', onChange: function (e) { discardPoolPlan(); setPoolSource(e.target.value);setReleases(null);setPoolVersion('');if(['skill','tool'].includes(poolKind))setPoolSearchRows(null) } })),
            h('label', { className: 'rc-field' }, h('span', null, tr('版本 / 分支（可选）', 'Version / ref (optional)')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-pool-field': 'version', value: poolVersion, placeholder: 'latest', onChange: function (e) { discardPoolPlan(); setPoolVersion(e.target.value) } }),
              ['plugin','mcp'].includes(poolKind)&&poolSource.trim()&&h('button',{type:'button',className:'dshws-btn dshws-btn-sm','data-rc-action':'pool-versions',disabled:!!poolBusy,onClick:async()=>{
                const revision=poolRevision.current
                const res=await callPoolInstall({action:'versions',source:poolSource.trim(),kind:poolKind})
                if(revision===poolRevision.current&&Array.isArray(res?.versions))setReleases({kind:poolKind,source:poolSource,items:res.versions})
              }},poolBusy==='versions'?tr('查询中…','Checking…'):tr('查可选版本','List versions')),
              releases?.source===poolSource&&releases.kind===poolKind&&h('select',{className:'dshws-select','aria-label':tr('可选版本','Available versions'),'data-rc-releases':true,value:poolVersion,onChange:e=>{discardPoolPlan();setPoolVersion(e.target.value)}},
                h('option',{value:''},tr('默认版本 (latest)','Default (latest)')),releases.items.slice(0,250).map(v=>h('option',{key:v,value:v},v)))),
            (poolKind === 'skill' || poolKind === 'tool') ? h('label', { className: 'rc-field' }, h('span', null, tr('仓库内路径', 'Repo path')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-pool-field': 'path', value: poolPath, placeholder: 'skills/my-skill', onChange: function (e) { discardPoolPlan(); setPoolPath(e.target.value) } })) : null,
            poolKind === 'mcp' ? h('label', { className: 'rc-field' }, h('span', null, tr('MCP 名称（可选）', 'MCP name (optional)')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-pool-field': 'name', value: poolName, placeholder: 'my-mcp', onChange: function (e) { discardPoolPlan(); setPoolName(e.target.value) } })) : null,
            poolKind === 'mcp' ? h('label', { className: 'rc-field' }, h('span', null, tr('启动入口 bin（多入口包可选）', 'Bin (optional)')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-pool-field': 'bin', value: poolBin, onChange: function (e) { discardPoolPlan(); setPoolBin(e.target.value) } })) : null),
          h('div', { className: 'rc-actions' },
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'pool-search', disabled: !!poolBusy, onClick:()=>requestPage(1) }, poolBusy === 'search' ? tr('搜索中…', 'Searching…') : tr('在线搜索', 'Search')),
            poolSearchRows&&(poolPages.page>1||poolPages.more)&&h('div',{className:'rc-actions'},
              h('button',{type:'button',className:'dshws-btn dshws-btn-sm',disabled:!!poolBusy||poolPages.page<=1,onClick:()=>requestPage(poolPages.page-1)},tr('上一页','Previous')),
              h('span',null,tr('页码 ','Page ')+poolPages.page),h('button',{type:'button',className:'dshws-btn dshws-btn-sm','data-rc-action':'pool-next',disabled:!!poolBusy||!poolPages.more,onClick:()=>requestPage(poolPages.page+1)},tr('下一页','Next'))),
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'pool-preview', disabled: !!poolBusy || !poolSource.trim(), onClick: async function () {
              await previewPoolPlan({ action: 'preview', kind: poolKind, source: poolSource.trim(), version: poolVersion.trim() || undefined, path: poolPath.trim() || undefined, name: poolName.trim() || undefined, bin: poolBin.trim() || undefined, args: poolArgs.trim() ? parseArgs(poolArgs) : undefined, oauth: buildOAuth() })
            } }, poolBusy === 'preview' ? tr('预览中…', 'Previewing…') : tr('预览校验', 'Preview & verify'))),
          poolSearchRows && h('div',{className:'rc-note',role:'status','data-rc-pool-count':true},poolSearchRows.length
            ? tr('本次搜索显示 ','Showing ')+Math.min(poolLimit,poolSearchRows.length)+' / '+poolSearchRows.length
            : tr('没有找到匹配的资源。请换个关键词或直接填写来源。','No matches. Try another keyword or enter a source directly.')),
          poolSearchRows?.length ? h('div', { className: 'rc-list' }, poolSearchRows.slice(0, poolLimit).map(function (it, idx) {
            return h('div', { key: idx, className: 'rc-item' },
              h('div', { className: 'rc-meta' }, h('strong', null, it.title || it.name || it.source), h('span', null, it.version || ''), h('span', null, it.description || '')),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'pool-select-source', onClick: function () { discardPoolPlan(); setPoolSource(it.source || it.name || ''); setPoolPath(it.path || ''); setPoolVersion(it.version || ''); setPoolName(it.name || ''); setPoolBin('') } }, tr('选用此来源', 'Select')))
          })) : null,
          poolSearchRows?.length>poolLimit && h('button',{type:'button',className:'dshws-btn dshws-btn-sm','data-rc-action':'pool-more',onClick:()=>setPoolLimit(n=>n+8)},tr('显示更多结果','Show more results')),
          currentPlan() && poolPreview.preview ? h('div', { className: 'rc-confirm', 'data-rc-pool-preview': true },
            h('p', null, tr('预览通过：', 'Verified preview: ') + poolPreview.preview.name + ' v' + poolPreview.preview.version + ' · ' + (poolPreview.preview.lineageSummary || '')),
            poolPreview.token ? h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'pool-confirm-install', disabled: !!poolBusy, onClick: async function () {
              if (!consumePlan()) return
              var res = await callPoolInstall({ action: poolPreview.isUpdate ? 'update' : 'install', token: poolPreview.token })
              if (res && res.ok) {
                setFeedback({ kind: 'ok', text: tr('已安装到公共资源池（始终公开 · 0 绑定独立托管）。', 'Installed into Public Resource Pool.') })
                await load({ quiet: true })
              }
            } }, poolBusy === 'install' || poolBusy === 'update' ? tr('安装中…', 'Installing…') : (poolPreview.isUpdate ? tr('确认升级池版本', 'Confirm pool update') : tr('确认安装到公共池', 'Confirm install to pool'))) : h('p', null, tr('此包有多个 bin 入口，请填写 bin 后重新预览：', 'Multiple bins available; pick one: ') + (poolPreview.preview.bins || []).join(', '))) : null) : null,
        poolTab === 'local' ? h('div', { className: 'dshws-next-stack' },
          h('div', { className: 'rc-form-grid' },
            h('label', { className: 'rc-field' }, h('span', null, tr('资源类型', 'Kind')),
              h('select', { className: 'dshws-select', 'data-rc-pool-local': 'kind', value: poolKind, onChange: function (e) { discardPoolPlan(); setPoolKind(e.target.value) } },
                h('option', { value: 'plugin' }, tr('插件（目录 / .tgz / .zip）', 'Plugin (dir / .tgz / .zip)')),
                h('option', { value: 'mcp' }, tr('MCP（目录 / .tgz / mcpServers JSON）', 'MCP (dir / .tgz / JSON)')),
                h('option', { value: 'skill' }, tr('技能（目录 / .zip / SKILL.md）', 'Skill')),
                h('option', { value: 'tool' }, tr('轻量 JS 工具（.mjs / 粘贴）', 'JS tool')),
                h('option', { value: 'preset' }, tr('预设（文件 / 目录 / .zip）', 'Preset')),
                h('option', { value: 'prompt' }, tr('提示词（prompts.json / 正文）', 'Prompt')))),
            h('label', { className: 'rc-field' }, h('span', null, tr('托管模式', 'Hosting mode')),
              h('select', { className: 'dshws-select', 'data-rc-pool-local': 'mode', value: poolMode, onChange: function (e) { discardPoolPlan(); setPoolMode(e.target.value) } },
                h('option', { value: 'copy' }, tr('物理拷贝进池（推荐 · 自包含脱离原目录）', 'Copy into pool (self-contained)')),
                h('option', { value: 'devLink' }, tr('本地开发只读联接 devLink（依赖本机目录）', 'Dev link read-only (external dir)')))),
            h('label', { className: 'rc-field' }, h('span', null, tr('本机绝对路径（目录 / .tgz / .zip / 文件）', 'Local absolute path')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-pool-local': 'localPath', value: poolLocalPath, placeholder: 'D:\\path\\to\\asset', onChange: function (e) { discardPoolPlan(); setPoolLocalPath(e.target.value) } })),
            h('label', { className: 'rc-field' }, h('span', null, tr('名称（可选覆盖）', 'Name (optional)')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-pool-local': 'name', value: poolName, onChange: function (e) { discardPoolPlan(); setPoolName(e.target.value) } }))),
          h('label', { className: 'rc-field' }, h('span', null, tr('或直接粘贴内容（SKILL.md / JS 代码 / 预设 / 提示词 / mcpServers JSON）', 'Or paste content directly')),
            h('textarea', { className: 'dshws-input rc-args', 'data-rc-pool-local': 'paste', rows: 4, value: poolPaste, onChange: function (e) { discardPoolPlan(); setPoolPaste(e.target.value) } })),
          poolMode === 'copy' && (poolKind === 'plugin' || poolKind === 'mcp') ? h('label', { className: 'rc-ack' },
            h('input', { type: 'checkbox', checked: poolInstallDeps, onChange: function (e) { setPoolInstallDeps(Boolean(e.target.checked)) } }),
            h('span', null, tr('若缺少 node_modules，允许池联网执行 npm install --ignore-scripts 补齐第三方依赖', 'Allow npm install --ignore-scripts if dependencies are missing'))) : null,
          poolKind === 'prompt' && !poolPaste.trim() ? h('p', { className: 'dshws-next-muted' }, tr('文件批量导入只新增。要更新同名提示词，请填写名称后逐项预览。', 'Batch imports only add new prompts. Enter a prompt name to review and update it individually.')) : null,
          poolKind === 'prompt' && (poolPaste.trim() || poolName.trim()) ? renderPromptAction(true) : h('div', { className: 'rc-actions' },
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'pool-import-local', disabled: !!poolBusy, onClick: async function () {
              var res = await callPoolInstall({ action: 'import_local', kind: poolKind, mode: poolMode, localPath: poolLocalPath.trim() || undefined, paste: poolPaste.trim() || undefined, name: poolName.trim() || undefined, installDeps: poolInstallDeps })
              if (res && res.ok) {
                setPoolLocalPath(''); setPoolPaste('')
                setFeedback({ kind: 'ok', text: res.secretNotice || tr('本地资源已导入公共资源池。', 'Imported local asset into Public Resource Pool.') })
                await load({ quiet: true })
              }
            } }, poolBusy === 'import_local' ? tr('导入中…', 'Importing…') : tr('导入到公共池', 'Import to pool')))) : null,
        poolTab === 'manual' ? h('div', { className: 'dshws-next-stack' },
          poolKind !== 'prompt' ? h('p', { className: 'dshws-next-muted' }, tr('已有同一连接器？请在原条目上更名或更新，以保留绑定。', 'Already have this connector? Rename or update its existing entry to keep bindings.')) : null,
          h('div', { className: 'rc-form-grid' },
            h('label', { className: 'rc-field' }, h('span', null, tr('定义类型', 'Type')),
              h('select', { className: 'dshws-select', 'data-rc-pool-manual': 'kind', value: poolKind === 'prompt' ? 'prompt' : 'mcp', onChange: function (e) { discardPoolPlan(); setPoolKind(e.target.value) } },
                h('option', { value: 'mcp' }, tr('池自有 MCP（stdio / HTTPS / OAuth）', 'Pool MCP (stdio / HTTPS / OAuth)')),
                h('option', { value: 'prompt' }, tr('池自有提示词', 'Pool Prompt')))),
            h('label', { className: 'rc-field' }, h('span', null, tr('名称', 'Name')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-pool-manual': 'name', value: poolName, onChange: function (e) { discardPoolPlan(); setPoolName(e.target.value) } })),
            poolKind !== 'prompt' ? h('label', { className: 'rc-field' }, h('span', null, tr('传输方式', 'Transport')),
              h('select', { className: 'dshws-select', value: poolTransport, onChange: function (e) { setPoolTransport(e.target.value) } },
                h('option', { value: 'stdio' }, 'stdio (command + args)'),
                h('option', { value: 'streamable-http' }, 'streamable-http (HTTPS / OAuth)'))) : null),
          poolKind === 'prompt'
            ? h('label', { className: 'rc-field' }, h('span', null, tr('提示词正文', 'Prompt text')),
              h('textarea', { className: 'dshws-input rc-args', 'data-rc-pool-manual': 'promptText', rows: 5, value: poolPaste, onChange: function (e) { discardPoolPlan(); setPoolPaste(e.target.value) } }))
            : (poolTransport === 'streamable-http'
              ? h('div', { className: 'dshws-next-stack' },
                h('label', { className: 'rc-field' }, h('span', null, tr('远程 HTTPS 端点', 'HTTPS endpoint')),
                  h('input', { type: 'url', className: 'dshws-input', value: poolUrl, placeholder: 'https://example.com/mcp', onChange: function (e) { setPoolUrl(e.target.value) } })),
                h('label', { className: 'rc-ack' },
                  h('input', { type: 'checkbox', checked: poolOAuthOn, onChange: function (e) { setPoolOAuthOn(Boolean(e.target.checked)) } }),
                  h('span', null, tr('启用池托管交互式 OAuth 2.1（入池后在资源行点击「打开浏览器 OAuth 登录」完成授权）', 'Enable pool-hosted interactive OAuth 2.1'))),
                poolOAuthOn ? h('div', { className: 'rc-form-grid' },
                  h('label', { className: 'rc-field' }, h('span', null, tr('自定义 clientId（可选）', 'Custom clientId (optional)')),
                    h('input', { type: 'text', className: 'dshws-input', value: poolOAuthClientId, onChange: function (e) { setPoolOAuthClientId(e.target.value) } })),
                  h('label', { className: 'rc-field' }, h('span', null, tr('scope（可选）', 'Scope (optional)')),
                    h('input', { type: 'text', className: 'dshws-input', value: poolOAuthScope, onChange: function (e) { setPoolOAuthScope(e.target.value) } })),
                  h('label', { className: 'rc-field' }, h('span', null, tr('固定回调端口 redirectPort（可选）', 'Fixed redirectPort (optional)')),
                    h('input', { type: 'number', className: 'dshws-input', value: poolOAuthPort, placeholder: '1024-65535', onChange: function (e) { setPoolOAuthPort(e.target.value) } }))) : null)
              : h('div', { className: 'dshws-next-stack' },
                h('div', { className: 'rc-form-grid' },
                  h('label', { className: 'rc-field' }, h('span', null, tr('启动命令（node / python / uvx 等）', 'Command')),
                    h('input', { type: 'text', className: 'dshws-input', value: poolCmd, placeholder: 'uvx', onChange: function (e) { setPoolCmd(e.target.value) } })),
                  h('label', { className: 'rc-field' }, h('span', null, tr('工作目录 cwd（留空则自动隔离到 resource-pool/runtime/<name>）', 'cwd (defaults to isolated pool runtime dir)')),
                    h('input', { type: 'text', className: 'dshws-input', value: poolCwd, onChange: function (e) { setPoolCwd(e.target.value) } }))),
                h('label', { className: 'rc-field' }, h('span', null, tr('参数（每行一个，勿含凭据；敏感值请在入池后点「凭据 / OAuth」单独录入）', 'Args (one per line, credential-free)')),
                  h('textarea', { className: 'dshws-input rc-args', rows: 3, value: poolArgs, onChange: function (e) { setPoolArgs(e.target.value) } })))),
          poolKind !== 'prompt' ? h('label', { className: 'rc-ack' },
            h('input', { type: 'checkbox', checked: poolScoped, onChange: function (e) { setPoolScoped(Boolean(e.target.checked)) } }),
            h('span', null, tr('验证并启用 scoped（同进程分实例）档', 'Verify & enable scoped tier'))) : null,
          poolKind === 'prompt' ? renderPromptAction(false) : h('div', { className: 'rc-actions' },
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'pool-define-submit', disabled: !!poolBusy, onClick: async function () {
              var res = await callPoolInstall({ action: 'define_mcp', name: poolName.trim(), version: poolVersion.trim() || '1.0.0', description: poolDesc.trim() || undefined, transport: poolTransport, command: poolCmd.trim() || undefined, args: parseArgs(poolArgs), url: poolUrl.trim() || undefined, cwd: poolCwd.trim() || undefined, scopedProtocol: poolScoped, oauth: buildOAuth() })
              if (res && res.ok) {
                setFeedback({ kind: 'ok', text: res.oauthRequired ? tr('已加入公共池；请点击该行的「凭据 / OAuth」完成浏览器登录授权。', 'Added to pool; open Secrets/OAuth on the row to sign in.') : tr('已保存到公共资源池。', 'Saved to Public Resource Pool.') })
                await load({ quiet: true })
              }
            } }, tr('保存到公共池', 'Save to pool')))) : null,
        poolTab === 'manifest' ? h('div', { className: 'dshws-next-stack' },
          h('p', { className: 'dshws-next-muted' }, tr('导出脱敏资源池清单 JSON（绝不含 mcp-secrets.json、mcp-oauth.json 或 devLink 本机路径），便于跨机重建在线资源。', 'Export a redacted pool manifest JSON (no secrets, OAuth tokens, or devLink host paths).')),
          h('label', { className: 'rc-field' }, tr('粘贴脱敏清单 JSON（最多 64 项、1 MiB，不含凭据）', 'Paste redacted manifest JSON (max 64 entries, 1 MiB, no credentials)'),
            h('textarea', { className: 'dshws-input rc-args', 'data-rc-pool-manifest': true, rows: 8, value: manifestJson, readOnly: poolBusy === 'confirm',
              onChange: function (e) { discardPoolPlan(); setManifestJson(e.target.value) } })),
          h('div', { className: 'rc-actions' },
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'pool-export-manifest', disabled: !!poolBusy, onClick: async function () {
              discardPoolPlan()
              var res = await callPoolInstall({ action: 'export_manifest' })
              if (res && res.ok && res.manifest) setManifestJson(JSON.stringify(res.manifest, null, 2))
            } }, poolBusy === 'export_manifest' ? tr('生成中…', 'Exporting…') : tr('用当前池清单填充', 'Fill from current pool')),
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'pool-preview-manifest', disabled: !!poolBusy || !manifestJson.trim(),
              onClick: function () { return previewPoolPlan({ action: 'preview', manifest: manifestJson }, '/pool-manifest') }
            }, poolBusy === 'preview' ? tr('正在逐项校验…', 'Verifying entries…') : poolBusy === 'confirm' ? tr('重建中…', 'Restoring…') : tr('预览重建清单', 'Preview restore'))),
          renderManifestPlan()) : null,
        poolConflict ? h('div', { role: 'alert', className: 'dshws-next-error', 'data-rc-lineage-conflict': true },
          h('strong', null, tr('同名异物冲突（已拒绝覆盖）', 'Lineage conflict (overwrite refused)')),
          h('p', null, tr('现有条目血统：', 'Existing: ') + (poolConflict.existing && poolConflict.existing.summary || '—') + ' ｜ ' + tr('新装资源血统：', 'Incoming: ') + (poolConflict.incoming && poolConflict.incoming.summary || '—')),
          h('p', null, tr('请更换新名称另存，或先解除旧条目全部绑定并移除后再安装。', 'Rename the new entry, or unbind and remove the existing entry first.'))) : null,
        poolMsg && !poolConflict ? h('p', { role: poolMsg.kind === 'error' ? 'alert' : 'status', className: poolMsg.kind === 'error' ? 'dshws-next-error' : 'dshws-next-notice' }, poolMsg.text) : null)
    }

    function renderAddForm() {
      if (!adding || !isHall()) return null
      var isUrl = addDraft.transport === 'url'
      return h('section', { className: 'rc-form', 'data-rc-add-form': true, 'aria-label': tr('发布共享 MCP 连接器', 'Publish a shared MCP server') },
        h('h3', null, tr('发布共享 MCP 连接器（独立条目）', 'Publish a shared MCP server (standalone entry)')),
        h('p', { className: 'dshws-next-muted' }, tr('在公共池新建可直接运行的 MCP 连接器：仅支持 stdio 的 command/args，或 HTTP 的 url。不支持 env、headers、账号或凭据等字段，请勿填写。', 'Create a runnable MCP server in the public pool: only stdio command/args or an HTTP url are supported. env, headers, accounts and credentials are not supported—do not include them.')),
        h('p', { className: 'dshws-next-muted', 'data-rc-add-note': 'other-kinds' }, tr('其他独立资源（插件、技能、轻量工具、模型、预设、提示词）不能在此凭空创建；请先在来源实例安装并开放共享，再在该资源行点「发布到公共池」。', 'Other standalone resources (plugins, skills, JS tools, models, presets, prompts) cannot be created from a name here; install and share them in a source workspace, then use "Publish to pool" on that row.')),
        h('div', { className: 'rc-form-grid' },
          h('label', { className: 'rc-field' }, h('span', null, tr('名称', 'Name')),
            h('input', { type: 'text', className: 'dshws-input', 'data-rc-add': 'name', value: addDraft.name, disabled: !!busy, placeholder: 'my-mcp-server', 'aria-invalid': addError && !validMcpName(addDraft.name.trim()) ? true : undefined, onChange: function (e) { updateDraft('name', e.target.value) } })),
          h('label', { className: 'rc-field' }, h('span', null, tr('版本', 'Version')),
            h('input', { type: 'text', className: 'dshws-input', 'data-rc-add': 'version', value: addDraft.version, disabled: !!busy, placeholder: '1.0.0', 'aria-invalid': addError && !addDraft.version.trim() ? true : undefined, onChange: function (e) { updateDraft('version', e.target.value) } })),
          h('label', { className: 'rc-field' }, h('span', null, tr('可见范围', 'Visibility')),
            h('select', { className: 'dshws-select', 'data-rc-add': 'visibility', value: addDraft.visibility, disabled: !!busy, onChange: function (e) { updateDraft('visibility', e.target.value) } },
              h('option', { value: 'private' }, tr('私有（仅登记）', 'Private (registered only)')),
              h('option', { value: 'public' }, tr('公开（进入公共池）', 'Public (listed in public pool)')))),
          h('label', { className: 'rc-field' }, h('span', null, tr('传输方式', 'Transport')),
            h('select', { className: 'dshws-select', 'data-rc-add': 'transport', value: isUrl ? 'url' : 'stdio', disabled: !!busy, onChange: function (e) { updateDraft('transport', e.target.value === 'url' ? 'url' : 'stdio') } },
              h('option', { value: 'stdio' }, tr('stdio：command + args', 'stdio: command + args')),
              h('option', { value: 'url' }, tr('HTTP：url', 'HTTP: url'))))),
        isUrl
          ? h('label', { className: 'rc-field' }, h('span', null, tr('地址（url）', 'URL (url)')),
            h('input', { type: 'url', className: 'dshws-input', 'data-rc-add': 'url', value: addDraft.url, disabled: !!busy, placeholder: 'https://example.com/mcp', 'aria-invalid': addError && !validHttpUrl(addDraft.url.trim()) ? true : undefined, onChange: function (e) { updateDraft('url', e.target.value) } }))
          : h(React.Fragment, null,
            h('label', { className: 'rc-field' }, h('span', null, tr('启动命令（command）', 'Command')),
              h('input', { type: 'text', className: 'dshws-input', 'data-rc-add': 'command', value: addDraft.command, disabled: !!busy, placeholder: 'node', 'aria-invalid': addError && !addDraft.command.trim() ? true : undefined, onChange: function (e) { updateDraft('command', e.target.value) } })),
            h('label', { className: 'rc-field' }, h('span', null, tr('参数（args，每行一个）', 'Arguments (args, one per line)')),
              h('textarea', { className: 'dshws-input rc-args', 'data-rc-add': 'args', value: addDraft.args, disabled: !!busy, rows: 3, placeholder: 'server.js\n--stdio', onChange: function (e) { updateDraft('args', e.target.value) } }))),
        h('label', { className: 'rc-field' }, h('span', null, tr('说明（可选）', 'Description (optional)')),
          h('input', { type: 'text', className: 'dshws-input', 'data-rc-add': 'description', value: addDraft.description, disabled: !!busy, onChange: function (e) { updateDraft('description', e.target.value) } })),
        h('label', { className: 'rc-ack' },
          h('input', { type: 'checkbox', 'data-rc-add': 'scopedProtocol', 'data-rc-role': 'scoped-protocol', checked: addDraft.scopedProtocol === true, disabled: !!busy, onChange: function (e) { updateDraft('scopedProtocol', !!(e && e.target && (e.target.checked !== undefined ? e.target.checked : e.target.value))) } }),
          h('span', null, tr('请求“同进程分实例”档（scoped）：仅当该 MCP 服务端声明 dsh/instance-scope 协议版本 1，并在发布前通过真实连接验证时才可用；不勾选则按普通 MCP 发布，不启用该档。', 'Request the same-runtime per-instance tier (scoped): available only when this MCP server declares dsh/instance-scope protocol version 1 and a real connection probe verifies it before publishing. Leave unchecked to publish an ordinary MCP without this tier.'))),
        h('label', { className: 'rc-ack' },
          h('input', { type: 'checkbox', 'data-rc-add': 'ack', checked: addDraft.ack === true, disabled: !!busy, 'aria-invalid': addError && addDraft.ack !== true ? true : undefined, onChange: function (e) { updateDraft('ack', !!(e && e.target && (e.target.checked !== undefined ? e.target.checked : e.target.value))) } }),
          h('span', null, tr('我确认此连接器只包含受支持的 command/args 或 url，不包含 env、headers、账号或凭据等不受支持的字段。', 'I confirm this server contains only supported command/args or url and no unsupported env, headers, accounts, credentials or similar fields.'))),
        addError ? h('p', { role: 'alert', className: 'dshws-next-error', 'data-rc-add-error': true }, addError) : null,
        h('div', { className: 'rc-actions' },
          h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'add-submit', disabled: !!busy, onClick: submitAdd }, busy === 'publish' ? tr('提交中…', 'Submitting…') : tr('发布 MCP 连接器', 'Publish MCP server')),
          h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'add-cancel', disabled: !!busy, onClick: closeAdd }, tr('取消', 'Cancel'))),
        renderConfirmBlock('add'))
    }

    const kindTotal=activeKind==='all'?inView.length:inView.filter(r=>r.kind===activeKind).length
    var countText = (activeKind==='all'?'':kindLabel(activeKind)+' · ')+tr('当前显示 ' + visibleRows.length + ' 项 · 共 ' + kindTotal + ' 项', 'Showing ' + visibleRows.length + ' of ' + kindTotal + ' resources')

    return h('section', { className: 'dshws-next dshws-next-stack rc-root', 'data-rc-root': true, 'data-view': view, 'aria-busy': busy || loading ? true : undefined, 'aria-label': tr('资源中心', 'Resource Center') },
      h('style', { key: 'rc-style' }, RC_CSS),
      h('div', { className: 'dshws-next-head rc-head' },
        h('div', { className: 'dshws-card-body' },
          h('h2', null, inlineMcp ? tr('从公共池接入 MCP','Attach an MCP server from the public pool') : tr('资源中心', 'Resource Center')),
          h('p', { className: 'dshws-next-muted' }, tr('目录登记、共享范围、接入档位、启用状态与实际在线情况分别显示；公开不等于已接入，启用不等于在线。', 'Discovery, sharing scope, attachment mode, enablement and live status are shown separately. Public does not mean attached; enabled does not mean online.')),
          h('div', { className: 'rc-context' },
            h('span', { className: 'dshws-badge', 'data-rc-role': 'current-space' }, spaceId ? tr('当前空间：', 'Current workspace: ') + targetName(spaceId) : tr('大厅视图', 'Hall view')),
            isHall() && h('span', { className: 'dshws-badge' }, tr('给主端分配资源：公共池 → 接入“主界面”', 'Assign to Main: Public pool → attach to "Main"')))),
        h('div', { className: 'dshws-next-actions rc-head-actions' },
          inlineMcp && typeof safeProps.onManageResources==='function' && h('button',{type:'button',className:'dshws-btn dshws-btn-sm','data-rc-action':'manage-resources',onClick:safeProps.onManageResources},tr('完整资源管理','Manage all resources')),
          isHall()&&typeof DependencyHealth==='function'&&h('button',{type:'button',className:'dshws-btn dshws-btn-sm','aria-expanded':healthOpen,'data-rc-action':'dependencies',onClick:()=>setHealthOpen(!healthOpen)},tr('插件依赖','Dependencies')),
          h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'refresh', disabled: !!busy || (loading && !loaded), onClick: manualRefresh }, busy === 'refresh' ? tr('刷新中…', 'Refreshing…') : tr('刷新', 'Refresh')),
          isHall() ? h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-rc-action': 'open-pool-install', 'aria-expanded': poolOpen, disabled: !!busy, onClick: function () { setPoolOpen(!poolOpen); if (!poolOpen) setAdding(false) } }, poolOpen ? tr('收起池安装面板', 'Close pool installer') : tr('安装到公共资源池', 'Install to pool')) : null,
          isHall() ? h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'open-add', 'aria-expanded': adding, disabled: !!busy, onClick: function () { if (!adding) setPoolOpen(false); toggleAdd() } }, adding ? tr('收起发布表单', 'Close publish form') : tr('发布 MCP 连接器', 'Publish MCP server')) : null)),
      isHall()&&healthOpen&&typeof DependencyHealth==='function'&&h(DependencyHealth),
      feedback ? h('div', { role: feedback.kind === 'error' ? 'alert' : 'status', className: (feedback.kind === 'error' ? 'dshws-next-error ' : 'dshws-next-notice ') + 'rc-feedback', 'data-rc-feedback': feedback.kind, 'data-rc-needs-reload': feedback.needsReload ? 'true' : undefined },
        h('span', null, feedback.text),
        feedback.degraded ? h('span', { className: 'rc-warn', 'data-rc-role': 'degraded-warning' }, tr('实际为兼容引入：目标实例白名单由该实例自己的进程加载，不是同进程共享或配置隔离。', 'Actual mechanism: compatibility import through the target instance allowlist, loaded by that instance in its own runtime; not same-runtime sharing or isolated configuration.')) : null,
        null) : null,
      loadError ? h('div', { role: 'alert', className: 'dshws-next-error rc-load-error', 'data-rc-load-error': true },
        h('span', null, loadError),
        h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'refresh', disabled: !!busy, onClick: manualRefresh }, tr('重试', 'Retry'))) : null,
      !inlineMcp && h('div', { className: 'dshws-next-steps rc-tabs', role: 'group', 'aria-label': tr('资源视图', 'Resource views') },
        viewDefs.map(function (entry) {
          var key = entry[0], label = entry[1]
          return h('button', { key: key, type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-view': key, 'aria-pressed': view === key, disabled: !!busy || !loaded, onClick: function () { switchView(key) } }, label + ' (' + viewCounts[key] + ')')
        })),
      renderUpdatesPanel(),
      busy==='rename-inspect' ? renderRenamePanel() : null,
      following?.ok===false && h('div',{role:'alert',className:'rc-warn'},tr('设置来源暂不可用。请检查档案后刷新。','Settings sources unavailable. Check profiles and refresh.')),
      renderPoolInstallPanel(),
      renderAddForm(),
      !inlineMcp && view==='pool' && h('div',{className:'rc-actions',role:'group','aria-label':tr('资源类别','Resource category')},
        poolKinds.map(({kind,count})=>h('button',{key:kind,type:'button',className:'dshws-btn dshws-btn-sm','data-pool-kind':kind,
          'aria-pressed':activeKind===kind,disabled:!!busy,onClick:()=>chooseKind(kind)},kindLabel(kind)+' ('+count+')'))),
      h('div', { className: 'rc-filters',role:'group','aria-label':tr('筛选资源','Filter resources') },
        h('label', { className: 'rc-field rc-search' }, h('span', null, tr('搜索', 'Search')),
          h('input', { ref:searchField,type: 'search', className: 'dshws-input', 'data-rc-search': true, value: query, disabled:!!busy, placeholder: tr('名称、版本、实例或 ID', 'Name, version, instance or ID'), 'aria-label': tr('搜索资源', 'Search resources'), onChange: function (e) { setQuery(e.target.value); dismissRowActions() } })),
        h('label', { className: 'rc-field' }, h('span', null, tr('提供方', 'Provided by')),
          h('select', { className: 'dshws-select', 'data-rc-filter': 'source', value: sourceFilter, disabled:!!busy, 'aria-label': tr('按提供方筛选', 'Filter by provider'), onChange: function (e) { setSourceFilter(e.target.value); dismissRowActions() } },
            filterSources.map(function (o) { return h('option', { key: o.id, value: o.id }, o.label) }))),
        h('label',{className:'rc-field'},h('span',null,tr('接入实例','Attached to')),
          h('select',{className:'dshws-select','data-rc-filter':'target',value:attachedTo,disabled:!!busy,onChange:e=>{setAttachedTo(e.target.value);dismissRowActions()}},
            h('option',{value:''},tr('不限接入实例','Any instance')),
            Array.from(boundIds,id=>h('option',{key:id,value:id},targetWithId(id))))),
        view!=='pool' && h('label', { className: 'rc-field' }, h('span', null, tr('类型', 'Kind')),
          h('select', { className: 'dshws-select', 'data-rc-filter': 'kind', value: kindFilter, disabled:!!busy, 'aria-label': tr('按类型筛选', 'Filter by kind'), onChange: function (e) { chooseKind(e.target.value) } },
            h('option', { key: 'all', value: 'all' }, tr('全部类型', 'All kinds')),
            KINDS.map(function (k) { return h('option', { key: k, value: k }, kindLabel(k)) }))),
        h('label',{className:'rc-field'},h('span',null,tr('资源状态','Resource state')),
          h('select',{className:'dshws-select','data-rc-filter':'status',value:statusFilter,disabled:!!busy,onChange:e=>{setStatusFilter(e.target.value);dismissRowActions()}},
            Object.entries(statusLabels).map(([key,label])=>h('option',{key,value:key},label+(loaded?' ('+statusCounts[key]+')':'')))))),
      statusFilter==='attention' && h('p',{className:'rc-note'},tr('包括状态异常、接入受限或连接告警。未报告状态不算异常。','Includes resource warnings, affected attachments and connector alerts. Missing reports alone are not alerts.')),
      activeKind!=='all' && h('div',{className:'rc-actions',role:'group','aria-label':kindLabel(activeKind)+' · '+tr('资源来源','Resource origin')},
        h('span',{className:'rc-note'},kindLabel(activeKind)+tr('来源',' origin')),
        ['all',...Object.keys(originLabels)].map(key=>h('button',{key,type:'button',className:'dshws-btn dshws-btn-sm','data-origin-filter':key,'aria-pressed':originFilter===key,disabled:!!busy,
          onClick:()=>{setOriginFilter(key);dismissRowActions()}},(key==='all'?tr('全部来源','All origins'):originLabels[key])+' ('+originCounts[key]+')'))),
      originFilter==='local' && h('div',{className:'rc-note'},tr('包括本地导入、手动配置和没有在线安装记录的资源。','Includes local imports, manual configurations and resources without an online installation record.')),
      h('div', { className: 'rc-summary' },
        h('span', { className: 'dshws-next-muted', 'data-rc-role': 'count',role:'status' }, loading && !loaded ? tr('正在读取资源…', 'Loading resources…') : countText),
        h('div',{className:'rc-actions'},
          h('label',{className:'rc-sort'},tr('排序','Sort'),
            h('select',{className:'dshws-select','data-rc-sort':true,value:sortMode,disabled:!!busy,onChange:e=>{setSortMode(e.target.value);dismissRowActions()}},
              h('option',{value:'default'},tr('默认顺序','Default order')),h('option',{value:'name'},tr('名称升序','Name A–Z')),h('option',{value:'bindings'},tr('接入最多','Most attachments')))),
          hasFilters || sortMode!=='default' ? h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-rc-action': 'clear-filters', disabled: !!busy, onClick: clearFilters }, tr('清除筛选', 'Clear filters')) : null)),
      renderConnectors(),
      !loaded && loading ? h('div', { role: 'status', className: 'dshws-next-muted', 'data-rc-loading': true }, tr('正在读取资源中心…', 'Loading the Resource Center…')) : null,
      loaded ? renderList() : null,
      h('details', { className: 'rc-help' },
        h('summary', null, tr('档位与授权影响说明', 'Sharing modes and authorization impact')),
        h('ul', null,
          h('li', null, h('strong', null, tr('完全共享：', 'Full sharing: ')), tr('可能共用来源账号、额度和缓存。仅明确共用的设置自动联动；同一进程不代表所有设置都共享。', 'Source accounts, quotas and caches may be shared. Only explicitly shared settings propagate; sharing a runtime does not imply sharing every setting.')),
          h('li', null, h('strong', null, tr('实例共享（配置分开）：', 'Instance sharing (separate config): ')), tr('仅公共池自有、服务端显式声明并通过协议验证的 MCP 可使用此档；同一 owner 进程按实例身份与可选 scopeConfig 调用，实际隔离由服务端决定。普通未标记的 MCP 不变，仍只有完全共享与独立副本。', 'Only pool-owned MCP servers whose protocol explicitly declares and passes verification for scoped support may use this tier. The same owner runtime serves each instance with its own identity and optional scopeConfig; the server decides actual isolation. Ordinary unmarked MCP servers stay unchanged with sharing and separate copies only.')),
          h('li', null, h('strong', null, tr('独立副本：', 'Separate copy: ')), tr('仅复制版本，配置与数据空白起步；切换至此档不会复制现有配置、凭据或业务记录。', 'Version only; configuration and data start empty. Switching to this mode does not copy existing configuration, credentials or records.')),
          h('li', null, h('strong', null, tr('来源与保护：', 'Sources and protection: ')), tr('同名不同来源分别登记；隐身来源的私有清单不显示，已独立发布的条目匿名保留，但依赖该来源在线的直供连接会暂停。', 'Same-name resources from different sources stay separate. Hidden sources omit their private inventory; independently published entries stay anonymous, but live feeds that depend on the hidden source pause.')),
          h('li', null, h('strong', null, tr('主端与公共池：', 'Main and the public pool: ')), tr('停用某个实例的接入不会停服。停止共享服务保留接入，重开后手动重连。全部解除会删除标明的原件或池内安装，其他独立副本保留。', 'Disabling one attachment leaves the service running. Stopping keeps attachments for manual reconnection. Detaching all deletes the indicated original or pool installation, not other independent copies.')),
          h('li', null, h('strong', null, tr('新建独立条目：', 'New standalone entries: ')), tr('大厅仅可新建带真实启动配置的共享 MCP 连接器（stdio 的 command/args 或 HTTP 的 url）；不支持 env、headers、账号或凭据等字段。要请求 scoped 档，必须显式勾选 scopedProtocol（默认关闭），只有真实连接探测验证服务端声明后才会被接受；不勾选则按旧版普通 MCP 发布。插件、技能、轻量工具、模型、预设、提示词等必须先在来源实例存在并开放共享，再从来源行发布，不创建只有名称的空壳占位条目。', 'Only shared MCP servers with a real launch configuration (stdio command/args or HTTP url) can be created in the Hall; env, headers, accounts and credentials are not supported. To request scoped, explicitly tick scopedProtocol (off by default); it is accepted only after a real connection probe verifies the server declaration. Leave it unchecked to publish an ordinary MCP as before. Plugins, skills, JS tools, models, presets and prompts must exist in a source workspace and be shared, then published from that row; name-only placeholder entries are not created.')),
          h('li', null, h('strong', null, tr('版本与迁移：', 'Versions and migration: ')), tr('公共池条目在更新版本时归档旧版。仅大厅可恢复归档版本、删除旧版或取消排队迁移；版本切换与恢复会等待引用它的现有接入空闲，不中断正在运行的任务。迁移预览只列出当前已接入实例并逐项提供改档、停用、断开；只有经验证声明支持的池自有 MCP 可使用 scoped，插件白名单只是兼容引入，不冒充同进程隔离。', 'Pool entries archive old releases on update. Only the Hall can restore archived releases, delete old releases or cancel a queued switch; version switches and restores wait for referencing attachments to be idle and never interrupt running work. Migration preview lists current attachments with per-item edit, disable and disconnect actions; only verified pool-owned MCP servers may use scoped, while plugin allowlists are compatibility imports and never presented as in-runtime isolation.')),
          h('li', null, h('strong', null, tr('真实连接：', 'Live connections: ')), tr('连接器状态来自实际服务报告，与启用、公开或已接入不同；已启用不等于在线。离线时不会自动重载宿主，可手动重连；只有 MCP 连接器提供测试与重连，其他资源类型不显示这两个按钮。需要时请到大厅的配置同步面板处理配置差异。', 'Connector state is reported by the live service and is separate from enabled, public or attached state; enabled does not mean online. Offline connectors never reload a host automatically and can be reconnected manually. Only MCP servers have test and reconnect controls; other resource kinds do not show those buttons. Use the Configuration sync panel in the Hall for configuration differences.')),
          h('li', null, h('strong', null, tr('配置同步：', 'Configuration sync: ')), tr('资源行不直接提交配置覆盖或同步请求；请使用同页的「配置同步」面板预览差异、按字段应用或回滚。', 'Resource rows never submit configuration overwrites or sync requests; use the Configuration sync panel on this page to preview differences, apply selected fields or roll back.')),
          h('li', null, h('strong', null, tr('授权：', 'Authorization: ')), tr('所有变更由服务端核对权限、来源保护与待审批；按钮提交不会自动批准。', 'The server checks permissions, source protection and approvals for every change; submitting never auto-approves.')))))
}

/* Legacy explicit shared-plugin migration panel (classic script fragment).
 *
 * Inlined inside the lib/client.js factory where React, h and roleText exist.
 * No imports, exports, globals or top-level variables are created.
 *
 * Contract: POST /instance-migration (hall only)
 *   preview:  { action: 'preview' }
 *   apply:    { action: 'apply', confirmed: true, items: [{ spaceId, plugin }] }
 *   rollback: { action: 'rollback', confirmed: true, migrationId }
 *
 * This UI only requests data/configuration separation. It never claims a
 * same-process tier, never sends an auto-reload flag and never calls a reload
 * or restart route. Previously applied migrations can be rolled back after an
 * explicit confirmation; server-side checks keep conflicts untouched.
 */
function MigrationPanel(props) {
  'use strict'

  props = props || {}
  var tr = roleText
  var requestRef = React.useRef(props.request)
  requestRef.current = props.request
  var aliveRef = React.useRef(true)
  var lockRef = React.useRef(false)

  var previewState = React.useState(null)
  var preview = previewState[0], setPreview = previewState[1]
  var selectedState = React.useState({})
  var selected = selectedState[0], setSelected = selectedState[1]
  var previewErrorState = React.useState('')
  var previewError = previewErrorState[0], setPreviewError = previewErrorState[1]
  var busyState = React.useState('')
  var busy = busyState[0], setBusy = busyState[1]
  var staleState = React.useState(false)
  var stale = staleState[0], setStale = staleState[1]
  var confirmState = React.useState(null)
  var confirm = confirmState[0], setConfirm = confirmState[1]
  var feedbackState = React.useState(null)
  var feedback = feedbackState[0], setFeedback = feedbackState[1]
  var rollbackState = React.useState(function () {
    return props.initialRollbackId === undefined || props.initialRollbackId === null ? '' : String(props.initialRollbackId).trim()
  })
  var rollbackId = rollbackState[0], setRollbackId = rollbackState[1]

  var MIGRATION_CSS = [
    '.dshws-migration-root{display:grid;gap:14px;align-content:start;min-width:0}',
    '.dshws-migration-root .dshws-migration-head p{margin:4px 0 0}',
    '.dshws-migration-root .dshws-migration-note{display:grid;gap:4px;padding:11px 13px;border:1px solid var(--hall-attention,rgba(217,119,6,.28));border-radius:9px;background:var(--hall-attention,rgba(217,119,6,.10));font-size:12.5px;line-height:1.6}',
    '.dshws-migration-root .dshws-migration-card{display:grid;gap:11px;padding:14px 16px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:10px;background:var(--hall-surface,#161922);min-width:0}',
    '.dshws-migration-root .dshws-migration-toolbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px}',
    '.dshws-migration-root .dshws-migration-pills{display:flex;flex-wrap:wrap;gap:6px}',
    '.dshws-migration-root .dshws-migration-pill{display:inline-flex;align-items:center;padding:2px 8px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:999px;font-size:11.5px;line-height:1.55}',
    '.dshws-migration-root .dshws-migration-pill[data-tone="ok"]{background:var(--hall-success,rgba(22,163,74,.12))}',
    '.dshws-migration-root .dshws-migration-pill[data-tone="warn"]{background:var(--hall-attention,rgba(217,119,6,.12))}',
    '.dshws-migration-root .dshws-migration-pill[data-tone="accent"]{background:var(--hall-selection,rgba(59,130,246,.12))}',
    '.dshws-migration-root .dshws-migration-pill[data-tone="bad"]{color:var(--hall-danger,#ef4444);background:var(--hall-error,rgba(220,38,38,.10))}',
    '.dshws-migration-root .dshws-migration-spaces{display:grid;gap:10px}',
    '.dshws-migration-root .dshws-migration-space{display:grid;gap:9px;padding:11px 12px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:9px;background:var(--hall-control,#1c202c);min-width:0}',
    '.dshws-migration-root .dshws-migration-space-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px}',
    '.dshws-migration-root .dshws-migration-items{display:grid;gap:7px}',
    '.dshws-migration-root .dshws-migration-item{display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border:1px solid var(--hall-line,rgba(148,163,184,.18));border-radius:7px;background:var(--hall-surface,#161922);min-width:0}',
    '.dshws-migration-root .dshws-migration-item[data-migration-eligible="false"]{opacity:.86}',
    '.dshws-migration-root .dshws-migration-item input{margin-top:3px;flex:0 0 auto}',
    '.dshws-migration-root .dshws-migration-item-body{display:grid;gap:4px;min-width:0;flex:1 1 auto}',
    '.dshws-migration-root .dshws-migration-item-line{display:flex;flex-wrap:wrap;align-items:center;gap:5px 8px}',
    '.dshws-migration-root .dshws-migration-item strong{font-size:12.5px;font-weight:600;overflow-wrap:anywhere}',
    '.dshws-migration-root .dshws-migration-item code{font:11.5px/1.5 var(--hall-mono,Consolas,monospace);color:var(--hall-muted,#9ca3af);overflow-wrap:anywhere}',
    '.dshws-migration-root .dshws-migration-detail,.dshws-migration-root .dshws-migration-muted{font-size:12px;line-height:1.55;color:var(--hall-muted,#9ca3af)}',
    '.dshws-migration-root .dshws-migration-actions{display:flex;flex-wrap:wrap;align-items:center;gap:7px}',
    '.dshws-migration-root .dshws-migration-confirm{display:grid;gap:8px;padding:11px 12px;border:1px solid rgba(217,119,6,.34);border-radius:8px;background:var(--hall-attention,rgba(217,119,6,.12));font-size:12.5px;line-height:1.6}',
    '.dshws-migration-root .dshws-migration-confirm p{margin:0}',
    '.dshws-migration-root .dshws-migration-feedback{padding:10px 12px;border:1px solid var(--hall-line,rgba(148,163,184,.22));border-radius:8px;font-size:12.5px;line-height:1.6;overflow-wrap:anywhere}',
    '.dshws-migration-root .dshws-migration-feedback[data-kind="ok"]{background:var(--hall-success,rgba(22,163,74,.12))}',
    '.dshws-migration-root .dshws-migration-feedback[data-kind="error"]{color:var(--hall-danger,#ef4444);background:var(--hall-error,rgba(220,38,38,.10))}',
    '.dshws-migration-root .dshws-migration-rollback-row{display:flex;flex-wrap:wrap;align-items:flex-end;gap:8px}',
    '.dshws-migration-root .dshws-migration-rollback-row label{display:grid;gap:4px;flex:1 1 280px;font-size:12px;color:var(--hall-muted,#9ca3af)}',
    '.dshws-migration-root .dshws-migration-rollback-row input{width:100%;box-sizing:border-box}',
    '@media (max-width:620px){.dshws-migration-root .dshws-migration-card{padding:12px}.dshws-migration-root .dshws-migration-actions .dshws-btn{flex:1 1 auto}}',
    '@media (prefers-reduced-motion:reduce){.dshws-migration-root *{transition:none!important}}',
  ].join('\n')

  function normalizeRes(res) {
    if (!res || typeof res !== 'object' || Array.isArray(res)) return res
    if (res.data && typeof res.data === 'object' && !Array.isArray(res.data) &&
      res.spaces === undefined && res.items === undefined && res.summary === undefined) {
      var out = Object.assign({}, res.data)
      if (out.ok === undefined && typeof res.ok === 'boolean') out.ok = res.ok
      if (res.error && out.error === undefined) out.error = res.error
      if (res.code && out.code === undefined) out.code = res.code
      return out
    }
    return res
  }

  function errorText(e, fallback) {
    if (e && typeof e === 'object' && typeof e.message === 'string' && e.message) return e.message
    if (typeof e === 'string' && e) return e
    return fallback
  }

  function responseError(res, fallback) {
    var text = res && typeof res.error === 'string' && res.error ? res.error : fallback
    if (res && typeof res.code === 'string' && res.code) text += ' [' + res.code + ']'
    return text
  }

  function selectionKey(spaceId, plugin) {
    return String(spaceId) + '|' + String(plugin)
  }

  function eligibleKeys(pv) {
    var keys = [], seen = {}
    if (!pv) return keys
    var source = Array.isArray(pv.items) ? pv.items : []
    for (var i = 0; i < source.length; i++) {
      var it = source[i]
      if (!it || it.spaceId === undefined || it.plugin === undefined) continue
      var key = selectionKey(it.spaceId, it.plugin)
      if (!seen[key]) { seen[key] = true; keys.push(key) }
    }
    if (!keys.length && Array.isArray(pv.spaces)) {
      for (var s = 0; s < pv.spaces.length; s++) {
        var sp = pv.spaces[s]
        var items = sp && Array.isArray(sp.items) ? sp.items : []
        for (var j = 0; j < items.length; j++) {
          var item = items[j]
          if (!item || item.eligible !== true) continue
          var k = selectionKey(sp.id, item.plugin)
          if (!seen[k]) { seen[k] = true; keys.push(k) }
        }
      }
    }
    return keys
  }

  function selectedItemsFrom(pv, map) {
    var out = []
    if (!pv || !Array.isArray(pv.spaces)) return out
    for (var s = 0; s < pv.spaces.length; s++) {
      var sp = pv.spaces[s]
      if (!sp || !Array.isArray(sp.items)) continue
      for (var i = 0; i < sp.items.length; i++) {
        var item = sp.items[i]
        if (!item || item.eligible !== true) continue
        var key = selectionKey(sp.id, item.plugin)
        if (map && map[key] === true) out.push({ spaceId: String(sp.id), plugin: String(item.plugin) })
      }
    }
    return out
  }

  async function loadPreview() {
    if (lockRef.current) return
    var req = requestRef.current
    if (typeof req !== 'function') {
      setPreview(null)
      setPreviewError(tr('请求函数不可用，无法读取迁移清单。', 'Request function is unavailable; the migration list cannot be loaded.'))
      return
    }
    lockRef.current = true
    setBusy('preview')
    setPreviewError('')
    setConfirm(null)
    try {
      var res = normalizeRes(await req('/instance-migration', { action: 'preview' }))
      if (!aliveRef.current) return
      if (!res || res.ok !== true || !Array.isArray(res.spaces)) {
        setPreview(null)
        setSelected({})
        setPreviewError(responseError(res, tr('读取迁移清单失败，请重试。', 'Could not load the migration list. Try again.')))
        return
      }
      setPreview(res)
      var next = {}
      var keys = eligibleKeys(res)
      for (var i = 0; i < keys.length; i++) next[keys[i]] = true
      setSelected(next)
      setStale(false)
      var rollbacks = Array.isArray(res.rollbacks) ? res.rollbacks : []
      if (rollbacks.length && rollbacks[0] && rollbacks[0].migrationId) {
        var firstId = String(rollbacks[0].migrationId)
        setRollbackId(function (prev) { return prev ? prev : firstId })
      }
    } catch (e) {
      if (!aliveRef.current) return
      setPreview(null)
      setSelected({})
      setPreviewError(errorText(e, tr('读取迁移清单失败，请重试。', 'Could not load the migration list. Try again.')))
    } finally {
      lockRef.current = false
      if (aliveRef.current) setBusy('')
    }
  }

  React.useEffect(function () {
    aliveRef.current = true
    void loadPreview()
    return function () {
      aliveRef.current = false
      lockRef.current = false
    }
  }, [])

  var selectedItems = selectedItemsFrom(preview, selected)
  var allKeys = eligibleKeys(preview)
  var allChecked = allKeys.length > 0 && allKeys.every(function (key) { return selected[key] === true })
  var canAskApply = !!preview && !stale && !busy && selectedItems.length > 0 && !previewError
  var summary = preview && preview.summary && typeof preview.summary === 'object' ? preview.summary : {}
  var eligibleCount = typeof summary.eligible === 'number' ? summary.eligible : allKeys.length
  var blockedCount = typeof summary.blocked === 'number' ? summary.blocked : 0
  var pluginCount = typeof summary.plugins === 'number' ? summary.plugins : (eligibleCount + blockedCount)
  var spaceCount = typeof summary.spaces === 'number' ? summary.spaces : (preview && Array.isArray(preview.spaces) ? preview.spaces.length : 0)

  function toggleItem(spaceId, plugin, checked) {
    if (lockRef.current || busy || stale || !preview) return
    var key = selectionKey(spaceId, plugin)
    setSelected(function (prev) {
      var next = Object.assign({}, prev)
      if (checked === true) next[key] = true
      else delete next[key]
      return next
    })
    setConfirm(null)
    setFeedback(null)
  }

  function setAll(flag) {
    if (lockRef.current || busy || stale || !preview) return
    var next = {}
    if (flag === true) for (var i = 0; i < allKeys.length; i++) next[allKeys[i]] = true
    setSelected(next)
    setConfirm(null)
    setFeedback(null)
  }

  function askApply() {
    if (lockRef.current || busy || !canAskApply) return
    setFeedback(null)
    setConfirm({ kind: 'apply', items: selectedItems.map(function (item) { return { spaceId: item.spaceId, plugin: item.plugin } }) })
  }

  async function confirmApply() {
    if (lockRef.current || !confirm || confirm.kind !== 'apply') return
    var req = requestRef.current
    if (typeof req !== 'function') {
      setFeedback({ kind: 'error', text: tr('请求函数不可用，无法执行迁移。', 'Request function is unavailable; migration cannot run.') })
      return
    }
    var items = confirm.items
    lockRef.current = true
    setBusy('apply')
    setFeedback(null)
    try {
      var res = normalizeRes(await req('/instance-migration', { action: 'apply', confirmed: true, items: items }))
      if (!aliveRef.current) return
      if (!res || res.ok !== true) {
        setFeedback({ kind: 'error', text: responseError(res, tr('迁移未完成，请刷新后重试。', 'Migration did not complete; refresh and try again.')) })
        setConfirm(null)
        if (res && (res.code === 'NOT_ELIGIBLE' || res.code === 'CONFLICT' || res.code === 'STATE_CHANGED')) setStale(true)
        return
      }
      var migrationId = typeof res.migrationId === 'string' ? res.migrationId : (typeof res.backupId === 'string' ? res.backupId : '')
      if (migrationId) setRollbackId(migrationId)
      var copied = res.summary && typeof res.summary.plugins === 'number'
        ? res.summary.plugins
        : (Array.isArray(res.items) ? res.items.length : items.length)
      var msg = tr('已为 ' + copied + ' 个插件建立空间本地的数据/配置副本。实际效果仅为数据与配置分离，非同进程隔离；不会自动重载，请稍后手动重载相关空间。',
        'Created space-local data/config copies for ' + copied + ' plugin(s). This is data/configuration separation only, not same-process isolation. Nothing was reloaded automatically; reload the affected spaces manually.')
      if (migrationId) msg += ' ' + tr('迁移编号：', 'Migration ID: ') + migrationId
      setFeedback({ kind: 'ok', text: msg, migrationId: migrationId })
      setPreview(null)
      setSelected({})
      setConfirm(null)
      setStale(true)
    } catch (e) {
      if (aliveRef.current) {
        setFeedback({ kind: 'error', text: errorText(e, tr('迁移请求失败。', 'The migration request failed.')) })
        setConfirm(null)
      }
    } finally {
      lockRef.current = false
      if (aliveRef.current) setBusy('')
    }
  }

  function askRollback(idOverride) {
    if (lockRef.current || busy) return
    var id = idOverride === undefined || idOverride === null ? String(rollbackId || '').trim() : String(idOverride).trim()
    if (!id) {
      setFeedback({ kind: 'error', text: tr('请先填写迁移编号。', 'Enter a migration ID first.') })
      return
    }
    if (idOverride !== undefined && idOverride !== null) setRollbackId(id)
    setFeedback(null)
    setConfirm({ kind: 'rollback', migrationId: id })
  }

  async function confirmRollback() {
    if (lockRef.current || !confirm || confirm.kind !== 'rollback') return
    var req = requestRef.current
    if (typeof req !== 'function') {
      setFeedback({ kind: 'error', text: tr('请求函数不可用，无法回退。', 'Request function is unavailable; rollback cannot run.') })
      return
    }
    var migrationId = confirm.migrationId
    lockRef.current = true
    setBusy('rollback')
    setFeedback(null)
    try {
      var res = normalizeRes(await req('/instance-migration', { action: 'rollback', confirmed: true, migrationId: migrationId }))
      if (!aliveRef.current) return
      if (!res || res.ok !== true) {
        setFeedback({ kind: 'error', text: responseError(res, tr('回退未完成，配置或数据可能已经变化。', 'Rollback did not complete; data or configuration may have changed.')) })
        setConfirm(null)
        return
      }
      var text = res.changed === false
        ? tr('该迁移已回退，无需重复操作。', 'This migration is already rolled back; nothing else was changed.')
        : tr('回退完成，共享目录联接和原共享设置已恢复。不会自动重载，请稍后手动重载相关空间。', 'Rollback complete; shared links and original sharing settings were restored. Nothing was reloaded automatically.')
      if (res.changed !== false) text += ' ' + tr('迁移编号：', 'Migration ID: ') + migrationId
      setFeedback({ kind: 'ok', text: text })
      setPreview(null)
      setSelected({})
      setConfirm(null)
      setStale(true)
    } catch (e) {
      if (aliveRef.current) {
        setFeedback({ kind: 'error', text: errorText(e, tr('回退请求失败。', 'The rollback request failed.')) })
        setConfirm(null)
      }
    } finally {
      lockRef.current = false
      if (aliveRef.current) setBusy('')
    }
  }

  function cancelConfirm() {
    if (busy) return
    setConfirm(null)
  }

  function reasonLabel(reason) {
    var labels = {
      'unsupported-plugin': tr('不在可安全拆分的插件范围内', 'Not an allowlisted safely separable plugin'),
      'isolated-space': tr('隔离空间中的旧记录，保持不动', 'Legacy entry in an isolated space; left untouched'),
      'source-missing': tr('主端共享目录不存在，保持不动', 'Shared main directory is missing; left untouched'),
      'linked-source': tr('共享目录或其中项目是链接，保持不动', 'Shared directory or an entry inside it is linked; left untouched'),
      'source-not-directory': tr('共享路径不是普通目录，保持不动', 'Shared path is not a regular directory; left untouched'),
      'linked-destination-path': tr('空间数据路径包含链接，保持不动', 'Space data path contains a link; left untouched'),
      'dest-parent-missing': tr('空间本地数据目录不存在，保持不动', 'Space-local data directory is missing; left untouched'),
      'link-missing': tr('未找到旧共享联接，保持不动', 'Legacy shared link is missing; left untouched'),
      'already-local': tr('已是本地目录，保持不动', 'Already a local directory; left untouched'),
      'foreign-link': tr('联接指向别处，保持不动', 'Link points elsewhere; left untouched'),
      'link-unreadable': tr('联接无法读取，保持不动', 'Link is unreadable; left untouched'),
      'unsupported-data': tr('含无法安全拆分的数据，保持不动', 'Contains state that cannot be split safely; left untouched'),
      'hardlink-source': tr('含硬链接文件，保持不动', 'Contains a hard-linked file; left untouched'),
      'too-large': tr('配置数据过大，保持不动', 'Configuration data is too large; left untouched'),
      'invalid-or-nonportable-data': tr('配置无效或不可移植，保持不动', 'Settings are invalid or non-portable; left untouched'),
      'nonportable-data': tr('含历史、账号或凭据类字段，保持不动', 'Contains history/account/credential-like fields; left untouched'),
      'config-preview-unavailable': tr('无法核对配置复制，保持不动', 'Portable configuration could not be checked; left untouched'),
      'no-migratable-config': tr('没有可复制的配置，保持不动', 'No portable configuration to copy; left untouched'),
    }
    return labels[reason] || String(reason || tr('不符合安全迁移条件', 'Not eligible for safe migration'))
  }

  function spaceStatusLabel(status) {
    if (status === 'eligible') return tr('可迁移', 'Eligible')
    if (status === 'mixed') return tr('部分可迁移', 'Partly eligible')
    return tr('全部保持不动', 'All left untouched')
  }

  function spaceTone(status) {
    if (status === 'eligible') return 'ok'
    if (status === 'mixed') return 'warn'
    return 'bad'
  }

  function pill(text, tone, role) {
    return h('span', { className: 'dshws-migration-pill', 'data-tone': tone || 'accent', 'data-migration-role': role || undefined }, text)
  }

  function renderConfirmApply() {
    if (!confirm || confirm.kind !== 'apply') return null
    var spaceIds = []
    for (var i = 0; i < confirm.items.length; i++) if (spaceIds.indexOf(confirm.items[i].spaceId) < 0) spaceIds.push(confirm.items[i].spaceId)
    return h('div', { className: 'dshws-migration-confirm', role: 'region', 'data-migration-confirm': 'apply', 'aria-label': tr('确认批量迁移', 'Confirm batch migration') },
      h('strong', null, tr('确认备份并批量迁移？', 'Back up and migrate these plugins?')),
      h('p', null, tr('将为 ' + spaceIds.length + ' 个空间中的 ' + confirm.items.length + ' 个明确共享的插件复制限定范围内的可迁移配置与数据文件，并从共享白名单中移除这些插件、解除对应旧联接。其他插件和主端原数据保持不动；写入前自动备份，出现冲突会停止。',
        'For ' + confirm.items.length + ' explicitly shared plugin(s) in ' + spaceIds.length + ' space(s), copy allowlisted portable configuration and data files, remove them from the shared list and detach their old links. Other plugins and shared main data stay untouched; backups are taken first and conflicts stop the operation.')),
      h('p', null, tr('实际效果只是数据/配置分离，不是同进程隔离或独立进程；主端插件代码进程不变。不会自动重载，需稍后手动重载对应空间。',
        'The actual effect is data/configuration separation only—not same-process or separate-process isolation. The main plugin runtime is unchanged. Nothing will be reloaded automatically; reload affected spaces manually later.')),
      h('div', { className: 'dshws-migration-actions' },
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-migration-action': 'confirm-apply', disabled: !!busy,
          onClick: confirmApply,
        }, busy === 'apply' ? tr('正在迁移…', 'Migrating…') : tr('确认迁移并备份', 'Confirm and back up')),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-migration-action': 'cancel-confirm', disabled: !!busy,
          onClick: cancelConfirm,
        }, tr('取消', 'Cancel'))))
  }

  function renderConfirmRollback() {
    if (!confirm || confirm.kind !== 'rollback') return null
    return h('div', { className: 'dshws-migration-confirm', role: 'region', 'data-migration-confirm': 'rollback', 'aria-label': tr('确认回退迁移', 'Confirm migration rollback') },
      h('strong', null, tr('确认回退这次迁移？', 'Roll back this migration?')),
      h('p', null, tr('迁移编号：', 'Migration ID: '), h('code', null, confirm.migrationId)),
      h('p', { className: 'dshws-migration-muted' }, tr('只会恢复本次迁移涉及的本地副本、旧共享联接和原共享设置。若迁移后的数据或配置已被修改，服务端会报告冲突并且不回退任何项目。不会自动重载。',
        'Only this migration’s local copies, old shared links and original sharing settings are restored. If migrated data or configuration changed, the server reports a conflict and restores nothing. Nothing reloads automatically.')),
      h('div', { className: 'dshws-migration-actions' },
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-migration-action': 'confirm-rollback', disabled: !!busy,
          onClick: confirmRollback,
        }, busy === 'rollback' ? tr('正在回退…', 'Rolling back…') : tr('确认回退', 'Confirm rollback')),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-migration-action': 'cancel-confirm', disabled: !!busy,
          onClick: cancelConfirm,
        }, tr('取消', 'Cancel'))))
  }

  function renderPreview() {
    if (!preview) return null
    var spaces = Array.isArray(preview.spaces) ? preview.spaces : []
    return h('div', { className: 'dshws-migration-card', 'data-migration-preview': 'true' },
      h('div', { className: 'dshws-migration-toolbar' },
        h('div', { className: 'dshws-migration-pills' },
          pill(tr('涉及空间 ' + spaceCount, 'Spaces ' + spaceCount), 'muted', 'count-spaces'),
          pill(tr('旧共享插件 ' + pluginCount, 'Legacy shared plugins ' + pluginCount), 'muted', 'count-plugins'),
          pill(tr('可迁移 ' + eligibleCount, 'Eligible ' + eligibleCount), eligibleCount ? 'accent' : 'muted', 'count-eligible'),
          pill(tr('保持不动 ' + blockedCount, 'Left untouched ' + blockedCount), blockedCount ? 'warn' : 'muted', 'count-blocked')),
        h('div', { className: 'dshws-migration-actions' },
          h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-migration-action': 'select-all',
            disabled: !!busy || stale || !allKeys.length || allChecked, onClick: function () { setAll(true) },
          }, tr('全选可迁移项', 'Select all eligible')),
          h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-migration-action': 'clear-selection',
            disabled: !!busy || stale || selectedItems.length === 0, onClick: function () { setAll(false) },
          }, tr('清除选择', 'Clear selection')),
          h('button', {
            type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-migration-action': 'refresh',
            disabled: !!busy, onClick: function () { setFeedback(null); void loadPreview() },
          }, busy === 'preview' ? tr('正在读取…', 'Loading…') : tr('刷新清单', 'Refresh list')))),
      spaces.length === 0
        ? h('div', { className: 'dshws-migration-note', role: 'status', 'data-migration-empty': 'true' },
          tr('没有发现旧版明确共享 plugin-data 的普通空间。', 'No ordinary spaces with legacy explicitly shared plugin-data were found.'))
        : h('div', { className: 'dshws-migration-spaces' }, spaces.map(function (space) {
          var items = Array.isArray(space.items) ? space.items : []
          return h('article', { key: space.id, className: 'dshws-migration-space', 'data-migration-space': space.id, 'data-migration-status': space.status || '' },
            h('div', { className: 'dshws-migration-space-head' },
              h('strong', null, space.name || space.id),
              space.name && space.name !== space.id ? h('code', null, space.id) : null,
              pill(spaceStatusLabel(space.status), spaceTone(space.status), 'space-status')),
            h('div', { className: 'dshws-migration-items' }, items.map(function (item) {
              var key = selectionKey(space.id, item.plugin)
              var checked = item.eligible === true && selected[key] === true
              var details = item.eligible === true
                ? tr('可迁移数据文件 ' + (typeof item.dataFiles === 'number' ? item.dataFiles : 0) + ' 个；' +
                    (item.config === 'copy' ? '可迁移 Cordis 配置将安全复制（不含凭据/地址/身份等受保护字段）。' : '没有额外 Cordis 配置差异。'),
                    (typeof item.dataFiles === 'number' ? item.dataFiles : 0) + ' portable data file(s); ' +
                    (item.config === 'copy' ? 'portable Cordis configuration will be copied with protected fields kept out.' : 'no extra Cordis configuration difference.'))
                : reasonLabel(item.reason)
              return h('div', {
                key: item.plugin, className: 'dshws-migration-item', 'data-migration-item': key, 'data-migration-eligible': item.eligible === true ? 'true' : 'false',
              },
                item.eligible === true ? h('input', {
                  type: 'checkbox', 'data-migration-select': key, checked: checked, disabled: !!busy || stale,
                  'aria-label': tr('选择迁移插件 ', 'Select plugin ') + item.plugin,
                  onChange: function (e) { toggleItem(space.id, item.plugin, e && e.target ? e.target.checked : false) },
                }) : null,
                h('div', { className: 'dshws-migration-item-body' },
                  h('div', { className: 'dshws-migration-item-line' },
                    h('strong', null, item.plugin),
                    pill(item.eligible === true ? tr('可迁移', 'Eligible') : tr('保持不动', 'Left untouched'),
                      item.eligible === true ? (checked ? 'ok' : 'accent') : 'warn', item.eligible === true ? 'item-status' : 'item-blocked')),
                  h('div', { className: 'dshws-migration-detail', 'data-migration-detail': item.reason || 'eligible' }, details)))
            }))
          )
        })),
      renderConfirmApply(),
      h('div', { className: 'dshws-migration-toolbar' },
        h('span', { className: 'dshws-migration-muted', 'data-migration-role': 'selection-count' },
          selectedItems.length
            ? tr('已选择 ' + selectedItems.length + ' 个插件；确认前不会改动任何文件。', selectedItems.length + ' plugin(s) selected; nothing changes before confirmation.')
            : tr('请选择至少一个可迁移插件。', 'Select at least one eligible plugin.')),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', 'data-migration-action': 'apply',
          disabled: !!busy || !canAskApply || !!(confirm && confirm.kind === 'apply'), onClick: askApply,
        }, tr('预览确认后的批量迁移…', 'Review and migrate selected…'))))
  }

  var rootChildren = [
    h('style', { key: 'migration-style' }, MIGRATION_CSS),
    h('div', { key: 'head', className: 'dshws-next-head dshws-migration-head' },
      h('div', { className: 'dshws-card-body' },
        h('h2', null, tr('旧共享插件迁移', 'Legacy shared-plugin migration')),
        h('p', { className: 'dshws-next-muted' }, tr(
          '识别旧版明确列入 sharedPluginData、且确实指向主端 plugin-data 的普通插件。只复制白名单内的可迁移配置/数据并解除旧联接；无法安全拆分、目录含链接或不明状态的项目保持不动，主端原目录和历史不改。',
          'Finds legacy ordinary plugins explicitly listed in sharedPluginData whose links really point at main plugin-data. Only allowlisted portable configuration/data is copied before detaching those links. Unsplittable items, linked trees and unknown state stay untouched; main data and history are never modified.')))),
    h('div', { key: 'separation', className: 'dshws-migration-note', 'data-migration-separation': 'true' },
      h('strong', null, tr('实际能力边界：数据与配置分离，非同进程隔离', 'Actual boundary: data/configuration separation, not same-process isolation')),
      h('span', null, tr('这不创建同进程按空间隔离的插件运行时，也不是独立进程；不会自动重载或重启任何实例。', 'This creates no same-process per-space plugin runtime and no separate process. It never reloads or restarts an instance.'))),
  ]

  if (feedback) {
    rootChildren.push(h('div', {
      key: 'feedback', className: 'dshws-migration-feedback', role: feedback.kind === 'error' ? 'alert' : 'status',
      'data-migration-feedback': feedback.kind || 'status',
    }, h('div', null, feedback.text),
      feedback.kind === 'ok' && feedback.migrationId ? h('div', { className: 'dshws-migration-actions', style: { marginTop: 7 } },
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-migration-action': 'undo-last', disabled: !!busy,
          onClick: function () { askRollback(feedback.migrationId) },
        }, tr('回退这次迁移…', 'Roll back this migration…'))) : null))
  }

  if (previewError) {
    rootChildren.push(h('div', { key: 'preview-error', className: 'dshws-next-error', role: 'alert', 'data-migration-error': 'preview' },
      h('div', { className: 'dshws-migration-toolbar' },
        h('span', null, previewError),
        h('button', {
          type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-migration-action': 'retry-preview', disabled: !!busy,
          onClick: function () { void loadPreview() },
        }, tr('重试', 'Retry')))))
  }

  if (!preview && !previewError && !stale) {
    rootChildren.push(h('div', { key: 'loading', className: 'dshws-migration-card', role: 'status', 'data-migration-loading': 'true' },
      busy === 'preview' || busy === '' ? tr('正在读取旧共享插件的迁移条件…', 'Checking legacy shared plugins…') : ''))
  }
  if (stale && !preview) {
    rootChildren.push(h('div', { key: 'stale', className: 'dshws-migration-card', 'data-migration-stale': 'true' },
      h('span', { className: 'dshws-migration-muted' }, tr('当前迁移清单已过期，请刷新后再操作。', 'This migration list is stale; refresh before making another change.')),
      h('button', {
        type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-migration-action': 'refresh', disabled: !!busy,
        onClick: function () { setFeedback(null); void loadPreview() },
      }, busy === 'preview' ? tr('正在读取…', 'Loading…') : tr('刷新清单', 'Refresh list'))))
  }
  if (preview) rootChildren.push(h('div', { key: 'preview', className: 'dshws-migration-preview' }, renderPreview()))

  rootChildren.push(h('section', {
    key: 'rollback', className: 'dshws-migration-card', 'data-migration-rollback-section': 'true',
    'aria-label': tr('回退旧共享插件迁移', 'Roll back legacy shared-plugin migration'),
  },
    h('h3', null, tr('回退已应用的迁移', 'Roll back an applied migration')),
    h('p', { className: 'dshws-migration-muted' }, tr(
      '只回退本模块创建的副本和配置备份。回退前会核对迁移后的目录、共享列表、空间记录和配置；有任何改动就整体停止并返回冲突，不会覆盖用户后来的修改。回退同样不会自动重载。',
      'Only copies and configuration backups created by this module are rolled back. Before restoring anything, it verifies migrated directories, share lists, space records and configuration. Any later change stops the whole rollback with a conflict instead of overwriting it. Rollback never reloads automatically.')),
    h('div', { className: 'dshws-migration-rollback-row' },
      h('label', null,
        h('span', null, tr('迁移编号', 'Migration ID')),
        h('input', {
          type: 'text', className: 'dshws-input', 'data-migration-rollback-id': true, value: rollbackId, disabled: !!busy,
          placeholder: 'mig-…', autoComplete: 'off', spellCheck: false,
          onChange: function (e) {
            setRollbackId(e && e.target ? e.target.value : '')
            if (confirm && confirm.kind === 'rollback') setConfirm(null)
          },
        })),
      h('button', {
        type: 'button', className: 'dshws-btn dshws-btn-sm', 'data-migration-action': 'rollback',
        disabled: !!busy || !String(rollbackId || '').trim() || !requestRef.current,
        onClick: function () { askRollback() },
      }, tr('回退…', 'Roll back…'))),
    renderConfirmRollback()))

  return h('section', {
    className: 'dshws-next dshws-next-stack dshws-migration-root',
    'data-migration-root': 'true', 'data-migration-reload': 'manual',
    'aria-label': tr('旧共享插件迁移', 'Legacy shared-plugin migration'),
    'aria-busy': busy ? true : undefined,
  }, rootChildren)
}

      // <<< phase2 inlined panels
      function roleButton(text,click,disabled,primary) {
        return h('button',{type:'button',className:'dshws-btn dshws-btn-sm'+(primary?' dshws-btn-primary':''),disabled:!!disabled,onClick:click},text)
      }
      function roleNote(text) { return h('div',{className:'dshws-role-note'},text) }
      function roleNotice(text) { return text && h('div',{className:'dshws-role-notice',role:'alert'},text) }
      function rolePriority() {
        return roleNote(roleText('本次要求优先，其次是角色通用偏好。空间补充只填空白。角色不改变模型、预设、工具或权限，更新从下次发送生效。',
          'Your request comes first, then shared preferences. Workspace notes fill gaps. Changes apply on the next send without changing models, presets, tools or permissions.'))
      }
      function roleName(role) { return role.name+' v'+role.version }
      function roleSpaceName(data,id) { return data.spaces.find(s=>s.id===id)?.name || id }
      function roleFields() {
        const tr=roleText
        return {name:tr('角色名称','Role name'),prompt:tr('工作说明','Work instructions'),description:tr('简短职责','Responsibilities'),
          avatar:tr('头像文字','Initials'),expertise:tr('擅长任务或标签','Expertise or tags'),behavior:tr('行为约定','Behavior'),method:tr('工作方法','Method'),
          outputStyle:tr('输出风格','Output style'),examples:tr('示例','Examples'),experience:tr('通用经验','Experience'),references:tr('参考资料或知识索引','Reference or knowledge index'),
          skills:tr('技能建议','Suggested skills'),flows:tr('流程建议','Suggested flows'),supplement:tr('本空间补充说明','Workspace notes')}
      }
      function roleValue(role,key) { return Array.isArray(role?.[key]) ? role[key].join(', ') : role?.[key] || '' }
      function RoleDetails({role,previous}) {
        const fields=roleFields(), keys=Object.keys(fields).filter(k=>previous?roleValue(previous,k)!==roleValue(role,k):roleValue(role,k))
        if (!keys.length) return roleNote(roleText('说明相同','No differences'))
        return h('dl',{className:previous?'dshws-role-diff':''},
          previous&&h(React.Fragment,null,h('dt',null,roleText('变更项','Changes')),h('dd',null,roleText('当前','Current')),h('dd',null,roleText('切换后','Proposed'))),
          keys.map(k=>h(React.Fragment,{key:k},h('dt',null,fields[k]),previous&&h('dd',null,roleValue(previous,k)||'—'),h('dd',null,roleValue(role,k)||'—'))))
      }
      function RolePage({title,close,locked,dirty,backLabel,children}) {
        const tr=roleText, heading=React.useRef(null),[discard,ask]=React.useState(false)
        React.useLayoutEffect(()=>{
          const root=heading.current?.closest('.dshws-root')
          if(root)root.scrollTop=0
          heading.current?.focus({preventScroll:true})
        },[title,discard])
        function back(){if(!locked){if(dirty)ask(!discard);else close()}}
        return h('section',{className:'dshws-role-page dshws-next dshws-roles dshws-role-stack','data-role-detail':true,'aria-label':title,
          onKeyDown:e=>{if(e.key==='Escape'&&!e.isComposing&&!e.defaultPrevented){e.preventDefault();back()}}},
          h('header',{className:'dshws-role-actions'},roleButton(backLabel||tr('返回','Back'),back,locked),h('h2',{ref:heading,tabIndex:-1},title)),
          discard&&h('div',{className:'dshws-role-row dshws-role-notice',role:'alert'},tr('放弃未保存的修改？','Discard unsaved changes?'),
            h('div',{className:'dshws-role-actions'},roleButton(tr('继续编辑','Keep editing'),()=>ask(false)),roleButton(tr('放弃修改','Discard'),close))),
          h('div',{className:'dshws-role-stack',style:discard?{display:'none'}:undefined},children))
      }
      // HallPanel still passes these props to older panel modules. No resource lookup.
      function useRoleResources(){ return null }
      function RoleResources(){ return null }
      function useRoleCatalog(local,sessionId) {
        const st=useWsStore(), [state,setState]=React.useState({loading:true}), generation=React.useRef(0)
        const refresh=React.useCallback(async()=>{
          const token=++generation.current
          setState(prev=>({data:prev.data,loading:true}))
          const result=await postJson('/roles',sessionId?{action:'list',sessionId}:{action:'list'})
          if(token!==generation.current)return
          const data=result.data
          if(!result.ok||!Array.isArray(data?.roles)||!Array.isArray(data.spaces)||!!data.spaceId!==local)
            setState({error:result.error||roleText('角色库不可用，请重试。','Role library unavailable. Try again.')})
          else setState({data})
        },[local,sessionId])
        React.useEffect(()=>{void refresh();return ()=>{generation.current++}},[refresh,st.roleRefresh])
        return {...state,refresh}
      }
      function RolePreview({roleId,spaceId,sessionId,previous,onConfirm,locked}) {
        const [result,setResult]=React.useState(null),[attempt,retry]=React.useReducer(n=>n+1,0)
        React.useEffect(()=>{
          let active=true;setResult(null)
          void postJson('/roles',{action:'preview',roleId,spaceId,sessionId}).then(r=>{if(active)setResult(r)})
          return ()=>{active=false}
        },[roleId,spaceId,sessionId,attempt])
        if(!result)return h('div',{role:'status'},roleText('正在核对角色…','Checking role…'))
        if(!result.ok||!result.data?.role)return h('div',{className:'dshws-role-row'},roleNotice(result.error||roleText('预览不可用','Preview unavailable')),roleButton(roleText('重试','Retry'),retry))
        return h(React.Fragment,null,h('strong',null,(previous?roleName(previous)+' → ':'')+roleName(result.data.role)),
          h(RoleDetails,{role:result.data.role,previous}),onConfirm&&roleButton(roleText('确认切换','Confirm switch'),()=>onConfirm(roleId,result.data.revision),locked,true))
      }
      function portableRole(input) {
        const invalid=()=>{throw Error(roleText('角色包字段无效或疑似含凭据。','Invalid role fields or possible credentials.'))}
        const role={}
        for(const key of Object.keys(roleFields())){
          if(key==='supplement')continue
          if(['skills','flows'].includes(key)){
            const list=input?.[key]??[]
            if(!Array.isArray(list)||list.length>256||!list.every(v=>typeof v==='string'&&v.length<=256))invalid()
            role[key]=list
          } else {
            const value=input?.[key]??''
            if(typeof value!=='string')invalid()
            role[key]=value
          }
        }
        const raw=JSON.stringify(role)
        if(!role.name.trim()||raw.length>150000||/(?:-----BEGIN [^\n]*PRIVATE KEY|\b(?:sk-|gh[pousr]_|github_pat_|sec_|AKIA)[\w-]{8,}|\bBearer\s+\S+|(?:api[_-]?key|password|secret|authorization|cookie|token|密码|密钥|令牌)\s*[:=：]\s*\S+|:\/\/[^/\s]+@)/i.test(raw))invalid()
        return {format:'workspace-role/1',role}
      }
      function RoleExchange({source,initial,close,review}) {
        const tr=roleText,[raw,setRaw]=React.useState(source||initial||''),[error,fail]=React.useState('')
        function load(){
          try {
            const doc=JSON.parse(raw)
            if(doc?.format!=='workspace-role/1'||raw.length>150000)throw Error(tr('不支持的角色格式','Unsupported format'))
            review(portableRole(doc.role).role,raw)
          }catch(e){fail(e instanceof SyntaxError?tr('请检查 JSON。','Check JSON.'):e.message)}
        }
        return h(RolePage,{title:source?tr('导出角色本体','Export base role'):tr('导入角色副本','Import a copy'),close,dirty:!source&&!!raw},
          roleNote(tr('仅交换本体和建议，不包含局部说明、偏好库或账号。请先审阅全部内容。','Only the base role and suggestions travel. Workspace notes, preferences and accounts stay here. Review all text first.')),
          h('label',{className:'dshws-next-field'},tr('角色 JSON','Role JSON'),h('textarea',{className:'dshws-textarea',name:'rolePackage',rows:12,maxLength:150000,value:raw,readOnly:!!source,onChange:e=>setRaw(e.target.value)})),
          roleNotice(error),source?roleButton(tr('复制已核对的 JSON','Copy reviewed JSON'),async()=>{
            try{await navigator.clipboard.writeText(raw);store.toast(tr('已复制','Copied'));close()}catch{fail(tr('请手动全选复制。','Select and copy the text manually.'))}
          }):roleButton(tr('检查并编辑副本','Review and edit copy'),load,!raw.trim(),true))
      }
      function RoleEditor({data,role,seed,draftId,close,saved}) {
        const tr=roleText, local=!!data.spaceId, labels=roleFields(), initial=role||seed||{}
        const [fields,set]=React.useState(()=>local?{prompt:role.overrides?.[data.spaceId]?.prompt||''}:
          Object.fromEntries(Object.keys(labels).filter(k=>k!=='supplement').map(k=>[k,roleValue(initial,k)])))
        const [dirty,touch]=React.useState(false),[saving,wait]=React.useState(false),[failure,fail]=React.useState(''),[preview,show]=React.useState('')
        const sending=React.useRef(false)
        const limits={name:100,prompt:32000,description:2000,avatar:128,expertise:2000,examples:8000,experience:8000,references:8000,skills:65536,flows:65536}
        const missing=!local&&(!fields.name.trim()||!fields.prompt.trim())
        function field(key,rows,required=false){
          return h('label',{className:'dshws-next-field',key},(local?labels.supplement:labels[key])+(required?' *':''),
            h(rows?'textarea':'input',{name:key,className:rows?'dshws-textarea':'dshws-input',rows,required,maxLength:limits[key]||4000,value:fields[key],
              onChange:e=>{const v=e.target.value;touch(true);show('');set(old=>({...old,[key]:v}))}}))
        }
        async function save(action){
          if(sending.current)return
          sending.current=true;wait(true);fail('')
          try {
            const split=s=>[...new Set(s.split(/[,，\n]/).map(x=>x.trim()).filter(Boolean))]
            const body=local?{action:'override',spaceId:data.spaceId,roleId:role.id,patch:fields.prompt.trim()?{prompt:fields.prompt}:{} }:
              {action,role:{...fields,...(role&&action!=='draft'?{id:role.id}:{}),skills:split(fields.skills),flows:split(fields.flows)},draftId}
            const r=await postJson('/roles',{...body,revision:data.revision})
            if(!r.ok)return fail(r.error)
            if(action==='draft')show(r.data);else saved(r.data)
          }finally{sending.current=false;wait(false)}
        }
        const title=local?role.name+' / '+roleSpaceName(data,data.spaceId):role?tr('编辑角色','Edit role'):tr('新建角色','New role')
        return h(RolePage,{title,close,dirty,locked:saving},rolePriority(),
          h('fieldset',{className:'dshws-next-stack',disabled:saving,onKeyDown:e=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'){e.preventDefault();if(!missing)void save(role?'edit':'create')}}},
            local?h(React.Fragment,null,h('details',null,h('summary',null,tr('查看共用说明','Show shared instructions')),h(RoleDetails,{role})),field('prompt',6),
              roleNote(tr('仅当前空间可见。清空后保存即可恢复继承。','Visible here only. Clear and save to remove the note.'))):
              h(React.Fragment,null,field('name',undefined,true),field('prompt',6,true),
                !role&&roleNote(tr('所有开启角色的空间均可选择，不会自动应用。','Available in all workspaces with roles enabled. Never applied automatically.')),
                h('details',null,h('summary',null,tr('职责、方法与风格','Responsibilities, method and style')),
                  h('div',{className:'dshws-next-grid'},...['description','expertise','avatar','behavior','method','outputStyle','examples'].map(k=>field(k,k==='avatar'?undefined:3)))),
                h('details',null,h('summary',null,tr('经验、参考索引与建议','Experience, references and suggestions')),
                  roleNote(tr('不保存聊天、原稿或凭据。技能和流程名称用逗号分隔，只作建议，不安装也不授权。','Exclude chats, manuscripts and secrets. Comma-separated suggestions do not install or grant access.')),
                  h('div',{className:'dshws-next-grid'},...['experience','references','skills','flows'].map(k=>field(k,3))))),
            roleNotice(failure),missing&&roleNote(tr('请填写名称和工作说明。','Enter a name and work instructions.')),
            h('div',{className:'dshws-next-actions'},roleButton(local||role?tr('保存修改','Save changes'):tr('创建角色','Create role'),()=>save(role?'edit':'create'),missing,true),
              !local&&!role&&roleButton(tr('保存草稿','Save draft'),()=>save('save-draft'),!fields.name.trim()),
              !local&&roleButton(tr('预览工作说明','Preview instructions'),()=>save('draft'),missing)),
            saving&&h('div',{role:'status'},tr('处理中…','Working…')),preview&&h('pre',null,
              store.state.lang==='en'&&preview.role?[preview.role.description,preview.role.prompt,...['expertise','behavior','method','outputStyle','examples','experience','references','skills','flows'].map(k=>{
                const value=roleValue(preview.role,k);return value&&labels[k]+': '+value
              })].filter(Boolean).join('\n'):preview.prompt)))
      }
      function RoleLibrary({local=false,onBack}) {
        const tr=roleText, {data,loading,error,refresh}=useRoleCatalog(local)
        const [view,open]=React.useState(null),[query,search]=React.useState(''),[saving,wait]=React.useState(false),[failure,fail]=React.useState('')
        const [stars,setStars]=React.useState(()=>{try{const ids=JSON.parse(window.localStorage.getItem('dshws:starred')||'[]');return Array.isArray(ids)?ids:[]}catch{return []}})
        const library=React.useRef(null),scroll=React.useRef(0),searchField=React.useRef(null),locked=loading||saving
        React.useLayoutEffect(()=>{
          if(view)return
          const root=library.current?.closest('.dshws-root')
          if(!root)return
          root.scrollTop=scroll.current
          return ()=>{scroll.current=root.scrollTop}
        },[!!view])
        const close=()=>{open(null);fail('')}
        function saved(){close();store.toast(tr('已保存','Saved'));store.set(s=>({roleRefresh:s.roleRefresh+1}))}
        function star(id){const next=stars.includes(id)?stars.filter(i=>i!==id):[id,...stars].slice(0,256);setStars(next);try{window.localStorage.setItem('dshws:starred',JSON.stringify(next))}catch{}}
        async function mutate(action,id){
          if(locked)return
          wait(true);fail('')
          try{
            const r=await postJson('/roles',{action,...(action==='delete-draft'?{draftId:id}:{roleId:id}),revision:data.revision})
            if(!r.ok)return fail(r.error)
            saved()
          }finally{wait(false)}
        }
        if(view?.editor)return h(RoleEditor,{...view.editor,close:()=>open(view.parent||null),saved})
        if(view?.exchange)return h(RoleExchange,{source:view.source,initial:view.initial,close,review:(seed,raw)=>open({editor:{data,seed},parent:{exchange:true,initial:raw}})})
        if(view?.panel)return h(RoleLibraryPanel,{page:view.panel,id:view.role?.id,close:()=>{close();void refresh()}})
        if(view?.confirm)return h(RolePage,{title:view.title,close,locked:saving},h('strong',null,view.name),roleNote(view.hint),roleNotice(failure),
          roleButton(saving?tr('处理中…','Working…'):view.title,()=>mutate(view.confirm,view.id),locked,true))
        if(view?.role){
          const r=view.role, spaces=data.spaces.filter(s=>s.enabled&&r.spaceIds.includes(s.id))
          return h(RolePage,{title:roleName(r),close},rolePriority(),
            h('div',{className:'dshws-next-actions'},!local&&roleButton(tr('编辑角色','Edit role'),()=>open({editor:{data,role:r},parent:view})),
              !local&&roleButton(tr('偏好与经验','Preferences & experience'),()=>open({panel:'preferences',role:r}))),
            !local&&spaces.length>0&&h('label',{className:'dshws-next-field'},tr('预览空间','Preview workspace'),
              h('select',{className:'dshws-select',value:view.spaceId,onChange:e=>open({...view,spaceId:e.target.value})},h('option',{value:''},tr('仅角色本体','Shared instructions only')),spaces.map(s=>h('option',{key:s.id,value:s.id},s.name+' · '+s.id)))),
            view.spaceId&&roleButton(tr('编辑本空间补充','Edit workspace notes'),()=>open({editor:{data:{...data,spaceId:view.spaceId},role:r},parent:view})),
            h(RolePreview,{key:view.spaceId,roleId:r.id,spaceId:view.spaceId}))
        }
        const rows=(data?.roles||[]).filter(r=>[r.name,r.description,r.expertise,r.id].join(' ').toLowerCase().includes(query.trim().replace(/^@/,'').toLowerCase()))
        rows.sort((a,b)=>Number(stars.includes(b.id))-Number(stars.includes(a.id)))
        return h('section',{ref:library,className:'dshws-role-page dshws-next dshws-roles dshws-role-stack',onKeyDown:e=>{
          if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='f'&&searchField.current){e.preventDefault();searchField.current.focus()}
          if(e.key==='Escape'&&!e.isComposing&&!e.defaultPrevented&&onBack){e.preventDefault();if(query)search('');else onBack()}
        }},h('div',{className:'dshws-next-head'},h('div',{className:'dshws-next-actions'},onBack&&roleButton(tr('返回大厅','Back to Workspace Hall'),onBack),
            h('h2',null,local?tr('空间补充说明','Workspace notes'):tr('个人角色库','Personal roles'))),
          h('div',{className:'dshws-next-actions'},roleButton(tr('刷新','Refresh'),()=>{fail('');void refresh()},locked),
            !local&&data&&roleButton(tr('导入角色','Import role'),()=>open({exchange:true}),locked),
            !local&&data&&roleButton(tr('新建角色','New role'),()=>open({editor:{data}}),locked,true))),
          roleNote(local?tr('只在这里补充工作说明。角色本体和偏好在大厅统一管理。','Add instructions here only. Manage roles and preferences in the hall.'):
            tr('新角色供所有开启角色的工作空间选择。新对话和分叉从无角色开始，主界面对话不使用角色。','New roles are available in every enabled workspace. New chats and forks start without a role. Main chats never use roles.')),
          locked&&h('div',{role:'status'},tr('处理中…','Working…')),roleNotice(error||failure),
          data&&!local&&h('details',null,h('summary',null,tr('从模板或草稿开始','Start from a template or draft')),
            h('div',{className:'dshws-next-actions'},(data.templates||[]).map(t=>{
              const sample={analyst:['Research analyst','Compare independent sources and distinguish observations from inferences.'],editor:['Editor','Improve the text while preserving the author’s meaning and voice.'],reviewer:['Reviewer','Check deliverables against acceptance criteria and report evidence.']}[t.id]
              const seed=store.state.lang==='en'&&sample?{name:sample[0],prompt:sample[1]}:{...t.role,prompt:t.role.method||t.role.behavior||t.role.description}
              return h('span',{key:t.id},roleButton(seed.name,()=>open({editor:{data,seed}}),locked))})),
            (data.drafts||[]).map(d=>h('div',{key:d.id,className:'dshws-next-row'},d.role.name,h('div',{className:'dshws-next-actions'},
              roleButton(tr('继续编辑','Resume'),()=>open({editor:{data,seed:d.role,draftId:d.id}}),locked),
              roleButton(tr('删除草稿','Delete draft'),()=>open({confirm:'delete-draft',title:tr('确认删除草稿','Delete draft'),name:d.role.name,id:d.id,hint:tr('此操作无法撤销。','This cannot be undone.')}),locked))))),
          data&&data.roles.length>0&&h('label',{className:'dshws-next-field'},tr('搜索名称、职责、标签或 ID','Search names, responsibilities, tags or IDs'),
            h('input',{ref:searchField,type:'search',className:'dshws-input',value:query,onChange:e=>search(e.target.value)})),
          data&&!rows.length&&roleNote(data.roles.length?tr('没有匹配的角色，请更换关键词。','No matches. Try another search.'):tr('暂无角色，请在大厅的角色库中新建。','No roles yet. Create one in the hall.')),
          !!rows.length&&h('div',{className:'dshws-next-section'},rows.map(r=>h('div',{className:'dshws-next-row',key:r.id},
            h('div',{className:'dshws-role-summary'},h('strong',null,roleName(r)),h('div',null,r.description||r.expertise||r.prompt.slice(0,120)),
              roleNote(local?(r.overrides?.[data.spaceId]?.prompt?tr('有本地补充','With local notes'):tr('继承本体','Shared instructions')):r.allSpaces?tr('所有已开启角色的空间','All enabled workspaces'):r.spaceIds.map(id=>roleSpaceName(data,id)).join(', ')||tr('仅大厅','Hall only'))),
            h('div',{className:'dshws-role-actions'},roleButton(tr('角色详情','Role details'),()=>open({role:r,spaceId:data.spaceId||''}),locked),
              roleButton(local?tr('编辑补充','Edit notes'):tr('编辑角色','Edit role'),()=>open({editor:{data,role:r}}),locked),
              !local&&roleButton(tr('偏好与经验','Preferences & experience'),()=>open({panel:'preferences',role:r}),locked),
              h('details',null,h('summary',null,tr('更多操作','More actions')),roleNote(r.id),h('div',{className:'dshws-next-actions'},
                roleButton(stars.includes(r.id)?tr('取消收藏','Unpin'):tr('收藏','Pin'),()=>star(r.id)),
                !local&&roleButton(tr('复制角色','Copy role'),()=>mutate('copy',r.id),locked),
                !local&&roleButton(tr('导出本体','Export base'),()=>{try{open({exchange:true,source:JSON.stringify(portableRole(r),null,2)})}catch(e){fail(e.message)}},locked),
                !local&&roleButton(tr('归档角色','Archive role'),()=>open({confirm:'archive',title:tr('确认归档','Confirm archive'),name:r.name,id:r.id,hint:tr('不再供选择或附加，已有对话的历史不变。','Withdraw from use without changing chat history.')}),locked))))))),
          !local&&!!data?.archivedRoles?.length&&h('details',null,h('summary',null,tr('已归档','Archived')+' ('+data.archivedRoles.length+')'),
            data.archivedRoles.map(r=>h('div',{key:r.id,className:'dshws-next-row'},roleName(r),roleButton(tr('恢复角色','Restore role'),()=>mutate('restore',r.id),locked)))),
          !local&&data&&h('details',null,h('summary',null,tr('可见范围与排序','Visibility and order')),h('div',{className:'dshws-next-actions'},
            roleButton(tr('调整可见范围','Edit visibility'),()=>open({panel:'assign'}),locked),roleButton(tr('角色顺序与团队模板','Role order and team templates'),()=>open({panel:'teams'}),locked))))
      }
      function RoleLibraryPanel({page,id,close}) {
        const st=useWsStore(), [entry,set]=React.useState(null),[attempt,retry]=React.useReducer(n=>n+1,0)
        const api=React.useCallback(async args=>{const r=await postJson('/roles',args);if(!r.ok)throw Error(r.error);return r.data},[])
        React.useEffect(()=>{let live=true;import(API+'/hall/roles.mjs').then(m=>{if(live)set({Panel:m.default})}).catch(e=>{if(live)set({error:e.message})});return ()=>{live=false}},[attempt])
        const navigate=(target,extra)=>{if(target==='team'||target==='home'||target==='details')goHall(target,extra);else close()}
        if(!entry?.Panel)return h('div',{className:'dshws-next-actions'},roleButton(roleText('返回','Back'),close),entry?.error?roleNotice(entry.error):h('div',{role:'status'},roleText('读取中…','Loading…')),entry?.error&&roleButton(roleText('重试','Retry'),()=>{set(null);retry()}))
        return h('div',{className:'dshws-role-page dshws-next'},h(PanelBoundary,{panelKey:page},h(entry.Panel,{React,h,lang:st.lang,api,page,editId:id,navigate,RoleEditor,RolePreview,portableRole,notify:(text,kind)=>store.toast(text,kind)})))
      }
      function shellError(err) {
        const tr=roleText, code=err?.code || String(err?.message || err?.error || err).match(/\[((?:MAIN|SPACE|HALL)_[A-Z_]+)\]/)?.[1]
        const messages={
          MAIN_START:tr('主端启动失败，请重试或使用官方入口。','The main app failed to start. Retry or use the official startup option.'),
          MAIN_HOST:tr('主端进程异常退出，请重新启动。','The main app host exited unexpectedly. Restart it.'),
          MAIN_RENDERER:tr('主端渲染进程异常，请重新打开主界面。','The main app renderer failed. Reopen the main app.'),
          MAIN_WEB_BOOT:tr('主端页面加载失败，请重新打开主界面。','The main app failed to load. Reopen it.'),
          MAIN_STOP:tr('主端退出未确认，请刷新运行状态。','The main app may still be running. Refresh its status.'),
          MAIN_ABORTED:tr('主端启动已中止，请刷新状态。','Main app startup was canceled. Refresh its status.'),
          SPACE_LIST:tr('未能核对空间状态，请刷新大厅列表。','Could not verify workspace status. Refresh the hall list.'),
          SPACE_LINK:tr('空间插件目录联接失败，请核对目录权限、占用和旧联接，勿删除项目目录。','Plugin junction failed. Check permissions, locks and old links. Do not delete the project.'),
          SPACE_BUSY:tr('空间正忙或状态未确认。没有重启，请空闲后重试。','Workspace busy or not verified. No restart was scheduled. Retry when idle.'),
          SPACE_TIMEOUT:tr('空间启动超时，请刷新状态并查看体检记录。','Workspace startup timed out. Refresh and check diagnostics.'),
          SPACE_EXIT:tr('空间进程在启动时退出，请查看体检记录或尝试安全模式。','The workspace exited during startup. Check diagnostics or try safe mode.'),
          SPACE_START:tr('空间启动失败，请查看空间详情与体检记录。','Workspace startup failed. Check workspace details and diagnostics.'),
          SPACE_ORIGIN:tr('空间地址与状态不匹配，请刷新大厅列表。','Workspace address and state differ. Refresh the hall list.'),
          SPACE_PAGE:tr('空间页面未载入，请核对状态后重新打开。','Workspace page failed to load. Check status before reopening.'),
          HALL_LOAD:tr('独立大厅未载入，请从托盘重试。','The independent hall failed to load. Retry from the tray.'),
        }
        return Object.hasOwn(messages,code)?`[${code}] ${messages[code]}`:tr('桌面操作未完成，请刷新状态或从托盘重新打开大厅。','Desktop request failed. Refresh the status or reopen the hall from the tray.')
      }
      async function shellAction(run) {
        try {
          const result=await run(window.dshHallShell)
          if (result?.ok===false) throw result
          if (store.state.mode==='main') void refreshSpaces(false)
          return result || {ok:true}
        } catch (err) {
          const error=shellError(err)
          store.toast(error,'error')
          return {ok:false,error}
        }
      }
      const entryKinds=['waiting','unread','failed','working']
      function entryLabel(kind){
        const tr=roleText
        return ({waiting:tr('等你处理','Needs input'),unread:tr('待查看','Unread'),failed:tr('失败未读','Failed'),working:tr('工作中','Working'),fault:tr('异常','Issues')})[kind]
      }
      function entryTotal(rows,kind){return rows.reduce((n,row)=>n+(row?.[kind]||0),0)}
      function EntryBadge(){
        const st=useWsStore()
        useEntryCounts()
        const rows=Object.values(st.entryCounts||{}), kinds=entryKinds.filter(k=>entryTotal(rows,k)>0)
        if(!kinds.length)return null
        const text=kinds.map(k=>entryLabel(k)+' '+entryTotal(rows,k)).join(' · ')
        return h('span',{className:'ws-entry-badge',title:text,'aria-label':text,role:'img'},
          kinds.map(k=>h('i',{key:k,'data-entry-light':k,'aria-hidden':true})))
      }
      function entryPrefs(){
        if(store.state.entryLayout)return store.state.entryLayout
        let value
        try{value=JSON.parse(window.localStorage.getItem('dshws.layout.v2'))}catch{}
        return {separate:value?.separate===true,collapsed:value?.collapsed===true,hideNav:value?.hideNav===true}
      }
      function setEntryPrefs(patch){
        const entryLayout={...entryPrefs(),...patch}
        store.set({entryLayout,focusSpaceId:null,entryReveal:false})
        try{window.localStorage.setItem('dshws.layout.v2',JSON.stringify(entryLayout))}catch{}
      }
      function LaunchBar({side=false,popup=false,select=false}) {
        const st=useWsStore(), tr=roleText, shell=window.dshHallShell
        const [main,setMain]=React.useState(null), [rows,setRows]=React.useState(null)
        const [busy,setBusy]=React.useState(''), [failure,fail]=React.useState('')
        const [confirm,ask]=React.useState('')
        const [pick,setPick]=React.useState('')
        useEntryCounts()
        const owner=st.spaceInfo?.spaceId || st.hallOwner
        React.useEffect(()=>{
          if (!shell || select) return
          let seq=0
          function sync() {
            const n=++seq
            Promise.resolve().then(()=>shell.main('status')).then(r=>{
              if (n===seq) setMain(r)
            }).catch(e=>{if(n===seq)setMain({error:e?.message || true})})
            if (popup && st.mode==='space') Promise.resolve().then(()=>shell.list()).then(s=>{
              if(n===seq && Array.isArray(s)) setRows(s)
            }).catch(e=>{if(n===seq)fail(shellError(e))})
          }
          sync()
          const off=shell.onChange?.(sync)
          window.addEventListener?.('focus',sync)
          return ()=>{seq++;off?.();window.removeEventListener?.('focus',sync)}
        },[shell,popup,select,st.mode])
        async function command(action) {
          if (busy) return
          ask('');fail('');setBusy(action)
          const r=await shellAction(s=>s.main(action))
          setBusy('')
          if (r?.ok===false) return fail(r.error)
          setMain(r);store.set({switcherOpen:false})
        }
        const state=shell?main?.state:st.mode==='main'&&!window.__DSH_INDEPENDENT_HALL__?'running':st.entryMainState||'unknown'
        const spaces=(rows || st.spaces).filter(s=>!s.archived && s.id!=='main')
        const canMain=!!shell || !window.__DSH_INDEPENDENT_HALL__ && (st.mode!=='space'||hasNativeTabsBridge())
        const active=owner || (popup && st.activeTabId!=='main'?st.activeTabId:null)
        const layout=entryPrefs(), home=!select&&!side, hidden=home && (layout.separate || layout.collapsed&&!st.focusSpaceId&&!st.entryReveal)
        const primary={id:'main',name:t('mainView'),state:state||'unknown'}
        const all=select?spaces:[primary,...spaces], query=select?st.entryQuery?.trim().toLowerCase():''
        const visible=hidden?[primary]:query?spaces.filter(sp=>[sp.name,sp.id,sp.primaryDir].join(' ').toLowerCase().includes(query)):all
        const faults=(st.entryQueue?.queue || []).filter(row=>row.kind==='fault')
        const affected=(issue,id)=>issue.targetId===id || issue.affected?.some(x=>x.id===id)
        function diagnose(id){goHall('events',{monitorSpaceId:id||null,monitorFocus:'overview'})}
        function details(id){goHall('details',{selectedDetailId:id})}
        async function choose(sp,action='open'){
          if(busy)return
          const id=sp.id
          setPick('');fail('')
          if(id==='main'){
            if(!canMain)return
            if(!shell || shell.kind==='main')return activateTab('main')
            return command('start')
          }
          if(action==='reload' && entryBusy(id))return fail(entryBusyMessage().error)
          if(action==='open' && sp.dirHealth?.ok===false && st.mode==='main'){
            if(popup){store.set({selectedDetailId:id,switcherOpen:false});return openHallView('details')}
            return details(id)
          }
          if(action==='open' && popup && id===active){
            store.set({switcherOpen:false})
            if(!(shell && st.hallOwner===id && st.mode!=='space'))return
          }
          setBusy(id)
          try{
            let r
            if(action==='open')r=await openSpaceTab(id)
            else if(st.mode==='space'){
              if(shell?.requestLifecycle)r=await shellAction(s=>s.requestLifecycle(id,action))
              else if(action==='reload' && id===owner)r=await triggerSpaceSelfReload()
              else return fail(tr('请在大厅核对后操作。','Review this action in Workspace Hall.'))
              if(!r?.error)store.set({switcherOpen:false})
            }else if(action==='reload')r=await reloadSpaceById(id)
            else r=await requestCloseTab(id,false,true)
            if(r?.error)fail(r.error)
          }finally{setBusy('')}
        }
        const count=(sp,k)=>st.entryCounts?.[sp.id]?.[k]||0
        const matches=k=>all.filter(sp=>count(sp,k)>0)
        function summarize(k){
          if(k==='fault'){
            const ids=all.filter(sp=>faults.some(issue=>affected(issue,sp.id)))
            return diagnose(ids.length===1?ids[0].id:null)
          }
          const options=matches(k)
          if(options.length===1)return choose(options[0])
          setPick(pick===k?'':k)
        }
        return h('section',{className:'dshws-next ws-entry'+(side?' ws-entry-quick':''),'aria-label':tr('切换工作空间','Switch workspace')},
          home && h('div',{className:'ws-entry-head'},
            h('div',{className:'ws-entry-summary'},[...entryKinds,'fault'].map(k=>{
              const total=k==='fault'?faults.length:entryTotal(all.map(sp=>st.entryCounts?.[sp.id]),k)
              const unknown=k==='fault'?!st.entryQueue:!st.entryCounts
              return h('button',{key:k,type:'button','data-entry-summary':k,disabled:!!busy||!total,'aria-expanded':matches(k).length>1?pick===k:undefined,onClick:()=>summarize(k)},
                total>0 && k!=='fault' && h('i',{'data-entry-light':k}),entryLabel(k)+' '+(unknown?'—':total))
            })),
            h('div',{className:'dshws-next-actions'},
              !layout.separate && h('button',{type:'button','data-entry-fold':true,'aria-expanded':!hidden,onClick:()=>setEntryPrefs({collapsed:!hidden})},hidden?tr('展开空间','Expand'):tr('收起空间','Collapse')),
              h('button',{type:'button','data-entry-layout':true,'aria-pressed':layout.separate,onClick:()=>setEntryPrefs({separate:!layout.separate})},layout.separate?tr('改为首页列表','Show on home'):tr('改为独立选择页','Use chooser')))),
          home && pick && h('div',{className:'ws-entry-pick',onKeyDown:e=>{if(e.key==='Escape')setPick('')}},
            h('strong',null,entryLabel(pick)),matches(pick).map((sp,i)=>h('button',{type:'button',key:sp.id,autoFocus:i===0,'data-entry-pick':sp.id,disabled:!!busy||sp.id==='main'&&!canMain,onClick:()=>choose(sp)},sp.name+(all.some(other=>other.name===sp.name&&other.id!==sp.id)?' ('+sp.id+')':'')+' '+count(sp,pick))),roleButton(t('cancel'),()=>setPick(''))),
          h('div',{className:side?'dshws-launch dshws-launch-side':'dshws-launch'},
            visible.map(sp=>h(EntryRow,{key:sp.id,sp,active,side,popup,select,busy,canMain,choose,details,diagnose,
              duplicate:all.some(other=>other.id!==sp.id&&other.name===sp.name),
              issues:faults.filter(issue=>affected(issue,sp.id)),counts:st.entryCounts?.[sp.id],metric:sp.id==='main'?st.entryMainMetric:st.spaceMetrics?.[sp.id]}))),
          st.entryLoadError && !side && h('div',{className:'dshws-next-error',role:'alert'},st.entryLoadError,roleButton(t('refresh'),()=>refreshSpaces(false))),
          !st.entryLoadError && !side && !st.entryLoaded && !spaces.length && h('p',{role:'status'},tr('正在读取空间…','Loading workspaces…')),
          !side && st.entryLoaded && !spaces.length && h('p',{className:'dshws-next-muted'},t('noSpaces')),
          query && spaces.length>0 && !visible.length && h('p',{role:'status'},tr('没有匹配的空间。','No matching workspaces.'),roleButton(tr('清空筛选','Clear filter'),()=>store.set({entryQuery:''}))),
          (failure || main?.error || main?.ok===false) && h('div',{role:'alert',className:'dshws-role-notice'},failure || shellError(main),
            roleButton(t('refresh'),()=>{fail('');return shell?command('status'):refreshMainData()},!!busy)),
          shell && home && state==='running' && h('div',{className:'dshws-role-actions',style:{marginBlock:8}},
            confirm ? h(React.Fragment,null,roleNote(tr('主端会立即退出，进行中的主端任务和借用连接可能中断。空间保持运行。','The main app will quit immediately. Its running tasks and shared connections may be interrupted. Workspaces will keep running.')),
              roleButton(tr('取消','Cancel'),()=>ask('')),roleButton(confirm==='stop'?tr('确认退出主界面','Confirm stop'):tr('确认重启主界面','Confirm restart'),()=>command(confirm),!!busy)) :
              h(React.Fragment,null,roleButton(tr('只退出主界面','Stop main app only'),()=>ask('stop'),!!busy),roleButton(tr('重启主界面','Restart main app'),()=>ask('restart'),!!busy))))
      }
      const entryHistory=[]
      let entryRoot=null
      function entryBack(){
        const prev=entryHistory.pop()
        if(!prev)return goHall('home')
        store.set({...prev,entryReturn:true,entryLifecycle:null,focusSpaceId:null})
      }
      function goHall(page,extra={}) {
        const s=store.state
        if(page==='home')entryHistory.length=0
        else if(page!==s.hallSubView){
          const {hallSubView,selectedDetailId,monitorSpaceId,monitorSelection,monitorFocus,entryQuery,roleQuery,roleEditId,teamTemplate}=s
          entryHistory.push({hallSubView,selectedDetailId,monitorSpaceId,monitorSelection,monitorFocus,entryQuery,roleQuery,roleEditId,teamTemplate,entryScroll:entryRoot?.scrollTop||0})
          if(entryHistory.length>32)entryHistory.shift()
        }
        store.set({hallSubView:page,entryReturn:false,entryReveal:false,entryLifecycle:null,focusSpaceId:null,roleEditId:'',...(page==='events'?{monitorSpaceId:null,monitorSelection:undefined,monitorFocus:''}:{}),...(page==='select'?{entryQuery:''}:{}),...(!page.startsWith('role-')?{roleQuery:''}:{}),...(!['team','teams'].includes(page)?{teamTemplate:null}:{}),...extra})
        if (page==='home'||page==='details'||page==='events') void refreshMainData()
      }
      function HallPanel({page,onChanged}) {
        const st=useWsStore(), tr=roleText
        const moduleName=page.startsWith('role-')?'roles':page
        const resourceCatalog=useRoleResources(moduleName==='roles')
        const [entry,loaded]=React.useState(null), [attempt,retry]=React.useReducer(n=>n+1,0)
        const api=React.useCallback(async args=>{
          const route=moduleName==='lab'?'/labs':moduleName==='roles'?'/roles':'/hall/'+moduleName
          const desktopLab=moduleName==='lab' && window.location?.protocol==='dsh-app:' && window.location.hostname==='app'
          const r=desktopLab ? await requestJson(route,{method:'POST',headers:{'content-type':'application/json','x-dsh-lab-view':'desktop'},body:JSON.stringify(args)}) :
            moduleName==='settings' && args===undefined ? await requestJson(route,{cache:'no-store'}) : await postJson(route,args)
          if (!r.ok) { const err=Error(r.error);err.data=r.data;err.status=r.status;throw err }
          return r.data
        },[moduleName])
        const notify=React.useCallback((text,kind)=>store.toast(text,kind),[])
        React.useEffect(()=>{
          let live=true
          import(API+'/hall/'+moduleName+'.mjs').then(m=>{
            if (typeof m.default!=='function') throw Error('Invalid panel')
            if (live) loaded({Panel:m.default})
          }).catch(e=>{if (live) loaded({error:moduleName==='settings'?tr('总设置面板未能加载。请核对大厅和插件版本，重新打开大厅后重试。','Settings could not load. Check that the hall and plugin versions match, then reopen the hall.'):e.message})})
          return ()=>{live=false}
        },[moduleName,attempt])
        return h('div',{className:'dshws-next dshws-next-stack'+(moduleName==='roles'?' dshws-role-page':'')},
          moduleName!=='capabilities' && (!['lab','roles'].includes(moduleName)||!entry?.Panel) && h('div',{className:'dshws-next-actions'},roleButton(tr('返回大厅','Back to Workspace Hall'),()=>goHall('home'))),
          !entry?h('div',{role:'status'},tr('正在加载…','Loading…')):entry.error?h('div',{role:'alert',className:'dshws-next-error'},entry.error,roleButton(tr('重试','Retry'),()=>{loaded(null);retry()})):
          h(PanelBoundary,{panelKey:page},h(entry.Panel,{React,h,api,lang:st.lang,notify,navigate:goHall,spaceId:'',page:page.slice(5),
            ...(moduleName==='lab'?{request:api,onBack:()=>goHall('home')}:{}),
            activeId:st.activeSessionId,onChanged,editId:st.roleEditId,catalog:st.catalog,RoleEditor,RolePreview,resourceCatalog,RoleResources,portableRole,GearIcon})))
      }
      function studioEnabled(info) {
        return info?.record?.experienceMode === 'studio' && !info.safeMode && info.studio?.active === true
      }
      function rolePickerEnabled(info) {
        return !!info?.spaceId && info.spaceId!=='main' && !info.safeMode && (info.instancePolicy || info.record?.instancePolicy)?.features?.roles === true
      }
      function StudioContent({local=false,onBack,section,spaceId}) {
        const st = useWsStore(), tr = roleText, sid = local ? st.activeSessionId : '', info = st.spaceInfo
        const [page,setPage] = React.useState(local ? '' : section)
        const [config,setConfig] = React.useState({})
        const [entry,setEntry] = React.useState(null)
        const [attempt,retry] = React.useState(0)
        const labels = {dashboard:tr('我的首页','Home'),roles:tr('个人角色库','Personal roles'),presets:tr('预设与工具箱','Presets'),
          flows:tr('流程与技能','Flows & skills'),knowledge:tr('上下文与知识','Knowledge'),teams:tr('分工与评审','Team review'),
          subscriptions:tr('设置订阅','Settings sync'),portable:tr('独立运行与迁移','Standalone workspaces & migration')}
        const disabled = local ? [...(info?.studio?.disabled || []), ...(!rolePickerEnabled(info)?['roles']:[])] : []
        const disabledKey = disabled.join(',')
        const keys = local ? ['dashboard','presets','flows','knowledge','roles'].filter(k=>!disabled.includes(k)) : [section]
        const allowed = !local || studioEnabled(info)
        const navigate = React.useCallback(key=>{
          if (!local && ['events','team','details','subscriptions','portable','teams','home'].includes(key)) return goHall(key)
          if (keys.includes(key)) setPage(key)
          else store.toast(tr('模块已停用，可在空间详情重新启用。','Module disabled. Enable it in Workspace details.'),'error')
        },[local,disabledKey,section])
        const notify = React.useCallback((text,kind)=>store.toast(text,kind),[])
        React.useEffect(()=>{
          if (!allowed || !local) return
          if (!keys.includes('dashboard')) { setConfig({});setPage(p=>keys.includes(p)?p:keys[0]);return }
          let alive = true
          postJson('/studio/dashboard',{action:'layout'}).then(r=>{
            if (!alive) return
            const layout = r.data?.config || {}
            setConfig(layout)
            setPage(p=>keys.includes(p)?p:(keys.includes(layout.home) ? layout.home : 'dashboard'))
          })
          return ()=>{alive=false}
        },[local,allowed,disabledKey])
        const api = React.useCallback(async args=>{
          if (!allowed || !keys.includes(page) || page === 'roles') throw Error(tr('空间增强未启用','Studio is disabled'))
          const r = await postJson('/studio/'+page,local ? {sessionId:sid,...args} : args)
          if (!r.ok) { const e = new Error(r.error); e.data = r.data; throw e }
          if (page === 'dashboard' && ['save','undo'].includes(args.action) && r.data.config) setConfig(r.data.config)
          return r.data
        },[page,allowed,local,sid,disabledKey])
        React.useEffect(()=>{
          if (!allowed || !page || page === 'roles' || !keys.includes(page)) return
          let alive = true
          import(API+'/studio/'+page+'.mjs').then(m=>{
            if (typeof m.default !== 'function') throw Error('Invalid panel')
            if (alive) setEntry({page,Panel:m.default})
          }).catch(e=>{if (alive) setEntry({page,error:String(e.message || e)})})
          return ()=>{alive=false}
        },[page,allowed,attempt,disabledKey])
        const root = React.useRef(null)
        React.useEffect(()=>{
          if (!allowed || !local || !config.shortcuts || typeof window === 'undefined') return
          const hotkey = e=>{
            if (!root.current?.getClientRects().length || root.current.querySelector('[data-role-detail]') || e.defaultPrevented || e.repeat || e.isComposing || e.ctrlKey || e.metaKey || !e.altKey || !e.shiftKey ||
              e.target?.closest?.('input,textarea,select,[contenteditable=true],[role=textbox],dialog') || document.querySelector('dialog[open]')) return
            const key = keys.find(k=>config.shortcuts[k] === 'Alt+Shift+'+e.code?.replace(/^Digit/,''))
            if (key) {e.preventDefault();navigate(key)}
          }
          window.addEventListener('keydown',hotkey)
          return ()=>window.removeEventListener('keydown',hotkey)
        },[allowed,local,config.shortcuts,navigate])
        if (!allowed) return h('div',{role:'status'},tr('空间增强未启用。请在空间详情切换并重载。','Studio is off. Enable it in workspace details and reload.'))
        const primary = local && keys.includes('dashboard') && Array.isArray(config.sidebar) ? [...new Set(['dashboard',...config.sidebar.filter(k=>keys.includes(k))])] : keys
        const more = keys.filter(k=>!primary.includes(k))
        const item = k=>h('button',{type:'button',key:k,'data-studio':k,'aria-current':page===k?'page':undefined,title:config.shortcuts?.[k],onClick:()=>navigate(k)},labels[k])
        return h('section',{className:'wsx wsx-stack dshws-next dshws-next-studio',ref:root,style:{'--wsx-accent':config.color}},
          h('div',{className:'wsx-row'},onBack && roleButton(section==='teams'?tr('返回团队看板','Back to team board'):tr('返回空间详情','Back to details'),onBack),
            local && page !== 'dashboard' && h('span',{className:'wsx-brand'},config.icon || [...(config.name || info.spaceName || '◫')][0]),
            local && h('h2',null,page !== 'dashboard' ? config.name || info.spaceName : tr('首页与增强','Home & tools')),
            local && page !== 'dashboard' && h('span',{className:'wsx-note'},info.spaceId)),
          local && h('nav',{className:'wsx-row wsx-nav','aria-label':tr('空间增强','Studio')},primary.map(item),
            more.length>0 && h('details',null,h('summary',null,tr('更多','More')+(more.includes(page)?' · '+labels[page]:'')),more.map(item))),
          page === 'roles' ? h(RoleLibrary,{local}) : entry?.page !== page ? h('div',{role:'status'},tr('正在加载…','Loading…')) : entry.error ?
            h('div',{role:'alert',className:'wsx-error'},entry.error,' ',h('button',{type:'button',onClick:()=>{setEntry(null);retry(n=>n+1)}},tr('重试','Retry'))) :
            h(PanelBoundary,{key:page,panelKey:page},h(entry.Panel,{React,h,api,sessionId:sid,spaceId:local?info.spaceId:spaceId || '',lang:st.lang,notify,navigate,teamTemplate:page==='teams'?st.teamTemplate || null:null})))
      }
      function entryTitles(){
        const tr=roleText
        return {home:tr('工作空间大厅','Workspace Hall'),create:t('cardCreate'),select:tr('进入工作空间','Open workspace'),
          details:tr('空间管理','Manage workspaces'),'create-template':tr('创建工作空间模板','Create Workspace Template'),
          events:tr('监测中心','Monitoring Center'),doctor:tr('空间体检医生','Workspace Diagnostics'),
          roles:tr('个人角色库','Personal roles'),team:tr('跨空间团队看板','Cross-workspace team board'),
          settings:tr('工作空间总设置','Workspace plugin settings'),resources:tr('资源管理中心','Resource Center'),
          lab:tr('实验室','Labs'),updates:tr('检查更新','Check for updates'),teams:tr('分工与评审','Team review'),
          subscriptions:tr('设置订阅','Settings sync'),portable:tr('独立运行与迁移','Standalone workspaces & migration')}
      }
      function EntryNavigation({page,children}){
        const titles=entryTitles(), tr=roleText, collapsed=entryPrefs().hideNav
        return h('div',{className:'ws-entry-management'},
          h('div',{className:'dshws-next ws-entry-location'},
            h('button',{type:'button','aria-expanded':!collapsed,'aria-controls':'ws-entry-nav',onClick:()=>setEntryPrefs({hideNav:!collapsed})},collapsed?tr('显示导航','Show navigation'):tr('收起导航','Hide navigation')),
            h('button',{type:'button','data-entry-back':true,onClick:entryBack},tr('上一步','Go back')),
            h('button',{type:'button',onClick:()=>goHall('home')},titles.home),
            h('span',{'aria-hidden':true},'/'),h('strong',{'aria-current':'page'},titles[page]||titles.roles)),
          h('div',{className:'ws-entry-layout'},
            h('nav',{id:'ws-entry-nav',className:'dshws-next ws-entry-nav',hidden:collapsed,'aria-label':tr('管理导航','Management')},
              ['create','select','details','create-template','events','doctor','roles','team','settings','resources','lab','updates'].filter(key=>key!=='lab'||!store.state.labChild).map(key=>h('button',{
                key,type:'button','aria-current':key===page?'page':undefined,onClick:()=>{if(page!==key)goHall(key)}},titles[key]))),
            h('div',{className:'ws-entry-body'},children)))
      }
      function WorkspaceHallMain() {
        const st=useWsStore(), tr=roleText, page=st.hallSubView, layout=entryPrefs()
        const homeScroll=React.useRef(0), lastPage=React.useRef(page), root=React.useRef(null), resourcesCard=React.useRef(null), labCard=React.useRef(null)
        const attrs={className:'dshws-root',ref:root,tabIndex:-1,onScroll:e=>{if(page==='home')homeScroll.current=e.currentTarget.scrollTop}}
        React.useLayoutEffect(()=>{
          const content=root.current
          if (!content)return
          entryRoot=content
          if(lastPage.current!==page){
            content.scrollTop=st.entryReturn?st.entryScroll||0:page==='home'?homeScroll.current:0
            const focusTarget=page==='home' && (lastPage.current==='resources'?resourcesCard.current:lastPage.current==='lab'?labCard.current:null) || content
            focusTarget.focus?.({preventScroll:true})
          }
          lastPage.current=page
          return ()=>{if(entryRoot===content)entryRoot=null}
        },[page])
        React.useLayoutEffect(()=>{
          if(!st.focusSpaceId || page!=='home' || !st.spaces.some(sp=>sp.id===st.focusSpaceId))return
          if(layout.separate){goHall('select',{entryQuery:'',focusSpaceId:st.focusSpaceId});return}
        },[page,st.focusSpaceId,layout.separate,st.spaces])
        React.useLayoutEffect(()=>{
          if(!st.focusSpaceId || !['home','select'].includes(page))return
          const match=Array.from(root.current?.querySelectorAll?.('[data-launch-id]')||[]).find(node=>node.dataset.launchId===st.focusSpaceId)
          if(!match)return
          match.focus({preventScroll:true});match.scrollIntoView?.({block:'nearest'})
          store.set({focusSpaceId:null,entryReveal:page==='home' && layout.collapsed})
        },[page,st.focusSpaceId,st.spaces])
        React.useEffect(function () {
          void refreshMainData()
          const shell=window.dshHallShell
          const refresh=()=>void refreshSpaces(false)
          window.addEventListener?.('focus',refresh)
          const off=shell?.onChange?.(refresh)
          return ()=>{window.removeEventListener?.('focus',refresh);off?.()}
        }, [])
        React.useEffect(()=>{
          if(!['home','select'].includes(page))return
          let alive=true, reading=false
          async function tick(initial=false){
            if(reading || (typeof document!=='undefined' && document.visibilityState==='hidden'))return
            reading=true
            if(!initial){void refreshSpaceMetrics();void refreshSpaces(true)}
            const [q,m]=await Promise.all([requestJson('/monitor-queue?summary=1',{cache:'no-store'}),requestJson('/runtime-monitor?id=main',{cache:'no-store'})])
            reading=false
            if(!alive)return
            const patch={}
            if(q.ok && Array.isArray(q.data.queue))patch.entryQueue={queue:q.data.queue,counts:q.data.counts}
            if(m.ok && Array.isArray(m.data.points)){
              const point=m.data.points.at(-1)
              patch.entryMainMetric=m.data.stale||!point?null:{memoryMB:point.rss,cpuPercent:point.cpuPct}
              patch.entryMainState=m.data.instances?.find(sp=>sp.id==='main')?.state
            }
            if(Object.keys(patch).length)store.set(patch)
          }
          void tick(true)
          const timer=typeof setInterval==='function' && setInterval(()=>void tick(),10000)
          return ()=>{alive=false;if(timer)clearInterval(timer)}
        },[page])
        function doImportTemplate() {
          void store.prompt({owner:'hall',title:tr('导入工作空间模板 JSON','Import workspace template JSON'),
            description:tr('粘贴从其他空间导出的脱敏模板 JSON，导入后即可在创建工作空间时选用。','Paste a sanitized template exported from another workspace to use it when creating a workspace.'),
            placeholder:'{"schema":"dsh-workspaces/template@v2", ...}',multiline:true,confirmText:tr('导入模板','Import template')}).then(raw=>{
            if(!raw?.trim())return
            let template
            try{template=JSON.parse(raw)}catch{return store.toast(tr('JSON 格式无效','Invalid JSON'),'error')}
            void postJson('/spaces/import-template',{template,createOpts:null}).then(r=>{
              store.toast(r.ok?tr('模板已导入并保存','Template imported and saved'):r.error||tr('导入失败','Import failed'),r.ok?'info':'error')
              void refreshMainData()
            })
          })
        }
        const backHome=()=>goHall('home')
        const managed=(content,prompt=false)=>h('div',attrs,h(EntryNavigation,{page},content),prompt&&h(PromptModal,{owner:'hall'}))
        const wrap=content=>h('div',{className:'dshws-hall'},content)
        if(['teams','subscriptions','portable'].includes(page)){
          return managed(wrap(h(StudioContent,{key:page,section:page,spaceId:page==='teams'?'':st.selectedDetailId,onBack:entryBack})))
        }
        if(page==='resources'){
          return managed(h('div',{className:'dshws-hall'},
            h('div',{className:'ws-entry-head'},h('button',{type:'button',className:'dshws-btn dshws-btn-sm',onClick:backHome},t('backHall')),languageButton(st.lang)),
            h(ResourceCenterPanel,{request:panelRequest,spaceId:'',spaces:st.spaces||[],onChanged:()=>void refreshMainData()}),
            typeof ConfigSyncPanel==='function'&&h('div',{className:'dshws-panel',style:{marginTop:14}},h(ConfigSyncPanel,{request:panelRequest,spaceId:'',spaces:st.spaces||[]})),
            h('div',{className:'dshws-panel',style:{marginTop:16}},h(MigrationPanel,{request:panelRequest}))),true)
        }
        if(page==='roles'||page==='studio'||page.startsWith('role-'))return managed(wrap(h(RoleLibrary,{onBack:backHome})))
        if(['doctor','updates','settings','lab'].includes(page))return managed(wrap(h(HallPanel,{key:page,page})))
        const views={create:CreateWorkspaceView,'create-template':CreateWorkspaceView,select:SelectWorkspaceView,details:DetailsWorkspaceView,events:EventsCenterView,team:TeamBoardView}
        if(Object.hasOwn(views,page))return managed(h(views[page],{key:page,templateMode:page==='create-template',onBack:backHome}),true)
        const spaces=st.spaces.filter(s=>!s.archived)
        const online=spaces.filter(s=>['running','keepalive'].includes(s.runtime?.state)).length
        const templates=st.catalog?.templates?.length||0, titles=entryTitles(), pending=st.entryQueue?.counts?.total??st.events?.length
        function card(key,desc,path,props={},badge){
          return h('button',{type:'button',className:'dshws-card',onClick:()=>goHall(key),...props},
            h('span',{className:'dshws-card-icon','aria-hidden':true},path?h('svg',{width:22,height:22,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.8,strokeLinecap:'round',strokeLinejoin:'round'},h('path',{d:path})):h(GearIcon,{size:22})),
            h('span',{className:'dshws-card-body'},h('span',{className:'dshws-card-title'},titles[key],badge!=null&&h('span',{className:'dshws-badge'},badge)),h('span',{className:'dshws-card-desc'},desc)))
        }
        return h('div',attrs,h(PromptModal,{owner:'hall'}),
          h('div',{className:'dshws-hall ws-entry-home'},
            h('div',{className:'dshws-topbar'},
              h('div',{className:'dshws-stat-strip'},h('span',{className:'dshws-whale','aria-hidden':true},h(WhaleLogoSvg)),
                h('h1',{className:'dshws-hero-title'},window.__DSH_INDEPENDENT_HALL__?tr('独立大厅','Standalone Workspace Hall'):t('workspaces')),
                h('span',null,tr('运行中 ','Running: ')+online+' / '+spaces.length)),
              h('div',{className:'dshws-stat-strip'},roleButton(titles.updates,()=>goHall('updates')),roleButton(t('importTpl'),doImportTemplate),languageButton(st.lang))),
            st.entryLifecycle&&h(EntryReview,{request:st.entryLifecycle}),
            h(LaunchBar),
            h('div',{className:'dshws-cards'},
              layout.separate&&card('select',tr('查找、进入或停止工作空间。','Find, open or stop a workspace.'),'M3 5h18v14H3zM8 12h8m-3-3 3 3-3 3',{'data-entry-chooser':true},spaces.length),
              card('create',tr('快速创建、详细定制、使用模板或复制已有空间。','Start quickly, customize, use a template or copy a workspace.'),'M5 12h14M12 5v14'),
              card('details',tr('修改配置，管理归档空间，或恢复目录与配置快照。','Edit settings, manage archived workspaces or restore folders and snapshots.'),'M3 5h18v14H3zM9 5v14M13 9h4m-4 5h4'),
              card('create-template',tr('保存一套可复用的配置，无需先创建空间。','Save reusable settings without creating a workspace.'),'M4 4h12v12H4zM8 20h12V8',{},templates),
              card('events',tr('检查故障，处理审批和冲突，查看运行趋势与操作历史。','Inspect incidents, review approvals and conflicts, and check trends and history.'),'M2 12h5l3-8 4 16 3-8h5',{},pending==null?null:pending+tr(' 条待处理',' pending')),
              card('doctor',tr('核对检查范围，追踪故障和恢复记录，导出脱敏报告。','Review coverage, trace recovery and export sanitized reports.'),'M12 3a9 9 0 1 1 0 18 9 9 0 1 1 0-18M8 12h8m-4-4v8',{},(st.doctorReports?.length||0)+tr(' 份报告',' reports')),
              card('roles',tr('创建和管理个人角色，分配给工作空间对话。','Create and manage roles for workspace conversations.'),'M15 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0M5 20v-2a7 5 0 0 1 14 0v2',{'data-hall-role':'manage'}),
              card('team',tr('查看跨空间委托、共享任务、分工与评审。','Review delegations, shared tasks and team assignments.'),'M9 4H3v6h6zM21 4h-6v6h6zM6 10v4h12v-4m-6 4v6'),
              card('settings',tr('选择启动入口，检查桌面补丁状态。','Choose the startup view and check the desktop patch.'),null,{'data-hall-settings':true}),
              card('resources',tr('查找插件、MCP 和技能，管理公共池、实例接入和更新。','Find plugins, MCP servers and skills. Manage the public pool, instance attachments and updates.'),'M12 3 2 8l10 5 10-5-10-5ZM2 12l10 5 10-5M2 16l10 5 10-5',{ref:resourcesCard,'data-hall-resources':true}),
              !st.labChild&&card('lab',tr('从空白工程开始，或用桌面副本测试改动、运行任务。','Build from scratch or test changes and run tasks in a desktop copy.'),'M9 3h6M10 3v7L4 19a1.4 1.4 0 0 0 1.2 2h13.6A1.4 1.4 0 0 0 20 19l-6-9V3M8 14h8',{ref:labCard,'data-hall-lab':true}))))
      }
      function ContextEditorPanel(props) {
        var _tab = React.useState(props.initialSessionId ? 'session' : 'space')
        var tab = _tab[0], setTab = _tab[1]
        var _sid = React.useState(props.initialSessionId || '')
        var sid = _sid[0], setSid = _sid[1]
        var _preview = React.useState(null)
        var preview = _preview[0], setPreview = _preview[1]
        var _spacePrompt = React.useState('')
        var spacePrompt = _spacePrompt[0], setSpacePrompt = _spacePrompt[1]
        var _expanded = React.useState({}) // sourceId -> boolean (全文展开)
        var expanded = _expanded[0], setExpanded = _expanded[1]
        var _collapsedCat = React.useState({ tools: true }) // 默认折叠工具明细保持清爽
        var collapsedCat = _collapsedCat[0], setCollapsedCat = _collapsedCat[1]
        var _editingId = React.useState(null) // 当前内联编辑中的 sourceId
        var editingId = _editingId[0], setEditingId = _editingId[1]
        var _editingText = React.useState('')
        var editingText = _editingText[0], setEditingText = _editingText[1]
        var _addingCustom = React.useState(false)
        var addingCustom = _addingCustom[0], setAddingCustom = _addingCustom[1]
        var _newTitle = React.useState('')
        var newTitle = _newTitle[0], setNewTitle = _newTitle[1]
        var _newText = React.useState('')
        var newText = _newText[0], setNewText = _newText[1]
        var _policySessions = React.useState(function () { return Array.isArray(props.sessions) ? props.sessions : [] })
        var policySessions = _policySessions[0], setPolicySessions = _policySessions[1]

        var revision = React.useRef(0)
        var pendingSave = React.useRef(false)
        var missingSession = tab === 'session' && !sid.trim()
        var readOnly = Boolean(preview && preview.readOnly === true)
        React.useEffect(function () {
          if (Array.isArray(props.sessions)) {
            setPolicySessions(props.sessions)
            return undefined
          }
          if (store.state.mode === 'space') return undefined
          var alive = true
          void panelRequest('/instance-policy').then(function (res) {
            if (alive && res && res.ok && Array.isArray(res.sessions)) setPolicySessions(res.sessions)
          })
          return function () { alive = false }
        }, [props.sessions, store.state.mode])
        function loadPreview(targetSid) {
          var seq = ++revision.current
          var q = targetSid ? ('?sessionId=' + encodeURIComponent(targetSid)) : ''
          return requestJson('/context/preview' + q).then(function (r) {
            if (revision.current !== seq) return
            if (r.ok && r.data) {
              setPreview(r.data)
              setSpacePrompt((r.data.spaceContext && r.data.spaceContext.spacePrompt) || '')
              if (r.data.readOnly === true) {
                setEditingId(null)
                setAddingCustom(false)
              }
            } else store.toast(r.error, 'error')
          })
        }

        React.useEffect(function () {
          setPreview(null)
          setEditingId(null)
          setAddingCustom(false)
          setNewTitle(''); setNewText('')
          void loadPreview(tab === 'session' ? sid : '')
          return function () { revision.current++ }
        }, [tab, sid])

        async function saveContext(body, message, reset) {
          if (readOnly || missingSession || !preview || pendingSave.current) return
          var seq = revision.current
          var route = reset ? 'reset' : tab
          pendingSave.current = true
          try {
            var result = await postJson('/context/' + route, tab === 'session' ? Object.assign({}, body, { sessionId: sid }) : body)
            if (!result.ok) return store.toast(result.error, 'error')
            if (revision.current !== seq) return
            setEditingId(null)
            if (body.customBlocks || body.mandatoryBlocks) {
              setNewTitle(''); setNewText(''); setAddingCustom(false)
            }
            store.toast(message || t('saved'))
            await loadPreview(tab === 'session' ? sid : '')
          } finally { pendingSave.current = false }
        }

        function saveOverride(sourceId, nextOv) {
          if (readOnly || !preview || missingSession) return
          var context = tab === 'session' ? preview.sessionContext : preview.spaceContext
          var overrides = Object.assign({}, context && context.sourceOverrides)
          if (nextOv === null) delete overrides[sourceId]
          else overrides[sourceId] = nextOv
          void saveContext({ sourceOverrides: overrides })
        }

        function addCustomBlock() {
          if (readOnly || !newText.trim() || !preview || missingSession) return
          var item = { id: 'blk-' + Date.now(), title: newTitle.trim() || roleText('自定义注入块', 'Custom context block'), text: newText, enabled: true, order: 10 }
          if (tab === 'session' && sid) {
            var arr = ((preview.sessionContext && preview.sessionContext.customBlocks) || []).concat([item])
            void saveContext({ customBlocks: arr })
          } else {
            var spArr = ((preview.spaceContext && preview.spaceContext.mandatoryBlocks) || []).concat([item])
            void saveContext({ mandatoryBlocks: spArr })
          }
        }

        function deleteCustomBlock(blockSourceId, layer) {
          if (readOnly || !preview || missingSession || layer !== tab) return
          var rawId = blockSourceId.replace(/^(space-block:|session-block:)/, '')
          if (layer === 'session' && sid) {
            var arr = ((preview.sessionContext && preview.sessionContext.customBlocks) || []).filter(function (b) { return b.id !== rawId })
            void saveContext({ customBlocks: arr }, roleText('已删除自定义块', 'Custom block deleted.'))
          } else {
            var spArr = ((preview.spaceContext && preview.spaceContext.mandatoryBlocks) || []).filter(function (b) { return b.id !== rawId })
            void saveContext({ mandatoryBlocks: spArr }, roleText('已删除空间必注块', 'Required workspace block deleted.'))
          }
        }

        function resetLayerOverrides() {
          if (readOnly || missingSession || !preview) return
          if (!window.confirm(tab === 'session' ? roleText('确定撤销当前对话的全部上下文覆写与自定义块？', 'Remove all context overrides and custom blocks for this session?') : roleText('确定撤销本空间必注层的全部覆写与自定义块？', 'Remove all overrides and custom blocks from the required context for this workspace?'))) return
          void saveContext({ scope: tab }, roleText('已恢复默认上下文', 'Default context restored.'), true)
        }

        // Localize generated headings only. Keep user titles, file names and the actual prompt text intact.
        function contextBlockTitle(blk) {
          var id = blk.sourceId || ''
          var title = blk.title || ''
          if (blk.editableKind === 'custom-space' || blk.editableKind === 'custom-session') return blk.title
          var generated = {
            'workspace:identity': 'Workspace identity (always included)',
            'workspace:space-prompt': 'Workspace system instructions',
            'workspace:session-prompt': 'Session system instructions',
            'workspace:role': 'Session role (added to requests only, not saved in history)',
            'workspace:directories': 'Workspace folders (primary and additional)',
            'instructions:primary-agents-md': 'Core instructions (AGENTS.md)',
          }
          if (Object.prototype.hasOwnProperty.call(generated, id)) return roleText(blk.title, generated[id])
          if (id === 'ledger:active') {
            var detail = title.match(/\(V([^·]+) · (\d+) 行\)$/)
            return roleText(blk.title, 'Active project ledger' + (detail ? ' (V' + detail[1] + ' · ' + detail[2] + (detail[2] === '1' ? ' line)' : ' lines)') : ''))
          }
          if (id.startsWith('section:')) return roleText(blk.title, 'System section · ' + id.slice(8))
          if (id.startsWith('context:')) return roleText(blk.title, 'Runtime context · ' + id.slice(8))
          if (id.startsWith('agents-md:')) return roleText(blk.title, title.replace(/^主目录 /, 'Primary folder · ').replace(/^附加目录 /, 'Additional folder · '))
          return blk.title
        }

        function renderBlockItem(blk) {
          var isEditing = editingId === blk.sourceId && !readOnly
          var isExp = Boolean(expanded[blk.sourceId])
          var textBody = blk.effectiveText || ''
          var lines = textBody ? textBody.split(/\r?\n/) : []
          var isLong = lines.length > 5 || textBody.length > 320
          var shownText = (!isLong || isExp) ? textBody : (lines.slice(0, 5).join('\n').slice(0, 320) + '\n...')
          var isCustom = blk.editableKind === 'custom-space' || blk.editableKind === 'custom-session'

          return h('div', {
            key: blk.sourceId,
            style: {
              border: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1))',
              borderRadius: 8,
              padding: '9px 11px',
              background: 'var(--dsw-alias-bg-base,#111318)',
              opacity: blk.enabled ? 1 : 0.56,
            },
          },
            h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 6 } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                h('strong', { style: { fontSize: 12.5 } }, contextBlockTitle(blk)),
                h('span', { className: 'dshws-badge', style: { fontSize: 11 } }, blk.layer === 'session' ? roleText('单对话', 'Session') : (blk.layer === 'runtime' ? roleText('内核/插件', 'Core/plugin') : roleText('空间必注', 'Required by workspace'))),
                !readOnly && Number.isFinite(blk.estimatedTokens) && h('span', { className: 'dshws-badge', style: { fontSize: 11 } }, '~' + blk.estimatedTokens + ' tok'),
                blk.overridden && h('span', { className: 'dshws-badge', style: { fontSize: 11, borderColor: '#3b82f6', color: '#60a5fa' } }, blk.overriddenBy === 'session' ? roleText('本对话已覆写', 'Session override') : roleText('空间已覆写', 'Workspace override')),
                !blk.enabled && h('span', { className: 'dshws-badge', style: { fontSize: 11, borderColor: '#ef4444', color: '#ef4444' } }, roleText('已禁用', 'Disabled'))
              ),
              h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm',
                  disabled: readOnly,
                  onClick: function () { saveOverride(blk.sourceId, { disabled: blk.enabled, overrideText: blk.overridden ? blk.effectiveText : null }) },
                }, blk.enabled ? roleText('禁用', 'Disable') : roleText('启用', 'Enable')),
                !isEditing && h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm',
                  disabled: readOnly,
                  onClick: function () {
                    if (readOnly) return
                    setEditingId(blk.sourceId)
                    setEditingText(blk.effectiveText || blk.originalText || '')
                  },
                }, roleText('编辑/覆写', 'Edit / override')),
                blk.overridden && h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm',
                  disabled: readOnly,
                  onClick: function () { saveOverride(blk.sourceId, null) },
                }, roleText('恢复原文', 'Restore original')),
                isCustom && blk.layer === tab && h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                  disabled: readOnly,
                  onClick: function () { deleteCustomBlock(blk.sourceId, blk.layer) },
                }, roleText('删除', 'Delete'))
              )
            ),
            blk.originPath && h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary,#6b7280)', marginBottom: 6, wordBreak: 'break-all' } }, roleText('来源文件：', 'Source file: ') + blk.originPath),
            isEditing
              ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, marginTop: 6 } },
                  h('textarea', {
                    className: 'dshws-textarea',
                    style: { minHeight: 160 },
                    value: editingText,
                    onChange: function (e) { setEditingText(e.target.value) },
                  }),
                  h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                    h('span', null, roleText('仅内存覆写，绝不改动磁盘原文件 · ', 'In-memory override only. The original file stays unchanged. · ') + editingText.length + roleText(' 字符', editingText.length === 1 ? ' character' : ' characters')),
                    h('div', { style: { display: 'flex', gap: 6 } },
                      h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { setEditingId(null) } }, roleText('取消', 'Cancel')),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                        onClick: function () {
                          if (blk.sourceId === 'workspace:space-prompt' && tab === 'space') {
                            void saveContext({ spacePrompt: editingText })
                          } else {
                            saveOverride(blk.sourceId, { disabled: false, overrideText: editingText })
                          }
                        },
                      }, roleText('保存（下一轮生效）', 'Save for next turn'))
                    )
                  )
                )
              : h('div', null,
                  h('pre', { className: 'dshws-ctx-pre' }, shownText || roleText('(空 / 已禁用)', '(Empty / disabled)')),
                  isLong && h('button', {
                    type: 'button',
                    className: 'dshws-ctx-more',
                    onClick: function () {
                      var next = Object.assign({}, expanded)
                      next[blk.sourceId] = !isExp
                      setExpanded(next)
                    },
                  }, isExp ? roleText('收起内容 ▲', 'Show less ▲') : (roleText('展开全文（共 ', 'Show all (') + lines.length + roleText(' 行 / ', lines.length === 1 ? ' line / ' : ' lines / ') + textBody.length + roleText(' 字）▼', textBody.length === 1 ? ' character) ▼' : ' characters) ▼')))
                )
          )
        }

        var budgetLabels = { system: 'System prompt', tools: 'Tool definitions', rules: 'Rules and folders', ledger: 'Ledger memory', session: 'Custom session blocks' }
        var segments = ((preview && preview.budgetSegments) || []).map(function (seg) {
          return Object.assign({}, seg, { label: roleText(seg.label, budgetLabels[seg.id] || seg.label) })
        })
        var grandTotal = (preview && preview.grandTotalTokens) || 0
        var blocks = (!missingSession && preview && preview.blocks) || []
        var categories = [
          { id: 'system', title: roleText('① 系统提示词与空间指令', '① System prompt and workspace instructions'), color: '#a855f7', tag: roleText('持久 · 下步生效', 'Saved · Applies next step'), items: blocks.filter(function (b) { return b.category === 'system' }) },
          { id: 'rules', title: roleText('③ 规则与多目录注入（AGENTS.md / 运行时上下文）', '③ Rules and directories (AGENTS.md / runtime context)'), color: '#3b82f6', tag: roleText('支持内存覆写，不改原文件', 'In-memory overrides only'), items: blocks.filter(function (b) { return b.category === 'rules' }) },
          { id: 'ledger', title: roleText('④ 项目台账记忆注入', '④ Project ledger memory'), color: '#10b981', tag: roleText('空间独立台账', 'Workspace ledger'), items: blocks.filter(function (b) { return b.category === 'ledger' }) },
          { id: 'session', title: roleText('⑤ 当前对话独立自定义块', '⑤ Custom session blocks'), color: '#ec4899', tag: roleText('仅作用于本对话', 'This session only'), items: blocks.filter(function (b) { return b.category === 'session' }) },
        ]
        var sessionOptions = []
        var seenSessions = {}
        function addSessionOption(id, label) {
          var key = String(id || '')
          if (!key || seenSessions[key]) return
          seenSessions[key] = true
          sessionOptions.push({ id: key, label: label || key })
        }
        ;((preview && Array.isArray(preview.knownSessions)) ? preview.knownSessions : []).forEach(function (s) {
          if (typeof s === 'string') addSessionOption(s, s)
          else if (s && s.id !== undefined) addSessionOption(s.id, s.title ? (s.title + ' · ' + s.id) : String(s.id))
        })
        ;(Array.isArray(policySessions) ? policySessions : []).forEach(function (s) {
          if (s && s.id !== undefined) addSessionOption(s.id, s.title ? (s.title + ' · ' + s.id) : String(s.id))
        })

        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 }, 'data-context-readonly': readOnly ? 'true' : undefined },
          // 顶部操作条：层级切换 + 对话选择 + 新增 + 刷新 + 撤销
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 } },
            h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm ' + (tab === 'space' ? 'dshws-btn-primary' : ''), onClick: function () { setTab('space') } }, roleText('空间必注层（全对话）', 'Workspace (all sessions)')),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm ' + (tab === 'session' ? 'dshws-btn-primary' : ''), onClick: function () { setTab('session') } }, roleText('单对话层（仅本对话）', 'Session (this session only)')),
              tab === 'session' && sessionOptions.length > 0 && h('select', {
                className: 'dshws-select',
                style: { width: 230, height: 28, padding: '2px 8px', fontSize: 12 },
                value: sid,
                onChange: function (e) { setSid(e.target.value) },
              },
                h('option', { value: '' }, roleText('-- 选择对话 --', '-- Select a session --')),
                sessionOptions.map(function (s) { return h('option', { key: s.id, value: s.id }, s.label) })
              )
            ),
            h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
              h('button', { type: 'button', disabled: readOnly || missingSession || !preview, className: 'dshws-btn dshws-btn-sm dshws-btn-primary', onClick: function () { if (!readOnly) setAddingCustom(!addingCustom) } }, roleText('＋ 新增注入块', '＋ Add context block')),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { void loadPreview(tab === 'session' ? sid : '') } }, roleText('刷新', 'Refresh')),
              h('button', { type: 'button', disabled: readOnly || missingSession || !preview, className: 'dshws-btn dshws-btn-sm dshws-btn-danger', onClick: resetLayerOverrides }, roleText('撤销本层覆写', 'Reset this layer'))
            )
          ),

          readOnly && h('div', { className: 'dshws-next-notice', role: 'note', 'data-context-readonly-notice': 'true' }, roleText('上下文增强已关闭：这里只读展示已观察到的生效内容与来源，不额外注入，也不提供编辑。启用上下文增强后可编辑。', 'Context enhancement is off: this view is read-only and shows only observed effective content and sources. Nothing extra is injected and editing is disabled. Enable context enhancement to edit.')),
          missingSession && h('p', { role: 'status' }, roleText('请先选择对话，或从目标对话的上下文按钮进入。', 'Select a session first or open Context from the session you want to edit.')),
          // 顶部彩色分段预算进度条（一眼看出谁最占上下文 Token）
          preview && !readOnly && h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 14px' } },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', fontSize: 12.5 } },
              h('strong', null, roleText('上下文预算构成（估算总计 ~', 'Context budget (~') + grandTotal + roleText(' tokens）', ' tokens total)')),
              h('span', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                roleText('文本注入 ~', 'Text ~') + preview.totalTokens + roleText(' tok · 工具定义 ~', ' tok · Tool definitions ~') + ((preview.toolsBudget && preview.toolsBudget.estimatedTokens) || 0) + ' tok')
            ),
            h('div', { className: 'dshws-budget-bar' },
              segments.map(function (seg) {
                var pct = grandTotal > 0 ? Math.max(seg.tokens > 0 ? 1.5 : 0, (seg.tokens / grandTotal) * 100) : 0
                return h('span', { key: seg.id, style: { width: pct + '%', background: seg.color }, title: seg.label + ': ~' + seg.tokens + ' tokens' })
              })
            ),
            h('div', { className: 'dshws-budget-legend' },
              segments.map(function (seg) {
                return h('span', { key: seg.id }, h('i', { style: { background: seg.color } }), seg.label + ' ~' + seg.tokens + ' tok')
              })
            )
          ),

          // 内联新增自定义块表单（点击「＋ 新增注入块」展开，不占默认视觉空间）
          addingCustom && !readOnly && h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 8, borderColor: '#3b82f6' } },
            h('strong', { style: { fontSize: 13 } }, tab === 'session' ? roleText('新增单对话自定义注入块（仅对当前对话生效）', 'Add a custom block for this session only') : roleText('新增空间必注自定义块（对本空间每个对话生效）', 'Add a required block for every session in this workspace')),
            h('input', { className: 'dshws-input', placeholder: roleText('块标题（如：架构红线 / 本轮重点）', 'Block title (e.g. Architecture rules or Current focus)'), value: newTitle, onChange: function (e) { setNewTitle(e.target.value) } }),
            h('textarea', { className: 'dshws-textarea', style: { minHeight: 110 }, placeholder: roleText('输入要注入给模型的指令内容...', 'Enter the instructions to include in the model context…'), value: newText, onChange: function (e) { setNewText(e.target.value) } }),
            h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8 } },
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { setAddingCustom(false) } }, roleText('取消', 'Cancel')),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', onClick: addCustomBlock }, roleText('确认添加（下轮生效）', 'Add for next turn'))
            )
          ),

          // ② 工具定义预算折叠卡（对应 dsh-int-context-viewer 第 2 块）
          preview && preview.toolsBudget && h('div', { className: 'dshws-ctx-card' },
            h('div', {
              className: 'dshws-ctx-card-head',
              onClick: function () {
                var next = Object.assign({}, collapsedCat)
                next.tools = !collapsedCat.tools
                setCollapsedCat(next)
              },
            },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
                h('span', { style: { width: 8, height: 8, borderRadius: '50%', background: '#f59e0b', display: 'inline-block' } }),
                h('strong', { style: { fontSize: 13 } }, roleText('② 工具定义预算（共 ', '② Tool definitions (') + preview.toolsBudget.totalTools + roleText(' 个工具 · ~', preview.toolsBudget.totalTools === 1 ? ' tool · ~' : ' tools · ~') + preview.toolsBudget.estimatedTokens + roleText(' tok）', ' tok)')),
                h('span', { className: 'dshws-badge', style: { fontSize: 11 } }, roleText('在工具门控/L2 白名单中调整', 'Adjust in Tool access / L2 allowlist'))
              ),
              h('span', { style: { fontSize: 12, opacity: 0.7 } }, collapsedCat.tools ? roleText('▸ 展开', '▸ Expand') : roleText('▾ 收起', '▾ Collapse'))
            ),
            !collapsedCat.tools && h('div', { className: 'dshws-ctx-card-body' },
              (preview.toolsBudget.groups || []).map(function (g) {
                return h('div', { key: g.groupId, style: { display: 'flex', justifyContent: 'space-between', fontSize: 12, padding: '4px 8px', borderRadius: 6, background: 'var(--dsw-alias-bg-base,#111318)' } },
                  h('span', null, g.groupId + ' (' + g.count + roleText(' 个工具)', g.count === 1 ? ' tool)' : ' tools)')),
                  h('span', { style: { color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, '~' + g.tokens + ' tok (' + formatBytes(g.bytes) + ')')
                )
              })
            )
          ),

          // 其余四大内容分区折叠卡（无内层滚轮陷阱）
          categories.map(function (cat) {
            if (cat.id === 'session' && tab !== 'session' && cat.items.length === 0) return null
            var isCollapsed = Boolean(collapsedCat[cat.id])
            var catTokens = cat.items.reduce(function (s, b) { return s + (b.enabled ? b.estimatedTokens : 0) }, 0)
            return h('div', { key: cat.id, className: 'dshws-ctx-card' },
              h('div', {
                className: 'dshws-ctx-card-head',
                onClick: function () {
                  var next = Object.assign({}, collapsedCat)
                  next[cat.id] = !isCollapsed
                  setCollapsedCat(next)
                },
              },
                h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                  h('span', { style: { width: 8, height: 8, borderRadius: '50%', background: cat.color, display: 'inline-block' } }),
                  h('strong', { style: { fontSize: 13 } }, readOnly ? cat.title+' ('+cat.items.length+')' : cat.title + roleText('（', ' (') + cat.items.length + roleText(' 项 · ~', cat.items.length === 1 ? ' item · ~' : ' items · ~') + catTokens + roleText(' tok）', ' tok)')),
                  h('span', { className: 'dshws-badge', style: { fontSize: 11 } }, cat.tag)
                ),
                h('span', { style: { fontSize: 12, opacity: 0.7 } }, isCollapsed ? roleText('▸ 展开', '▸ Expand') : roleText('▾ 收起', '▾ Collapse'))
              ),
              !isCollapsed && h('div', { className: 'dshws-ctx-card-body' },
                cat.items.length === 0
                  ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)', padding: '6px 4px' } }, roleText('本分区暂无条目', 'No items in this section.'))
                  : cat.items.map(renderBlockItem)
              )
            )
          }),
          typeof InstructionsPanel === 'function' && h('div', { className: 'dshws-panel', 'data-instructions-panel': true, style: { display: 'flex', flexDirection: 'column', gap: 10 } },
            h(InstructionsPanel, { request: panelRequest, readOnly: !preview || readOnly })
          )
        )
      }

      // ── 组件 7：空间侧栏「设置」面板（全名单复选框化，零手敲！） ────────
      // Space settings separate the origin of an asset from its access policy.
      function AssetChoices({items,selected,onChange,title,empty,actions,readOnly=false}) {
        const tr=roleText,[query,filter]=React.useState(''),[chosen,showChosen]=React.useState(false)
        const q=query.trim().toLowerCase(),set=new Set(selected)
        const rows=items.filter(x=>(!chosen||set.has(x.id))&&[x.label,x.desc,x.id,x.tag].join(' ').toLowerCase().includes(q))
        const enabled=rows.filter(x=>!x.disabled).map(x=>x.id)
        function change(ids,yes){const next=new Set(selected);for(const id of ids)yes?next.add(id):next.delete(id);onChange([...next])}
        const count=items.filter(x=>!x.disabled&&set.has(x.id)).length
        const text=title+tr('（已选 ',' (selected: ')+count+tr(' / 共 ',' / ')+items.filter(x=>!x.disabled).length+tr('）',')')
        return h('div',{className:'wsa-choices'},
          h('div',{className:'wsa-row'},h('strong',{className:'wsa-body'},text),actions),
          h('div',{className:'wsa-row'},
            h('input',{type:'search',className:'dshws-input','aria-label':tr('搜索清单','Search list'),placeholder:tr('搜索名称或说明','Search names or descriptions'),value:query,onChange:e=>filter(e.target.value)}),
            h('button',{type:'button',className:'dshws-btn','aria-pressed':chosen,onClick:()=>showChosen(!chosen)},tr('只看已选','Selected only')),
            !readOnly && h('button',{type:'button',className:'dshws-btn',disabled:!enabled.length,onClick:()=>change(enabled,true)},tr('全选当前','Select visible')),
            !readOnly && h('button',{type:'button',className:'dshws-btn',disabled:!enabled.some(id=>set.has(id)),onClick:()=>change(enabled,false)},tr('清空当前','Clear visible'))),
          h('div',{className:'wsa-list'},rows.length?rows.map(x=>h('label',{key:x.id,className:'wsa-row','data-selected':set.has(x.id)},
            h('input',{type:'checkbox',checked:set.has(x.id),disabled:readOnly||!!x.disabled,onChange:e=>change([x.id],e.target.checked)}),
            h('span',{className:'wsa-body'},h('strong',null,x.label||x.id),h('span',{className:'wsa-desc'},x.desc||tr('没有提供说明','No description supplied'))),
            x.tag&&h('span',{className:'wsa-tag'},x.tag))):h('p',{role:'status'},items.length?tr('没有符合条件的项目','No matching entries'):empty)))
      }

      function PrivatePanel({kind,lang,onChanged,renderAccess,safe}){
        const [content,show]=React.useState(null),[n,retry]=React.useReducer(x=>x+1,0)
        React.useEffect(()=>{
          let alive=true
          Promise.all([import(API+'/hall/private-editor.mjs'),import(API+'/hall/online-editor.mjs').catch(()=>null)]).then(([m,o])=>{if(alive)show({Panel:m.default,Online:o?.default})},()=>{if(alive)show({error:true})})
          return ()=>{alive=false}
        },[n])
        const api=React.useCallback(async args=>{
          const r=await postJson('/private-assets',args)
          if(!r.ok){const parts=String(r.error).split(' / ');throw Error(lang==='en'?parts.at(-1):parts[0])}
          return r.data
        },[lang])
        const web=React.useCallback(async args=>{
          const r=await postJson('/online-assets',{...args,lang})
          if(!r.ok)throw Error(String(r.error))
          return r.data
        },[lang])
        if(!content)return h('section',{className:'wsa-block',role:'status'},roleText('正在读取专属扩展…','Loading workspace extensions…'))
        if(content.error)return h('section',{className:'wsa-block',role:'alert'},roleText('无法加载专属管理界面。','Could not load the extension editor.'),roleButton(roleText('重试','Retry'),()=>{show(null);retry()}))
        const shared={React,h,lang,kind,readOnly:!!safe,renderAccess:safe?null:renderAccess}
        const online=content.Online?h(PanelBoundary,{panelKey:'online-'+kind},h(content.Online,{...shared,api:web,onChanged:r=>onChanged({...r,online:true})})):
          h('button',{type:'button',className:'dshws-btn',onClick:retry},roleText('重新加载在线目录','Retry online catalog'))
        return h(PanelBoundary,{panelKey:kind},h(content.Panel,{...shared,api,onChanged,online}))
      }

      function GroupList({rows,renderRow}){
        const [query,search]=React.useState('')
        const match=rows.filter(g=>[g.groupId,g.description,...(g.tools||[])].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
        return h('div',{className:'wsa-choices'},h('div',{className:'wsa-row'},
          h('input',{type:'search',className:'dshws-input','aria-label':roleText('查找工具或服务','Find a tool or service'),placeholder:roleText('搜索名称、工具或说明','Search by name, tool or description'),value:query,onChange:e=>search(e.target.value)}),
          h('span',{className:'wsa-desc'},roleText('已放行 ','Allowed: ')+match.filter(g=>g.l2Allowed).length+' / '+match.length)),
          h('div',{className:'wsa-list'},match.length?match.map(renderRow):h('p',null,roleText('没有匹配的项目。','No matching entries.'))))
      }

      function LocalProviders({disabled=false,onList,onChanged,onBusyChange}){
        const tr=roleText
        const committing=React.useRef(false)
        async function writeProvider(route,body,done){
          if(disabled||committing.current)return
          committing.current=true;setProvBusy(true);onBusyChange?.(true)
          try{
            const r=await postJson(route,body)
            if(!r.ok)return store.toast(r.error||tr('账号操作失败','Provider action failed'),'error')
            done()
            store.set({needsReload:true})
            await Promise.all([loadSpaceProviders(),onChanged?onChanged(r.data):refreshSpaceInfo()])
          }finally{committing.current=false;setProvBusy(false);onBusyChange?.(false)}
        }
        const header=(title,description,action)=>h('div',{className:'wsa-head'},h('div',{className:'wsa-body'},h('h3',null,title),h('p',null,description)),action)
        var _spaceProviders = React.useState([])
        var spaceProviders = _spaceProviders[0], setSpaceProviders = _spaceProviders[1]
        var _provForm = React.useState(null) // null | { isNew, id, displayName, api, baseURL, apiKey, showKey, modelsText, modelMetaById }
        var provForm = _provForm[0], setProvForm = _provForm[1]
        var _provBusy = React.useState(false)
        var provBusy = _provBusy[0], setProvBusy = _provBusy[1]
        var _discoverState = React.useState({ loading: false, open: false, candidates: [], selectedIds: [], query: '', error: '' })
        var discoverState = _discoverState[0], setDiscoverState = _discoverState[1]
        function loadSpaceProviders() {
          return requestJson('/space-providers').then(function (r) {
            if (r.ok && r.data && Array.isArray(r.data.providers)) {setSpaceProviders(r.data.providers);onList?.(r.data.providers)}
          })
        }

        React.useEffect(()=>{void loadSpaceProviders()},[])
        return h('section',{className:'wsa-block','data-private-kind':'model'},
                  header(tr('本空间专属模型提供商','Workspace-only providers'),tr('可在这里添加并拉取模型，也可从本空间「设置 → 模型」添加。密钥只保存在本空间。','Add a provider here and fetch models, or use Settings → Models in this workspace. Keys stay in this workspace.'),
                    !provForm && h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                      onClick: function () {
                        setDiscoverState({ loading: false, open: false, candidates: [], selectedIds: [], query: '', error: '' })
                        setProvForm({
                          isNew: true,
                          id: '',
                          displayName: '',
                          api: 'openai-completions',
                          baseURL: '',
                          apiKey: '',
                          showKey: false,
                          modelsText: '',
                          modelMetaById: {},
                        })
                      },
                    }, roleText('＋ 添加空间专属模型提供商', '＋ Add workspace provider'))
                  ),
                  provForm && (function () {
                    function parseProvModels(text, metaMap) {
                      return String(text || '').split(/\r?\n/).map(function (ln) {
                        var s = ln.trim()
                        if (!s) return null
                        var parts = s.split('|')
                        var mid = (parts[0] || '').trim()
                        if (!mid) return null
                        var mname = (parts[1] || '').trim()
                        var meta = (metaMap && metaMap[mid]) || {}
                        return Object.assign({}, meta, { id: mid, name: mname || meta.name || mid })
                      }).filter(Boolean)
                    }
                    function triggerDiscover() {
                      var cleanUrl = String(provForm.baseURL || '').trim()
                      var cleanId = String(provForm.id || '').trim()
                      if (!cleanUrl && !cleanId) {
                        store.toast(roleText('请先填写 API Base URL 再拉取模型', 'Enter the API base URL before fetching models.'), 'error')
                        return
                      }
                      setDiscoverState({ loading: true, open: true, candidates: [], selectedIds: [], query: '', error: '' })
                      void postJson('/space-providers/discover', {
                        provider: cleanId,
                        api: provForm.api || 'openai-completions',
                        baseURL: cleanUrl,
                        apiKey: provForm.apiKey || '',
                      }).then(function (r) {
                        if (!r.ok || !r.data || !r.data.ok) {
                          setDiscoverState({
                            loading: false,
                            open: true,
                            candidates: [],
                            selectedIds: [],
                            query: '',
                            error: (r.data && r.data.error) || r.error || '',
                            failed: true,
                          })
                          return
                        }
                        var list = Array.isArray(r.data.models) ? r.data.models : []
                        var existingIds = {}
                        parseProvModels(provForm.modelsText, provForm.modelMetaById).forEach(function (m) { existingIds[m.id] = true })
                        var preSel = list.filter(function (m) { return existingIds[m.id] }).map(function (m) { return m.id })
                        setDiscoverState({
                          loading: false,
                          open: true,
                          candidates: list,
                          selectedIds: preSel,
                          query: '',
                          error: '',
                          empty: list.length === 0,
                        })
                      })
                    }
                    function applyDiscoveredSelection() {
                      var selSet = {}
                      ;(discoverState.selectedIds || []).forEach(function (id) { selSet[id] = true })
                      var currentList = parseProvModels(provForm.modelsText, provForm.modelMetaById)
                      var nextMeta = Object.assign({}, provForm.modelMetaById || {})
                      var existingById = {}
                      currentList.forEach(function (m) { existingById[m.id] = m })
                      var merged = currentList.slice()
                      ;(discoverState.candidates || []).forEach(function (c) {
                        if (!c || !c.id || !selSet[c.id]) return
                        nextMeta[c.id] = {
                          id: c.id,
                          name: c.name || c.id,
                          ...(c.contextWindow ? { contextWindow: c.contextWindow } : {}),
                          ...(c.maxTokens ? { maxTokens: c.maxTokens } : {}),
                          ...(Array.isArray(c.inputModalities) && c.inputModalities.length > 0 ? { input: c.inputModalities } : {}),
                        }
                        if (!existingById[c.id]) {
                          existingById[c.id] = nextMeta[c.id]
                          merged.push(nextMeta[c.id])
                        }
                      })
                      var nextText = merged.map(function (m) {
                        return m.name && m.name !== m.id ? (m.id + ' | ' + m.name) : m.id
                      }).join('\n')
                      setProvForm(function (p) { return p ? Object.assign({}, p, { modelsText: nextText, modelMetaById: nextMeta }) : p })
                      setDiscoverState(function (d) { return Object.assign({}, d, { open: false }) })
                      store.toast(roleText('已填入 ', 'Added ') + (discoverState.selectedIds || []).length + roleText(' 个拉取到的模型', (discoverState.selectedIds || []).length === 1 ? ' fetched model.' : ' fetched models.'))
                    }

                    var filteredCandidates = (discoverState.candidates || []).filter(function (c) {
                      var q = String(discoverState.query || '').trim().toLowerCase()
                      if (!q) return true
                      return String(c.id || '').toLowerCase().indexOf(q) >= 0 || String(c.name || '').toLowerCase().indexOf(q) >= 0
                    })

                    return h('div', { style: { padding: 14, borderRadius: 10, background: 'var(--dsw-alias-bg-base,#101217)', border: '1px solid rgba(59,130,246,0.45)', display: 'flex', flexDirection: 'column', gap: 10 } },
                      h('strong', { style: { fontSize: 13 } }, provForm.isNew ? roleText('新增空间专属模型提供商', 'Add workspace model provider') : (roleText('编辑空间专属提供商：', 'Edit workspace provider: ') + provForm.id)),
                      h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: 10 } },
                        h('div', null,
                          h('label', { style: { display: 'block', fontSize: 12, marginBottom: 4 } }, roleText('Provider ID（英文标识，如 siliconflow / my-relay）*', 'Provider ID (use Latin letters, e.g. siliconflow or my-relay) *')),
                          h('input', {
                            className: 'dshws-input',
                            disabled: !provForm.isNew,
                            placeholder: roleText('如 my-relay', 'e.g. my-relay'),
                            value: provForm.id,
                            onChange: function (e) { var v = e.target.value; setProvForm(function (p) { return p ? Object.assign({}, p, { id: v }) : p }) },
                          })
                        ),
                        h('div', null,
                          h('label', { style: { display: 'block', fontSize: 12, marginBottom: 4 } }, roleText('显示名称', 'Display name')),
                          h('input', {
                            className: 'dshws-input',
                            placeholder: roleText('如 硅基流动 / 我的中转站', 'e.g. SiliconFlow or My Relay'),
                            value: provForm.displayName,
                            onChange: function (e) { var v = e.target.value; setProvForm(function (p) { return p ? Object.assign({}, p, { displayName: v }) : p }) },
                          })
                        )
                      ),
                      h('div', { style: { display: 'grid', gridTemplateColumns: '220px 1fr', gap: 10 } },
                        h('div', null,
                          h('label', { style: { display: 'block', fontSize: 12, marginBottom: 4 } }, roleText('API 协议', 'API protocol')),
                          h('select', {
                            className: 'dshws-select',
                            value: provForm.api,
                            onChange: function (e) { var v = e.target.value; setProvForm(function (p) { return p ? Object.assign({}, p, { api: v }) : p }) },
                          },
                            h('option', { value: 'openai-completions' }, 'OpenAI Chat (Completions)'),
                            h('option', { value: 'openai-responses' }, 'OpenAI Responses'),
                            h('option', { value: 'anthropic-messages' }, 'Anthropic Messages'),
                            h('option', { value: 'google-generative-ai' }, 'Google Gemini')
                          )
                        ),
                        h('div', null,
                          h('label', { style: { display: 'block', fontSize: 12, marginBottom: 4 } }, 'API Base URL *'),
                          h('input', {
                            className: 'dshws-input',
                            placeholder: 'https://api.example.com/v1',
                            value: provForm.baseURL,
                            onChange: function (e) { var v = e.target.value; setProvForm(function (p) { return p ? Object.assign({}, p, { baseURL: v }) : p }) },
                          })
                        )
                      ),
                      h('div', null,
                        h('label', { style: { display: 'block', fontSize: 12, marginBottom: 4 } }, provForm.isNew ? roleText('API Key（仅写入本空间私有凭据，留空表示无密钥本地接口）', 'API key (private to this workspace; leave blank for a local endpoint without a key)') : roleText('更新 API Key（留空保持已保存密钥不变，拉取模型时自动复用已存密钥）', 'Update API key (leave blank to keep the saved key and reuse it when fetching models)')),
                        h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
                          h('input', {
                            type: provForm.showKey ? 'text' : 'password',
                            className: 'dshws-input',
                            style: { flex: 1 },
                            placeholder: 'sk-...',
                            value: provForm.apiKey,
                            onChange: function (e) { var v = e.target.value; setProvForm(function (p) { return p ? Object.assign({}, p, { apiKey: v }) : p }) },
                          }),
                          h('button', {
                            type: 'button',
                            className: 'dshws-btn dshws-btn-sm',
                            onClick: function () { setProvForm(function (p) { return p ? Object.assign({}, p, { showKey: !p.showKey }) : p }) },
                          }, provForm.showKey ? roleText('隐藏', 'Hide') : roleText('显示', 'Show'))
                        )
                      ),
                      h('div', null,
                        h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4, flexWrap: 'wrap', gap: 6 } },
                          h('label', { style: { fontSize: 12 } }, roleText('模型列表（可点右侧「拉取模型」勾选，或每行手填 "模型ID | 显示名称"）*', 'Models (click Fetch models or enter “model ID | display name” on each line) *')),
                          h('button', {
                            type: 'button',
                            className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                            disabled: discoverState.loading,
                            onClick: triggerDiscover,
                          }, discoverState.loading ? roleText('正在拉取模型...', 'Fetching models…') : roleText('↻ 拉取模型', '↻ Fetch models'))
                        ),
                        discoverState.open && h('div', {
                          style: {
                            marginBottom: 8,
                            padding: 10,
                            borderRadius: 8,
                            border: '1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.22))',
                            background: 'var(--dsw-alias-bg-layer-1,rgba(255,255,255,0.03))',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 8,
                          },
                        },
                          h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                            h('strong', { style: { fontSize: 12.5 } },
                              discoverState.loading
                                ? roleText('正在从接口拉取可用模型...', 'Fetching available models from the provider…')
                                : (roleText('拉取到 ', 'Models found: ') + (discoverState.candidates || []).length + roleText(' 个候选模型（已选 ', ' (selected: ') + (discoverState.selectedIds || []).length + roleText('）', ')'))),
                            h('button', {
                              type: 'button',
                              className: 'dshws-btn dshws-btn-sm',
                              onClick: function () { setDiscoverState(function (d) { return Object.assign({}, d, { open: false }) }) },
                            }, roleText('收起', 'Collapse'))
                          ),
                          (discoverState.failed || discoverState.empty) && h('div', { style: { fontSize: 12, color: '#ef4444' } },
                            discoverState.empty ? roleText('远端未返回任何可用模型，请在下方手动填写。', 'The provider returned no available models. Enter them manually below.') : (discoverState.error || roleText('拉取模型失败', 'Could not fetch models.'))),
                          !discoverState.loading && (discoverState.candidates || []).length > 0 && h(React.Fragment, null,
                            h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
                              h('input', {
                                className: 'dshws-input',
                                style: { flex: 1, minWidth: 160, height: 28, fontSize: 12 },
                                placeholder: roleText('搜索拉取到的模型 ID 或名称...', 'Search fetched models by ID or name…'),
                                value: discoverState.query,
                                onChange: function (e) { var q = e.target.value; setDiscoverState(function (d) { return Object.assign({}, d, { query: q }) }) },
                              }),
                              h('button', {
                                type: 'button',
                                className: 'dshws-btn dshws-btn-sm',
                                onClick: function () {
                                  var nextSet = {}
                                  ;(discoverState.selectedIds || []).forEach(function (id) { nextSet[id] = true })
                                  filteredCandidates.forEach(function (c) { nextSet[c.id] = true })
                                  setDiscoverState(function (d) { return Object.assign({}, d, { selectedIds: Object.keys(nextSet) }) })
                                },
                              }, roleText('全选当前 (', 'Select all shown (') + filteredCandidates.length + ')'),
                              h('button', {
                                type: 'button',
                                className: 'dshws-btn dshws-btn-sm',
                                onClick: function () { setDiscoverState(function (d) { return Object.assign({}, d, { selectedIds: [] }) }) },
                              }, roleText('清空已选', 'Clear selection'))
                            ),
                            h('div', { style: { maxHeight: 220, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 3, padding: '2px 0' } },
                              filteredCandidates.length === 0
                                ? h('div', { style: { fontSize: 12, opacity: 0.65, padding: 8, textAlign: 'center' } }, roleText('无匹配的模型', 'No matching models.'))
                                : filteredCandidates.map(function (c) {
                                    var checked = (discoverState.selectedIds || []).indexOf(c.id) >= 0
                                    return h('label', {
                                      key: c.id,
                                      style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '5px 8px', borderRadius: 6, cursor: 'pointer', fontSize: 12.5, background: checked ? 'rgba(59,130,246,0.12)' : 'transparent' },
                                    },
                                      h('span', { style: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 } },
                                        h('input', {
                                          type: 'checkbox',
                                          checked: checked,
                                          onChange: function () {
                                            setDiscoverState(function (d) {
                                              var cur = d.selectedIds || []
                                              var next = cur.indexOf(c.id) >= 0 ? cur.filter(function (x) { return x !== c.id }) : cur.concat([c.id])
                                              return Object.assign({}, d, { selectedIds: next })
                                            })
                                          },
                                        }),
                                        h('span', { style: { fontFamily: 'ui-monospace,Consolas,monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, c.id),
                                        c.name && c.name !== c.id && h('span', { style: { fontSize: 11.5, opacity: 0.65 } }, c.name)
                                      ),
                                      h('span', { style: { display: 'flex', gap: 4, flexShrink: 0 } },
                                        c.contextWindow && h('span', { className: 'dshws-badge', style: { fontSize: 10.5 } }, Math.round(c.contextWindow / 1000) + 'K ctx'),
                                        c.maxTokens && h('span', { className: 'dshws-badge', style: { fontSize: 10.5 } }, Math.round(c.maxTokens / 1000) + 'K out')
                                      )
                                    )
                                  })
                            ),
                            h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 6 } },
                              h('button', {
                                type: 'button',
                                className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                                disabled: !(discoverState.selectedIds && discoverState.selectedIds.length > 0),
                                onClick: applyDiscoveredSelection,
                              }, roleText('确认填入已选模型 (', 'Add selected models (') + (discoverState.selectedIds || []).length + ')')
                            )
                          )
                        ),
                        h('textarea', {
                          className: 'dshws-textarea',
                          style: { minHeight: 84 },
                          placeholder: 'gpt-4o-mini | GPT-4o Mini\ndeepseek-chat | DeepSeek Chat',
                          value: provForm.modelsText,
                          onChange: function (e) { var v = e.target.value; setProvForm(function (p) { return p ? Object.assign({}, p, { modelsText: v }) : p }) },
                        })
                      ),
                      h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8 } },
                        h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', disabled: provBusy, onClick: function () { setProvForm(null); setDiscoverState({ loading: false, open: false, candidates: [], selectedIds: [], query: '', error: '' }) } }, roleText('取消', 'Cancel')),
                        h('button', {
                          type: 'button',
                          className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                          disabled: provBusy,
                          onClick: function () {
                            var cleanId = String(provForm.id || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-')
                            var cleanUrl = String(provForm.baseURL || '').trim()
                            var modelsArr = parseProvModels(provForm.modelsText, provForm.modelMetaById)
                            if (!cleanId) { store.toast(roleText('请填写 Provider ID', 'Enter a provider ID.'), 'error'); return }
                            if (!cleanUrl) { store.toast(roleText('请填写 API Base URL', 'Enter the API base URL.'), 'error'); return }
                            if (modelsArr.length === 0) { store.toast(roleText('请至少填写或拉取一个模型', 'Enter or fetch at least one model.'), 'error'); return }
                            void writeProvider('/space-providers/save', {
                              provider: {
                                id: cleanId,
                                displayName: (provForm.displayName || cleanId).trim(),
                                api: provForm.api,
                                baseURL: cleanUrl,
                                models: modelsArr,
                              },
                              apiKey: provForm.apiKey,
                              autoWhitelist: true,
                            },function () {
                              setProvForm(null)
                              setDiscoverState({ loading: false, open: false, candidates: [], selectedIds: [], query: '', error: '' })
                              store.toast(roleText('已保存空间专属模型提供商「', 'Saved workspace provider “') + cleanId + roleText('」并自动加入白名单，点击顶部「立即重载」生效', '” and added it to the allowlist. Click Reload Now at the top to apply.'))
                            })
                          },
                        }, provBusy ? roleText('保存中...', 'Saving…') : roleText('保存提供商', 'Save provider'))
                      )
                    )
                  })(),
                  spaceProviders.length === 0 && !provForm
                    ? h('p', null, roleText('尚未添加专属提供商。', 'No workspace-only providers yet.'))
                    : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                        spaceProviders.map(function (spv) {
                          return h('div', {
                            key: spv.id,
                            style: {
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              gap: 10,
                              flexWrap: 'wrap',
                              padding: '10px 12px',
                              borderRadius: 8,
                              background: 'var(--dsw-alias-bg-base,#101217)',
                              border: '1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.16))',
                            },
                          },
                            h('div', { style: { minWidth: 0, flex: 1 } },
                              h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                                h('strong', { style: { fontSize: 13 } }, spv.displayName || spv.id),
                                h('span', { className: 'dshws-badge' }, spv.id),
                                h('span', { className: 'dshws-badge dshws-tag-official' }, spv.api),
                                h('span', { className: 'dshws-badge ' + (spv.hasApiKey ? 'dshws-tag-main' : '') }, spv.hasApiKey ? roleText('密钥已配（空间私有）', 'Key saved (workspace only)') : roleText('无密钥', 'No key')),
                                h('span', { className: 'dshws-badge' }, ((spv.models && spv.models.length) || 0) + roleText(' 个模型', spv.models && spv.models.length === 1 ? ' model' : ' models'))
                              ),
                              h('div', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)', marginTop: 4, wordBreak: 'break-all' } },
                                spv.baseURL + (spv.models && spv.models.length > 0 ? (' · ' + spv.models.map(function (m) { return m.id }).join(', ')) : ''))
                            ),
                            h('div', { style: { display: 'flex', gap: 6 } },
                              h('button', {
                                type: 'button',
                                className: 'dshws-btn dshws-btn-sm',
                                onClick: function () {
                                  var metaMap = {}
                                  ;(spv.models || []).forEach(function (m) { if (m && m.id) metaMap[m.id] = m })
                                  setDiscoverState({ loading: false, open: false, candidates: [], selectedIds: [], query: '', error: '' })
                                  setProvForm({
                                    isNew: false,
                                    id: spv.id,
                                    displayName: spv.displayName || spv.id,
                                    api: spv.api || 'openai-completions',
                                    baseURL: spv.baseURL || '',
                                    apiKey: '',
                                    showKey: false,
                                    modelsText: (spv.models || []).map(function (m) { return m.name && m.name !== m.id ? (m.id + ' | ' + m.name) : m.id }).join('\n'),
                                    modelMetaById: metaMap,
                                  })
                                },
                              }, roleText('编辑', 'Edit')),
                              h('button', {
                                type: 'button',
                                className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                                onClick: function () {
                                  void writeProvider('/space-providers/delete', { providerId: spv.id }, function () {
                                    store.toast(roleText('已删除空间专属提供商「', 'Deleted workspace provider “') + spv.id + roleText('」及空间私有密钥', '” and its private API key.'))
                                  })
                                },
                              }, roleText('删除', 'Delete'))
                            )
                          )
                        })
                      ))
      }
      function SpacePresetSwapPill(props) {
        var st = useWsStore()
        var sid = (props && props.sessionId) || ''
        var externalDetected = Boolean(st.spaceInfo && st.spaceInfo.services && st.spaceInfo.services.externalPresetSwapDetected)
        var _open = React.useState(false)
        var open = _open[0], setOpen = _open[1]
        var _data = React.useState(null)
        var data = _data[0], setData = _data[1]
        var _busy = React.useState('')
        var busy = _busy[0], setBusy = _busy[1]
        var _detail = React.useState(null)
        var detail = _detail[0], setDetail = _detail[1]
        var _detailLoading = React.useState('')
        var detailLoading = _detailLoading[0], setDetailLoading = _detailLoading[1]
        var wrapRef = React.useRef(null)
        var popRef = React.useRef(null)
        var _anchor = React.useState(null)
        var anchor = _anchor[0], setAnchor = _anchor[1]

        var loadState = React.useCallback(function () {
          if (externalDetected) return
          var qs = sid ? ('?sessionId=' + encodeURIComponent(sid)) : ''
          void requestJson('/preset-swap/state' + qs).then(function (r) {
            if (r.ok && r.data && r.data.ok) setData(r.data)
          })
        }, [sid, externalDetected])

        React.useEffect(function () { loadState() }, [loadState, st.roleRefresh])

        React.useEffect(function () {
          if (externalDetected || typeof window === 'undefined' || typeof document === 'undefined') return
          function sync() { if (document.visibilityState === 'visible') loadState() }
          window.addEventListener('focus', sync)
          document.addEventListener('visibilitychange', sync)
          return function () {
            window.removeEventListener('focus', sync)
            document.removeEventListener('visibilitychange', sync)
          }
        }, [loadState, externalDetected])

        React.useEffect(function () {
          if (!open) { setAnchor(null); return }
          var el = wrapRef.current
          if (!el || typeof window === 'undefined') return
          var r = el.getBoundingClientRect()
          setAnchor({
            left: Math.max(12, Math.min(r.left, window.innerWidth - 430)),
            bottom: window.innerHeight - r.top + 8,
          })
          loadState()
        }, [open, loadState])

        React.useEffect(function () {
          if (!open || typeof document === 'undefined') return
          function onDown(ev) {
            var target = ev.target
            if (wrapRef.current && wrapRef.current.contains(target)) return
            if (popRef.current && popRef.current.contains(target)) return
            setOpen(false)
          }
          function onKey(ev) { if (ev.key === 'Escape') setOpen(false) }
          document.addEventListener('mousedown', onDown, true)
          document.addEventListener('keydown', onKey)
          return function () {
            document.removeEventListener('mousedown', onDown, true)
            document.removeEventListener('keydown', onKey)
          }
        }, [open])

        // 自动检测：若空间已安装外部 dsh-agent-preset-swap，则让位不重复渲染按钮
        if (externalDetected) return null

        var presets = (data && Array.isArray(data.presets)) ? data.presets : []
        var currentId = data ? (data.current || data.defaultId || '') : ''
        var currentObj = presets.find(function (p) { return p.id === currentId }) || null
        var btnText = currentObj ? (currentObj.name || currentObj.id) : (currentId || roleText('对话模式', 'Chat mode'))

        function sourceLabel(kind) {
          if (kind === 'builtin') return roleText('内置', 'Built-in')
          if (kind === 'custom') return roleText('自定义', 'Custom')
          return roleText('插件', 'Plugin')
        }

        function handleSwitch(p) {
          if (!p || busy || p.broken) return
          if (!sid) {
            store.toast(roleText('请先进入或创建一个对话再切换单对话模式（或点右侧「设为默认」）', 'Open or create a conversation to switch its mode, or choose Set as default on the right.'), 'error')
            return
          }
          if (p.id === currentId) { setOpen(false); return }
          setBusy('sw:' + p.id)
          void postJson('/preset-swap/switch', { sessionId: sid, presetId: p.id }).then(function (r) {
            setBusy('')
            if (r.ok && r.data && r.data.ok) {
              store.toast(roleText('已切换到「', 'Switched to “') + (p.name || p.id) + roleText('」，下一条消息生效', '”. The change takes effect on your next message.'))
              loadState()
            } else {
              store.toast((r.data && r.data.error) || r.error || roleText('切换模式失败', 'Could not switch modes'), 'error')
            }
          })
        }

        function handleSetDefault(ev, p) {
          if (ev && ev.stopPropagation) ev.stopPropagation()
          if (!p || busy || p.broken) return
          setBusy('def:' + p.id)
          void postJson('/preset-swap/set-default', { presetId: p.id }).then(function (r) {
            setBusy('')
            if (r.ok && r.data && r.data.ok) {
              store.toast(roleText('已将空间默认模式设为「', 'Workspace default mode set to “') + (p.name || p.id) + roleText('」', '”'))
              loadState()
            } else {
              store.toast((r.data && r.data.error) || r.error || roleText('设置默认模式失败', 'Could not set the default mode'), 'error')
            }
          })
        }

        function handleInspect(ev, p) {
          if (ev && ev.stopPropagation) ev.stopPropagation()
          if (!p) return
          if (detail && detail.id === p.id) { setDetail(null); return }
          setDetailLoading(p.id)
          void requestJson('/preset-swap/detail?presetId=' + encodeURIComponent(p.id)).then(function (r) {
            setDetailLoading('')
            if (r.ok && r.data && r.data.ok && r.data.preset) {
              setDetail(r.data.preset)
            } else {
              store.toast((r.data && r.data.error) || r.error || roleText('读取预设详情失败', 'Could not load preset details'), 'error')
            }
          })
        }

        var popNode = open && anchor && typeof ReactDOM.createPortal === 'function'
          ? ReactDOM.createPortal(
              h('div', {
                ref: popRef,
                className: 'dshws-panel',
                style: {
                  position: 'fixed',
                  left: anchor.left + 'px',
                  bottom: anchor.bottom + 'px',
                  zIndex: 2147483000,
                  width: 'min(420px, 94vw)',
                  maxHeight: 'min(66vh, 520px)',
                  overflow: 'auto',
                  padding: 10,
                  borderRadius: 12,
                  boxShadow: '0 14px 40px rgba(0,0,0,0.42)',
                },
              },
                h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, padding: '0 4px' } },
                  h('strong', { style: { fontSize: 13 } }, roleText('对话模式（Agent 预设）', 'Chat mode (agent preset)')),
                  h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                    data && data.live === false ? roleText('冷会话 · 下一轮或唤醒可切', 'Inactive chat · switch on the next turn or when resumed') : roleText('支持已聊对话热切', 'Switch modes in an existing chat')
                  )
                ),
                presets.length === 0
                  ? h('div', { style: { fontSize: 12, padding: 10, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, roleText('未读取到可用预设列表', 'No presets available'))
                  : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                      presets.map(function (p) {
                        var isCur = p.id === currentId
                        var isDef = Boolean(p.isDefault || (data && data.defaultId === p.id))
                        return h('div', {
                          key: p.id,
                          style: {
                            borderRadius: 8,
                            padding: '8px 10px',
                            border: isCur ? '1px solid var(--dsw-alias-state-business-primary,#3b82f6)' : '1px solid var(--dsw-alias-border-l2,rgba(127,127,127,0.22))',
                            background: isCur ? 'rgba(59,130,246,0.10)' : 'transparent',
                            cursor: p.broken ? 'not-allowed' : 'pointer',
                            opacity: p.broken ? 0.6 : 1,
                          },
                          onClick: function () { handleSwitch(p) },
                        },
                          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 } },
                            h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flexWrap: 'wrap' } },
                              h('span', { style: { fontWeight: 600, fontSize: 13 } }, (isCur ? '✓ ' : '') + (p.name || p.id)),
                              h('span', { className: 'dshws-badge', style: { fontSize: 10.5 } }, sourceLabel(p.sourceKind)),
                              isDef ? h('span', { className: 'dshws-badge', style: { fontSize: 10.5, borderColor: '#10b981', color: '#10b981' } }, roleText('空间默认', 'Workspace default')) : null
                            ),
                            h('div', { style: { display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 } },
                              h('button', {
                                type: 'button',
                                className: 'dshws-btn dshws-btn-sm',
                                style: { padding: '2px 7px', fontSize: 11 },
                                onClick: function (ev) { handleInspect(ev, p) },
                              }, detailLoading === p.id ? '…' : ((detail && detail.id === p.id) ? roleText('收起', 'Collapse') : roleText('详情', 'Details'))),
                              !isDef && !p.broken
                                ? h('button', {
                                    type: 'button',
                                    className: 'dshws-btn dshws-btn-sm',
                                    style: { padding: '2px 7px', fontSize: 11 },
                                    disabled: Boolean(busy),
                                    onClick: function (ev) { handleSetDefault(ev, p) },
                                  }, busy === ('def:' + p.id) ? '…' : roleText('设为默认', 'Set as default'))
                                : null
                            )
                          ),
                          h('div', { style: { fontSize: 11, opacity: 0.65, fontFamily: 'ui-monospace,Consolas,monospace', marginTop: 2 } },
                            p.id + (p.pluginCount ? (' · ' + p.pluginCount + roleText(' 项组件', p.pluginCount === 1 ? ' component' : ' components')) : '')
                          ),
                          p.description
                            ? h('div', { style: { fontSize: 11.5, marginTop: 4, lineHeight: 1.45, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, p.description)
                            : null,
                          p.broken
                            ? h('div', { style: { fontSize: 11, marginTop: 4, color: '#ef4444' } }, roleText('激活异常：', 'Activation error: ') + p.broken)
                            : null,
                          detail && detail.id === p.id
                            ? h('div', {
                                style: {
                                  marginTop: 8,
                                  padding: 8,
                                  borderRadius: 6,
                                  background: 'rgba(0,0,0,0.2)',
                                  fontSize: 11,
                                  lineHeight: 1.45,
                                },
                                onClick: function (ev) { ev.stopPropagation() },
                              },
                                Array.isArray(detail.plugins) && detail.plugins.length > 0
                                  ? h('div', { style: { marginBottom: detail.document ? 6 : 0 } },
                                      h('strong', null, roleText('包含插件/组件（', 'Included plugins and components (') + detail.plugins.length + roleText('）：', '):')),
                                      h('div', { style: { fontFamily: 'ui-monospace,Consolas,monospace', wordBreak: 'break-all', marginTop: 2, opacity: 0.85 } }, detail.plugins.join(', '))
                                    )
                                  : null,
                                detail.document
                                  ? h('pre', { style: { margin: 0, maxHeight: 160, overflow: 'auto', whiteSpace: 'pre-wrap', fontFamily: 'ui-monospace,Consolas,monospace', fontSize: 10.5 } }, detail.document)
                                  : h('div', { style: { opacity: 0.7 } }, roleText('（该预设未暴露额外 YAML 文档）', 'No additional YAML documentation for this preset.'))
                              )
                            : null
                        )
                      })
                    )
              ),
              document.body
            )
          : null

        return h('span', { ref: wrapRef, style: { display: 'inline-flex', alignItems: 'center' } },
          h('button', {
            type: 'button',
            className: 'dshws-btn dshws-btn-sm',
            title: roleText('当前对话模式：', 'Current chat mode: ') + btnText + roleText('（点击切换模式、查看说明与详情或设置空间默认模式）', '. Click to switch modes, view preset details or set the workspace default.'),
            onClick: function () { setOpen(function (v) { return !v }) },
          }, '● ' + btnText + ' ▲'),
          popNode
        )
      }

      // ── 组件 8：空间对话快捷条，角色选择绑定当前 sessionId，不替代官方模式选择器。 ──
      // A conversation input slot is a toolbar, not a content container. Switch the
      // host's main slot and pin this page to the chat that opened it.
      function selectRolePanel(sessionId) {
        try {
          const layout = store.state.ctx.get('layout')
          if (sessionId) store.set({activeSessionId:sessionId,roleSessionId:sessionId})
          layout.selectPanel(sessionId ? SESSION_ROLE_PANEL_ID : null)
          if (!sessionId) store.set({roleSessionId:''})
        } catch {
          store.toast(roleText('未能切换页面，请从侧栏重新打开对话。','Page unavailable. Reopen the chat from the sidebar.'),'error')
        }
      }
      function SessionRolePage() {
        const st=useWsStore(), id=st.roleSessionId
        return h('div',{className:'dshws-root'},h('div',{className:'dshws-hall'},
          id && id===st.activeSessionId && rolePickerEnabled(st.spaceInfo)
            ? h(SessionRolePicker,{key:id,sessionId:id,page:true})
            : h(RolePage,{title:roleText('本对话角色','Conversation role'),close:()=>selectRolePanel(null),backLabel:roleText('返回对话','Back to chat')},
              roleNotice(roleText('对话已切换或角色功能已停用。','Chat changed or roles disabled.')))))
      }
      function SessionRolePicker({sessionId,page=false}) {
        const tr=roleText, {data,loading,error,refresh}=useRoleCatalog(true,sessionId)
        const [target,choose]=React.useState(null), [query,search]=React.useState('')
        const [notes,editNotes]=React.useState(null)
        const [pending,wait]=React.useState(false),[failure,fail]=React.useState('')
        const mounted=React.useRef(false), submitting=React.useRef(false)
        React.useEffect(()=>{
          mounted.current=true
          const focus=()=>{if(document.visibilityState==='visible')void refresh()}
          if(!page)window.addEventListener?.('focus',focus)
          return ()=>{mounted.current=false;if(!page)window.removeEventListener?.('focus',focus)}
        },[page,refresh])
        React.useEffect(()=>{
          if (!data?.busy || loading || !page) return
          const timer=setTimeout(refresh,3000)
          return ()=>clearTimeout(timer)
        },[data,loading,page,refresh])
        const back=()=>selectRolePanel(null), locked=loading||pending
        const current=data?.session, none=tr('无角色','No role'), active=current?roleName(current.role):none
        const label=tr('角色：','Role: ')+(data?active:loading?tr('读取中…','Loading…'):tr('重试','Retry'))
        async function submit(roleId,revision) {
          if(!page||locked||submitting.current||!data?.enabled||data.busy||store.state.activeSessionId!==sessionId)return
          submitting.current=true;wait(true);fail('')
          try {
            const result=await postJson('/roles',{action:'select',roleId,revision,sessionId})
            if(!result.ok){fail(result.error);return}
            store.set(s=>({roleRefresh:s.roleRefresh+1}))
            if(mounted.current&&store.state.activeSessionId===sessionId&&store.state.roleSessionId===sessionId)back()
            store.toast(roleId?tr('角色将在下次发送时生效','Role applies on your next send'):tr('已取消本对话角色','Role removed from this chat'))
          } finally {submitting.current=false;wait(false)}
        }
        if (!page) return data?.enabled===false || !rolePickerEnabled(store.state.spaceInfo) ? null :
          h('button',{type:'button',className:'dshws-btn dshws-btn-sm dshws-role-pill','data-session-role':true,title:label,onClick:()=>selectRolePanel(sessionId)},h('span',null,label))
        if(notes&&data?.enabled)return h(RoleEditor,{...notes,close:()=>editNotes(null),saved:()=>{
          editNotes(null);store.set(s=>({roleRefresh:s.roleRefresh+1}));store.toast(tr('已保存空间补充','Workspace notes saved'))
        }})
        const rows=(data?.roles||[]).filter(r=>[r.name,r.description,r.expertise,r.id].join(' ').toLowerCase().includes(query.trim().replace(/^@/,'').toLowerCase()))
        const reviewing=target!==null
        return h(RolePage,{title:reviewing?tr('确认角色切换','Review change'):tr('本对话角色','Conversation role'),locked:pending,
          close:reviewing?()=>{choose(null);fail('')}:back,backLabel:reviewing?tr('取消切换','Cancel switch'):tr('返回对话','Back to chat')},
          h('div',{className:'dshws-next-head'},h('strong',null,label),roleButton(tr('刷新','Refresh'),()=>{choose(null);fail('');void refresh()},locked)),
          loading&&h('div',{role:'status'},tr('正在读取…','Loading…')),roleNotice(error||failure),
          data?.enabled===false&&roleNote(tr('角色已暂停，原选择已保留。','Roles paused. Your selection is preserved.')),
          data?.enabled&&h(React.Fragment,null,rolePriority(),
            data.busy&&roleNote(tr('正在回复，结束后可更换角色。','Please wait for this reply to finish before switching.')),
            data.withdrawn&&roleNotice(tr('原角色已撤下，本轮不附加角色。可清除原选择或重新选择。','The previous role is unavailable. Clear the selection or choose another.')),
            reviewing?(target===''?h('div',{className:'dshws-next-actions'},roleButton(tr('确认不使用角色','Confirm no role'),()=>submit('',data.revision),locked||data.busy,true)):
              h(RolePreview,{key:target,roleId:target,spaceId:data.spaceId,sessionId,previous:current?.role,onConfirm:submit,locked:locked||data.busy})):
              h(React.Fragment,null,
                (current||data.withdrawn)&&roleButton(tr('不使用角色','Use no role'),()=>choose(''),locked||data.busy),
                data.roles.length>0&&h('label',{className:'dshws-next-field'},tr('查找角色','Find a role'),h('input',{type:'search',className:'dshws-input',value:query,onChange:e=>search(e.target.value)})),
                !rows.length&&roleNote(data.roles.length?tr('没有匹配项，请更换关键词。','Try another search.'):tr('暂无可选角色，请在大厅的角色库中新建。','No roles available. Create one in the hall.')),
                rows.map(r=>h('div',{key:r.id,className:'dshws-next-row'},h('div',{className:'dshws-role-summary'},h('strong',null,roleName(r)),roleNote(r.description||r.expertise||r.prompt.slice(0,120)),
                  data.roles.some(x=>x.id!==r.id&&x.name===r.name)&&roleNote(r.id)),
                  h('div',{className:'dshws-next-actions'},r.id===current?.roleId?h('details',null,h('summary',null,tr('当前角色','Current role')),h(RoleDetails,{role:current.role})):
                    roleButton(tr('查看并切换','Review switch'),()=>choose(r.id),locked||data.busy),
                    roleButton(tr('编辑本空间补充','Edit workspace notes'),()=>editNotes({role:r,data}),locked)))))),
          pending&&h('div',{role:'status'},tr('正在切换…','Switching…')))
      }
// ws200-transition:start
function TransitionPanel({space,local=false,dirty=false,onChanged}) {
  const id=space?.id || space?.spaceId
  if (!id || id==='main') return null
  return h(TransitionEditor,{key:(local?'local:':'hall:')+id,id,space,local,dirty,onChanged})
}

function TransitionEditor({id,space,local,dirty,onChanged}) {
  const tr=roleText,isolated=space.isolationMode==='isolated'
  const [plan,showPlan]=React.useState(null),[manual,showManual]=React.useState(null)
  const [selection,select]=React.useState([]),[skill,pickSkill]=React.useState('')
  const [pending,setPending]=React.useState(false),[error,report]=React.useState(''),[notice,notify]=React.useState('')
  const [undo,setUndo]=React.useState(null)
  const active=React.useRef(false),working=React.useRef(false),serial=React.useRef(0),draft=React.useRef(dirty)
  const changed=React.useRef(onChanged)
  changed.current=onChanged;draft.current=dirty
  const queue=plan?.state==='queued' || plan?.state==='executing',preview=plan?.state==='preview'
  const locked=dirty || pending || space.archived
  const names=(space.allowedSkills||[]).filter(k=>k && !['*','computer-use','deny:computer-use','dsh-workspace-guide'].includes(k))
  const chosen=names.includes(skill)?skill:names[0]
  const label=mode=>mode==='isolated'?tr('隔离模式','Isolated mode'):tr('普通模式','Normal mode')
  const feedbackText=value=>{
    const parts=String(value||'').split(' / ')
    return tr(parts[0],parts[1]||parts[0])
  }
  const action=(key,text,fn,disabled=false,primary=false)=>h('button',{type:'button',className:'dshws-btn'+(primary?' dshws-btn-primary':''),'data-transition':key,onClick:fn,disabled:!!disabled},text)
  const row=(...children)=>h('div',{className:'ws-transition-row'},...children)
  const note=text=>h('div',{className:'ws-transition-note'},text)
  const list=(title,items)=>items?.length?h('div',null,h('strong',null,title),h('ul',null,items.map((key,i)=>h('li',{key:i},key)))):null
  const clear=()=>{showManual(null);select([]);report('');notify('')}
  const update=async result=>{
    try {await changed.current?.(result)} catch {if (active.current) report(tr('已保存。请重新打开设置查看结果。','Saved. Reopen settings to refresh.'))}
  }
  async function request(kind,body={},background=false) {
    if (local || !active.current || working.current || (draft.current && !['cancel','status'].includes(kind))) return
    const nonce=++serial.current
    if (!background) {working.current=true;setPending(true);report('');notify('')}
    try {
      const result=await panelRequest('/isolation-plan',{...body,action:kind,spaceId:id})
      if (!active.current || nonce!==serial.current) return
      if (!result?.ok) {
        report(feedbackText(result?.error)||tr('未收到结果，请刷新状态。','No result. Refresh status.'))
        if (kind==='commit') showPlan(null)
        if (kind==='account-import' || kind==='skill-replace') clearManual()
        return
      }
      report('')
      if (kind==='account-preview' || kind==='skill-preview') {
        showManual({...result,kind});select([]);return
      }
      if (kind==='account-import' || kind==='skill-replace' || kind==='skill-undo') {
        clearManual()
        if (kind==='account-import') notify(tr(`已导入 ${result.imported} 项授权。`,`Imported ${result.imported} authorizations.`)+(result.needsReload?tr(' 空闲时重载空间后生效。',' Reload when idle to apply.') : ''))
        else {
          setUndo(kind==='skill-replace' && result.backup ? {skill:result.skill,backup:result.backup}:null)
          notify(kind==='skill-undo'?tr('已还原原来的本地技能。','Restored the previous local skill.'):tr('已替换本地技能，可撤销本次替换。','Local skill replaced. You can undo this replacement.'))
        }
        await update(result);return
      }
      if (kind==='status' && result.state==='preview' && !body.planId) return
      if (result.state==='none') {showPlan(null);return}
      showPlan(result)
      if (kind==='preview') {clearManual();setUndo(null)}
      if (result.state==='done' && (kind==='commit' || body.planId)) {
        select([])
        if (!draft.current) await update(result)
      }
    } catch {
      if (active.current && nonce===serial.current) report(tr('连接中断。请先刷新状态，避免重复提交。','Connection lost. Refresh status before retrying.'))
    } finally {
      if (!background && active.current) {working.current=false;setPending(false)}
    }
  }
  function clearManual(){showManual(null);select([])}
  React.useEffect(()=>{
    active.current=true
    if (!local) void request('status',{},true)
    return ()=>{active.current=false;serial.current++}
  },[id,local])
  React.useEffect(()=>{
    if (!queue || local) return
    const timer=setInterval(()=>{void request('status',{planId:plan.planId},true)},5000)
    return ()=>clearInterval(timer)
  },[queue,plan?.planId,local])
  React.useEffect(()=>{if (dirty) {clearManual();if (preview) showPlan(null)}},[dirty,preview])
  const accountList=source=>h('fieldset',null,
    h('legend',null,tr('一次性导入授权','One-time authorization import')),
    source.accounts?.length ? source.accounts.map(item=>h('label',{key:item.id},
      h('input',{type:'checkbox',checked:(queue?source.selectedAccounts||[]:selection).includes(item.id),disabled:!!(locked || queue || !item.migratable),
        onChange:e=>{const on=e.target.checked;select(old=>on?[...new Set([...old,item.id])]:old.filter(k=>k!==item.id))}}),
      item.provider,!item.migratable && tr('（请重新登录）',' (sign in again)')))
      : note(tr('没有可导入的匹配账号。请在空间里单独登录。','No matching account to import. Sign in within the workspace.')),
    note(tr('仅导入勾选项，不覆盖本地账号，也不继续读取主界面凭据。服务商仍可撤销同一授权。','Only selected accounts are imported. Local accounts stay intact; credentials are not synced. The provider may revoke the original grant.')))
  const inbound=plan && [plan.inboundActions?.collab && tr('查阅和委托','read and delegate'),plan.inboundActions?.settings && tr('申请改设置','request settings changes'),plan.showStatus && tr('查看状态','view status')].filter(Boolean)
  const summary=plan && h(React.Fragment,null,
    list(tr('保留独立副本或本地设置','Keep local copies or settings'),plan.conflicts),
    list(tr('无法独立运行，需另行配置','Needs separate configuration'),plan.unavailable),
    list(tr('请在空间内重新授权','Sign in again in the workspace'),plan.reauthorize))
  const heading=h('strong',null,tr('运行方式：','Runtime: '),label(space.isolationMode))
  if (local) return h('section',{className:'ws-transition'},heading,
    note(tr('切换运行方式、导入授权和比较技能版本，请到大厅操作。','Use the hall to switch modes, import authorizations or compare skills.')),
    dirty && note(tr('请先保存或放弃草稿。','Save or discard your draft first.')),
    row(action('hall',tr('去大厅','Open hall'),()=>{store.set({selectedDetailId:id});openHallView('details')},dirty)))
  return h('section',{className:'ws-transition','aria-busy':pending},
    row(heading,!preview && !queue && !manual && action('preview',isolated?tr('预览切回普通模式','Preview normal mode'):tr('预览切换到隔离模式','Preview isolated mode'),()=>request('preview',{isolationMode:isolated?'normal':'isolated'}),locked)),
    dirty && note(tr('请先保存或放弃草稿，再预览或更新。已排队的切换仍可取消。','Save or discard your draft first. Queued changes can still be cancelled.')),
    (preview || queue) && h(React.Fragment,null,
      h('strong',{role:'status'},queue?(plan.state==='executing'?tr('正在复核并切换','Checking and switching'):tr('已排队，当前模式不变','Queued. Current mode is unchanged.')):tr('切换预览','Switch preview'),' · ',label(plan.fromMode),' → ',label(plan.toMode)),
      note(plan.toMode==='isolated'?tr('保留本地账号和可迁移设置。插件、技能、工具和可独立运行的 MCP 改用本地副本。','Keep local accounts and portable settings. Use local copies of plugins, skills, tools and supported MCP servers.'):tr('只恢复来源相同且本地未改动的共享关系。本地账号优先，其他账号仅恢复仍有效的原借用授权。','Restore sharing only for unchanged copies from the original source. Local accounts take priority; only valid prior grants can be reused.')),
      h('div',null,tr('切换后，其他空间可：','Other workspaces can: '),inbound.length?inbound.join(tr('、',', ')):tr('不开放','no access')),
      note(tr('对外权限和中枢、台账开关不变。执行前会复查并备份。如条件变化，计划取消。','Outbound permissions and companion settings stay unchanged. The hall rechecks and backs up before switching. Changed conditions cancel the plan.')),
      plan.willStop && h('strong',null,tr('执行时会停止这个空间，完成后需手动打开。','This stops the workspace. Open it again after the switch.')),
      summary,plan.toMode==='isolated' && accountList(plan),
      row(preview && action('commit',plan.busy?tr('空闲后执行','Switch when idle'):tr('确认切换','Confirm switch'),()=>request('commit',{planId:plan.planId,accounts:selection,whenIdle:!!plan.busy}),locked,true),
        plan.state!=='executing' && action('cancel',queue?tr('取消排队','Cancel queued switch'):tr('取消','Cancel'),()=>request('cancel',{planId:plan.planId}),pending),
        queue && action('status',tr('刷新状态','Refresh status'),()=>request('status',{planId:plan.planId}),pending))),
    plan && !preview && !queue && !manual && h('div',{role:'status'},plan.state==='done'?tr('已切换至','Switched to ')+label(plan.toMode):feedbackText(plan.reason),plan.state==='done' && summary),
    !preview && !queue && isolated && !manual && row(
      action('account-preview',tr('选择要导入的账号','Choose accounts to import'),()=>request('account-preview'),locked),
      names.length>0 && h('select',{className:'dshws-select','aria-label':tr('本地技能','Local skill'),value:chosen,disabled:!!locked,onChange:e=>pickSkill(e.target.value)},names.map(name=>h('option',{value:name,key:name},name))),
      chosen && action('skill-preview',tr('查看技能差异','Compare skill'),()=>request('skill-preview',{skill:chosen}),locked)),
    manual?.kind==='account-preview' && h(React.Fragment,null,accountList(manual),
      row(action('account-import',tr('导入勾选的授权','Import selected grants'),()=>request('account-import',{planId:manual.planId,accounts:selection}),locked || !selection.length,true),action('dismiss',tr('取消','Cancel'),clear,pending))),
    manual?.kind==='skill-preview' && h(React.Fragment,null,
      h('strong',null,manual.skill,manual.modified?tr('：本地有修改',' · locally edited'):tr('：与来源比较',' · compare with source')),
      manual.diff?.length ? h('ul',{className:'ws-transition-diff'},manual.diff.map(({file,change})=>h('li',{key:file},
        h('span',null,({add:tr('新增','Add'),modify:tr('修改','Change'),delete:tr('删除','Delete')})[change]),h('code',null,file)))):note(tr('内容一致，无需替换。','Contents match. No replacement needed.')),
      manual.excerpt && h('div',null,note(tr(`SKILL.md 从第 ${manual.excerpt.line} 行起的差异节选`,`SKILL.md changes starting at line ${manual.excerpt.line}`)),
        h('div',{className:'ws-transition-compare'},[[tr('本地','Local'),manual.excerpt.before],[tr('来源','Source'),manual.excerpt.after]].map(([title,body])=>
          h('div',{key:title},h('strong',null,title),h('pre',null,body||tr('（空）','(empty)')))))),
      row(action('dismiss',tr('保留本地','Keep local'),clear,pending,true),!!manual.diff?.length && action('skill-replace',tr('备份并替换','Back up and replace'),()=>request('skill-replace',{planId:manual.planId,skill:manual.skill}),locked))),
    notice && h('div',{role:'status'},notice),
    undo && isolated && !manual && !queue && !preview && row(action('skill-undo',tr('撤销替换：','Undo replacement: ')+undo.skill,()=>request('skill-undo',undo),locked)),
    error && row(h('span',{role:'alert'},error),!queue && action('status',tr('刷新状态','Refresh status'),()=>request('status'),pending)))
}
// ws200-transition:end
      // One editor in the Hall and in the web Host. The only durable draft is a successful PATCH.
      function CompanionFields({value,onChange,companions,readOnly=false,onManage}) {
        const tr=roleText
        return h('div',{className:'ws2-companions'},['hub','ledger'].map(key=>{
          const item=companions?.[key], ready=item?.available===true, enabled=ready&&value?.features?.[key]==='external'
          const title=key==='hub'?tr('会话中枢','Session Axis'):tr('项目台账','Project ledger')
          const target=key==='hub'?'https://www.npmjs.com/package/dsh-session-axis':'https://github.com/18477514055/dsh-ledger-memory/releases'
          return h('div',{key,className:'ws2-actions'},
            h('label',null,h('input',{type:'checkbox','data-companion':key,disabled:readOnly||!ready,checked:enabled,onChange:e=>onChange({...value,features:{...value.features,[key]:e.target.checked?'external':'off'}})}),title),
            h('span',{className:'dshws-next-muted'},ready?`${item.id} · ${item.version}`:item?.reason==='unverified'?tr('安装来源待核验','Unverified installation'):tr('尚未检测到可信安装','Verified package not found')),
            readOnly?roleButton(tr('前往功能设置','Manage feature'),onManage):!ready&&h('a',{href:target,rel:'noreferrer noopener',target:'_blank'},tr('查看正式发行版','View releases')))
        }))
      }
      function SettingsChoice({items,selected,title,onChange}) {
        const map=new Map()
        for(const row of items.filter(Boolean)){
          const id=typeof row==='string'?row:row.id||row.name
          if(id)map.set(id,{id,label:row.label||row.title||id,desc:row.description||row.desc||id,disabled:!!row.disabled})
        }
        for(const id of selected)if(!map.has(id))map.set(id,{id,label:id,desc:roleText('已保存 · 当前未在目录中找到','Saved · not in the current catalog')})
        return h(AssetChoices,{items:[...map.values()],selected,title,onChange,empty:roleText('没有可选项目','No available entries')})
      }
      function DetailsWorkspaceView({onBack}){
        const st=useWsStore(), tr=roleText, id=st.selectedDetailId || st.spaces.find(s=>!s.archived)?.id || st.spaces[0]?.id || 'main'
        return h('div',{className:'ws2-details'},h('div',{className:'ws2-actions'},
          h('label',null,tr('管理对象','Manage'),h('select',{className:'dshws-select',value:id,onChange:e=>store.set({selectedDetailId:e.target.value})},
            h('option',{value:'main'},t('mainView')),st.spaces.map(s=>h('option',{key:s.id,value:s.id},s.name+(s.archived?tr('（已归档）',' (archived)'):'')))))),
          id==='main'?h(MainInstanceEditor):h(WorkspaceEditor,{id,key:id,local:false}))
      }
      function MainInstanceEditor(){
        const [section,select]=React.useState('policy')
        const standalone=window.__DSH_INDEPENDENT_HALL__ || window.dshHallShell?.kind==='hall'
        return h('div',{className:'ws2-edit'},h('div',{className:'ws2-actions'},
          roleButton(roleText('增强与指南','Features & guide'),()=>select('policy'),false,section==='policy'),
          roleButton(roleText('上下文与用户指令','Context & instructions'),()=>select('context'),false,section==='context')),
          section==='policy'?h(InstancePolicyPanel,{spaceId:'main',request:panelRequest}):standalone?
            h('div',{className:'ws2-actions'},roleText('主界面上下文只在主端生效。请在主界面的「空间设置」中查看。','View this context in Instance settings in the main app.'),
              window.dshHallShell?.main&&roleButton(roleText('打开主界面','Open main app'),()=>shellAction(shell=>shell.main('start')))):
            h(ContextEditorPanel,{}))
      }
      function SpaceSettingsPanel(){
        const st=useWsStore(),id=st.spaceInfo?.spaceId||st.spaceInfo?.record?.id
        React.useEffect(()=>{store.set({entrySettingsOpen:true});return()=>store.set({entrySettingsOpen:false})},[])
        React.useEffect(()=>{if(!id)void refreshSpaceInfo()},[id])
        return h('div',{className:'dshws-root wsa-root'},id?h(WorkspaceEditor,{key:id,id,local:true}):h('div',{role:'status'},roleText('读取当前空间…','Loading workspace…')),h(PromptModal,{owner:'space-settings'}))
      }
      function settingsDiff(before,draft){
        const diff={}, changed=(a,b)=>JSON.stringify(a)!==JSON.stringify(b)
        for(const k of ['name','primaryDir','extraDirs','keepAlive','webPort','allowedGroups','plugins','allowedSkills','allowedLocalTools','sharedPluginData','guideSkillExtra'])if(changed(before[k],draft[k])){
          const next=k==='extraDirs'?[...new Set(draft[k].map(x=>x.trim()).filter(Boolean))]:draft[k]
          if(changed(before[k],next))diff[k]=next
        }
        for(const k of ['models','context','isolationOptions']){
          const sub=Object.fromEntries(Object.entries(draft[k]||{}).filter(([key,v])=>changed(before[k]?.[key],v)))
          if(Object.keys(sub).length)diff[k]=sub
        }
        const policy=policyFieldsPatch(before.instancePolicy,draft.instancePolicy,false)
        if(Object.keys(policy).length)diff.instancePolicy=policy
        if(Object.keys(draft.envChanges||{}).length)diff.envChanges=draft.envChanges
        return diff
      }
      function WorkspaceEditor({id,local}) {
        const st=useWsStore(),tr=roleText
        const [section,select]=React.useState('overview'),[draft,set]=React.useState(null),[base,remember]=React.useState(null)
        const [companions,provider]=React.useState(null),[error,fail]=React.useState(''),[busy,wait]=React.useState(false),[message,hint]=React.useState('')
        const [catalog,library]=React.useState({}),[tri,groups]=React.useState({}),[sync,showSync]=React.useState(false),[tpl,review]=React.useState(false)
        const [inventory,track]=React.useState({}),[providers,listProviders]=React.useState([])
        const matrix=tri.groups || [],generation=React.useRef(0),readSeq=React.useRef(0)
        const [envKey,keyEdit]=React.useState(''),[envValue,valueEdit]=React.useState(''),[portText,portEdit]=React.useState('')
        const alive=React.useRef(false),locked=React.useRef(false)
        const row=st.spaces.find(s=>s.id===id), safe=local&&st.spaceInfo?.safeMode
        const refresh=()=>local?refreshSpaceInfo():refreshMainData()
        function install(data){
          if(!alive.current)return
          const rec=data.record
          if(rec?.id!==id)return fail(tr('无法读取空间设置','Could not read workspace settings'))
          remember(rec);set(rec);provider(data.companions);portEdit(String(rec.webPort||''));keyEdit('');valueEdit('')
        }
        async function load(){
          const seq=++readSeq.current
          fail('');const r=await panelRequest('/workspace-settings?id='+encodeURIComponent(id))
          if(!alive.current||seq!==readSeq.current)return
          if(!r.ok || r.record?.id!==id){set(null);return fail(r.error||tr('无法读取空间设置','Could not read workspace settings'))}
          install(r)
        }
        function fetchCatalog(){
          const seq=++generation.current
          void panelRequest(local?'/main-catalog':'/catalog').then(r=>{if(alive.current&&generation.current===seq){if(r.ok)library(r);else fail(r.error)}})
          if(local)void panelRequest('/tools/tristate').then(r=>{if(alive.current&&generation.current===seq&&r.ok)groups(r)})
        }
        React.useEffect(()=>{alive.current=true;void load();fetchCatalog();return()=>{alive.current=false}},[id])
        const button=(text,action,disabled=false,attrs={})=>h('button',{type:'button',className:'dshws-btn',disabled:disabled||busy,onClick:action,...attrs},text)
        if(!draft)return error?h('div',{role:'alert'},error,button(tr('重试','Retry'),load)):h('p',{role:'status'},tr('读取空间设置…','Loading workspace settings…'))
        const p=draft.instancePolicy, isolated=draft.isolationMode==='isolated',m=draft.models||{}
        const delta=settingsDiff(base,draft),count=Object.keys(delta).length,dirty=!!count||!validWebPort(portText)
        const readOnly=!!(safe||draft.archived),blocked=dirty||busy
        const pendingNote=()=>dirty&&note(tr('此项单独生效。请先保存或放弃当前修改。','This action is separate. Save or discard the draft first.'))
        function patch(fields){set(old=>({...old,...fields}));hint('')}
        function env(k,v){
          const key=k.trim(), changes={...draft.envChanges}
          if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)||/^(?:__proto__|constructor|prototype|DSH_|NODE_OPTIONS|ELECTRON_)/i.test(key))return fail(tr('变量名无效或受保护。','Invalid or protected variable name.'))
          if(v!=null&&/(secret|password|token|credential|api_?key|private_?key)/i.test(key))return fail(tr('凭据请改用账号授权。','Use account authorization for credentials.'))
          if(v===undefined || v===null&&!base.envKeys.includes(key))delete changes[key]
          else changes[key]=v
          patch({envChanges:changes});fail('');keyEdit('');valueEdit('')
        }
        async function reconcile(result){
          if(!alive.current)return
          if(local && result?.needsReload)store.set({needsReload:true})
          fetchCatalog()
          await Promise.all([load(),refresh()])
        }
        async function standaloneAction(route,body={}){
          if(locked.current||blocked||readOnly)return
          locked.current=true;wait(true);fail('');hint('')
          try{
            const result=await panelRequest(route,body)
            if(!alive.current)return
            if(!result.ok || route==='/mcp/sync'&&!result.synced?.ok)return fail(result.error||result.synced?.error||tr('同步失败','Sync failed'))
            await reconcile(result)
            if(alive.current)hint(result.needsReload?tr('已更新，请在空闲时重载空间。','Updated. Reload when idle.'):tr('已更新','Updated'))
          }finally{locked.current=false;if(alive.current)wait(false)}
        }
        async function save(){
          if(locked.current||readOnly||!dirty)return
          if(!validWebPort(portText))return fail(portError())
          locked.current=true;wait(true);fail('');hint('')
          try{
            const result=await panelRequest('/workspace-settings',{id,patch:delta})
            if(!alive.current)return
            if(!result.ok)return fail(result.error)
            install(result);fetchCatalog();void refresh()
            if(local&&result.needsReload)store.set({needsReload:true})
            hint(!result.live?tr('已保存。空间未启动，运行效果待验证。','Saved offline. Runtime not verified.'):result.needsReload?tr('已保存。部分设置下次启动生效。','Saved. Some settings apply on next start.'):tr('已保存','Saved'))
          }finally{locked.current=false;if(alive.current)wait(false)}
        }
        const sections=[['overview','概览','Overview'],['policy','权限与功能','Access & features'],['models','模型与账号','Models & accounts'],['plugins','插件','Plugins'],['mcp','MCP 服务器','MCP servers'],['skills','技能','Skills'],['local','轻量工具','Local tools'],['tools','工具门控','Tool access'],['dirs','工作目录','Folders'],['context','上下文与指南','Context & guide'],['data','插件配置与数据','Plugin data'],['resources','资源中心','Resources'],['transition','运行方式','Runtime mode'],['environment','环境变量','Environment'],['about','维护与诊断','Maintenance']]
        const text=(title,value,change,multi=false)=>h('label',{className:'ws2-field'},title,h(multi?'textarea':'input',{className:'dshws-input',rows:multi?5:undefined,value:value??'',onChange:e=>change(e.target.value)}))
        const check=(title,checked,change,disabled=false)=>h('label',null,h('input',{type:'checkbox',checked:!!checked,disabled,onChange:e=>{if(!disabled)change(e.target.checked)}}),title)
        const note=message=>h('p',{className:'dshws-next-muted'},message)
        const actions=(...kids)=>h('div',{className:'ws2-actions'},...kids)
        const lockedIds=Object.values(companions||{}).filter(c=>c.available).map(c=>c.id)
        const exclusive=new Set((catalog.exclusivePlugins||[]).map(x=>x.name))
        const normal=rows=>(rows||[]).filter(x=>x&&!lockedIds.includes(x.id||x.name||x)&&!exclusive.has(x.id||x.name||x))
        const mainSection=(kind,...kids)=>h('section',{className:'wsa-block','data-main-kind':kind},...kids)
        const linked=new Set((local?st.spaceInfo?.sharing:row?.sharing)?.linked||[])
        const choice=(key,title,items)=>h(SettingsChoice,{key,items,selected:draft[key]||[],title,onChange:next=>patch({[key]:next})})
        const group=(names,on)=>{const s=new Set(draft.allowedGroups);for(const name of names)on?s.add(name):s.delete(name);patch({allowedGroups:[...s]})}
        const privatePanel=kind=>local?h(PrivatePanel,{key:kind,kind,lang:st.lang,safe:readOnly,onChanged:r=>{
          if(!alive.current)return
          if(['mcp','local_tool'].includes(kind)&&Array.isArray(r.items))track(old=>({...old,[kind]:{...old[kind],[r.online?'online':'local']:r.items.map(x=>x.name)}}))
          if(r.needsReload)store.set({needsReload:true})
          if(r.action!=='list'){fetchCatalog();void refresh()}
        },renderAccess:item=>{
          const code=kind==='mcp'?'mcp:'+item.name:kind==='local_tool'?'tool:'+item.name:null
          const wild=draft.allowedGroups.includes('*')||kind==='mcp'&&draft.allowedGroups.includes('mcp:*')
          return code&&check(wild?tr('通配放行','Wildcard access'):tr('允许对话使用','Allow in chats'),wild||draft.allowedGroups.includes(code),yes=>group([code],yes),wild)
        }}):note(tr('本空间专属安装和账号操作需从该空间内执行。','Manage private installations and accounts inside this workspace.'))
        function leftover(kind,mainServers){
          const parts=inventory[kind],mcp=kind==='mcp'
          if(!local||!parts?.online||!parts.local||readOnly)return null
          const seen=new Set([...parts.online,...parts.local])
          const grants=draft.allowedGroups.filter(key=>mcp?key.startsWith('mcp:')&&key!=='mcp:*'&&!mainServers.has(key)&&!seen.has(key.slice(4)):key.startsWith('tool:spacejs_')&&!seen.has(key.slice(5)))
          return grants.length>0&&h('section',{className:'wsa-block','data-saved-access':kind},h('h3',null,tr('清单外的授权','Permissions outside the catalog')),
            note(tr('撤下扩展不会删除授权。同名扩展可能复用它；不再需要时请撤销并保存。','Removing an extension keeps its grant. Revoke and save to prevent reuse by name.')),
            grants.map(key=>h('div',{className:'wsa-row',key},h('code',null,key),button(tr('撤销授权','Revoke access'),()=>group([key],false)))))
        }
        const maintain=()=>local?actions(button(tr('增量套用模板','Apply template'),()=>review(true),blocked),button(tr('存为模板','Save as template'),async()=>{
          const name=await store.prompt({owner:'space-settings',title:tr('存为模板','Save as template'),defaultValue:draft.name});if(!name)return
          const result=await panelRequest('/save-as-template',{name});if(!result.ok)fail(result.error);else hint(tr('模板已保存','Template saved'))
        },blocked)):h(WorkspaceOperations,{cur:{...row,...draft},dirty:blocked,onApply:()=>review(true)})
        const monitor=focus=>{store.set({monitorSpaceId:id,monitorFocus:focus});if(local)openHallView('events');else goHall('events',{monitorSpaceId:id,monitorFocus:focus})}
        function modelFields(){
          const localIds=new Set(providers.map(x=>x.id)), available=(catalog.models||[]).filter(x=>x&&!localIds.has(x.provider||x.key?.split('/')[0]))
          const privateModels=providers.flatMap(provider=>(provider.models||[]).map(x=>({...x,provider:provider.id,key:provider.id+'/'+x.id})))
          const props={assetRows:true,selected:m.allowed||[],defaultModel:m.defaultModel,allowSubagentOther:m.allowSubagentOtherModels,subagentSelected:m.subagentAllowedModels,onChange:models=>patch({models})}
          return h(React.Fragment,null,
            mainSection('model',h('h3',null,tr('从主界面选择模型','Choose models from the main app')),h(ModelWhitelistEditor,{...props,models:available,privateIds:localIds})),
            privateModels.length>0&&h(ModelWhitelistEditor,{...props,privateOnly:true,models:privateModels}),
            local?h(React.Fragment,null,pendingNote(),h('fieldset',{disabled:blocked||readOnly,className:'ws2-provider-guard'},
              h(LocalProviders,{disabled:blocked||readOnly,onList:listProviders,onChanged:reconcile,onBusyChange:value=>{locked.current=value;if(alive.current)wait(value)}}))):note(tr('账号授权在空间内单独完成。','Authorize accounts inside the workspace.')))
        }
        function mcpFields(){
          const servers=new Map(), grants=draft.allowedGroups, wildcard=grants.includes('*')||grants.includes('mcp:*')
          const observed=matrix.filter(g=>g.kind==='mcp'), known=Array.isArray(catalog.mainMcps)
          for(const server of [...(catalog.mainMcps||[]),...(catalog.mcp?.servers||[]),...observed]){
            const name=server.server||server.name||server.groupId?.slice(4), key='mcp:'+name
            if(!name||name==='*'||(!servers.has(key)&&(catalog.directMcpServers?.[name]||known&&observed.includes(server))))continue
            servers.set(key,{...servers.get(key),...server,groupId:key,server:name,l2Allowed:wildcard||grants.includes(key)})
          }
          const line=s=>{
            const code=s.groupId, selected=wildcard||grants.includes(code), connected=s.connected===true
            const cause=s.disconnectedReason||s.description||tr('未确认连接','Connection not verified')
            return h('div',{className:'wsa-row',key:code,'data-group':code,'data-selected':selected},
              check(s.server,selected,v=>group([code],v),wildcard),
              h('span',{className:'wsa-body'},connected?tr('已连接','Connected'):cause),
              h('span',{className:'wsa-count'},(s.toolCount??s.tools?.length??0)+tr(' 个工具',' tools')),
              local&&!isolated&&!connected&&s.hasConfig&&selected&&!catalog.directMcpServers?.[s.server]&&button(tr('导入直连','Import direct'),()=>standaloneAction('/direct-mcp/add',{serverName:s.server}),blocked))
          }
          return h(React.Fragment,null,mainSection('mcp',h('h3',null,tr('从主界面选择 MCP 服务器','Choose MCP servers from the main app')),
            isolated?note(tr('隔离模式不连接主界面共享 MCP 池。已有连接器开关保持不变。','Isolated mode does not use the shared MCP pool. Existing connector switches are preserved.')):
              local&&actions(button(tr('刷新并同步共享 MCP 池','Refresh and sync shared MCP pool'),()=>standaloneAction('/mcp/sync'),blocked),pendingNote()),
            !isolated&&tri.proxyCatalogReady===false&&note(tr('共享 MCP 代理暂未连通。此处为配置清单。','The shared MCP proxy is offline. Showing configured servers.')),
            h(GroupList,{rows:[...servers.values()],renderRow:line})),
            local&&h(ResourceCenterPanel,{inlineMcp:true,spaceId:id,request:panelRequest,spaces:st.spaces,onManageResources:()=>select('resources'),onChanged:fetchCatalog}),
            privatePanel('mcp'),leftover('mcp',servers),local&&!isolated&&h(ServiceFacts,{services:st.spaceInfo?.mcpProxy?.services}))
        }
        function toolFields(){
          const grants=draft.allowedGroups, wildcard=grants.includes('*'), plugins=wildcard||grants.includes('plugin:*')
          const keys=[...new Set(['builtin:core','builtin:shell','builtin:filesystem','builtin:skills','builtin:subagent','plugin:dsh-isolated-workspaces',
            ...draft.plugins.map(x=>'plugin:'+x),...matrix.map(x=>x.groupId),...grants.map(x=>x.replace(/^deny:plugin:/,'plugin:'))])]
          function list(kind){
            const rows=keys.filter(x=>x?.startsWith(kind+':')&&x!==kind+':*').map(key=>({...matrix.find(x=>x.groupId===key),groupId:key,
              l2Allowed:key==='plugin:dsh-isolated-workspaces'||(!grants.includes('deny:'+key)&&(wildcard||grants.includes(kind+':*')||grants.includes(key)))}))
            return h(GroupList,{rows,renderRow:g=>{
              const key=g.groupId, own=key==='plugin:dsh-isolated-workspaces', plugin=kind==='plugin'
              const held=wildcard||grants.includes(kind+':*'), denied=grants.includes('deny:'+key)
              const on=own||(!denied&&(held||grants.includes(key)))
              function toggle(yes){
                const next=new Set(grants);next.delete('deny:'+key)
                if(!yes){next.delete(key);if(plugin)next.add('deny:'+key)}
                else if(!held)next.add(key)
                patch({allowedGroups:[...next]})
              }
              return h('div',{className:'wsa-row',key,'data-group':key,'data-selected':on},
                check(h('span',null,key),on,toggle,own||!plugin&&held),h('span',{className:'wsa-body'},g.description||g.tools?.slice(0,4).join(' · ')),
                h('span',{className:'wsa-count'},(g.toolCount??g.tools?.length??0)+tr(' 个工具',' tools')))
            }})
          }
          return h(React.Fragment,null,button(tr('诊断工具为何不可用','Diagnose missing tools'),()=>monitor('tools'),dirty),
            h('h3',null,tr('内置工具组','Built-in groups')),list('builtin'),h('h3',null,tr('本空间插件工具组','Workspace plugin groups')),
            check(tr('默认放行已加载插件工具（不含 MCP）','Allow loaded plugin tools by default (excludes MCP)'),plugins,v=>patch({allowedGroups:grants.filter(k=>!['plugin:*','policy:explicit-plugins'].includes(k)).concat(v?'plugin:*':'policy:explicit-plugins')}),wildcard),list('plugin'),
            local&&pendingNote(),local&&h('fieldset',{className:'ws2-provider-guard',disabled:blocked||readOnly},h(HallPanel,{page:'capabilities',onChanged:reconcile})))
        }
        function pluginData(){
          const sharing=local?st.spaceInfo?.sharing:row?.sharing, problems=sharing?.blocked||[]
          const reasons={private:tr('保留本地目录','Local folder kept'),'other-link':tr('非本空间受管联接','Unmanaged link'),missing:tr('未联接','Not linked'),unsupported:tr('不适用','Not applicable'),failed:tr('联接失败','Link failed')}
          const fixed=new Set([...lockedIds,...(catalog.bridgeManagedPlugins||[]),...exclusive])
          const available=(catalog.plugins||[]).filter(x=>!fixed.has(x.id||x))
          const saved=draft.sharedPluginData||[]
          return h(React.Fragment,null,pendingNote(),actions(button(tr('选择要导入的配置','Choose settings to import'),()=>showSync(true),blocked,{'data-sync-entry':true}),
            isolated&&button(tr('刷新物理插件副本','Refresh plugin copies'),()=>standaloneAction(local?'/refresh-isolated-assets':'/spaces/refresh-isolated-assets',local?{}:{id}),blocked)),
            isolated?note(tr('隔离空间使用独立配置。','Isolated workspaces keep their own settings.')):h(React.Fragment,null,
              h('div',{role:'status'},sharing?tr('实际已联接：','Linked folders: ')+linked.size+tr('，未联接：',' · Not linked: ')+problems.length:tr('实际联接状态未核实。','Live link status not verified.')),
              problems.length>0&&note(problems.map(x=>x.id+' ('+(reasons[x.reason]||reasons.missing)+')').join(' · ')),
              h(SettingsChoice,{items:available,title:tr('共用的插件数据','Shared plugin data'),selected:saved.filter(x=>!fixed.has(x)),onChange:items=>patch({sharedPluginData:[...items,...saved.filter(x=>fixed.has(x))]})})))
        }
        function runtimeFacts(){
          const info=local?st.spaceInfo:null, ports=info?.record?.isolatedPorts || row?.isolatedPorts || {}, credentials=info?.services?.credentialsSummary
          return h(React.Fragment,null,isolated&&Object.entries(ports).map(([key,port])=>h('code',{key},key+' → 127.0.0.1:'+port)),
            credentials&&note((credentials.isolatedLocalOnly?tr('仅使用本空间私有凭据','Workspace credentials only'):tr('空间凭据优先','Workspace credentials first'))+tr(' · 本地引用 ',' · Local references ')+(credentials.localRefKeys?.length||0)))
        }
        function content(){
          switch(section){
            case 'overview':return h(React.Fragment,null,
              note([draft.name,isolated?tr('隔离','Isolated'):tr('普通','Normal'),draft.archived?tr('已归档','Archived'):local?tr('运行中','Running'):row?.runtime?.state||tr('未核实','Unknown')].join(' · ')),
              text(tr('名称','Name'),draft.name,name=>patch({name})),check(tr('长期常驻','Keep running'),draft.keepAlive,keepAlive=>patch({keepAlive})),
              h(WorkspacePortField,{value:portText,change:v=>{portEdit(v);if(validWebPort(v))patch({webPort:Number(v)})}}),
              note(draft.primaryDir),actions(button(tr('编辑工作目录','Edit folders'),()=>select('dirs')),button(tr('查看监测记录','View diagnostics'),()=>monitor('overview'),dirty)),maintain())
            case 'policy':return h(PolicyFields,{value:p,onChange:instancePolicy=>patch({instancePolicy}),isolationMode:draft.isolationMode,companions,disabled:readOnly||busy})
            case 'models':return modelFields()
            case 'plugins':return h(React.Fragment,null,h(CompanionFields,{value:p,companions,readOnly:true,onManage:()=>select('policy')}),
              mainSection('plugin',h(PluginCardSelector,{plugins:normal(catalog.plugins),selected:normal(draft.plugins),title:tr('选择主端插件','Select main plugins'),onChange:items=>patch({plugins:[...items,...draft.plugins.filter(x=>lockedIds.includes(x)||exclusive.has(x))]})})),privatePanel('plugin'))
            case 'mcp':return mcpFields()
            case 'skills':{
              const special=['computer-use','deny:computer-use','dsh-workspace-guide'],allowed=draft.allowedSkills||[]
              return h(React.Fragment,null,mainSection('skill',h(SettingsChoice,{items:(catalog.skills||[]).filter(x=>!special.includes(x.name||x)),selected:allowed.filter(x=>!special.includes(x)),title:tr('选用技能','Choose skills'),onChange:items=>patch({allowedSkills:[...items,...allowed.filter(x=>special.includes(x))]})}),
                check(tr('电脑操作说明跟随官方设置，不授予应用访问权限','Follow official computer-use setting; does not grant access'),!allowed.includes('deny:computer-use'),v=>patch({allowedSkills:allowed.filter(x=>x!=='deny:computer-use').concat(v?[]:['deny:computer-use'])}))),privatePanel('skill'))}
            case 'local':return h(React.Fragment,null,mainSection('local_tool',choice('allowedLocalTools',tr('选用轻量工具','Choose tools'),catalog.localTools||[])),privatePanel('local_tool'),leftover('local_tool'))
            case 'tools':return toolFields()
            case 'dirs':return h(React.Fragment,null,text(tr('主目录','Primary folder'),draft.primaryDir,primaryDir=>patch({primaryDir})),
              button(tr('选择目录','Choose folder'),async()=>{const v=await pickDirectory(draft.primaryDir,tr('选择目录','Choose folder'));if(v)patch({primaryDir:v})}),
              text(tr('附加目录，每行一个','Additional folders, one per line'),draft.extraDirs.join('\n'),v=>patch({extraDirs:v.split(/\r?\n/)}),true))
            case 'context':return h(React.Fragment,null,text(tr('空间工作说明','Workspace instructions'),draft.context.spacePrompt,spacePrompt=>patch({context:{spacePrompt}}),true),text(tr('指南补充','Guide additions'),draft.guideSkillExtra,guideSkillExtra=>patch({guideSkillExtra}),true),local&&h('details',null,h('summary',null,tr('会话与来源设置','Session & source settings')),h(ContextEditorPanel,{initialSessionId:st.activeSessionId})))
            case 'data':return pluginData()
            case 'resources':return h(React.Fragment,null,h(ResourceCenterPanel,{request:panelRequest,spaceId:id,spaces:st.spaces,onChanged:fetchCatalog}),h(ConfigSyncPanel,{request:panelRequest,spaceId:id,spaces:st.spaces?.length?st.spaces:[{id,name:draft.name}]}))
            case 'environment':return h(React.Fragment,null,note(tr('不显示已保存的值。密钥请用账号授权，不写入环境变量。','Saved values are hidden. Use account authorization for secrets.')),[...new Set([...draft.envKeys,...Object.keys(draft.envChanges||{})])].map(k=>h('div',{key:k,className:'ws2-actions'},h('code',null,k),draft.envChanges?.[k]===null?actions(tr('待移除','To remove'),button(tr('撤回移除','Undo removal'),()=>env(k,undefined))):button(tr('移除','Remove'),()=>env(k,null)))),text(tr('名称','Variable'),envKey,keyEdit),text(tr('新值','New value'),envValue,valueEdit),button(tr('加入本次修改','Stage change'),()=>env(envKey,envValue),!envKey.trim()))
            case 'transition':return h(TransitionPanel,{space:draft,local,dirty,onChanged:()=>{void load();void refresh()}})
            case 'about':return h(React.Fragment,null,h('code',null,id),runtimeFacts(),note(tr('台账项目由外置插件按当前对话判定。','The external ledger resolves the project for each session.')),maintain(),
              actions(button(tr('诊断','Diagnostics'),()=>monitor('overview'),dirty),!local&&button(tr('体检','Run checks'),()=>goHall('doctor',{selectedDetailId:id}),dirty)),
              local&&studioEnabled(st.spaceInfo)&&h(StudioContent,{local:true}),local&&h(ServiceFacts,{services:st.spaceInfo?.mcpProxy?.services}))
          }
        }
        return h('div',{className:'ws2-edit','data-workspace-editor':id},
          local&&st.needsReload&&reloadNotice(true),
          h('div',{className:'ws2-savebar'},h('div',null,h('strong',null,draft.name+' · '+count+tr(' 项未保存',' unsaved')),note(tr('切换栏目保留修改，离开页面即放弃。安装和授权单独生效。','Edits persist across sections, not after leaving. Installation and authorization are separate.'))),
            actions(button(tr('放弃','Discard'),()=>{install({record:base,companions});hint('');fail('')},!dirty,{'data-ws-discard':true}),button(busy?tr('保存中…','Saving…'):tr('保存设置','Save settings'),save,!dirty||readOnly,{'data-ws-save':true,className:'dshws-btn dshws-btn-primary'}))),
          error&&h('div',{role:'alert'},error,button(tr('刷新清单','Refresh catalog'),()=>{fail('');fetchCatalog()})),message&&h('div',{role:'status'},message),
          h('div',{className:'ws2-columns'},h('nav',{'aria-label':tr('空间设置','Workspace settings')},sections.map(([key,zh,en])=>button(tr(zh,en),()=>{select(key);hint('')},false,{key,'data-section':key,'aria-current':section===key?'page':undefined}))),
            h('section',{className:'ws2-section'},h('h2',null,tr(...sections.find(x=>x[0]===section).slice(1))),draft.archived?maintain():h('fieldset',{disabled:busy||readOnly,key:section},content()))),
          tpl&&h(ApplyTemplateModal,{open:true,spaceId:id,spaceName:draft.name,endpoint:local?'/apply-template':'/spaces/apply-template',onClose:()=>review(false),onApplied:()=>{review(false);void load();void refresh()}}),
          sync&&h(PluginConfigSyncModal,{spaceId:local?undefined:id,spaceName:draft.name,linked,onClose:()=>showSync(false),onDone:r=>{if(local&&r.needsReload)store.set({needsReload:true});void refresh()}}))
      }
      function SessionQuickTools(props) {
        var st = useWsStore()
        var _dirsOpen = React.useState(false)
        var dirsOpen = _dirsOpen[0], setDirsOpen = _dirsOpen[1]
        var sid = (props && props.sessionId) || ''
        React.useEffect(function () {
          if (sid && sid !== store.state.activeSessionId) {
            store.set({ activeSessionId: sid })
          }
        }, [sid])
        if (st.mode !== 'space') return null
        var record = st.spaceInfo && st.spaceInfo.record
        var primaryDir = record?.primaryDir || st.spaceInfo?.primaryDir || ''
        var extraDirs = record?.extraDirs || st.spaceInfo?.extraDirs || []
        var dirCount = (primaryDir ? 1 : 0) + extraDirs.length

        function copyDir(p) {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(p).then(function () { store.toast(roleText('已复制路径', 'Path copied')) }).catch(function () {})
          }
        }

        function addExtraDirQuick() {
          if (!record) return store.toast(roleText('请等待空间配置加载完成', 'Wait for workspace settings to load.'), 'error')
          void pickDirectory(primaryDir, roleText('添加工作空间附加目录', 'Add a workspace directory')).then(function (p) {
            if (!p) return
            if (p === primaryDir || extraDirs.indexOf(p) >= 0) {
              store.toast(roleText('该目录已在空间目录列表中', 'This directory is already in the workspace.'))
              return
            }
            var next = extraDirs.concat([p])
            void postJson('/space-settings', { patch: { extraDirs: next } }).then(function (r) {
              store.toast(r.ok ? roleText('已添加附加目录（下次重载生效沙箱，目录清单已更新）', 'Extra directory added. The list is up to date; reload the workspace to apply sandbox permissions.') : r.error)
              void refreshSpaceInfo()
            })
          })
        }

        function removeExtraDirQuick(target) {
          var next = extraDirs.filter(function (d) { return d !== target })
          void postJson('/space-settings', { patch: { extraDirs: next } }).then(function (r) {
            store.toast(r.ok ? roleText('已移除附加目录', 'Extra directory removed') : r.error)
            void refreshSpaceInfo()
          })
        }

        return h('div', { style: { display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 } },
          st.spaceInfo?.instancePolicy?.features?.preset!=='off' && h(SpacePresetSwapPill, { sessionId: sid }),
          sid && rolePickerEnabled(st.spaceInfo) && h(SessionRolePicker, { key: sid, sessionId: sid }),
          h('button', {
            type: 'button',
            className: 'dshws-btn dshws-btn-sm',
            title: roleText('点击查看或管理本空间绑定的主目录与附加目录', 'View or manage this workspace’s primary and extra directories'),
            onClick: function () { setDirsOpen(true) },
          }, '📁 ' + t('dirsBadge') + ' (' + dirCount + ')'),
          st.spaceInfo?.instancePolicy?.features?.context!==false && h('button', {
            type: 'button',
            className: 'dshws-btn dshws-btn-sm',
            onClick: function () { store.set({ sessionCtxDrawerOpen: true, activeSessionId: sid }) },
          }, t('sessionCtxBtn')),

          // 空间目录管理弹窗（可点击、可复制、可直接浏览新增/移除）
          dirsOpen && (typeof ReactDOM.createPortal === 'function'
            ? ReactDOM.createPortal(
                h('div', {
                  className: 'dshws-modal-mask',
                  onClick: function (ev) { if (ev.target === ev.currentTarget) setDirsOpen(false) },
                },
                  h('div', { className: 'dshws-modal-box', style: { width: 'min(620px,94vw)' } },
                    h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 } },
                      h('strong', { style: { fontSize: 15 } }, '📁 ' + t('dirsBadge') + roleText('（全部平等可读写）', ' (all have read and write access)')),
                      h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { setDirsOpen(false) } }, '×')
                    ),
                    h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                      h('div', { className: 'dshws-panel', style: { padding: '10px 12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
                        h('div', { style: { minWidth: 0 } },
                          h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 2 } },
                            h('span', { className: 'dshws-badge', style: { borderColor: '#3b82f6', color: '#60a5fa' } }, roleText('主目录 · cwd · 台账', 'Primary directory · cwd · ledger')),
                            h('span', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, roleText('默认工作区指向此目录', 'The default working folder points here.'))
                          ),
                          h('div', { style: { fontSize: 12.5, wordBreak: 'break-all' } }, primaryDir)
                        ),
                        h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { copyDir(primaryDir) } }, roleText('复制', 'Copy'))
                      ),
                      extraDirs.map(function (d) {
                        return h('div', { key: d, className: 'dshws-panel', style: { padding: '10px 12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
                          h('div', { style: { minWidth: 0 } },
                            h('span', { className: 'dshws-badge', style: { marginBottom: 3 } }, roleText('附加目录 · 可读写 · 自动加载 AGENTS.md', 'Extra directory · read/write · loads AGENTS.md automatically')),
                            h('div', { style: { fontSize: 12.5, wordBreak: 'break-all' } }, d)
                          ),
                          h('div', { style: { display: 'flex', gap: 6 } },
                            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { copyDir(d) } }, roleText('复制', 'Copy')),
                            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-danger', onClick: function () { removeExtraDirQuick(d) } }, roleText('移除', 'Remove'))
                          )
                        )
                      })
                    ),
                    h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1))' } },
                      h('span', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, roleText('注：左侧「默认工作区」初始路径为主目录，但可读写权限覆盖以上全部目录。', 'The default folder in the sidebar starts in the primary directory. Read and write access covers all directories above.')),
                      h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', onClick: addExtraDirQuick }, roleText('📁 添加附加目录', '📁 Add extra directory'))
                    )
                  )
                ),
                document.body
              )
            : null),

          st.sessionCtxDrawerOpen && (typeof ReactDOM.createPortal === 'function'
            ? ReactDOM.createPortal(
                h('div', {
                  className: 'dshws-modal-mask',
                  onClick: function (ev) { if (ev.target === ev.currentTarget) store.set({ sessionCtxDrawerOpen: false }) },
                },
                  h('div', { className: 'dshws-modal-box', style: { width: 'min(1680px, 96vw)', maxWidth: '96vw', maxHeight: '90vh' } },
                    h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 } },
                      h('strong', { style: { fontSize: 15 } }, t('sessionCtxBtn') + (sid ? ' · ' + sid : '')),
                      h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { store.set({ sessionCtxDrawerOpen: false }) } }, '×')
                    ),
                    h(ContextEditorPanel, { initialSessionId: sid })
                  )
                ),
                document.body
              )
            : null)
        )
      }

      // ── 组件 9：主界面「设置 → 工作空间」全局设置页（Q30） ──────────────────
      function GlobalSettingsSection() {
        var st = useWsStore()
        var _mainPolicy = React.useState(null)
        var mainPolicy = _mainPolicy[0], setMainPolicy = _mainPolicy[1]
        var _mainSessions = React.useState([])
        var mainSessions = _mainSessions[0], setMainSessions = _mainSessions[1]
        React.useEffect(function () {
          void refreshMainData()
          var alive = true
          void panelRequest('/instance-policy').then(function (res) {
            if (!alive || !res || !res.ok) return
            if (res.policy && typeof res.policy === 'object') setMainPolicy(res.policy)
            if (Array.isArray(res.sessions)) {
              setMainSessions(res.sessions.filter(function (s) { return s && s.id !== undefined && s.id !== null }).map(function (s) {
                return { id: String(s.id), title: typeof s.title === 'string' ? s.title : '' }
              }))
            }
          })
          return function () { alive = false }
        }, [])
        function mainPolicyRequest(route, body) {
          return panelRequest(route, body).then(function (res) {
            if (body && res && res.ok) {
              if (res.policy && typeof res.policy === 'object') setMainPolicy(res.policy)
              else void panelRequest('/instance-policy').then(function (r) {
                if (r && r.ok && r.policy && typeof r.policy === 'object') setMainPolicy(r.policy)
              })
            }
            return res
          })
        }
        var mainFeatures = mainPolicy && mainPolicy.features ? mainPolicy.features : null
        var enabledEntries = []
        if (mainFeatures) {
          if (mainFeatures.preset && mainFeatures.preset !== 'off') enabledEntries.push({
            key: 'preset', label: roleText('预设切换', 'Preset switching'),
            desc: roleText('在对话中切换官方或自建预设。', 'Switch official or custom presets in chats.'),
          })
          if (mainFeatures.roles === true || mainFeatures.knowledge === true || mainFeatures.flows === true || mainFeatures.preferences === true) enabledEntries.push({
            key: 'workbench', label: roleText('工作台', 'Workbench'),
            desc: roleText('知识库、工作流与偏好经验入口。', 'Knowledge, workflows and preference entries.'),
          })
        }
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14, color: 'var(--dsw-alias-label-primary,#f3f4f6)' } },
          h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
            h('h3', { style: { margin: 0, fontSize: 16 } }, roleText('主界面 · 空间设置','Main · Instance settings')),
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', onClick: function () { openHallView('home') } }, t('openHall'))
          ),
          h('div', { className: 'dshws-panel', 'data-main-context': true, style: { fontSize: 12.5, lineHeight: 1.7, display: 'flex', flexDirection: 'column', gap: 10 } },
            h('div', null,
              h('strong', null, roleText('上下文、用户指令与来源', 'Context, user instructions and sources')),
              h('div', { style: { color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, roleText('主端在这里查看上下文、用户指令与来源；上下文增强关闭时仅只读展示已观察到的生效内容。', 'Review context, user instructions and sources for Main. When context enhancement is off, only observed effective content is shown read-only.'))
            ),
            h(ContextEditorPanel, { initialSessionId: st.activeSessionId || '', sessions: mainSessions })
          ),
          h(InstancePolicyPanel, { request: mainPolicyRequest, spaceId: 'main' }),
          enabledEntries.length > 0 && h('div', { className: 'dshws-panel', 'data-main-enabled-features': true, style: { fontSize: 12.5, lineHeight: 1.7, display: 'flex', flexDirection: 'column', gap: 8 } },
            h('strong', null, roleText('已启用的增强入口', 'Enabled enhancement entries')),
            enabledEntries.map(function (entry) {
              return h('div', { key: entry.key, className: 'dshws-next-row', 'data-main-feature-entry': entry.key },
                h('div', { className: 'dshws-card-body' },
                  h('strong', null, entry.label),
                  h('div', { className: 'dshws-next-muted' }, entry.desc)
                ),
                entry.onClick
                  ? h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: entry.onClick }, roleText('打开', 'Open'))
                  : h('span', { className: 'dshws-badge' }, roleText('已启用', 'Enabled'))
              )
            })
          )
        )
      }
      function PluginGlobalSettings(){
        var st=useWsStore()
        React.useEffect(function(){void refreshMainData()},[])
        return h('div',{className:'dshws-next-stack'},
          h('h3',null,t('globalSettingsTitle')),
          h('div', { className: 'dshws-panel', style: { fontSize: 12.5, lineHeight: 1.7 } },
            h('div', { style: { fontWeight: 600, marginBottom: 4 } }, t('patchHintTitle')),
            h('div', { style: { color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, t('patchHintDesc'))
          ),
          h('div', { className: 'dshws-panel', style: { fontSize: 12.5, lineHeight: 1.7 } },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, flexWrap: 'wrap', gap: 8 } },
              h('strong', null, roleText('我的工作空间模板（', 'My workspace templates (') + ((st.catalog.templates && st.catalog.templates.length) || 0) + roleText('）', ')')),
              h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                st.spaces.filter(function (s) { return !s.archived }).length > 0 && h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm',
                  onClick: function () {
                    var active = st.spaces.filter(function (s) { return !s.archived })
                    var saveForSpace = function (sp) {
                      void store.prompt({
                        owner: 'global-settings',
                        title: roleText('将空间「', 'Save “') + sp.name + roleText('」存为模板', '” as a template'),
                        placeholder: roleText('输入模板名称', 'Enter a template name'),
                        defaultValue: sp.name + roleText('模板', ' template'),
                        confirmText: roleText('保存模板', 'Save template'),
                      }).then(function (n) {
                        if (!n || !n.trim()) return
                        void postJson('/templates/save-from-space', { spaceId: sp.id, name: n.trim(), includeAppSettings: true }).then(function (r) {
                          store.toast(r.ok ? (roleText('已保存完整模板「', 'Saved full template “') + n.trim() + roleText('」', '”')) : r.error)
                          void refreshMainData()
                        })
                      })
                    }
                    if (active.length === 1) { saveForSpace(active[0]); return }
                    var names = active.map(function (x, i) { return (i + 1) + '. ' + x.name }).join('\n')
                    void store.prompt({
                      owner: 'global-settings',
                      title: roleText('选择要存为模板的工作空间', 'Choose a workspace to save as a template'),
                      description: roleText('输入序号：\n', 'Enter a number:\n') + names,
                      defaultValue: '1',
                      confirmText: roleText('下一步', 'Next'),
                    }).then(function (pick) {
                      if (!pick) return
                      var sp = active[Number(pick) - 1]
                      if (!sp) { store.toast(roleText('无效序号', 'Invalid number'), 'error'); return }
                      saveForSpace(sp)
                    })
                  },
                }, roleText('📥 从已有空间存为模板', '📥 Save an existing workspace as a template')),
                h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                  onClick: function () {
                    void store.prompt({
                      owner: 'global-settings',
                      title: roleText('新建空白模板', 'New blank template'),
                      placeholder: roleText('输入模板名称', 'Enter a template name'),
                      confirmText: roleText('创建', 'Create'),
                    }).then(function (n) {
                      if (!n || !n.trim()) return
                      void postJson('/templates/save', { name: n.trim(), template: {} }).then(function (r) {
                        store.toast(r.ok ? roleText('已创建模板「', 'Created template “') + n.trim() + roleText('」', '”') : r.error)
                        void refreshMainData()
                      })
                    })
                  },
                }, roleText('＋ 新建空白模板', '+ New blank template'))
              )
            ),
            (!st.catalog.templates || st.catalog.templates.length === 0)
              ? h('div', { style: { color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, roleText('暂无模板（可在空间详情页、空间设置或上方「从已有空间存为模板」一键生成，新建空间第一步即可套用）', 'No templates yet. Save one from workspace details, workspace settings or the button above. Apply it in the first step when creating a workspace.'))
              : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                  st.catalog.templates.map(function (tpl) {
                    return h('div', { key: tpl.name, style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 6, background: 'var(--dsw-alias-bg-base,#111318)' } },
                      h('div', { style: { minWidth: 0 } },
                        h('strong', { style: { marginRight: 8 } }, tpl.name),
                        h('span', { style: { color: 'var(--dsw-alias-label-secondary,#9ca3af)', fontSize: 11.5 } }, formatTemplateSummary(tpl))
                      ),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                        onClick: function () {
                          if (!window.confirm(roleText('确定删除模板「', 'Delete template “') + tpl.name + roleText('」？', '”?'))) return
                          void postJson('/templates/delete', { name: tpl.name }).then(function (r) {
                            store.toast(r.ok ? roleText('已删除模板', 'Template deleted') : r.error)
                            void refreshMainData()
                          })
                        },
                      }, roleText('删除', 'Delete'))
                    )
                  })
                )
          ),
          h('div', { className: 'dshws-panel', style: { fontSize: 12.5, lineHeight: 1.7 } },
            h('div', { style: { fontWeight: 600, marginBottom: 6 } }, roleText('主界面轻量 JS 工具管理（共 ', 'Lightweight JS tools in the main app (') + ((st.catalog.localTools && st.catalog.localTools.length) || 0) + roleText(' 个 · 勾选即在主界面零重启启用）', ' · select to enable without restarting)')),
            (!st.catalog.localTools || st.catalog.localTools.length === 0)
              ? h('div', { style: { color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, roleText('全局工具库暂无轻量 JS 工具（可在任意工作空间中让 AI 现场编写并热加载，完成后会自动收纳于此）', 'No lightweight JS tools in the global library yet. Ask the AI in any workspace to write and load a tool. It will appear here automatically.'))
              : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                  st.catalog.localTools.map(function (lt) {
                    var enabledList = st.catalog.mainEnabledLocalTools || []
                    var checked = enabledList.indexOf(lt.name) >= 0
                    return h('div', { key: lt.name, style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 6, background: 'var(--dsw-alias-bg-base,#111318)' } },
                      h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', flex: 1, minWidth: 0 } },
                        h('input', {
                          type: 'checkbox',
                          checked: checked,
                          onChange: function () {
                            var next = checked
                              ? enabledList.filter(function (x) { return x !== lt.name })
                              : enabledList.concat([lt.name])
                            void postJson('/local-tools/main', { enabled: next }).then(function (r) {
                              store.toast(r.ok ? (checked ? roleText('已在主界面停用 ', 'Disabled in the main app: ') + lt.name : roleText('已在主界面热启用 ', 'Enabled in the main app without restarting: ') + lt.name) : r.error)
                              void refreshMainData()
                            })
                          },
                        }),
                        h('div', { style: { minWidth: 0 } },
                          h('strong', { style: { marginRight: 8 } }, lt.name),
                          h('span', { style: { color: 'var(--dsw-alias-label-secondary,#9ca3af)', fontSize: 11.5 } }, lt.description || '')
                        )
                      ),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                        onClick: function () {
                          if (!window.confirm(roleText('确定从主界面工具库永久删除轻量工具「', 'Permanently delete “') + lt.name + roleText('」？', '” from the main app’s tool library?'))) return
                          void postJson('/local-tools/delete', { name: lt.name }).then(function (r) {
                            store.toast(r.ok ? roleText('已删除轻量工具', 'Lightweight tool deleted') : r.error)
                            void refreshMainData()
                          })
                        },
                      }, roleText('删除', 'Delete'))
                    )
                  })
                )
          ),
          h('div', { className: 'dshws-panel', style: { fontSize: 12.5, lineHeight: 1.7 } },
            h('div', { style: { fontWeight: 600, marginBottom: 6 } }, roleText('全局空间与共享 MCP 池状态', 'Workspace and shared MCP pool status')),
            h('div', null, roleText('已创建工作空间：', 'Workspaces created: ') + st.spaces.length + roleText(' 个（活跃运行中：', ' (running: ') + st.openTabs.length + roleText(' 个）', ')')),
            h('div', null, roleText('主 Host 共享 MCP 服务器：', 'MCP servers shared by the main host: ') + ((st.catalog.mcp && st.catalog.mcp.servers) ? st.catalog.mcp.servers.length : 0) + roleText(' 个（活跃工具：', ' (active tools: ') + ((st.catalog.mcp && st.catalog.mcp.tools) ? st.catalog.mcp.tools.length : 0) + roleText(' 个）', ')')),
            h('div', null, roleText('已发现可用模型：', 'Available models detected: ') + ((st.catalog.models && st.catalog.models.length) || 0) + roleText(' 个', ''))
          ),
          h(PromptModal, { owner: 'global-settings' })
        )
      }

      // ── 组件 10：主界面官方设置弹窗顶栏动作「⇄ 同步设置到工作空间」（settings.action） ──
      function SettingsSourceBadge({main}) {
        const {ctx}=useWsStore(), ref=React.useRef(null)
        const [active,setActive]=React.useState(null)
        const [rows,setRows]=React.useState(null)
        React.useEffect(()=>{
          // settings.action has no current section prop. Match the shell's
          // ordered settings.section entries, never a translated display name.
          const nav=ref.current?.closest?.('[data-shortcut-modal="settings"]')?.querySelector('nav')
          if(!nav || !ctx?.slots?.entries)return
          let live=true,seq=0
          const select=()=>{
            try {
              const buttons=Array.from(nav.querySelectorAll('button'))
              const index=buttons.findIndex(el=>el.getAttribute('aria-current')==='true')
              const entries=[...ctx.slots.entries('settings.section')].sort((a,b)=>(a.options.order||0)-(b.options.order||0))
              const entry=entries.length===buttons.length && entries[index]
              setActive(entry ? {id:entry.options.id,owner:entry.registrant}:null)
            } catch {setActive(null)}
          }
          const refresh=()=>{
            const ticket=++seq
            panelRequest('/resource-follow',{action:'list',viewer:true}).then(r=>{
              if(live && ticket===seq)setRows(r.ok && Array.isArray(r.rows)?r.rows:null)
            })
          }
          const observer=new MutationObserver(select)
          observer.observe(nav,{childList:true,subtree:true,attributes:true,attributeFilter:['aria-current']})
          select();refresh()
          const timer=setInterval(()=>{if(document.visibilityState==='visible')refresh()},12000)
          window.addEventListener('focus',refresh)
          return ()=>{live=false;observer.disconnect();clearInterval(timer);window.removeEventListener('focus',refresh)}
        },[ctx])
        const matching=active && rows?.filter(r=>[r.name,r.settingId].some(key=>key && (active.id===key || active.owner===key || active.owner===key+'/client' || active.id?.startsWith(key+'.'))))
        const row=matching?.length===1?matching[0]:null
        const label=row?.status==='conflict'?roleText('差异字段未同步','Conflicting fields not synced'):
          row?.mode==='pool'?roleText('跟随公共池','Follow pool'):
          row?.mode==='main'?(main?roleText('主界面 · 共享设置','Main · shared settings'):roleText('跟随主界面','Follow Main')):
          row || (!main && rows && active && !matching.length)?roleText('本地独立','Local only'):''
        return h('span',{ref,'data-follow-setting':row?.settingId||'',className:label?'dshws-badge dshws-tag-main':'',
          title:row?.mode==='pool'||row?.mode==='main'?roleText('可共享设置双向同步，不共享凭据、权限与数据目录。','Eligible settings sync both ways. Credentials, permissions and data directories stay separate.'):undefined},label)
      }
      function MainSettingsSyncAction() {
        var st = useWsStore()
        var _open = React.useState(false)
        var open = _open[0], setOpen = _open[1]
        var _selected = React.useState([])
        var selected = _selected[0], setSelected = _selected[1]
        var _autoReload = React.useState(false)
        var autoReload = _autoReload[0], setAutoReload = _autoReload[1]
        var _syncing = React.useState(false)
        var syncing = _syncing[0], setSyncing = _syncing[1]

        React.useEffect(function () {
          if (!open) return
          void refreshMainData()
        }, [open])

        React.useEffect(function () {
          var saved = (st.catalog && st.catalog.appSettingsSyncTargets) || []
          setSelected(saved.slice())
        }, [st.catalog && st.catalog.appSettingsSyncTargets])

        var activeSpaces = (st.spaces || []).filter(function (s) { return !s.archived })

        function toggleId(id) {
          if (selected.indexOf(id) >= 0) setSelected(selected.filter(function (x) { return x !== id }))
          else setSelected(selected.concat([id]))
        }

        function runSync() {
          if (selected.length === 0) {
            store.toast(roleText('请先勾选至少一个要同步的工作空间', 'Select at least one workspace to sync.'), 'error')
            return
          }
          setSyncing(true)
          void postJson('/app-settings/sync', {
            spaceIds: selected,
            saveTargets: true,
            autoReloadRunning: autoReload,
          }).then(function (r) {
            setSyncing(false)
            if (!r.ok) { store.toast(roleText('同步失败: ', 'Sync failed: ') + r.error, 'error'); return }
            var results = (r.data && r.data.results) || []
            var reloaded = results.filter(function (x) { return x.reloaded }).length
            // 立刻把已打开的运行中空间 WebContentsView 导航到重启后的新端口，不依赖后台轮询
            if (store.state.openTabs.length) {
              var nextTabs = store.state.openTabs.map(function (tab) {
                var matched = results.find(function (x) { return x.spaceId === tab.id && x.reloaded && x.runtime && x.runtime.launchUrl })
                if (!matched) return tab
                var rt = matched.runtime
                var updated = Object.assign({}, tab, {
                  port: rt.port,
                  origin: rt.origin,
                  launchUrl: rt.launchUrl,
                  state: rt.state || 'running',
                })
                if (hasNativeTabsBridge()) try { window.dshWorkspaceTabs.openOrFocus(updated) } catch (_e) {}
                return updated
              })
              store.set({ openTabs: nextTabs })
            }
            const failed=results.filter(x=>!x.ok||x.reloadFailed)
            if(failed.length){store.toast(roleText('以下空间同步或重载未完成：','Sync or reload incomplete: ')+failed.map(x=>x.name||x.spaceId).join(', '),'error');void refreshMainData();return}
            store.toast(roleText('已将主界面设置同步到 ', 'Workspaces synced with main app settings: ') + (r.data.syncedCount || 0) + roleText(' 个工作空间', '') + (reloaded > 0 ? (roleText('（已自动重载 ', ' (running workspaces reloaded: ') + reloaded + roleText(' 个运行中空间）', ')')) : ''))
            setOpen(false)
            void refreshMainData()
          })
        }

        return h(React.Fragment, null,
          h(SettingsSourceBadge,{main:true}),
          h('button', {
            type: 'button',
            className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
            style: { marginRight: 6 },
            title: roleText('将主界面当前 App 通用设置、Agent 预设与插件设置一键同步到勾选的工作空间', 'Sync general settings, agent presets and plugin settings from the main app to the selected workspaces'),
            onClick: function () { setOpen(true) },
          }, roleText('⇄ 同步设置到工作空间', '⇄ Sync settings to workspaces')),
          open && (typeof ReactDOM.createPortal === 'function'
            ? ReactDOM.createPortal(
                h('div', {
                  className: 'dshws-modal-mask',
                  style: { zIndex: 1400 },
                  onClick: function (ev) { if (ev.target === ev.currentTarget && !syncing) setOpen(false) },
                },
                  h('div', { className: 'dshws-modal-box', style: { width: 'min(540px,94vw)' } },
                    h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 } },
                      h('strong', { style: { fontSize: 15 } }, roleText('⇄ 将主界面设置同步到工作空间', '⇄ Sync main app settings to workspaces')),
                      h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', disabled: syncing, onClick: function () { setOpen(false) } }, '×')
                    ),
                    h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)', lineHeight: 1.6, marginBottom: 12 } },
                      roleText('同步主题、字号、语言、快捷键、对话展示和 Agent 预设；普通空间还包括已选插件的通用配置。权限与电脑开关保持独立，网页和终端可在空间的设置对照页单选。', 'Sync appearance, language, shortcuts, chat display and agent presets. Normal spaces also receive selected plugin settings. Permissions and computer use stay separate. Choose web and terminal settings under Session capabilities.')),
                    h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 } },
                      h('span', { style: { fontSize: 12.5, fontWeight: 600 } }, roleText('目标工作空间名单（已选 ', 'Target workspaces (selected: ') + selected.length + ' / ' + activeSpaces.length + roleText('）', ')')),
                      h('div', { style: { display: 'flex', gap: 6 } },
                        h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { setSelected(activeSpaces.map(function (s) { return s.id })) } }, roleText('全选', 'Select all')),
                        h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { setSelected([]) } }, roleText('清空', 'Clear'))
                      )
                    ),
                    activeSpaces.length === 0
                      ? h('div', { style: { padding: '12px 0', fontSize: 12.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, roleText('暂无活跃工作空间', 'No active workspaces'))
                      : h('div', { className: 'dshws-checklist-box', style: { maxHeight: 240, marginBottom: 12 } },
                          activeSpaces.map(function (sp) {
                            var isChecked = selected.indexOf(sp.id) >= 0
                            var running = sp.runtime && (sp.runtime.state === 'running' || sp.runtime.state === 'keepalive')
                            return h('label', {
                              key: sp.id,
                              style: { display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 6, cursor: 'pointer', background: isChecked ? 'rgba(37,99,235,0.10)' : 'transparent' },
                            },
                              h('input', { type: 'checkbox', checked: isChecked, onChange: function () { toggleId(sp.id) } }),
                              h('span', { className: 'dshws-dot ' + (running ? 'dshws-dot-running' : 'dshws-dot-stopped') }),
                              h('span', { style: { flex: 1, fontSize: 13, fontWeight: 500 } }, sp.name),
                              h('span', { className: 'dshws-badge' }, running ? roleText('运行中', 'Running') : roleText('已休眠', 'Sleeping'))
                            )
                          })
                        ),
                    h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, marginBottom: 14, cursor: 'pointer' } },
                      h('input', { type: 'checkbox', checked: autoReload, onChange: function (e) { setAutoReload(e.target.checked) } }),
                      h('span', null, roleText('同步后自动重载正在运行中的目标工作空间（使主题/字号/通用设置立刻在界面生效）', 'Automatically reload running workspaces after syncing to apply the theme, font size and other settings immediately.'))
                    ),
                    h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8 } },
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn',
                        disabled: syncing,
                        onClick: function () {
                          void postJson('/app-settings/sync-targets', { spaceIds: selected }).then(function (r) {
                            store.toast(r.ok ? roleText('已保存同步名单', 'Sync list saved') : r.error)
                            void refreshMainData()
                          })
                        },
                      }, roleText('仅保存名单', 'Save list only')),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-primary',
                        disabled: syncing || selected.length === 0,
                        onClick: runSync,
                      }, syncing ? roleText('正在同步并重载...', 'Syncing and reloading…') : (roleText('立即同步到 ', 'Sync now (') + selected.length + roleText(' 个空间', ')')))
                    )
                  )
                ),
                document.body
              )
            : null)
        )
      }

      // ── 组件 11：空间内官方左下角设置弹窗顶栏标识与同步按钮（settings.action） ──
      function SpaceSettingsHeaderAction() {
        var st = useWsStore()
        var _busy = React.useState(false)
        var busy = _busy[0], setBusy = _busy[1]
        var spName = (st.spaceInfo && st.spaceInfo.spaceName) || roleText('当前空间', 'Current workspace')

        function doSync() {
          setBusy(true)
          store.toast(roleText('正在从主界面拉取设置...', 'Fetching settings from the main app…'), 'info')
          // 先在旧 Host 存活时安全落盘（避免 Failed to fetch），再经 Electron IPC 通知主窗口重载并立刻把本视图切到新端口
          void postJson('/sync-app-settings', { autoReload: false }).then(function (r) {
            setBusy(false)
            if (!r.ok) { store.toast(r.error || roleText('同步失败', 'Sync failed'), 'error'); return }
            store.toast(roleText('已同步 ', 'Main app settings synced: ') + ((r.data && r.data.count) || 0) + roleText(' 项主界面设置，正在重载空间…', '. Reloading workspace…'))
            triggerSpaceSelfReload()
          })
        }

        function doReset() {
          if (!window.confirm(roleText('确定将「', 'Reset app settings for “') + spName + roleText('」的独立 App 设置重置为默认？（不会影响主界面，且会自动留存快照）', '” to their defaults? A snapshot will be saved automatically. The main app will not be affected.'))) return
          setBusy(true)
          void postJson('/reset-app-settings', { autoReload: false }).then(function (r) {
            setBusy(false)
            if (!r.ok) { store.toast(r.error || roleText('重置失败', 'Reset failed'), 'error'); return }
            store.toast(roleText('已重置为空间默认设置，正在重载空间…', 'Workspace defaults restored. Reloading workspace…'))
            triggerSpaceSelfReload()
          })
        }

        return h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, marginRight: 6, flexWrap: 'wrap' } },
          h('span', {className:'dshws-badge'},spName),
          h(SettingsSourceBadge,{main:false}),
          h('button', {
            type: 'button',
            className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
            disabled: busy,
            title: roleText('从主界面拉取最新主题/字号/语言/对话/预设等设置并立刻重载本空间生效', 'Fetch the latest theme, font size, language, chat settings and presets from the main app, then reload this workspace immediately.'),
            onClick: doSync,
          }, busy ? roleText('同步中...', 'Syncing…') : roleText('↻ 从主界面同步', '↻ Sync from main app')),
          h('button', {
            type: 'button',
            className: 'dshws-btn dshws-btn-sm',
            disabled: busy,
            title: roleText('恢复本空间的默认 App 设置（不影响主界面）', 'Restore the default app settings for this workspace without affecting the main app.'),
            onClick: doReset,
          }, roleText('↺ 恢复默认', '↺ Restore defaults'))
        )
      }

      function ServiceFacts({services}) {
        if (!services) return null
        return h('div',{className:'dshws-next dshws-next-stack'},
          h('strong',null,roleText('共享服务来源：', 'Shared services provided by: ')+({main:roleText('主界面', 'Main app'),owner:roleText('空间管理进程', 'Workspace manager')}[services.source] || roleText('未知', 'Unknown'))),
          services.unavailable?.map((r,i)=>h('div',{key:'u'+i,className:'dshws-next-notice'},[r.server,r.code,r.reason].filter(Boolean).join(' · '))),
          services.bridges?.map((r,i)=>h('div',{key:'b'+i},r.plugin+roleText('：', ': ')+(r.state==='main_offline'?roleText('主端离线', 'Main app offline'):r.state))),
          services.modelProxies?.length>0 && h('div',null,roleNote(roleText('模型代理仅检测 TCP 端口，不代表推理可用。', 'Model proxy checks only test the TCP port. They do not confirm that inference is available.')),
            services.modelProxies.map((r,i)=>h('div',{key:i},r.provider+' :'+r.port+' · '+r.tcp))))
      }

      function IndependentHall() {
        const st=useWsStore()
        return h('div',{style:{display:'flex',height:'100dvh',minWidth:0}},
          st.hallSidebar && h('aside',{className:'dshws-root',style:{flex:'0 0 min(28vw,230px)',padding:12}},
            roleButton(roleText('收起侧栏','Hide sidebar'),()=>store.set({hallSidebar:false})),h(LaunchBar,{side:true})),
          h(PanelBoundary,{panelKey:HALL_PANEL_ID},h(WorkspaceHallMain)),h(SwitcherOverlay))
      }
      function mountHall(element) {
        const removeStyles=injectStyles()
        const offLanguage=watchLanguage()
        store.set({mode:'main',hallSubView:'home',activeTabId:'main',switcherOpen:false,ctx:null})
        const root=ReactDOM.createRoot(element)
        function navigate({detail}) {
          const {spaceId,subView,sidebar,nativeSidebar}=detail || {}
          const page=['details','team','events','doctor','updates','settings','select','create','resources'].includes(subView)?subView:'home'
          goHall(page,{hallOwner:sidebar?spaceId:'',hallSidebar:!!sidebar&&!nativeSidebar,selectedDetailId:spaceId || null,
            ...(page==='events'?{monitorSpaceId:spaceId||null,monitorFocus:detail?.monitorFocus==='tools'?'tools':'overview'}:{}),
            entryLifecycle:page==='home'?detail?.lifecycle||null:null})
        }
        window.addEventListener('dsh-hall-navigate',navigate)
        const offReload=window.dshWorkspaceTabs?.onRequestReload?.(id=>void reloadSpaceById(id))
        root.render(h(IndependentHall))
        return ()=>{window.removeEventListener('dsh-hall-navigate',navigate);offLanguage();offReload?.();root.unmount();removeStyles?.()}
      }

      // ── 主插件激活入口（全部 ctx.slots.* 均在 apply 内方法调用） ───────────
      return {
        name: PLUGIN_ID,
        mountHall,
        inject: ['slots'],
        apply: function apply(ctx) {
          var disposers = []
          var disposed = false
          disposers.push(watchLanguage())
          var removeStyles = injectStyles()
          if (removeStyles) disposers.push(removeStyles)
          store.set({ ctx: ctx })

          function safeRegister(slotName, options, Component) {
            try {
              return ctx.slots.register(options, Component)
            } catch (err) {
              if (typeof console !== 'undefined' && console.warn) {
                console.warn('[' + PLUGIN_ID + '] register ' + slotName + ' failed:', err && err.message || err)
              }
              return function () {}
            }
          }

          // The native sidebar snapshots label() at registration and on native
          // locale changes only. A late layout preference is a plugin-local
          // language change. Rebind only our own entry, never the active panel.
          function translatedSeat(options,Component){
            let off=safeRegister('sidebar.panellist',options,Component), lang=store.state.lang
            let retired=false, refreshing=false
            async function refreshLabel(){
              if(retired||disposed||refreshing||lang===store.state.lang||typeof off!=='function')return
              refreshing=true
              try{
                const release=off;off=null
                const result=release()
                if(result?.then)await result
                if(retired||disposed)return
                lang=store.state.lang
                off=safeRegister('sidebar.panellist',options,Component)
              }catch(error){console.warn('[workspace] Sidebar label refresh failed',error?.name)}
              finally{refreshing=false}
            }
            window.addEventListener('dsh-workspaces-language',refreshLabel)
            return ()=>{retired=true;window.removeEventListener('dsh-workspaces-language',refreshLabel);if(typeof off==='function')return off()}
          }

          // No postMessage commands. The embedder receives menu requests only.
          let embedded=false
          function announce(){
            if(disposed || store.state.mode!=='space' || window.dshHallShell)return
            console.info(MENU_SIGNAL+':hello')
          }
          function onHost(){
            if(disposed || store.state.mode!=='space' || window.dshHallShell)return
            embedded=true
            console.info(MENU_SIGNAL+':ready')
          }
          window.addEventListener('dsh-ws-chooser-host',onHost)
          disposers.push(()=>window.removeEventListener('dsh-ws-chooser-host',onHost))

          if (window.dshWorkspaceTabs && typeof window.dshWorkspaceTabs.onOpenHall === 'function') {
            var offHallEv = window.dshWorkspaceTabs.onOpenHall(function () { openHallView('home') })
            if (typeof offHallEv === 'function') disposers.push(offHallEv)
          }
          if (window.dshWorkspaceTabs && typeof window.dshWorkspaceTabs.onActiveChanged === 'function') {
            var offActiveEv = window.dshWorkspaceTabs.onActiveChanged(function (activeId) {
              store.set({ activeTabId: activeId || 'main', switcherOpen: false, contextMenu: null })
            })
            if (typeof offActiveEv === 'function') disposers.push(offActiveEv)
          }
          if (!window.dshHallShell && window.dshWorkspaceTabs && typeof window.dshWorkspaceTabs.onRequestReload === 'function') {
            var offReloadEv = window.dshWorkspaceTabs.onRequestReload(function (spaceId) {
              if (store.state.mode === 'main' && spaceId) {
                void reloadSpaceById(spaceId)
              }
            })
            if (typeof offReloadEv === 'function') disposers.push(offReloadEv)
          }

          // Esc 关闭下拉切换列表与右键菜单
          function onKeyDown(ev) {
            if (ev.key === 'Escape' && (store.state.switcherOpen || store.state.contextMenu)) {
              store.set({ switcherOpen: false, contextMenu: null })
            }
          }
          window.addEventListener('keydown', onKeyDown, true)
          disposers.push(function () { window.removeEventListener('keydown', onKeyDown, true) })

          // 1. 统一侧栏「工作空间」按钮（主界面与空间内完全同一个按钮，Q62/Q65）
          //    仅由下方单点捕获处理器统一接管，杜绝图标与按钮双事件互抵
          var offSeat = ctx.slots.inject('sidebar.panellist', function () {
            return translatedSeat({
              name: 'sidebar.panellist',
              id: HALL_PANEL_ID,
              order: 5,
              label: function () { return t('workspaces') },
            }, function SidebarWorkspacesIconWrap(panelProps) {
              return h('span', {
                'data-dshws-ws-icon': '1',
                style: { position: 'relative', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' },
              },
                h(WorkspacesIcon, { size: (panelProps && panelProps.size) || 18 }),
                h(EntryBadge)
              )
            })
          })
          if (typeof offSeat === 'function') disposers.push(offSeat)

          // 捕获侧栏中「工作空间」按钮整行点击：当已有打开的标签页或在空间内时，拉出切换列表；否则直接进大厅
          function onSidebarWorkspacesClick(ev) {
            var btn = ev.target && ev.target.closest ? ev.target.closest('button') : null
            if (!btn) return
            var aria = btn.getAttribute('aria-label') || ''
            var isWsBtn = Boolean(btn.querySelector('[data-dshws-ws-icon]')) || aria === '工作空间' || aria === 'Workspaces'
            if (!isWsBtn) return
            if (store.state.mode === 'space' || store.state.openTabs.length > 0 || store.state.spaces.some(sp=>!sp.archived)) {
              ev.preventDefault()
              ev.stopPropagation()
              var rect = btn.getBoundingClientRect()
              if (embedded && store.state.mode==='space' && !window.dshHallShell) {
                console.info(MENU_SIGNAL+':'+Math.max(0,Math.round(rect.left))+':'+Math.max(0,Math.round(rect.bottom+6)))
                return
              }
              if(store.state.mode==='main'&&!store.state.switcherOpen)void refreshSpaces(false)
              const seatStyle=window.getComputedStyle?.(btn)
              store.set({
                switcherOpen: !store.state.switcherOpen,
                sidebarWidth: Math.ceil(btn.closest('aside, [data-sidebar], [class*="sidebar-root"]')?.getBoundingClientRect().width || rect.right + rect.left),
                switcherAnchorRect: { left: rect.left, top: rect.bottom + 6, width:rect.width,
                  fontSize:seatStyle?.fontSize,fontFamily:seatStyle?.fontFamily,fontWeight:seatStyle?.fontWeight },
              })
            } else {
              store.set({ hallSubView: 'home', switcherOpen: false })
            }
          }
          document.addEventListener('click', onSidebarWorkspacesClick, true)
          disposers.push(function () { document.removeEventListener('click', onSidebarWorkspacesClick, true) })

          // 2. 主大厅面板（main keyed）
          var offHallMain = ctx.slots.inject('main', function () {
            return safeRegister('main', { name: 'main', key: HALL_PANEL_ID }, guardedPanel(HALL_PANEL_ID, WorkspaceHallMain))
          })
          if (typeof offHallMain === 'function') disposers.push(offHallMain)

          // 3. 全局切换浮层 & 零补丁多标签视口（shell.overlay）
          var offOverlay = ctx.slots.inject('shell.overlay', function () {
            return safeRegister('shell.overlay', {
              name: 'shell.overlay',
              id: PLUGIN_ID + '.overlay',
              order: 60,
            }, function OverlayRoot() {
              return h(React.Fragment, null, h(SpaceViewsOverlay), h(SwitcherOverlay))
            })
          })
          if (typeof offOverlay === 'function') disposers.push(offOverlay)

          // 4. 探测当前运行模式（主 Host vs 空间 Host），按模式条件挂载对应设置面与空间增强槽位
          requestJson('/health').then(function (res) {
            if (disposed) return
            var isSpace = Boolean(res.ok && res.data && res.data.mode === 'space')
            store.set({ mode: isSpace ? 'space' : 'main',labChild:res.data?.labChild===true })

            if (isSpace) {
              announce()
              // 布局服务按需由 ctx.get 读取，不给主界面或独立大厅增加启动依赖。
              void import(API+'/hall/layout-prefs.mjs').then(m => {
                if (disposed) return
                const removeLayout = m.installLayoutPrefs({ ctx, api: API })
                if (typeof removeLayout === 'function') disposers.push(removeLayout)
              }).catch(() => {})
              // The host owns the standalone companion client and its lifecycle.
              // 空间态：给 html 打标记激活空间侧栏真清空 CSS
              document.documentElement.setAttribute('data-dsh-workspace-mode', '1')
              disposers.push(function () { document.documentElement.removeAttribute('data-dsh-workspace-mode') })

              // 条件注册空间侧栏「设置」行 + 对应 main 面板（仅空间内存在，退出自动 dispose，Q30）
              var offSpaceSetMain = ctx.slots.inject('main', function () {
                return safeRegister('main', { name: 'main', key: SPACE_SETTINGS_PANEL_ID }, guardedPanel(SPACE_SETTINGS_PANEL_ID, SpaceSettingsPanel))
              })
              if (typeof offSpaceSetMain === 'function') disposers.push(offSpaceSetMain)

              var offSessionRoleMain = ctx.slots.inject('main', function () {
                return safeRegister('main', { name:'main', key:SESSION_ROLE_PANEL_ID }, guardedPanel(SESSION_ROLE_PANEL_ID, SessionRolePage))
              })
              if (typeof offSessionRoleMain === 'function') disposers.push(offSessionRoleMain)

              var offSpaceSetSeat = ctx.slots.inject('sidebar.panellist', function () {
                return translatedSeat({
                  name: 'sidebar.panellist',
                  id: SPACE_SETTINGS_PANEL_ID,
                  order: 9,
                  label: function () { return t('spaceSettings') },
                }, function (panelProps) {
                  return h(GearIcon, { size: (panelProps && panelProps.size) || 18 })
                })
              })
              if (typeof offSpaceSetSeat === 'function') disposers.push(offSpaceSetSeat)

              // 空间会话输入区右侧挂载：目录徽章 + 本对话上下文快捷按钮（Q48/Q50，遵循 0.3.0-rc.1 铁律用 conversation.input.right）
              var offQuick = ctx.slots.inject('conversation.input.right', function () {
                return safeRegister('conversation.input.right', {
                  name: 'conversation.input.right',
                  id: PLUGIN_ID + '.quick',
                  order: 115,
                  label: function () { return t('sessionCtxBtn') },
                }, SessionQuickTools)
              })
              if (typeof offQuick === 'function') disposers.push(offQuick)

              // 空间内官方左下角设置弹窗顶栏：明确标识「空间独立设置」+「↻ 从主界面同步」+「↺ 恢复默认」
              var offSpaceSettingsAct = ctx.slots.inject('settings.action', function () {
                return safeRegister('settings.action', {
                  name: 'settings.action',
                  id: PLUGIN_ID + '.space-settings-action',
                  order: 10,
                }, SpaceSettingsHeaderAction)
              })
              if (typeof offSpaceSettingsAct === 'function') disposers.push(offSpaceSettingsAct)

              void refreshSpaceInfo()
            } else {
              // 主界面态：挂载全局设置分区（settings.section，Q30）
              var offGlobalSettings = ctx.slots.inject('settings.section', function () {
                return safeRegister('settings.section', {
                  name: 'settings.section',
                  id: PLUGIN_ID + '.global-settings',
                  order: 65,
                  label: function () { return t('workspaces') },
                }, PluginGlobalSettings)
              })
              if (typeof offGlobalSettings === 'function') disposers.push(offGlobalSettings)
              var offInstanceSettings=ctx.slots.inject('settings.section',function(){
                return safeRegister('settings.section',{name:'settings.section',id:PLUGIN_ID+'.main-instance',order:66,label:function(){return roleText('主界面 · 空间设置','Main · Instance settings')}},GlobalSettingsSection)
              })
              if(typeof offInstanceSettings==='function')disposers.push(offInstanceSettings)

              // 主界面官方设置弹窗顶栏：挂载「⇄ 同步设置到工作空间」按钮（一键推送到勾选的工作空间名单）
              var offMainSettingsAct = ctx.slots.inject('settings.action', function () {
                return safeRegister('settings.action', {
                  name: 'settings.action',
                  id: PLUGIN_ID + '.main-settings-sync',
                  order: 10,
                }, MainSettingsSyncAction)
              })
              if (typeof offMainSettingsAct === 'function') disposers.push(offMainSettingsAct)

              // 主窗口轻量轮询：仅当有已打开的空间标签页时，每 2.5s 同步运行态与重载后的新端口 launchUrl
              var syncTimer = setInterval(function () {
                if (store.state.openTabs && store.state.openTabs.length > 0) {
                  void refreshSpaces(true)
                }
              }, 2500)
              disposers.push(function () { clearInterval(syncTimer) })

              // 监听系统托盘右键菜单工作空间操作（启动/切换/后台启动/关闭带任务守护）
              if (hasNativeTabsBridge() && typeof window.dshWorkspaceTabs.onTrayAction === 'function') {
                var offTray = window.dshWorkspaceTabs.onTrayAction(function (payload) {
                  if (!payload || !payload.action) return
                  if (payload.action === 'open-hall') {
                    openHallView('home')
                  } else if (payload.action === 'open' && payload.spaceId) {
                    void openSpaceTab(payload.spaceId)
                  } else if (payload.action === 'start-bg' && payload.spaceId) {
                    void postJson('/spaces/start', { id: payload.spaceId }).then(function (r) {
                      store.toast(r.ok ? roleText('已在后台启动工作空间', 'Workspace started in the background') : (r.error || roleText('后台启动失败', 'Background startup failed')), r.ok ? 'info' : 'error')
                      void refreshMainData()
                    })
                  } else if (payload.action === 'stop' && payload.spaceId) {
                    void requestCloseTab(payload.spaceId, false, true)
                  }
                })
                if (typeof offTray === 'function') disposers.push(offTray)
              }

              void refreshMainData()
            }
          })

          return function dispose() {
            disposed = true
            var pending = []
            for (var i = disposers.length - 1; i >= 0; i--) {
              try { var result = disposers[i](); if (result?.then) pending.push(result) } catch (_e) {}
            }
            return Promise.allSettled(pending)
          }
        },
      }
    },
  })
})()
