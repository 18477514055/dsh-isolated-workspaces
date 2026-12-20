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
      var MSG_CHANNEL = 'dsh-workspaces:bridge'

      // ── 双语字典（zh / en，Q64） ───────────────────────────────────────
      var I18N = {
        zh: {
          workspaces: '工作空间',
          mainView: '主界面',
          spaceSettings: '空间设置',
          openHall: '打开工作空间大厅',
          hallSub: '按白名单隔离插件、MCP、模型、Skills、多目录与两层上下文的独立工作空间',
          cardCreate: '创建工作空间',
          cardCreateDesc: '分步向导或快速创建：绑定主目录与附加目录，挑选白名单并初始化台账。',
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
          patchHintDesc: '多根沙箱已实现零补丁原生运行。如需在空间内启用 100% 满血原生桌面桥（文件拖拽/原生选目录），可在终端运行一键补丁脚本（自动备份与一键回滚）。',
        },
        en: {
          workspaces: 'Workspaces',
          mainView: 'Main app',
          spaceSettings: 'Workspace Settings',
          openHall: 'Open Workspace Hall',
          hallSub: 'Isolate plugins, MCP, models and skills with allowlists. Use multiple directories and two layers of context.',
          cardCreate: 'Create Workspace',
          cardCreateDesc: 'Use the wizard or quick setup to choose directories, configure allowlists and initialize the ledger.',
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
          patchHintDesc: 'The multi-root sandbox works without patches. For native file dragging and folder selection inside workspaces, run the desktop patch script. It creates a backup and supports rollback.',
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
        '待处理申请过多，请先在审批中心处理':'Review pending requests in Approvals before adding more.', '申请已失效':'Request expired', '角色申请已过期，请重新检查':'Role request expired. Review it again.',
        '每组最多 12 个短语':'Use at most 12 phrases per group.', '请移除空短语':'Remove empty phrases.', '工作区需为绝对路径或留空':'Enter an absolute folder path or leave it blank.',
        '请填写条目内容':'Enter the rule text.', '条目类型或状态无效':'Invalid entry type or status', '条目空间无效':'Invalid workspace for this entry',
        '角色条目已变化，请刷新后核对再保存':'Entries changed. Refresh and review before saving.', '条目不存在，请刷新':'Entry not found. Refresh the list.',
        '已有相同条目，请在大厅核对原条目':'Duplicate entry. Check the original in the hall.', '每个角色最多 256 条，请编辑已有条目':'Limit: 256 entries per role. Edit an existing one.',
        '核对空间':'Review workspace', '核对配置':'Review settings', '核对空间配置':'Review workspace settings', '前往重新定位':'Relocate directories', '忽略':'Dismiss',
        '从空间白名单移除':'Remove from allowlist', '保持现状（知晓并忽略）':'Keep as is and dismiss', '确认仅留在本空间':'Keep only in this workspace',
        '从该空间彻底移除':'Remove from this workspace', '转为本空间独立直连':'Use a direct connection', '为该空间开启长期常驻':'Keep this workspace alive', '暂不开启':'Not now',
        '重新启动空间':'Restart workspace', '回滚上一份快照':'Restore previous snapshot', '拒绝本次申请':'Reject request', '保留本地':'Keep local', '采用主界面':'Use main settings',
        '拒绝申请':'Reject request', '同步一次':'Sync once', '同步并订阅':'Sync and subscribe', '取消订阅':'Unsubscribe', '撤销':'Undo', '回滚失败':'Rollback failed',
        '差异已变化，请拒绝此申请后重新预览。':'The differences changed. Reject this request and preview again.', '已标记为已处理/忽略':'Marked as handled or dismissed',
        '请到空间详情核对设置差异和档案。未自动覆盖配置。':'Check settings and profile differences in Workspace Details. Nothing was overwritten.',
        '可选择将该插件从本空间复用名单移除，或保留为空间独立副本（不影响其他空间）。':'Remove the plugin from the shared list or keep a separate copy in this workspace.',
        '主界面已不再包含该插件依赖；建议从空间复用名单移除，或在空间官方「插件市场」单独重新安装。':'The main app no longer has this plugin. Remove it from the list or reinstall it from the workspace plugin marketplace.',
        '可一键将该 MCP 配置导入到本空间独立直连（不影响主界面保持关闭），或从空间共享池名单中移除。':'Import this MCP configuration as a direct connection or remove it from the shared list. The main app will remain unchanged.',
        '已批准列出的工具组。请在本空间重新核对连接、权限与实际可用性。':'Groups approved. Check connections, permissions and availability in this workspace.'
      }
      const servicePatterns = [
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
          '.dshws-switcher-close{margin-left:auto;opacity:0;border:0;background:transparent;color:var(--dsw-alias-label-secondary,#9ca3af);cursor:pointer;width:24px;height:24px;border-radius:6px;display:inline-flex;align-items:center;justify-content:center;font-size:13px;transition:opacity 120ms ease,background-color 120ms ease}',
          '.dshws-switcher-row:hover .dshws-switcher-close{opacity:1}',
          '.dshws-switcher-close:hover{background:rgba(220,38,38,0.16);color:#ef4444}',
          '.dshws-views-layer{position:absolute;left:0;right:0;bottom:0;top:var(--dsh-frame-top-clearance,40px);z-index:25;pointer-events:none}',
          '.dshws-view-slot{position:absolute;inset:0;visibility:hidden;pointer-events:none;background:var(--dsw-alias-bg-base,#101217)}',
          '.dshws-view-slot[data-active="true"]{visibility:visible;pointer-events:auto}',
          '.dshws-webview{width:100%;height:100%;border:0;display:flex;background:var(--dsw-alias-bg-base,#101217)}',
          '.dshws-space-pill{position:absolute;top:10px;right:156px;z-index:40;display:inline-flex;align-items:center;gap:6px;padding:4px 8px 4px 10px;border-radius:999px;background:rgba(16,18,23,0.90);backdrop-filter:blur(8px);border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.22));color:#f3f4f6;font-size:12px;box-shadow:0 6px 20px rgba(0,0,0,0.35)}',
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
          '.dshws-banner{position:fixed;top:calc(var(--dsh-frame-top-clearance,40px) + 8px);left:50%;transform:translateX(-50%);z-index:1180;display:flex;align-items:center;gap:10px;padding:8px 14px;border-radius:10px;background:#1e3a8a;color:#eff6ff;border:1px solid #3b82f6;box-shadow:0 10px 28px rgba(0,0,0,0.35);font-size:12.5px}',
          '.dshws-toast{position:fixed;right:20px;bottom:20px;z-index:1300;padding:10px 14px;border-radius:9px;background:var(--dsw-alias-bg-layer-2,#1f2937);color:var(--dsw-alias-label-primary,#f9fafb);border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.20));box-shadow:0 12px 30px rgba(0,0,0,0.35);font-size:12.5px}',
          '.dshws-settings-grid{display:grid;grid-template-columns:208px minmax(0,1fr);gap:18px;max-width:1120px;margin:0 auto;padding:24px}',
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
          })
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

      function reloadSpaceById(spaceId) {
        if (!spaceId) return Promise.resolve()
        store.toast(roleText('正在重启空间 Host...', 'Restarting the workspace host…'), 'info')
        return postJson('/spaces/reload', { id: spaceId }).then(function (r) {
          if (!r.ok) {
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
            if (window.parent && window.parent !== window) {
              window.parent.postMessage({ channel: MSG_CHANNEL, action: 'switch-tab', tabId: tabId }, '*')
            }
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
            return shellAction(shell => shell.showHall(sidebarWidth ? {sidebarWidth} : {}))
          }
          try {
            if (window.dshWorkspaceTabs && typeof window.dshWorkspaceTabs.openHall === 'function') {
              window.dshWorkspaceTabs.openHall(subView || 'home')
              return
            }
            if (window.parent && window.parent !== window) {
              window.parent.postMessage({ channel: MSG_CHANNEL, action: 'open-hall', subView: subView || 'home' }, '*')
            }
          } catch (_e) {}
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
          void window.dshWorkspaceTabs.updateTraySpaces(payload)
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
              var portChanged = Boolean(rt.port && rt.launchUrl && rt.port !== tab.port && rt.state === 'running')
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
          } else if (!light) store.toast(sRes.error || roleText('空间列表格式错误', 'Invalid workspace list format'), 'error')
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
        if (window.dshHallShell) {
          store.set({switcherOpen:false,contextMenu:null})
          store.toast(roleText('正在打开空间…','Opening workspace…'))
          const toast=store.state.toast
          return shellAction(shell => shell.openSpace(spaceId,{safeMode:!!opts.safeMode})).then(result=>{
            if (toast===store.state.toast)store.set({toast:null})
            return result
          })
        }
        store.toast((opts.safeMode ? '[Safe Mode] ' : '') + 'Starting workspace...', 'info')
        return postJson('/spaces/start', { id: spaceId, safeMode: Boolean(opts.safeMode) }).then(function (res) {
          if (!res.ok) {
            store.toast(roleText('启动失败: ', 'Could not start the workspace: ') + res.error, 'error')
            return res
          }
          var rt = res.data.runtime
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
          store.set({ openTabs: nextTabs, activeTabId: spaceId, switcherOpen: false })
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
          store.set({ openTabs: nextTabs, activeTabId: nextActive, busyConfirm: null })
          if (window.dshHallShell?.closeSpace) return shellAction(shell=>shell.closeSpace(spaceId))
          if (hasNativeTabsBridge()) {
            try { window.dshWorkspaceTabs.close(spaceId) } catch (_e) {}
          }
          if (wasActive) activateTab('main')
          void refreshMainData()
        })
      }

      // ── 组件 1：统一「工作空间」下拉切换列表 + 右键菜单 + 繁忙关闭弹窗（Portal） ──
      function SwitcherOverlay() {
        var st = useWsStore()
        var els = []

        if (st.switcherOpen && window.dshHallShell) {
          const rect=st.switcherAnchorRect || {left:12,top:48}
          const close=()=>store.set({switcherOpen:false})
          els.push(h('div',{key:'shadow',className:'dshws-switcher-backdrop',onClick:close}),
            h('div',{key:'switcher',className:'dshws-switcher-pop',style:{left:Math.max(4,Math.min(rect.left,window.innerWidth-292)),top:Math.max(4,Math.min(rect.top,window.innerHeight-340)),maxHeight:'min(330px,95vh)',overflowY:'auto'}},
              roleButton(t('openHall'),()=>openHallView('home')),h(LaunchBar,{side:true,popup:true}),
              st.mode==='space' && roleButton(t('restart'),()=>{close();triggerSpaceSelfReload()})))
        } else if (st.switcherOpen) {
          var rect = st.switcherAnchorRect || { left: 20, top: 90 }
          var popStyle = {
            left: Math.min(Math.max(12, rect.left), Math.max(12, window.innerWidth - 292)),
            top: Math.min(Math.max(48, rect.top), Math.max(48, window.innerHeight - 340)),
          }
          els.push(
            h('div', {
              key: 'sw-bg',
              className: 'dshws-switcher-backdrop',
              onClick: function () { store.set({ switcherOpen: false, contextMenu: null }) },
            }),
            h('div', {
              key: 'sw-pop',
              className: 'dshws-switcher-pop',
              style: popStyle,
              role: 'menu',
            },
              h('div', {
                className: 'dshws-switcher-row',
                'data-active': st.activeTabId === 'main' && st.mode === 'main' ? 'true' : 'false',
                onClick: function () { activateTab('main') },
              },
                h('span', { className: 'dshws-dot dshws-dot-running' }),
                h('span', { style: { flex: 1 } }, t('mainView'))
              ),
              h('div', { style: { height: 1, background: 'var(--dsw-alias-border-l2,rgba(255,255,255,0.1))', margin: '6px 4px' } }),
              st.mode === 'space'
                ? h('div', {
                    className: 'dshws-switcher-row',
                    'data-active': 'true',
                    onClick: function () { store.set({ switcherOpen: false }) },
                  },
                    h('span', { className: 'dshws-dot dshws-dot-running' }),
                    h('span', { style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                      (st.spaceInfo && st.spaceInfo.spaceName) || t('workspaces')),
                    st.spaceInfo && st.spaceInfo.record && st.spaceInfo.record.isolationMode === 'isolated' &&
                      h('span', { className: 'dshws-badge dshws-badge-isolated', style: { fontSize: 10, padding: '1px 6px' } }, roleText('隔离', 'Isolated')),
                    h('button', {
                      type: 'button',
                      className: 'dshws-switcher-close',
                      style: { opacity: 0.85 },
                      title: roleText('重载空间 Host', 'Reload the workspace host'),
                      onClick: function (ev) {
                        ev.stopPropagation()
                        store.set({ switcherOpen: false })
                        triggerSpaceSelfReload()
                      },
                    }, '↻')
                  )
                : (function () {
                    var openById = {}
                    for (var oi = 0; oi < st.openTabs.length; oi++) openById[st.openTabs[oi].id] = st.openTabs[oi]
                    var allActive = (st.spaces || []).filter(function (s) { return s && !s.archived })
                    var sleeping = allActive.filter(function (s) { return !openById[s.id] })
                    if (st.openTabs.length === 0 && sleeping.length === 0) {
                      return h('div', { style: { padding: '6px 10px', fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } },
                        roleText('暂无工作空间，请点击下方进入大厅创建', 'No workspaces yet. Open Workspace Hall below to create one.'))
                    }
                    var items = []
                    st.openTabs.forEach(function (tab) {
                      var dotCls = tab.busy ? 'dshws-dot-busy' : (tab.state === 'running' ? 'dshws-dot-running' : (tab.state === 'keepalive' ? 'dshws-dot-keepalive' : 'dshws-dot-stopped'))
                      items.push(h('div', {
                        key: 'open-' + tab.id,
                        className: 'dshws-switcher-row',
                        'data-active': st.activeTabId === tab.id ? 'true' : 'false',
                        onClick: function () { activateTab(tab.id) },
                        onContextMenu: function (ev) {
                          ev.preventDefault()
                          ev.stopPropagation()
                          store.set({ contextMenu: { x: ev.clientX, y: ev.clientY, spaceId: tab.id } })
                        },
                      },
                        h('span', { className: 'dshws-dot ' + dotCls }),
                        h('span', { style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                          tab.name + (tab.safeMode ? ' [Safe]' : '')),
                        (function () {
                          var spMatch = (st.spaces || []).find(function (x) { return x.id === tab.id })
                          return spMatch && spMatch.isolationMode === 'isolated'
                            ? h('span', { className: 'dshws-badge dshws-badge-isolated', style: { fontSize: 10, padding: '1px 6px' } }, roleText('隔离', 'Isolated'))
                            : null
                        })(),
                        h('button', {
                          type: 'button',
                          className: 'dshws-switcher-close',
                          title: t('restart'),
                          onClick: function (ev) {
                            ev.stopPropagation()
                            void reloadSpaceById(tab.id)
                          },
                        }, '↻'),
                        h('button', {
                          type: 'button',
                          className: 'dshws-switcher-close',
                          title: t('closeTab'),
                          onClick: function (ev) {
                            ev.stopPropagation()
                            void requestCloseTab(tab.id, false)
                          },
                        }, '×')
                      ))
                    })
                    if (sleeping.length > 0) {
                      if (st.openTabs.length > 0) {
                        items.push(h('div', { key: 'sleep-sep', style: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary,#6b7280)', padding: '6px 10px 2px', fontWeight: 500 } },
                          roleText('点击直接启动空间', 'Click to start the workspace')))
                      }
                      sleeping.forEach(function (sp) {
                        var missing = sp.dirHealth && !sp.dirHealth.ok
                        items.push(h('div', {
                          key: 'sleep-' + sp.id,
                          className: 'dshws-switcher-row',
                          title: missing ? roleText('绑定目录丢失，点击前往重新定位', 'The linked directory is missing. Click to locate it.') : (roleText('点击直接启动工作空间「', 'Click to start “') + sp.name + roleText('」', '”')),
                          onClick: function () {
                            store.set({ switcherOpen: false, contextMenu: null })
                            if (missing) {
                              store.set({ selectedDetailId: sp.id })
                              openHallView('details')
                              return
                            }
                            void openSpaceTab(sp.id)
                          },
                          onContextMenu: function (ev) {
                            ev.preventDefault()
                            ev.stopPropagation()
                            store.set({ contextMenu: { x: ev.clientX, y: ev.clientY, spaceId: sp.id } })
                          },
                        },
                          h('span', { className: 'dshws-dot ' + (missing ? 'dshws-dot-error' : 'dshws-dot-stopped') }),
                          h('span', { style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, sp.name),
                          renderIsolationBadge(sp.isolationMode, true),
                          h('span', { style: { fontSize: 11, color: missing ? '#ef4444' : 'var(--dsw-alias-label-tertiary,#6b7280)', flexShrink: 0 } },
                            missing ? roleText('目录缺失', 'Directory missing') : roleText('▶ 启动', '▶ Start'))
                        ))
                      })
                    }
                    return items
                  })(),
              h('div', { style: { height: 1, background: 'var(--dsw-alias-border-l2,rgba(255,255,255,0.1))', margin: '6px 4px' } }),
              h('div', {
                className: 'dshws-switcher-row',
                onClick: function () { openHallView('home') },
              },
                h('span', { style: { fontWeight: 700, fontSize: 15, width: 14, textAlign: 'center' } }, '+'),
                h('span', null, t('openHall'))
              )
            )
          )
        }

        // 右键菜单（重启空间 / 停止 host / 安全模式 / 打开详情）
        if (st.contextMenu) {
          var cm = st.contextMenu
          els.push(
            h('div', {
              key: 'cm-pop',
              className: 'dshws-switcher-pop',
              style: { left: Math.min(cm.x, window.innerWidth - 200), top: Math.min(cm.y, window.innerHeight - 180), width: 186, zIndex: 1220 },
            },
              h('div', {
                className: 'dshws-switcher-row',
                onClick: function () {
                  store.set({ contextMenu: null, switcherOpen: false })
                  void reloadSpaceById(cm.spaceId)
                },
              }, t('restart')),
              h('div', {
                className: 'dshws-switcher-row',
                onClick: function () {
                  store.set({ contextMenu: null, switcherOpen: false })
                  void openSpaceTab(cm.spaceId, { safeMode: true })
                },
              }, t('safeModeOpen')),
              h('div', {
                className: 'dshws-switcher-row',
                onClick: function () {
                  store.set({ contextMenu: null, switcherOpen: false, selectedDetailId: cm.spaceId })
                  openHallView('details')
                },
              }, t('cardDetails')),
              h('div', {
                className: 'dshws-switcher-row',
                style: { color: '#ef4444' },
                onClick: function () {
                  store.set({ contextMenu: null, switcherOpen: false })
                  void requestCloseTab(cm.spaceId, true)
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
              h('div', { className: 'dshws-modal-box', style: { width: 460 } },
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
                  h('button', { type: 'button', className: 'dshws-btn', onClick: function () { store.set({ busyConfirm: null }) } }, roleText('取消（不关闭）', 'Cancel and keep open')),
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

        // 注（Q67）：原生 WebContentsView 模式已彻底取消右上角悬浮胶囊（绝不遮挡官方 ☰/…/◫ 三键），
        // 返回主界面 / 重载空间 / 打开大厅统一通过左侧栏「工作空间」按钮（带绿点状态标）完成。

        // 空间内插件变更提示条（Q37）
        if (st.mode === 'space' && st.needsReload) {
          els.push(
            h('div', { key: 'reload-banner', className: 'dshws-banner' },
              h('span', null, t('needsReload')),
              h('button', {
                type: 'button',
                className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                onClick: function () {
                  store.set({ needsReload: false })
                  triggerSpaceSelfReload()
                },
              }, t('reloadNow')),
              h('button', {
                type: 'button',
                className: 'dshws-btn dshws-btn-sm',
                onClick: function () { store.set({ needsReload: false }) },
              }, t('dismiss'))
            )
          )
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

      // ── 组件 2：零补丁多标签视口层（严格遵守 DesktopBrowserGuests 租约握手协议 + 永不锁死逃生胶囊） ──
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

        // 1. 获取官方 DesktopBrowserGuests 租约（main.js:24229-24247），卸载时自动 release
        React.useEffect(function () {
          var cancelled = false
          var activeLease = null
          navigatedRef.current = false
          setLeaseInfo(null)
          setPhase('acquiring')
          setErrText('')

          var browserApi = window.dshDesktop && window.dshDesktop.browser
          if (!browserApi || typeof browserApi.acquire !== 'function') {
            setPhase('error')
            setErrText(roleText('当前桌面端未暴露 dshDesktop.browser 租约接口，可点击下方按钮在系统浏览器中打开，或先安装 WebContentsView 补丁。', 'This desktop app does not expose the dshDesktop.browser lease API. Use the button below to open the workspace in your browser, or install the WebContentsView patch.'))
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

          function onFinishLoad() {
            try {
              var curUrl = typeof el.getURL === 'function' ? el.getURL() : ''
              if (curUrl && curUrl.indexOf('about:blank') !== 0) {
                clearTimeout(loadTimeout)
                setPhase('ready')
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

          el.addEventListener('dom-ready', onDomReady)
          el.addEventListener('did-finish-load', onFinishLoad)
          el.addEventListener('did-fail-load', onFailLoad)
          el.addEventListener('crashed', onCrashed)
          return function () {
            cancelled = true
            clearTimeout(navigationTimer)
            clearTimeout(loadTimeout)
            el.removeEventListener('dom-ready', onDomReady)
            el.removeEventListener('did-finish-load', onFinishLoad)
            el.removeEventListener('did-fail-load', onFailLoad)
            el.removeEventListener('crashed', onCrashed)
          }
        }, [leaseInfo, tab.launchUrl])

        function reloadView() {
          retry()
        }

        function reloadSpaceHost() {
          setPhase('loading')
          setErrText('')
          store.toast(roleText('正在重启空间 Host 并加载最新插件配置...', 'Restarting the workspace host with the latest plugin settings…'), 'info')
          void postJson('/spaces/reload', { id: tab.id, safeMode: Boolean(tab.safeMode) }).then(function (r) {
            if (!r.ok) {
              setPhase('error')
              setErrText(roleText('重启空间失败: ', 'Could not restart the workspace: ') + r.error)
              return
            }
            var rt = r.data.runtime
            var nextTabs = store.state.openTabs.map(function (x) {
              return x.id === tab.id
                ? Object.assign({}, x, { launchUrl: rt.launchUrl, origin: rt.origin, port: rt.port, state: rt.state || 'running' })
                : x
            })
            store.set({ openTabs: nextTabs })
          })
        }

        return h('div', {
          className: 'dshws-view-slot',
          'data-active': active ? 'true' : 'false',
        },
          // 永不被遮挡的右上角迷你控制胶囊：返回主界面 / 重载空间 Host（生效新插件）/ 刷新页面 / 关闭
          h('div', { className: 'dshws-space-pill' },
            h('span', { className: 'dshws-dot ' + (tab.busy ? 'dshws-dot-busy' : 'dshws-dot-running') }),
            h('span', { style: { maxWidth: 140, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 600 } }, tab.name),
            h('button', {
              type: 'button',
              className: 'dshws-btn dshws-btn-sm',
              style: { height: 22, padding: '0 8px', fontSize: 11.5 },
              onClick: function () { activateTab('main') },
            }, '← ' + t('mainView')),
            h('button', {
              type: 'button',
              className: 'dshws-btn dshws-btn-sm',
              style: { height: 22, padding: '0 8px', fontSize: 11.5 },
              title: roleText('重启空间 Host 并重新加载最新勾选的插件', 'Restart the workspace host and load the latest plugin selection'),
              onClick: reloadSpaceHost,
            }, roleText('↻ 重载空间', '↻ Reload workspace')),
            h('button', {
              type: 'button',
              className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
              style: { height: 22, padding: '0 7px', fontSize: 11.5 },
              title: t('closeTab'),
              onClick: function () { void requestCloseTab(tab.id, false) },
            }, '×')
          ),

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
        if (st.mode !== 'main' || hasNativeTabsBridge()) return null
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
            h('div', { style: { fontSize: 13, fontWeight: 600 } }, title + roleText('（已选 ', ' (selected: ') + selected.length + roleText(' / 共 ', ' / ') + items.length + roleText('）', ')')),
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
        var seen = {}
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
          var visSet = {}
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
          groups[pKey].push({ key: key, label: label, provider: m.provider || pKey, id: m.id || key })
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
              roleText('模型白名单（已选 ', 'Model allowlist (selected: ') + selected.length + roleText(' / 共发现 ', ' / ') + models.length + roleText(' 个模型；不选则暂不限制）', ' detected; leave empty for unrestricted access)')),
            h('div', { style: { display: 'flex', gap: 6 } },
              h('input', {
                className: 'dshws-input',
                style: { width: 190, height: 28, padding: '4px 8px', fontSize: 12 },
                placeholder: roleText('搜索 provider / 模型名...', 'Search by provider or model…'),
                value: search,
                onChange: function (e) { setSearch(e.target.value) },
              }),
              selected.length > 0 && h('button', {
                type: 'button',
                className: 'dshws-btn dshws-btn-sm',
                onClick: function () {
                  props.onChange({ allowed: [], defaultModel: null, allowSubagentOtherModels: false, subagentAllowedModels: [] })
                },
              }, roleText('清空', 'Clear'))
            )
          ),

          groupNames.length === 0
            ? h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)', padding: '8px 0' } },
                models.length === 0 ? roleText('未自动探测到模型（可在下方手动输入 provider/model 添加，或先在主界面设置配置模型提供方）', 'No models detected. Enter provider/model below or configure a provider in the main app settings.') : roleText('没有匹配搜索条件的模型', 'No models match your search.'))
            : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10, maxHeight: 260, overflow: 'auto', padding: 10, borderRadius: 8, background: 'var(--dsw-alias-bg-base,#111318)', border: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1))' } },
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
                    h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6 } },
                      items.map(function (item) {
                        var checked = selected.indexOf(item.key) >= 0
                        var isDef = checked && defaultModel === item.key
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
          h('div', { className: 'dshws-input-row' },
            h('input', {
              className: 'dshws-input',
              style: { height: 30, fontSize: 12 },
              placeholder: roleText('手动添加模型（格式：provider/modelId，如 easy-cliproxyapi/claude-sonnet-4）', 'Add a model as provider/modelId, e.g. easy-cliproxyapi/claude-sonnet-4'),
              value: manual,
              onChange: function (e) { setManual(e.target.value) },
              onKeyDown: function (e) { if (e.key === 'Enter') { e.preventDefault(); addManualModel() } },
            }),
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: addManualModel }, roleText('＋ 添加', '+ Add'))
          ),

          // 子代理可选空间白名单模型配置（用户新需求）
          h('div', { style: { padding: 10, borderRadius: 8, background: 'var(--dsw-alias-bg-base,#111318)', border: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1))' } },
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

      // ── 隔离模式默认配置、徽章、折叠高级选项与按需同步插件配置弹窗（Q1–Q14） ──
      var DEFAULT_ISO_OPTS = {
        credentialsPolicy: 'isolated-snapshot',
        initialCredentialsSnapshot: true,
        physicalCopyAssets: true,
        smartConflictAvoidance: true,
        inheritPluginConfigsOnCreate: false,
        controlPlaneScope: 'full',
      }

      function normalizeClientIsoOpts(raw) {
        var s = (raw && typeof raw === 'object') ? raw : {}
        return {
          credentialsPolicy: s.credentialsPolicy === 'layered-ro' ? 'layered-ro' : 'isolated-snapshot',
          initialCredentialsSnapshot: s.initialCredentialsSnapshot !== false,
          physicalCopyAssets: s.physicalCopyAssets !== false,
          smartConflictAvoidance: s.smartConflictAvoidance !== false,
          inheritPluginConfigsOnCreate: Boolean(s.inheritPluginConfigsOnCreate),
          controlPlaneScope: s.controlPlaneScope === 'minimal' ? 'minimal' : 'full',
        }
      }

      function renderIsolationBadge(mode, compact) {
        if (mode !== 'isolated') return null
        return h('span', {
          className: 'dshws-badge dshws-badge-isolated',
          style: compact ? { fontSize: 10.5, padding: '1px 6px' } : undefined,
          title: roleText('隔离模式：MCP 与插件完全单开、零业务进程共享', 'Isolated mode: MCP servers and plugins run in separate processes with no shared application processes.'),
        }, compact ? roleText('隔离', 'Isolated') : roleText('🛡 隔离模式', '🛡 Isolated mode'))
      }

      function ExperienceEditor({value, onChange, record, local}) {
        const tr = roleText, actual = (record?.experienceMode || value) === 'studio' ? 'studio' : 'classic'
        const [pending,setPending] = React.useState(false)
        const [hint,setHint] = React.useState('')
        React.useEffect(() => setHint(''),[record?.id])
        function choose(next) {
          if (pending || actual === next) return
          if (!record) return onChange(next)
          return save({experienceMode:next})
        }
        async function save(patch) {
          setPending(true);setHint('')
          const response = await postJson(local?'/space-settings':'/spaces/update',local?{patch}:{id:record.id,patch})
          if (!response.ok) { setHint(response.error);setPending(false);return }
          setHint(response.data.needsReload ? tr('已保存。请在本轮结束后手动重载空间，完成切换。','Saved. Reload the workspace after this turn to finish switching.') : t('saved'))
          await (local ? refreshSpaceInfo() : refreshMainData())
          setPending(false)
        }
        return h('section',{className:'wsx wsx-stack'},
          h('h3',null,tr('使用方式','Experience')),
          h('div',{className:'wsx-grid',role:'group','aria-label':tr('使用方式','Experience')},
            [['classic',tr('简洁模式','Classic'),tr('使用官方对话和会话中枢。暂停角色，保留历史。','Standard chat and Session Hub. Pause roles without losing history.')],
             ['studio',tr('允许选择角色','Studio (allow roles)'),tr('可为新对话设默认角色，或按对话选择。','Set a default for new chats or choose per conversation.')]].map(([id,title,desc])=>
              h('button',{key:id,type:'button',className:'wsx-choice','data-experience':id,'aria-pressed':actual===id,disabled:pending,onClick:()=>choose(id)},
                h('div',null,title),h('div',{className:'wsx-note'},desc)))),
          record && h('div',{className:'wsx-note'},tr('切换保留配置和会话，不改变运行隔离方式。','Switching preserves settings, conversations and runtime isolation.')),
          record && actual==='studio' && h('details',null,
            h('summary',null,tr('单独启停空间增强模块','Enable individual modules')),
            h('div',{className:'wsx-row',style:{paddingBlock:8}},[['dashboard',tr('首页','Home')],['presets',tr('预设与工具箱','Presets')],['flows',tr('流程与技能','Flows')],['knowledge',tr('上下文与知识','Knowledge')]].map(([id,label])=>{
              const off=record.studioDisabled || []
              return h('label',{key:id},h('input',{type:'checkbox',checked:!off.includes(id),disabled:pending,
                onChange:e=>save({studioDisabled:e.target.checked?off.filter(k=>k!==id):[...off,id]})}),label)
            })),h('span',{className:'wsx-note'},tr('取消勾选会停用相应增强，保留已有数据。角色开关在个人角色库。','Disabling a module retains its data. Roles have their own switch.'))),
          hint && h('div',{role:'status'},hint))
      }

      function IsolationModeEditor(props) {
        var mode = props.isolationMode === 'isolated' ? 'isolated' : 'normal'
        var opts = normalizeClientIsoOpts(props.isolationOptions)
        var _openAdv = React.useState(false)
        var openAdv = _openAdv[0], setOpenAdv = _openAdv[1]

        function patchOpt(patch) {
          if (typeof props.onChangeOptions === 'function') {
            props.onChangeOptions(Object.assign({}, opts, patch))
          }
        }

        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
          h('div', { style: { fontSize: 12.5, fontWeight: 600 } }, props.title || roleText('工作空间运行模式', 'Workspace runtime mode')),
          h('div', { className: 'dshws-mode-grid' },
            h('button', {
              type: 'button',
              className: 'dshws-mode-card',
              'data-active': mode === 'normal' ? 'true' : 'false',
              onClick: function () { if (typeof props.onChangeMode === 'function') props.onChangeMode('normal') },
            },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 } },
                h('strong', { style: { fontSize: 13 } }, roleText('普通模式（默认）', 'Normal (default)')),
                h('span', { className: 'dshws-badge' }, roleText('省资源 · 混合共享', 'Low overhead · Shared resources'))
              ),
              h('div', { style: { fontSize: 11.5, lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                roleText('复用主界面共享 MCP 池、分层只读凭据与轻量插件软链，低内存秒开，同时支持空间独占扩展。', 'Uses the main app’s MCP pool, layered read-only credentials and plugin links for fast startup and low memory use. You can also add workspace-only extensions.'))
            ),
            h('button', {
              type: 'button',
              className: 'dshws-mode-card',
              'data-active': mode === 'isolated' ? 'true' : 'false',
              'data-isolated': 'true',
              onClick: function () { if (typeof props.onChangeMode === 'function') props.onChangeMode('isolated') },
            },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 } },
                h('strong', { style: { fontSize: 13 } }, roleText('🛡 隔离模式', '🛡 Isolated')),
                h('span', { className: 'dshws-badge dshws-badge-isolated' }, roleText('完全单开 · 零共享进程', 'Independent · No shared processes'))
              ),
              h('div', { style: { fontSize: 11.5, lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                roleText('所有 MCP 与插件完全独立单开，不共享任何业务进程；凭据与代码物理断连，默认不写入主界面插件配置（可随时按需手动同步）。', 'Runs MCP servers and plugins in separate processes, with independent credentials and code. By default, plugin settings from the main app are not copied. You can sync them manually at any time.'))
            )
          ),

          mode === 'isolated' && h('div', { className: 'dshws-adv-box' },
            h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
              h('button', {
                type: 'button',
                className: 'dshws-btn dshws-btn-sm',
                style: { border: 0, background: 'transparent', padding: '2px 4px', fontWeight: 600 },
                onClick: function () { setOpenAdv(!openAdv) },
              }, (openAdv ? '▾ ' : '▸ ') + roleText('隔离模式高级选项（折叠）', 'Advanced isolation options')),
              h('span', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } },
                opts.credentialsPolicy === 'isolated-snapshot' ? roleText('凭据断连', 'Isolated credentials') : roleText('分层凭据', 'Layered credentials'),
                ' · ', opts.physicalCopyAssets ? roleText('物理复制', 'Local copies') : roleText('软链复用', 'Symbolic links'),
                ' · ', opts.smartConflictAvoidance ? roleText('智能防冲突', 'Avoid port conflicts') : roleText('原始端口', 'Original ports'),
                ' · ', opts.inheritPluginConfigsOnCreate ? roleText('创建即同步插件配置', 'Sync plugin settings on creation') : roleText('插件配置默认留白', 'Start without plugin settings')
              )
            ),
            openAdv && h('div', { style: { display: 'flex', flexDirection: 'column', gap: 9, paddingTop: 6, borderTop: '1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.16))', fontSize: 12.5 } },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' } },
                h('div', null,
                  h('div', { style: { fontWeight: 600 } }, roleText('1. 凭据隔离策略', '1. Credential isolation')),
                  h('div', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, roleText('默认极致断连：运行期绝不读取或监听主界面 .credentials.yaml', 'By default, the workspace never reads or monitors the main app’s .credentials.yaml at runtime.'))
                ),
                h('select', {
                  className: 'dshws-select',
                  style: { width: 220 },
                  value: opts.credentialsPolicy,
                  onChange: function (e) { patchOpt({ credentialsPolicy: e.target.value }) },
                },
                  h('option', { value: 'isolated-snapshot' }, roleText('极致断连（仅空间私有快照 · 默认）', 'Private snapshot only (default)')),
                  h('option', { value: 'layered-ro' }, roleText('分层只读回退主界面凭据', 'Read-only fallback to main app'))
                )
              ),
              h('label', { style: { display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer' } },
                h('input', { type: 'checkbox', checked: opts.initialCredentialsSnapshot, onChange: function (e) { patchOpt({ initialCredentialsSnapshot: e.target.checked }) } }),
                h('span', null, h('strong', null, roleText('2. 创建时自动拍一次主界面凭据快照', '2. Take a one-time snapshot of main app credentials on creation')), roleText('（默认开启，保证创建后立即可用模型；取消勾选则为纯空凭据）', ' (On by default so models are available immediately. Turn off to start with no credentials.)'))
              ),
              h('label', { style: { display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer' } },
                h('input', { type: 'checkbox', checked: opts.physicalCopyAssets, onChange: function (e) { patchOpt({ physicalCopyAssets: e.target.checked }) } }),
                h('span', null, h('strong', null, roleText('3. 彻底物理复制插件、Skills 与轻量工具', '3. Copy plugins, skills and local tools into the workspace')), roleText('（默认开启，100% 免疫主界面插件升级或卸载；取消勾选则改用轻量软链）', ' (On by default to keep local copies independent of plugin upgrades and removals in the main app. Turn off to use symbolic links.)'))
              ),
              h('label', { style: { display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer' } },
                h('input', { type: 'checkbox', checked: opts.smartConflictAvoidance, onChange: function (e) { patchOpt({ smartConflictAvoidance: e.target.checked }) } }),
                h('span', null, h('strong', null, roleText('4. 智能冲突避让', '4. Avoid conflicts automatically')), roleText('（默认开启：自动隔离 playwright 浏览器目录，并为 opencode-pool 等分配 18800+ 独立端口并改写 baseURL）', ' (On by default. Isolates the Playwright browser directory, assigns dedicated ports starting at 18800 to services such as opencode-pool, and updates baseURL.)'))
              ),
              h('label', { style: { display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer' } },
                h('input', { type: 'checkbox', checked: opts.inheritPluginConfigsOnCreate, onChange: function (e) { patchOpt({ inheritPluginConfigsOnCreate: e.target.checked }) } }),
                h('span', null, h('strong', null, roleText('5. 创建时自动继承主界面插件配置与 plugin-data', '5. Copy plugin settings and plugin-data from the main app on creation')), roleText('（默认关闭留白；需要时推荐在空间设置里按需手动勾选同步）', ' (Off by default. You can sync individual plugins later in workspace settings.)'))
              ),
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' } },
                h('div', null,
                  h('div', { style: { fontWeight: 600 } }, roleText('6. 管理控制面范围', '6. Management controls')),
                  h('div', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, roleText('精简模式将禁用大厅实时硬件遥测与跨空间委托，仅保留启停与重载', 'Minimal mode keeps only start, stop and reload. It disables live hardware metrics in Workspace Hall and cross-workspace delegation.'))
                ),
                h('select', {
                  className: 'dshws-select',
                  style: { width: 220 },
                  value: opts.controlPlaneScope,
                  onChange: function (e) { patchOpt({ controlPlaneScope: e.target.value }) },
                },
                  h('option', { value: 'full' }, roleText('完整控制面（遥测/托盘/委托 · 默认）', 'Full: metrics, tray, delegation (default)')),
                  h('option', { value: 'minimal' }, roleText('精简控制面（仅启停与重载）', 'Minimal: start, stop, reload'))
                )
              )
            )
          )
        )
      }

      // ── 弹窗：按需从主界面手动同步插件配置与 plugin-data（Q12） ──────────
      function PluginConfigSyncModal(props) {
        var open = Boolean(props.open)
        var _loading = React.useState(false)
        var loading = _loading[0], setLoading = _loading[1]
        var _items = React.useState([])
        var items = _items[0], setItems = _items[1]
        var _selected = React.useState([])
        var selected = _selected[0], setSelected = _selected[1]
        var _syncCordis = React.useState(true)
        var syncCordis = _syncCordis[0], setSyncCordis = _syncCordis[1]
        var _syncData = React.useState(true)
        var syncData = _syncData[0], setSyncData = _syncData[1]
        var _submitting = React.useState(false)
        var submitting = _submitting[0], setSubmitting = _submitting[1]

        React.useEffect(function () {
          if (!open) return
          setLoading(true)
          var url = props.spaceId
            ? ('/spaces/syncable-plugin-configs?id=' + encodeURIComponent(props.spaceId))
            : '/syncable-plugin-configs'
          requestJson(url).then(function (r) {
            setLoading(false)
            var list = (r.ok && r.data && Array.isArray(r.data.items)) ? r.data.items : []
            setItems(list)
            setSelected(list.filter(function (x) { return x.hasCordisConfig || x.hasPluginData }).map(function (x) { return x.id }))
          })
        }, [open, props.spaceId])

        if (!open) return null

        function toggleOne(id) {
          if (selected.indexOf(id) >= 0) setSelected(selected.filter(function (x) { return x !== id }))
          else setSelected(selected.concat([id]))
        }

        function doSync() {
          if (selected.length === 0) {
            store.toast(roleText('请至少勾选一个要同步配置的插件', 'Select at least one plugin to sync.'), 'error')
            return
          }
          if (!syncCordis && !syncData) {
            store.toast(roleText('请至少勾选一项同步内容（插件设置 或 plugin-data）', 'Select plugin settings, plugin-data or both.'), 'error')
            return
          }
          setSubmitting(true)
          var url = props.spaceId ? '/spaces/sync-plugin-configs' : '/sync-plugin-configs'
          var body = {
            pluginIds: selected,
            syncCordisConfig: syncCordis,
            syncPluginData: syncData,
          }
          if (props.spaceId) body.id = props.spaceId
          postJson(url, body).then(function (r) {
            setSubmitting(false)
            if (!r.ok) {
              store.toast(roleText('同步插件配置失败: ', 'Could not sync plugin settings: ') + r.error, 'error')
              return
            }
            var d = r.data || {}
            var cCnt = (d.syncedCordisIds && d.syncedCordisIds.length) || 0
            var dCnt = (d.syncedDataIds && d.syncedDataIds.length) || 0
            store.toast(roleText('已同步 ', 'Synced Cordis settings: ') + cCnt + roleText(' 项 Cordis 插件设置、', ' · plugin-data directories: ') + dCnt + roleText(' 个 plugin-data 目录（共 ', ' · files copied: ') + (d.filesCopied || 0) + roleText(' 个文件，隔离端口已自动保护）', '. Dedicated ports were preserved.'))
            if (typeof props.onDone === 'function') props.onDone(d)
            if (typeof props.onClose === 'function') props.onClose()
          })
        }

        return h('div', {
          className: 'dshws-modal-mask',
          onClick: function (ev) { if (ev.target === ev.currentTarget && props.onClose) props.onClose() },
        },
          h('div', { className: 'dshws-modal', style: { maxWidth: 620 } },
            h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 } },
              h('strong', { style: { fontSize: 15 } }, roleText('从主界面按需同步插件配置', 'Sync plugin settings from the main app')),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', 'aria-label': roleText('关闭', 'Close'), onClick: props.onClose }, '×')
            ),
            h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)', marginBottom: 12, lineHeight: 1.55 } },
              roleText('隔离模式默认不写入主界面插件配置。勾选下方需要同步的插件与内容后执行一次性快照拷贝；本空间已分配的防冲突端口（如 opencode-pool 独立端口）将自动保留，绝不会被主界面覆写。', 'Isolated mode does not copy plugin settings from the main app by default. Choose the plugins and data to copy once. Dedicated ports already assigned to this workspace (for example, for opencode-pool) will be preserved.')),
            h('div', { style: { display: 'flex', gap: 16, flexWrap: 'wrap', padding: '8px 10px', borderRadius: 8, background: 'var(--dsw-alias-bg-base,#101217)', marginBottom: 10, fontSize: 12.5 } },
              h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' } },
                h('input', { type: 'checkbox', checked: syncCordis, onChange: function (e) { setSyncCordis(e.target.checked) } }),
                h('span', null, roleText('同步插件设置（cordis.patch.yml）', 'Sync plugin settings (cordis.patch.yml)'))
              ),
              h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' } },
                h('input', { type: 'checkbox', checked: syncData, onChange: function (e) { setSyncData(e.target.checked) } }),
                h('span', null, roleText('同步插件数据目录（plugin-data）', 'Sync plugin data directories (plugin-data)'))
              )
            ),
            h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, fontSize: 12 } },
              h('span', { style: { color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, roleText('已选 ', 'Selected ') + selected.length + ' / ' + items.length + roleText(' 个插件', ' plugins')),
              h('div', { style: { display: 'flex', gap: 6 } },
                h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { setSelected(items.map(function (x) { return x.id })) } }, roleText('全选', 'Select all')),
                h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { setSelected([]) } }, roleText('清空', 'Clear'))
              )
            ),
            loading
              ? h('div', { style: { padding: 18, textAlign: 'center', fontSize: 12.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, roleText('正在扫描主界面可同步插件配置...', 'Checking the main app for plugin settings…'))
              : items.length === 0
                ? h('div', { style: { padding: 18, textAlign: 'center', fontSize: 12.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, roleText('当前空间白名单中暂无可同步的第三方插件', 'No third-party plugins on this workspace’s allowlist are available to sync.'))
                : h('div', { style: { maxHeight: 280, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 14 } },
                    items.map(function (it) {
                      var checked = selected.indexOf(it.id) >= 0
                      return h('label', {
                        key: it.id,
                        style: {
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 10,
                          padding: '8px 10px',
                          borderRadius: 8,
                          cursor: 'pointer',
                          border: '1px solid ' + (checked ? '#3b82f6' : 'var(--dsw-alias-border-l2,rgba(148,163,184,0.16))'),
                          background: checked ? 'rgba(59,130,246,0.08)' : 'var(--dsw-alias-bg-base,#101217)',
                        },
                      },
                        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 } },
                          h('input', { type: 'checkbox', checked: checked, onChange: function () { toggleOne(it.id) } }),
                          h('div', { style: { minWidth: 0 } },
                            h('div', { style: { fontSize: 13, fontWeight: 600 } }, it.title || it.id),
                            h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, it.id)
                          )
                        ),
                        h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap', justifyContent: 'flex-end' } },
                          it.hasCordisConfig && h('span', { className: 'dshws-badge dshws-tag-main' }, roleText('有 Cordis 设置', 'Cordis settings')),
                          it.hasPluginData && h('span', { className: 'dshws-badge dshws-tag-official' }, roleText('有数据 (', 'Data files (') + it.pluginDataFiles + ')'),
                          !it.hasCordisConfig && !it.hasPluginData && h('span', { className: 'dshws-badge' }, roleText('主界面无配置', 'No settings in main app')),
                          it.assignedPort && h('span', { className: 'dshws-badge dshws-badge-isolated' }, roleText('端口 ', 'Port ') + it.assignedPort + roleText(' 已保护', ' protected'))
                        )
                      )
                    })
                  ),
            h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8 } },
              h('button', { type: 'button', className: 'dshws-btn', onClick: props.onClose }, roleText('取消', 'Cancel')),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-primary', disabled: submitting || loading, onClick: doSync }, submitting ? roleText('同步中...', 'Syncing…') : roleText('确认同步选中项', 'Sync selected'))
            )
          )
        )
      }

      // ── 模板全维度摘要格式化助手 ──────────────────────────────────────────
      function formatTemplateSummary(tpl) {
        if (!tpl || typeof tpl !== 'object') return ''
        var parts = []
        parts.push(tpl.experienceMode === 'studio' ? roleText('允许选择角色','Studio') : roleText('简洁模式','Classic'))
        if (tpl.isolationMode === 'isolated') parts.push(roleText('隔离模式', 'Isolated'))
        parts.push(roleText('插件 ', 'Plugins: ') + ((tpl.plugins && tpl.plugins.length) || 0))
        parts.push(roleText('组 ', 'Tool groups: ') + ((tpl.allowedGroups && tpl.allowedGroups.length) || 0))
        parts.push(roleText('模型 ', 'Models: ') + ((tpl.models && tpl.models.allowed && tpl.models.allowed.length) || 0))
        var skCount = (tpl.allowedSkills && tpl.allowedSkills.length) || 0
        if (skCount > 0) parts.push('Skills ' + skCount)
        var ltCount = (tpl.allowedLocalTools && tpl.allowedLocalTools.length) || 0
        if (ltCount > 0) parts.push(roleText('轻量工具 ', 'Local tools: ') + ltCount)
        var sdCount = (tpl.sharedPluginData && tpl.sharedPluginData.length) || 0
        if (sdCount > 0) parts.push(roleText('共享数据 ', 'Shared data: ') + sdCount)
        var blkCount = (tpl.context && tpl.context.mandatoryBlocks && tpl.context.mandatoryBlocks.length) || 0
        if (blkCount > 0) parts.push(roleText('必注块 ', 'Required blocks: ') + blkCount)
        var envCount = tpl.env ? Object.keys(tpl.env).length : 0
        if (envCount > 0) parts.push(roleText('环境变量 ', 'Environment variables: ') + envCount)
        if (tpl.appSettings && (tpl.appSettings.cordisOutsideYaml || (tpl.appSettings.presetFileCount || 0) > 0)) {
          parts.push(roleText('含独立App设置', 'Includes workspace app settings'))
        }
        return parts.join(' · ')
      }

      // ── 组件 3：创建工作空间（Step 1 直接套用全维度模板 → 一键直建或逐步微调） ──
      function CreateWorkspaceView(props) {
        var st = useWsStore()
        var _mode = React.useState('wizard') // 'wizard' | 'quick'
        var mode = _mode[0], setMode = _mode[1]
        var _step = React.useState(1)
        var step = _step[0], setStep = _step[1]
        var _name = React.useState('')
        var name = _name[0], setName = _name[1]
        var [experienceMode,setExperienceMode] = React.useState('classic')
        var _isoMode = React.useState('normal')
        var isolationMode = _isoMode[0], setIsolationMode = _isoMode[1]
        var _isoOpts = React.useState(function () { return Object.assign({}, DEFAULT_ISO_OPTS) })
        var isolationOptions = _isoOpts[0], setIsolationOptions = _isoOpts[1]
        var _primary = React.useState('')
        var primaryDir = _primary[0], setPrimaryDir = _primary[1]
        var _extraDirs = React.useState([])
        var extraDirs = _extraDirs[0], setExtraDirs = _extraDirs[1]
        var _ledgerMode = React.useState('shared-primary')
        var ledgerMode = _ledgerMode[0], setLedgerMode = _ledgerMode[1]
        var _ledgerProto = React.useState('v3')
        var ledgerProto = _ledgerProto[0], setLedgerProto = _ledgerProto[1]
        var _autoInitLedger = React.useState(true)
        var autoInitLedger = _autoInitLedger[0], setAutoInitLedger = _autoInitLedger[1]
        var _plugins = React.useState([])
        var selPlugins = _plugins[0], setSelPlugins = _plugins[1]
        var _pluginCfgSnap = React.useState({})
        var pluginConfigsSnapshot = _pluginCfgSnap[0], setPluginConfigsSnapshot = _pluginCfgSnap[1]
        var _groups = React.useState(['builtin:core', 'builtin:filesystem', 'builtin:shell', 'builtin:subagent', 'builtin:skills', 'plugin:dsh-isolated-workspaces', 'plugin:dsh-ledger-memory'])
        var selGroups = _groups[0], setSelGroups = _groups[1]
        var _modelsCfg = React.useState({ allowed: [], defaultModel: null, allowSubagentOtherModels: false, subagentAllowedModels: [], defaultParams: {} })
        var modelsCfg = _modelsCfg[0], setModelsCfg = _modelsCfg[1]
        var _skills = React.useState([])
        var selSkills = _skills[0], setSelSkills = _skills[1]
        var _localTools = React.useState([])
        var selLocalTools = _localTools[0], setSelLocalTools = _localTools[1]
        var _sharedData = React.useState([])
        var selSharedData = _sharedData[0], setSelSharedData = _sharedData[1]
        var _prompt = React.useState('')
        var spacePrompt = _prompt[0], setSpacePrompt = _prompt[1]
        var _mandBlocks = React.useState([])
        var mandatoryBlocks = _mandBlocks[0], setMandatoryBlocks = _mandBlocks[1]
        var _srcOverrides = React.useState({})
        var sourceOverrides = _srcOverrides[0], setSourceOverrides = _srcOverrides[1]
        var _guideExtra = React.useState('')
        var guideSkillExtra = _guideExtra[0], setGuideSkillExtra = _guideExtra[1]
        var _envRows = React.useState([])
        var envRows = _envRows[0], setEnvRows = _envRows[1]
        var _tplAppSettings = React.useState(null)
        var tplAppSettings = _tplAppSettings[0], setTplAppSettings = _tplAppSettings[1]
        var _includeAppSet = React.useState(true)
        var includeTplAppSettings = _includeAppSet[0], setIncludeTplAppSettings = _includeAppSet[1]
        var _tplRef = React.useState('')
        var tplRef = _tplRef[0], setTplRef = _tplRef[1]
        var _showExtTpls = React.useState(false)
        var showExtTpls = _showExtTpls[0], setShowExtTpls = _showExtTpls[1]
        var _submitting = React.useState(false)
        var submitting = _submitting[0], setSubmitting = _submitting[1]

        function envRowsToObj(rows) {
          var out = {}
          ;(rows || []).forEach(function (r) {
            if (r && r.key && String(r.key).trim()) out[String(r.key).trim()] = String(r.value || '')
          })
          return out
        }

        // 恢复所有后续步骤字段为干净空白默认
        function resetToBlankDefaults() {
          setTplRef('')
          setExperienceMode('classic')
          setIsolationMode('normal')
          setIsolationOptions(Object.assign({}, DEFAULT_ISO_OPTS))
          setLedgerMode('shared-primary')
          setLedgerProto('v3')
          setAutoInitLedger(true)
          setSelPlugins([])
          setPluginConfigsSnapshot({})
          setSelGroups(['builtin:core', 'builtin:filesystem', 'builtin:shell', 'builtin:subagent', 'builtin:skills', 'plugin:dsh-isolated-workspaces', 'plugin:dsh-ledger-memory'])
          setModelsCfg({ allowed: [], defaultModel: null, allowSubagentOtherModels: false, subagentAllowedModels: [], defaultParams: {} })
          setSelSkills([])
          setSelLocalTools([])
          setSelSharedData([])
          setSpacePrompt('')
          setMandatoryBlocks([])
          setSourceOverrides({})
          setGuideSkillExtra('')
          setEnvRows([])
          setTplAppSettings(null)
          setIncludeTplAppSettings(false)
        }

        // 选中模板后，立刻用模板顶替后续步骤所有应该填的配置（支持进入下一步逐项微调）
        function applySavedTemplate(tpl) {
          if (!tpl) {
            resetToBlankDefaults()
            return
          }
          setTplRef(tpl.name)
          setExperienceMode(tpl.experienceMode === 'studio' ? 'studio' : 'classic')
          setIsolationMode(tpl.isolationMode === 'isolated' ? 'isolated' : 'normal')
          setIsolationOptions(normalizeClientIsoOpts(tpl.isolationOptions))
          setSelPlugins(Array.isArray(tpl.plugins) ? tpl.plugins.slice() : [])
          setPluginConfigsSnapshot(tpl.pluginConfigsSnapshot && typeof tpl.pluginConfigsSnapshot === 'object' ? Object.assign({}, tpl.pluginConfigsSnapshot) : {})
          setSelGroups(Array.isArray(tpl.allowedGroups) ? tpl.allowedGroups.slice() : ['builtin:filesystem', 'builtin:shell', 'builtin:subagent', 'builtin:skills'])
          setSelSkills(Array.isArray(tpl.allowedSkills) ? tpl.allowedSkills.slice() : [])
          setSelLocalTools(Array.isArray(tpl.allowedLocalTools) ? tpl.allowedLocalTools.slice() : [])
          setSelSharedData(Array.isArray(tpl.sharedPluginData) ? tpl.sharedPluginData.slice() : [])
          setGuideSkillExtra(typeof tpl.guideSkillExtra === 'string' ? tpl.guideSkillExtra : '')
          if (tpl.models && typeof tpl.models === 'object') {
            setModelsCfg({
              allowed: Array.isArray(tpl.models.allowed) ? tpl.models.allowed.slice() : [],
              defaultModel: tpl.models.defaultModel || null,
              allowSubagentOtherModels: Boolean(tpl.models.allowSubagentOtherModels),
              subagentAllowedModels: Array.isArray(tpl.models.subagentAllowedModels) ? tpl.models.subagentAllowedModels.slice() : [],
              defaultParams: tpl.models.defaultParams && typeof tpl.models.defaultParams === 'object' ? Object.assign({}, tpl.models.defaultParams) : {},
            })
          } else {
            setModelsCfg({ allowed: [], defaultModel: null, allowSubagentOtherModels: false, subagentAllowedModels: [], defaultParams: {} })
          }
          var ctxObj = tpl.context && typeof tpl.context === 'object' ? tpl.context : {}
          setSpacePrompt(typeof ctxObj.spacePrompt === 'string' ? ctxObj.spacePrompt : '')
          setMandatoryBlocks(Array.isArray(ctxObj.mandatoryBlocks) ? ctxObj.mandatoryBlocks.map(function (b) { return Object.assign({}, b) }) : [])
          setSourceOverrides(ctxObj.sourceOverrides && typeof ctxObj.sourceOverrides === 'object' ? Object.assign({}, ctxObj.sourceOverrides) : {})
          if (tpl.ledger && typeof tpl.ledger === 'object') {
            setLedgerMode(tpl.ledger.mode === 'isolated-subdir' ? 'isolated-subdir' : 'shared-primary')
            setLedgerProto(tpl.ledger.protocol === 'v4' ? 'v4' : 'v3')
            setAutoInitLedger(tpl.ledger.autoInit !== false)
          } else {
            setLedgerMode('shared-primary')
            setLedgerProto('v3')
            setAutoInitLedger(true)
          }
          var nextEnv = []
          var envSrc = tpl.env && typeof tpl.env === 'object' ? tpl.env : {}
          for (var ek in envSrc) {
            if (Object.prototype.hasOwnProperty.call(envSrc, ek)) nextEnv.push({ key: ek, value: String(envSrc[ek]) })
          }
          setEnvRows(nextEnv)
          setTplAppSettings(tpl.appSettings && typeof tpl.appSettings === 'object' ? tpl.appSettings : null)
          setIncludeTplAppSettings(Boolean(tpl.appSettings))
          store.toast(roleText('已套用模板「', 'Applied template “') + tpl.name + roleText('」，后续步骤全部配置已自动填入，可微调或直接创建', '”. All steps are filled in. Adjust the settings or create the workspace now.'))
        }

        // 将当前向导全维度配置保存为一个新的用户自有模板
        function saveCurrentAsTemplate() {
          void store.prompt({
            owner: 'hall',
            title: roleText('将当前配置存为模板', 'Save current settings as a template'),
            description: roleText('将当前向导里的全部设置保存为模板，下次创建工作空间时可直接选用。', 'Save all settings in this wizard for use when creating another workspace.'),
            placeholder: roleText('输入模板名称', 'Enter a template name'),
            defaultValue: name.trim() ? (name.trim() + roleText('模板', ' template')) : (tplRef || ''),
            confirmText: roleText('保存模板', 'Save template'),
          }).then(function (tplName) {
            if (!tplName || !tplName.trim()) return
            void postJson('/templates/save', {
               name: tplName.trim(),
               template: {
                experienceMode,
                studioDisabled:selectedTplObj?.studioDisabled || [],
                 isolationMode: isolationMode,
                isolationOptions: isolationOptions,
                plugins: selPlugins,
                pluginConfigsSnapshot: pluginConfigsSnapshot,
                allowedGroups: selGroups,
                allowedSkills: selSkills,
                allowedLocalTools: selLocalTools,
                sharedPluginData: selSharedData,
                guideSkillExtra: guideSkillExtra,
                models: modelsCfg,
                ledger: { mode: ledgerMode, protocol: ledgerProto, autoInit: autoInitLedger },
                context: { spacePrompt: spacePrompt, mandatoryBlocks: mandatoryBlocks, sourceOverrides: sourceOverrides },
                env: envRowsToObj(envRows),
                appSettings: includeTplAppSettings ? tplAppSettings : null,
              },
            }).then(function (r) {
              if (!r.ok) { store.toast(roleText('保存模板失败: ', 'Could not save template: ') + r.error, 'error'); return }
              setTplRef(tplName.trim())
              store.toast(roleText('模板「', 'Saved template “') + tplName.trim() + roleText('」已保存', '”.'))
              void refreshMainData()
            })
          })
        }

        function deleteSavedTemplate(tplName) {
          if (!tplName) return
          if (!window.confirm(roleText('确定删除工作空间模板「', 'Delete workspace template “') + tplName + roleText('」？', '”?'))) return
          void postJson('/templates/delete', { name: tplName }).then(function (r) {
            if (!r.ok) { store.toast(roleText('删除模板失败: ', 'Could not delete template: ') + r.error, 'error'); return }
            if (tplRef === tplName) resetToBlankDefaults()
            store.toast(roleText('已删除模板「', 'Deleted template “') + tplName + roleText('」', '”.'))
            void refreshMainData()
          })
        }

        // 可选：从工具门控导入单条旧模板的 MCP 勾选
        function importFromToolGateTemplate(extTpl) {
          var hidden = extTpl.hiddenGroups || []
          var allGroups = (st.catalog.mcp && st.catalog.mcp.servers ? st.catalog.mcp.servers : [])
            .filter(function (s) { return s.connected })
            .map(function (s) { return s.groupId })
            .concat(['builtin:filesystem', 'builtin:shell', 'builtin:subagent', 'builtin:skills'])
          setSelGroups(allGroups.filter(function (g) {
            if (g.startsWith('mcp:') && Array.isArray(extTpl.allowedGroups)) return extTpl.allowedGroups.includes(g)
            return !hidden.includes(g)
          }))
          store.toast(roleText('已从工具门控导入「', 'Imported tool selections from Tool Gate template “') + extTpl.name + roleText('」的工具勾选（可点击「存为新模板」保存）', '”. Choose “Save as template” to keep them.'))
        }

        var isTemplateMode = Boolean(props && props.templateMode)

        function doCreate() {
          if (isTemplateMode) {
            if (!name.trim()) {
              store.toast(roleText('请先填写模板名称', 'Enter a template name first.'), 'error')
              return
            }
            setSubmitting(true)
            var tplPayload = {
              name: name.trim(),
              template: {
                experienceMode,
                studioDisabled:selectedTplObj?.studioDisabled || [],
                isolationMode: isolationMode,
                isolationOptions: isolationOptions,
                plugins: selPlugins,
                pluginConfigsSnapshot: pluginConfigsSnapshot,
                allowedGroups: selGroups,
                allowedSkills: selSkills,
                allowedLocalTools: selLocalTools,
                sharedPluginData: selSharedData,
                guideSkillExtra: guideSkillExtra,
                models: modelsCfg,
                ledger: { mode: ledgerMode, protocol: ledgerProto, autoInit: autoInitLedger },
                context: {
                  spacePrompt: spacePrompt,
                  mandatoryBlocks: mandatoryBlocks,
                  sourceOverrides: sourceOverrides,
                },
                env: envRowsToObj(envRows),
                appSettings: (includeTplAppSettings && tplAppSettings) ? tplAppSettings : null,
              },
            }
            postJson('/templates/save', tplPayload).then(function (res) {
              setSubmitting(false)
              if (!res.ok) {
                store.toast(roleText('保存模板失败: ', 'Could not save template: ') + res.error, 'error')
                return
              }
              store.toast(roleText('通用模板「', 'Saved reusable template “') + name.trim() + roleText('」已保存，创建工作空间时可直接选用！', '”. You can now select it when creating a workspace.'), 'info')
              void refreshMainData().then(function () {
                if (typeof props.onBack === 'function') props.onBack()
              })
            })
            return
          }
          if (!name.trim() || !primaryDir.trim()) {
            store.toast(roleText('请先填写工作空间名称与主工作目录', 'Enter a workspace name and primary directory first.'), 'error')
            return
          }
          setSubmitting(true)
          var cleanExtras = extraDirs.map(function (l) { return String(l || '').trim() }).filter(Boolean)
          var payload = {
            name: name.trim(),
            experienceMode,
            studioDisabled:selectedTplObj?.studioDisabled || [],
            isolationMode: isolationMode,
            isolationOptions: isolationOptions,
            primaryDir: primaryDir.trim(),
            extraDirs: cleanExtras,
            ledger: { mode: ledgerMode, protocol: ledgerProto, autoInit: autoInitLedger },
            plugins: selPlugins,
            pluginConfigsSnapshot: pluginConfigsSnapshot,
            allowedGroups: selGroups,
            allowedSkills: selSkills,
            allowedLocalTools: selLocalTools,
            sharedPluginData: selSharedData,
            guideSkillExtra: guideSkillExtra,
            models: modelsCfg,
            context: {
              spacePrompt: spacePrompt,
              mandatoryBlocks: mandatoryBlocks,
              sourceOverrides: sourceOverrides,
            },
            env: envRowsToObj(envRows),
            templateRef: tplRef || null,
            includeTemplateAppSettings: Boolean(includeTplAppSettings && tplAppSettings),
            appSettings: (includeTplAppSettings && tplAppSettings) ? tplAppSettings : null,
          }
          postJson('/spaces/create', payload).then(function (res) {
            setSubmitting(false)
            if (!res.ok) {
              store.toast(roleText('创建失败: ', 'Could not create workspace: ') + res.error, 'error')
              return
            }
            store.toast(roleText('工作空间已创建，正在启动...', 'Workspace created. Starting…'), 'info')
            void refreshMainData().then(function () {
              void openSpaceTab(res.data.space.id)
            })
          })
        }

        var myTemplates = st.catalog.templates || []
        var extTemplates = st.catalog.externalToolGateTemplates || []
        var selectedTplObj = myTemplates.find(function (x) { return x.name === tplRef }) || null

        // 极简直观的「使用工作空间模板」选择栏（选中即顶替后续全部步骤配置，仍可进入后续步骤任意微调）
        function renderTemplatePickerCard() {
          return h('div', {
            style: {
              padding: 12,
              borderRadius: 10,
              background: 'var(--dsw-alias-bg-base,#111318)',
              border: '1px solid ' + (tplRef ? '#3b82f6' : 'var(--dsw-alias-border-l2,rgba(255,255,255,0.12))'),
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            },
          },
            h('label', { style: { display: 'block', fontSize: 12.5, fontWeight: 600 } }, roleText('使用工作空间模板（可选）', 'Workspace template (optional)')),
            h('div', { className: 'dshws-input-row' },
              h('select', {
                className: 'dshws-select',
                value: tplRef,
                onChange: function (e) {
                  var pickedName = e.target.value
                  if (!pickedName) {
                    resetToBlankDefaults()
                    store.toast(roleText('已切换为不使用模板（恢复空白默认配置）', 'Template cleared. Default settings restored.'))
                    return
                  }
                  var found = myTemplates.find(function (x) { return x.name === pickedName })
                  if (found) applySavedTemplate(found)
                },
              },
                h('option', { value: '' }, myTemplates.length > 0 ? roleText('不使用模板（空白默认）', 'No template (defaults)') : roleText('暂无已保存模板（可在空间详情页点击「存为模板」）', 'No saved templates. Choose “Save as template” in workspace details.')),
                myTemplates.map(function (tpl) {
                  var suffix = tpl.sourceSpaceName ? (roleText(' · 来自「', ' · from “') + tpl.sourceSpaceName + roleText('」', '”')) : ''
                  return h('option', { key: tpl.name, value: tpl.name }, tpl.name + suffix + roleText('（', ' (') + formatTemplateSummary(tpl) + roleText('）', ')'))
                })
              ),
              tplRef && h('button', {
                type: 'button',
                className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                onClick: function () { deleteSavedTemplate(tplRef) },
              }, roleText('删除此模板', 'Delete template'))
            ),
            selectedTplObj && h('div', { style: { fontSize: 12, lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary,#9ca3af)', display: 'flex', flexDirection: 'column', gap: 5 } },
              h('div', null, roleText('✓ 后续步骤的全部设置已由模板「', '✓ Template “') + selectedTplObj.name + roleText('」自动顶替（', '” filled in the remaining steps (') + formatTemplateSummary(selectedTplObj) + roleText('）。填好名称与目录后可直接创建，或点下一步对任意配置继续微调。', '). Enter a name and directory to create the workspace now, or select Next to adjust the settings.')),
              tplAppSettings && h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer', color: 'var(--dsw-alias-label-primary,#e5e7eb)' } },
                h('input', { type: 'checkbox', checked: includeTplAppSettings, onChange: function (e) { setIncludeTplAppSettings(e.target.checked) } }),
                h('span', null, roleText('同时套用模板里的空间独立 App 设置与 Agent 预设（', 'Also apply the template’s workspace app settings and agent presets (preset files: ') + (tplAppSettings.presetFileCount || 0) + roleText(' 个预设文件）', ')'))
              )
            )
          )
        }

        return h('div', { className: 'dshws-hall' },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 18 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 10 } },
              h('button', { type: 'button', className: 'dshws-btn', onClick: props.onBack }, t('backHall')),
              h('h2', { style: { margin: 0, fontSize: 18 } }, isTemplateMode ? roleText('创建通用工作空间模板', 'Create a reusable workspace template') : t('cardCreate')),
              isTemplateMode && h('span', { className: 'dshws-badge dshws-tag-official' }, roleText('仅保存为模板 · 不创建空间', 'Template only · No workspace will be created'))
            ),
            !isTemplateMode && h('div', { style: { display: 'flex', gap: 8 } },
              h('button', { type: 'button', className: 'dshws-btn ' + (mode === 'wizard' ? 'dshws-btn-primary' : ''), onClick: function () { setMode('wizard') } }, t('wizardCreate')),
              h('button', { type: 'button', className: 'dshws-btn ' + (mode === 'quick' ? 'dshws-btn-primary' : ''), onClick: function () { setMode('quick') } }, t('quickCreate'))
            )
          ),

          (!isTemplateMode && mode === 'quick')
            ? h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 740 } },
                renderTemplatePickerCard(),
                h(ExperienceEditor,{value:experienceMode,onChange:setExperienceMode}),
                h(IsolationModeEditor, {
                  isolationMode: isolationMode,
                  isolationOptions: isolationOptions,
                  onChangeMode: setIsolationMode,
                  onChangeOptions: setIsolationOptions,
                }),
                h('div', null,
                  h('label', { style: { display: 'block', fontSize: 12.5, marginBottom: 5 } }, roleText('空间名称 *', 'Workspace name *')),
                  h('input', { className: 'dshws-input', placeholder: roleText('例如：逆向工程 / 前端重构', 'e.g. Reverse engineering or frontend refactor'), value: name, onChange: function (e) { setName(e.target.value) } })
                ),
                h('div', null,
                  h('label', { style: { display: 'block', fontSize: 12.5, marginBottom: 5 } }, roleText('主工作目录（绝对路径）*', 'Primary directory (absolute path) *')),
                  h('div', { className: 'dshws-input-row' },
                    h('input', { className: 'dshws-input', placeholder: roleText('例如：D:\\work\\my-project', 'e.g. D:\\work\\my-project'), value: primaryDir, onChange: function (e) { setPrimaryDir(e.target.value) } }),
                    h('button', {
                      type: 'button',
                      className: 'dshws-btn',
                      onClick: function () {
                        void pickDirectory(primaryDir, roleText('选择主工作目录', 'Choose primary directory')).then(function (p) { if (p) setPrimaryDir(p) })
                      },
                    }, roleText('📁 选择文件夹', '📁 Choose folder'))
                  )
                ),
                h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                  h('button', { type: 'button', className: 'dshws-btn', onClick: function () { setMode('wizard'); setStep(2) } }, roleText('去分步向导微调配置 →', 'Adjust settings in the wizard →')),
                  h('button', { type: 'button', className: 'dshws-btn dshws-btn-primary', disabled: submitting, onClick: doCreate }, tplRef ? (roleText('✓ 按模板「', '✓ Create now using “') + tplRef + roleText('」立即创建', '”')) : t('createAndEnter'))
                )
              )
            : h('div', { className: 'dshws-panel' },
                h('div', { style: { display: 'flex', gap: 12, marginBottom: 18, borderBottom: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1))', paddingBottom: 12, alignItems: 'center', flexWrap: 'wrap' } },
                  [1, 2, 3].map(function (n) {
                    return h('button', {
                      key: n,
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm ' + (step === n ? 'dshws-btn-primary' : ''),
                      onClick: function () { setStep(n) },
                    }, t('step' + n))
                  }),
                  tplRef && h('span', { className: 'dshws-badge dshws-tag-main', style: { marginLeft: 'auto' } }, roleText('当前模板：', 'Current template: ') + tplRef)
                ),

                step === 1 && h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } },
                  renderTemplatePickerCard(),
                  h(ExperienceEditor,{value:experienceMode,onChange:setExperienceMode}),
                  h(IsolationModeEditor, {
                    isolationMode: isolationMode,
                    isolationOptions: isolationOptions,
                    onChangeMode: setIsolationMode,
                    onChangeOptions: setIsolationOptions,
                  }),
                  h('div', null,
                    h('label', { style: { display: 'block', fontSize: 12.5, marginBottom: 5 } }, isTemplateMode ? roleText('模板名称 *', 'Template name *') : roleText('工作空间名称 *', 'Workspace name *')),
                    h('input', {
                      className: 'dshws-input',
                      placeholder: isTemplateMode ? roleText('例如：通用研发模板 / 游戏模组模板', 'e.g. General development or game modding') : roleText('例如：逆向分析空间', 'e.g. Reverse engineering'),
                      value: name,
                      onChange: function (e) { setName(e.target.value) },
                    })
                  ),
                  !isTemplateMode && h('div', null,
                    h('label', { style: { display: 'block', fontSize: 12.5, marginBottom: 5 } }, roleText('主工作目录（cwd + 台账归属）*', 'Primary directory (cwd and project ledger) *')),
                    h('div', { className: 'dshws-input-row' },
                      h('input', { className: 'dshws-input', placeholder: 'D:\\work\\main-repo', value: primaryDir, onChange: function (e) { setPrimaryDir(e.target.value) } }),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn',
                        onClick: function () {
                          void pickDirectory(primaryDir, roleText('选择主工作目录', 'Choose primary directory')).then(function (p) { if (p) setPrimaryDir(p) })
                        },
                      }, roleText('📁 选择文件夹', '📁 Choose folder'))
                    )
                  ),
                  !isTemplateMode && h('div', null,
                    h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 } },
                      h('label', { style: { fontSize: 12.5 } }, roleText('附加工作目录（全部平等可读写，自动合并 AGENTS.md）', 'Additional directories (equal read/write access; AGENTS.md files merge automatically)')),
                      h('div', { style: { display: 'flex', gap: 6 } },
                        h('button', {
                          type: 'button',
                          className: 'dshws-btn dshws-btn-sm',
                          onClick: function () {
                            void pickDirectory(primaryDir, roleText('选择附加工作目录', 'Choose additional directory')).then(function (p) {
                              if (p && extraDirs.indexOf(p) === -1) setExtraDirs(extraDirs.concat([p]))
                            })
                          },
                        }, roleText('📁 浏览并添加', '📁 Browse and add')),
                        h('button', {
                          type: 'button',
                          className: 'dshws-btn dshws-btn-sm',
                          onClick: function () { setExtraDirs(extraDirs.concat([''])) },
                        }, roleText('＋ 手动新增一行', '＋ Add row manually'))
                      )
                    ),
                    extraDirs.length === 0
                      ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)', padding: '6px 0' } }, roleText('未添加附加目录（可点右侧按钮快速选择文件夹）', 'No additional directories. Choose “Browse and add” to select a folder.'))
                      : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                          extraDirs.map(function (dirVal, idx) {
                            return h('div', { key: idx, className: 'dshws-input-row' },
                              h('input', {
                                className: 'dshws-input',
                                placeholder: roleText('附加工作目录绝对路径', 'Absolute path to additional directory'),
                                value: dirVal,
                                onChange: function (e) {
                                  var next = extraDirs.slice()
                                  next[idx] = e.target.value
                                  setExtraDirs(next)
                                },
                              }),
                              h('button', {
                                type: 'button',
                                className: 'dshws-btn dshws-btn-sm',
                                onClick: function () {
                                  void pickDirectory(dirVal || primaryDir, roleText('选择附加工作目录', 'Choose additional directory')).then(function (p) {
                                    if (!p) return
                                    var next = extraDirs.slice()
                                    next[idx] = p
                                    setExtraDirs(next)
                                  })
                                },
                              }, roleText('📁 选择', '📁 Browse')),
                              h('button', {
                                type: 'button',
                                className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                                'aria-label': roleText('移除附加目录', 'Remove additional directory'), onClick: function () {
                                  setExtraDirs(extraDirs.filter(function (_x, i) { return i !== idx }))
                                },
                              }, '×')
                            )
                          })
                        )
                  ),
                  h('div', { style: { display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' } },
                    h('label', { style: { fontSize: 12.5 } }, roleText('同主目录台账模式：', 'Ledger for the same primary directory:')),
                    h('select', { className: 'dshws-select', style: { width: 280 }, value: ledgerMode, onChange: function (e) { setLedgerMode(e.target.value) } },
                      h('option', { value: 'shared-primary' }, roleText('默认共享主目录台账', 'Share primary directory ledger (default)')),
                      h('option', { value: 'isolated-subdir' }, roleText('为本空间指定独立台账子目录（完全分家）', 'Use a separate ledger subdirectory'))
                    )
                  )
                ),

                step === 2 && h('div', { style: { display: 'flex', flexDirection: 'column', gap: 18 } },
                  h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 } },
                    h('span', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                      tplRef ? (roleText('当前正基于模板「', 'Editing the allowlist from template “') + tplRef + roleText('」微调白名单，所有改动仅作用于本次新空间（也可点右侧另存为新模板）。', '”. Changes apply only to this new workspace unless you save them as a new template.')) : roleText('挑选本空间允许启用的白名单项（未入选的插件不会加载）：', 'Choose what this workspace can use. Unselected plugins will not load.')),
                    h('div', { style: { display: 'flex', gap: 6 } },
                      h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: saveCurrentAsTemplate }, roleText('💾 将当前配置存为模板', '💾 Save as template')),
                      extTemplates.length > 0 && h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm',
                        onClick: function () { setShowExtTpls(!showExtTpls) },
                      }, (showExtTpls ? roleText('收起', 'Collapse') : roleText('从工具门控导入 (', 'Import from Tool Gate (') + extTemplates.length + ')'))
                    )
                  ),
                  showExtTpls && extTemplates.length > 0 && h('div', { style: { padding: 10, borderRadius: 8, background: 'var(--dsw-alias-bg-base,#111318)', border: '1px dashed var(--dsw-alias-border-l2,rgba(255,255,255,0.12))' } },
                    h('div', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)', marginBottom: 6 } }, roleText('外部插件（工具可见性门控）中的已有模板（只读引用，点击仅导入其 MCP 勾选）：', 'Read-only templates from the Tool Gate plugin. Select a template to import only its MCP selections.')),
                    h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6 } },
                      extTemplates.map(function (et) {
                        return h('button', {
                          key: et.name,
                          type: 'button',
                          className: 'dshws-btn dshws-btn-sm',
                          onClick: function () { importFromToolGateTemplate(et) },
                        }, roleText('导入：', 'Import: ') + et.name)
                      })
                    )
                  ),

                  h(ChecklistSelector, {
                    title: roleText('MCP 白名单（L2，全局未接入项置灰）', 'MCP allowlist (L2; disconnected servers are disabled)'),
                    items: ((st.catalog.mcp && st.catalog.mcp.servers) || []).map(function (srv) {
                      return {
                        id: srv.groupId,
                        label: srv.server,
                        disabled: !srv.connected,
                        tag: srv.connected ? (srv.toolCount + roleText(' 工具', srv.toolCount === 1 ? ' tool' : ' tools')) : roleText('全局未接入', 'Not connected in main app'),
                      }
                    }),
                    selected: selGroups,
                    onChange: setSelGroups,
                    emptyText: roleText('当前主界面未接入任何 MCP 服务器', 'No MCP servers are connected in the main app.'),
                  }),

                  isolationMode === 'isolated' && h('div', { style: { padding: '9px 12px', borderRadius: 8, background: 'rgba(139,92,246,0.10)', border: '1px solid rgba(139,92,246,0.35)', fontSize: 12, lineHeight: 1.55, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                    roleText('🛡 隔离模式提示：下方勾选的第三方插件与依赖将物理复制到本空间（默认不写入主界面插件配置；如启用端口冲突插件会自动分配 18800+ 独立端口）。', '🛡 Isolated mode copies selected third-party plugins and dependencies into the workspace. By default, it omits plugin settings from the main app and assigns dedicated ports starting at 18800 to avoid conflicts.')),
                  h(PluginCardSelector, {
                    title: roleText('插件白名单（支持官方系统插件与社区/自制插件，未入选插件不会加载）', 'Plugin allowlist (official, community and custom plugins; only selected plugins load)'),
                    plugins: st.catalog.plugins || [],
                    selected: selPlugins,
                    onChange: setSelPlugins,
                  }),

                  h(ChecklistSelector, {
                    title: roleText('Skills 白名单（不勾选则暂不限制）', 'Skill allowlist (leave empty for unrestricted access)'),
                    items: (st.catalog.skills || []).map(function (sk) {
                      var n = typeof sk === 'string' ? sk : sk.name
                      return { id: n, label: n, desc: sk.description || '', tag: sk.source || '' }
                    }),
                    selected: selSkills,
                    onChange: setSelSkills,
                    emptyText: roleText('未检测到已安装的 Skills', 'No installed skills found.'),
                  }),

                  h(ChecklistSelector, {
                    title: roleText('轻量 JS 扩展工具白名单（零重启热生效）', 'Local JS tool allowlist (no restart required)'),
                    items: (st.catalog.localTools || []).map(function (lt) {
                      return { id: lt.name, label: lt.name, desc: lt.description || '' }
                    }),
                    selected: selLocalTools,
                    onChange: setSelLocalTools,
                    emptyText: roleText('主界面轻量工具库暂无工具', 'No local tools in the main app.'),
                  }),

                  h(ChecklistSelector, {
                    title: roleText('高级：共享主界面 plugin-data 数据目录（按插件勾选）', 'Advanced: share plugin-data directories from the main app by plugin'),
                    items: (st.catalog.plugins || [])
                      .filter(function (p) { return p && p.source !== 'official' && p.id !== PLUGIN_ID && p.id !== 'dsh-workspaces' })
                      .map(function (p) {
                        var isBridged = (st.catalog.bridgeManagedPlugins || []).indexOf(p.id) >= 0
                        return {
                          id: p.id,
                          label: p.title ? (p.title + ' (' + p.id + ')') : p.id,
                          desc: isBridged ? roleText('已通过主 Host 从属桥接模式共享，无需目录挂载', 'Already shared through the main app host bridge. No directory mount needed.') : (p.description || ''),
                          disabled: isBridged,
                          tag: isBridged ? roleText('已桥接共享', 'Shared via bridge') : '',
                        }
                      }),
                    selected: selSharedData,
                    onChange: setSelSharedData,
                    emptyText: roleText('暂无可配置的社区/自定义插件', 'No community or custom plugins to configure.'),
                  }),

                  // 完整分组模型白名单 + 子代理选模开关
                  h(ModelWhitelistEditor, {
                    models: st.catalog.models || [],
                    selected: modelsCfg.allowed,
                    defaultModel: modelsCfg.defaultModel,
                    allowSubagentOther: modelsCfg.allowSubagentOtherModels,
                    subagentSelected: modelsCfg.subagentAllowedModels,
                    onChange: function (nextM) {
                      setModelsCfg(Object.assign({}, nextM, { defaultParams: modelsCfg.defaultParams || {} }))
                    },
                  })
                ),

                step === 3 && h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } },
                  h('div', null,
                    h('label', { style: { display: 'block', fontSize: 12.5, marginBottom: 5 } }, roleText('空间专属系统指令（必注本空间所有对话）', 'Workspace system instructions (included in every conversation)')),
                    h('textarea', { className: 'dshws-textarea', placeholder: roleText('为该工作空间设定角色、规范或约束...', 'Define roles, conventions or constraints for this workspace…'), value: spacePrompt, onChange: function (e) { setSpacePrompt(e.target.value) } })
                  ),
                  h('div', null,
                    h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 } },
                      h('label', { style: { fontSize: 12.5 } }, roleText('空间必注上下文块（', 'Required workspace context blocks (') + mandatoryBlocks.length + roleText(' 块，可对模板带入的块继续微调）', '; blocks from templates are editable)')),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm',
                        onClick: function () {
                          void store.prompt({
                            owner: 'hall',
                            title: roleText('新增空间必注上下文块', 'Add a required workspace context block'),
                            placeholder: roleText('输入必注块标题', 'Enter a block title'),
                            defaultValue: roleText('自定义规则', 'Custom rules'),
                            confirmText: roleText('添加', 'Add'),
                          }).then(function (tTitle) {
                            if (!tTitle || !tTitle.trim()) return
                            setMandatoryBlocks(mandatoryBlocks.concat([{
                              id: 'blk-' + Date.now().toString(36),
                              title: tTitle.trim(),
                              text: '',
                              enabled: true,
                              order: mandatoryBlocks.length,
                            }]))
                          })
                        },
                      }, roleText('＋ 新增必注块', '＋ Add required block'))
                    ),
                    mandatoryBlocks.length === 0
                      ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, roleText('无额外必注块', 'No additional required blocks.'))
                      : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                          mandatoryBlocks.map(function (blk, idx) {
                            return h('div', { key: blk.id || idx, style: { padding: 10, borderRadius: 8, background: 'var(--dsw-alias-bg-base,#111318)', border: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1))', display: 'flex', flexDirection: 'column', gap: 6 } },
                              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
                                h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, fontWeight: 600, cursor: 'pointer' } },
                                  h('input', {
                                    type: 'checkbox',
                                    checked: blk.enabled !== false,
                                    onChange: function (e) {
                                      var next = mandatoryBlocks.slice()
                                      next[idx] = Object.assign({}, blk, { enabled: e.target.checked })
                                      setMandatoryBlocks(next)
                                    },
                                  }),
                                  h('span', null, blk.title || blk.id)
                                ),
                                h('button', {
                                  type: 'button',
                                  className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                                  onClick: function () { setMandatoryBlocks(mandatoryBlocks.filter(function (_x, i) { return i !== idx })) },
                                }, roleText('移除', 'Remove'))
                              ),
                              h('textarea', {
                                className: 'dshws-textarea',
                                style: { minHeight: 62 },
                                value: blk.text || '',
                                onChange: function (e) {
                                  var next = mandatoryBlocks.slice()
                                  next[idx] = Object.assign({}, blk, { text: e.target.value })
                                  setMandatoryBlocks(next)
                                },
                              })
                            )
                          })
                        )
                  ),
                  h('div', null,
                    h('label', { style: { display: 'block', fontSize: 12.5, marginBottom: 5 } }, roleText('必载技能 dsh-workspace-guide 自定义补充段（可选）', 'Additional instructions for the required dsh-workspace-guide skill (optional)')),
                    h('textarea', { className: 'dshws-textarea', style: { minHeight: 68 }, placeholder: roleText('可选：补充本空间专属操作提示...', 'Add workspace-specific guidance…'), value: guideSkillExtra, onChange: function (e) { setGuideSkillExtra(e.target.value) } })
                  ),
                  h('div', null,
                    h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 } },
                      h('label', { style: { fontSize: 12.5 } }, roleText('空间专属环境变量（', 'Workspace environment variables (') + envRows.length + roleText(' 项）', ')')),
                      h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { setEnvRows(envRows.concat([{ key: '', value: '' }])) } }, roleText('＋ 新增变量', '＋ Add variable'))
                    ),
                    envRows.length === 0
                      ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, roleText('无自定义环境变量', 'No custom environment variables.'))
                      : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                          envRows.map(function (row, idx) {
                            return h('div', { key: idx, className: 'dshws-input-row' },
                              h('input', {
                                className: 'dshws-input',
                                style: { maxWidth: 200 },
                                placeholder: 'KEY',
                                value: row.key,
                                onChange: function (e) { var next = envRows.slice(); next[idx] = { key: e.target.value, value: row.value }; setEnvRows(next) },
                              }),
                              h('span', { style: { opacity: 0.6 } }, '='),
                              h('input', {
                                className: 'dshws-input',
                                placeholder: 'VALUE',
                                value: row.value,
                                onChange: function (e) { var next = envRows.slice(); next[idx] = { key: row.key, value: e.target.value }; setEnvRows(next) },
                              }),
                              h('button', {
                                type: 'button',
                                className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                                'aria-label': roleText('移除环境变量', 'Remove environment variable'), onClick: function () { setEnvRows(envRows.filter(function (_x, i) { return i !== idx })) },
                              }, '×')
                            )
                          })
                        )
                  ),
                  tplAppSettings && h('div', { style: { padding: 10, borderRadius: 8, background: 'var(--dsw-alias-bg-base,#111318)', border: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.12))' } },
                    h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 12.5, fontWeight: 600 } },
                      h('input', { type: 'checkbox', checked: includeTplAppSettings, onChange: function (e) { setIncludeTplAppSettings(e.target.checked) } }),
                      h('span', null, roleText('同时继承模板中的独立 App 设置与 Agent 预设（YAML ', 'Also apply workspace app settings and agent presets from the template (YAML characters: ') + ((tplAppSettings.cordisOutsideYaml && tplAppSettings.cordisOutsideYaml.length) || 0) + roleText(' 字符，预设文件 ', ', preset files: ') + (tplAppSettings.presetFileCount || 0) + roleText(' 个）', ')'))
                    )
                  ),
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' } },
                    h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: 'pointer' } },
                      h('input', { type: 'checkbox', checked: autoInitLedger, onChange: function (e) { setAutoInitLedger(e.target.checked) } }),
                      h('span', null, roleText('为主目录初始化项目台账（若已有则自动接管复用）', 'Initialize the project ledger in the primary directory or reuse the existing one'))
                    ),
                    h('select', { className: 'dshws-select', style: { width: 170 }, value: ledgerProto, onChange: function (e) { setLedgerProto(e.target.value) } },
                      h('option', { value: 'v3' }, roleText('V3 协议 (.dsh-ledger.json)', 'V3 protocol (.dsh-ledger.json)')),
                      h('option', { value: 'v4' }, roleText('V4 中立协议 (.ledger-memory.json)', 'V4 neutral protocol (.ledger-memory.json)'))
                    )
                  )
                ),

                h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 20, paddingTop: 14, borderTop: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1))' } },
                  h('button', { type: 'button', className: 'dshws-btn', disabled: step <= 1, onClick: function () { setStep(step - 1) } }, t('prevStep')),
                  h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                    !isTemplateMode && step === 3 && h('button', { type: 'button', className: 'dshws-btn', onClick: saveCurrentAsTemplate }, roleText('💾 将当前配置存为模板', '💾 Save as template')),
                    step < 3 && h('button', { type: 'button', className: 'dshws-btn', onClick: function () { setStep(step + 1) } }, tplRef ? roleText('下一步：微调配置 →', 'Next: adjust settings →') : t('nextStep')),
                    (step === 3 || tplRef || isTemplateMode) && h('button', { type: 'button', className: 'dshws-btn dshws-btn-primary', disabled: submitting, onClick: doCreate },
                      isTemplateMode ? roleText('✓ 保存为通用模板', '✓ Save as reusable template') : (step < 3 ? roleText('✓ 保存并直接创建', '✓ Save and create now') : t('createAndEnter')))
                  )
                )
              )
        )
      }

      // ── 组件 4：快速启动台（卡 2，含硬件指标与卡片级快捷启停/重载） & 六维详情管理（卡 3） ──
      function SelectWorkspaceView(props) {
        var st = useWsStore()
        var activeSpaces = st.spaces.filter(function (s) { return !s.archived })
        var _opBusy = React.useState({})
        var opBusy = _opBusy[0], setOpBusy = _opBusy[1]

        React.useEffect(function () {
          void refreshSpaceMetrics()
          if (typeof setInterval !== 'function') return undefined
          var timer = setInterval(function () { void refreshSpaceMetrics() }, 5000)
          return function () { if (typeof clearInterval === 'function') clearInterval(timer) }
        }, [])

        function setBusyFor(id, val) {
          setOpBusy(function (prev) {
            var next = Object.assign({}, prev)
            if (val) next[id] = val
            else delete next[id]
            return next
          })
        }

        return h('div', { className: 'dshws-hall' },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 18 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 10 } },
              h('button', { type: 'button', className: 'dshws-btn', onClick: props.onBack }, t('backHall')),
              h('h2', { style: { margin: 0, fontSize: 18 } }, t('cardSelect'))
            ),
            h('button', { type: 'button', className: 'dshws-btn', onClick: function () { void refreshMainData() } }, t('refresh'))
          ),
          activeSpaces.length === 0
            ? h('div', { className: 'dshws-panel', style: { textAlign: 'center', padding: 36, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, t('noSpaces'))
            : h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(320px,1fr))', gap: 14 } },
                activeSpaces.map(function (sp) {
                  var rt = sp.runtime || { state: 'stopped', busy: false }
                  var isLive = rt.state === 'running' || rt.state === 'keepalive' || rt.state === 'starting'
                  var missing = sp.dirHealth && !sp.dirHealth.ok
                  var dotCls = missing ? 'dshws-dot-error' : (rt.busy ? 'dshws-dot-busy' : (rt.state === 'running' ? 'dshws-dot-running' : (rt.state === 'keepalive' ? 'dshws-dot-keepalive' : 'dshws-dot-stopped')))
                  var statusText = missing ? t('dirMissing') : (rt.busy ? t('busy') : t(rt.state || 'stopped'))
                  var met = (st.spaceMetrics && st.spaceMetrics[sp.id]) || null
                  var busyAction = opBusy[sp.id] || ''
                  return h('div', {
                    key: sp.id,
                    className: 'dshws-card dshws-card-col',
                    onClick: function () {
                      if (missing) {
                        store.set({ selectedDetailId: sp.id, hallSubView: 'details' })
                        return
                      }
                      void openSpaceTab(sp.id)
                    },
                  },
                    h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, minWidth: 0 } },
                      h('strong', { style: { fontSize: 15, fontWeight: 600, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: sp.name }, sp.name),
                      h('span', { className: 'dshws-badge' }, h('span', { className: 'dshws-dot ' + dotCls }), statusText)
                    ),
                    h('div', { style: { fontSize: 12, lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)', wordBreak: 'break-all' } }, sp.primaryDir),
                    h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                      renderIsolationBadge(sp.isolationMode, false),
                      h('span',{className:'dshws-badge'},sp.experienceMode === 'studio' ? roleText('允许选择角色','Studio') : roleText('简洁模式','Classic')),
                      sp.keepAlive && h('span', { className: 'dshws-badge', style: { borderColor: 'rgba(34,197,94,0.4)', color: '#22c55e' } }, roleText('常驻', 'Keep alive')),
                      h('span', { className: 'dshws-badge' }, roleText('目录 ', 'Folders: ') + (1 + (sp.extraDirs ? sp.extraDirs.length : 0))),
                      h('span', { className: 'dshws-badge' }, roleText('插件 ', 'Plugins: ') + (sp.plugins ? sp.plugins.length : 0)),
                      h('span', { className: 'dshws-badge' }, roleText('组 ', 'Tool groups: ') + (sp.allowedGroups ? sp.allowedGroups.length : 0)),
                      sp.isolationMode === 'isolated' && sp.isolatedPorts && Object.keys(sp.isolatedPorts).length > 0 &&
                        h('span', { className: 'dshws-badge dshws-badge-isolated' }, roleText('独立端口 ', 'Dedicated ports: ') + Object.values(sp.isolatedPorts).join('/'))
                    ),
                    h('div', {
                      style: {
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: '4px 12px',
                        padding: '8px 10px',
                        borderRadius: 7,
                        background: 'var(--dsw-alias-bg-base,#101217)',
                        border: '1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.14))',
                        fontSize: 11.5,
                        color: 'var(--dsw-alias-label-secondary,#9ca3af)',
                        fontVariantNumeric: 'tabular-nums',
                      },
                    },
                      h('span', null, roleText('内存 ', 'Memory: ') + (isLive && met && met.memoryMB !== null ? (met.memoryMB + ' MB') : '—')),
                      h('span', null, 'CPU ' + (isLive && met && met.cpuPercent !== null ? (met.cpuPercent + '%') : '—')),
                      isLive && met && met.processCount > 0 && h('span', null, roleText('进程 ', 'Processes: ') + met.processCount),
                      isLive && met && met.uptimeMs !== null && h('span', null, roleText('时长 ', 'Uptime: ') + formatUptimeCompact(met.uptimeMs)),
                      h('span', null, roleText('磁盘 ', 'Disk: ') + (met && met.diskBytes !== null ? formatBytesCompact(met.diskBytes) : '—'))
                    ),
                    h('div', {
                      style: {
                        display: 'flex',
                        gap: 8,
                        flexWrap: 'wrap',
                        justifyContent: 'flex-end',
                        paddingTop: 6,
                        borderTop: '1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.12))',
                      },
                      onClick: function (ev) { ev.stopPropagation() },
                    },
                      !isLive && h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                        disabled: Boolean(busyAction) || missing,
                        onClick: function () {
                          setBusyFor(sp.id, 'start')
                          void openSpaceTab(sp.id).finally(function () { setBusyFor(sp.id, '') })
                        },
                      }, busyAction === 'start' ? roleText('启动中...', 'Starting…') : roleText('▶ 启动', '▶ Start')),
                      isLive && h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                        disabled: Boolean(busyAction),
                        onClick: function () { void openSpaceTab(sp.id) },
                      }, roleText('进入', 'Open')),
                      isLive && h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm',
                        disabled: Boolean(busyAction),
                        onClick: function () {
                          setBusyFor(sp.id, 'reload')
                          void reloadSpaceById(sp.id).finally(function () {
                            setBusyFor(sp.id, '')
                            void refreshSpaceMetrics()
                          })
                        },
                      }, busyAction === 'reload' ? roleText('重载中...', 'Reloading…') : roleText('↻ 重载', '↻ Reload')),
                      isLive && h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                        disabled: Boolean(busyAction),
                        onClick: function () {
                          setBusyFor(sp.id, 'stop')
                          void requestCloseTab(sp.id, true).finally(function () {
                            setBusyFor(sp.id, '')
                            void refreshSpaceMetrics()
                          })
                        },
                      }, busyAction === 'stop' ? roleText('关闭中...', 'Closing…') : roleText('⏹ 关闭', '⏹ Close')),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm',
                        onClick: function () { store.set({ selectedDetailId: sp.id, hallSubView: 'details' }) },
                      }, roleText('详情', 'Details'))
                    )
                  )
                })
              )
        )
      }

      /** 通用弹窗：用已保存模板覆盖已有工作空间的全部 12 维配置（保留目录/历史会话/项目台账，改前自动留快照） */
      function ApplyTemplateModal(props) {
        var open = Boolean(props && props.open)
        var spaceId = (props && props.spaceId) || ''
        var spaceName = (props && props.spaceName) || roleText('工作空间', 'Workspace')
        var endpoint = (props && props.endpoint) || '/spaces/apply-template'
        var templatesUrl = (props && props.templatesUrl) || '/templates'
        var isLive = Boolean(props && props.isLive)
        var _tpls = React.useState(Array.isArray(props && props.initialTemplates) ? props.initialTemplates : [])
        var tpls = _tpls[0], setTpls = _tpls[1]
        var _selected = React.useState('')
        var selected = _selected[0], setSelected = _selected[1]
        var _applyApp = React.useState(true)
        var applyApp = _applyApp[0], setApplyApp = _applyApp[1]
        var _autoReload = React.useState(false)
        var autoReload = _autoReload[0], setAutoReload = _autoReload[1]
        var _busy = React.useState(false)
        var busy = _busy[0], setBusy = _busy[1]

        React.useEffect(function () {
          if (!open) return
          void requestJson(templatesUrl).then(function (r) {
            if (r.ok && r.data && Array.isArray(r.data.templates)) {
              setTpls(r.data.templates)
              setSelected(function (prev) {
                if (prev && r.data.templates.some(function (t) { return t.name === prev })) return prev
                return r.data.templates[0] ? r.data.templates[0].name : ''
              })
            }
          })
        }, [open, templatesUrl])

        if (!open) return null
        var curTpl = tpls.find(function (t) { return t.name === selected }) || null

        function submit() {
          if (!selected || busy) return
          setBusy(true)
          var payload = endpoint === '/apply-template'
            ? { templateName: selected, applyAppSettings: applyApp, autoReload: autoReload }
            : { id: spaceId, templateName: selected, applyAppSettings: applyApp, autoReload: autoReload }
          void postJson(endpoint, payload).then(function (r) {
            setBusy(false)
            if (!r.ok) {
              store.toast(r.error || roleText('套用模板覆盖失败', 'Could not apply the template.'), 'error')
              return
            }
            var d = r.data || {}
            store.toast(roleText('已用模板「', 'Applied template “') + selected + roleText('」覆盖「', '” to all settings in “') + spaceName + roleText('」全部设置（原配置已留快照）', '”. A snapshot of the previous settings was saved.') + (d.reloaded || d.reloading ? roleText('，正在重载生效', ' Reloading now.') : (d.needsReload ? roleText('，请重载空间生效', ' Reload the workspace to apply the changes.') : '')))
            if (props.onApplied) props.onApplied(d)
            if (props.onClose) props.onClose()
          })
        }

        var box = h('div', {
          className: 'dshws-modal-mask',
          onClick: function (ev) { if (ev.target === ev.currentTarget && props.onClose) props.onClose() },
        },
          h('div', { className: 'dshws-modal-box', style: { width: 'min(540px, 94vw)' } },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 } },
              h('strong', { style: { fontSize: 15 } }, roleText('📋 套用模板覆盖「', '📋 Replace settings for “') + spaceName + roleText('」设置', '” with a template')),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: props.onClose }, '×')
            ),
            h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)', lineHeight: 1.55, marginBottom: 12 } },
              roleText('将用所选模板的 12 维配置（运行模式、插件/MCP/工具/模型/Skills/轻量工具白名单、空间指令、环境变量、台账策略与独立 App 设置）覆盖当前空间。当前空间的绑定目录、历史对话与项目台账完整保留；覆盖前自动拍一份配置快照以便随时一键回滚。', 'The selected template will replace 12 groups of settings, including the runtime mode, allowlists for plugins, MCP, tools, models, skills and lightweight tools, workspace instructions, environment variables, ledger policy and app settings. Your linked folders, chat history and project ledger will stay intact. A snapshot will be saved first so you can restore the previous settings in one click.')
            ),
            tpls.length === 0
              ? h('div', { className: 'dshws-panel', style: { fontSize: 12.5, padding: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                  roleText('暂无可用模板。请先在空间详情页点击「存为模板」，或在大厅通过「创建工作空间模板」新建一个通用模板。', 'No templates yet. Choose “Save as template” in Workspace Details or create a workspace template in Workspace Hall.'))
              : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
                  h('div', null,
                    h('label', { style: { display: 'block', fontSize: 12.5, marginBottom: 4, fontWeight: 600 } }, roleText('选择目标模板', 'Choose a template')),
                    h('select', {
                      className: 'dshws-select',
                      value: selected,
                      onChange: function (e) { setSelected(e.target.value) },
                    },
                      tpls.map(function (tpl) {
                        var modeTag = tpl.isolationMode === 'isolated' ? roleText('[隔离模式] ', '[Isolated] ') : roleText('[普通模式] ', '[Normal] ')
                        return h('option', { key: tpl.name, value: tpl.name }, modeTag + tpl.name + roleText('（', ' (') + formatTemplateSummary(tpl) + roleText('）', ')'))
                      })
                    )
                  ),
                  curTpl && h('div', { className: 'dshws-panel', style: { padding: '10px 12px', fontSize: 12, lineHeight: 1.65 } },
                    h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 4 } },
                      h('strong', null, curTpl.name),
                      renderIsolationBadge(curTpl.isolationMode, true),
                      curTpl.appSettings && h('span', { className: 'dshws-badge' }, roleText('含独立 App 设置与预设', 'Includes app settings and presets'))
                    ),
                    curTpl.description && h('div', { style: { color: 'var(--dsw-alias-label-secondary,#9ca3af)', marginBottom: 4 } }, curTpl.description),
                    h('div', { style: { color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, formatTemplateSummary(curTpl))
                  ),
                  h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' } },
                    h('input', { type: 'checkbox', checked: applyApp, onChange: function (e) { setApplyApp(e.target.checked) } }),
                    h('span', null, roleText('同时覆盖空间独立官方 App 设置与 Agent 预设（如模板包含）', 'Also replace the workspace’s app settings and agent presets if the template includes them'))
                  ),
                  isLive && h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' } },
                    h('input', { type: 'checkbox', checked: autoReload, onChange: function (e) { setAutoReload(e.target.checked) } }),
                    h('span', null, roleText('覆盖后立即重载该运行中的空间使其立刻生效', 'Reload this running workspace immediately to apply the changes'))
                  )
                ),
            h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 } },
              h('button', { type: 'button', className: 'dshws-btn', onClick: props.onClose }, roleText('取消', 'Cancel')),
              h('button', {
                type: 'button',
                className: 'dshws-btn dshws-btn-primary',
                disabled: !selected || busy,
                onClick: submit,
              }, busy ? roleText('覆盖中...', 'Applying…') : roleText('确认用模板覆盖设置', 'Replace settings'))
            )
          )
        )
        return (typeof document !== 'undefined' && document.body && typeof ReactDOM.createPortal === 'function')
          ? ReactDOM.createPortal(box, document.body)
          : box
      }

      function DetailsWorkspaceView(props) {
        var st = useWsStore()
        var _showArch = React.useState(false)
        var showArch = _showArch[0], setShowArch = _showArch[1]
        var activeList = st.spaces.filter(function (s) { return !s.archived })
        var archivedList = st.spaces.filter(function (s) { return s.archived })
        var selId = st.selectedDetailId || (activeList[0] && activeList[0].id) || (archivedList[0] && archivedList[0].id) || null
        var cur = st.spaces.find(function (s) { return s.id === selId }) || null
        var _editIsoMode = React.useState('normal')
        var editIsoMode = _editIsoMode[0], setEditIsoMode = _editIsoMode[1]
        var _editIsoOpts = React.useState(function () { return Object.assign({}, DEFAULT_ISO_OPTS) })
        var editIsoOpts = _editIsoOpts[0], setEditIsoOpts = _editIsoOpts[1]
        var _isoBusy = React.useState(false)
        var isoBusy = _isoBusy[0], setIsoBusy = _isoBusy[1]
        var _syncPlugModal = React.useState(false)
        var syncPlugModal = _syncPlugModal[0], setSyncPlugModal = _syncPlugModal[1]
        var _applyTplModal = React.useState(false)
        var applyTplModal = _applyTplModal[0], setApplyTplModal = _applyTplModal[1]

        React.useEffect(function () {
          if (!cur) return
          setEditIsoMode(cur.isolationMode === 'isolated' ? 'isolated' : 'normal')
          setEditIsoOpts(normalizeClientIsoOpts(cur.isolationOptions))
        }, [cur && cur.id, cur && cur.isolationMode, cur && JSON.stringify(cur.isolationOptions || {})])

        function applyDetailIsolationChange() {
          if (!cur) return
          setIsoBusy(true)
          var modeChanged = (cur.isolationMode || 'normal') !== editIsoMode
          var req = modeChanged
            ? postJson('/spaces/switch-isolation-mode', { id: cur.id, isolationMode: editIsoMode, isolationOptions: editIsoOpts, autoReload: false })
            : postJson('/spaces/update', { id: cur.id, patch: { isolationOptions: editIsoOpts } })
          req.then(function (r) {
            setIsoBusy(false)
            if (!r.ok) return store.toast(r.error || roleText('切换失败', 'Could not switch modes.'), 'error')
            var reloadHint = r.data && r.data.needsReload ? roleText('（该空间正在运行，请点重载生效）', ' This workspace is running. Click Reload to apply the changes.') : ''
            store.toast((modeChanged ? (roleText('已平滑切换至', 'Switched to ') + (editIsoMode === 'isolated' ? roleText('隔离模式', 'isolated mode') : roleText('普通模式', 'normal mode'))) : roleText('已保存隔离模式高级选项', 'Advanced isolation settings saved.')) + reloadHint)
            void refreshMainData()
          })
        }

        function doDetailSyncCreds(mode) {
          if (!cur) return
          if (mode === 'overwrite' && !window.confirm(roleText('确定用主界面凭据快照全量覆盖本空间私有凭据？（空间 Web 登录态会自动保留）', 'Replace all private credentials in this workspace with the credential snapshot from the main app? You will stay signed in to the workspace web app.'))) return
          setIsoBusy(true)
          postJson('/spaces/sync-credentials-snapshot', { id: cur.id, mode: mode }).then(function (r) {
            setIsoBusy(false)
            if (!r.ok) return store.toast(r.error || roleText('凭据快照同步失败', 'Could not sync the credential snapshot.'), 'error')
            var d = r.data || {}
            store.toast(mode === 'overwrite'
              ? (roleText('已全量覆盖凭据快照：写入 ' + ((d.addedRefs || 0) + (d.overwrittenRefs || 0)) + ' 项 Key', 'Credential snapshot replaced. Keys written: ' + ((d.addedRefs || 0) + (d.overwrittenRefs || 0))))
              : (roleText('已增量合并凭据快照：补齐 ' + (d.addedRefs || 0) + ' 项 Key，更新 ' + (d.updatedRecords || 0) + ' 条记录，保留本空间私有 Key ' + (d.preservedLocalRefs || 0) + ' 项', 'Credential snapshot merged. Keys added: ' + (d.addedRefs || 0) + ' · Records updated: ' + (d.updatedRecords || 0) + ' · Private keys kept: ' + (d.preservedLocalRefs || 0))))
          })
        }

        function doDetailRefreshAssets() {
          if (!cur) return
          setIsoBusy(true)
          postJson('/spaces/refresh-isolated-assets', { id: cur.id }).then(function (r) {
            setIsoBusy(false)
            if (!r.ok) return store.toast(r.error || roleText('刷新副本失败', 'Could not refresh the local copies.'), 'error')
            var cnt = (r.data && r.data.refreshedPlugins && r.data.refreshedPlugins.length) || 0
            store.toast(roleText('已从主界面刷新 ' + cnt + ' 个物理插件副本、Skills 与轻量工具副本', 'Refreshed local copies of plugins (' + cnt + '), skills and lightweight tools from the main app.') + (r.data && r.data.needsReload ? roleText('（重载空间后生效）', ' Reload the workspace to apply the changes.') : ''))
          })
        }

        function doRename() {
          if (!cur) return
          void store.prompt({
            owner: 'hall',
            title: roleText('重命名工作空间', 'Rename workspace'),
            placeholder: roleText('输入新的工作空间名称', 'Enter a new workspace name'),
            defaultValue: cur.name,
            confirmText: roleText('保存名称', 'Save name'),
          }).then(function (next) {
            if (!next || !next.trim()) return
            void postJson('/spaces/update', { id: cur.id, patch: { name: next.trim() } }).then(function (r) {
              store.toast(r.ok ? roleText('重命名成功', 'Workspace renamed.') : r.error)
              void refreshMainData()
            })
          })
        }

        function doClone() {
          if (!cur) return
          void store.prompt({
            owner: 'hall',
            title: roleText('克隆工作空间', 'Clone workspace'),
            placeholder: roleText('输入新工作空间名称', 'Enter a name for the new workspace'),
            defaultValue: cur.name + roleText(' (副本)', ' (copy)'),
            confirmText: roleText('确认克隆', 'Clone'),
          }).then(function (nextName) {
            if (!nextName || !nextName.trim()) return
            void postJson('/spaces/clone', { sourceId: cur.id, overrides: { name: nextName.trim() } }).then(function (r) {
              store.toast(r.ok ? roleText('克隆成功', 'Workspace cloned.') : r.error)
              void refreshMainData()
            })
          })
        }

        function doRelocate() {
          if (!cur) return
          void pickDirectory(cur.primaryDir, roleText('重新定位主工作目录', 'Relocate primary folder')).then(function (picked) {
            var finish = function (nextDir) {
              if (!nextDir || !nextDir.trim()) return
              void postJson('/spaces/relocate', { id: cur.id, relocation: { primaryDir: nextDir.trim() } }).then(function (r) {
                store.toast(r.ok ? (r.data.needsReload ? t('needsReload') : roleText('目录已重新定位', 'Primary folder relocated.')) : r.error)
                void refreshMainData()
              })
            }
            if (picked) { finish(picked); return }
            void store.prompt({
              owner: 'hall',
              title: roleText('重新定位主工作目录', 'Relocate primary folder'),
              placeholder: roleText('输入新的主工作目录绝对路径', 'Enter the absolute path to the new primary folder'),
              defaultValue: cur.primaryDir,
              confirmText: roleText('确定', 'OK'),
            }).then(finish)
          })
        }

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

        return h('div', { className: 'dshws-settings-grid' },
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
            h('button', { type: 'button', className: 'dshws-btn', style: { marginBottom: 8 }, onClick: props.onBack }, t('backHall')),
            activeList.map(function (sp) {
              return h('button', {
                key: sp.id,
                type: 'button',
                className: 'dshws-nav-item',
                'data-active': cur && cur.id === sp.id ? 'true' : 'false',
                onClick: function () { store.set({ selectedDetailId: sp.id }) },
              },
                h('span', { className: 'dshws-dot dshws-dot-' + ((sp.runtime && sp.runtime.state) || 'stopped') }),
                h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, sp.name)
              )
            }),
            archivedList.length > 0 && h('div', { style: { marginTop: 10 } },
              h('button', {
                type: 'button',
                className: 'dshws-nav-item',
                onClick: function () { setShowArch(!showArch) },
              }, (showArch ? '▾ ' : '▸ ') + t('archivedGroup') + ' (' + archivedList.length + ')'),
              showArch && archivedList.map(function (sp) {
                return h('button', {
                  key: sp.id,
                  type: 'button',
                  className: 'dshws-nav-item',
                  style: { paddingLeft: 20, opacity: 0.75 },
                  'data-active': cur && cur.id === sp.id ? 'true' : 'false',
                  onClick: function () { store.set({ selectedDetailId: sp.id }) },
                }, sp.name)
              })
            )
          ),

          !cur
            ? h('div', { className: 'dshws-panel' }, t('noSpaces'))
            : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } },
                h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 12 } },
                  h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 } },
                    h('div', null,
                      h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 4 } },
                        h('h2', { style: { margin: 0, fontSize: 18 } }, cur.name),
                        renderIsolationBadge(cur.isolationMode, false)
                      ),
                      h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, 'ID: ' + cur.id + roleText(' · 磁盘占用: ', ' · Disk usage: ') + formatBytes(cur.disk && cur.disk.bytes))
                    ),
                    h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                      !cur.archived && h('button', { type: 'button', className: 'dshws-btn dshws-btn-primary', onClick: function () { void openSpaceTab(cur.id) } }, t('enter')),
                      !cur.archived && roleButton(roleText('设置同步与订阅','Settings sync & subscriptions'),()=>store.set({selectedDetailId:cur.id,hallSubView:'subscriptions'})),
                      !cur.archived && roleButton(roleText('独立运行与迁移','Portable workspaces'),()=>store.set({selectedDetailId:cur.id,hallSubView:'portable'})),
                      !cur.archived && (cur.runtime && (cur.runtime.state === 'running' || cur.runtime.state === 'keepalive')) && h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-danger',
                        onClick: function () { void requestCloseTab(cur.id, false, true) },
                      }, roleText('⏹ 关闭空间', '⏹ Close workspace')),
                      !cur.archived && h('button', {
                        type: 'button',
                        className: 'dshws-btn',
                        onClick: function () {
                          var nextKa = !cur.keepAlive
                          void postJson('/spaces/keepalive', { id: cur.id, keepAlive: nextKa }).then(function (r) {
                            store.toast(r.ok ? (nextKa ? roleText('已开启长期常驻（后台保活）', 'Keep alive enabled. The workspace will stay running in the background.') : roleText('已关闭长期常驻', 'Keep alive disabled.')) : (r.error || roleText('操作失败', 'Operation failed.')))
                            void refreshMainData()
                          })
                        },
                      }, cur.keepAlive ? roleText('● 长期常驻：已开启', '● Keep alive: on') : roleText('○ 开启长期常驻', '○ Enable keep alive')),
                      !cur.archived && h('button', { type: 'button', className: 'dshws-btn', onClick: function () { void openSpaceTab(cur.id, { safeMode: true }) } }, t('safeModeOpen')),
                      h('button', { type: 'button', className: 'dshws-btn', onClick: doRename }, t('rename')),
                      h('button', { type: 'button', className: 'dshws-btn', onClick: doClone }, t('clone')),
                      h('button', { type: 'button', className: 'dshws-btn', onClick: doSaveAsTemplate }, roleText('存为模板', 'Save as template')),
                      !cur.archived && h('button', { type: 'button', className: 'dshws-btn', onClick: function () { setApplyTplModal(true) } }, roleText('📋 套用模板覆盖设置', '📋 Replace settings from template')),
                      h('button', { type: 'button', className: 'dshws-btn', onClick: doExportTemplate }, t('exportTpl')),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn',
                        onClick: function () {
                          void postJson('/spaces/rollback', { id: cur.id }).then(function (r) {
                            store.toast(r.ok ? roleText('已回滚到最近一份配置快照', 'Restored the latest settings snapshot.') : r.error)
                          })
                        },
                      }, t('rollback')),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn',
                        onClick: function () {
                          void postJson('/spaces/archive', { id: cur.id, archived: !cur.archived }).then(function (r) {
                            if (!r.ok) return store.toast(r.error, 'error')
                            void refreshMainData()
                          })
                        },
                      }, cur.archived ? t('unarchive') : t('archive')),
                      h('button', { type: 'button', className: 'dshws-btn dshws-btn-danger', onClick: doDelete }, t('del'))
                    )
                  ),
                  cur.dirHealth && !cur.dirHealth.ok && h('div', { style: { padding: 10, borderRadius: 8, background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12.5 } },
                    h('span', null, roleText('检测到该空间绑定的目录已丢失或被移动，请重新定位目录。', 'The linked folder is missing or has moved. Select its new location.')),
                    h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', onClick: doRelocate }, t('relocate'))
                  )
                ),

                h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 12 } },
                  h(ExperienceEditor,{key:cur.id,record:cur}),
                  h(IsolationModeEditor, {
                    title: roleText('运行模式与隔离同步（支持随时双向无损互切）', 'Runtime mode and sync (switch modes at any time without losing data)'),
                    isolationMode: editIsoMode,
                    isolationOptions: editIsoOpts,
                    onChangeMode: setEditIsoMode,
                    onChangeOptions: setEditIsoOpts,
                  }),
                  cur.isolationMode === 'isolated' && cur.isolatedPorts && Object.keys(cur.isolatedPorts).length > 0 &&
                    h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
                      h('span', null, roleText('已分配防冲突独立端口：', 'Dedicated ports assigned to avoid conflicts:')),
                      Object.keys(cur.isolatedPorts).map(function (k) {
                        return h('span', { key: k, className: 'dshws-badge dshws-badge-isolated' }, k + ' → 127.0.0.1:' + cur.isolatedPorts[k])
                      })
                    ),
                  h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
                    h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                      disabled: isoBusy,
                      onClick: applyDetailIsolationChange,
                    }, isoBusy ? roleText('处理中...', 'Working…') : roleText('保存运行模式与高级选项', 'Save runtime mode and advanced settings')),
                    cur.isolationMode === 'isolated' && h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      disabled: isoBusy,
                      onClick: function () { setSyncPlugModal(true) },
                    }, roleText('⚙ 从主界面同步插件配置（按需勾选）', '⚙ Select plugin settings to sync from the main app')),
                    cur.isolationMode === 'isolated' && h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      disabled: isoBusy,
                      onClick: function () { doDetailSyncCreds('merge') },
                    }, roleText('🔑 增量同步凭据快照', '🔑 Merge credential snapshot')),
                    cur.isolationMode === 'isolated' && h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      disabled: isoBusy,
                      onClick: function () { doDetailSyncCreds('overwrite') },
                    }, roleText('全量覆盖主凭据快照', 'Overwrite with main app credentials')),
                    cur.isolationMode === 'isolated' && h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      disabled: isoBusy,
                      onClick: doDetailRefreshAssets,
                    }, roleText('↻ 从主界面刷新物理插件副本', '↻ Refresh local plugin copies from the main app'))
                  ),
                  h(PluginConfigSyncModal, {
                    open: syncPlugModal,
                    spaceId: cur.id,
                    onClose: function () { setSyncPlugModal(false) },
                    onDone: function () { void refreshMainData() },
                  })
                ),

                h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: 14 } },
                  h('div', { className: 'dshws-panel' },
                    h('div', { style: { fontWeight: 600, marginBottom: 8, fontSize: 13.5 } }, roleText('项目台账概览', 'Project ledger overview')),
                    cur.ledgerSummary && cur.ledgerSummary.initialized
                      ? h('div', { style: { fontSize: 12.5, lineHeight: 1.7, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                          h('div', null, roleText('协议：V', 'Protocol: V') + cur.ledgerSummary.protocolVersion + roleText(' · 模式：', ' · Mode: ') + cur.ledgerSummary.mode),
                          h('div', null, roleText('活跃台账：', 'Active ledger lines: ') + cur.ledgerSummary.activeLines + roleText(' 行 · 决策卡：', ' · Decision cards: ') + cur.ledgerSummary.decisionsCount + roleText(' · 目标：', ' · Goals: ') + cur.ledgerSummary.goalsCount),
                          h('pre', { style: { marginTop: 8, padding: 8, borderRadius: 6, background: 'var(--dsw-alias-bg-base,#111318)', fontSize: 11.5, maxHeight: 110, overflow: 'auto', whiteSpace: 'pre-wrap' } }, cur.ledgerSummary.preview || '')
                        )
                      : h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, roleText('尚未初始化项目台账', 'Project ledger not initialized yet.'))
                  ),
                  h('div', { className: 'dshws-panel' },
                    h('div', { style: { fontWeight: 600, marginBottom: 8, fontSize: 13.5 } }, roleText('目录、插件与白名单', 'Folders, plugins and allowlists')),
                    h('div', { style: { fontSize: 12.5, lineHeight: 1.7, color: 'var(--dsw-alias-label-secondary,#9ca3af)', wordBreak: 'break-all' } },
                      h('div', null, roleText('主目录：', 'Primary folder: ') + cur.primaryDir),
                      h('div', null, roleText('附加目录：', 'Additional folders: ') + ((cur.extraDirs && cur.extraDirs.length) ? cur.extraDirs.join(roleText('；', '; ')) : roleText('无', 'None'))),
                      h('div', null, roleText('插件白名单：', 'Allowed plugins: ') + ((cur.plugins && cur.plugins.length) ? cur.plugins.join(', ') : roleText('仅核心', 'Core only'))),
                      h('div', null, roleText('L2 工具/MCP 组：', 'L2 tool and MCP groups: ') + ((cur.allowedGroups && cur.allowedGroups.length) ? cur.allowedGroups.join(', ') : roleText('无', 'None'))),
                      h('div', null, roleText('模型白名单：', 'Allowed models: ') + ((cur.models && cur.models.allowed && cur.models.allowed.length) ? cur.models.allowed.join(', ') : roleText('跟随主界面', 'Use main app settings')))
                    )
                  ),
                  h(ApplyTemplateModal, {
                    open: applyTplModal,
                    spaceId: cur.id,
                    spaceName: cur.name,
                    endpoint: '/spaces/apply-template',
                    templatesUrl: '/templates',
                    initialTemplates: (st.catalog && st.catalog.templates) || [],
                    isLive: Boolean(cur.runtime && (cur.runtime.state === 'running' || cur.runtime.state === 'keepalive')),
                    onClose: function () { setApplyTplModal(false) },
                    onApplied: function () { void refreshMainData() },
                  })
                )
              )
        )
      }

      // ── 组件 4.5：大厅「变更审批与历史中心」（独立第 5 卡，支持待处理 + 过往历史追溯） ──
      function EventsCenterView(props) {
        var st = useWsStore()
        var _busyId = React.useState('')
        var busyId = _busyId[0], setBusyId = _busyId[1]
        var _subTab = React.useState('pending') // 'pending' | 'history'
        var subTab = _subTab[0], setSubTab = _subTab[1]
        var list = st.events || []
        var history = st.eventHistory || []

        function handleAction(evt, act) {
          if (act.id === 'open-details' && evt.spaceId) {
            store.set({ selectedDetailId: evt.spaceId, hallSubView: 'details' })
            return
          }
          setBusyId(evt.id)
          void postJson('/events/resolve', {
            eventId: evt.id,
            actionId: act.id,
            actionLabel: act.label || act.id,
            eventMeta: {
              spaceId: evt.spaceId || null,
              spaceName: evt.spaceName || null,
              category: evt.category || 'general',
              severity: evt.severity || 'info',
              title: evt.title || evt.id,
            },
            spaceId: evt.spaceId || null,
            payload: evt.payload || {},
          }).then(function (r) {
            setBusyId('')
            store.toast(r.ok ? ((r.data && r.data.message) || roleText('已处理', 'Done.')) : (r.error || roleText('执行失败', 'Action failed.')), r.ok ? 'info' : 'error')
            void refreshMainData()
          })
        }

        function formatHistoryTime(iso) {
          if (!iso) return ''
          try {
            var d = new Date(iso)
            return d.toLocaleString(roleText('zh-CN', 'en-US'), { hour12: false })
          } catch (_e) {
            return String(iso)
          }
        }

        return h('div', { className: 'dshws-hall dshws-next dshws-approval' },
          h('div', { className:'dshws-next-head' },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
              h('button', { type: 'button', className: 'dshws-btn', onClick: props.onBack }, t('backHall')),
              h('h2', { style: { margin: 0, fontSize: 18 } }, roleText('变更审批与历史中心', 'Change approvals and history')),
              h('span', { className: 'dshws-badge ' + (list.length > 0 ? 'dshws-badge-warn' : '') }, list.length + roleText(' 条待处理', ' pending')),
              h('span', { className: 'dshws-badge' }, roleText('历史 ' + history.length + ' 条', 'History: ' + history.length))
            ),
            h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
              subTab === 'pending' && h('button', {
                type: 'button',
                className: 'dshws-btn dshws-btn-sm',
                onClick: function () {
                  void postJson('/events/reset-dismissed', {}).then(function (r) {
                    if (!r.ok) return store.toast(r.error,'error')
                    store.toast(roleText('已重置忽略记录并重新扫描', 'Dismissals reset and items rescanned.'))
                    void refreshMainData()
                  })
                },
              }, roleText('重新扫描全部忽略项', 'Rescan dismissed items')),
              subTab === 'history' && history.length > 0 && h('button', {
                type: 'button',
                className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                onClick: function () {
                  if (!window.confirm(roleText('清空全部审批历史？此操作无法撤销。', 'Clear all approval history? This cannot be undone.'))) return
                  void postJson('/events/history/clear', {}).then(function (r) {
                    if (!r.ok) return store.toast(r.error,'error')
                    store.toast(roleText('已清空过往审批历史记录', 'Approval history cleared.'))
                    void refreshMainData()
                  })
                },
              }, roleText('清空历史记录', 'Clear history')),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { void refreshMainData() } }, t('refresh'))
            )
          ),
          h('div', { style: { display: 'flex', gap: 8, marginBottom: 14 } },
            h('button', {
              type: 'button',
              className: 'dshws-btn dshws-btn-sm ' + (subTab === 'pending' ? 'dshws-btn-primary' : ''),
              onClick: function () { setSubTab('pending') },
            }, roleText('待处理事件 (', 'Pending events (') + list.length + ')'),
            h('button', {
              type: 'button',
              className: 'dshws-btn dshws-btn-sm ' + (subTab === 'history' ? 'dshws-btn-primary' : ''),
              onClick: function () { setSubTab('history') },
            }, roleText('过往历史记录 (', 'History (') + history.length + ')')
          ),
          subTab === 'pending'
            ? (list.length === 0
              ? h('div', { className: 'dshws-panel', style: { textAlign: 'center', padding: 40, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                  h('div', { style: { fontSize: 14, fontWeight: 600, color: 'var(--dsw-alias-label-primary,#f3f4f6)', marginBottom: 6 } }, roleText('当前无待审批的跨空间变更事件', 'No cross-workspace changes need approval')),
                  h('div', { style: { fontSize: 12.5 } }, roleText('当主界面或任意工作空间发生插件增删、共享 MCP 断开、独占扩展安装、定时任务常驻提醒或目录变动时，将自动汇总于此等待你审批；过往记录可切到「过往历史记录」随时追溯。', 'Changes in the main app or any workspace appear here for review: plugin additions and removals, shared MCP disconnections, workspace-only extensions, keep-alive reminders for scheduled tasks and folder changes. Open History to see past decisions.')))
              : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
                  list.map(function (evt) {
                    var sevClass = evt.severity === 'danger' ? 'dshws-badge-danger' : (evt.severity === 'warning' ? 'dshws-badge-warn' : 'dshws-tag-official')
                    var sevLabel = evt.severity === 'danger' ? roleText('需立即处理', 'Immediate action required') : (evt.severity === 'warning' ? roleText('变更需审批', 'Approval required') : roleText('状态知会', 'Status update'))
                    return h('div', { key: evt.id, className: 'dshws-next-section dshws-next-stack' },
                      h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' } },
                        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                          h('span', { className: 'dshws-badge ' + sevClass }, sevLabel),
                          evt.spaceName && h('span', { className: 'dshws-badge' }, evt.spaceName),
                          h('strong', { style: { fontSize: 13.5 } }, feedback(evt.title))
                        )
                      ),
                      h('div', { style: { fontSize: 12.5, lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, feedback(evt.detail)),
                      h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' } },
                        (evt.actions || []).map(function (act) {
                          var cls = act.style === 'primary' ? 'dshws-btn dshws-btn-sm dshws-btn-primary'
                            : (act.style === 'danger' ? 'dshws-btn dshws-btn-sm dshws-btn-danger' : 'dshws-btn dshws-btn-sm')
                          return h('button', {
                            key: act.id,
                            type: 'button',
                            className: cls,
                            disabled: busyId === evt.id,
                            onClick: function () { handleAction(evt, act) },
                          }, feedback(act.label))
                        })
                      )
                    )
                  })
                ))
            : (history.length === 0
              ? h('div', { className: 'dshws-panel', style: { textAlign: 'center', padding: 40, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                  h('div', { style: { fontSize: 14, fontWeight: 600, color: 'var(--dsw-alias-label-primary,#f3f4f6)', marginBottom: 6 } }, roleText('暂无过往审批历史记录', 'No approval history yet')),
                  h('div', { style: { fontSize: 12.5 } }, roleText('此后你在审批中心执行的每一条确认、移除、直连转换、常驻开启或回滚操作都会按时间倒序永久记录在此。', 'Confirmations, removals, switches to direct connections, keep-alive activations and rollbacks are saved here, newest first.')))
              : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
                  history.map(function (item) {
                    return h('div', { key: item.id, className: 'dshws-next-row' },
                      h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' } },
                        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                          h('span', { className: 'dshws-badge dshws-tag-main' }, feedback(item.actionLabel) || item.actionId),
                          item.spaceName && h('span', { className: 'dshws-badge' }, item.spaceName),
                          h('strong', { style: { fontSize: 13.5 } }, feedback(item.title))
                        ),
                        h('span', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)', fontVariantNumeric: 'tabular-nums' } }, formatHistoryTime(item.at))
                      ),
                      item.message && h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)', lineHeight: 1.55 } }, roleText('执行结果：', 'Result: ') + feedback(item.message))
                    )
                  })
                ))
        )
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
              roleButton(roleText('分工与评审','Team review'),()=>store.set({hallSubView:'teams'})),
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
      function roleText(zh, en) { return store.state.lang === 'en' ? en : zh }
      function roleButton(text, click, disabled, primary) {
        return h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm' + (primary ? ' dshws-btn-primary' : ''), disabled: !!disabled, onClick: click }, text)
      }
      function roleNote(text) { return h('div', { className: 'dshws-role-note' }, text) }
      function roleNotice(text) { return text && h('div', { className: 'dshws-role-notice', role: 'alert' }, text) }
      function rolePriority() {
        return roleNote(roleText('角色预设和模型偏好仅用于新对话，手动选择优先。已有对话切换角色只影响下一轮起的角色指令，不改模型、预设、工具权限或历史。',
          'Role preset and model preferences apply to new chats only. Explicit choices take priority. Switching roles changes instructions from the next turn, not the model, preset, tool permissions or history.'))
      }
      function roleName(role) { return role.name + ' v' + role.version }
      function roleSpaceName(data, id) { return data.spaces.find(s => s.id === id)?.name || id }
      function roleConflicts(items) {
        if (!items?.length) return null
        return roleNotice(h(React.Fragment, null, h('strong', null, roleText('需要处理的冲突', 'Conflicts to resolve')),
          h('ul', { style: { margin: 0, paddingInlineStart: 20 } }, items.map((msg, i) => h('li', { key: i }, msg))),
          roleNote(roleText('不会自动安装组件或放宽空间权限。', 'Nothing is installed and permissions are not expanded automatically.'))))
      }
      function roleModel(result) {
        var source = result.modelSource || '—'
        if (store.state.lang === 'en') {
          var names = { '当前对话': 'Conversation', '空间确定值': 'Workspace setting', '角色偏好': 'Role preference', '官方默认': 'Official default', '未指定空间，仅预览角色本体': 'Base role only, no workspace selected' }
          source = Object.hasOwn(names, source) ? names[source] : source.replace(/^路由：/, 'Route: ')
        }
        return h('div', null, h('strong', null, roleText('实际模型：', 'Effective model: ')), result.effectiveModel || roleText('未确定', 'Not resolved'),
          roleNote(roleText('来源：', 'Source: ') + source))
      }
      function roleFields() {
        return {
          name: roleText('角色名称', 'Role name'), description: roleText('职责说明', 'Description'),
          presetId: roleText('角色预设', 'Role preset'), modelPreference: roleText('模型偏好', 'Preferred model'),
          requiredGroups: roleText('必需工具组', 'Required groups'), skills: roleText('技能', 'Skills'),
          routes: roleText('模型路由', 'Model routes'), prompt: roleText('角色指令', 'Role instructions'),
          avatar:roleText('头像标识','Avatar'), expertise:roleText('擅长任务','Expertise'),behavior:roleText('行为约定','Behavior'),
          method:roleText('工作方法','Method'),outputStyle:roleText('输出风格','Output style'),examples:roleText('示例','Examples'),
          reasoningEffort:roleText('思考偏好','Reasoning'),budget:roleText('预算偏好','Budget'),experience:roleText('通用经验','Experience'),
          references:roleText('参考资料','References'),presetDraft:roleText('预设补充','Preset notes'),tools:roleText('工具','Tools'),flows:roleText('流程','Flows'),
        }
      }
      function roleValue(role, key) {
        if (key === 'routes') return (role.routes || []).map(r => r.from + ' → ' + r.to).join('\n')
        return Array.isArray(role[key]) ? role[key].join(', ') : role[key] || ''
      }
      function RoleDetails({ role, previous }) {
        var fields = roleFields()
        var keys = Object.keys(fields).filter(k => previous ? roleValue(previous, k) !== roleValue(role, k) : roleValue(role, k))
        if (!keys.length) return roleNote(roleText('配置内容一致', 'No configuration differences'))
        return h('dl', { className: previous ? 'dshws-role-diff' : '' },
          previous && h(React.Fragment, null, h('dt', null, roleText('变更项', 'Changes')),
            h('dd', null, roleText('当前', 'Current')), h('dd', null, roleText('切换后', 'Proposed'))),
          keys.map(k => h(React.Fragment, { key: k }, h('dt', null, fields[k]),
            previous && h('dd', null, roleValue(previous, k) || '—'), h('dd', null, roleValue(role, k) || '—'))))
      }
      function RolePage({ title, close, locked, dirty, backLabel, children }) {
        const tr = roleText, heading = React.useRef(null)
        const [discard, ask] = React.useState(false)
        React.useLayoutEffect(() => {
          const root = heading.current?.closest('.dshws-root')
          if (root) root.scrollTop = 0
          heading.current?.focus({preventScroll:true})
        }, [title,discard])
        function back() {
          if (locked) return
          if (dirty) ask(!discard)
          else close()
        }
        return h('section', { className:'dshws-role-page dshws-next dshws-roles dshws-role-stack', 'data-role-detail':true, 'aria-label':title,
          onKeyDown:e=>{if(e.key==='Escape' && !e.isComposing && !e.defaultPrevented){e.preventDefault();back()}} },
          h('header',{className:'dshws-role-actions'}, roleButton(backLabel || tr('返回','Back'),back,locked),h('h2',{ref:heading,tabIndex:-1},title)),
          discard && h('div', { className: 'dshws-role-row dshws-role-notice', role: 'alert' }, tr('放弃未保存的修改？', 'Discard unsaved changes?'),
            h('div', { className: 'dshws-role-actions' }, roleButton(tr('继续编辑', 'Keep editing'), () => ask(false)), roleButton(tr('放弃修改', 'Discard'), close))),
          h('div',{className:'dshws-role-stack',style:discard?{display:'none'}:undefined},children))
      }
      function useRoleResources(enabled=true) {
        const [catalog,update] = React.useState({loading:enabled})
        const generation = React.useRef(0)
        const reload = React.useCallback(async () => {
          if (!enabled) return
          const token = ++generation.current
          update(prev=>({...prev,loading:true,error:''}))
          const r = await requestJson('/hall/role-catalog',{method:'GET',cache:'no-store'})
          if (token !== generation.current) return
          if (!r.ok || !Array.isArray(r.data.models)) {
            update(prev=>({...prev,loading:false,error:r.error || roleText('资源清单不可用，请重试。','Resources unavailable. Try again.')}))
          } else update({...r.data,loading:false,error:''})
        },[enabled])
        React.useEffect(()=>{void reload();return ()=>{generation.current++}},[reload])
        return {...catalog,reload}
      }
      function useRoleCatalog(local, sessionId) {
        var st = useWsStore()
        var [state, setState] = React.useState({ loading: true })
        var generation = React.useRef(0)
        var refresh = React.useCallback(async function () {
          var token = ++generation.current
          setState(prev => ({ data: prev.data, loading: true }))
          var result = await postJson('/roles', sessionId ? { action: 'list', sessionId } : { action: 'list' })
          if (token !== generation.current) return
          var data = result.data
          if (!result.ok || !Array.isArray(data.roles) || !Array.isArray(data.spaces) || !!data.spaceId !== local) {
            setState({ error: result.error || roleText('角色库不可用，请重试。', 'Role library unavailable. Try again.') })
          } else setState({ data })
        }, [local, sessionId])
        React.useEffect(function () {
          void refresh()
          return function () { generation.current++ }
        }, [refresh, st.roleRefresh])
        return { ...state, refresh }
      }
      function RolePreview({ roleId, spaceId, sessionId, previous, onConfirm, locked }) {
        var [result, setResult] = React.useState(null)
        var [attempt, retry] = React.useReducer(n => n + 1, 0)
        React.useEffect(function () {
          var active = true
          setResult(null)
          var body = { action: 'preview', roleId, spaceId }
          if (sessionId) body.sessionId = sessionId
          void postJson('/roles', body).then(r => { if (active) setResult(r) })
          return function () { active = false }
        }, [roleId, spaceId, sessionId, attempt])
        if (!result) return h('div', { role: 'status' }, roleText('正在核对配置…', 'Checking configuration…'))
        if (!result.ok || !result.data?.role) return h('div', { className: 'dshws-role-row' },
          roleNotice(result.error || roleText('预览不可用', 'Preview unavailable')), roleButton(roleText('重试', 'Retry'), retry))
        var data = result.data
        return h(React.Fragment, null,
          h('strong', null, (previous ? roleName(previous) + ' → ' : '') + roleName(data.role)),
          onConfirm && roleNote(roleText('下方对比的是角色配置，本对话仍用当前模型和预设。', 'These are role settings. This chat keeps its current model and preset.')),
          roleModel(data), roleConflicts(data.conflicts), h(RoleDetails, { role: data.role, previous }),
          data.blocked && !data.conflicts?.includes(data.blocked) && roleNotice(data.blocked),
          onConfirm && roleButton(roleText('确认切换', 'Confirm switch'), () => onConfirm(roleId, data.revision), locked || data.blocked, true))
      }

      // Role exchange never includes space IDs, local overrides, bindings, or model credentials.
      function portableRole(input) {
        const fields = ['name','description','prompt','presetId','modelPreference',...Object.keys(roleFields()).filter(k=>!['name','description','prompt','presetId','modelPreference','requiredGroups','skills','routes','tools','flows'].includes(k) && input?.[k])]
        const role = Object.fromEntries(fields.map(k=>[k,input?.[k] ?? '']))
        const invalid = ()=>{throw Error(roleText('角色包字段无效或疑似含凭据。','Invalid role fields or possible credentials.'))}
        if (!fields.every(k=>typeof role[k]==='string') || !role.name.trim()) invalid()
        for (const k of ['requiredGroups','skills','tools','flows']) {
          if ((k==='tools'||k==='flows') && !input?.[k]) continue
          const values=input[k] || []
          if (!Array.isArray(values) || values.length>256 || !values.every(v=>typeof v==='string' && v.length<=256)) invalid()
          role[k]=values
        }
        if (!Array.isArray(input.routes || []) || (input.routes?.length || 0)>64) invalid()
        role.routes=(input.routes || []).map(r=>{if (typeof r?.from!=='string' || typeof r.to!=='string') invalid();return {from:r.from,to:r.to}})
        const serialized=JSON.stringify(role)
        if (serialized.length>96000 || /(?:-----BEGIN [^\n]*PRIVATE KEY|\b(?:sk-|gh[pousr]_|github_pat_|sec_|AKIA)[\w-]{8,}|\bBearer\s+\S+|(?:api[_-]?key|password|secret|authorization|cookie|token|密码|密钥|令牌)\s*[:=：]\s*\S+|:\/\/[^/\s]+@)/i.test(serialized)) invalid()
        return {format:'workspace-role/1',role}
      }
      function RoleExchange({data,source,initial,close,review}) {
        const tr=roleText
        const [raw,setRaw]=React.useState(source || initial || '')
        const [error,fail]=React.useState('')
        const [busy,wait]=React.useState(false)
        async function load() {
          wait(true);fail('')
          try {
            const doc=JSON.parse(raw)
            if (doc?.format!=='workspace-role/1' || raw.length>150000) throw Error(tr('不支持的角色格式','Unsupported format'))
            const {role}=portableRole(doc.role)
            review({data,seed:role},raw)
          } catch (e) {fail(e instanceof SyntaxError ? tr('请检查 JSON。','Check JSON.') : e.message)} finally {wait(false)}
        }
        return h(RolePage,{title:source ? tr('导出角色本体','Export base role') : tr('导入角色副本','Import a copy'),close,locked:busy,dirty:!source && !!raw},
          roleNote(tr('仅含本体文字和依赖名称，不含空间绑定、局部配置或账号。分享前核对全文；导入时请审查指令和模型路由。','Only the base text and dependency names travel. Check all content, instructions and model routes.')),
          h('textarea',{className:'dshws-textarea',name:'rolePackage',rows:12,'aria-label':tr('角色 JSON','Role JSON'),value:raw,readOnly:!!source,onChange:e=>setRaw(e.target.value)}),
          roleNotice(error),source ? roleButton(tr('复制已核对的 JSON','Copy reviewed JSON'),async()=>{
            try { await navigator.clipboard.writeText(raw);store.toast(tr('已复制','Copied'));close() } catch {fail(tr('请手动全选复制。','Select and copy the text manually.'))}
          }) : roleButton(tr('检查并编辑副本','Review and edit copy'),load,busy||!raw.trim(),true))
      }
      function RoleResources({ data, draft, change, override = false, role, part = 'all', catalog }) {
        const tr = roleText, cat = catalog || {}
        const [query, setQuery] = React.useState({})
        const [source, selectSource] = React.useState('')
        const [choices, choose] = React.useState({})
        const [message, report] = React.useState('')
        const spaces = (data.spaces || []).filter(s => !s.archived && (!data.spaceId || data.spaceId === s.id))
        const space = spaces.find(s => s.id === source)
        const keys = { requiredGroups: 'groups', skills: 'skills', tools: 'tools', flows: 'flows' }
        const labels = { modelPreference: tr('模型偏好', 'Preferred model'), reasoningEffort: tr('思考偏好', 'Reasoning'), presetId: tr('角色预设', 'Role preset'),
          requiredGroups: tr('工具组与 MCP', 'Tool groups & MCP'), skills: tr('技能', 'Skills'), tools: tr('工具', 'Tools'), flows: tr('流程', 'Flows') }
        const split = value => [...new Set((value || '').split(/[,，\n]/).map(x => x.trim()).filter(Boolean))]
        // Catalog names and grades take precedence; IDs from older hosts and saved drafts stay selectable.
        function options(...sets) {
          const map = new Map()
          for (const rows of sets) for (const item of Array.isArray(rows) ? rows : []) {
            const entry = typeof item === 'string' ? { id: item } : item
            if (entry?.id && entry.id !== '*' && !map.has(entry.id)) map.set(entry.id, entry)
          }
          return [...map.values()]
        }
        const available = key => options(cat[key], data[key], ...spaces.map(s => s[key]))
        const models = available('models'), presets = available('presets')
        const display = row => row.name && row.name !== row.id ? row.name + ' (' + row.id + ')' : row.id
        const button = (text, onClick, disabled = false, attrs) => h('button', { type:'button', className:'dshws-btn dshws-btn-sm', onClick, disabled, ...attrs }, text)
        const note = text => h('div', { className:'dshws-role-note' }, text)
        const field = (title, control) => h('label', { className:'dshws-role-field' }, title, control)
        const check = (name, id, text, checked, toggle, disabled = false, title) => h('label', { key:id, className:'dshws-role-check', title },
          h('input', { name, type:'checkbox', value:id, checked, disabled, onChange:e => toggle(e.target.checked) }), h('span', null, text))
        const matches = (row, name) => (display(row) + ' ' + (row.description || '')).toLowerCase().includes((query[name] || '').trim().toLowerCase())
        const search = (name, title) => field(tr('搜索', 'Search ') + title, h('input', { type:'search', name:name+':search', className:'dshws-input',
          value:query[name] || '', onChange:e => setQuery({ ...query, [name]:e.target.value }) }))
        function select(name, title, rows, value, update, blank) {
          const found = rows.filter(row => row.id === value || matches(row, name))
          const missing = value && !found.some(row => row.id === value)
          return h('div', { className:'dshws-role-field' }, (rows.length > 12 || query[name]) && search(name, title),
            field(title, h('select', { name, value:value || '', className:'dshws-select', onChange:e => update(e.target.value) },
              h('option', { value:'' }, blank || tr('请选择', 'Choose…')),
              missing && h('option', { value }, value + tr('（清单外）', ' (not listed)')),
              found.map(row => h('option', { key:row.id, value:row.id }, display(row))))),
            query[name] && !rows.some(row => matches(row,name)) && note(tr('没有匹配项，请换个关键词。', 'No matches. Try another search.')))
        }
        function manual(name, title, value, update, disabled = false, lines = false) {
          return h('details', {className:'dshws-role-extra'}, h('summary', null, tr('补录清单外的', 'Add unlisted: ') + title),
            field(title, h(lines ? 'textarea' : 'input', { name, className:lines ? 'dshws-textarea' : 'dshws-input', value:value || '',
              disabled, onChange:e => update(e.target.value) })))
        }
        function single(key, rows) {
          const empty = override ? tr('继承本体', 'Inherit') + (role?.[key] ? ': ' + role[key] : '') : tr('跟随空间默认', 'Use workspace default')
          return h('div', { className:'dshws-role-field' }, select(key, labels[key], rows, draft[key], v => change(key,v), empty),
            manual(key+':manual', labels[key], draft[key], v => change(key,v)))
        }
        function start() {
          const defaults = space ? { modelPreference:space.defaultModel, reasoningEffort:space.reasoningEffort, presetId:space.defaultPreset } : cat.defaults || {}
          // Hall editing an override has data.spaceId too; the catalog, not the target, identifies the host.
          const local = cat.source === 'space'
          const origin = local ? tr('本空间', 'This workspace') : cat.source === 'snapshot' ? tr('主界面快照', 'Main app snapshot') :
            cat.source === 'live' ? tr('主界面实时配置', 'Live main app settings') : tr('主界面本地配置（离线）', 'Main app settings (offline)')
          const fields = ['modelPreference','reasoningEffort','presetId']
          const proposed = fields.map(key => [key, choices[key] ?? defaults[key]]).filter(([,v]) => v && v !== '*')
          const replaces = proposed.filter(([key,v]) => draft[key] && draft[key] !== v)
          const bundles = space ? Object.keys(keys).map(key => [key,options(space[keys[key]]).map(row => row.id)]).filter(([,ids]) => ids.length) : []
          const additions = bundles.filter(([key]) => choices[key]).map(([key,ids]) => {
            const old = override && draft[key] === undefined ? role?.[key] || [] : split(draft[key])
            return [key,[...new Set([...old,...ids])]]
          })
          const excessive = additions.filter(([,ids]) => ids.length > 256).map(([key]) => labels[key])
          const apply = () => {
            for (const [key,v] of proposed) if (draft[key] !== v) change(key,v)
            for (const [key,ids] of additions) change(key,ids.join(', '))
            report(tr('已带入草稿，未更改空间分配。','Applied to this draft. Assignments are unchanged.'))
          }
          const busy = !space && !!cat.loading
          return h('div', { className:'dshws-role-stack' },
            h('div', { className:'dshws-role-row' }, h('strong', { role:'status' }, cat.loading ? tr('正在读取配置…','Loading settings…') : tr('配置来源：','Settings source: ') + origin),
              cat.reload && button(tr('刷新清单','Refresh list'), () => { report(''); cat.reload() }, !!cat.loading)),
            !local && (spaces.length > 0 || source) && select('resourceSource',tr('从哪里带入','Copy settings from'),spaces,source,v => { selectSource(v); choose({}); report('') },tr('主界面默认值','Main app defaults')),
            space ? h('div', { className:'dshws-role-grid' }, fields.map(key => {
              const model = choices.modelPreference ?? defaults.modelPreference
              const rows = key === 'modelPreference' ? options(space.models) : key === 'presetId' ? options(space.presets) : options(models.find(m => m.id === model)?.reasoningEfforts)
              return h(React.Fragment, { key }, select('resourceSource:'+key,labels[key],rows,choices[key] ?? defaults[key],v => {
                choose({ ...choices, [key]:v, ...(key === 'modelPreference' ? {reasoningEffort:v === defaults.modelPreference ? defaults.reasoningEffort : ''} : {}) }); report('')
              },tr('不带入','Skip')))
            })) : proposed.length > 0 ? h('div', { className:'dshws-role-grid' }, proposed.map(([key,v]) => h('div',{key},labels[key]+tr('：',': '),h('strong',null,v)))) :
              !busy && note(tr('没有可带入的默认值，可跟随空间默认或自行选择。','No defaults available. Inherit workspace settings or choose your own.')),
            bundles.length > 0 && h('fieldset',null,h('legend',null,tr('同时追加依赖（可选）','Also append requirements (optional)')),
              h('div',{className:'dshws-role-actions'},bundles.map(([key,ids]) => check('resourceSource:include',key,labels[key]+' ('+ids.length+')',!!choices[key],on => { choose({...choices,[key]:on}); report('') })))),
            excessive.length > 0 && h('div',{className:'dshws-role-notice',role:'alert'},excessive.join(', ')+tr('超过 256 项，请取消整组追加，改为逐项选择。',' exceeds 256 entries. Uncheck the group and select individual entries.')),
            replaces.length > 0 && h('div',{className:'dshws-role-notice'},tr('带入将替换以下设置：','Applying will replace: '),replaces.map(([key,v]) => labels[key]+': '+draft[key]+' → '+v).join('; ')),
            h('div',{className:'dshws-role-actions'},button(space || local ? tr('带入空间配置','Apply workspace settings') : tr('带入主界面默认值','Apply main app defaults'), apply,
              busy || excessive.length > 0 || !!source && !space || !proposed.length && !additions.length,space || local ? {'data-use-space':''} : {'data-use-main':''}),message && h('span',{role:'status'},message)))
        }
        function dependencies(key) {
          const inherited = override && draft[key] === undefined
          const selected = new Set(inherited ? role?.[key] || [] : split(draft[key]))
          const rows = available(keys[key]), known = new Set(rows.map(row => row.id))
          const visible = options(rows,[...selected]).filter(row => matches(row,key))
          return h('fieldset', { key, className:'dshws-role-field' }, h('legend',null,h('strong',null,labels[key]),tr('，已选 ',' selected: ')+selected.size),
            override && check(key+':inherit',key,tr('继承本体：','Inherit: ')+labels[key],inherited,on => change(key,on ? undefined : (role?.[key] || []).join(', '))),
            selected.size >= 256 && note(tr('已达 256 项上限。取消一项后再添加。','256 entry limit reached. Remove an entry to add another.')),
            search(key,labels[key]),
            visible.length ? h('div',{className:'dshws-role-options dshws-role-field'},visible.map(row => check(key+':pick',row.id,
              display(row) + (known.has(row.id) ? '' : tr('（清单外）',' (not listed)')),selected.has(row.id),on => {
                const next = new Set(selected)
                if (on) next.add(row.id); else next.delete(row.id)
                change(key,[...next].join(', '))
              },inherited || selected.size >= 256 && !selected.has(row.id),row.description))) : note(query[key] ? tr('没有匹配项，请换个关键词。','No matches. Try another search.') : tr('清单为空，可手动填写。','No entries. Enter IDs manually.')),
            manual(key,labels[key]+tr('（逗号分隔）',' (comma-separated)'),inherited ? [...selected].join(', ') : draft[key],v => change(key,v),inherited))
        }
        function routes() {
          const lines = (draft.routes || '').split('\n').filter(line => line.trim())
          const write = rows => change('routes',rows.join('\n'))
          return h('fieldset',{className:'dshws-role-stack'},h('legend',null,h('strong',null,tr('备用路由','Fallback routes'))),
            note(tr('只按来源模型精确匹配。来源不能重复，目标应与来源不同。','Only exact source models match. Use unique sources and different destinations.')),
            lines.map((line,i) => {
              const pair = line.split(/→|->/).map(x => x.trim())
              return h('div',{key:i,className:'dshws-role-grid dshws-role-route'},pair.length === 2 ? ['from','to'].map((side,j) => h(React.Fragment,{key:side},
                select('routes:'+i+':'+side,(j ? tr('目标模型','Destination') : tr('来源模型','Source'))+' '+(i+1),models,pair[j],v => {
                  const next = pair.slice(); next[j] = v
                  write(lines.map((s,n) => n === i ? next.join(' → ') : s))
                }))) : note(tr('请在下方手动修正：','Correct this below: ')+line),
                button(tr('移除路由 ','Remove route ')+(i+1),() => write(lines.filter((_,n) => n !== i))))
            }),
            h('div',{className:'dshws-role-actions'},button(tr('添加备用路由','Add fallback route'),() => write([...lines,' → ']),lines.length >= 64)),
            manual('routes',tr('模型路由（每行：来源 → 目标）','Model routes (one source → destination per line)'),draft.routes,v => change('routes',v),false,true))
        }
        const current = draft.modelPreference || (override && role?.modelPreference) || cat.defaults?.modelPreference
        const grades = options(models.find(row => row.id === current)?.reasoningEfforts)
        const showStart = part === 'all' || part === 'start'
        return h('div',{className:'dshws-role-resources dshws-role-stack','data-role-resources':part},
          !showStart && cat.loading && h('div',{role:'status'},tr('正在读取配置…','Loading settings…')),
          cat.error && h('div',{className:'dshws-role-notice',role:'alert'},tr('配置读取失败，已保留草稿和上次的清单。','Settings could not be loaded. Your draft and any previous list are preserved.'),
            !showStart && cat.reload && button(tr('刷新清单','Refresh list'),() => cat.reload(),!!cat.loading)),
          showStart && start(),
          (part === 'all' || part === 'models') && h(React.Fragment,null,
            h('div',{className:'dshws-role-grid'},single('modelPreference',models),single('reasoningEffort',grades)),
            draft.reasoningEffort && grades.length > 0 && !grades.some(row => row.id === draft.reasoningEffort) && note(tr('当前模型未列出此档位，已保留原偏好。','This grade is not listed for the current model. Your preference is preserved.')),
            !override && routes()),
          (part === 'all' || part === 'deps') && h(React.Fragment,null,single('presetId',presets),
            note(tr('依赖仅声明工作需要，不会自动安装或扩大权限。','Requirements do not install resources or grant access.')),
            h('div',{className:'dshws-role-grid'},Object.keys(keys).map(dependencies))))
      }
      function RoleEditor({ data, role, seed, close, saved }) {
        var tr = roleText, fields = roleFields(), spaceId = data.spaceId
        var override = !!(spaceId && role)
        var original = override ? role.overrides?.[spaceId] || {} : role || { ...seed,spaceIds: spaceId ? [spaceId] : [] }
        var [draft, setDraft] = React.useState(() => ({ ...original,
          requiredGroups: original.requiredGroups?.join(', '), skills: original.skills?.join(', '),
          tools: original.tools?.join(', '), flows: original.flows?.join(', '),
          routes: roleValue(original, 'routes') }))
        var [dirty, setDirty] = React.useState(false)
        var [saving, setSaving] = React.useState(false)
        var [error, setError] = React.useState('')
        var [reviewed,review] = React.useState(null)
        const catalog = useRoleResources()
        function change(key, value) {
          review(null)
          setDraft(prev => ({ ...prev, [key]: value })); setDirty(true); setError('')
        }
        function field(key, label, opts, multiline) {
          return h('label', { className: 'dshws-role-field' }, label || fields[key],
            h(multiline ? 'textarea' : 'input', { name: key, value: draft[key] ?? '',
              className: multiline ? 'dshws-textarea' : 'dshws-input', onChange: e => change(key, e.target.value), ...opts }))
        }
        async function save() {
          if (saving) return
          var config = {}
          for (var key of ['prompt', 'presetId', 'modelPreference']) {
            var value = (draft[key] || '').trim()
            if (value || !override) config[key] = value
          }
          for (var list of ['requiredGroups', 'skills','tools','flows']) {
            if ((override || list==='tools' || list==='flows') && draft[list] === undefined) continue
            config[list] = Array.from(new Set((draft[list] || '').split(/[,，\n]/).map(x => x.trim()).filter(Boolean)))
          }
          if (override) for (const k of ['avatar','expertise','behavior','method','outputStyle','examples','reasoningEffort','budget','experience','references','presetDraft']) {
            if(draft[k]?.trim())config[k]=draft[k].trim()
          }
          var body = { revision: data.revision }
          if (override) {
            Object.assign(body, { action: 'override', roleId: role.id, spaceId, patch: config })
          } else {
            var name = (draft.name || '').trim()
            if (!name) return setError(tr('请填写角色名称。', 'Enter a role name.'))
            var routes = []
            for (var line of draft.routes.split('\n')) {
              if (!line.trim()) continue
              var pair = line.split(/→|->/).map(v => v.trim())
              if (pair.length !== 2 || !pair[0] || !pair[1]) return setError(tr('路由格式应为「来源 → 目标」：', 'Expected source → destination: ') + line)
              routes.push({ from: pair[0], to: pair[1] })
            }
            body.action = 'save'
            body.role = { ...draft, ...config, name, description: (draft.description || '').trim(), routes, spaceIds: spaceId ? [spaceId] : draft.spaceIds }
            if (seed && !reviewed) {
              setSaving(true)
              const r = await postJson('/roles',{action:'check-import',role:body.role,spaceIds:body.role.spaceIds})
              setSaving(false)
              if (!r.ok) return setError(r.error)
              review(r.data.rows);return
            }
          }
          setSaving(true); setError('')
          var response = await postJson('/roles', body)
          if (!response.ok) { setSaving(false); setError(response.error); return }
          saved(response.data)
        }
        var title = override ? tr('编辑本空间配置', 'Edit workspace overrides') : role ? tr('编辑角色本体', 'Edit base role') : tr('新建角色', 'New role')
        var withdrawn = role && !spaceId ? role.spaceIds.filter(id => !draft.spaceIds.includes(id)) : []
        var ids = !spaceId ? Array.from(new Set(data.spaces.map(s => s.id).concat(role?.spaceIds || []))) : []
        return h(RolePage, { title, close, dirty, locked: saving },
          h('fieldset', { className: 'dshws-role-stack', disabled: saving, onKeyDown: e => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); void save() }
          } },
            override ? h(React.Fragment, null,
              h('details', null, h('summary', null, tr('查看角色本体：', 'View base role: ') + roleName(role)), h(RoleDetails, { role })),
              roleNote(tr('仅修改本空间。附加指令接在本体之后；预设和模型留空即继承。取消列表继承后，留空表示清空。',
                'Only this workspace changes. Instructions are appended. Blank preset and model inherit. Uncheck inheritance to replace a list or leave it empty to clear it.')))
              : h('div',{className:'dshws-role-grid'},field('name', fields.name + ' *', { required: true }), field('description')),
            h('details',null,h('summary',null,tr('职责、方法与资料','Profile, approach and references')),
              h('div',{className:'dshws-role-grid'},['avatar','expertise','behavior','method','outputStyle','examples','budget','experience','references','presetDraft'].map(key=>h(React.Fragment,{key},field(key,null,{},!['avatar','budget'].includes(key)))))),
            field('prompt', override ? tr('附加指令', 'Additional instructions') : fields.prompt,
              { placeholder: tr('说明身份和工作方法，不要填写凭据或聊天记录。', 'Describe the role and approach. Leave out credentials and chat history.') }, true),
            h(RoleResources,{data,draft,change,override,role,catalog}),
            rolePriority(),
            !spaceId && h('fieldset', null, h('legend', null, tr('可见空间', 'Visible in') + ' (' + draft.spaceIds.length + ')'),
              h('div', { className: 'dshws-role-actions' }, ids.map(id => h('label', { key: id, className: 'dshws-role-check' },
                h('input', { type: 'checkbox', value: id, checked: draft.spaceIds.includes(id),
                  onChange: e => change('spaceIds', e.target.checked ? draft.spaceIds.concat(id) : draft.spaceIds.filter(s => s !== id)) }), roleSpaceName(data, id)))),
              !draft.spaceIds.length && roleNote(tr('仅保存在大厅，不对空间开放。', 'Saved in the hall only. No workspace has access.'))),
            withdrawn.length > 0 && roleNotice(tr('将撤下角色并移除这些空间的本地配置：', 'Withdraw role and remove local overrides in: ') + withdrawn.map(id => roleSpaceName(data, id)).join(', ')),
            roleNote((spaceId ? tr('仅写入：', 'Only in: ') + roleSpaceName(data, spaceId) : tr('写入个人角色库', 'Save to personal library')) + tr('。已有对话保留原版本。', '. Existing conversations keep their version.')),
            roleNotice(error),
            seed && roleNote(tr('将另存为新角色，不安装依赖，不改已有角色。大厅只核对声明，运行时可用性请在目标空间验证。','Saves a new role without installing dependencies. Verify live availability in the target workspace.')),
            reviewed && reviewed.map(row=>h('div',{key:row.spaceId},roleSpaceName(data,row.spaceId),row.conflicts.length?roleConflicts(row.conflicts):roleNote(tr('未见声明冲突','No declared conflicts')))),
            h('div', { className: 'dshws-role-row' },
              override ? roleButton(tr('全部恢复继承', 'Inherit all'), () => { setDraft({}); setDirty(true); setError('') }) : h('span'),
              roleButton(saving ? tr('保存中…', 'Saving…') : seed && !reviewed ? tr('核对依赖','Check dependencies') : override ? tr('保存本空间配置', 'Save overrides') : tr('保存角色', 'Save role'), save, saving, true))))
      }

      function RoleLibrary({ local = false, onBack }) {
        var tr = roleText
        var { data, loading, error, refresh } = useRoleCatalog(local)
        const [exchange,setExchange]=React.useState(null)
        const [stars,setStars]=React.useState(()=>{
          try { const ids=JSON.parse(window.localStorage.getItem('dshws:starred') || '[]');return Array.isArray(ids)?ids:[] } catch { return [] }
        })
        function star(id) {
          const next=stars.includes(id)?stars.filter(i=>i!==id):[id,...stars].slice(0,256)
          setStars(next);try {window.localStorage.setItem('dshws:starred',JSON.stringify(next))} catch {}
        }
        var [editor, edit] = React.useState(null)
        var [preview, inspect] = React.useState(null)
        var [query, search] = React.useState(local ? '' : store.state.roleQuery || '')
        var [saving, setSaving] = React.useState(false)
        var [failure, setFailure] = React.useState('')
        const [archive,confirmArchive]=React.useState(null)
        const [pending,setPending]=React.useState([])
        const library = React.useRef(null), scroll = React.useRef(0)
        function leaveFor(page,id='') { goHall(page,{roleEditId:id,roleQuery:query}) }
        const detail = !!(editor || preview || exchange || archive)
        React.useLayoutEffect(()=>{
          if (detail) return
          const root = library.current?.closest('.dshws-root')
          if (!root) return
          root.scrollTop = scroll.current
          return ()=>{scroll.current=root.scrollTop}
        },[detail])
        async function changeRole(action,roleId) {
          setSaving(true);setFailure('')
          const r=await postJson('/roles',{action,roleId,revision:data.revision})
          setSaving(false);confirmArchive(null)
          if(!r.ok) return setFailure(r.error)
          setPending(r.data.pending || [])
          completed(action==='copy'?tr('已复制，未分配空间。','Copied without assignments.'):action==='archive'?tr('已归档','Archived'):tr('已恢复','Restored'))
        }
        function completed(text) {
          edit(null); inspect(null); setExchange(null); setFailure(''); store.toast(text)
          store.set(s => ({ roleRefresh: s.roleRefresh + 1 }))
        }
        async function toggle() {
          setSaving(true); setFailure('')
          var r = await postJson('/roles', { action: 'enable', enabled: !data.enabled, revision: data.revision })
          setSaving(false)
          if (!r.ok) { setFailure(r.error); return }
          completed(data.enabled ? tr('已停用角色增强', 'Roles disabled') : tr('已启用角色增强', 'Roles enabled'))
        }
        var roles = data?.roles.filter(r => [r.name, r.description, r.id].join(' ').toLowerCase().includes(query.trim().replace(/^@/,'').toLowerCase())) || []
        roles.sort((a,b)=>Number(stars.includes(b.id))-Number(stars.includes(a.id)))
        var locked = loading || saving
        // A single page owns the content area; backing out of an override or import returns to its source.
        if (editor) return h(RoleEditor,{...editor, close:()=>edit(null), saved:result=>{
          setPending(result.pending||[]);completed(tr('角色配置已保存','Role settings saved'))
        }})
        if (exchange) return h(RoleExchange,{...exchange,close:()=>setExchange(null),review:(params,raw)=>{
          setExchange({...exchange,initial:raw});edit(params)
        }})
        if (preview) return h(RolePage, { title: tr('预览生效配置', 'Preview settings'), close: () => inspect(null) },
          !local && !!preview.spaceId && h('label', { className: 'dshws-role-field' }, tr('目标空间', 'Workspace'),
            h('select', { className: 'dshws-select', value: preview.spaceId, onChange: e => inspect({ ...preview, spaceId: e.target.value }) },
              preview.role.spaceIds.map(id => h('option', { key: id, value: id }, roleSpaceName(preview.data, id))))),
          h(RolePreview, { key: preview.spaceId, roleId: preview.role.id, spaceId: preview.spaceId }), rolePriority(),
          !local && !!preview.spaceId && roleButton(tr('编辑此空间配置', 'Edit overrides here'), () => {
            edit({ data: { ...preview.data, spaceId: preview.spaceId }, role: preview.role })
          }))
        if (archive) return h(RolePage,{title:tr('归档角色','Archive role'),close:()=>confirmArchive(null),locked:saving},
          h('p',null,roleName(archive),tr(' 将不再供新对话选择。已有对话保留历史和版本。',' will no longer be available for new chats. Existing versions are kept.')),
          roleNotice(error),roleButton(tr('确认归档','Confirm archive'),()=>changeRole('archive',archive.id),locked || !data,true))
        return h('section', { ref:library, className: 'dshws-role-page dshws-next dshws-roles dshws-role-stack' + (local ? ' dshws-panel' : '') },
          h('div', { className: 'dshws-role-row' }, h('div', { className: 'dshws-role-actions' },
            onBack && roleButton(tr('返回大厅', 'Back to Workspace Hall'), onBack), h('h2', null, tr('个人角色库', 'Personal roles'))),
            h('div', { className: 'dshws-role-actions' },
              roleButton(tr('刷新', 'Refresh'), () => { setFailure(''); void refresh() }, locked),
              data && roleButton(tr('导入角色','Import role'),()=>setExchange({data}),locked),
              data && roleButton(tr('新建角色', 'New role'), () => local?edit({ data }):leaveFor('role-create'), locked, true))),
          local && data ? h('div', { className: 'dshws-role-row' }, h('div', { className: 'dshws-role-summary' },
            h('strong', null, roleSpaceName(data, data.spaceId)),
            data.hubMode && roleNote(tr('会话中枢：', 'Session Hub: ') + ({builtin: tr('随空间内置', 'Built in'), external: tr('本空间独立安装', 'Installed in this workspace'), off: tr('未启用', 'Off'), error: tr('加载失败', 'Unavailable')}[data.hubMode] || data.hubMode)),
            roleNote(tr('这里新建的角色仅本空间可见。停用后使用官方体验，保留角色配置和历史。', 'New roles are private to this workspace. Turning roles off keeps settings and history and restores the standard experience.'))),
            roleButton(saving ? tr('处理中…', 'Working…') : data.enabled ? tr('停用角色增强', 'Disable roles') : tr('启用角色增强', 'Enable roles'), toggle, locked))
            : !local && roleNote(tr('在这里编辑共享本体和可见空间。每个空间可以另设本地配置，对话独立选择版本。', 'Edit base roles and their visibility here. Each workspace can override settings; each conversation keeps its own version.')),
          loading && h('div', { role: 'status' }, tr('正在读取角色库…', 'Loading roles…')), roleNotice(error || failure),
          data && pending.length>0 && roleNotice(pending.map(row=>roleSpaceName(data,row.spaceId)+roleText('：', ': ')+row.reason).join(roleText('；', '; '))),
          data && data.roles.length > 0 && h('input', { type: 'search', className: 'dshws-input', value: query, onChange: e => search(e.target.value),
            'aria-label': tr('搜索角色', 'Search roles'), placeholder: tr('按角色名、职责或 ID 搜索', 'Search by name, description or ID') }),
          data && !roles.length && roleNote(data.roles.length ? tr('没有匹配的角色，请更换关键词。', 'No matching roles. Try another search.') : tr('还没有可用的角色。选择「新建角色」开始。', 'No roles yet. Select New role to start.')),
          !!roles.length && h('div', {className:'dshws-next-section'}, roles.map(r => h('div', { className: 'dshws-next-row', key: r.id },
            h('span',{className:'dshws-card-icon','aria-hidden':true},[...(r.avatar||r.name)].slice(0,1).join('')),
            h('div', { className: 'dshws-role-summary' }, h('strong', null, roleName(r)), r.description && h('div', null, r.description),
              roleNote(local ? Object.keys(r.overrides?.[data.spaceId] || {}).length ? tr('有本地配置', 'Local overrides') : tr('继承本体', 'Inherited')
                : r.spaceIds.map(id => roleSpaceName(data, id)).join(', ') || tr('仅大厅', 'Hall only'))),
            h('div', { className: 'dshws-role-actions' },
              roleButton(stars.includes(r.id)?tr('★ 已收藏','★ Starred'):tr('☆ 收藏','☆ Star'),()=>star(r.id)),
              roleButton(tr('预览生效配置', 'Preview settings'), () => inspect({ data, role: r, spaceId: data.spaceId || r.spaceIds[0] || '' }), locked),
              roleButton(local ? tr('编辑本空间配置', 'Edit workspace overrides') : tr('编辑角色本体', 'Edit base role'), () => edit({ role: r, data }), locked),
              !local && roleButton(tr('向导续编','Edit in wizard'),()=>leaveFor('role-create',r.id),locked),
              !local && roleButton(tr('偏好与经验','Preferences & experience'),()=>leaveFor('role-preferences',r.id),locked),
              h('details',null,h('summary',null,tr('更多操作','More actions')),
                h('div',{className:'dshws-role-actions'},
                  !local && roleButton(tr('复制角色','Copy role'),()=>changeRole('copy',r.id),locked),
                  roleButton(tr('导出本体','Export base'),()=>{try {setExchange({data,source:JSON.stringify(portableRole(r),null,2)})}catch(e){setFailure(e.message)}},locked),
                  !local && roleButton(tr('归档角色','Archive role'),()=>confirmArchive(r),locked)),roleNote(r.id)))))),
          !local && !!data?.archivedRoles?.length && h('details',null,h('summary',null,tr('已归档','Archived')+' ('+data.archivedRoles.length+')'),
            data.archivedRoles.map(r=>h('div',{key:r.id,className:'dshws-next-row'},roleName(r),roleButton(tr('恢复角色','Restore role'),()=>changeRole('restore',r.id),locked)))))
      }

      // ── 组件 5：工作空间大厅主面板（Fluent 2 桌面级控制台） ──────────────────
      // Desktop commands accept IDs, never a renderer-provided URL or executable.
      // Electron wraps rejections in transport text. Keep only known phase IDs;
      // the hall's language can differ from the desktop process locale.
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
          SPACE_BUSY:tr('旧空间可能仍在运行，请先核对状态。','The old workspace may still be running. Check its status first.'),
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
      function LaunchBar({side=false,popup=false}) {
        const st=useWsStore(), tr=roleText, shell=window.dshHallShell
        const [main,setMain]=React.useState(null), [rows,setRows]=React.useState(null)
        const [busy,setBusy]=React.useState(''), [failure,fail]=React.useState('')
        const [confirm,ask]=React.useState('')
        const owner=st.spaceInfo?.spaceId || st.hallOwner
        React.useEffect(()=>{
          if (!shell) return
          let seq=0
          function sync() {
            const n=++seq
            Promise.resolve().then(()=>shell.main('status')).then(r=>{
              if (n===seq) setMain(r)
            }).catch(e=>{if(n===seq)setMain({error:e?.message || true})})
            if (popup) Promise.resolve().then(()=>shell.list()).then(s=>{
              if(n===seq && Array.isArray(s)) setRows(s)
            }).catch(e=>{if(n===seq)fail(shellError(e))})
          }
          sync()
          const off=shell.onChange?.(sync)
          window.addEventListener?.('focus',sync)
          return ()=>{seq++;off?.();window.removeEventListener?.('focus',sync)}
        },[shell,popup])
        async function command(action) {
          if (busy) return
          ask('');fail('');setBusy(action)
          const r=await shellAction(s=>s.main(action))
          setBusy('')
          if (r?.ok===false) return fail(r.error)
          setMain(r);store.set({switcherOpen:false})
        }
        const state=main?.state
        const status=state==='running'?t('running'):state==='stopped'?tr('已停止','Stopped'):state==='starting'?tr('启动中…','Starting…'):state==='stopping'?tr('退出中…','Stopping…'):tr('状态未知','Unknown')
        const spaces=(rows || st.spaces).filter(s=>!s.archived)
        return h(React.Fragment,null,
          h('nav',{className:'dshws-launch'+(side?' dshws-launch-side':''),'aria-label':tr('切换工作空间','Switch workspace')},
            shell && h('button',{type:'button','data-main':'true',disabled:!!busy,onClick:()=>shell.kind==='main'?activateTab('main'):command('start')},
              h('span',null,t('mainView')),h('small',null,busy?tr('处理中…','Working…'):status)),
            spaces.map(sp=>{
              const runtime=sp.state || sp.runtime?.state || 'stopped'
              return h('button',{type:'button',key:sp.id,'data-active':sp.id===owner,disabled:!!busy,onClick:async()=>{
                if (sp.dirHealth?.ok===false && !popup) return store.set({hallSubView:'details',selectedDetailId:sp.id})
                fail('');setBusy(sp.id)
                const r=await openSpaceTab(sp.id);setBusy('');if (r?.error) fail(r.error)
              }},h('span',null,sp.name),h('small',null,sp.id===owner?tr('返回当前空间','Back to workspace'):busy===sp.id?tr('打开中…','Opening…'):sp.dirHealth?.ok===false?t('dirMissing'):t(runtime)))
            })),
          (failure || main?.error || main?.ok===false) && h('div',{role:'alert',className:'dshws-role-notice'},failure || shellError(main),
            roleButton(t('refresh'),()=>command('status'),!!busy)),
          shell && !side && state==='running' && h('div',{className:'dshws-role-actions',style:{marginBlock:8}},
            confirm ? h(React.Fragment,null,roleNote(tr('主端会立即退出，进行中的主端任务和借用连接可能中断。空间保持运行。','The main app will quit immediately. Its running tasks and shared connections may be interrupted. Workspaces will keep running.')),
              roleButton(tr('取消','Cancel'),()=>ask('')),roleButton(confirm==='stop'?tr('确认退出主界面','Confirm stop'):tr('确认重启主界面','Confirm restart'),()=>command(confirm),!!busy)) :
              h(React.Fragment,null,roleButton(tr('只退出主界面','Stop main app only'),()=>ask('stop'),!!busy),roleButton(tr('重启主界面','Restart main app'),()=>ask('restart'),!!busy))))
      }
      const roleRoutes=['create','manage','assign','teams']
      function goHall(page,extra={}) {
        store.set({hallSubView:page,roleEditId:'',...(!page.startsWith('role-')?{roleQuery:''}:{}),...(!['team','teams'].includes(page)?{teamTemplate:null}:{}),...extra})
        if (page==='home'||page==='details'||page==='events') void refreshMainData()
      }
      function HallPanel({page}) {
        const st=useWsStore(), tr=roleText
        const moduleName=page.startsWith('role-')?'roles':page
        const resourceCatalog=useRoleResources(moduleName==='roles')
        const [entry,loaded]=React.useState(null), [attempt,retry]=React.useReducer(n=>n+1,0)
        const api=React.useCallback(async args=>{
          const route=moduleName==='roles'?'/roles':'/hall/'+moduleName
          const r=moduleName==='settings' && args===undefined ? await requestJson(route,{cache:'no-store'}) : await postJson(route,args)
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
          (moduleName!=='roles'||!entry?.Panel) && h('div',{className:'dshws-next-actions'},roleButton(tr('返回大厅','Back to Workspace Hall'),()=>goHall('home'))),
          !entry?h('div',{role:'status'},tr('正在加载…','Loading…')):entry.error?h('div',{role:'alert',className:'dshws-next-error'},entry.error,roleButton(tr('重试','Retry'),()=>{loaded(null);retry()})):
          h(PanelBoundary,{panelKey:page},h(entry.Panel,{React,h,api,lang:st.lang,notify,navigate:goHall,spaceId:'',page:page.slice(5),
            editId:st.roleEditId,catalog:st.catalog,RoleEditor,RolePreview,resourceCatalog,RoleResources,portableRole,GearIcon})))
      }
      function studioEnabled(info) {
        return info?.record?.experienceMode === 'studio' && !info.safeMode && info.studio?.active === true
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
        const disabled = local ? (info?.studio?.disabled || []) : []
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
      function WorkspaceHallMain() {
        var st = useWsStore()
        const tr=roleText, page=st.hallSubView
        const homeScroll=React.useRef(0), lastPage=React.useRef(page), root=React.useRef(null)
        const attrs={className:'dshws-root',ref:root,tabIndex:-1,onScroll:e=>{if(page==='home')homeScroll.current=e.currentTarget.scrollTop}}
        React.useLayoutEffect(()=>{
          const content=root.current
          if (!content)return
          if(lastPage.current!==page){
            content.scrollTop=page==='home'?homeScroll.current:0
            content.focus({preventScroll:true})
          }
          lastPage.current=page
        },[page])
        React.useEffect(function () {
          void refreshMainData()
          const shell=window.dshHallShell
          if (!shell) return
          const refresh=()=>void refreshSpaces(false)
          window.addEventListener?.('focus',refresh)
          const off=shell.onChange?.(refresh)
          return ()=>{window.removeEventListener?.('focus',refresh);off?.()}
        }, [])

        function doImportTemplate() {
          void store.prompt({
            owner: 'hall',
            title: roleText('导入工作空间模板 JSON', 'Import workspace template JSON'),
            description: roleText('粘贴从其他空间导出的脱敏模板 JSON，导入后即可在创建工作空间时选用。', 'Paste the sanitized template JSON exported from another workspace. You can use the template when creating a workspace.'),
            placeholder: '{"schema":"dsh-workspaces/template@v2", ...}',
            multiline: true,
            confirmText: roleText('导入模板', 'Import template'),
          }).then(function (raw) {
            if (!raw || !raw.trim()) return
            var parsed
            try { parsed = JSON.parse(raw) } catch (_e) { store.toast(roleText('JSON 格式无效', 'Invalid JSON'), 'error'); return }
            void postJson('/spaces/import-template', {
              template: parsed,
              createOpts: null,
            }).then(function (r) {
              store.toast(r.ok ? roleText('模板已导入并保存', 'Template imported and saved') : (r.error || roleText('导入失败', 'Import failed')), r.ok ? 'info' : 'error')
              void refreshMainData()
            })
          })
        }

        if (['teams','subscriptions','portable'].includes(page)) {
          return h('div', attrs, h('div', { className: 'dshws-hall' },
            h(StudioContent, {key:page,section:page,spaceId:page==='teams'?'':st.selectedDetailId,onBack:()=>goHall(page==='teams'?'team':'details')})))
        }
        if (['role-manage','roles','studio'].includes(page)) {
          return h('div',attrs,h('div',{className:'dshws-hall'},h(RoleLibrary,{onBack:()=>goHall('home')})))
        }
        if (['doctor','updates','settings','role-create','role-assign','role-teams','role-preferences'].includes(page)) {
          return h('div',attrs,h('div',{className:'dshws-hall'},h(HallPanel,{key:page,page})))
        }
        const views={create:CreateWorkspaceView,'create-template':CreateWorkspaceView,select:SelectWorkspaceView,details:DetailsWorkspaceView,events:EventsCenterView,team:TeamBoardView}
        if (Object.hasOwn(views,page)) {
          return h('div',attrs,h(views[page],{key:page,templateMode:page==='create-template',onBack:()=>goHall('home')}),h(PromptModal,{owner:'hall'}))
        }

        var activeSpaces = st.spaces.filter(function (s) { return !s.archived })
        var runningCount = activeSpaces.filter(function (s) { return s.runtime && (s.runtime.state === 'running' || s.runtime.state === 'keepalive') }).length
        var tplCount = (st.catalog && st.catalog.templates && st.catalog.templates.length) || 0
        var evtCount = (st.events && st.events.length) || 0

        return h('div', attrs,
          h(PromptModal, { owner: 'hall' }),
          h('div', { className: 'dshws-hall' },
            h('div', { className: 'dshws-topbar' },
              h('div', { className: 'dshws-stat-strip' },
                h('span', { className: 'dshws-badge' }, window.__DSH_INDEPENDENT_HALL__ ? tr('独立大厅','Standalone Workspace Hall') : hasNativeTabsBridge() || window.dshHallShell ? t('viewModeNative') : t('viewModeWebview')),
                h('span', { className: 'dshws-badge' }, roleText('运行中 ', 'Running: ') + runningCount + roleText(' / 共 ', ' / ') + activeSpaces.length),
                h('span', { className: 'dshws-badge' }, roleText('模板 ', 'Templates: ') + tplCount)
              ),
              h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm',
                  onClick: function () { goHall('updates') },
                }, tr('检查更新','Check for updates')),
                h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: doImportTemplate }, t('importTpl')),
                languageButton(st.lang)
              )
            ),

            h('div', { className: 'dshws-hero' },
              h('div', { className: 'dshws-whale' }, h(WhaleLogoSvg)),
              h('div', { style: { minWidth: 0, flex: 1 } },
                h('h1', { className: 'dshws-hero-title' }, t('workspaces')),
                h('p', { className: 'dshws-hero-sub' }, roleText('每个工作空间都是近似独立的 DeepSeek Harness：既可复用主界面插件与共享池，也支持独立安装独占插件、直连未启用 MCP、分层凭据与长期常驻。', 'Each workspace runs like a separate instance of DeepSeek Harness. Reuse plugins and the MCP pool from the main app, or install workspace-only plugins, connect directly to disabled MCP servers, layer credentials and keep the workspace running.'))
              )
            ),

            !!window.dshHallShell && h(LaunchBar),

            h('div', { className: 'dshws-cards' },
              h('button', { type: 'button', className: 'dshws-card', onClick: function () { store.set({ hallSubView: 'create' }) } },
                h('div', { className: 'dshws-card-icon' }, '＋'),
                h('div', { className: 'dshws-card-body' },
                  h('div', { className: 'dshws-card-title' }, t('cardCreate')),
                  h('div', { className: 'dshws-card-desc' }, t('cardCreateDesc'))
                )
              ),
              h('button', { type: 'button', className: 'dshws-card', onClick: function () { store.set({ hallSubView: 'select' }) } },
                h('div', { className: 'dshws-card-icon' }, '⚡'),
                h('div', { className: 'dshws-card-body' },
                  h('div', { className: 'dshws-card-title' },
                    t('cardSelect'),
                    h('span', { className: 'dshws-badge' }, activeSpaces.length + roleText(' 个', ''))
                  ),
                  h('div', { className: 'dshws-card-desc' }, t('cardSelectDesc'))
                )
              ),
              h('button', { type: 'button', className: 'dshws-card', onClick: function () { store.set({ hallSubView: 'details' }) } },
                h('div', { className: 'dshws-card-icon' }, '☰'),
                h('div', { className: 'dshws-card-body' },
                  h('div', { className: 'dshws-card-title' }, t('cardDetails')),
                  h('div', { className: 'dshws-card-desc' }, t('cardDetailsDesc'))
                )
              ),
              h('button', { type: 'button', className: 'dshws-card', onClick: function () { store.set({ hallSubView: 'create-template' }) } },
                h('div', { className: 'dshws-card-icon' }, '◫'),
                h('div', { className: 'dshws-card-body' },
                  h('div', { className: 'dshws-card-title' },
                    roleText('创建工作空间模板', 'Create Workspace Template'),
                    h('span', { className: 'dshws-badge' }, tplCount + roleText(' 个', ''))
                  ),
                  h('div', { className: 'dshws-card-desc' }, roleText('直接走一遍完整配置向导并保存为通用模板，无需先建空间；新建空间第一步即可整套套用并微调。', 'Save the full setup wizard as a reusable template without creating a workspace. Apply it in the first step of workspace creation, then adjust the settings.'))
                )
              ),
              h('button', {
                type: 'button',
                className: 'dshws-card',
                onClick: function () { store.set({ hallSubView: 'events' }) },
              },
                h('div', { className: 'dshws-card-icon' }, '✓'),
                h('div', { className: 'dshws-card-body' },
                  h('div', { className: 'dshws-card-title' },
                    roleText('变更审批与历史中心', 'Approvals & History'),
                    evtCount > 0
                      ? h('span', { className: 'dshws-badge dshws-badge-warn' }, evtCount + roleText(' 条待处理', ' pending'))
                      : h('span', { className: 'dshws-badge' }, roleText('0 待处理', '0 pending')),
                    h('span', { className: 'dshws-badge' }, roleText('历史 ', 'History: ') + ((st.eventHistory && st.eventHistory.length) || 0) + roleText(' 条', ''))
                  ),
                  h('div', { className: 'dshws-card-desc',style:{overflowWrap:'anywhere'} }, evtCount ? feedback(st.events[0].title) : roleText('审批跨空间变更，查看已处理的插件、MCP、常驻和目录事件。', 'Approve cross-workspace changes and review past plugin, MCP, keep-alive and directory events.'))
                )
              ),
              h('button', {
                type: 'button',
                className: 'dshws-card',
                onClick: function () { store.set({ hallSubView: 'doctor' }) },
              },
                h('div', { className: 'dshws-card-icon' }, '✚'),
                h('div', { className: 'dshws-card-body' },
                  h('div', { className: 'dshws-card-title' },
                    roleText('空间体检医生', 'Workspace Diagnostics'),
                    (st.doctorReports && st.doctorReports[0])
                      ? h('span', {
                          className: 'dshws-badge ' + (st.doctorReports[0].overallHealth === 'unhealthy' ? 'dshws-badge-danger' : (st.doctorReports[0].overallHealth === 'warning' ? 'dshws-badge-warn' : 'dshws-tag-main')),
                        }, st.doctorReports[0].overallHealth === 'unhealthy' ? roleText('上次有异常', 'Last check: issues found') : (st.doctorReports[0].overallHealth === 'warning' ? roleText('上次有警告', 'Last check: warnings') : roleText('查看检查范围', 'View check coverage')))
                      : null,
                    h('span', { className: 'dshws-badge' }, roleText('报告 ', 'Reports: ') + ((st.doctorReports && st.doctorReports.length) || 0) + roleText(' 份', ''))
                  ),
                  h('div', { className: 'dshws-card-desc' }, roleText('查看异常事实与未检测项，按故障编号追踪原始证据，复制或导出脱敏报告。', 'Review issues and skipped checks, trace evidence by fault ID, and copy or export sanitized reports.'))
                )
              ),
              h('button', {
                type: 'button',
                className: 'dshws-card',
                onClick: function () { store.set({ hallSubView: 'team' }) },
              },
                h('div', { className: 'dshws-card-icon' }, '❖'),
                h('div', { className: 'dshws-card-body' },
                  h('div', { className: 'dshws-card-title' },
                    tr('跨空间团队看板','Cross-workspace team board'),
                    h('span', { className: 'dshws-badge dshws-badge-isolated' }, tr('协作与策略','Team policies'))
                  ),
                  h('div', { className: 'dshws-card-desc' }, tr('查看活跃委托、分工与评审和共享任务，配置团队路由、选模与授权策略。','Review delegations and shared tasks. Set team routing, model and permission policies.'))
                )
              ),
              h('button',{type:'button',className:'dshws-card','data-hall-settings':true,onClick:()=>goHall('settings')},
                h('span',{className:'dshws-card-icon','aria-hidden':true},h(GearIcon,{size:22})),
                h('span',{className:'dshws-card-body'},
                  h('span',{className:'dshws-card-title'},tr('工作空间总设置','Workspace plugin settings')),
                  h('span',{className:'dshws-card-desc'},tr('选择启动时先打开主界面还是独立大厅，检查桌面补丁状态。','Choose whether to open the main app or Workspace Hall first, and check the desktop patch.')))
              )
            ),
            h('h2',{style:{fontSize:17,margin:'28px 0 4px'}},tr('角色创建与管理','Create and manage roles')),
            roleNote(tr('简洁模式暂停角色。允许选择角色后，可按空间分配和设定默认角色。','Classic mode pauses roles. Switch to Studio to assign roles to workspaces and set defaults.')),
            h('div',{className:'dshws-cards'},[
              [tr('创建向导','Create a role'),tr('填名称即可创建，也可带入现有配置、选择模板或继续编辑草稿。','Start with a name, use existing settings, choose a template or resume a draft.'),'M12 5v14M5 12h14'],
              [tr('管理角色','Manage roles'),tr('查找、收藏、编辑、复制和归档角色，查看不同空间的生效配置。','Search, star, edit, copy and archive roles. Review effective settings.'),'M15 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0M5 20v-2a7 5 0 0 1 14 0v2'],
              [tr('空间分配与配置','Assign to workspaces'),tr('一次选择多个空间，单独设置本地指令与依赖，核对待处理项。','Choose multiple workspaces, configure local instructions and dependencies, and review pending items.'),'M4 4h16v5H4zM4 15h6v5H4zM14 15h6v5h-6zM12 9v3M7 15v-3h10v3'],
              [tr('默认角色与团队','Defaults & teams'),tr('安排空间角色顺序、新对话默认角色，以及跨空间团队的分工和交接。','Order workspace roles, set defaults for new chats, and assign team duties and handoffs across workspaces.'),'M13 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0M3 20v-2a7 5 0 0 1 14 0v2M17 4a3 3 0 0 1 0 6M18 13q4 1 4 6']
            ].map(([title,desc,path],i)=>h('button',{type:'button',key:roleRoutes[i],className:'dshws-card','data-hall-role':roleRoutes[i],onClick:()=>goHall('role-'+roleRoutes[i])},
              h('span',{className:'dshws-card-icon'},h('svg',{width:22,height:22,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.8,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},h('path',{d:path}))),
              h('span',{className:'dshws-card-body'},h('span',{className:'dshws-card-title'},title),h('span',{className:'dshws-card-desc'},desc)))))
          )
        )
      }

      // ── 组件 6：社区级两层可编辑上下文管理面板（借鉴 dsh-int-context-viewer：彩色预算条 + 无卡滚轮 + 内联编辑零 prompt） ──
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

        var revision = React.useRef(0)
        var pendingSave = React.useRef(false)
        var missingSession = tab === 'session' && !sid.trim()
        function loadPreview(targetSid) {
          var seq = ++revision.current
          var q = targetSid ? ('?sessionId=' + encodeURIComponent(targetSid)) : ''
          return requestJson('/context/preview' + q).then(function (r) {
            if (revision.current !== seq) return
            if (r.ok && r.data) {
              setPreview(r.data)
              setSpacePrompt((r.data.spaceContext && r.data.spaceContext.spacePrompt) || '')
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
          if (missingSession || !preview || pendingSave.current) return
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
          if (!preview || missingSession) return
          var context = tab === 'session' ? preview.sessionContext : preview.spaceContext
          var overrides = Object.assign({}, context && context.sourceOverrides)
          if (nextOv === null) delete overrides[sourceId]
          else overrides[sourceId] = nextOv
          void saveContext({ sourceOverrides: overrides })
        }

        function addCustomBlock() {
          if (!newText.trim() || !preview || missingSession) return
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
          if (!preview || missingSession || layer !== tab) return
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
          if (missingSession || !preview) return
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
          var isEditing = editingId === blk.sourceId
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
                h('span', { className: 'dshws-badge', style: { fontSize: 11 } }, '~' + blk.estimatedTokens + ' tok'),
                blk.overridden && h('span', { className: 'dshws-badge', style: { fontSize: 11, borderColor: '#3b82f6', color: '#60a5fa' } }, blk.overriddenBy === 'session' ? roleText('本对话已覆写', 'Session override') : roleText('空间已覆写', 'Workspace override')),
                !blk.enabled && h('span', { className: 'dshws-badge', style: { fontSize: 11, borderColor: '#ef4444', color: '#ef4444' } }, roleText('已禁用', 'Disabled'))
              ),
              h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm',
                  onClick: function () { saveOverride(blk.sourceId, { disabled: blk.enabled, overrideText: blk.overridden ? blk.effectiveText : null }) },
                }, blk.enabled ? roleText('禁用', 'Disable') : roleText('启用', 'Enable')),
                !isEditing && h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm',
                  onClick: function () {
                    setEditingId(blk.sourceId)
                    setEditingText(blk.effectiveText || blk.originalText || '')
                  },
                }, roleText('编辑/覆写', 'Edit / override')),
                blk.overridden && h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm',
                  onClick: function () { saveOverride(blk.sourceId, null) },
                }, roleText('恢复原文', 'Restore original')),
                isCustom && blk.layer === tab && h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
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

        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
          // 顶部操作条：层级切换 + 对话选择 + 新增 + 刷新 + 撤销
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 } },
            h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm ' + (tab === 'space' ? 'dshws-btn-primary' : ''), onClick: function () { setTab('space') } }, roleText('空间必注层（全对话）', 'Workspace (all sessions)')),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm ' + (tab === 'session' ? 'dshws-btn-primary' : ''), onClick: function () { setTab('session') } }, roleText('单对话层（仅本对话）', 'Session (this session only)')),
              tab === 'session' && preview && preview.knownSessions && preview.knownSessions.length > 0 && h('select', {
                className: 'dshws-select',
                style: { width: 230, height: 28, padding: '2px 8px', fontSize: 12 },
                value: sid,
                onChange: function (e) { setSid(e.target.value) },
              },
                h('option', { value: '' }, roleText('-- 选择对话 --', '-- Select a session --')),
                preview.knownSessions.map(function (s) { return h('option', { key: s, value: s }, s) })
              )
            ),
            h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
              h('button', { type: 'button', disabled: missingSession || !preview, className: 'dshws-btn dshws-btn-sm dshws-btn-primary', onClick: function () { setAddingCustom(!addingCustom) } }, roleText('＋ 新增注入块', '＋ Add context block')),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { void loadPreview(tab === 'session' ? sid : '') } }, roleText('刷新', 'Refresh')),
              h('button', { type: 'button', disabled: missingSession || !preview, className: 'dshws-btn dshws-btn-sm dshws-btn-danger', onClick: resetLayerOverrides }, roleText('撤销本层覆写', 'Reset this layer'))
            )
          ),

          missingSession && h('p', { role: 'status' }, roleText('请先选择对话，或从目标对话的上下文按钮进入。', 'Select a session first or open Context from the session you want to edit.')),
          // 顶部彩色分段预算进度条（一眼看出谁最占上下文 Token）
          preview && h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 14px' } },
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
          addingCustom && h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 8, borderColor: '#3b82f6' } },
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
                  h('strong', { style: { fontSize: 13 } }, cat.title + roleText('（', ' (') + cat.items.length + roleText(' 项 · ~', cat.items.length === 1 ? ' item · ~' : ' items · ~') + catTokens + roleText(' tok）', ' tok)')),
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
          })
        )
      }

      // ── 组件 7：空间侧栏「设置」面板（全名单复选框化，零手敲！） ────────
      function SpaceSettingsPanel() {
        var st = useWsStore()
        var _sec = React.useState('context')
        var sec = _sec[0], setSec = _sec[1]
        var _tri = React.useState(null)
        var tri = _tri[0], setTri = _tri[1]
        var _spaceProviders = React.useState([])
        var spaceProviders = _spaceProviders[0], setSpaceProviders = _spaceProviders[1]
        var _provForm = React.useState(null) // null | { isNew, id, displayName, api, baseURL, apiKey, showKey, modelsText, modelMetaById }
        var provForm = _provForm[0], setProvForm = _provForm[1]
        var _provBusy = React.useState(false)
        var provBusy = _provBusy[0], setProvBusy = _provBusy[1]
        var _discoverState = React.useState({ loading: false, open: false, candidates: [], selectedIds: [], query: '', error: '' })
        var discoverState = _discoverState[0], setDiscoverState = _discoverState[1]
        var _mainCat = React.useState({ plugins: [], models: [], skills: [], localTools: [], bridgeManagedPlugins: [], mcp: { servers: [], tools: [] } })
        var mainCat = _mainCat[0], setMainCat = _mainCat[1]
        var _modelsCfg = React.useState({ allowed: [], defaultModel: null, allowSubagentOtherModels: false, subagentAllowedModels: [] })
        var modelsCfg = _modelsCfg[0], setModelsCfg = _modelsCfg[1]
        var _selPlugins = React.useState([])
        var selPlugins = _selPlugins[0], setSelPlugins = _selPlugins[1]
        var _selSharedData = React.useState([])
        var selSharedData = _selSharedData[0], setSelSharedData = _selSharedData[1]
        var _selSkills = React.useState([])
        var selSkills = _selSkills[0], setSelSkills = _selSkills[1]
        var _selLocalTools = React.useState([])
        var selLocalTools = _selLocalTools[0], setSelLocalTools = _selLocalTools[1]
        var _guideSkill = React.useState({ markdown: '', extra: '' })
        var guideSkill = _guideSkill[0], setGuideSkill = _guideSkill[1]
        var _guideExtraDraft = React.useState('')
        var guideExtraDraft = _guideExtraDraft[0], setGuideExtraDraft = _guideExtraDraft[1]
        var _showGuideFull = React.useState(false)
        var showGuideFull = _showGuideFull[0], setShowGuideFull = _showGuideFull[1]
        var _envRows = React.useState([]) // [{ key, value }]
        var envRows = _envRows[0], setEnvRows = _envRows[1]
        var _editExtraDirs = React.useState([])
        var editExtraDirs = _editExtraDirs[0], setEditExtraDirs = _editExtraDirs[1]
        var _spIsoMode = React.useState('normal')
        var spIsoMode = _spIsoMode[0], setSpIsoMode = _spIsoMode[1]
        var _spIsoOpts = React.useState(function () { return Object.assign({}, DEFAULT_ISO_OPTS) })
        var spIsoOpts = _spIsoOpts[0], setSpIsoOpts = _spIsoOpts[1]
        var _spIsoBusy = React.useState(false)
        var spIsoBusy = _spIsoBusy[0], setSpIsoBusy = _spIsoBusy[1]
        var _spSyncPlugModal = React.useState(false)
        var spSyncPlugModal = _spSyncPlugModal[0], setSpSyncPlugModal = _spSyncPlugModal[1]
        var _spApplyTplModal = React.useState(false)
        var spApplyTplModal = _spApplyTplModal[0], setSpApplyTplModal = _spApplyTplModal[1]

        function loadSpaceProviders() {
          return requestJson('/space-providers').then(function (r) {
            if (r.ok && r.data && Array.isArray(r.data.providers)) setSpaceProviders(r.data.providers)
          })
        }

        React.useEffect(function () {
          void refreshSpaceInfo()
          void requestJson('/tools/tristate').then(function (r) { if (r.ok) setTri(r.data) })
          void loadSpaceProviders()
          void requestJson('/main-catalog').then(function (r) { if (r.ok && r.data) setMainCat(r.data) })
          void requestJson('/guide-skill').then(function (r) {
            if (r.ok && r.data) {
              setGuideSkill({ markdown: r.data.markdown || '', extra: r.data.extra || '' })
              setGuideExtraDraft(r.data.extra || '')
            }
          })
        }, [])

        var lastRecord = React.useRef(null)
        React.useEffect(function () {
          var rec = st.spaceInfo && st.spaceInfo.record
          if (!rec) return
          // A save in one section must not clear drafts in unrelated sections.
          var prev = lastRecord.current
          lastRecord.current = rec
          function changed(key) { return !prev || JSON.stringify(prev[key]) !== JSON.stringify(rec[key]) }
          var m = rec.models || {}
          if (changed('models')) setModelsCfg({
            allowed: Array.isArray(m.allowed) ? m.allowed.slice() : [],
            defaultModel: m.defaultModel || null,
            allowSubagentOtherModels: Boolean(m.allowSubagentOtherModels),
            subagentAllowedModels: Array.isArray(m.subagentAllowedModels) ? m.subagentAllowedModels.slice() : [],
          })
          if (changed('plugins')) setSelPlugins(Array.isArray(rec.plugins) ? rec.plugins.slice() : [])
          if (changed('sharedPluginData')) setSelSharedData(Array.isArray(rec.sharedPluginData) ? rec.sharedPluginData.slice() : [])
          if (changed('allowedSkills')) setSelSkills(Array.isArray(rec.allowedSkills) ? rec.allowedSkills.slice() : [])
          if (changed('allowedLocalTools')) setSelLocalTools(Array.isArray(rec.allowedLocalTools) ? rec.allowedLocalTools.slice() : [])
          if (changed('extraDirs')) setEditExtraDirs(Array.isArray(rec.extraDirs) ? rec.extraDirs.slice() : [])
          if (changed('isolationMode')) setSpIsoMode(rec.isolationMode === 'isolated' ? 'isolated' : 'normal')
          if (changed('isolationOptions')) setSpIsoOpts(normalizeClientIsoOpts(rec.isolationOptions))
          if (!changed('env')) return
          var rows = []
          for (var k in (rec.env || {})) {
            if (Object.prototype.hasOwnProperty.call(rec.env, k)) rows.push({ key: k, value: String(rec.env[k]) })
          }
          setEnvRows(rows)
        }, [st.spaceInfo])

        function savePatch(patch) {
          if (!lastRecord.current) return store.toast(roleText('请等待空间配置加载完成', 'Wait for the workspace settings to load.'), 'error')
          void postJson('/space-settings', { patch: patch }).then(function (r) {
            if (!r.ok) { store.toast(r.error, 'error'); return }
            if (r.data.needsReload) {
              store.set({ needsReload: true })
            } else {
              store.toast(t('saved'))
            }
            void refreshSpaceInfo()
            void requestJson('/tools/tristate').then(function (tr) { if (tr.ok) setTri(tr.data) })
          })
        }

        function toggleL2Group(groupId, currentAllowed) {
          var rec = st.spaceInfo && st.spaceInfo.record
          var arr = (rec && rec.allowedGroups) ? rec.allowedGroups.slice() : []
          if (currentAllowed) arr = arr.filter(function (g) { return g !== groupId })
          else if (arr.indexOf(groupId) < 0) arr.push(groupId)
          savePatch({ allowedGroups: arr })
        }

        var sections = [
          { id: 'context', label: roleText('上下文管理', 'Context') },
          ...(studioEnabled(st.spaceInfo) ? [{id:'studio',label:roleText('首页与增强','Home & tools')},{ id: 'roles', label: roleText('个人角色库', 'Personal roles') }] : []),
          { id: 'tools', label: roleText('工具与 MCP 白名单', 'Tool & MCP allowlist') },
          { id: 'models', label: roleText('模型与提供商管理', 'Models & providers') },
          { id: 'plugins', label: roleText('插件白名单', 'Plugin allowlist') },
          { id: 'skills', label: roleText('Skills 白名单', 'Skill allowlist') },
          { id: 'dirs', label: roleText('目录与环境变量', 'Folders & environment') },
          { id: 'about', label: roleText('空间详情与状态', 'Details & status') },
        ]

        // 合并主界面插件列表 + 当前空间已有插件，避免已选插件丢失可见性
        var allPluginItems = []
        var seenPkg = {}
        ;(mainCat.plugins || []).concat(selPlugins).forEach(function (pkg) {
          if (!pkg || seenPkg[pkg]) return
          seenPkg[pkg] = true
          allPluginItems.push({ id: pkg, label: pkg, tag: (mainCat.plugins || []).indexOf(pkg) === -1 ? roleText('主界面未装', 'Not installed in the main app') : '' })
        })

        var allSkillItems = []
        var seenSk = {}
        ;(mainCat.skills || []).forEach(function (sk) {
          var n = typeof sk === 'string' ? sk : sk.name
          if (!n || seenSk[n]) return
          seenSk[n] = true
          allSkillItems.push({ id: n, label: n, desc: sk.description || '', tag: sk.source || '' })
        })
        selSkills.forEach(function (n) {
          if (!n || seenSk[n]) return
          seenSk[n] = true
          allSkillItems.push({ id: n, label: n })
        })

        var curRecNow = (st.spaceInfo && st.spaceInfo.record) || null
        var isIsolatedSpace = Boolean(curRecNow && curRecNow.isolationMode === 'isolated')

        return h('div', { className: 'dshws-root' },
          h('div', { className: 'dshws-settings-grid' },
            h('div', { className:'dshws-settings-nav' },
              h('div', { style: { fontWeight: 700, fontSize: 15, padding: '4px 10px 6px', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                h('span', null, (st.spaceInfo && st.spaceInfo.spaceName) || t('spaceSettings')),
                renderIsolationBadge(isIsolatedSpace ? 'isolated' : 'normal', true), languageButton(st.lang)
              ),
              sections.map(function (s) {
                return h('button', {
                  key: s.id,
                  type: 'button',
                  className: 'dshws-nav-item',
                  'data-active': sec === s.id ? 'true' : 'false',
                  onClick: function () { setSec(s.id) },
                }, s.label)
              })
            ),

            h('div', {style:{minWidth:0}},
              sec === 'context' && h(ContextEditorPanel, { initialSessionId: st.activeSessionId }),
              sec === 'studio' && h(StudioContent,{local:true}),
              sec === 'roles' && studioEnabled(st.spaceInfo) && h(RoleLibrary, { local: true }),
              sec === 'roles' && !studioEnabled(st.spaceInfo) && h('p',null,roleText('已停用角色，请重载空间。','Roles disabled. Reload the workspace.')),

              sec === 'tools' && h('div', { className: 'dshws-panel' },
                (function () {
                  var allTriGroups = (tri && tri.groups) || []
                  var mcpGroups = allTriGroups.filter(function (g) { return g.kind === 'mcp' })
                  var nonMcpGroups = allTriGroups.filter(function (g) { return g.kind !== 'mcp' })
                  var groupLabelMap = {
                    'builtin:core': roleText('核心内置工具（搜索、待办、提问与基础能力）', 'Core tools (search, tasks, questions and more)'),
                    'builtin:filesystem': roleText('文件读写与检索（Read / Write / Edit / Glob / Grep）', 'File access and search (Read / Write / Edit / Glob / Grep)'),
                    'builtin:shell': roleText('终端与命令执行（PowerShell / Bash / Shell）', 'Terminal and commands (PowerShell / Bash / Shell)'),
                    'builtin:subagent': roleText('子代理与智能体团队（Subagent / TeamTask）', 'Subagents and teams (Subagent / TeamTask)'),
                    'builtin:skills': roleText('技能加载工具（Skill）', 'Load skills (Skill)'),
                    'plugin:dsh-isolated-workspaces': roleText('工作空间常驻管理工具（永久放行）', 'Workspace management tools (always allowed)'),
                    'plugin:dsh-ledger-memory': roleText('项目台账记忆工具（ledger_*）', 'Project ledger tools (ledger_*)'),
                  }
                  function mcpOfflineReason(reason) {
                    if (!reason || /^全局未接入$/.test(reason)) return roleText('全局未接入', 'Not connected globally')
                    if (/^隔离模式未直连（可在下方一键导入直连）$/.test(reason)) return roleText(reason, 'No direct connection in isolated mode. Import one below.')
                    if (/^隔离模式未直连$/.test(reason)) return roleText(reason, 'No direct connection in isolated mode')
                    if (/^共享 MCP 代理暂未连通（请重载空间）$/.test(reason)) return roleText(reason, 'Shared MCP proxy offline. Reload this workspace.')
                    if (/^主界面已禁用（可在下方独立直连）$/.test(reason)) return roleText(reason, 'Disabled in the main app. Connect directly below.')
                    if (/^主界面已禁用（可在本空间单独直连）$/.test(reason)) return roleText(reason, 'Disabled in the main app. Direct connection available here.')
                    if (/^主界面未接入（可在本空间单独直连）$/.test(reason)) return roleText(reason, 'Not connected in the main app. Direct connection available here.')
                    if (/^全局已禁用（可在本空间单独直连）$/.test(reason)) return roleText(reason, 'Disabled globally. Direct connection available here.')
                    return reason
                  }
                  function renderGroupRow(g) {
                    var label = g.kind === 'mcp'
                      ? (g.server || String(g.groupId || '').replace(/^mcp:/, ''))
                      : (groupLabelMap[g.groupId] || g.groupId)
                    var subId = g.kind === 'mcp' ? g.groupId : (groupLabelMap[g.groupId] ? g.groupId : '')
                    return h('div', {
                      key: g.groupId,
                      className: g.triState === 'disconnected' ? 'dshws-row-disabled' : '',
                      style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 10px', borderBottom: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.08))' },
                    },
                      h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, cursor: (g.connected || g.kind === 'mcp') ? 'pointer' : 'not-allowed', fontSize: 13, flexWrap: 'wrap' } },
                        h('input', {
                          type: 'checkbox',
                          disabled: !g.connected && g.kind !== 'mcp',
                          checked: Boolean(g.l2Allowed),
                          onChange: function () { toggleL2Group(g.groupId, g.l2Allowed) },
                        }),
                        h('span', { style: { fontWeight: 500 } }, label),
                        subId && h('span', { style: { fontSize: 11, opacity: 0.55, fontFamily: 'ui-monospace,Consolas,monospace' } }, subId),
                        h('span', { className: 'dshws-badge' }, g.toolCount + roleText(' 工具', g.toolCount === 1 ? ' tool' : ' tools')),
                        g.intermediateDisabled && h('span', { className: 'dshws-badge' }, roleText('已装但被 L2 禁用', 'Installed but disabled at L2')),
                        !g.connected && h('span', { className: 'dshws-badge' }, mcpOfflineReason(g.disconnectedReason))
                      )
                    )
                  }
                  var enabledMcpCount = mcpGroups.filter(function (g) { return g.connected && g.l2Allowed }).length
                  var enabledMcpTools = mcpGroups.filter(function (g) { return g.connected && g.l2Allowed }).reduce(function (sum, g) { return sum + (g.toolCount || 0) }, 0)
                  return h(React.Fragment, null,
                    h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap', gap: 8 } },
                      h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                        h('strong', null, isIsolatedSpace
                          ? roleText('MCP 服务器白名单（隔离模式 · 全部直连独立运行）', 'MCP server allowlist (isolated mode · direct connections only)')
                          : roleText('MCP 服务器白名单（与主界面共享池同步 · 三态）', 'MCP server allowlist (three states · synced with the main app’s shared pool)')),
                        h('span', { className: 'dshws-badge', style: { borderColor: '#10b981', color: '#10b981' } },
                          (isIsolatedSpace ? roleText('已生效 ', 'Active: ') : roleText('共享池已生效 ', 'Active in shared pool: ')) + enabledMcpCount + roleText(' 个（', ' (') + enabledMcpTools + roleText(' 工具）', enabledMcpTools === 1 ? ' tool)' : ' tools)'))
                      ),
                      isIsolatedSpace
                        ? h('span', { className: 'dshws-badge dshws-badge-isolated' }, roleText('🛡 隔离模式 · 不连接主界面共享 MCP 池', '🛡 Isolated mode · Not connected to the main app’s shared MCP pool'))
                        : h('button', {
                            type: 'button',
                            className: 'dshws-btn dshws-btn-sm',
                            onClick: function () {
                              void postJson('/mcp/sync', {}).then(function (r) {
                                var sync = r.data && r.data.synced
                                if (!r.ok || !sync || !sync.ok) return store.toast(r.error || (sync && (sync.error || sync.reason)) || roleText('MCP 同步失败', 'MCP sync failed.'), 'error')
                                void requestJson('/tools/tristate').then(function (r) { if (r.ok) setTri(r.data) })
                                store.toast(roleText('已同步主界面共享 MCP 池', 'Synced the shared MCP pool with the main app.'))
                              })
                            },
                          }, roleText('刷新并同步共享 MCP 池', 'Refresh and sync shared MCP pool'))
                    ),
                    !isIsolatedSpace && h(ServiceFacts,{services:st.spaceInfo?.mcpProxy?.services}),
                    !isIsolatedSpace && tri && tri.proxyCatalogReady === false && h('div', {
                      style: {
                        marginBottom: 10,
                        padding: '8px 12px',
                        borderRadius: 8,
                        fontSize: 12,
                        background: 'rgba(245,158,11,0.12)',
                        border: '1px solid rgba(245,158,11,0.35)',
                        color: '#f59e0b',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                      },
                    },
                      h('span', null, roleText('共享 MCP 代理暂未连通。以下为配置清单，不代表服务已就绪。', 'The shared MCP proxy is offline. The list shows configured servers, not their availability.')),
                      h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: triggerSpaceSelfReload }, roleText('↻ 重载恢复', '↻ Reload to reconnect'))
                    ),
                    mcpGroups.length === 0
                      ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)', padding: '6px 2px 10px' } }, roleText('暂未检测到可用的 MCP 服务器。', 'No MCP servers available.'))
                      : mcpGroups.map(renderGroupRow),
                    h('div', { style: { marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.14))' } },
                      h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, flexWrap: 'wrap', gap: 8 } },
                        h('strong', { style: { fontSize: 13.5 } }, roleText('内置与插件工具组白名单（非 MCP · 高级开关）', 'Built-in and plugin tool groups (advanced · excludes MCP)')),
                        h('span', { className: 'dshws-badge' }, nonMcpGroups.length + roleText(' 组', nonMcpGroups.length === 1 ? ' group' : ' groups'))
                      ),
                      h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)', marginBottom: 8 } },
                        roleText('以下为 DSH 内置基础能力与插件工具分组（并非 MCP 服务器），一般保持勾选即可；取消勾选将阻止本空间对话调用对应内置工具。', 'These are DSH and plugin tool groups, not MCP servers. Leave them selected unless you want to block the corresponding tools in this workspace.')),
                      nonMcpGroups.map(renderGroupRow)
                    )
                  )
                })(),
                // Q5 + Q9 + Q10：主界面存在但未启用的 MCP 一键导入本空间独立直连 + 本空间已直连 MCP 管理
                h('div', { style: { marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.14))', display: 'flex', flexDirection: 'column', gap: 10 } },
                  h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 } },
                    h('strong', { style: { fontSize: 13.5 } }, roleText('空间独立直连 MCP（单开独立进程 · 同名时优先于共享池）', 'Direct MCP connections (separate processes · override shared servers with the same name)')),
                    h('span', { className: 'dshws-badge' }, roleText('已独立直连 ', 'Direct connections: ') + Object.keys(mainCat.directMcpServers || {}).length + roleText(' 个', '') + (isIsolatedSpace ? '' : roleText('（上方已勾选的走共享池已生效）', ' (selected servers above already use the shared pool)')))
                  ),
                  h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)', lineHeight: 1.55 } },
                    roleText('上方已勾选且连通的 MCP 已通过主界面共享池直接生效，无需在此重复直连；本区仅用于在左侧栏「插件 → 连接器」添加本空间专属 MCP，或把主界面未启用/已禁用的 MCP 单独在本空间拉起（绝不改变主界面开关）。', 'Selected, connected servers above already use the main app’s shared pool. No additional connection is needed. For a workspace-only server, open Plugins → Connectors in the sidebar. You can also connect a server here if it is inactive or disabled in the main app. This does not change the main app’s settings.')),
                  Object.keys(mainCat.directMcpServers || {}).length > 0 && h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 8 } },
                    Object.keys(mainCat.directMcpServers || {}).map(function (srvName) {
                      return h('div', { key: srvName, className: 'dshws-badge dshws-tag-main', style: { padding: '4px 10px' } },
                        h('span', null, roleText('直连：', 'Direct: ') + srvName),
                        h('button', {
                          type: 'button',
                          style: { border: 0, background: 'transparent', color: 'inherit', cursor: 'pointer', marginLeft: 4, fontWeight: 700 },
                          title: roleText('移除本空间直连 MCP', 'Remove this direct MCP connection from the workspace'),
                          onClick: function () {
                            void postJson('/direct-mcp/remove', { serverName: srvName }).then(function (r) {
                              if (!r.ok) { store.toast(r.error || roleText('移除失败', 'Could not remove the connection.'), 'error'); return }
                              store.set({ needsReload: true })
                              store.toast(roleText('已移除直连 MCP「', 'Removed the direct MCP connection to “') + srvName + roleText('」，点顶部立即重载生效', '”. Click Reload Now at the top to apply.'))
                              void refreshSpaceData()
                            })
                          },
                        }, '×')
                      )
                    })
                  ),
                  ((mainCat.mcp && mainCat.mcp.servers) || []).filter(function (s) { return !s.connected && s.hasConfig && !(mainCat.directMcpServers && mainCat.directMcpServers[s.server]) }).length > 0 && h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                    h('div', { style: { fontSize: 12, fontWeight: 600, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, roleText('主界面已配置但未启用的 MCP（点击即可在本空间单独直连）：', 'Servers configured but inactive in the main app. Connect them directly in this workspace:')),
                    ((mainCat.mcp && mainCat.mcp.servers) || []).filter(function (s) { return !s.connected && s.hasConfig && !(mainCat.directMcpServers && mainCat.directMcpServers[s.server]) }).map(function (srv) {
                      return h('div', { key: srv.server, style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '7px 10px', borderRadius: 8, background: 'var(--dsw-alias-bg-base,#101217)', border: '1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.14))' } },
                        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
                          h('strong', { style: { fontSize: 12.5 } }, srv.server),
                          h('span', { className: 'dshws-badge dshws-badge-warn' }, srv.mainDisabled ? roleText('主界面已禁用', 'Disabled in the main app') : roleText('主界面未连接', 'Not connected in the main app'))
                        ),
                        h('button', {
                          type: 'button',
                          className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                          onClick: function () {
                            void postJson('/direct-mcp/add', { serverName: srv.server, serverConfig: srv.mainConfig }).then(function (r) {
                              if (!r.ok) { store.toast(r.error || roleText('导入直连失败', 'Could not import the direct connection.'), 'error'); return }
                              store.set({ needsReload: true })
                              store.toast(roleText('已将「', 'Added “') + srv.server + roleText('」导入为本空间独立直连，点顶部立即重载生效', '” as a direct connection in this workspace. Click Reload Now at the top to apply.'))
                              void refreshSpaceData()
                            })
                          },
                        }, roleText('在本空间单独直连', 'Connect in this workspace'))
                      )
                    })
                  )
                ),
                h('div', { style: { marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1))', display: 'flex', flexDirection: 'column', gap: 10 } },
                  h(ChecklistSelector, {
                    title: roleText('轻量 JS 扩展工具白名单（存于主界面工具库，勾选后零重启热生效）', 'Lightweight JS tool allowlist (from the main app · no restart needed)'),
                    items: (mainCat.localTools || []).map(function (lt) {
                      return { id: lt.name, label: lt.name, desc: lt.description || '' }
                    }),
                    selected: selLocalTools,
                    onChange: setSelLocalTools,
                    emptyText: roleText('主界面轻量工具库暂无工具（可在空间对话中直接让 AI 编写并热加载）', 'No lightweight tools in the main app’s library. Ask the AI in a workspace session to write and load one.'),
                  }),
                  h('div', { style: { textAlign: 'right' } },
                    h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-primary dshws-btn-sm',
                      onClick: function () { savePatch({ allowedLocalTools: selLocalTools }) },
                    }, roleText('保存轻量工具白名单', 'Save lightweight tool allowlist'))
                  )
                )
              ),

              sec === 'models' && h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 16 } },
                h(ModelWhitelistEditor, {
                  models: (function () {
                    var base = Array.isArray(mainCat.models) ? mainCat.models.slice() : []
                    var seenM = {}
                    base.forEach(function (x) { if (x && x.key) seenM[x.key] = true })
                    ;(spaceProviders || []).forEach(function (spv) {
                      ;(spv.models || []).forEach(function (m) {
                        var k = spv.id + '/' + m.id
                        if (!seenM[k]) {
                          seenM[k] = true
                          base.push({ key: k, provider: spv.id, providerName: (spv.displayName || spv.id) + roleText('（空间专属）', ' (workspace only)'), id: m.id, name: m.name || m.id })
                        }
                      })
                    })
                    return base
                  })(),
                  selected: modelsCfg.allowed,
                  defaultModel: modelsCfg.defaultModel,
                  allowSubagentOther: modelsCfg.allowSubagentOtherModels,
                  subagentSelected: modelsCfg.subagentAllowedModels,
                  onChange: setModelsCfg,
                }),
                h('div', { style: { textAlign: 'right' } },
                  h('button', {
                    type: 'button',
                    className: 'dshws-btn dshws-btn-primary',
                    onClick: function () { savePatch({ models: modelsCfg }) },
                  }, t('save'))
                ),
                h('div', { style: { paddingTop: 16, borderTop: '1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.16))', display: 'flex', flexDirection: 'column', gap: 12 } },
                  h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                    h('div', null,
                      h('strong', { style: { fontSize: 13.5 } }, roleText('本空间专属模型提供商（增 / 改 / 删 · 支持一键拉取模型）', 'Workspace model providers (add, edit, delete or fetch models)')),
                      h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)', marginTop: 2, lineHeight: 1.55 } },
                        roleText('支持两种方式添加：既可直接在左下角官方「设置 → 模型」添加（自动归属为本空间专属并自动勾选进白名单、无需重载），也可在此添加并一键拉取远端模型；API 密钥均仅写入空间私有凭据（.credentials.local.yaml），绝不污染主界面。', 'Add a provider under Settings → Models at the bottom left to allow it in this workspace immediately, without reloading. Or add it here and fetch its models. Either way, API keys are saved only in this workspace’s private credentials (.credentials.local.yaml), not in the main app.'))
                    ),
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
                            setProvBusy(true)
                            void postJson('/space-providers/save', {
                              provider: {
                                id: cleanId,
                                displayName: (provForm.displayName || cleanId).trim(),
                                api: provForm.api,
                                baseURL: cleanUrl,
                                models: modelsArr,
                              },
                              apiKey: provForm.apiKey,
                              autoWhitelist: true,
                            }).then(function (r) {
                              setProvBusy(false)
                              if (!r.ok) { store.toast(r.error || roleText('保存失败', 'Save failed.'), 'error'); return }
                              setProvForm(null)
                              setDiscoverState({ loading: false, open: false, candidates: [], selectedIds: [], query: '', error: '' })
                              store.set({ needsReload: true })
                              store.toast(roleText('已保存空间专属模型提供商「', 'Saved workspace provider “') + cleanId + roleText('」并自动加入白名单，点击顶部「立即重载」生效', '” and added it to the allowlist. Click Reload Now at the top to apply.'))
                              void loadSpaceProviders()
                              void refreshSpaceInfo()
                            })
                          },
                        }, provBusy ? roleText('保存中...', 'Saving…') : roleText('保存提供商', 'Save provider'))
                      )
                    )
                  })(),
                  spaceProviders.length === 0 && !provForm
                    ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, roleText('当前无空间专属模型提供商。点击上方按钮可直接为本空间独立接入任意兼容 API。', 'No workspace providers yet. Use the button above to connect a compatible API for this workspace only.'))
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
                                  void postJson('/space-providers/delete', { providerId: spv.id }).then(function (r) {
                                    if (!r.ok) { store.toast(r.error || roleText('删除失败', 'Delete failed.'), 'error'); return }
                                    store.set({ needsReload: true })
                                    store.toast(roleText('已删除空间专属提供商「', 'Deleted workspace provider “') + spv.id + roleText('」及空间私有密钥', '” and its private API key.'))
                                    void loadSpaceProviders()
                                    void refreshSpaceInfo()
                                  })
                                },
                              }, roleText('删除', 'Delete'))
                            )
                          )
                        })
                      )
                )
              ),

              sec === 'plugins' && h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 14 } },
                h('div', { style: { padding: '10px 12px', borderRadius: 8, background: 'var(--dsw-alias-bg-base,#101217)', border: '1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.16))', fontSize: 12.5, lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                  h('strong', { style: { color: 'var(--dsw-alias-label-primary,#f3f4f6)' } }, roleText('本空间独占插件（', 'Workspace-only plugins (') + ((mainCat.exclusivePlugins && mainCat.exclusivePlugins.length) || 0) + roleText(' 个）：', '):')),
                  (mainCat.exclusivePlugins && mainCat.exclusivePlugins.length > 0)
                    ? mainCat.exclusivePlugins.map(function (ep) { return ep.name + (ep.enabled ? '' : roleText('（已停用）', ' (disabled)')) }).join(roleText('、', ', '))
                    : roleText('暂无。你可以直接在左侧栏官方「插件 / 插件市场」为本空间独立安装主界面没有的插件，重载时会自动保留绝不丢失。', 'None yet. Open Plugins / Plugin Marketplace in the sidebar to install plugins just for this workspace. They are kept when you reload.')
                ),
                isIsolatedSpace && h('div', { style: { padding: '10px 12px', borderRadius: 8, background: 'rgba(139,92,246,0.10)', border: '1px solid rgba(139,92,246,0.35)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', fontSize: 12.5 } },
                  h('span', null, roleText('🛡 隔离模式默认不写入主界面插件配置；需要拉取主界面插件设置或数据时请手动按需同步：', '🛡 Isolated mode does not write to the main app’s plugin settings by default. To copy selected settings or data from the main app, sync them manually:')),
                  h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                    h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                      onClick: function () { setSpSyncPlugModal(true) },
                    }, roleText('⚙ 从主界面同步插件配置（按需勾选）', '⚙ Sync selected plugin settings from main app')),
                    h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      disabled: spIsoBusy,
                      onClick: function () {
                        setSpIsoBusy(true)
                        postJson('/refresh-isolated-assets', {}).then(function (r) {
                          setSpIsoBusy(false)
                          if (!r.ok) return store.toast(r.error || roleText('刷新失败', 'Refresh failed.'), 'error')
                          var cnt = (r.data && r.data.refreshedPlugins && r.data.refreshedPlugins.length) || 0
                          store.set({ needsReload: true })
                          store.toast(roleText('已刷新 ', 'Refreshed local copies of ') + cnt + roleText(' 个物理插件副本、Skills 与轻量工具副本，请重载生效', cnt === 1 ? ' plugin, plus skills and lightweight tools. Reload to apply.' : ' plugins, plus skills and lightweight tools. Reload to apply.'))
                        })
                      },
                    }, roleText('↻ 刷新物理插件副本', '↻ Refresh local plugin copies'))
                  )
                ),
                h(PluginCardSelector, {
                  title: roleText('插件白名单（保存后点顶部提示条「立即重载」触发单空间生效）', 'Plugin allowlist (save, then click Reload Now at the top to apply to this workspace)'),
                  plugins: mainCat.plugins || [],
                  selected: selPlugins,
                  onChange: setSelPlugins,
                  extraAction: h('button', {
                    type: 'button',
                    className: 'dshws-btn dshws-btn-primary',
                    onClick: function () { savePatch({ plugins: selPlugins }) },
                  }, t('save')),
                }),
                h('div', { style: { textAlign: 'right', paddingTop: 8, borderTop: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.08))' } },
                  h('button', {
                    type: 'button',
                    className: 'dshws-btn dshws-btn-primary',
                    onClick: function () { savePatch({ plugins: selPlugins }) },
                  }, t('save'))
                ),
                isIsolatedSpace
                  ? h('div', { style: { marginTop: 6, paddingTop: 14, borderTop: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1))', fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)', lineHeight: 1.6 } },
                      roleText('🛡 隔离模式下已禁用指向主界面的实时 sharedPluginData 联接。如需一次性拷贝某插件的 plugin-data 数据，请使用上方「从主界面同步插件配置（按需勾选）」。', '🛡 Isolated mode disables live sharedPluginData links to the main app. For a one-time copy of plugin data, use “Sync selected plugin settings from main app” above.')
                    )
                  : h('div', { style: { marginTop: 6, paddingTop: 14, borderTop: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1))', display: 'flex', flexDirection: 'column', gap: 10 } },
                      h('strong', { style: { fontSize: 13.5 } }, roleText('高级：共享主界面 plugin-data 数据目录（按插件勾选）', 'Advanced: Share plugin-data folders with the main app')),
                  h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)', lineHeight: 1.55 } },
                    roleText('默认各空间拥有独立私有 plugin-data；如需某插件（如提示词面板、模型路由等）与主界面共用同一份数据，可在此勾选（底层通过受保护的目录联接实现，删除空间绝不触碰主界面数据）。', 'Each workspace has private plugin data by default. Select plugins below to share their data with the main app via protected directory junctions. Deleting this workspace leaves the main app’s data intact.')),
                  h(ChecklistSelector, {
                    title: roleText('共享主界面 plugin-data 的插件列表（保存后需重载本空间生效）', 'Plugins that share data with the main app (reload this workspace after saving)'),
                    items: (mainCat.plugins || [])
                      .filter(function (p) { return p && p.source !== 'official' && p.id !== PLUGIN_ID && p.id !== 'dsh-workspaces' })
                      .map(function (p) {
                        var isBridged = (mainCat.bridgeManagedPlugins || []).indexOf(p.id) >= 0
                        return {
                          id: p.id,
                          label: p.title ? (p.title + ' (' + p.id + ')') : p.id,
                          desc: isBridged ? roleText('已通过主 Host 从属桥接模式共享真实数据与代理，无需且禁止挂载目录联接', 'The main host already shares live data and proxies through the bridge. Directory junctions are not allowed.') : (p.description || ''),
                          disabled: isBridged,
                          tag: isBridged ? roleText('已桥接共享', 'Shared via bridge') : '',
                        }
                      }),
                    selected: selSharedData,
                    onChange: setSelSharedData,
                    emptyText: roleText('暂无可配置的社区/自定义插件', 'No community or custom plugins to configure.'),
                  }),
                  h('div', { style: { textAlign: 'right' } },
                    h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-primary dshws-btn-sm',
                      onClick: function () { savePatch({ sharedPluginData: selSharedData }) },
                    }, roleText('保存共享数据目录设置', 'Save shared folder settings'))
                  )
                )
              ),

              sec === 'skills' && h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 14 } },
                h('div', { style: { padding: 12, borderRadius: 10, border: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.12))', background: 'var(--dsw-alias-bg-base,#111318)', display: 'flex', flexDirection: 'column', gap: 8 } },
                  h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                    h('div', null,
                      h('strong', { style: { fontSize: 13.5 } }, roleText('永久必载技能：dsh-workspace-guide', 'Required skill: dsh-workspace-guide')),
                      h('span', { className: 'dshws-badge dshws-tag-main', style: { marginLeft: 8 } }, roleText('永久放行 · 不可屏蔽', 'Always allowed · Cannot be disabled'))
                    ),
                    h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      onClick: function () { setShowGuideFull(!showGuideFull) },
                    }, showGuideFull ? roleText('收起技能全文', 'Hide full skill') : roleText('查看技能全文', 'Show full skill'))
                  ),
                  h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                    roleText('向本空间对话说明隔离边界、6 个工作空间管理工具及三层自扩展（Skill / 轻量工具 / 插件）写法。你可以在下方追加本空间专属补充说明：', 'This skill explains isolation, the six workspace management tools, and how to extend the workspace with skills, lightweight tools and plugins. Add workspace-specific instructions below:')),
                  showGuideFull && h('pre', { className: 'dshws-ctx-pre', style: { maxHeight: 260, overflow: 'auto' } }, guideSkill.markdown || roleText('加载中...', 'Loading…')),
                  h('textarea', {
                    className: 'dshws-textarea',
                    style: { minHeight: 72 },
                    placeholder: roleText('可选：给 dsh-workspace-guide 追加本空间自定义补充段（例如本空间特有的工作约束或常用目录说明）...', 'Optional: Add workspace rules, frequently used folders or other notes to dsh-workspace-guide…'),
                    value: guideExtraDraft,
                    onChange: function (e) { setGuideExtraDraft(e.target.value) },
                  }),
                  h('div', { style: { textAlign: 'right' } },
                    h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-primary dshws-btn-sm',
                      onClick: function () {
                        void postJson('/guide-skill', { extra: guideExtraDraft }).then(function (r) {
                          if (!r.ok) { store.toast(r.error, 'error'); return }
                          setGuideSkill({ markdown: r.data.markdown || '', extra: r.data.extra || '' })
                          store.toast(roleText('已更新必载技能补充段并热刷新', 'Additional instructions saved and applied.'))
                        })
                      },
                    }, roleText('保存必载技能补充段', 'Save additional instructions'))
                  )
                ),
                h(ChecklistSelector, {
                  title: roleText('Skills 白名单（保存后零重启热刷新，清空则暂不限制；dsh-workspace-guide 始终放行）', 'Skill allowlist (applies immediately on save; leave empty for no restrictions. dsh-workspace-guide is always allowed.)'),
                  items: allSkillItems,
                  selected: selSkills,
                  onChange: setSelSkills,
                  emptyText: roleText('未检测到可用 Skills', 'No skills available.'),
                }),
                h('div', { style: { textAlign: 'right' } },
                  h('button', {
                    type: 'button',
                    className: 'dshws-btn dshws-btn-primary',
                    onClick: function () { savePatch({ allowedSkills: selSkills }) },
                  }, t('save'))
                )
              ),

              sec === 'dirs' && h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 16 } },
                h('div', null,
                  h('strong', { style: { display: 'block', marginBottom: 6 } }, roleText('绑定目录（全部平等可读写，且已自动同步到左侧工作区列表）', 'Linked folders (all have read/write access and appear in the sidebar)')),
                  h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)', marginBottom: 8 } }, roleText('主目录（cwd + 台账归属）：', 'Primary folder (working directory and ledger): ') + ((st.spaceInfo && st.spaceInfo.primaryDir) || '')),
                  h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 } },
                    h('span', { style: { fontSize: 12.5 } }, roleText('附加目录：', 'Additional folders:')),
                    h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      onClick: function () {
                        void pickDirectory((st.spaceInfo && st.spaceInfo.primaryDir) || '', roleText('添加附加工作目录', 'Add a working directory')).then(function (p) {
                          if (!p) return
                          var next = editExtraDirs.indexOf(p) >= 0 ? editExtraDirs : editExtraDirs.concat([p])
                          savePatch({ extraDirs: next })
                        })
                      },
                    }, roleText('📁 选择并添加附加目录', '📁 Choose and add a folder'))
                  ),
                  editExtraDirs.length === 0
                    ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, roleText('无附加目录', 'No additional folders.'))
                    : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                        editExtraDirs.map(function (d, idx) {
                          return h('div', { key: d + idx, className: 'dshws-input-row' },
                            h('input', { className: 'dshws-input', readOnly: true, value: d }),
                            h('button', {
                              type: 'button',
                              className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                              onClick: function () {
                                var next = editExtraDirs.filter(function (_x, i) { return i !== idx })
                                savePatch({ extraDirs: next })
                              },
                            }, roleText('移除', 'Remove'))
                          )
                        })
                      )
                ),
                h('div', null,
                  h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 } },
                    h('strong', null, roleText('空间专属环境变量（注入本空间 Shell 子进程）', 'Workspace environment variables (passed to shell subprocesses)')),
                    h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      onClick: function () { setEnvRows(envRows.concat([{ key: '', value: '' }])) },
                    }, roleText('＋ 新增变量', '＋ Add variable'))
                  ),
                  envRows.length === 0
                    ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, roleText('暂无自定义环境变量', 'No custom environment variables.'))
                    : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                        envRows.map(function (row, idx) {
                          return h('div', { key: idx, className: 'dshws-input-row' },
                            h('input', {
                              className: 'dshws-input',
                              style: { maxWidth: 200 },
                              placeholder: roleText('变量名 (KEY)', 'Variable name (KEY)'),
                              value: row.key,
                              onChange: function (e) {
                                var next = envRows.slice(); next[idx] = { key: e.target.value, value: row.value }; setEnvRows(next)
                              },
                            }),
                            h('span', { style: { opacity: 0.6 } }, '='),
                            h('input', {
                              className: 'dshws-input',
                              placeholder: roleText('变量值 (VALUE)', 'Variable value (VALUE)'),
                              value: row.value,
                              onChange: function (e) {
                                var next = envRows.slice(); next[idx] = { key: row.key, value: e.target.value }; setEnvRows(next)
                              },
                            }),
                            h('button', {
                              type: 'button',
                              className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                              onClick: function () { setEnvRows(envRows.filter(function (_x, i) { return i !== idx })) },
                            }, '×')
                          )
                        })
                      ),
                  h('div', { style: { marginTop: 10, textAlign: 'right' } },
                    h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-primary',
                      onClick: function () {
                        var obj = {}
                        envRows.forEach(function (r) { if (r.key && r.key.trim()) obj[r.key.trim()] = r.value })
                        savePatch({ env: obj })
                      },
                    }, t('save'))
                  )
                )
              ),

              sec === 'about' && h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } },
                h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 12 } },
                  curRecNow && h(ExperienceEditor,{record:curRecNow,local:true}),
                  h(IsolationModeEditor, {
                    title: roleText('本空间运行模式与隔离同步（切换后重载生效）', 'Workspace runtime mode and isolation sync (reload to apply changes)'),
                    isolationMode: spIsoMode,
                    isolationOptions: spIsoOpts,
                    onChangeMode: setSpIsoMode,
                    onChangeOptions: setSpIsoOpts,
                  }),
                  isIsolatedSpace && curRecNow && curRecNow.isolatedPorts && Object.keys(curRecNow.isolatedPorts).length > 0 &&
                    h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
                      h('span', null, roleText('本空间防冲突独立端口：', 'Dedicated ports to avoid conflicts: ')),
                      Object.keys(curRecNow.isolatedPorts).map(function (k) {
                        return h('span', { key: k, className: 'dshws-badge dshws-badge-isolated' }, k + ' → 127.0.0.1:' + curRecNow.isolatedPorts[k])
                      })
                    ),
                  h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                    h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                      disabled: spIsoBusy,
                      onClick: function () {
                        setSpIsoBusy(true)
                        var modeChanged = (curRecNow && curRecNow.isolationMode || 'normal') !== spIsoMode
                        var req = modeChanged
                          ? postJson('/switch-isolation-mode', { isolationMode: spIsoMode, isolationOptions: spIsoOpts })
                          : postJson('/space-settings', { patch: { isolationOptions: spIsoOpts } })
                        req.then(function (r) {
                          setSpIsoBusy(false)
                          if (!r.ok) return store.toast(r.error || roleText('保存失败', 'Save failed.'), 'error')
                          store.set({ needsReload: true })
                          store.toast(modeChanged ? (roleText('已平滑切换至', 'Switched to ') + (spIsoMode === 'isolated' ? roleText('隔离模式', 'isolated mode') : roleText('普通模式', 'normal mode')) + roleText('，请重载本空间生效', '. Reload this workspace to apply.')) : roleText('已保存隔离高级选项，请重载生效', 'Advanced isolation settings saved. Reload to apply.'))
                          void refreshSpaceInfo()
                        })
                      },
                    }, spIsoBusy ? roleText('处理中...', 'Working…') : roleText('保存运行模式与高级选项', 'Save runtime mode and advanced settings')),
                    isIsolatedSpace && h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      disabled: spIsoBusy,
                      onClick: function () { setSpSyncPlugModal(true) },
                    }, roleText('⚙ 从主界面同步插件配置（按需勾选）', '⚙ Sync selected plugin settings from main app')),
                    isIsolatedSpace && h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      disabled: spIsoBusy,
                      onClick: function () {
                        setSpIsoBusy(true)
                        postJson('/sync-credentials-snapshot', { mode: 'merge' }).then(function (r) {
                          setSpIsoBusy(false)
                          if (!r.ok) return store.toast(r.error || roleText('凭据同步失败', 'Credential sync failed.'), 'error')
                          var d = r.data || {}
                          store.toast(roleText('已增量合并凭据快照：补齐 ', 'Credential snapshot merged. Keys added: ') + (d.addedRefs || 0) + roleText(' 项 Key，保留本空间私有 Key ', '. Workspace keys kept: ') + (d.preservedLocalRefs || 0) + roleText(' 项（已热生效）', '. Changes applied.'))
                          void refreshSpaceInfo()
                        })
                      },
                    }, roleText('🔑 增量同步凭据快照', '🔑 Merge credential snapshot')),
                    isIsolatedSpace && h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      disabled: spIsoBusy,
                      onClick: function () {
                        if (!window.confirm(roleText('确定用主界面凭据快照全量覆盖本空间私有凭据？（空间 Web 登录态会自动保留）', 'Overwrite all private credentials in this workspace with the main app’s snapshot? You will stay signed in to the workspace web app.'))) return
                        setSpIsoBusy(true)
                        postJson('/sync-credentials-snapshot', { mode: 'overwrite' }).then(function (r) {
                          setSpIsoBusy(false)
                          if (!r.ok) return store.toast(r.error || roleText('凭据同步失败', 'Credential sync failed.'), 'error')
                          var d = r.data || {}
                          store.toast(roleText('已全量覆盖为主界面凭据快照：写入 ', 'Replaced credentials with the main app’s snapshot. Keys written: ') + ((d.addedRefs || 0) + (d.overwrittenRefs || 0)) + roleText(' 项 Key（已热生效）', '. Changes applied.'))
                          void refreshSpaceInfo()
                        })
                      },
                    }, roleText('全量覆盖主凭据快照', 'Overwrite credentials with main app snapshot')),
                    isIsolatedSpace && h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      disabled: spIsoBusy,
                      onClick: function () {
                        setSpIsoBusy(true)
                        postJson('/refresh-isolated-assets', {}).then(function (r) {
                          setSpIsoBusy(false)
                          if (!r.ok) return store.toast(r.error || roleText('刷新失败', 'Refresh failed.'), 'error')
                          var cnt = (r.data && r.data.refreshedPlugins && r.data.refreshedPlugins.length) || 0
                          store.set({ needsReload: true })
                          store.toast(roleText('已刷新 ', 'Refreshed local copies of ') + cnt + roleText(' 个物理插件副本、Skills 与轻量工具副本，请重载生效', cnt === 1 ? ' plugin, plus skills and lightweight tools. Reload to apply.' : ' plugins, plus skills and lightweight tools. Reload to apply.'))
                        })
                      },
                    }, roleText('↻ 从主界面刷新物理插件副本', '↻ Refresh local plugin copies from main app'))
                  )
                ),
                h('div', { className: 'dshws-panel', style: { fontSize: 12.5, lineHeight: 1.75 } },
                  h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 } },
                    h('strong', { style: { fontSize: 13.5 } }, roleText('本空间独立 App 设置（与上方「空间设置」区分）', 'App settings for this workspace (separate from Workspace Settings)')),
                    h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm',
                        onClick: function () {
                          var spName = (st.spaceInfo && st.spaceInfo.spaceName) || roleText('工作空间', 'Workspace')
                          void store.prompt({
                            owner: 'space-settings',
                            title: roleText('将本空间「', 'Save “') + spName + roleText('」存为模板', '” as a template'),
                            description: roleText('将完整保存本空间的全部配置（运行模式、隔离高级选项、白名单、上下文、环境变量、独立 App 设置与 Agent 预设）。', 'Save all workspace settings, including runtime mode, advanced isolation settings, allowlists, context, environment variables, app settings and agent presets.'),
                            placeholder: roleText('输入模板名称', 'Enter a template name'),
                            defaultValue: spName + roleText('模板', ' template'),
                            confirmText: roleText('保存模板', 'Save template'),
                          }).then(function (tplName) {
                            if (!tplName || !tplName.trim()) return
                            void postJson('/save-as-template', { name: tplName.trim(), includeAppSettings: true }).then(function (r) {
                              store.toast(r.ok ? (roleText('已将本空间存为模板「', 'Workspace saved as “') + tplName.trim() + roleText('」，新建空间时可直接选用！', '”. You can use this template when creating a workspace.')) : (r.error || roleText('保存失败', 'Save failed.')), r.ok ? 'info' : 'error')
                            })
                          })
                        },
                      }, roleText('💾 将本空间完整存为模板', '💾 Save workspace as template')),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm',
                        onClick: function () { setSpApplyTplModal(true) },
                      }, roleText('📋 套用模板覆盖本空间', '📋 Overwrite workspace settings with a template')),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                        onClick: function () {
                          store.toast(roleText('正在从主界面同步设置并重载本空间...', 'Syncing settings from the main app and reloading this workspace…'), 'info')
                          void postJson('/sync-app-settings', { autoReload: false }).then(function (r) {
                            if (!r.ok) { store.toast(r.error || roleText('同步失败', 'Sync failed.'), 'error'); return }
                            store.toast(roleText('已同步 ', 'Synced settings: ') + ((r.data && r.data.count) || 0) + (isIsolatedSpace ? roleText(' 项官方 App 通用设置（不含第三方插件配置）与 ', ' (app only, excluding third-party plugins). Preset files: ') : roleText(' 项 App/插件设置与 ', ' (app and plugins). Preset files: ')) + ((r.data && r.data.presetsCopied) || 0) + roleText(' 个预设文件，正在切换至新空间视图...', '. Switching to the updated workspace…'))
                            triggerSpaceSelfReload()
                          })
                        },
                      }, isIsolatedSpace ? roleText('↻ 从主界面同步官方 App 设置', '↻ Sync app settings from main app') : roleText('↻ 从主界面同步最新 App 设置', '↻ Sync latest app settings from main app'))
                    )
                  ),
                  h('div', { style: { color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                    roleText('• 左侧上方「空间设置」：管理本工作空间的隔离规则（白名单、多目录、两层上下文、必载技能、共享数据目录）。', '• Workspace Settings (top left): Manage isolation rules, allowlists, folders, workspace and session context, required skills and shared data folders.')),
                  h('div', { style: { color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                    roleText('• 左侧左下角「官方设置」：管理本空间完全独立的 DSH 应用自身设置（新建默认干净，互不干扰；弹窗顶部可直接一键「从主界面同步设置」或「恢复默认」，也可在主界面设置弹窗顶部一键推送到您勾选的工作空间名单）。', '• App Settings (bottom left): Each workspace starts with independent DSH settings. Use the buttons at the top of the dialog to sync from the main app or restore defaults. In the main app, you can also push settings to selected workspaces.'))
                ),
                h('div', { className: 'dshws-panel', style: { fontSize: 12.5, lineHeight: 1.8, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                  h('div', null, roleText('空间 ID：', 'Workspace ID: ') + ((st.spaceInfo && st.spaceInfo.spaceId) || '') + roleText(' · 运行模式：', ' · Runtime mode: ') + (isIsolatedSpace ? roleText('隔离模式（零共享业务进程）', 'Isolated (no shared service processes)') : roleText('普通模式（混合共享）', 'Normal (some shared services)'))),
                  h(ApplyTemplateModal, {
                    open: spApplyTplModal,
                    spaceId: (st.spaceInfo && st.spaceInfo.spaceId) || '',
                    spaceName: (st.spaceInfo && st.spaceInfo.spaceName) || roleText('工作空间', 'Workspace'),
                    endpoint: '/apply-template',
                    templatesUrl: '/templates',
                    isLive: true,
                    onClose: function () { setSpApplyTplModal(false) },
                    onApplied: function (d) {
                      void refreshSpaceInfo()
                      if (d && d.reloading) triggerSpaceSelfReload()
                    },
                  }),
                  h('div', null, roleText('凭据保护：', 'Credential protection: ') + (st.spaceInfo && st.spaceInfo.services && st.spaceInfo.services.credentialsSummary && st.spaceInfo.services.credentialsSummary.isolatedLocalOnly
                    ? (roleText('极致文件断连（仅读取空间私有 .credentials.local.yaml，局部 Key ', 'Isolated (reads only this workspace’s .credentials.local.yaml; local keys: ') + ((st.spaceInfo.services.credentialsSummary.localRefKeys && st.spaceInfo.services.credentialsSummary.localRefKeys.length) || 0) + roleText(' 项，零监听主凭据）', '; does not monitor main app credentials)'))
                    : (st.spaceInfo && st.spaceInfo.services && st.spaceInfo.services.credentialsMainReadOnly !== false
                      ? (roleText('正常（空间局部可写 > 主界面只读回退，局部 Key ', 'Normal (writable workspace keys take priority over the read-only main app fallback; local keys: ') + ((st.spaceInfo.services.credentialsSummary && st.spaceInfo.services.credentialsSummary.localRefKeys && st.spaceInfo.services.credentialsSummary.localRefKeys.length) || 0) + roleText(' 项）', ')'))
                      : roleText('检测中', 'Checking…')))),
                  h('div', null, roleText('已启用定时任务：', 'Enabled scheduled tasks: ') + ((st.spaceInfo && st.spaceInfo.scheduledTasks && st.spaceInfo.scheduledTasks.length) || 0) + roleText(' 个', '')),
                  h('div', null, roleText('多根沙箱后端：', 'Multi-root sandbox backend: ') + ((st.spaceInfo && st.spaceInfo.services && st.spaceInfo.services.sandboxRunner) || roleText('未知', 'Unknown'))),
                  h('div', null, roleText('工具门控引擎：', 'Tool access engine: ') + ((st.spaceInfo && st.spaceInfo.services && st.spaceInfo.services.toolGateMode) || roleText('未知', 'Unknown'))),
                  h('div', null, roleText('共享 MCP 代理：', 'Shared MCP proxy: ') + (isIsolatedSpace ? roleText('已停用（隔离模式全部 MCP 本空间独立直连）', 'Disabled (isolated mode uses only direct MCP connections)') : (st.spaceInfo && st.spaceInfo.mcpProxy && st.spaceInfo.mcpProxy.connected ? (roleText('已连接（已同步 ', 'Connected (tools synced: ') + ((st.spaceInfo.mcpRegisteredTools && st.spaceInfo.mcpRegisteredTools.length) || 0) + roleText(' 个工具）', ')')) : roleText('未连接/无共享池', 'Offline / no shared pool')))),
                  !isIsolatedSpace && h(ServiceFacts,{services:st.spaceInfo?.mcpProxy?.services})
                )
              )
            )
          ),
          h(PromptModal, { owner: 'space-settings' }),
          h(PluginConfigSyncModal, {
            open: spSyncPlugModal,
            spaceId: null,
            onClose: function () { setSpSyncPlugModal(false) },
            onDone: function () {
              store.set({ needsReload: true })
              void refreshSpaceInfo()
            },
          })
        )
      }

      // ── 组件 7.5：空间内置对话模式（Agent 预设）热切按钮（外置 dsh-agent-preset-swap 存在时自动隐藏防重复） ──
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
          id && id===st.activeSessionId && studioEnabled(st.spaceInfo)
            ? h(SessionRolePicker,{key:id,sessionId:id,page:true})
            : h(RolePage,{title:roleText('本对话角色','Conversation role'),close:()=>selectRolePanel(null),backLabel:roleText('返回对话','Back to chat')},
              roleNotice(roleText('对话已切换或角色功能已停用。','Chat changed or roles disabled.')))))
      }
      function SessionRolePicker({ sessionId, page=false }) {
        var tr = roleText
        var { data, loading, error, refresh } = useRoleCatalog(true, sessionId)
        var [target, setTarget] = React.useState(null) // null = browsing, '' = official default
        const [showCurrent,inspectCurrent]=React.useState(false)
        const mounted=React.useRef(false)
        React.useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false}},[])
        var [pending, setPending] = React.useState('')
        var [failure, setFailure] = React.useState('')
        var [requested, setRequested] = React.useState(false)
        const [mention,filterRoles] = React.useState('')
        var current = data?.session
        const canRequest = !!current?.conflicts?.length && Array.isArray(current.additions) && current.additions.length > 0
        var official = tr('官方默认', 'Official default')
        var active = current ? roleName(current.role) : official
        var updates = !data?.busy && current?.updateAvailable && !current.withdrawn
        var notice = error ? tr('读取失败', 'Unavailable') : data?.roleNotice ? tr('默认角色未应用','Default role not applied') : current?.conflicts?.length ? tr('有冲突', 'Conflicts')
          : current?.withdrawn ? tr('已撤下', 'Withdrawn') : updates ? tr('有更新', 'Update') : ''
        function choose(id) { setTarget(id); setFailure('') }
        function reload() { choose(null); filterRoles(''); setRequested(false); void refresh() }
        React.useEffect(function () {
          if (typeof document === 'undefined' || page) return
          function focus() { if (document.visibilityState === 'visible') void refresh() }
          window.addEventListener('focus', focus)
          return function () { window.removeEventListener('focus', focus) }
        }, [page, refresh])
        React.useEffect(function () {
          if (!data?.busy || loading || !page) return
          var timer = setTimeout(refresh, 3000)
          return () => clearTimeout(timer)
        }, [data, loading, page, refresh])
        async function submit(roleId, revision) {
          var requesting = roleId === undefined
          if (!page || pending || loading || !data?.enabled || (requesting ? !canRequest || requested : data.busy)) return
          var body = requesting ? { action: 'request', sessionId } : { action: 'select', sessionId, roleId }
          if (revision !== undefined) body.revision = revision
          setPending(body.action); setFailure('')
          var r = await postJson('/roles', body)
          setPending('')
          if (!r.ok) { setFailure(r.error); return }
          if (requesting) {
            if (!r.data.eventId) return setFailure(tr('未收到审批编号，请先刷新并核对审批中心。','No approval ID received. Refresh and check the approval center.'))
            setRequested(true); return
          }
          choose(null)
          store.set(s => ({ roleRefresh: s.roleRefresh + 1 }))
          if (mounted.current && store.state.roleSessionId===sessionId && store.state.activeSessionId===sessionId) selectRolePanel(null)
          store.toast(roleId ? tr('已切换本对话角色', 'Conversation role switched') : tr('已回到官方默认', 'Official default restored'))
        }
        const back=()=>selectRolePanel(null)
        if (data?.enabled === false) return page ? h(RolePage,{title:tr('本对话角色','Conversation role'),close:back,backLabel:tr('返回对话','Back to chat')},
          roleNote(tr('已停用角色增强。','Roles disabled.'))) : null
        var label = tr('角色：', 'Role: ') + (data ? active : loading ? tr('读取中…', 'Loading…') : tr('重试', 'Retry'))
        var locked = !!pending || loading
        if (!page) return h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-role-pill', 'data-session-role':true,
          'data-notice': !!notice, title: label, onClick: () => selectRolePanel(sessionId) }, h('span', null, label), notice)
        if (showCurrent && current) return h(RolePage,{title:active,close:()=>inspectCurrent(false)},
          roleModel(current),roleConflicts(current.conflicts),h(RoleDetails,{role:current.role}))
        return h(RolePage, { title: target===null ? tr('本对话角色','Conversation role') : tr('确认角色切换','Review change'),
            close: target===null ? back : ()=>choose(null), backLabel:target===null?tr('返回对话','Back to chat'):tr('取消切换','Cancel switch'), locked: !!pending },
            h('div', { className: 'dshws-next-head' }, h('span',{className:'dshws-card-icon','aria-hidden':true},[...(current?.role?.avatar || active)].slice(0,2).join('')),h('strong', null, label), roleButton(tr('刷新', 'Refresh'), reload, locked)),
            loading && h('div', { role: 'status' }, tr('正在读取…', 'Loading…')), roleNotice(error),
            data && h(React.Fragment, null,
              roleNote(tr('当前预设：', 'Current preset: ') + (current?.currentPreset || data.currentPreset || '—')),
              roleNotice(data.roleNotice),
              rolePriority(),
              data.busy && roleNotice(tr('本轮运行中，结束后可切换角色或查看更新。', 'A turn is in progress. Switch roles or review updates when it finishes.')),
              current?.withdrawn && roleNotice(tr('此角色已撤下。本对话仍用原版本，切换后将无法重新选回。', 'Withdrawn. This conversation keeps its version until you switch away; you cannot switch back.')),
              current && target === null && h(React.Fragment, null,
                roleModel(current), roleConflicts(current.conflicts),
                roleNotice(current.routeNotice),
                canRequest && (requested ? h('div', { role: 'status' }, tr('申请已提交到大厅的变更审批中心。', 'Request sent to the hall approval center.'))
                  : roleButton(tr('提交审批申请', 'Request approval'), () => submit(), locked)),
                roleButton(tr('查看当前角色配置', 'View current role'),()=>inspectCurrent(true),locked)),
              target === null ? h(React.Fragment, null,
                updates && roleButton(tr('比较更新', 'Compare update') + (current.latestRole ? ' · ' + roleName(current.latestRole) : ''), () => choose(current.roleId), locked, true),
                !data.roles.length && roleNote(tr('暂无可选角色。可在空间设置的「个人角色库」中新建。', 'No roles available. Create one in Workspace settings → Personal roles.')),
                !data.busy && h('div', null,
                  data.roles.length > 0 && h('input',{type:'search',className:'dshws-input',value:mention,placeholder:tr('@角色名或职责','@role or task'),
                    'aria-label':tr('查找可切换角色','Find a role'),onChange:e=>filterRoles(e.target.value)}),
                  data.roles.filter(r => r.id !== current?.roleId && [r.name,r.description,r.expertise].join(' ').toLowerCase().includes(mention.trim().replace(/^@/,'').toLowerCase())).map(r => h('div', { key: r.id, className: 'dshws-next-row' },
                    h('span',{className:'dshws-card-icon','aria-hidden':true},[...(r.avatar||r.name)].slice(0,2).join('')),
                    h('div', { className: 'dshws-role-summary' }, h('strong', null, roleName(r)), roleNote(r.description)),
                    data.spaces.find(s=>s.id===data.spaceId)?.defaultRoleId===r.id && roleNote(tr('新对话默认','Default for new chats')),
                    roleButton(tr('查看并切换', 'Review switch'), () => choose(r.id), locked))),
                  current && roleButton(tr('回到官方默认', 'Restore official default'), () => choose(''), locked)))
                : h(React.Fragment, null,
                  target === '' ? h(React.Fragment, null,
                    h('strong', null, active + ' → ' + official),
                    roleNote(tr('仅解除本对话的角色绑定。当前模型、预设和历史不变。', 'Remove the role from this chat only. Its model, preset and history stay unchanged.')),
                    roleButton(tr('确认恢复默认', 'Confirm restore'), () => submit(''), locked || data.busy, true))
                    : h(RolePreview, { key: target, roleId: target, spaceId: data.spaceId, sessionId, previous: current?.role, onConfirm: submit, locked: locked || data.busy }))),
            pending && h('div', { role: 'status' }, tr('正在提交…', 'Submitting…')), roleNotice(failure))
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
          h(SpacePresetSwapPill, { sessionId: sid }),
          sid && studioEnabled(st.spaceInfo) && h(SessionRolePicker, { key: sid, sessionId: sid }),
          h('button', {
            type: 'button',
            className: 'dshws-btn dshws-btn-sm',
            title: roleText('点击查看或管理本空间绑定的主目录与附加目录', 'View or manage this workspace’s primary and extra directories'),
            onClick: function () { setDirsOpen(true) },
          }, '📁 ' + t('dirsBadge') + ' (' + dirCount + ')'),
          h('button', {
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
        React.useEffect(function () {
          void refreshMainData()
        }, [])
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14, color: 'var(--dsw-alias-label-primary,#f3f4f6)' } },
          h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
            h('h3', { style: { margin: 0, fontSize: 16 } }, t('globalSettingsTitle')),
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', onClick: function () { openHallView('home') } }, t('openHall'))
          ),
          h('div', { className: 'dshws-panel', style: { fontSize: 12.5, lineHeight: 1.7 } },
            h('div', { style: { fontWeight: 600, marginBottom: 4 } }, t('patchHintTitle') + ' · ' + (hasNativeTabsBridge() ? t('viewModeNative') : t('viewModeWebview'))),
            h('div', { style: { color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, t('patchHintDesc')),
            h('code', { style: { display: 'block', marginTop: 8, padding: 8, borderRadius: 6, background: 'var(--dsw-alias-bg-base,#111318)', fontSize: 11.5 } },
              roleText('node tools/patch-desktop.mjs   # 一键安装满血 WebContentsView 补丁（自动备份）\nnode tools/unpatch-desktop.mjs # 一键无损回滚', 'node tools/patch-desktop.mjs   # Install the WebContentsView patch with an automatic backup\nnode tools/unpatch-desktop.mjs # Restore the original files'))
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
      function MainSettingsSyncAction() {
        var st = useWsStore()
        var _open = React.useState(false)
        var open = _open[0], setOpen = _open[1]
        var _selected = React.useState([])
        var selected = _selected[0], setSelected = _selected[1]
        var _autoReload = React.useState(true)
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
            if (hasNativeTabsBridge()) {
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
                try { window.dshWorkspaceTabs.openOrFocus(updated) } catch (_e) {}
                return updated
              })
              store.set({ openTabs: nextTabs })
            }
            store.toast(roleText('已将主界面设置同步到 ', 'Workspaces synced with main app settings: ') + (r.data.syncedCount || 0) + roleText(' 个工作空间', '') + (reloaded > 0 ? (roleText('（已自动重载 ', ' (running workspaces reloaded: ') + reloaded + roleText(' 个运行中空间）', ')')) : ''))
            setOpen(false)
            void refreshMainData()
          })
        }

        return h(React.Fragment, null,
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
                      roleText('把主界面当前的 App 通用设置（主题、字号、语言、快捷键、对话展示、权限预设）、Agent 预设及白名单插件配置一键推送到下方勾选的工作空间；系统会自动记住您的勾选名单。', 'Send the current main app settings (theme, font size, language, shortcuts, chat display and permission presets), agent presets and allowlisted plugin settings to the selected workspaces. Your selection is saved automatically.')),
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
            store.toast(roleText('已同步 ', 'Main app settings synced: ') + ((r.data && r.data.count) || 0) + roleText(' 项主界面设置，正在重载并切至新端口...', '. Reloading and switching to the new port…'))
            triggerSpaceSelfReload()
          })
        }

        function doReset() {
          if (!window.confirm(roleText('确定将「', 'Reset app settings for “') + spName + roleText('」的独立 App 设置重置为默认？（不会影响主界面，且会自动留存快照）', '” to their defaults? A snapshot will be saved automatically. The main app will not be affected.'))) return
          setBusy(true)
          void postJson('/reset-app-settings', { autoReload: false }).then(function (r) {
            setBusy(false)
            if (!r.ok) { store.toast(r.error || roleText('重置失败', 'Reset failed'), 'error'); return }
            store.toast(roleText('已重置为空间默认设置，正在重载并切至新端口...', 'Workspace defaults restored. Reloading and switching to the new port…'))
            triggerSpaceSelfReload()
          })
        }

        return h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, marginRight: 6, flexWrap: 'wrap' } },
          h('span', {
            className: 'dshws-badge dshws-tag-main',
            title: roleText('此弹窗修改的设置仅保存在本工作空间内，与主界面完全独立', 'Changes in this dialog apply only to this workspace, independently of the main app.'),
          }, roleText('空间独立设置 · ', 'Workspace settings · ') + spName),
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
          const page=['details','team','events','doctor','updates','settings','select','create'].includes(subView)?subView:'home'
          goHall(page,{hallOwner:sidebar?spaceId:'',hallSidebar:!!sidebar&&!nativeSidebar,selectedDetailId:spaceId || null})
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

          // 监听来自空间子视图的切换/重载消息
          function onWindowMessage(ev) {
            if (window.dshHallShell) return
            var d = ev && ev.data
            if (!d || d.channel !== MSG_CHANNEL) return
            if (d.action === 'switch-tab') activateTab(d.tabId)
            else if (d.action === 'open-hall') openHallView(d.subView || 'home')
            else if (d.action === 'reload-space' && d.spaceId) {
              void reloadSpaceById(d.spaceId)
            }
          }
          window.addEventListener('message', onWindowMessage)
          disposers.push(function () { window.removeEventListener('message', onWindowMessage) })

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
            return safeRegister('sidebar.panellist', {
              name: 'sidebar.panellist',
              id: HALL_PANEL_ID,
              order: 5,
              label: function () { return t('workspaces') },
            }, function SidebarWorkspacesIconWrap(panelProps) {
              var stNow = useWsStore()
              return h('span', {
                'data-dshws-ws-icon': '1',
                style: { position: 'relative', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' },
              },
                h(WorkspacesIcon, { size: (panelProps && panelProps.size) || 18 }),
                stNow.mode === 'space' && h('span', { className: 'dshws-ws-space-dot', title: roleText('当前处于独立工作空间', 'You are in a separate workspace') })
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
            if (store.state.mode === 'space' || store.state.openTabs.length > 0) {
              ev.preventDefault()
              ev.stopPropagation()
              var rect = btn.getBoundingClientRect()
              store.set({
                switcherOpen: !store.state.switcherOpen,
                sidebarWidth: Math.ceil(btn.closest('aside, [data-sidebar], [class*="sidebar-root"]')?.getBoundingClientRect().width || rect.right + rect.left),
                switcherAnchorRect: { left: rect.left, top: rect.bottom + 6 },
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
            store.set({ mode: isSpace ? 'space' : 'main' })

            if (isSpace) {
              // 仅此空间使用内置中枢时才请求代码；外置、主界面和安全模式均不加载。
              var hubChild = null, hubSwap = Promise.resolve(), hubEpoch = 0, timer
              function syncHub(mode) {
                var epoch = ++hubEpoch
                hubSwap = hubSwap.then(async function () {
                  if (disposed || epoch !== hubEpoch) return
                  if (!mode) {
                    var check = await requestJson('/health')
                    if (!check.ok || disposed || epoch !== hubEpoch) return
                    mode = check.data.sessionHubMode
                  }
                  if (mode !== 'builtin') {
                    var prev = hubChild; hubChild = null
                    if (prev) await prev.dispose()
                    return
                  }
                  if (hubChild) return
                  var entry = await import(API + '/session-hub.mjs')
                  if (disposed || epoch !== hubEpoch) return
                  hubChild = ctx.plugin(Object.assign({ name: 'dsh-workspaces-session-hub' }, entry.default(require)))
                  await hubChild
                }).catch(function (err) {
                  if (!disposed) store.toast(roleText('会话中枢加载失败：', 'Session Hub failed: ') + String(err.message || err), 'error')
                })
              }
              syncHub(res.data.sessionHubMode || 'off')
              function refreshHub() {
                clearTimeout(timer)
                timer = setTimeout(function () { if (!disposed) syncHub() }, 250)
              }
              window.addEventListener('focus', refreshHub)
              var offHub = ctx.on?.('internal/plugin', function (fiber) {
                if (fiber?.runtime?.name !== 'dsh-session-hub') return
                if (fiber.uid !== null) syncHub('external')
                else refreshHub()
              })
              disposers.push(function () {
                clearTimeout(timer); window.removeEventListener('focus', refreshHub)
                if (typeof offHub === 'function') offHub()
                return hubChild?.dispose()
              })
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
                return safeRegister('sidebar.panellist', {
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
                }, GlobalSettingsSection)
              })
              if (typeof offGlobalSettings === 'function') disposers.push(offGlobalSettings)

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
