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
          mainView: 'Main View',
          spaceSettings: 'Space Settings',
          openHall: 'Open Workspace Hall',
          hallSub: 'Whitelist-isolated workspaces with independent plugins, shared MCP pool, models, multi-root sandbox, and two-layer context',
          cardCreate: 'Create Workspace',
          cardCreateDesc: 'Step wizard or quick create: bind primary & extra directories, pick whitelists and init ledger.',
          cardSelect: 'Select Workspace',
          cardSelectDesc: 'Quick launcher: inspect live running/busy/sleeping badges and switch tabs instantly.',
          cardDetails: 'Workspace Details',
          cardDetailsDesc: 'Full overview & management: ledger summary, whitelists, disk usage, clone, archive, templates & self-heal.',
          quickCreate: 'Quick Create',
          wizardCreate: 'Guided Wizard',
          importTpl: 'Import Template JSON',
          exportTpl: 'Export Sanitized Template',
          refresh: 'Refresh',
          backHall: '← Back to Hall',
          enter: 'Open Space',
          safeModeOpen: 'Open Safe Mode',
          restart: 'Restart Space',
          stopHost: 'Stop Host',
          closeTab: 'Close Tab',
          clone: 'Clone',
          rename: 'Rename',
          archive: 'Archive',
          unarchive: 'Unarchive',
          del: 'Delete',
          rollback: 'Rollback Snapshot',
          relocate: 'Relocate Directory',
          running: 'Running',
          busy: 'Task Active',
          keepalive: 'Keep-Alive',
          stopped: 'Sleeping',
          crashed: 'Crashed',
          archived: 'Archived',
          dirMissing: 'Dir Missing',
          needsReload: 'Settings saved. Reload this workspace to apply (other spaces unaffected).',
          panelError: 'This panel failed to render. Reopening its home page discards unsaved edits.',
          recoverPanel: 'Reopen home page',
          reloadNow: 'Reload Now',
          dismiss: 'Later',
          busyCloseTitle: 'Active Task Running',
          busyCloseBody: 'This workspace has an active Agent task. Keep it running in background or abort and close?',
          keepBackground: 'Run in Background',
          forceClose: 'Abort & Close',
          cancel: 'Cancel',
          save: 'Save Changes',
          saved: 'Saved & Applied',
          dirsBadge: 'Workspace Dirs',
          sessionCtxBtn: 'Session Context',
          spaceCtxTab: 'Space Mandatory Layer',
          sessionCtxTab: 'Session Layer',
          noSpaces: 'No workspaces yet. Click "Create Workspace" to start.',
          archivedGroup: 'Archived Workspaces',
          step1: '1. Name & Dirs',
          step2: '2. Templates & Whitelists',
          step3: '3. Prompt & Ledger',
          nextStep: 'Next →',
          prevStep: '← Back',
          createAndEnter: 'Create & Enter',
          viewModeNative: 'Native WebContentsView Mode',
          viewModeWebview: 'Zero-Patch WebView Mode',
          globalSettingsTitle: 'Workspaces Global Settings (dsh-workspaces)',
          patchHintTitle: 'Desktop Multi-View Patch Status',
          patchHintDesc: 'Multi-root Windows sandbox runs with zero patches. For full native desktop bridge inside spaces, run the one-click patch script (with auto-backup & rollback).',
        },
      }

      function detectLang() {
        try {
          var saved = window.localStorage && window.localStorage.getItem('dsh-workspaces/lang')
          if (saved === 'zh' || saved === 'en') return saved
          // 注意：DSH 官方 index.html 硬编码了 <html lang="en">，绝不可依赖 document.documentElement.lang！
          var navLang = (typeof navigator !== 'undefined' && navigator.language) ? String(navigator.language).toLowerCase() : 'zh'
          return navLang.indexOf('zh') === 0 ? 'zh' : 'en'
        } catch (_e) {
          return 'zh'
        }
      }

      // ── HTTP 请求封装（永远 .text() 再 parse、永远不 reject） ──────────────
      function requestJson(route, init) {
        return fetch(API + route, Object.assign({ credentials: 'same-origin' }, init || {})).then(function (res) {
          return res.text().then(function (raw) {
            var data = null
            try { data = raw ? JSON.parse(raw) : null } catch (_e) { data = null }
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
              return postJson('/pick-directory', { initialDir: initialDir || '', title: title || '选择工作目录' }).then(function (r) {
                return (r.ok && r.data && !r.data.canceled && r.data.path) ? r.data.path : null
              })
            })
          }
        } catch (_e) {}
        return postJson('/pick-directory', { initialDir: initialDir || '', title: title || '选择工作目录' }).then(function (r) {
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
                title: (opts && opts.title) || '请输入',
                description: (opts && opts.description) || '',
                placeholder: (opts && opts.placeholder) || '',
                defaultValue: (opts && opts.defaultValue != null) ? String(opts.defaultValue) : '',
                multiline: Boolean(opts && opts.multiline),
                confirmText: (opts && opts.confirmText) || '确定',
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
              h('button', { type: 'button', className: 'dshws-btn', onClick: function () { closeWith(null) } }, '取消'),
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
          '/* dsh-isolated-workspaces Fluent 2 桌面级主题自适应视觉体系（见 DESIGN_SYSTEM.md） */',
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
          '.dshws-event-strip{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:12px 16px;margin-bottom:18px;border-radius:10px;background:rgba(217,119,6,0.10);border:1px solid rgba(217,119,6,0.38);color:var(--dsw-alias-label-primary,#f3f4f6)}',
          '.dshws-cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;margin-top:16px}',
          '@media(max-width:780px){.dshws-cards{grid-template-columns:1fr}}',
          '.dshws-card{background:var(--dsw-alias-bg-layer-1,#161922);border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.16));border-radius:10px;padding:18px 20px;cursor:pointer;transition:border-color 120ms cubic-bezier(0.2,0,0,1),background-color 120ms cubic-bezier(0.2,0,0,1),box-shadow 120ms cubic-bezier(0.2,0,0,1);display:flex;align-items:flex-start;gap:14px;text-align:left;color:var(--dsw-alias-label-primary,#f3f4f6)}',
          '.dshws-card-col{flex-direction:column;align-items:stretch;gap:10px}',
          '.dshws-card:hover{border-color:rgba(59,130,246,0.55);background:var(--dsw-alias-interactive-bg-hover,rgba(148,163,184,0.09));box-shadow:0 4px 14px rgba(0,0,0,0.14)}',
          '.dshws-card-icon{width:36px;height:36px;flex-shrink:0;border-radius:8px;background:var(--dsw-alias-bg-base,#101217);border:1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.18));display:flex;align-items:center;justify-content:center;font-size:16px;font-weight:600;color:var(--dsw-alias-label-primary,#f3f4f6)}',
          '.dshws-card-body{display:flex;flex-direction:column;gap:4px;min-width:0;flex:1}',
          '.dshws-card-title{font-size:14.5px;font-weight:600;color:var(--dsw-alias-label-primary,#f3f4f6);display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
          '.dshws-card-desc{font-size:12.5px;line-height:1.55;color:var(--dsw-alias-label-secondary,#9ca3af)}',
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
          '@media(max-width:820px){.dshws-settings-grid{grid-template-columns:1fr}}',
          '.dshws-nav-item{display:flex;align-items:center;gap:8px;width:100%;min-height:34px;padding:7px 11px;border-radius:7px;border:0;background:transparent;color:var(--dsw-alias-label-secondary,#9ca3af);cursor:pointer;text-align:left;font-size:13px;transition:background-color 120ms ease,color 120ms ease}',
          '.dshws-nav-item:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(148,163,184,0.10));color:var(--dsw-alias-label-primary,#f3f4f6)}',
          '.dshws-nav-item[data-active="true"]{background:var(--dsw-alias-interactive-bg-hover,rgba(59,130,246,0.15));color:var(--dsw-alias-label-primary,#f3f4f6);font-weight:600}',
          '.dshws-row-disabled{opacity:0.55;cursor:not-allowed}',
          '/* Q2 + Q8：近似独立 DSH 模式不再隐藏空间左侧边栏上半部分（插件 / 插件市场 / 连接器 / 自动化任务 / 更多 / 左下角设置全部自然展示且仅对本空间生效） */',
        ].join('\n')
        var el = document.createElement('style')
        el.id = STYLE_ID
        el.textContent = css
        document.head.appendChild(el)
        return function () { el.remove() }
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
        store.toast('正在重启空间 Host 并切换到新视图...', 'info')
        if (spId && window.dshWorkspaceTabs && typeof window.dshWorkspaceTabs.requestReload === 'function') {
          try {
            window.dshWorkspaceTabs.requestReload(spId)
            return
          } catch (_e) {}
        }
        void postJson('/space-reload', {}).then(function (r) {
          if (!r.ok) {
            store.toast(r.error || '重载空间失败，请返回主界面重试', 'error')
          }
        })
      }

      function reloadSpaceById(spaceId) {
        if (!spaceId) return Promise.resolve()
        store.toast('正在重启空间 Host...', 'info')
        return postJson('/spaces/reload', { id: spaceId }).then(function (r) {
          if (!r.ok) {
            store.toast('重启失败: ' + r.error, 'error')
            return r
          }
          var rt = r.data && r.data.runtime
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
            if (!hydratedRunningTabs) {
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
          } else if (!light) store.toast(sRes.error || '空间列表格式错误', 'error')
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
        store.toast((opts.safeMode ? '[Safe Mode] ' : '') + 'Starting workspace...', 'info')
        return postJson('/spaces/start', { id: spaceId, safeMode: Boolean(opts.safeMode) }).then(function (res) {
          if (!res.ok) {
            store.toast('启动失败: ' + res.error, 'error')
            return res
          }
          var rt = res.data.runtime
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
            store.toast('关闭失败: ' + res.error, 'error')
            return
          }
          var nextTabs = store.state.openTabs.filter(function (x) { return x.id !== spaceId })
          var wasActive = store.state.activeTabId === spaceId
          var nextActive = wasActive ? 'main' : store.state.activeTabId
          store.set({ openTabs: nextTabs, activeTabId: nextActive, busyConfirm: null })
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

        if (st.switcherOpen) {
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
                      h('span', { className: 'dshws-badge dshws-badge-isolated', style: { fontSize: 10, padding: '1px 6px' } }, '隔离'),
                    h('button', {
                      type: 'button',
                      className: 'dshws-switcher-close',
                      style: { opacity: 0.85 },
                      title: '重载空间 Host',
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
                        st.lang === 'zh' ? '暂无工作空间，请点击下方进入大厅创建' : 'No workspaces yet')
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
                            ? h('span', { className: 'dshws-badge dshws-badge-isolated', style: { fontSize: 10, padding: '1px 6px' } }, '隔离')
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
                          st.lang === 'zh' ? '点击直接启动空间' : 'Click to launch'))
                      }
                      sleeping.forEach(function (sp) {
                        var missing = sp.dirHealth && !sp.dirHealth.ok
                        items.push(h('div', {
                          key: 'sleep-' + sp.id,
                          className: 'dshws-switcher-row',
                          title: missing ? '绑定目录丢失，点击前往重新定位' : ('点击直接启动工作空间「' + sp.name + '」'),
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
                            missing ? '目录缺失' : '▶ 启动')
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
                h('h3', { style: { margin: '0 0 8px', fontSize: 16 } }, (hasSched && !act.busy ? '存在运行中的定时任务' : t('busyCloseTitle')) + ' · ' + bc.name),
                h('p', { style: { margin: '0 0 10px', fontSize: 13, color: 'var(--dsw-alias-label-secondary,#9ca3af)', lineHeight: 1.55 } },
                  hasSched
                    ? '该工作空间当前存在后台任务或已启用的定时任务，直接关闭会导致任务中断或定时任务暂停执行。'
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
                  act.activeTurns > 0 && h('div', null, '• 正在进行的对话回合：' + act.activeTurns + ' 个'),
                  jobList.length > 0 && h('div', null, '• 活跃后台任务（' + jobList.length + '）：' + jobList.slice(0, 3).map(function (j) { return j.label }).join('、')),
                  schedList.length > 0 && h('div', null, '• 已启用定时任务（' + schedList.length + '）：' + schedList.slice(0, 3).map(function (s) { return s.title }).join('、'))
                ),
                h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' } },
                  h('button', { type: 'button', className: 'dshws-btn', onClick: function () { store.set({ busyConfirm: null }) } }, '取消（不关闭）'),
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
                  }, '强制中断并关闭')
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
          els.push(h('div', { key: 'toast', className: 'dshws-toast' }, st.toast.msg))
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
            setErrText('当前桌面端未暴露 dshDesktop.browser 租约接口，可点击下方按钮在系统浏览器中打开，或先安装 WebContentsView 补丁。')
            return
          }

          var acquireTimer = setTimeout(function () {
            cancelled = true
            setPhase('error')
            setErrText('申请空间视图租约超时，请重新加载')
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
              setErrText('获取空间视图租约失败（返回空租约）')
              return
            }
            activeLease = res.lease
            setLeaseInfo(res)
            setPhase('loading')
          }).catch(function (err) {
            clearTimeout(acquireTimer)
            if (!cancelled) {
              setPhase('error')
              setErrText('申请空间视图租约失败: ' + String(err && err.message ? err.message : err))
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
            setErrText('空间页面加载超时（请检查是否有异常插件阻塞前端启动，可点击「安全模式打开」排查）')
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
                  setErrText('导航空间 URL 失败: ' + String(err && err.message ? err.message : err))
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
            setErrText('空间视图加载失败 (' + (ev ? (ev.errorCode + ': ' + ev.errorDescription) : 'unknown') + ')')
          }

          function onCrashed() {
            clearTimeout(loadTimeout)
            setPhase('error')
            setErrText('空间渲染进程意外崩溃')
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
          store.toast('正在重启空间 Host 并加载最新插件配置...', 'info')
          void postJson('/spaces/reload', { id: tab.id, safeMode: Boolean(tab.safeMode) }).then(function (r) {
            if (!r.ok) {
              setPhase('error')
              setErrText('重启空间失败: ' + r.error)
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
              title: '重启空间 Host 并重新加载最新勾选的插件',
              onClick: reloadSpaceHost,
            }, '↻ 重载空间'),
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
            h('div', { style: { fontSize: 15, fontWeight: 600 } }, '正在加载工作空间「' + tab.name + '」...'),
            h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, '独立 Host 已就绪 (' + (tab.origin || '') + ')，正在完成安全鉴权与界面初始化'),
            h('div', { style: { display: 'flex', gap: 8, marginTop: 6 } },
              h('button', { type: 'button', className: 'dshws-btn', onClick: function () { activateTab('main') } }, '← 先返回主界面'),
              h('button', { type: 'button', className: 'dshws-btn', onClick: function () { void openSpaceTab(tab.id, { safeMode: true }) } }, t('safeModeOpen'))
            )
          ),

          phase === 'error' && h('div', { className: 'dshws-space-state-mask' },
            h('div', { style: { fontSize: 16, fontWeight: 700, color: '#ef4444' } }, '工作空间视图未能正常显示'),
            h('div', { style: { fontSize: 13, maxWidth: 520, color: 'var(--dsw-alias-label-secondary,#9ca3af)', lineHeight: 1.6 } }, errText),
            h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center', marginTop: 8 } },
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-primary', onClick: reloadView }, '重新加载'),
              h('button', { type: 'button', className: 'dshws-btn', onClick: function () { void openSpaceTab(tab.id, { safeMode: true }) } }, t('safeModeOpen')),
              h('button', { type: 'button', className: 'dshws-btn', onClick: function () { activateTab('main') } }, '← 返回主界面')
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
        var emptyText = props.emptyText || '暂无可选项'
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
            h('div', { style: { fontSize: 13, fontWeight: 600 } }, title + '（已选 ' + selected.length + ' / 共 ' + items.length + '）'),
            h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
              h('input', {
                className: 'dshws-input',
                style: { width: 170, height: 26, padding: '3px 8px', fontSize: 12 },
                placeholder: '搜索过滤...',
                value: kw,
                onChange: function (e) { setKw(e.target.value) },
              }),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: selectAllVisible }, '全选'),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: clearAll }, '清空')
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
            normalized.push({ id: sid, name: sid, title: sid, description: '（主界面当前未安装此插件）', source: sid.indexOf('@deepseek-ai/') === 0 ? 'official' : 'community', installedInMain: false })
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
              (props.title || '插件白名单（含官方系统插件与社区/自制插件，未勾选插件不会加载）') + ' · 已选 ' + selected.length + ' / ' + normalized.length),
            props.extraAction || null
          ),

          // 分类筛选栏 + 搜索框 + 快捷操作
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 } },
            h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
              [
                { id: 'all', label: '全部 (' + normalized.length + ')' },
                { id: 'official', label: '官方系统插件 (' + officialCount + ')' },
                { id: 'community', label: '社区与自制 (' + communityCount + ')' },
                { id: 'selected', label: '已勾选 (' + selected.length + ')' },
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
                placeholder: '按插件名 / 包名 / 说明搜索...',
                value: kw,
                onChange: function (e) { setKw(e.target.value) },
              }),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: selectMainOfficial }, '勾选主界面官方插件'),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: selectVisible }, '全选当前'),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: clearVisible }, '清空当前')
            )
          ),

          // 宽敞单列列表（一行一个独立大选项：第一行名字 + 来源标，第二行说明）
          visible.length === 0
            ? h('div', { style: { padding: '20px 12px', textAlign: 'center', fontSize: 12.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, '当前筛选下没有匹配的插件')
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
                        h('span', { className: 'dshws-badge ' + (isOfficial ? 'dshws-tag-official' : 'dshws-tag-community') }, isOfficial ? '官方系统' : '社区/自制'),
                        p.installedInMain && p.mainEnabled !== false && h('span', { className: 'dshws-badge dshws-tag-main' }, '主界面已启用'),
                        p.installedInMain && p.mainEnabled === false && h('span', { className: 'dshws-badge dshws-badge-warn' }, '主界面已装未启用（可单连）'),
                        p.title !== p.id && h('span', { className: 'dshws-plugin-pkg' }, p.id)
                      ),
                      h('div', { className: 'dshws-plugin-desc' },
                        p.description || (isOfficial ? 'DeepSeek Harness 官方内置可选功能包。' : '暂无功能说明。'))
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
              '模型白名单（已选 ' + selected.length + ' / 共发现 ' + models.length + ' 个模型；不选则暂不限制）'),
            h('div', { style: { display: 'flex', gap: 6 } },
              h('input', {
                className: 'dshws-input',
                style: { width: 190, height: 28, padding: '4px 8px', fontSize: 12 },
                placeholder: '搜索 provider / 模型名...',
                value: search,
                onChange: function (e) { setSearch(e.target.value) },
              }),
              selected.length > 0 && h('button', {
                type: 'button',
                className: 'dshws-btn dshws-btn-sm',
                onClick: function () {
                  props.onChange({ allowed: [], defaultModel: null, allowSubagentOtherModels: false, subagentAllowedModels: [] })
                },
              }, '清空')
            )
          ),

          groupNames.length === 0
            ? h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)', padding: '8px 0' } },
                models.length === 0 ? '未自动探测到模型（可在下方手动输入 provider/model 添加，或先在主界面设置配置模型提供方）' : '没有匹配搜索条件的模型')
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
                      }, '全选/反选本组')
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
                            title: isDef ? '当前默认回退模型' : '设为默认回退模型',
                            style: { marginLeft: 4, border: 0, background: 'transparent', cursor: 'pointer', color: isDef ? '#facc15' : '#9ca3af', fontSize: 11, padding: '0 2px' },
                            onClick: function () {
                              props.onChange({ allowed: selected, defaultModel: item.key, allowSubagentOtherModels: allowSubagentOther, subagentAllowedModels: subagentSelected })
                            },
                          }, isDef ? '★默认' : '☆')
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
              placeholder: '手动添加模型（格式：provider/modelId，如 easy-cliproxyapi/claude-sonnet-4）',
              value: manual,
              onChange: function (e) { setManual(e.target.value) },
              onKeyDown: function (e) { if (e.key === 'Enter') { e.preventDefault(); addManualModel() } },
            }),
            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: addManualModel }, '＋ 添加')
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
              h('span', null, '允许主模型调用子代理时使用自己以外的模型（从本空间模型白名单中选择）')
            ),
            h('div', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)', marginTop: 4 } },
              allowSubagentOther
                ? (selected.length === 0
                    ? '请先在上方至少勾选 1 个空间白名单模型；勾选后主模型即可为子代理选择这些模型。'
                    : '已启用：主模型调派子代理时，可在下方勾选的白名单子集里自由指定子代理模型（严禁越权出白名单）。')
                : '未勾选：子代理默认强制沿用当前主对话所使用的模型。'),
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
          title: '隔离模式：MCP 与插件完全单开、零业务进程共享',
        }, compact ? '隔离' : '🛡 隔离模式')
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
          h('div', { style: { fontSize: 12.5, fontWeight: 600 } }, props.title || '工作空间运行模式'),
          h('div', { className: 'dshws-mode-grid' },
            h('button', {
              type: 'button',
              className: 'dshws-mode-card',
              'data-active': mode === 'normal' ? 'true' : 'false',
              onClick: function () { if (typeof props.onChangeMode === 'function') props.onChangeMode('normal') },
            },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 } },
                h('strong', { style: { fontSize: 13 } }, '普通模式（默认）'),
                h('span', { className: 'dshws-badge' }, '省资源 · 混合共享')
              ),
              h('div', { style: { fontSize: 11.5, lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                '复用主界面共享 MCP 池、分层只读凭据与轻量插件软链，低内存秒开，同时支持空间独占扩展。')
            ),
            h('button', {
              type: 'button',
              className: 'dshws-mode-card',
              'data-active': mode === 'isolated' ? 'true' : 'false',
              'data-isolated': 'true',
              onClick: function () { if (typeof props.onChangeMode === 'function') props.onChangeMode('isolated') },
            },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 } },
                h('strong', { style: { fontSize: 13 } }, '🛡 隔离模式'),
                h('span', { className: 'dshws-badge dshws-badge-isolated' }, '完全单开 · 零共享进程')
              ),
              h('div', { style: { fontSize: 11.5, lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                '所有 MCP 与插件完全独立单开，不共享任何业务进程；凭据与代码物理断连，默认不写入主界面插件配置（可随时按需手动同步）。')
            )
          ),

          mode === 'isolated' && h('div', { className: 'dshws-adv-box' },
            h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
              h('button', {
                type: 'button',
                className: 'dshws-btn dshws-btn-sm',
                style: { border: 0, background: 'transparent', padding: '2px 4px', fontWeight: 600 },
                onClick: function () { setOpenAdv(!openAdv) },
              }, (openAdv ? '▾ ' : '▸ ') + '隔离模式高级选项（折叠）'),
              h('span', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } },
                opts.credentialsPolicy === 'isolated-snapshot' ? '凭据断连' : '分层凭据',
                ' · ', opts.physicalCopyAssets ? '物理复制' : '软链复用',
                ' · ', opts.smartConflictAvoidance ? '智能防冲突' : '原始端口',
                ' · ', opts.inheritPluginConfigsOnCreate ? '创建即同步插件配置' : '插件配置默认留白'
              )
            ),
            openAdv && h('div', { style: { display: 'flex', flexDirection: 'column', gap: 9, paddingTop: 6, borderTop: '1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.16))', fontSize: 12.5 } },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' } },
                h('div', null,
                  h('div', { style: { fontWeight: 600 } }, '1. 凭据隔离策略'),
                  h('div', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, '默认极致断连：运行期绝不读取或监听主界面 .credentials.yaml')
                ),
                h('select', {
                  className: 'dshws-select',
                  style: { width: 220 },
                  value: opts.credentialsPolicy,
                  onChange: function (e) { patchOpt({ credentialsPolicy: e.target.value }) },
                },
                  h('option', { value: 'isolated-snapshot' }, '极致断连（仅空间私有快照 · 默认）'),
                  h('option', { value: 'layered-ro' }, '分层只读回退主界面凭据')
                )
              ),
              h('label', { style: { display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer' } },
                h('input', { type: 'checkbox', checked: opts.initialCredentialsSnapshot, onChange: function (e) { patchOpt({ initialCredentialsSnapshot: e.target.checked }) } }),
                h('span', null, h('strong', null, '2. 创建时自动拍一次主界面凭据快照'), '（默认开启，保证创建后立即可用模型；取消勾选则为纯空凭据）')
              ),
              h('label', { style: { display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer' } },
                h('input', { type: 'checkbox', checked: opts.physicalCopyAssets, onChange: function (e) { patchOpt({ physicalCopyAssets: e.target.checked }) } }),
                h('span', null, h('strong', null, '3. 彻底物理复制插件、Skills 与轻量工具'), '（默认开启，100% 免疫主界面插件升级或卸载；取消勾选则改用轻量软链）')
              ),
              h('label', { style: { display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer' } },
                h('input', { type: 'checkbox', checked: opts.smartConflictAvoidance, onChange: function (e) { patchOpt({ smartConflictAvoidance: e.target.checked }) } }),
                h('span', null, h('strong', null, '4. 智能冲突避让'), '（默认开启：自动隔离 playwright 浏览器目录，并为 opencode-pool 等分配 18800+ 独立端口并改写 baseURL）')
              ),
              h('label', { style: { display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer' } },
                h('input', { type: 'checkbox', checked: opts.inheritPluginConfigsOnCreate, onChange: function (e) { patchOpt({ inheritPluginConfigsOnCreate: e.target.checked }) } }),
                h('span', null, h('strong', null, '5. 创建时自动继承主界面插件配置与 plugin-data'), '（默认关闭留白；需要时推荐在空间设置里按需手动勾选同步）')
              ),
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' } },
                h('div', null,
                  h('div', { style: { fontWeight: 600 } }, '6. 管理控制面范围'),
                  h('div', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, '精简模式将禁用大厅实时硬件遥测与跨空间委托，仅保留启停与重载')
                ),
                h('select', {
                  className: 'dshws-select',
                  style: { width: 220 },
                  value: opts.controlPlaneScope,
                  onChange: function (e) { patchOpt({ controlPlaneScope: e.target.value }) },
                },
                  h('option', { value: 'full' }, '完整控制面（遥测/托盘/委托 · 默认）'),
                  h('option', { value: 'minimal' }, '精简控制面（仅启停与重载）')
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
            store.toast('请至少勾选一个要同步配置的插件', 'error')
            return
          }
          if (!syncCordis && !syncData) {
            store.toast('请至少勾选一项同步内容（插件设置 或 plugin-data）', 'error')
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
              store.toast('同步插件配置失败: ' + r.error, 'error')
              return
            }
            var d = r.data || {}
            var cCnt = (d.syncedCordisIds && d.syncedCordisIds.length) || 0
            var dCnt = (d.syncedDataIds && d.syncedDataIds.length) || 0
            store.toast('已同步 ' + cCnt + ' 项 Cordis 插件设置、' + dCnt + ' 个 plugin-data 目录（共 ' + (d.filesCopied || 0) + ' 个文件，隔离端口已自动保护）')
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
              h('strong', { style: { fontSize: 15 } }, '从主界面按需同步插件配置'),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: props.onClose }, '×')
            ),
            h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)', marginBottom: 12, lineHeight: 1.55 } },
              '隔离模式默认不写入主界面插件配置。勾选下方需要同步的插件与内容后执行一次性快照拷贝；本空间已分配的防冲突端口（如 opencode-pool 独立端口）将自动保留，绝不会被主界面覆写。'),
            h('div', { style: { display: 'flex', gap: 16, flexWrap: 'wrap', padding: '8px 10px', borderRadius: 8, background: 'var(--dsw-alias-bg-base,#101217)', marginBottom: 10, fontSize: 12.5 } },
              h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' } },
                h('input', { type: 'checkbox', checked: syncCordis, onChange: function (e) { setSyncCordis(e.target.checked) } }),
                h('span', null, '同步插件设置（cordis.patch.yml）')
              ),
              h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' } },
                h('input', { type: 'checkbox', checked: syncData, onChange: function (e) { setSyncData(e.target.checked) } }),
                h('span', null, '同步插件数据目录（plugin-data）')
              )
            ),
            h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, fontSize: 12 } },
              h('span', { style: { color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, '已选 ' + selected.length + ' / ' + items.length + ' 个插件'),
              h('div', { style: { display: 'flex', gap: 6 } },
                h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { setSelected(items.map(function (x) { return x.id })) } }, '全选'),
                h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { setSelected([]) } }, '清空')
              )
            ),
            loading
              ? h('div', { style: { padding: 18, textAlign: 'center', fontSize: 12.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, '正在扫描主界面可同步插件配置...')
              : items.length === 0
                ? h('div', { style: { padding: 18, textAlign: 'center', fontSize: 12.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, '当前空间白名单中暂无可同步的第三方插件')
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
                          it.hasCordisConfig && h('span', { className: 'dshws-badge dshws-tag-main' }, '有 Cordis 设置'),
                          it.hasPluginData && h('span', { className: 'dshws-badge dshws-tag-official' }, '有数据 (' + it.pluginDataFiles + ')'),
                          !it.hasCordisConfig && !it.hasPluginData && h('span', { className: 'dshws-badge' }, '主界面无配置'),
                          it.assignedPort && h('span', { className: 'dshws-badge dshws-badge-isolated' }, '端口 ' + it.assignedPort + ' 已保护')
                        )
                      )
                    })
                  ),
            h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8 } },
              h('button', { type: 'button', className: 'dshws-btn', onClick: props.onClose }, '取消'),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-primary', disabled: submitting || loading, onClick: doSync }, submitting ? '同步中...' : '确认同步选中项')
            )
          )
        )
      }

      // ── 模板全维度摘要格式化助手 ──────────────────────────────────────────
      function formatTemplateSummary(tpl) {
        if (!tpl || typeof tpl !== 'object') return ''
        var parts = []
        if (tpl.isolationMode === 'isolated') parts.push('隔离模式')
        parts.push('插件 ' + ((tpl.plugins && tpl.plugins.length) || 0))
        parts.push('组 ' + ((tpl.allowedGroups && tpl.allowedGroups.length) || 0))
        parts.push('模型 ' + ((tpl.models && tpl.models.allowed && tpl.models.allowed.length) || 0))
        var skCount = (tpl.allowedSkills && tpl.allowedSkills.length) || 0
        if (skCount > 0) parts.push('Skills ' + skCount)
        var ltCount = (tpl.allowedLocalTools && tpl.allowedLocalTools.length) || 0
        if (ltCount > 0) parts.push('轻量工具 ' + ltCount)
        var sdCount = (tpl.sharedPluginData && tpl.sharedPluginData.length) || 0
        if (sdCount > 0) parts.push('共享数据 ' + sdCount)
        var blkCount = (tpl.context && tpl.context.mandatoryBlocks && tpl.context.mandatoryBlocks.length) || 0
        if (blkCount > 0) parts.push('必注块 ' + blkCount)
        var envCount = tpl.env ? Object.keys(tpl.env).length : 0
        if (envCount > 0) parts.push('环境变量 ' + envCount)
        if (tpl.appSettings && (tpl.appSettings.cordisOutsideYaml || (tpl.appSettings.presetFileCount || 0) > 0)) {
          parts.push('含独立App设置')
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
          store.toast('已套用模板「' + tpl.name + '」，后续步骤全部配置已自动填入，可微调或直接创建')
        }

        // 将当前向导全维度配置保存为一个新的用户自有模板
        function saveCurrentAsTemplate() {
          void store.prompt({
            owner: 'hall',
            title: '将当前配置存为模板',
            description: '将当前向导里的全部设置保存为模板，下次创建工作空间时可直接选用。',
            placeholder: '输入模板名称',
            defaultValue: name.trim() ? (name.trim() + '模板') : (tplRef || ''),
            confirmText: '保存模板',
          }).then(function (tplName) {
            if (!tplName || !tplName.trim()) return
            void postJson('/templates/save', {
              name: tplName.trim(),
              template: {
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
              if (!r.ok) { store.toast('保存模板失败: ' + r.error, 'error'); return }
              setTplRef(tplName.trim())
              store.toast('模板「' + tplName.trim() + '」已保存')
              void refreshMainData()
            })
          })
        }

        function deleteSavedTemplate(tplName) {
          if (!tplName) return
          if (!window.confirm('确定删除工作空间模板「' + tplName + '」？')) return
          void postJson('/templates/delete', { name: tplName }).then(function (r) {
            if (!r.ok) { store.toast('删除模板失败: ' + r.error, 'error'); return }
            if (tplRef === tplName) resetToBlankDefaults()
            store.toast('已删除模板「' + tplName + '」')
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
          setSelGroups(allGroups.filter(function (g) { return hidden.indexOf(g) === -1 }))
          store.toast('已从工具门控导入「' + extTpl.name + '」的工具勾选（可点击「存为新模板」保存）')
        }

        var isTemplateMode = Boolean(props && props.templateMode)

        function doCreate() {
          if (isTemplateMode) {
            if (!name.trim()) {
              store.toast('请先填写模板名称', 'error')
              return
            }
            setSubmitting(true)
            var tplPayload = {
              name: name.trim(),
              template: {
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
                store.toast('保存模板失败: ' + res.error, 'error')
                return
              }
              store.toast('通用模板「' + name.trim() + '」已保存，创建工作空间时可直接选用！', 'info')
              void refreshMainData().then(function () {
                if (typeof props.onBack === 'function') props.onBack()
              })
            })
            return
          }
          if (!name.trim() || !primaryDir.trim()) {
            store.toast('请先填写工作空间名称与主工作目录', 'error')
            return
          }
          setSubmitting(true)
          var cleanExtras = extraDirs.map(function (l) { return String(l || '').trim() }).filter(Boolean)
          var payload = {
            name: name.trim(),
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
              store.toast('创建失败: ' + res.error, 'error')
              return
            }
            store.toast('工作空间已创建，正在启动...', 'info')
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
            h('label', { style: { display: 'block', fontSize: 12.5, fontWeight: 600 } }, '使用工作空间模板（可选）'),
            h('div', { className: 'dshws-input-row' },
              h('select', {
                className: 'dshws-select',
                value: tplRef,
                onChange: function (e) {
                  var pickedName = e.target.value
                  if (!pickedName) {
                    resetToBlankDefaults()
                    store.toast('已切换为不使用模板（恢复空白默认配置）')
                    return
                  }
                  var found = myTemplates.find(function (x) { return x.name === pickedName })
                  if (found) applySavedTemplate(found)
                },
              },
                h('option', { value: '' }, myTemplates.length > 0 ? '不使用模板（空白默认）' : '暂无已保存模板（可在空间详情页点击「存为模板」）'),
                myTemplates.map(function (tpl) {
                  var suffix = tpl.sourceSpaceName ? (' · 来自「' + tpl.sourceSpaceName + '」') : ''
                  return h('option', { key: tpl.name, value: tpl.name }, tpl.name + suffix + '（' + formatTemplateSummary(tpl) + '）')
                })
              ),
              tplRef && h('button', {
                type: 'button',
                className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                onClick: function () { deleteSavedTemplate(tplRef) },
              }, '删除此模板')
            ),
            selectedTplObj && h('div', { style: { fontSize: 12, lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary,#9ca3af)', display: 'flex', flexDirection: 'column', gap: 5 } },
              h('div', null, '✓ 后续步骤的全部设置已由模板「' + selectedTplObj.name + '」自动顶替（' + formatTemplateSummary(selectedTplObj) + '）。填好名称与目录后可直接创建，或点下一步对任意配置继续微调。'),
              tplAppSettings && h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer', color: 'var(--dsw-alias-label-primary,#e5e7eb)' } },
                h('input', { type: 'checkbox', checked: includeTplAppSettings, onChange: function (e) { setIncludeTplAppSettings(e.target.checked) } }),
                h('span', null, '同时套用模板里的空间独立 App 设置与 Agent 预设（' + (tplAppSettings.presetFileCount || 0) + ' 个预设文件）')
              )
            )
          )
        }

        return h('div', { className: 'dshws-hall' },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 18 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 10 } },
              h('button', { type: 'button', className: 'dshws-btn', onClick: props.onBack }, t('backHall')),
              h('h2', { style: { margin: 0, fontSize: 18 } }, isTemplateMode ? '创建通用工作空间模板' : t('cardCreate')),
              isTemplateMode && h('span', { className: 'dshws-badge dshws-tag-official' }, '仅保存为模板 · 不创建空间')
            ),
            !isTemplateMode && h('div', { style: { display: 'flex', gap: 8 } },
              h('button', { type: 'button', className: 'dshws-btn ' + (mode === 'wizard' ? 'dshws-btn-primary' : ''), onClick: function () { setMode('wizard') } }, t('wizardCreate')),
              h('button', { type: 'button', className: 'dshws-btn ' + (mode === 'quick' ? 'dshws-btn-primary' : ''), onClick: function () { setMode('quick') } }, t('quickCreate'))
            )
          ),

          (!isTemplateMode && mode === 'quick')
            ? h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 740 } },
                renderTemplatePickerCard(),
                h(IsolationModeEditor, {
                  isolationMode: isolationMode,
                  isolationOptions: isolationOptions,
                  onChangeMode: setIsolationMode,
                  onChangeOptions: setIsolationOptions,
                }),
                h('div', null,
                  h('label', { style: { display: 'block', fontSize: 12.5, marginBottom: 5 } }, '空间名称 *'),
                  h('input', { className: 'dshws-input', placeholder: '例如：逆向工程 / 前端重构', value: name, onChange: function (e) { setName(e.target.value) } })
                ),
                h('div', null,
                  h('label', { style: { display: 'block', fontSize: 12.5, marginBottom: 5 } }, '主工作目录（绝对路径）*'),
                  h('div', { className: 'dshws-input-row' },
                    h('input', { className: 'dshws-input', placeholder: '例如：D:\\work\\my-project', value: primaryDir, onChange: function (e) { setPrimaryDir(e.target.value) } }),
                    h('button', {
                      type: 'button',
                      className: 'dshws-btn',
                      onClick: function () {
                        void pickDirectory(primaryDir, '选择主工作目录').then(function (p) { if (p) setPrimaryDir(p) })
                      },
                    }, '📁 选择文件夹')
                  )
                ),
                h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                  h('button', { type: 'button', className: 'dshws-btn', onClick: function () { setMode('wizard'); setStep(2) } }, '去分步向导微调配置 →'),
                  h('button', { type: 'button', className: 'dshws-btn dshws-btn-primary', disabled: submitting, onClick: doCreate }, tplRef ? ('✓ 按模板「' + tplRef + '」立即创建') : t('createAndEnter'))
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
                  tplRef && h('span', { className: 'dshws-badge dshws-tag-main', style: { marginLeft: 'auto' } }, '当前模板：' + tplRef)
                ),

                step === 1 && h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } },
                  renderTemplatePickerCard(),
                  h(IsolationModeEditor, {
                    isolationMode: isolationMode,
                    isolationOptions: isolationOptions,
                    onChangeMode: setIsolationMode,
                    onChangeOptions: setIsolationOptions,
                  }),
                  h('div', null,
                    h('label', { style: { display: 'block', fontSize: 12.5, marginBottom: 5 } }, isTemplateMode ? '模板名称 *' : '工作空间名称 *'),
                    h('input', {
                      className: 'dshws-input',
                      placeholder: isTemplateMode ? '例如：通用研发模板 / 游戏模组模板' : '例如：逆向分析空间',
                      value: name,
                      onChange: function (e) { setName(e.target.value) },
                    })
                  ),
                  !isTemplateMode && h('div', null,
                    h('label', { style: { display: 'block', fontSize: 12.5, marginBottom: 5 } }, '主工作目录（cwd + 台账归属）*'),
                    h('div', { className: 'dshws-input-row' },
                      h('input', { className: 'dshws-input', placeholder: 'D:\\work\\main-repo', value: primaryDir, onChange: function (e) { setPrimaryDir(e.target.value) } }),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn',
                        onClick: function () {
                          void pickDirectory(primaryDir, '选择主工作目录').then(function (p) { if (p) setPrimaryDir(p) })
                        },
                      }, '📁 选择文件夹')
                    )
                  ),
                  !isTemplateMode && h('div', null,
                    h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 } },
                      h('label', { style: { fontSize: 12.5 } }, '附加工作目录（全部平等可读写，自动合并 AGENTS.md）'),
                      h('div', { style: { display: 'flex', gap: 6 } },
                        h('button', {
                          type: 'button',
                          className: 'dshws-btn dshws-btn-sm',
                          onClick: function () {
                            void pickDirectory(primaryDir, '选择附加工作目录').then(function (p) {
                              if (p && extraDirs.indexOf(p) === -1) setExtraDirs(extraDirs.concat([p]))
                            })
                          },
                        }, '📁 浏览并添加'),
                        h('button', {
                          type: 'button',
                          className: 'dshws-btn dshws-btn-sm',
                          onClick: function () { setExtraDirs(extraDirs.concat([''])) },
                        }, '＋ 手动新增一行')
                      )
                    ),
                    extraDirs.length === 0
                      ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)', padding: '6px 0' } }, '未添加附加目录（可点右侧按钮快速选择文件夹）')
                      : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                          extraDirs.map(function (dirVal, idx) {
                            return h('div', { key: idx, className: 'dshws-input-row' },
                              h('input', {
                                className: 'dshws-input',
                                placeholder: '附加工作目录绝对路径',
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
                                  void pickDirectory(dirVal || primaryDir, '选择附加工作目录').then(function (p) {
                                    if (!p) return
                                    var next = extraDirs.slice()
                                    next[idx] = p
                                    setExtraDirs(next)
                                  })
                                },
                              }, '📁 选择'),
                              h('button', {
                                type: 'button',
                                className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                                onClick: function () {
                                  setExtraDirs(extraDirs.filter(function (_x, i) { return i !== idx }))
                                },
                              }, '×')
                            )
                          })
                        )
                  ),
                  h('div', { style: { display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' } },
                    h('label', { style: { fontSize: 12.5 } }, '同主目录台账模式：'),
                    h('select', { className: 'dshws-select', style: { width: 280 }, value: ledgerMode, onChange: function (e) { setLedgerMode(e.target.value) } },
                      h('option', { value: 'shared-primary' }, '默认共享主目录台账'),
                      h('option', { value: 'isolated-subdir' }, '为本空间指定独立台账子目录（完全分家）')
                    )
                  )
                ),

                step === 2 && h('div', { style: { display: 'flex', flexDirection: 'column', gap: 18 } },
                  h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 } },
                    h('span', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                      tplRef ? ('当前正基于模板「' + tplRef + '」微调白名单，所有改动仅作用于本次新空间（也可点右侧另存为新模板）。') : '挑选本空间允许启用的白名单项（未入选的插件不会加载）：'),
                    h('div', { style: { display: 'flex', gap: 6 } },
                      h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: saveCurrentAsTemplate }, '💾 将当前配置存为模板'),
                      extTemplates.length > 0 && h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm',
                        onClick: function () { setShowExtTpls(!showExtTpls) },
                      }, (showExtTpls ? '收起' : '从工具门控导入 (' + extTemplates.length + ')'))
                    )
                  ),
                  showExtTpls && extTemplates.length > 0 && h('div', { style: { padding: 10, borderRadius: 8, background: 'var(--dsw-alias-bg-base,#111318)', border: '1px dashed var(--dsw-alias-border-l2,rgba(255,255,255,0.12))' } },
                    h('div', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)', marginBottom: 6 } }, '外部插件（工具可见性门控）中的已有模板（只读引用，点击仅导入其 MCP 勾选）：'),
                    h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6 } },
                      extTemplates.map(function (et) {
                        return h('button', {
                          key: et.name,
                          type: 'button',
                          className: 'dshws-btn dshws-btn-sm',
                          onClick: function () { importFromToolGateTemplate(et) },
                        }, '导入：' + et.name)
                      })
                    )
                  ),

                  h(ChecklistSelector, {
                    title: 'MCP 白名单（L2，全局未接入项置灰）',
                    items: ((st.catalog.mcp && st.catalog.mcp.servers) || []).map(function (srv) {
                      return {
                        id: srv.groupId,
                        label: srv.server,
                        disabled: !srv.connected,
                        tag: srv.connected ? (srv.toolCount + ' 工具') : '全局未接入',
                      }
                    }),
                    selected: selGroups,
                    onChange: setSelGroups,
                    emptyText: '当前主界面未接入任何 MCP 服务器',
                  }),

                  isolationMode === 'isolated' && h('div', { style: { padding: '9px 12px', borderRadius: 8, background: 'rgba(139,92,246,0.10)', border: '1px solid rgba(139,92,246,0.35)', fontSize: 12, lineHeight: 1.55, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                    '🛡 隔离模式提示：下方勾选的第三方插件与依赖将物理复制到本空间（默认不写入主界面插件配置；如启用端口冲突插件会自动分配 18800+ 独立端口）。'),
                  h(PluginCardSelector, {
                    title: '插件白名单（支持官方系统插件与社区/自制插件，未入选插件不会加载）',
                    plugins: st.catalog.plugins || [],
                    selected: selPlugins,
                    onChange: setSelPlugins,
                  }),

                  h(ChecklistSelector, {
                    title: 'Skills 白名单（不勾选则暂不限制）',
                    items: (st.catalog.skills || []).map(function (sk) {
                      var n = typeof sk === 'string' ? sk : sk.name
                      return { id: n, label: n, desc: sk.description || '', tag: sk.source || '' }
                    }),
                    selected: selSkills,
                    onChange: setSelSkills,
                    emptyText: '未检测到已安装的 Skills',
                  }),

                  h(ChecklistSelector, {
                    title: '轻量 JS 扩展工具白名单（零重启热生效）',
                    items: (st.catalog.localTools || []).map(function (lt) {
                      return { id: lt.name, label: lt.name, desc: lt.description || '' }
                    }),
                    selected: selLocalTools,
                    onChange: setSelLocalTools,
                    emptyText: '主界面轻量工具库暂无工具',
                  }),

                  h(ChecklistSelector, {
                    title: '高级：共享主界面 plugin-data 数据目录（按插件勾选）',
                    items: (st.catalog.plugins || [])
                      .filter(function (p) { return p && p.source !== 'official' && p.id !== PLUGIN_ID && p.id !== 'dsh-workspaces' })
                      .map(function (p) {
                        var isBridged = (st.catalog.bridgeManagedPlugins || []).indexOf(p.id) >= 0
                        return {
                          id: p.id,
                          label: p.title ? (p.title + ' (' + p.id + ')') : p.id,
                          desc: isBridged ? '已通过主 Host 从属桥接模式共享，无需目录挂载' : (p.description || ''),
                          disabled: isBridged,
                          tag: isBridged ? '已桥接共享' : '',
                        }
                      }),
                    selected: selSharedData,
                    onChange: setSelSharedData,
                    emptyText: '暂无可配置的社区/自定义插件',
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
                    h('label', { style: { display: 'block', fontSize: 12.5, marginBottom: 5 } }, '空间专属系统指令（必注本空间所有对话）'),
                    h('textarea', { className: 'dshws-textarea', placeholder: '为该工作空间设定角色、规范或约束...', value: spacePrompt, onChange: function (e) { setSpacePrompt(e.target.value) } })
                  ),
                  h('div', null,
                    h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 } },
                      h('label', { style: { fontSize: 12.5 } }, '空间必注上下文块（' + mandatoryBlocks.length + ' 块，可对模板带入的块继续微调）'),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm',
                        onClick: function () {
                          void store.prompt({
                            owner: 'hall',
                            title: '新增空间必注上下文块',
                            placeholder: '输入必注块标题',
                            defaultValue: '自定义规则',
                            confirmText: '添加',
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
                      }, '＋ 新增必注块')
                    ),
                    mandatoryBlocks.length === 0
                      ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, '无额外必注块')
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
                                }, '移除')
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
                    h('label', { style: { display: 'block', fontSize: 12.5, marginBottom: 5 } }, '必载技能 dsh-workspace-guide 自定义补充段（可选）'),
                    h('textarea', { className: 'dshws-textarea', style: { minHeight: 68 }, placeholder: '可选：补充本空间专属操作提示...', value: guideSkillExtra, onChange: function (e) { setGuideSkillExtra(e.target.value) } })
                  ),
                  h('div', null,
                    h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 } },
                      h('label', { style: { fontSize: 12.5 } }, '空间专属环境变量（' + envRows.length + ' 项）'),
                      h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { setEnvRows(envRows.concat([{ key: '', value: '' }])) } }, '＋ 新增变量')
                    ),
                    envRows.length === 0
                      ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, '无自定义环境变量')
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
                                onClick: function () { setEnvRows(envRows.filter(function (_x, i) { return i !== idx })) },
                              }, '×')
                            )
                          })
                        )
                  ),
                  tplAppSettings && h('div', { style: { padding: 10, borderRadius: 8, background: 'var(--dsw-alias-bg-base,#111318)', border: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.12))' } },
                    h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 12.5, fontWeight: 600 } },
                      h('input', { type: 'checkbox', checked: includeTplAppSettings, onChange: function (e) { setIncludeTplAppSettings(e.target.checked) } }),
                      h('span', null, '同时继承模板中的独立 App 设置与 Agent 预设（YAML ' + ((tplAppSettings.cordisOutsideYaml && tplAppSettings.cordisOutsideYaml.length) || 0) + ' 字符，预设文件 ' + (tplAppSettings.presetFileCount || 0) + ' 个）')
                    )
                  ),
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' } },
                    h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: 'pointer' } },
                      h('input', { type: 'checkbox', checked: autoInitLedger, onChange: function (e) { setAutoInitLedger(e.target.checked) } }),
                      h('span', null, '为主目录初始化项目台账（若已有则自动接管复用）')
                    ),
                    h('select', { className: 'dshws-select', style: { width: 170 }, value: ledgerProto, onChange: function (e) { setLedgerProto(e.target.value) } },
                      h('option', { value: 'v3' }, 'V3 协议 (.dsh-ledger.json)'),
                      h('option', { value: 'v4' }, 'V4 中立协议 (.ledger-memory.json)')
                    )
                  )
                ),

                h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 20, paddingTop: 14, borderTop: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1))' } },
                  h('button', { type: 'button', className: 'dshws-btn', disabled: step <= 1, onClick: function () { setStep(step - 1) } }, t('prevStep')),
                  h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                    !isTemplateMode && step === 3 && h('button', { type: 'button', className: 'dshws-btn', onClick: saveCurrentAsTemplate }, '💾 将当前配置存为模板'),
                    step < 3 && h('button', { type: 'button', className: 'dshws-btn', onClick: function () { setStep(step + 1) } }, tplRef ? '下一步：微调配置 →' : t('nextStep')),
                    (step === 3 || tplRef || isTemplateMode) && h('button', { type: 'button', className: 'dshws-btn dshws-btn-primary', disabled: submitting, onClick: doCreate },
                      isTemplateMode ? '✓ 保存为通用模板' : (step < 3 ? '✓ 保存并直接创建' : t('createAndEnter')))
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
                      sp.keepAlive && h('span', { className: 'dshws-badge', style: { borderColor: 'rgba(34,197,94,0.4)', color: '#22c55e' } }, '常驻'),
                      h('span', { className: 'dshws-badge' }, '目录 ' + (1 + (sp.extraDirs ? sp.extraDirs.length : 0))),
                      h('span', { className: 'dshws-badge' }, '插件 ' + (sp.plugins ? sp.plugins.length : 0)),
                      h('span', { className: 'dshws-badge' }, '组 ' + (sp.allowedGroups ? sp.allowedGroups.length : 0)),
                      sp.isolationMode === 'isolated' && sp.isolatedPorts && Object.keys(sp.isolatedPorts).length > 0 &&
                        h('span', { className: 'dshws-badge dshws-badge-isolated' }, '独立端口 ' + Object.values(sp.isolatedPorts).join('/'))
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
                      h('span', null, '内存 ' + (isLive && met && met.memoryMB !== null ? (met.memoryMB + ' MB') : '—')),
                      h('span', null, 'CPU ' + (isLive && met && met.cpuPercent !== null ? (met.cpuPercent + '%') : '—')),
                      isLive && met && met.processCount > 0 && h('span', null, '进程 ' + met.processCount),
                      isLive && met && met.uptimeMs !== null && h('span', null, '时长 ' + formatUptimeCompact(met.uptimeMs)),
                      h('span', null, '磁盘 ' + (met && met.diskBytes !== null ? formatBytesCompact(met.diskBytes) : '—'))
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
                      }, busyAction === 'start' ? '启动中...' : '▶ 启动'),
                      isLive && h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                        disabled: Boolean(busyAction),
                        onClick: function () { void openSpaceTab(sp.id) },
                      }, '进入'),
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
                      }, busyAction === 'reload' ? '重载中...' : '↻ 重载'),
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
                      }, busyAction === 'stop' ? '关闭中...' : '⏹ 关闭'),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm',
                        onClick: function () { store.set({ selectedDetailId: sp.id, hallSubView: 'details' }) },
                      }, '详情')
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
        var spaceName = (props && props.spaceName) || '工作空间'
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
              store.toast(r.error || '套用模板覆盖失败', 'error')
              return
            }
            var d = r.data || {}
            store.toast('已用模板「' + selected + '」覆盖「' + spaceName + '」全部设置（原配置已留快照）' + (d.reloaded || d.reloading ? '，正在重载生效' : (d.needsReload ? '，请重载空间生效' : '')))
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
              h('strong', { style: { fontSize: 15 } }, '📋 套用模板覆盖「' + spaceName + '」设置'),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: props.onClose }, '×')
            ),
            h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)', lineHeight: 1.55, marginBottom: 12 } },
              '将用所选模板的 12 维配置（运行模式、插件/MCP/工具/模型/Skills/轻量工具白名单、空间指令、环境变量、台账策略与独立 App 设置）覆盖当前空间。当前空间的绑定目录、历史对话与项目台账完整保留；覆盖前自动拍一份配置快照以便随时一键回滚。'
            ),
            tpls.length === 0
              ? h('div', { className: 'dshws-panel', style: { fontSize: 12.5, padding: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                  '暂无可用模板。请先在空间详情页点击「存为模板」，或在大厅通过「创建工作空间模板」新建一个通用模板。')
              : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
                  h('div', null,
                    h('label', { style: { display: 'block', fontSize: 12.5, marginBottom: 4, fontWeight: 600 } }, '选择目标模板'),
                    h('select', {
                      className: 'dshws-select',
                      value: selected,
                      onChange: function (e) { setSelected(e.target.value) },
                    },
                      tpls.map(function (tpl) {
                        var modeTag = tpl.isolationMode === 'isolated' ? '[隔离模式] ' : '[普通模式] '
                        return h('option', { key: tpl.name, value: tpl.name }, modeTag + tpl.name + '（' + formatTemplateSummary(tpl) + '）')
                      })
                    )
                  ),
                  curTpl && h('div', { className: 'dshws-panel', style: { padding: '10px 12px', fontSize: 12, lineHeight: 1.65 } },
                    h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 4 } },
                      h('strong', null, curTpl.name),
                      renderIsolationBadge(curTpl.isolationMode, true),
                      curTpl.appSettings && h('span', { className: 'dshws-badge' }, '含独立 App 设置与预设')
                    ),
                    curTpl.description && h('div', { style: { color: 'var(--dsw-alias-label-secondary,#9ca3af)', marginBottom: 4 } }, curTpl.description),
                    h('div', { style: { color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, formatTemplateSummary(curTpl))
                  ),
                  h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' } },
                    h('input', { type: 'checkbox', checked: applyApp, onChange: function (e) { setApplyApp(e.target.checked) } }),
                    h('span', null, '同时覆盖空间独立官方 App 设置与 Agent 预设（如模板包含）')
                  ),
                  isLive && h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' } },
                    h('input', { type: 'checkbox', checked: autoReload, onChange: function (e) { setAutoReload(e.target.checked) } }),
                    h('span', null, '覆盖后立即重载该运行中的空间使其立刻生效')
                  )
                ),
            h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 } },
              h('button', { type: 'button', className: 'dshws-btn', onClick: props.onClose }, '取消'),
              h('button', {
                type: 'button',
                className: 'dshws-btn dshws-btn-primary',
                disabled: !selected || busy,
                onClick: submit,
              }, busy ? '覆盖中...' : '确认用模板覆盖设置')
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
            if (!r.ok) return store.toast(r.error || '切换失败', 'error')
            var reloadHint = r.data && r.data.needsReload ? '（该空间正在运行，请点重载生效）' : ''
            store.toast((modeChanged ? ('已平滑切换至' + (editIsoMode === 'isolated' ? '隔离模式' : '普通模式')) : '已保存隔离模式高级选项') + reloadHint)
            void refreshMainData()
          })
        }

        function doDetailSyncCreds(mode) {
          if (!cur) return
          if (mode === 'overwrite' && !window.confirm('确定用主界面凭据快照全量覆盖本空间私有凭据？（空间 Web 登录态会自动保留）')) return
          setIsoBusy(true)
          postJson('/spaces/sync-credentials-snapshot', { id: cur.id, mode: mode }).then(function (r) {
            setIsoBusy(false)
            if (!r.ok) return store.toast(r.error || '凭据快照同步失败', 'error')
            var d = r.data || {}
            store.toast(mode === 'overwrite'
              ? ('已全量覆盖凭据快照：写入 ' + ((d.addedRefs || 0) + (d.overwrittenRefs || 0)) + ' 项 Key')
              : ('已增量合并凭据快照：补齐 ' + (d.addedRefs || 0) + ' 项 Key，更新 ' + (d.updatedRecords || 0) + ' 条记录，保留本空间私有 Key ' + (d.preservedLocalRefs || 0) + ' 项'))
          })
        }

        function doDetailRefreshAssets() {
          if (!cur) return
          setIsoBusy(true)
          postJson('/spaces/refresh-isolated-assets', { id: cur.id }).then(function (r) {
            setIsoBusy(false)
            if (!r.ok) return store.toast(r.error || '刷新副本失败', 'error')
            var cnt = (r.data && r.data.refreshedPlugins && r.data.refreshedPlugins.length) || 0
            store.toast('已从主界面刷新 ' + cnt + ' 个物理插件副本、Skills 与轻量工具副本' + (r.data && r.data.needsReload ? '（重载空间后生效）' : ''))
          })
        }

        function doRename() {
          if (!cur) return
          void store.prompt({
            owner: 'hall',
            title: '重命名工作空间',
            placeholder: '输入新的工作空间名称',
            defaultValue: cur.name,
            confirmText: '保存名称',
          }).then(function (next) {
            if (!next || !next.trim()) return
            void postJson('/spaces/update', { id: cur.id, patch: { name: next.trim() } }).then(function (r) {
              store.toast(r.ok ? '重命名成功' : r.error)
              void refreshMainData()
            })
          })
        }

        function doClone() {
          if (!cur) return
          void store.prompt({
            owner: 'hall',
            title: '克隆工作空间',
            placeholder: '输入新工作空间名称',
            defaultValue: cur.name + ' (副本)',
            confirmText: '确认克隆',
          }).then(function (nextName) {
            if (!nextName || !nextName.trim()) return
            void postJson('/spaces/clone', { sourceId: cur.id, overrides: { name: nextName.trim() } }).then(function (r) {
              store.toast(r.ok ? '克隆成功' : r.error)
              void refreshMainData()
            })
          })
        }

        function doRelocate() {
          if (!cur) return
          void pickDirectory(cur.primaryDir, '重新定位主工作目录').then(function (picked) {
            var finish = function (nextDir) {
              if (!nextDir || !nextDir.trim()) return
              void postJson('/spaces/relocate', { id: cur.id, relocation: { primaryDir: nextDir.trim() } }).then(function (r) {
                store.toast(r.ok ? (r.data.needsReload ? t('needsReload') : '目录已重新定位') : r.error)
                void refreshMainData()
              })
            }
            if (picked) { finish(picked); return }
            void store.prompt({
              owner: 'hall',
              title: '重新定位主工作目录',
              placeholder: '输入新的主工作目录绝对路径',
              defaultValue: cur.primaryDir,
              confirmText: '确定',
            }).then(finish)
          })
        }

        function doSaveAsTemplate() {
          if (!cur) return
          void store.prompt({
            owner: 'hall',
            title: '将工作空间「' + cur.name + '」存为模板',
            description: '将完整保存该空间的全部配置（插件、MCP/工具白名单、模型与子代理、Skills、轻量工具、上下文指令、环境变量、台账与独立 App 设置）。',
            placeholder: '输入模板名称',
            defaultValue: cur.name + '模板',
            confirmText: '保存模板',
          }).then(function (tplName) {
            if (!tplName || !tplName.trim()) return
            void postJson('/templates/save-from-space', { spaceId: cur.id, name: tplName.trim(), includeAppSettings: true }).then(function (r) {
              store.toast(r.ok ? ('已将「' + cur.name + '」存为模板「' + tplName.trim() + '」') : (r.error || '保存失败'), r.ok ? 'info' : 'error')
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
                title: '脱敏配置模板 JSON（请全选复制）',
                defaultValue: json,
                multiline: true,
                confirmText: '关闭',
                allowEmpty: true,
              })
            }
            if (navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard.writeText(json).then(function () {
                store.toast('已复制脱敏配置模板 JSON 到剪贴板')
              }).catch(fallbackShow)
            } else {
              fallbackShow()
            }
          })
        }

        function doDelete() {
          if (!cur) return
          if (!window.confirm('确定删除工作空间「' + cur.name + '」？\n（项目代码与项目台账绝对保留不被删，仅将该空间的配置与会话移入回收区）')) return
          void postJson('/spaces/delete', { id: cur.id }).then(function (r) {
            if (!r.ok) return store.toast(r.error, 'error')
            store.toast('已移入回收区')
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
                      h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, 'ID: ' + cur.id + ' · 磁盘占用: ' + formatBytes(cur.disk && cur.disk.bytes))
                    ),
                    h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                      !cur.archived && h('button', { type: 'button', className: 'dshws-btn dshws-btn-primary', onClick: function () { void openSpaceTab(cur.id) } }, t('enter')),
                      !cur.archived && (cur.runtime && (cur.runtime.state === 'running' || cur.runtime.state === 'keepalive')) && h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-danger',
                        onClick: function () { void requestCloseTab(cur.id, false, true) },
                      }, '⏹ 关闭空间'),
                      !cur.archived && h('button', {
                        type: 'button',
                        className: 'dshws-btn',
                        onClick: function () {
                          var nextKa = !cur.keepAlive
                          void postJson('/spaces/keepalive', { id: cur.id, keepAlive: nextKa }).then(function (r) {
                            store.toast(r.ok ? (nextKa ? '已开启长期常驻（后台保活）' : '已关闭长期常驻') : (r.error || '操作失败'))
                            void refreshMainData()
                          })
                        },
                      }, cur.keepAlive ? '● 长期常驻：已开启' : '○ 开启长期常驻'),
                      !cur.archived && h('button', { type: 'button', className: 'dshws-btn', onClick: function () { void openSpaceTab(cur.id, { safeMode: true }) } }, t('safeModeOpen')),
                      h('button', { type: 'button', className: 'dshws-btn', onClick: doRename }, t('rename')),
                      h('button', { type: 'button', className: 'dshws-btn', onClick: doClone }, t('clone')),
                      h('button', { type: 'button', className: 'dshws-btn', onClick: doSaveAsTemplate }, '存为模板'),
                      !cur.archived && h('button', { type: 'button', className: 'dshws-btn', onClick: function () { setApplyTplModal(true) } }, '📋 套用模板覆盖设置'),
                      h('button', { type: 'button', className: 'dshws-btn', onClick: doExportTemplate }, t('exportTpl')),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn',
                        onClick: function () {
                          void postJson('/spaces/rollback', { id: cur.id }).then(function (r) {
                            store.toast(r.ok ? '已回滚到最近一份配置快照' : r.error)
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
                    h('span', null, '检测到该空间绑定的目录已丢失或被移动，请重新定位目录。'),
                    h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', onClick: doRelocate }, t('relocate'))
                  )
                ),

                h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 12 } },
                  h(IsolationModeEditor, {
                    title: '运行模式与隔离同步（支持随时双向无损互切）',
                    isolationMode: editIsoMode,
                    isolationOptions: editIsoOpts,
                    onChangeMode: setEditIsoMode,
                    onChangeOptions: setEditIsoOpts,
                  }),
                  cur.isolationMode === 'isolated' && cur.isolatedPorts && Object.keys(cur.isolatedPorts).length > 0 &&
                    h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
                      h('span', null, '已分配防冲突独立端口：'),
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
                    }, isoBusy ? '处理中...' : '保存运行模式与高级选项'),
                    cur.isolationMode === 'isolated' && h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      disabled: isoBusy,
                      onClick: function () { setSyncPlugModal(true) },
                    }, '⚙ 从主界面同步插件配置（按需勾选）'),
                    cur.isolationMode === 'isolated' && h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      disabled: isoBusy,
                      onClick: function () { doDetailSyncCreds('merge') },
                    }, '🔑 增量同步凭据快照'),
                    cur.isolationMode === 'isolated' && h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      disabled: isoBusy,
                      onClick: function () { doDetailSyncCreds('overwrite') },
                    }, '全量覆盖主凭据快照'),
                    cur.isolationMode === 'isolated' && h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      disabled: isoBusy,
                      onClick: doDetailRefreshAssets,
                    }, '↻ 从主界面刷新物理插件副本')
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
                    h('div', { style: { fontWeight: 600, marginBottom: 8, fontSize: 13.5 } }, '项目台账概览'),
                    cur.ledgerSummary && cur.ledgerSummary.initialized
                      ? h('div', { style: { fontSize: 12.5, lineHeight: 1.7, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                          h('div', null, '协议：V' + cur.ledgerSummary.protocolVersion + ' · 模式：' + cur.ledgerSummary.mode),
                          h('div', null, '活跃台账：' + cur.ledgerSummary.activeLines + ' 行 · 决策卡：' + cur.ledgerSummary.decisionsCount + ' · 目标：' + cur.ledgerSummary.goalsCount),
                          h('pre', { style: { marginTop: 8, padding: 8, borderRadius: 6, background: 'var(--dsw-alias-bg-base,#111318)', fontSize: 11.5, maxHeight: 110, overflow: 'auto', whiteSpace: 'pre-wrap' } }, cur.ledgerSummary.preview || '')
                        )
                      : h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, '尚未初始化项目台账')
                  ),
                  h('div', { className: 'dshws-panel' },
                    h('div', { style: { fontWeight: 600, marginBottom: 8, fontSize: 13.5 } }, '目录、插件与白名单'),
                    h('div', { style: { fontSize: 12.5, lineHeight: 1.7, color: 'var(--dsw-alias-label-secondary,#9ca3af)', wordBreak: 'break-all' } },
                      h('div', null, '主目录：' + cur.primaryDir),
                      h('div', null, '附加目录：' + ((cur.extraDirs && cur.extraDirs.length) ? cur.extraDirs.join('；') : '无')),
                      h('div', null, '插件白名单：' + ((cur.plugins && cur.plugins.length) ? cur.plugins.join(', ') : '仅核心')),
                      h('div', null, 'L2 工具/MCP 组：' + ((cur.allowedGroups && cur.allowedGroups.length) ? cur.allowedGroups.join(', ') : '无')),
                      h('div', null, '模型白名单：' + ((cur.models && cur.models.allowed && cur.models.allowed.length) ? cur.models.allowed.join(', ') : '跟随主界面'))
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
            store.toast(r.ok ? ((r.data && r.data.message) || '已处理') : (r.error || '执行失败'), r.ok ? 'info' : 'error')
            void refreshMainData()
          })
        }

        function formatHistoryTime(iso) {
          if (!iso) return ''
          try {
            var d = new Date(iso)
            return d.toLocaleString('zh-CN', { hour12: false })
          } catch (_e) {
            return String(iso)
          }
        }

        return h('div', { className: 'dshws-hall' },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginBottom: 14 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
              h('button', { type: 'button', className: 'dshws-btn', onClick: props.onBack }, t('backHall')),
              h('h2', { style: { margin: 0, fontSize: 18 } }, '变更审批与历史中心'),
              h('span', { className: 'dshws-badge ' + (list.length > 0 ? 'dshws-badge-warn' : '') }, list.length + ' 条待处理'),
              h('span', { className: 'dshws-badge' }, '历史 ' + history.length + ' 条')
            ),
            h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
              subTab === 'pending' && h('button', {
                type: 'button',
                className: 'dshws-btn dshws-btn-sm',
                onClick: function () {
                  void postJson('/events/reset-dismissed', {}).then(function () {
                    store.toast('已重置忽略记录并重新扫描')
                    void refreshMainData()
                  })
                },
              }, '重新扫描全部忽略项'),
              subTab === 'history' && history.length > 0 && h('button', {
                type: 'button',
                className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                onClick: function () {
                  void postJson('/events/history/clear', {}).then(function () {
                    store.toast('已清空过往审批历史记录')
                    void refreshMainData()
                  })
                },
              }, '清空历史记录'),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { void refreshMainData() } }, t('refresh'))
            )
          ),
          h('div', { style: { display: 'flex', gap: 8, marginBottom: 14 } },
            h('button', {
              type: 'button',
              className: 'dshws-btn dshws-btn-sm ' + (subTab === 'pending' ? 'dshws-btn-primary' : ''),
              onClick: function () { setSubTab('pending') },
            }, '待处理事件 (' + list.length + ')'),
            h('button', {
              type: 'button',
              className: 'dshws-btn dshws-btn-sm ' + (subTab === 'history' ? 'dshws-btn-primary' : ''),
              onClick: function () { setSubTab('history') },
            }, '过往历史记录 (' + history.length + ')')
          ),
          subTab === 'pending'
            ? (list.length === 0
              ? h('div', { className: 'dshws-panel', style: { textAlign: 'center', padding: 40, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                  h('div', { style: { fontSize: 14, fontWeight: 600, color: 'var(--dsw-alias-label-primary,#f3f4f6)', marginBottom: 6 } }, '当前无待审批的跨空间变更事件'),
                  h('div', { style: { fontSize: 12.5 } }, '当主界面或任意工作空间发生插件增删、共享 MCP 断开、独占扩展安装、定时任务常驻提醒或目录变动时，将自动汇总于此等待你审批；过往记录可切到「过往历史记录」随时追溯。'))
              : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
                  list.map(function (evt) {
                    var sevClass = evt.severity === 'danger' ? 'dshws-badge-danger' : (evt.severity === 'warning' ? 'dshws-badge-warn' : 'dshws-tag-official')
                    var sevLabel = evt.severity === 'danger' ? '需立即处理' : (evt.severity === 'warning' ? '变更需审批' : '状态知会')
                    return h('div', { key: evt.id, className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 10 } },
                      h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' } },
                        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                          h('span', { className: 'dshws-badge ' + sevClass }, sevLabel),
                          evt.spaceName && h('span', { className: 'dshws-badge' }, evt.spaceName),
                          h('strong', { style: { fontSize: 13.5 } }, evt.title)
                        )
                      ),
                      h('div', { style: { fontSize: 12.5, lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, evt.detail),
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
                          }, act.label)
                        })
                      )
                    )
                  })
                ))
            : (history.length === 0
              ? h('div', { className: 'dshws-panel', style: { textAlign: 'center', padding: 40, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                  h('div', { style: { fontSize: 14, fontWeight: 600, color: 'var(--dsw-alias-label-primary,#f3f4f6)', marginBottom: 6 } }, '暂无过往审批历史记录'),
                  h('div', { style: { fontSize: 12.5 } }, '此后你在审批中心执行的每一条确认、移除、直连转换、常驻开启或回滚操作都会按时间倒序永久记录在此。'))
              : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
                  history.map(function (item) {
                    return h('div', { key: item.id, className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 6, padding: '14px 16px' } },
                      h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' } },
                        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                          h('span', { className: 'dshws-badge dshws-tag-main' }, item.actionLabel || item.actionId),
                          item.spaceName && h('span', { className: 'dshws-badge' }, item.spaceName),
                          h('strong', { style: { fontSize: 13.5 } }, item.title)
                        ),
                        h('span', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)', fontVariantNumeric: 'tabular-nums' } }, formatHistoryTime(item.at))
                      ),
                      item.message && h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)', lineHeight: 1.55 } }, '执行结果：' + item.message)
                    )
                  })
                ))
        )
      }

      // ── 组件 4.6：大厅第 6 项「空间体检医生」（可视化体检报告 + 历史报告归档随时回查 + 按项一键修复） ──
      function SpaceDoctorView(props) {
        var st = useWsStore()
        var activeSpaces = (st.spaces || []).filter(function (s) { return !s.archived })
        var _filterSpace = React.useState('') // '' 表示全部空间
        var filterSpace = _filterSpace[0], setFilterSpace = _filterSpace[1]
        var _reportsList = React.useState(st.doctorReports || [])
        var reportsList = _reportsList[0], setReportsList = _reportsList[1]
        var _reportsDir = React.useState(st.doctorReportsDir || '')
        var reportsDir = _reportsDir[0], setReportsDir = _reportsDir[1]
        var _selectedId = React.useState('')
        var selectedId = _selectedId[0], setSelectedId = _selectedId[1]
        var _activeReport = React.useState(null)
        var activeReport = _activeReport[0], setActiveReport = _activeReport[1]
        var _running = React.useState(false)
        var running = _running[0], setRunning = _running[1]
        var _loadingDetail = React.useState(false)
        var loadingDetail = _loadingDetail[0], setLoadingDetail = _loadingDetail[1]

        function loadReportsList(spaceFilter, keepSelectedId) {
          var q = '?limit=100' + (spaceFilter ? ('&spaceId=' + encodeURIComponent(spaceFilter)) : '')
          return requestJson('/doctor/reports' + q).then(function (r) {
            if (!r.ok || !r.data) return
            var list = Array.isArray(r.data.reports) ? r.data.reports : []
            setReportsList(list)
            if (r.data.reportsDir) setReportsDir(r.data.reportsDir)
            if (!spaceFilter) store.set({ doctorReports: list, doctorReportsDir: r.data.reportsDir || '' })
            var targetId = keepSelectedId && list.some(function (x) { return x.reportId === keepSelectedId })
              ? keepSelectedId
              : (list[0] ? list[0].reportId : '')
            setSelectedId(targetId)
            if (!targetId) {
              setActiveReport(null)
            } else if (r.data.latestReport && r.data.latestReport.reportId === targetId) {
              setActiveReport(r.data.latestReport)
            } else {
              void openReport(targetId)
            }
          })
        }

        function openReport(rid) {
          if (!rid) return Promise.resolve()
          setSelectedId(rid)
          setLoadingDetail(true)
          return requestJson('/doctor/report?id=' + encodeURIComponent(rid)).then(function (r) {
            setLoadingDetail(false)
            if (r.ok && r.data && r.data.report) setActiveReport(r.data.report)
            else store.toast((r && r.error) || '读取报告失败', 'error')
          })
        }

        React.useEffect(function () {
          void loadReportsList(filterSpace, selectedId)
        }, [filterSpace])

        function runDoctorNow(opts) {
          var cfg = opts || {}
          setRunning(true)
          return postJson('/doctor/run', {
            spaceId: cfg.spaceId !== undefined ? cfg.spaceId : (filterSpace || null),
            autoFix: Boolean(cfg.autoFix),
            fixActions: Array.isArray(cfg.fixActions) ? cfg.fixActions : null,
            source: 'ui',
          }).then(function (r) {
            setRunning(false)
            if (!r.ok || !r.data) {
              store.toast((r && r.error) || '体检执行失败', 'error')
              return
            }
            var rep = r.data.report
            var list = Array.isArray(r.data.reports) ? r.data.reports : []
            if (r.data.reportsDir) setReportsDir(r.data.reportsDir)
            store.set({ doctorReports: list, doctorReportsDir: r.data.reportsDir || '' })
            setReportsList(filterSpace ? list.filter(function (x) { return (x.spaceIds || []).indexOf(filterSpace) >= 0 }) : list)
            if (rep) {
              setSelectedId(rep.reportId || '')
              setActiveReport(rep)
            }
            var fixMsg = rep && rep.appliedFixes && rep.appliedFixes.length > 0
              ? ('并执行了 ' + rep.appliedFixes.length + ' 项安全修复')
              : '报告已保存归档'
            store.toast('体检完成：' + fixMsg)
          })
        }

        function deleteOneReport(rid) {
          void postJson('/doctor/reports/delete', { reportId: rid || null }).then(function (r) {
            if (!r.ok) { store.toast(r.error || '删除失败', 'error'); return }
            store.toast(rid ? '已删除该份体检报告' : '已清空全部历史体检报告')
            void loadReportsList(filterSpace, rid === selectedId ? '' : selectedId)
          })
        }

        function healthMeta(h) {
          if (h === 'unhealthy') return { label: '存在异常', cls: 'dshws-badge-danger' }
          if (h === 'warning') return { label: '存在警告', cls: 'dshws-badge-warn' }
          return { label: '健康', cls: 'dshws-tag-main' }
        }

        function fmtTime(iso) {
          if (!iso) return ''
          try { return new Date(iso).toLocaleString('zh-CN', { hour12: false }) } catch (_e) { return String(iso) }
        }

        var FIX_LABELS = {
          clean_stale_locks: '清理僵尸凭据锁',
          prune_missing_plugins: '清理失效插件',
          convert_offline_mcps: '离线 MCP 转本空间直连',
          regenerate_profile: '重新生成空间配置',
          rollback_snapshot: '回滚上一份快照',
          safe_mode_restart: '安全模式重启空间',
        }

        return h('div', { className: 'dshws-hall', style: { maxWidth: 1180 } },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginBottom: 14 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
              h('button', { type: 'button', className: 'dshws-btn', onClick: props.onBack }, t('backHall')),
              h('h2', { style: { margin: 0, fontSize: 18 } }, '空间体检医生'),
              h('span', { className: 'dshws-badge' }, '已归档 ' + reportsList.length + ' 份报告')
            ),
            h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
              h('select', {
                className: 'dshws-select',
                style: { width: 190, padding: '5px 8px', fontSize: 12.5 },
                value: filterSpace,
                onChange: function (e) { setFilterSpace(e.target.value) },
              },
                h('option', { value: '' }, '全部工作空间'),
                activeSpaces.map(function (sp) {
                  return h('option', { key: sp.id, value: sp.id }, sp.name)
                })
              ),
              h('button', {
                type: 'button',
                className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                disabled: running,
                onClick: function () { void runDoctorNow({ autoFix: false }) },
              }, running ? '体检中...' : (filterSpace ? '🩺 体检当前空间' : '🩺 立即全面体检')),
              h('button', {
                type: 'button',
                className: 'dshws-btn dshws-btn-sm',
                disabled: running,
                onClick: function () { void loadReportsList(filterSpace, selectedId) },
              }, t('refresh'))
            )
          ),
          reportsDir && h('div', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)', marginBottom: 12, wordBreak: 'break-all' } },
            '报告归档目录（插件私有数据）：' + reportsDir + '（大厅手动体检与主界面 AI 调用 workspaces_doctor 生成的报告均自动保存于此，随时可查）'),
          h('div', { style: { display: 'grid', gridTemplateColumns: '290px minmax(0, 1fr)', gap: 14, alignItems: 'start' } },
            // 左侧：历次报告时间线
            h('div', { className: 'dshws-panel', style: { padding: 12, display: 'flex', flexDirection: 'column', gap: 8, maxHeight: '72vh', overflowY: 'auto' } },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingBottom: 6, borderBottom: '1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.14))' } },
                h('strong', { style: { fontSize: 13 } }, '历史体检报告'),
                reportsList.length > 0 && h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                  onClick: function () { deleteOneReport(null) },
                }, '清空')
              ),
              reportsList.length === 0
                ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)', padding: '18px 6px', textAlign: 'center', lineHeight: 1.6 } },
                    '尚无历史体检报告。点击右上角「立即全面体检」生成第一份诊断档案。')
                : reportsList.map(function (item) {
                    var hm = healthMeta(item.overallHealth)
                    var isSel = item.reportId === selectedId
                    return h('div', {
                      key: item.reportId,
                      style: {
                        padding: '9px 10px',
                        borderRadius: 8,
                        cursor: 'pointer',
                        border: '1px solid ' + (isSel ? '#3b82f6' : 'var(--dsw-alias-border-l2,rgba(148,163,184,0.14))'),
                        background: isSel ? 'rgba(59,130,246,0.11)' : 'var(--dsw-alias-bg-base,#101217)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 5,
                      },
                      onClick: function () { void openReport(item.reportId) },
                    },
                      h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 } },
                        h('span', { className: 'dshws-badge ' + hm.cls }, hm.label),
                        h('div', { style: { display: 'flex', alignItems: 'center', gap: 4 } },
                          h('span', { className: 'dshws-badge', style: { fontSize: 10.5 } }, item.source === 'ai-tool' ? 'AI 触发' : '界面体检'),
                          h('button', {
                            type: 'button',
                            className: 'dshws-btn dshws-btn-sm',
                            style: { minHeight: 20, padding: '0 6px', fontSize: 11 },
                            title: '删除此份报告',
                            onClick: function (ev) { ev.stopPropagation(); deleteOneReport(item.reportId) },
                          }, '×')
                        )
                      ),
                      h('div', { style: { fontSize: 12.5, fontWeight: 600 } }, item.scopeLabel || ('检查 ' + item.checkedCount + ' 个空间')),
                      h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary,#9ca3af)', display: 'flex', justifyContent: 'space-between', gap: 6, fontVariantNumeric: 'tabular-nums' } },
                        h('span', null, fmtTime(item.checkedAt)),
                        h('span', null, '错 ' + item.totalErrors + ' / 警 ' + item.totalWarnings)
                      )
                    )
                  })
            ),

            // 右侧：报告可视化渲染区
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 } },
              loadingDetail && h('div', { className: 'dshws-panel', style: { textAlign: 'center', padding: 36, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, '正在读取体检报告...'),
              !loadingDetail && !activeReport && h('div', { className: 'dshws-panel', style: { textAlign: 'center', padding: 48, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                h('div', { style: { fontSize: 15, fontWeight: 600, color: 'var(--dsw-alias-label-primary,#f3f4f6)', marginBottom: 8 } }, '随时全面诊断所有工作空间健康状况'),
                h('div', { style: { fontSize: 12.5, lineHeight: 1.7, maxWidth: 520, margin: '0 auto 16px' } },
                  '体检医生会自动扫描 8 大维度：绑定目录健康、崩溃日志 stderr、进程树内存/CPU/磁盘水位、白名单失效插件、离线共享 MCP、配置文件语法与快照、分层凭据与僵尸锁、定时任务常驻。'),
                h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-primary',
                  disabled: running,
                  onClick: function () { void runDoctorNow({ autoFix: false }) },
                }, running ? '正在执行体检...' : '🩺 立即生成第一份体检报告')
              ),
              !loadingDetail && activeReport && (function () {
                var overall = healthMeta(activeReport.overallHealth)
                var spaceReports = Array.isArray(activeReport.reports) ? activeReport.reports : []
                var appliedFixes = Array.isArray(activeReport.appliedFixes) ? activeReport.appliedFixes : []
                return h(React.Fragment, null,
                  h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 10 } },
                    h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 } },
                      h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                        h('span', { className: 'dshws-badge ' + overall.cls }, '整体：' + overall.label),
                        h('strong', { style: { fontSize: 14.5 } }, activeReport.scopeLabel || ('体检报告 · ' + spaceReports.length + ' 个空间')),
                        h('span', { className: 'dshws-badge' }, activeReport.source === 'ai-tool' ? '由主界面 AI 生成' : '由界面手动生成')
                      ),
                      h('span', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)', fontVariantNumeric: 'tabular-nums' } },
                        fmtTime(activeReport.checkedAt) + ' · ' + (activeReport.reportId || ''))
                    ),
                    appliedFixes.length > 0 && h('div', { style: { padding: '8px 10px', borderRadius: 8, background: 'rgba(34,197,94,0.09)', border: '1px solid rgba(34,197,94,0.3)', fontSize: 12 } },
                      h('strong', { style: { display: 'block', marginBottom: 4, color: '#22c55e' } }, '本报告已执行的安全修复（' + appliedFixes.length + ' 项）：'),
                      appliedFixes.map(function (af, i) {
                        return h('div', { key: i, style: { lineHeight: 1.6 } },
                          (af.ok ? '✓ ' : '✗ ') + (FIX_LABELS[af.action] || af.action) + '：' + (af.detail || af.error || ''))
                      })
                    )
                  ),
                  spaceReports.map(function (rep) {
                    var rm = healthMeta(rep.health)
                    var met = rep.metrics || null
                    var findings = Array.isArray(rep.findings) ? rep.findings : []
                    var fixes = Array.isArray(rep.suggestedFixes) ? rep.suggestedFixes : []
                    return h('div', { key: rep.spaceId, className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 10 } },
                      h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' } },
                        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                          h('strong', { style: { fontSize: 14.5 } }, rep.spaceName || rep.spaceId),
                          renderIsolationBadge(rep.isolationMode, false),
                          h('span', { className: 'dshws-badge ' + rm.cls }, rm.label),
                          h('span', { className: 'dshws-badge' }, '状态 ' + (rep.runtimeState || 'stopped')),
                          rep.isolationMode === 'isolated' && rep.isolatedPorts && Object.keys(rep.isolatedPorts).length > 0 &&
                            h('span', { className: 'dshws-badge dshws-badge-isolated' }, '独立端口 ' + Object.values(rep.isolatedPorts).join('/'))
                        ),
                        fixes.length > 0 && h('button', {
                          type: 'button',
                          className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                          disabled: running,
                          onClick: function () { void runDoctorNow({ spaceId: rep.spaceId, autoFix: true }) },
                        }, '一键修复本空间全部可修项 (' + fixes.length + ')')
                      ),
                      h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6, fontSize: 11.5 } },
                        h('span', { className: 'dshws-badge' }, '内存 ' + (met && met.memoryMB !== null ? (met.memoryMB + ' MB') : '—')),
                        h('span', { className: 'dshws-badge' }, 'CPU ' + (met && met.cpuPercent !== null ? (met.cpuPercent + '%') : '—')),
                        h('span', { className: 'dshws-badge' }, '磁盘 ' + (met && met.diskBytes !== null ? formatBytesCompact(met.diskBytes) : '—')),
                        rep.summary && h('span', { className: 'dshws-badge' }, '独占插件 ' + rep.summary.exclusivePlugins),
                        rep.summary && h('span', { className: 'dshws-badge' }, '直连 MCP ' + rep.summary.directMcpServers),
                        rep.summary && h('span', { className: 'dshws-badge' }, '定时任务 ' + rep.summary.scheduledTasks),
                        rep.summary && h('span', { className: 'dshws-badge' }, '可回滚快照 ' + rep.summary.snapshotsAvailable)
                      ),
                      findings.length === 0
                        ? h('div', { style: { fontSize: 12.5, color: '#22c55e', padding: '6px 2px' } }, '✓ 全部 8 项健康体检通过，未发现异常或风险项。')
                        : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                            findings.map(function (fd, idx) {
                              var sevCls = fd.severity === 'error' ? 'dshws-badge-danger' : (fd.severity === 'warning' ? 'dshws-badge-warn' : 'dshws-tag-official')
                              var sevTxt = fd.severity === 'error' ? '异常' : (fd.severity === 'warning' ? '警告' : '提示')
                              return h('div', {
                                key: fd.code + idx,
                                style: {
                                  padding: '10px 12px',
                                  borderRadius: 8,
                                  background: 'var(--dsw-alias-bg-base,#101217)',
                                  border: '1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.15))',
                                  display: 'flex',
                                  alignItems: 'flex-start',
                                  justifyContent: 'space-between',
                                  gap: 10,
                                  flexWrap: 'wrap',
                                },
                              },
                                h('div', { style: { flex: 1, minWidth: 220 } },
                                  h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4, flexWrap: 'wrap' } },
                                    h('span', { className: 'dshws-badge ' + sevCls }, sevTxt),
                                    h('strong', { style: { fontSize: 13 } }, fd.title)
                                  ),
                                  h('div', { style: { fontSize: 12, lineHeight: 1.55, color: 'var(--dsw-alias-label-secondary,#9ca3af)', wordBreak: 'break-word' } }, fd.detail)
                                ),
                                fd.fixAction && h('button', {
                                  type: 'button',
                                  className: 'dshws-btn dshws-btn-sm',
                                  disabled: running,
                                  onClick: function () { void runDoctorNow({ spaceId: rep.spaceId, fixActions: [fd.fixAction] }) },
                                }, '修复：' + (FIX_LABELS[fd.fixAction] || fd.fixAction))
                              )
                            })
                          )
                    )
                  })
                )
              })()
            )
          )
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
          if (!newSubj.trim()) return store.toast('请输入任务标题', 'error')
          setBusy(true)
          postJson('/team-board/tasks/create', {
            subject: newSubj.trim(),
            description: newDesc.trim(),
            ownerSpaceId: newSpaceId || null,
            ownerAlias: newAlias.trim() || null,
          }).then(function (r) {
            setBusy(false)
            if (!r.ok) return store.toast(r.error || '创建任务失败', 'error')
            setNewSubj(''); setNewDesc(''); setNewAlias('')
            store.toast('已添加到跨空间共享任务板')
            void loadBoard()
          })
        }

        function setTaskStatus(taskId, status) {
          postJson('/team-board/tasks/update', { id: taskId, patch: { status: status } }).then(function (r) {
            if (!r.ok) return store.toast(r.error || '更新失败', 'error')
            void loadBoard()
          })
        }

        function archiveDoneTasks() {
          postJson('/team-board/tasks/archive-completed', {}).then(function (r) {
            if (!r.ok) return store.toast(r.error || '归档失败', 'error')
            store.toast('已归档 ' + ((r.data && r.data.archivedCount) || 0) + ' 条已完成任务')
            void loadBoard()
          })
        }

        function saveGlobalPolicy() {
          if (!globalDraft) return
          setBusy(true)
          postJson('/team-board/settings/global', { settings: globalDraft }).then(function (r) {
            setBusy(false)
            if (!r.ok) return store.toast(r.error || '保存失败', 'error')
            store.toast('已保存跨空间团队全局策略（所有「跟随全局」的空间立即可用）')
            void loadBoard()
          })
        }

        function savePerSpacePolicy() {
          if (!selSpaceId) return
          setBusy(true)
          postJson('/team-board/settings/space', { spaceId: selSpaceId, override: spaceDraft }).then(function (r) {
            setBusy(false)
            if (!r.ok) return store.toast(r.error || '保存失败', 'error')
            store.toast(spaceDraft.mode === 'custom' ? '已保存该空间的自定义团队策略' : '已切换该空间为跟随全局策略')
            void loadBoard()
          })
        }

        var aliases = Array.isArray(board.aliases) ? board.aliases : []
        var tasks = Array.isArray(board.tasks) ? board.tasks : []

        return h('div', { className: 'dshws-hall' },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16, flexWrap: 'wrap', gap: 10 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
              h('button', { type: 'button', className: 'dshws-btn', onClick: props.onBack }, t('backHall')),
              h('h2', { style: { margin: 0, fontSize: 18 } }, '跨空间团队看板'),
              h('span', { className: 'dshws-badge' }, '活跃角色 ' + aliases.length),
              h('span', { className: 'dshws-badge' }, '活跃任务 ' + tasks.length)
            ),
            h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm ' + (tab === 'board' ? 'dshws-btn-primary' : ''), onClick: function () { setTab('board') } }, '角色与任务板'),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm ' + (tab === 'global' ? 'dshws-btn-primary' : ''), onClick: function () { setTab('global') } }, '全局团队策略'),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm ' + (tab === 'per-space' ? 'dshws-btn-primary' : ''), onClick: function () { setTab('per-space') } }, '按空间策略覆写'),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', disabled: loading, onClick: loadBoard }, loading ? '刷新中...' : '↻ 刷新')
            )
          ),

          tab === 'board' && h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } },
            h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 10 } },
              h('strong', { style: { fontSize: 14 } }, '活跃委托角色别名句柄（像智能体团队一样按角色名跨空间协作）'),
              aliases.length === 0
                ? h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, '暂无已绑定的角色别名。当主对话使用 workspaces_delegate(..., alias: "后端排查员") 派发任务后，将自动持久化显示在这里。')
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
                          '会话: ' + a.sessionId + (a.model ? (' · 模型: ' + a.model) : '') + ' · 状态: ' + (a.status || 'idle')),
                        a.lastReplySnippet && h('div', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)', maxHeight: 42, overflow: 'hidden' } }, a.lastReplySnippet),
                        h('div', { style: { display: 'flex', gap: 6, justifyContent: 'flex-end', marginTop: 2 } },
                          h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', onClick: function () { void openSpaceTab(a.spaceId) } }, '↗ 打开空间'),
                          h('button', {
                            type: 'button',
                            className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                            onClick: function () {
                              postJson('/team-board/aliases/remove', { alias: a.alias }).then(function () { void loadBoard() })
                            },
                          }, '移除')
                        )
                      )
                    })
                  )
            ),

            h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 12 } },
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 } },
                h('strong', { style: { fontSize: 14 } }, '共享跨空间任务板（持久化 team-board.json）'),
                h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: archiveDoneTasks }, '归档已完成任务')
              ),
              h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                h('input', { className: 'dshws-input', style: { flex: '2 1 180px' }, placeholder: '新任务标题（如：核查后端接口并发锁）', value: newSubj, onChange: function (e) { setNewSubj(e.target.value) } }),
                h('select', { className: 'dshws-select', style: { flex: '1 1 140px' }, value: newSpaceId, onChange: function (e) { setNewSpaceId(e.target.value) } },
                  h('option', { value: '' }, '未指定归属空间'),
                  activeSpaces.map(function (s) { return h('option', { key: s.id, value: s.id }, s.name) })
                ),
                h('input', { className: 'dshws-input', style: { flex: '1 1 120px' }, placeholder: '角色别名（可选）', value: newAlias, onChange: function (e) { setNewAlias(e.target.value) } }),
                h('button', { type: 'button', className: 'dshws-btn dshws-btn-primary', disabled: busy, onClick: createBoardTask }, '＋ 添加任务')
              ),
              tasks.length === 0
                ? h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, '当前没有活跃跨空间任务。主对话调用 workspaces_team_tasks 或在上方添加即可协作追踪。')
                : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                    tasks.map(function (tk) {
                      var stBadge = tk.status === 'completed' ? 'dshws-tag-main' : (tk.status === 'in_progress' ? 'dshws-tag-official' : (tk.status === 'blocked' ? 'dshws-badge-danger' : ''))
                      var stLabel = tk.status === 'completed' ? '已完成' : (tk.status === 'in_progress' ? '进行中' : (tk.status === 'blocked' ? '阻塞中' : '待办'))
                      return h('div', {
                        key: tk.id,
                        style: { padding: '10px 12px', borderRadius: 8, background: 'var(--dsw-alias-bg-base,#101217)', border: '1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.16))', display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' },
                      },
                        h('div', { style: { flex: 1, minWidth: 220 } },
                          h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 3 } },
                            h('span', { className: 'dshws-badge ' + stBadge }, stLabel),
                            tk.ready && h('span', { className: 'dshws-badge', style: { borderColor: 'rgba(34,197,94,0.45)', color: '#22c55e' } }, '就绪'),
                            h('strong', { style: { fontSize: 13 } }, tk.subject),
                            tk.ownerSpaceName && h('span', { className: 'dshws-badge' }, tk.ownerSpaceName),
                            tk.ownerAlias && h('span', { className: 'dshws-badge dshws-badge-isolated' }, '@' + tk.ownerAlias)
                          ),
                          (tk.description || tk.resultSummary) && h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, tk.resultSummary || tk.description)
                        ),
                        h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                          tk.ownerSpaceId && h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { void openSpaceTab(tk.ownerSpaceId) } }, '↗ 空间'),
                          tk.status !== 'in_progress' && tk.status !== 'completed' && h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { setTaskStatus(tk.id, 'in_progress') } }, '开始'),
                          tk.status !== 'completed' && h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', onClick: function () { setTaskStatus(tk.id, 'completed') } }, '✓ 完成')
                        )
                      )
                    })
                  )
            )
          ),

          tab === 'global' && globalDraft && h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 820 } },
            h('div', null,
              h('strong', { style: { fontSize: 14.5 } }, '全局跨空间团队编排策略（所有「跟随全局」的工作空间共享此默认配置）'),
              h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)', marginTop: 4 } },
                '此设置集中管理在团队看板中，不侵入创建工作空间流程；各项默认值已严格按团队编排对齐规范预设。')
            ),
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13 } },
              h('input', { type: 'checkbox', checked: globalDraft.injectRoutingCard !== false, onChange: function (e) { setGlobalDraft(Object.assign({}, globalDraft, { injectRoutingCard: e.target.checked })) } }),
              h('span', null, h('strong', null, '主界面常驻注入「跨空间团队路由速查卡」'), '（约 250 tok，固化 5 级路由与选模铁律）')
            ),
            h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(280px,1fr))', gap: 12 } },
              h('div', null,
                h('label', { style: { display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 } }, '对话复用策略（旧对话 / 分叉 / 新开）'),
                h('select', { className: 'dshws-select', value: globalDraft.sessionReusePolicy, onChange: function (e) { setGlobalDraft(Object.assign({}, globalDraft, { sessionReusePolicy: e.target.value })) } },
                  h('option', { value: 'tri-mode' }, '三分法标准（推荐默认：同主题复用 / 分支 fork / 新任务或换模新开）'),
                  h('option', { value: 'conservative' }, '保守复用（默认优先新开，明确续聊才复用）'),
                  h('option', { value: 'aggressive' }, '激进复用（同区有未归档对话优先续聊）')
                )
              ),
              h('div', null,
                h('label', { style: { display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 } }, '空间与工作区路由策略'),
                h('select', { className: 'dshws-select', value: globalDraft.workspaceRoutingPolicy, onChange: function (e) { setGlobalDraft(Object.assign({}, globalDraft, { workspaceRoutingPolicy: e.target.value })) } },
                  h('option', { value: 'five-tier' }, '五级阶梯决策（推荐默认：目录归属 → 隔离边界 → 最小变动）'),
                  h('option', { value: 'prefer-extend' }, '优先复用已有空间并扩展 extraDirs'),
                  h('option', { value: 'one-project-one-space' }, '严格一项目一空间')
                )
              ),
              h('div', null,
                h('label', { style: { display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 } }, '空间内沙箱边界联动策略'),
                h('select', { className: 'dshws-select', value: globalDraft.sandboxBoundaryPolicy, onChange: function (e) { setGlobalDraft(Object.assign({}, globalDraft, { sandboxBoundaryPolicy: e.target.value })) } },
                  h('option', { value: 'auto-inside-decide-outside' }, '沙箱内自动建区、沙箱外先决策（默认）'),
                  h('option', { value: 'auto-extend' }, '超出沙箱自动追加 extraDir 并重载'),
                  h('option', { value: 'strict-reject' }, '严格静态边界（超出直接拒绝）')
                )
              ),
              h('div', null,
                h('label', { style: { display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 } }, '新建委托对话选模作用范围'),
                h('select', { className: 'dshws-select', value: globalDraft.newSessionModelPolicy, onChange: function (e) { setGlobalDraft(Object.assign({}, globalDraft, { newSessionModelPolicy: e.target.value })) } },
                  h('option', { value: 'whitelist-session-only' }, '仅作用于本次新对话、不改空间默认（默认）'),
                  h('option', { value: 'whitelist-and-save-default' }, '同时保存为空间全局默认模型')
                )
              ),
              h('div', null,
                h('label', { style: { display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 } }, '子空间触发 input-required 授权策略'),
                h('select', { className: 'dshws-select', value: globalDraft.inputRequiredPolicy, onChange: function (e) { setGlobalDraft(Object.assign({}, globalDraft, { inputRequiredPolicy: e.target.value })) } },
                  h('option', { value: 'tiered' }, '分级授权（普通提问有依据可代答；权限审批一律转用户 · 默认）'),
                  h('option', { value: 'always-escalate' }, '全部人工拍板（任何提问与审批一律转用户）')
                )
              ),
              h('div', null,
                h('label', { style: { display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 } }, '同步委托默认等待秒数（5–600）'),
                h('input', { type: 'number', min: 5, max: 600, className: 'dshws-input', value: globalDraft.defaultWaitSeconds, onChange: function (e) { setGlobalDraft(Object.assign({}, globalDraft, { defaultWaitSeconds: Number(e.target.value) || 180 })) } })
              )
            ),
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13 } },
              h('input', { type: 'checkbox', checked: globalDraft.autoStartSleepingOnWrite !== false, onChange: function (e) { setGlobalDraft(Object.assign({}, globalDraft, { autoStartSleepingOnWrite: e.target.checked })) } }),
              h('span', null, '写操作 / 委托任务遇休眠空间时默认自动按需拉起（只读查询保持离线直读）')
            ),
            h('div', { style: { display: 'flex', justifyContent: 'flex-end' } },
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-primary', disabled: busy, onClick: saveGlobalPolicy }, busy ? '保存中...' : '保存全局团队策略')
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
                  h('span', { className: 'dshws-badge ' + (isCustom ? 'dshws-badge-isolated' : ''), style: { fontSize: 10, padding: '1px 6px' } }, isCustom ? '自定义' : '跟随全局')
                )
              })
            ),
            !selSpaceId
              ? h('div', { className: 'dshws-panel' }, '暂无可配置的工作空间')
              : h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 12 } },
                  h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 } },
                    h('strong', { style: { fontSize: 14 } }, '单空间策略模式：' + ((activeSpaces.find(function (x) { return x.id === selSpaceId }) || {}).name || selSpaceId)),
                    h('select', {
                      className: 'dshws-select',
                      style: { width: 220 },
                      value: spaceDraft.mode === 'custom' ? 'custom' : 'inherit',
                      onChange: function (e) { setSpaceDraft(Object.assign({}, spaceDraft, { mode: e.target.value })) },
                    },
                      h('option', { value: 'inherit' }, '跟随全局策略（默认）'),
                      h('option', { value: 'custom' }, '本空间自定义覆写')
                    )
                  ),
                  spaceDraft.mode !== 'custom'
                    ? h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)', lineHeight: 1.6 } },
                        '当前空间完全继承「全局团队策略」中的全部规则；切换到「本空间自定义覆写」即可为该空间单独定制委托开关、首选模型、边界策略或授权规则。')
                    : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
                        h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13 } },
                          h('input', { type: 'checkbox', checked: spaceDraft.allowDelegation !== false, onChange: function (e) { setSpaceDraft(Object.assign({}, spaceDraft, { allowDelegation: e.target.checked })) } }),
                          h('span', null, '允许主对话向该空间派发跨空间远程委托任务')
                        ),
                        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(240px,1fr))', gap: 10 } },
                          h('div', null,
                            h('label', { style: { display: 'block', fontSize: 12, marginBottom: 4 } }, '对话复用策略（留空跟随全局）'),
                            h('select', { className: 'dshws-select', value: spaceDraft.sessionReusePolicy || '', onChange: function (e) { setSpaceDraft(Object.assign({}, spaceDraft, { sessionReusePolicy: e.target.value || undefined })) } },
                              h('option', { value: '' }, '跟随全局'),
                              h('option', { value: 'tri-mode' }, '三分法标准'),
                              h('option', { value: 'conservative' }, '保守优先新开'),
                              h('option', { value: 'aggressive' }, '激进优先复用')
                            )
                          ),
                          h('div', null,
                            h('label', { style: { display: 'block', fontSize: 12, marginBottom: 4 } }, '沙箱边界联动'),
                            h('select', { className: 'dshws-select', value: spaceDraft.sandboxBoundaryPolicy || '', onChange: function (e) { setSpaceDraft(Object.assign({}, spaceDraft, { sandboxBoundaryPolicy: e.target.value || undefined })) } },
                              h('option', { value: '' }, '跟随全局'),
                              h('option', { value: 'auto-inside-decide-outside' }, '沙箱内自动建区、沙箱外先决策'),
                              h('option', { value: 'auto-extend' }, '自动追加 extraDir'),
                              h('option', { value: 'strict-reject' }, '严格拒绝越界')
                            )
                          ),
                          h('div', null,
                            h('label', { style: { display: 'block', fontSize: 12, marginBottom: 4 } }, 'input-required 授权策略'),
                            h('select', { className: 'dshws-select', value: spaceDraft.inputRequiredPolicy || '', onChange: function (e) { setSpaceDraft(Object.assign({}, spaceDraft, { inputRequiredPolicy: e.target.value || undefined })) } },
                              h('option', { value: '' }, '跟随全局'),
                              h('option', { value: 'tiered' }, '分级授权'),
                              h('option', { value: 'always-escalate' }, '全部人工拍板')
                            )
                          ),
                          h('div', null,
                            h('label', { style: { display: 'block', fontSize: 12, marginBottom: 4 } }, '新建委托首选模型（白名单内 provider/model，可选）'),
                            h('input', { className: 'dshws-input', placeholder: '留空使用空间默认或每次指定', value: spaceDraft.preferredModel || '', onChange: function (e) { setSpaceDraft(Object.assign({}, spaceDraft, { preferredModel: e.target.value })) } })
                          )
                        )
                      ),
                  h('div', { style: { display: 'flex', justifyContent: 'flex-end' } },
                    h('button', { type: 'button', className: 'dshws-btn dshws-btn-primary', disabled: busy, onClick: savePerSpacePolicy }, busy ? '保存中...' : '保存该空间策略')
                  )
                )
          )
        )
      }

      // ── 组件 5：工作空间大厅主面板（Fluent 2 桌面级控制台） ──────────────────
      function WorkspaceHallMain() {
        var st = useWsStore()
        React.useEffect(function () {
          void refreshMainData()
        }, [])

        function doImportTemplate() {
          void store.prompt({
            owner: 'hall',
            title: '导入工作空间模板 JSON',
            description: '粘贴从其他空间导出的脱敏模板 JSON，导入后即可在创建工作空间时选用。',
            placeholder: '{"schema":"dsh-workspaces/template@v2", ...}',
            multiline: true,
            confirmText: '导入模板',
          }).then(function (raw) {
            if (!raw || !raw.trim()) return
            var parsed
            try { parsed = JSON.parse(raw) } catch (_e) { store.toast('JSON 格式无效', 'error'); return }
            void postJson('/spaces/import-template', {
              template: parsed,
              createOpts: null,
            }).then(function (r) {
              store.toast(r.ok ? '模板已导入并保存' : (r.error || '导入失败'), r.ok ? 'info' : 'error')
              void refreshMainData()
            })
          })
        }

        if (st.hallSubView === 'create') {
          return h('div', { className: 'dshws-root' },
            h(CreateWorkspaceView, { onBack: function () { store.set({ hallSubView: 'home' }) } }),
            h(PromptModal, { owner: 'hall' })
          )
        }
        if (st.hallSubView === 'create-template') {
          return h('div', { className: 'dshws-root' },
            h(CreateWorkspaceView, { templateMode: true, onBack: function () { store.set({ hallSubView: 'home' }) } }),
            h(PromptModal, { owner: 'hall' })
          )
        }
        if (st.hallSubView === 'select') {
          return h('div', { className: 'dshws-root' },
            h(SelectWorkspaceView, { onBack: function () { store.set({ hallSubView: 'home' }) } }),
            h(PromptModal, { owner: 'hall' })
          )
        }
        if (st.hallSubView === 'details') {
          return h('div', { className: 'dshws-root' },
            h(DetailsWorkspaceView, { onBack: function () { store.set({ hallSubView: 'home' }) } }),
            h(PromptModal, { owner: 'hall' })
          )
        }
        if (st.hallSubView === 'events') {
          return h('div', { className: 'dshws-root' },
            h(EventsCenterView, { onBack: function () { store.set({ hallSubView: 'home' }) } }),
            h(PromptModal, { owner: 'hall' })
          )
        }
        if (st.hallSubView === 'doctor') {
          return h('div', { className: 'dshws-root' },
            h(SpaceDoctorView, { onBack: function () { store.set({ hallSubView: 'home' }) } }),
            h(PromptModal, { owner: 'hall' })
          )
        }
        if (st.hallSubView === 'team') {
          return h('div', { className: 'dshws-root' },
            h(TeamBoardView, { onBack: function () { store.set({ hallSubView: 'home' }) } }),
            h(PromptModal, { owner: 'hall' })
          )
        }

        var activeSpaces = st.spaces.filter(function (s) { return !s.archived })
        var runningCount = activeSpaces.filter(function (s) { return s.runtime && (s.runtime.state === 'running' || s.runtime.state === 'keepalive') }).length
        var tplCount = (st.catalog && st.catalog.templates && st.catalog.templates.length) || 0
        var evtCount = (st.events && st.events.length) || 0

        return h('div', { className: 'dshws-root' },
          h(PromptModal, { owner: 'hall' }),
          h('div', { className: 'dshws-hall' },
            h('div', { className: 'dshws-topbar' },
              h('div', { className: 'dshws-stat-strip' },
                h('span', { className: 'dshws-badge' }, hasNativeTabsBridge() ? t('viewModeNative') : t('viewModeWebview')),
                h('span', { className: 'dshws-badge' }, '运行中 ' + runningCount + ' / 共 ' + activeSpaces.length),
                h('span', { className: 'dshws-badge' }, '模板 ' + tplCount)
              ),
              h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm',
                  onClick: function () { store.set({ hallSubView: 'events' }) },
                }, '变更审批' + (evtCount > 0 ? (' (' + evtCount + ')') : '')),
                h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: doImportTemplate }, t('importTpl')),
                h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm',
                  onClick: function () {
                    var next = st.lang === 'zh' ? 'en' : 'zh'
                    try { window.localStorage && window.localStorage.setItem('dsh-workspaces/lang', next) } catch (_e) {}
                    store.set({ lang: next })
                  },
                }, st.lang === 'zh' ? 'EN' : '中文')
              )
            ),

            h('div', { className: 'dshws-hero' },
              h('div', { className: 'dshws-whale' }, h(WhaleLogoSvg)),
              h('div', { style: { minWidth: 0, flex: 1 } },
                h('h1', { className: 'dshws-hero-title' }, t('workspaces')),
                h('p', { className: 'dshws-hero-sub' }, '每个工作空间都是近似独立的 DeepSeek Harness：既可复用主界面插件与共享池，也支持独立安装独占插件、直连未启用 MCP、分层凭据与长期常驻。')
              )
            ),

            evtCount > 0 && h('div', { className: 'dshws-event-strip' },
              h('div', { style: { fontSize: 13 } },
                h('strong', { style: { marginRight: 8 } }, '有 ' + evtCount + ' 条跨空间变更事件等待审批'),
                h('span', { style: { color: 'var(--dsw-alias-label-secondary,#9ca3af)', fontSize: 12.5 } }, st.events[0] ? st.events[0].title : '')
              ),
              h('button', {
                type: 'button',
                className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                onClick: function () { store.set({ hallSubView: 'events' }) },
              }, '立即前往审批')
            ),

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
                    h('span', { className: 'dshws-badge' }, activeSpaces.length + ' 个')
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
                    '创建工作空间模板',
                    h('span', { className: 'dshws-badge' }, tplCount + ' 个')
                  ),
                  h('div', { className: 'dshws-card-desc' }, '直接走一遍完整配置向导并保存为通用模板，无需先建空间；新建空间第一步即可整套套用并微调。')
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
                    '变更审批与历史中心',
                    evtCount > 0
                      ? h('span', { className: 'dshws-badge dshws-badge-warn' }, evtCount + ' 条待处理')
                      : h('span', { className: 'dshws-badge' }, '0 待处理'),
                    h('span', { className: 'dshws-badge' }, '历史 ' + ((st.eventHistory && st.eventHistory.length) || 0) + ' 条')
                  ),
                  h('div', { className: 'dshws-card-desc' }, '集中审批跨主界面与空间的插件增删、共享 MCP 下线、独占扩展、定时任务常驻提醒与目录告警，并随时回溯过往全部审批历史记录。')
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
                    '空间体检医生',
                    (st.doctorReports && st.doctorReports[0])
                      ? h('span', {
                          className: 'dshws-badge ' + (st.doctorReports[0].overallHealth === 'unhealthy' ? 'dshws-badge-danger' : (st.doctorReports[0].overallHealth === 'warning' ? 'dshws-badge-warn' : 'dshws-tag-main')),
                        }, st.doctorReports[0].overallHealth === 'unhealthy' ? '上次有异常' : (st.doctorReports[0].overallHealth === 'warning' ? '上次有警告' : '上次健康'))
                      : null,
                    h('span', { className: 'dshws-badge' }, '报告 ' + ((st.doctorReports && st.doctorReports.length) || 0) + ' 份')
                  ),
                  h('div', { className: 'dshws-card-desc' }, '一键对全部或单个空间做 8 维深度诊断（目录/崩溃/硬件水位/失效插件/离线 MCP/配置/凭据锁），报告永久保存于插件目录随时回查并支持按项一键修复。')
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
                    '跨空间团队看板',
                    h('span', { className: 'dshws-badge dshws-badge-isolated' }, '协作与策略')
                  ),
                  h('div', { className: 'dshws-card-desc' }, '统一查看跨空间活跃委托角色、共享任务板与一键跳转，并集中配置全局与各空间自定义的路由、选模、沙箱联动及分级授权策略。')
                )
              )
            )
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
          var item = { id: 'blk-' + Date.now(), title: newTitle.trim() || '自定义注入块', text: newText, enabled: true, order: 10 }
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
            void saveContext({ customBlocks: arr }, '已删除自定义块')
          } else {
            var spArr = ((preview.spaceContext && preview.spaceContext.mandatoryBlocks) || []).filter(function (b) { return b.id !== rawId })
            void saveContext({ mandatoryBlocks: spArr }, '已删除空间必注块')
          }
        }

        function resetLayerOverrides() {
          if (missingSession || !preview) return
          if (!window.confirm(tab === 'session' ? '确定撤销当前对话的全部上下文覆写与自定义块？' : '确定撤销本空间必注层的全部覆写与自定义块？')) return
          void saveContext({ scope: tab }, '已恢复默认上下文', true)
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
                h('strong', { style: { fontSize: 12.5 } }, blk.title),
                h('span', { className: 'dshws-badge', style: { fontSize: 11 } }, blk.layer === 'session' ? '单对话' : (blk.layer === 'runtime' ? '内核/插件' : '空间必注')),
                h('span', { className: 'dshws-badge', style: { fontSize: 11 } }, '~' + blk.estimatedTokens + ' tok'),
                blk.overridden && h('span', { className: 'dshws-badge', style: { fontSize: 11, borderColor: '#3b82f6', color: '#60a5fa' } }, blk.overriddenBy === 'session' ? '本对话已覆写' : '空间已覆写'),
                !blk.enabled && h('span', { className: 'dshws-badge', style: { fontSize: 11, borderColor: '#ef4444', color: '#ef4444' } }, '已禁用')
              ),
              h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm',
                  onClick: function () { saveOverride(blk.sourceId, { disabled: blk.enabled, overrideText: blk.overridden ? blk.effectiveText : null }) },
                }, blk.enabled ? '禁用' : '启用'),
                !isEditing && h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm',
                  onClick: function () {
                    setEditingId(blk.sourceId)
                    setEditingText(blk.effectiveText || blk.originalText || '')
                  },
                }, '编辑/覆写'),
                blk.overridden && h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm',
                  onClick: function () { saveOverride(blk.sourceId, null) },
                }, '恢复原文'),
                isCustom && blk.layer === tab && h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                  onClick: function () { deleteCustomBlock(blk.sourceId, blk.layer) },
                }, '删除')
              )
            ),
            blk.originPath && h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary,#6b7280)', marginBottom: 6, wordBreak: 'break-all' } }, '来源文件：' + blk.originPath),
            isEditing
              ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, marginTop: 6 } },
                  h('textarea', {
                    className: 'dshws-textarea',
                    style: { minHeight: 160 },
                    value: editingText,
                    onChange: function (e) { setEditingText(e.target.value) },
                  }),
                  h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                    h('span', null, '仅内存覆写，绝不改动磁盘原文件 · ' + editingText.length + ' 字符'),
                    h('div', { style: { display: 'flex', gap: 6 } },
                      h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { setEditingId(null) } }, '取消'),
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
                      }, '保存（下一轮生效）')
                    )
                  )
                )
              : h('div', null,
                  h('pre', { className: 'dshws-ctx-pre' }, shownText || '(空 / 已禁用)'),
                  isLong && h('button', {
                    type: 'button',
                    className: 'dshws-ctx-more',
                    onClick: function () {
                      var next = Object.assign({}, expanded)
                      next[blk.sourceId] = !isExp
                      setExpanded(next)
                    },
                  }, isExp ? '收起内容 ▲' : ('展开全文（共 ' + lines.length + ' 行 / ' + textBody.length + ' 字）▼'))
                )
          )
        }

        var segments = (preview && preview.budgetSegments) || []
        var grandTotal = (preview && preview.grandTotalTokens) || 0
        var blocks = (!missingSession && preview && preview.blocks) || []
        var categories = [
          { id: 'system', title: '① 系统提示词与空间指令', color: '#a855f7', tag: '持久 · 下步生效', items: blocks.filter(function (b) { return b.category === 'system' }) },
          { id: 'rules', title: '③ 规则与多目录注入（AGENTS.md / 运行时上下文）', color: '#3b82f6', tag: '支持内存覆写，不改原文件', items: blocks.filter(function (b) { return b.category === 'rules' }) },
          { id: 'ledger', title: '④ 项目台账记忆注入', color: '#10b981', tag: '空间独立台账', items: blocks.filter(function (b) { return b.category === 'ledger' }) },
          { id: 'session', title: '⑤ 当前对话独立自定义块', color: '#ec4899', tag: '仅作用于本对话', items: blocks.filter(function (b) { return b.category === 'session' }) },
        ]

        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
          // 顶部操作条：层级切换 + 对话选择 + 新增 + 刷新 + 撤销
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 } },
            h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm ' + (tab === 'space' ? 'dshws-btn-primary' : ''), onClick: function () { setTab('space') } }, '空间必注层（全对话）'),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm ' + (tab === 'session' ? 'dshws-btn-primary' : ''), onClick: function () { setTab('session') } }, '单对话层（仅本对话）'),
              tab === 'session' && preview && preview.knownSessions && preview.knownSessions.length > 0 && h('select', {
                className: 'dshws-select',
                style: { width: 230, height: 28, padding: '2px 8px', fontSize: 12 },
                value: sid,
                onChange: function (e) { setSid(e.target.value) },
              },
                h('option', { value: '' }, '-- 选择对话 --'),
                preview.knownSessions.map(function (s) { return h('option', { key: s, value: s }, s) })
              )
            ),
            h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
              h('button', { type: 'button', disabled: missingSession || !preview, className: 'dshws-btn dshws-btn-sm dshws-btn-primary', onClick: function () { setAddingCustom(!addingCustom) } }, '＋ 新增注入块'),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { void loadPreview(tab === 'session' ? sid : '') } }, '刷新'),
              h('button', { type: 'button', disabled: missingSession || !preview, className: 'dshws-btn dshws-btn-sm dshws-btn-danger', onClick: resetLayerOverrides }, '撤销本层覆写')
            )
          ),

          missingSession && h('p', { role: 'status' }, '请先选择对话，或从目标对话的上下文按钮进入。'),
          // 顶部彩色分段预算进度条（一眼看出谁最占上下文 Token）
          preview && h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 8, padding: '12px 14px' } },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', fontSize: 12.5 } },
              h('strong', null, '上下文预算构成（估算总计 ~' + grandTotal + ' tokens）'),
              h('span', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                '文本注入 ~' + preview.totalTokens + ' tok · 工具定义 ~' + ((preview.toolsBudget && preview.toolsBudget.estimatedTokens) || 0) + ' tok')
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
            h('strong', { style: { fontSize: 13 } }, tab === 'session' ? '新增单对话自定义注入块（仅对当前对话生效）' : '新增空间必注自定义块（对本空间每个对话生效）'),
            h('input', { className: 'dshws-input', placeholder: '块标题（如：架构红线 / 本轮重点）', value: newTitle, onChange: function (e) { setNewTitle(e.target.value) } }),
            h('textarea', { className: 'dshws-textarea', style: { minHeight: 110 }, placeholder: '输入要注入给模型的指令内容...', value: newText, onChange: function (e) { setNewText(e.target.value) } }),
            h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8 } },
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { setAddingCustom(false) } }, '取消'),
              h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', onClick: addCustomBlock }, '确认添加（下轮生效）')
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
                h('strong', { style: { fontSize: 13 } }, '② 工具定义预算（共 ' + preview.toolsBudget.totalTools + ' 个工具 · ~' + preview.toolsBudget.estimatedTokens + ' tok）'),
                h('span', { className: 'dshws-badge', style: { fontSize: 11 } }, '在工具门控/L2 白名单中调整')
              ),
              h('span', { style: { fontSize: 12, opacity: 0.7 } }, collapsedCat.tools ? '▸ 展开' : '▾ 收起')
            ),
            !collapsedCat.tools && h('div', { className: 'dshws-ctx-card-body' },
              (preview.toolsBudget.groups || []).map(function (g) {
                return h('div', { key: g.groupId, style: { display: 'flex', justifyContent: 'space-between', fontSize: 12, padding: '4px 8px', borderRadius: 6, background: 'var(--dsw-alias-bg-base,#111318)' } },
                  h('span', null, g.groupId + ' (' + g.count + ' 个工具)'),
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
                  h('strong', { style: { fontSize: 13 } }, cat.title + '（' + cat.items.length + ' 项 · ~' + catTokens + ' tok）'),
                  h('span', { className: 'dshws-badge', style: { fontSize: 11 } }, cat.tag)
                ),
                h('span', { style: { fontSize: 12, opacity: 0.7 } }, isCollapsed ? '▸ 展开' : '▾ 收起')
              ),
              !isCollapsed && h('div', { className: 'dshws-ctx-card-body' },
                cat.items.length === 0
                  ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)', padding: '6px 4px' } }, '本分区暂无条目')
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
          if (!lastRecord.current) return store.toast('请等待空间配置加载完成', 'error')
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
          { id: 'context', label: '上下文管理' },
          { id: 'tools', label: '工具与 MCP 白名单' },
          { id: 'models', label: '模型与提供商管理' },
          { id: 'plugins', label: '插件白名单' },
          { id: 'skills', label: 'Skills 白名单' },
          { id: 'dirs', label: '目录与环境变量' },
          { id: 'about', label: '空间详情与状态' },
        ]

        // 合并主界面插件列表 + 当前空间已有插件，避免已选插件丢失可见性
        var allPluginItems = []
        var seenPkg = {}
        ;(mainCat.plugins || []).concat(selPlugins).forEach(function (pkg) {
          if (!pkg || seenPkg[pkg]) return
          seenPkg[pkg] = true
          allPluginItems.push({ id: pkg, label: pkg, tag: (mainCat.plugins || []).indexOf(pkg) === -1 ? '主界面未装' : '' })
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
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
              h('div', { style: { fontWeight: 700, fontSize: 15, padding: '4px 10px 6px', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                h('span', null, (st.spaceInfo && st.spaceInfo.spaceName) || t('spaceSettings')),
                renderIsolationBadge(isIsolatedSpace ? 'isolated' : 'normal', true)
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

            h('div', null,
              sec === 'context' && h(ContextEditorPanel, { initialSessionId: st.activeSessionId }),

              sec === 'tools' && h('div', { className: 'dshws-panel' },
                (function () {
                  var allTriGroups = (tri && tri.groups) || []
                  var mcpGroups = allTriGroups.filter(function (g) { return g.kind === 'mcp' })
                  var nonMcpGroups = allTriGroups.filter(function (g) { return g.kind !== 'mcp' })
                  var groupLabelMap = {
                    'builtin:core': '核心内置工具（搜索、待办、提问与基础能力）',
                    'builtin:filesystem': '文件读写与检索（Read / Write / Edit / Glob / Grep）',
                    'builtin:shell': '终端与命令执行（PowerShell / Bash / Shell）',
                    'builtin:subagent': '子代理与智能体团队（Subagent / TeamTask）',
                    'builtin:skills': '技能加载工具（Skill）',
                    'plugin:dsh-isolated-workspaces': '工作空间常驻管理工具（永久放行）',
                    'plugin:dsh-ledger-memory': '项目台账记忆工具（ledger_*）',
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
                        h('span', { className: 'dshws-badge' }, g.toolCount + ' 工具'),
                        g.intermediateDisabled && h('span', { className: 'dshws-badge' }, '已装但被 L2 禁用'),
                        !g.connected && h('span', { className: 'dshws-badge' }, g.disconnectedReason || '全局未接入')
                      )
                    )
                  }
                  var enabledMcpCount = mcpGroups.filter(function (g) { return g.connected && g.l2Allowed }).length
                  var enabledMcpTools = mcpGroups.filter(function (g) { return g.connected && g.l2Allowed }).reduce(function (sum, g) { return sum + (g.toolCount || 0) }, 0)
                  return h(React.Fragment, null,
                    h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap', gap: 8 } },
                      h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                        h('strong', null, isIsolatedSpace
                          ? 'MCP 服务器白名单（隔离模式 · 全部直连独立运行）'
                          : 'MCP 服务器白名单（与主界面共享池同步 · 三态）'),
                        h('span', { className: 'dshws-badge', style: { borderColor: '#10b981', color: '#10b981' } },
                          (isIsolatedSpace ? '已生效 ' : '共享池已生效 ') + enabledMcpCount + ' 个（' + enabledMcpTools + ' 工具）')
                      ),
                      isIsolatedSpace
                        ? h('span', { className: 'dshws-badge dshws-badge-isolated' }, '🛡 隔离模式 · 不连接主界面共享 MCP 池')
                        : h('button', {
                            type: 'button',
                            className: 'dshws-btn dshws-btn-sm',
                            onClick: function () {
                              void postJson('/mcp/sync', {}).then(function (r) {
                                var sync = r.data && r.data.synced
                                if (!r.ok || !sync || !sync.ok) return store.toast(r.error || (sync && (sync.error || sync.reason)) || 'MCP 同步失败', 'error')
                                void requestJson('/tools/tristate').then(function (r) { if (r.ok) setTri(r.data) })
                                store.toast('已同步主界面共享 MCP 池')
                              })
                            },
                          }, '刷新并同步共享 MCP 池')
                    ),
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
                      h('span', null, '当前空间的共享 MCP 代理暂未连通（下方为从主界面配置兜底读出的 MCP 列表），重载本空间即可恢复实时共享同步。'),
                      h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: triggerSpaceSelfReload }, '↻ 重载恢复')
                    ),
                    mcpGroups.length === 0
                      ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)', padding: '6px 2px 10px' } }, '暂未检测到可用的 MCP 服务器。')
                      : mcpGroups.map(renderGroupRow),
                    h('div', { style: { marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.14))' } },
                      h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, flexWrap: 'wrap', gap: 8 } },
                        h('strong', { style: { fontSize: 13.5 } }, '内置与插件工具组白名单（非 MCP · 高级开关）'),
                        h('span', { className: 'dshws-badge' }, nonMcpGroups.length + ' 组')
                      ),
                      h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)', marginBottom: 8 } },
                        '以下为 DSH 内置基础能力与插件工具分组（并非 MCP 服务器），一般保持勾选即可；取消勾选将阻止本空间对话调用对应内置工具。'),
                      nonMcpGroups.map(renderGroupRow)
                    )
                  )
                })(),
                // Q5 + Q9 + Q10：主界面存在但未启用的 MCP 一键导入本空间独立直连 + 本空间已直连 MCP 管理
                h('div', { style: { marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.14))', display: 'flex', flexDirection: 'column', gap: 10 } },
                  h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 } },
                    h('strong', { style: { fontSize: 13.5 } }, '空间独立直连 MCP（单开独立进程 · 同名时优先于共享池）'),
                    h('span', { className: 'dshws-badge' }, '已独立直连 ' + Object.keys(mainCat.directMcpServers || {}).length + ' 个' + (isIsolatedSpace ? '' : '（上方已勾选的走共享池已生效）'))
                  ),
                  h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)', lineHeight: 1.55 } },
                    '上方已勾选且连通的 MCP 已通过主界面共享池直接生效，无需在此重复直连；本区仅用于在左侧栏「插件 → 连接器」添加本空间专属 MCP，或把主界面未启用/已禁用的 MCP 单独在本空间拉起（绝不改变主界面开关）。'),
                  Object.keys(mainCat.directMcpServers || {}).length > 0 && h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 8 } },
                    Object.keys(mainCat.directMcpServers || {}).map(function (srvName) {
                      return h('div', { key: srvName, className: 'dshws-badge dshws-tag-main', style: { padding: '4px 10px' } },
                        h('span', null, '直连：' + srvName),
                        h('button', {
                          type: 'button',
                          style: { border: 0, background: 'transparent', color: 'inherit', cursor: 'pointer', marginLeft: 4, fontWeight: 700 },
                          title: '移除本空间直连 MCP',
                          onClick: function () {
                            void postJson('/direct-mcp/remove', { serverName: srvName }).then(function (r) {
                              if (!r.ok) { store.toast(r.error || '移除失败', 'error'); return }
                              store.set({ needsReload: true })
                              store.toast('已移除直连 MCP「' + srvName + '」，点顶部立即重载生效')
                              void refreshSpaceData()
                            })
                          },
                        }, '×')
                      )
                    })
                  ),
                  ((mainCat.mcp && mainCat.mcp.servers) || []).filter(function (s) { return !s.connected && s.hasConfig && !(mainCat.directMcpServers && mainCat.directMcpServers[s.server]) }).length > 0 && h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                    h('div', { style: { fontSize: 12, fontWeight: 600, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, '主界面已配置但未启用的 MCP（点击即可在本空间单独直连）：'),
                    ((mainCat.mcp && mainCat.mcp.servers) || []).filter(function (s) { return !s.connected && s.hasConfig && !(mainCat.directMcpServers && mainCat.directMcpServers[s.server]) }).map(function (srv) {
                      return h('div', { key: srv.server, style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '7px 10px', borderRadius: 8, background: 'var(--dsw-alias-bg-base,#101217)', border: '1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.14))' } },
                        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
                          h('strong', { style: { fontSize: 12.5 } }, srv.server),
                          h('span', { className: 'dshws-badge dshws-badge-warn' }, srv.mainDisabled ? '主界面已禁用' : '主界面未连接')
                        ),
                        h('button', {
                          type: 'button',
                          className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                          onClick: function () {
                            void postJson('/direct-mcp/add', { serverName: srv.server, serverConfig: srv.mainConfig }).then(function (r) {
                              if (!r.ok) { store.toast(r.error || '导入直连失败', 'error'); return }
                              store.set({ needsReload: true })
                              store.toast('已将「' + srv.server + '」导入为本空间独立直连，点顶部立即重载生效')
                              void refreshSpaceData()
                            })
                          },
                        }, '在本空间单独直连')
                      )
                    })
                  )
                ),
                h('div', { style: { marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1))', display: 'flex', flexDirection: 'column', gap: 10 } },
                  h(ChecklistSelector, {
                    title: '轻量 JS 扩展工具白名单（存于主界面工具库，勾选后零重启热生效）',
                    items: (mainCat.localTools || []).map(function (lt) {
                      return { id: lt.name, label: lt.name, desc: lt.description || '' }
                    }),
                    selected: selLocalTools,
                    onChange: setSelLocalTools,
                    emptyText: '主界面轻量工具库暂无工具（可在空间对话中直接让 AI 编写并热加载）',
                  }),
                  h('div', { style: { textAlign: 'right' } },
                    h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-primary dshws-btn-sm',
                      onClick: function () { savePatch({ allowedLocalTools: selLocalTools }) },
                    }, '保存轻量工具白名单')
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
                          base.push({ key: k, provider: spv.id, providerName: (spv.displayName || spv.id) + '（空间专属）', id: m.id, name: m.name || m.id })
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
                      h('strong', { style: { fontSize: 13.5 } }, '本空间专属模型提供商（增 / 改 / 删 · 支持一键拉取模型）'),
                      h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)', marginTop: 2, lineHeight: 1.55 } },
                        '支持两种方式添加：既可直接在左下角官方「设置 → 模型」添加（自动归属为本空间专属并自动勾选进白名单、无需重载），也可在此添加并一键拉取远端模型；API 密钥均仅写入空间私有凭据（.credentials.local.yaml），绝不污染主界面。')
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
                    }, '＋ 添加空间专属模型提供商')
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
                        store.toast('请先填写 API Base URL 再拉取模型', 'error')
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
                            error: (r.data && r.data.error) || r.error || '拉取模型失败',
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
                          error: list.length === 0 ? '远端未返回任何可用模型，请在下方手动填写。' : '',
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
                      store.toast('已填入 ' + (discoverState.selectedIds || []).length + ' 个拉取到的模型')
                    }

                    var filteredCandidates = (discoverState.candidates || []).filter(function (c) {
                      var q = String(discoverState.query || '').trim().toLowerCase()
                      if (!q) return true
                      return String(c.id || '').toLowerCase().indexOf(q) >= 0 || String(c.name || '').toLowerCase().indexOf(q) >= 0
                    })

                    return h('div', { style: { padding: 14, borderRadius: 10, background: 'var(--dsw-alias-bg-base,#101217)', border: '1px solid rgba(59,130,246,0.45)', display: 'flex', flexDirection: 'column', gap: 10 } },
                      h('strong', { style: { fontSize: 13 } }, provForm.isNew ? '新增空间专属模型提供商' : ('编辑空间专属提供商：' + provForm.id)),
                      h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: 10 } },
                        h('div', null,
                          h('label', { style: { display: 'block', fontSize: 12, marginBottom: 4 } }, 'Provider ID（英文标识，如 siliconflow / my-relay）*'),
                          h('input', {
                            className: 'dshws-input',
                            disabled: !provForm.isNew,
                            placeholder: '如 my-relay',
                            value: provForm.id,
                            onChange: function (e) { var v = e.target.value; setProvForm(function (p) { return p ? Object.assign({}, p, { id: v }) : p }) },
                          })
                        ),
                        h('div', null,
                          h('label', { style: { display: 'block', fontSize: 12, marginBottom: 4 } }, '显示名称'),
                          h('input', {
                            className: 'dshws-input',
                            placeholder: '如 硅基流动 / 我的中转站',
                            value: provForm.displayName,
                            onChange: function (e) { var v = e.target.value; setProvForm(function (p) { return p ? Object.assign({}, p, { displayName: v }) : p }) },
                          })
                        )
                      ),
                      h('div', { style: { display: 'grid', gridTemplateColumns: '220px 1fr', gap: 10 } },
                        h('div', null,
                          h('label', { style: { display: 'block', fontSize: 12, marginBottom: 4 } }, 'API 协议'),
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
                        h('label', { style: { display: 'block', fontSize: 12, marginBottom: 4 } }, provForm.isNew ? 'API Key（仅写入本空间私有凭据，留空表示无密钥本地接口）' : '更新 API Key（留空保持已保存密钥不变，拉取模型时自动复用已存密钥）'),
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
                          }, provForm.showKey ? '隐藏' : '显示')
                        )
                      ),
                      h('div', null,
                        h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4, flexWrap: 'wrap', gap: 6 } },
                          h('label', { style: { fontSize: 12 } }, '模型列表（可点右侧「拉取模型」勾选，或每行手填 "模型ID | 显示名称"）*'),
                          h('button', {
                            type: 'button',
                            className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                            disabled: discoverState.loading,
                            onClick: triggerDiscover,
                          }, discoverState.loading ? '正在拉取模型...' : '↻ 拉取模型')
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
                                ? '正在从接口拉取可用模型...'
                                : ('拉取到 ' + (discoverState.candidates || []).length + ' 个候选模型（已选 ' + (discoverState.selectedIds || []).length + '）')),
                            h('button', {
                              type: 'button',
                              className: 'dshws-btn dshws-btn-sm',
                              onClick: function () { setDiscoverState(function (d) { return Object.assign({}, d, { open: false }) }) },
                            }, '收起')
                          ),
                          discoverState.error && h('div', { style: { fontSize: 12, color: '#ef4444' } }, discoverState.error),
                          !discoverState.loading && (discoverState.candidates || []).length > 0 && h(React.Fragment, null,
                            h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
                              h('input', {
                                className: 'dshws-input',
                                style: { flex: 1, minWidth: 160, height: 28, fontSize: 12 },
                                placeholder: '搜索拉取到的模型 ID 或名称...',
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
                              }, '全选当前 (' + filteredCandidates.length + ')'),
                              h('button', {
                                type: 'button',
                                className: 'dshws-btn dshws-btn-sm',
                                onClick: function () { setDiscoverState(function (d) { return Object.assign({}, d, { selectedIds: [] }) }) },
                              }, '清空已选')
                            ),
                            h('div', { style: { maxHeight: 220, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 3, padding: '2px 0' } },
                              filteredCandidates.length === 0
                                ? h('div', { style: { fontSize: 12, opacity: 0.65, padding: 8, textAlign: 'center' } }, '无匹配的模型')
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
                              }, '确认填入已选模型 (' + (discoverState.selectedIds || []).length + ')')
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
                        h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', disabled: provBusy, onClick: function () { setProvForm(null); setDiscoverState({ loading: false, open: false, candidates: [], selectedIds: [], query: '', error: '' }) } }, '取消'),
                        h('button', {
                          type: 'button',
                          className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                          disabled: provBusy,
                          onClick: function () {
                            var cleanId = String(provForm.id || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-')
                            var cleanUrl = String(provForm.baseURL || '').trim()
                            var modelsArr = parseProvModels(provForm.modelsText, provForm.modelMetaById)
                            if (!cleanId) { store.toast('请填写 Provider ID', 'error'); return }
                            if (!cleanUrl) { store.toast('请填写 API Base URL', 'error'); return }
                            if (modelsArr.length === 0) { store.toast('请至少填写或拉取一个模型', 'error'); return }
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
                              if (!r.ok) { store.toast(r.error || '保存失败', 'error'); return }
                              setProvForm(null)
                              setDiscoverState({ loading: false, open: false, candidates: [], selectedIds: [], query: '', error: '' })
                              store.set({ needsReload: true })
                              store.toast('已保存空间专属模型提供商「' + cleanId + '」并自动加入白名单，点击顶部「立即重载」生效')
                              void loadSpaceProviders()
                              void refreshSpaceInfo()
                            })
                          },
                        }, provBusy ? '保存中...' : '保存提供商')
                      )
                    )
                  })(),
                  spaceProviders.length === 0 && !provForm
                    ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, '当前无空间专属模型提供商。点击上方按钮可直接为本空间独立接入任意兼容 API。')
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
                                h('span', { className: 'dshws-badge ' + (spv.hasApiKey ? 'dshws-tag-main' : '') }, spv.hasApiKey ? '密钥已配（空间私有）' : '无密钥'),
                                h('span', { className: 'dshws-badge' }, ((spv.models && spv.models.length) || 0) + ' 个模型')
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
                              }, '编辑'),
                              h('button', {
                                type: 'button',
                                className: 'dshws-btn dshws-btn-sm dshws-btn-danger',
                                onClick: function () {
                                  void postJson('/space-providers/delete', { providerId: spv.id }).then(function (r) {
                                    if (!r.ok) { store.toast(r.error || '删除失败', 'error'); return }
                                    store.set({ needsReload: true })
                                    store.toast('已删除空间专属提供商「' + spv.id + '」及空间私有密钥')
                                    void loadSpaceProviders()
                                    void refreshSpaceInfo()
                                  })
                                },
                              }, '删除')
                            )
                          )
                        })
                      )
                )
              ),

              sec === 'plugins' && h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 14 } },
                h('div', { style: { padding: '10px 12px', borderRadius: 8, background: 'var(--dsw-alias-bg-base,#101217)', border: '1px solid var(--dsw-alias-border-l2,rgba(148,163,184,0.16))', fontSize: 12.5, lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                  h('strong', { style: { color: 'var(--dsw-alias-label-primary,#f3f4f6)' } }, '本空间独占插件（' + ((mainCat.exclusivePlugins && mainCat.exclusivePlugins.length) || 0) + ' 个）：'),
                  (mainCat.exclusivePlugins && mainCat.exclusivePlugins.length > 0)
                    ? mainCat.exclusivePlugins.map(function (ep) { return ep.name + (ep.enabled ? '' : '（已停用）') }).join('、')
                    : '暂无。你可以直接在左侧栏官方「插件 / 插件市场」为本空间独立安装主界面没有的插件，重载时会自动保留绝不丢失。'
                ),
                isIsolatedSpace && h('div', { style: { padding: '10px 12px', borderRadius: 8, background: 'rgba(139,92,246,0.10)', border: '1px solid rgba(139,92,246,0.35)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', fontSize: 12.5 } },
                  h('span', null, '🛡 隔离模式默认不写入主界面插件配置；需要拉取主界面插件设置或数据时请手动按需同步：'),
                  h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                    h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                      onClick: function () { setSpSyncPlugModal(true) },
                    }, '⚙ 从主界面同步插件配置（按需勾选）'),
                    h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      disabled: spIsoBusy,
                      onClick: function () {
                        setSpIsoBusy(true)
                        postJson('/refresh-isolated-assets', {}).then(function (r) {
                          setSpIsoBusy(false)
                          if (!r.ok) return store.toast(r.error || '刷新失败', 'error')
                          var cnt = (r.data && r.data.refreshedPlugins && r.data.refreshedPlugins.length) || 0
                          store.set({ needsReload: true })
                          store.toast('已刷新 ' + cnt + ' 个物理插件副本、Skills 与轻量工具副本，请重载生效')
                        })
                      },
                    }, '↻ 刷新物理插件副本')
                  )
                ),
                h(PluginCardSelector, {
                  title: '插件白名单（保存后点顶部提示条「立即重载」触发单空间生效）',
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
                      '🛡 隔离模式下已禁用指向主界面的实时 sharedPluginData 联接。如需一次性拷贝某插件的 plugin-data 数据，请使用上方「从主界面同步插件配置（按需勾选）」。'
                    )
                  : h('div', { style: { marginTop: 6, paddingTop: 14, borderTop: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1))', display: 'flex', flexDirection: 'column', gap: 10 } },
                      h('strong', { style: { fontSize: 13.5 } }, '高级：共享主界面 plugin-data 数据目录（按插件勾选）'),
                  h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)', lineHeight: 1.55 } },
                    '默认各空间拥有独立私有 plugin-data；如需某插件（如提示词面板、模型路由等）与主界面共用同一份数据，可在此勾选（底层通过受保护的目录联接实现，删除空间绝不触碰主界面数据）。'),
                  h(ChecklistSelector, {
                    title: '共享主界面 plugin-data 的插件列表（保存后需重载本空间生效）',
                    items: (mainCat.plugins || [])
                      .filter(function (p) { return p && p.source !== 'official' && p.id !== PLUGIN_ID && p.id !== 'dsh-workspaces' })
                      .map(function (p) {
                        var isBridged = (mainCat.bridgeManagedPlugins || []).indexOf(p.id) >= 0
                        return {
                          id: p.id,
                          label: p.title ? (p.title + ' (' + p.id + ')') : p.id,
                          desc: isBridged ? '已通过主 Host 从属桥接模式共享真实数据与代理，无需且禁止挂载目录联接' : (p.description || ''),
                          disabled: isBridged,
                          tag: isBridged ? '已桥接共享' : '',
                        }
                      }),
                    selected: selSharedData,
                    onChange: setSelSharedData,
                    emptyText: '暂无可配置的社区/自定义插件',
                  }),
                  h('div', { style: { textAlign: 'right' } },
                    h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-primary dshws-btn-sm',
                      onClick: function () { savePatch({ sharedPluginData: selSharedData }) },
                    }, '保存共享数据目录设置')
                  )
                )
              ),

              sec === 'skills' && h('div', { className: 'dshws-panel', style: { display: 'flex', flexDirection: 'column', gap: 14 } },
                h('div', { style: { padding: 12, borderRadius: 10, border: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.12))', background: 'var(--dsw-alias-bg-base,#111318)', display: 'flex', flexDirection: 'column', gap: 8 } },
                  h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                    h('div', null,
                      h('strong', { style: { fontSize: 13.5 } }, '永久必载技能：dsh-workspace-guide'),
                      h('span', { className: 'dshws-badge dshws-tag-main', style: { marginLeft: 8 } }, '永久放行 · 不可屏蔽')
                    ),
                    h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      onClick: function () { setShowGuideFull(!showGuideFull) },
                    }, showGuideFull ? '收起技能全文' : '查看技能全文')
                  ),
                  h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                    '向本空间对话说明隔离边界、6 个工作空间管理工具及三层自扩展（Skill / 轻量工具 / 插件）写法。你可以在下方追加本空间专属补充说明：'),
                  showGuideFull && h('pre', { className: 'dshws-ctx-pre', style: { maxHeight: 260, overflow: 'auto' } }, guideSkill.markdown || '加载中...'),
                  h('textarea', {
                    className: 'dshws-textarea',
                    style: { minHeight: 72 },
                    placeholder: '可选：给 dsh-workspace-guide 追加本空间自定义补充段（例如本空间特有的工作约束或常用目录说明）...',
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
                          store.toast('已更新必载技能补充段并热刷新')
                        })
                      },
                    }, '保存必载技能补充段')
                  )
                ),
                h(ChecklistSelector, {
                  title: 'Skills 白名单（保存后零重启热刷新，清空则暂不限制；dsh-workspace-guide 始终放行）',
                  items: allSkillItems,
                  selected: selSkills,
                  onChange: setSelSkills,
                  emptyText: '未检测到可用 Skills',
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
                  h('strong', { style: { display: 'block', marginBottom: 6 } }, '绑定目录（全部平等可读写，且已自动同步到左侧工作区列表）'),
                  h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)', marginBottom: 8 } }, '主目录（cwd + 台账归属）：' + ((st.spaceInfo && st.spaceInfo.primaryDir) || '')),
                  h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 } },
                    h('span', { style: { fontSize: 12.5 } }, '附加目录：'),
                    h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      onClick: function () {
                        void pickDirectory((st.spaceInfo && st.spaceInfo.primaryDir) || '', '添加附加工作目录').then(function (p) {
                          if (!p) return
                          var next = editExtraDirs.indexOf(p) >= 0 ? editExtraDirs : editExtraDirs.concat([p])
                          savePatch({ extraDirs: next })
                        })
                      },
                    }, '📁 选择并添加附加目录')
                  ),
                  editExtraDirs.length === 0
                    ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, '无附加目录')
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
                            }, '移除')
                          )
                        })
                      )
                ),
                h('div', null,
                  h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 } },
                    h('strong', null, '空间专属环境变量（注入本空间 Shell 子进程）'),
                    h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      onClick: function () { setEnvRows(envRows.concat([{ key: '', value: '' }])) },
                    }, '＋ 新增变量')
                  ),
                  envRows.length === 0
                    ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, '暂无自定义环境变量')
                    : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                        envRows.map(function (row, idx) {
                          return h('div', { key: idx, className: 'dshws-input-row' },
                            h('input', {
                              className: 'dshws-input',
                              style: { maxWidth: 200 },
                              placeholder: '变量名 (KEY)',
                              value: row.key,
                              onChange: function (e) {
                                var next = envRows.slice(); next[idx] = { key: e.target.value, value: row.value }; setEnvRows(next)
                              },
                            }),
                            h('span', { style: { opacity: 0.6 } }, '='),
                            h('input', {
                              className: 'dshws-input',
                              placeholder: '变量值 (VALUE)',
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
                  h(IsolationModeEditor, {
                    title: '本空间运行模式与隔离同步（切换后重载生效）',
                    isolationMode: spIsoMode,
                    isolationOptions: spIsoOpts,
                    onChangeMode: setSpIsoMode,
                    onChangeOptions: setSpIsoOpts,
                  }),
                  isIsolatedSpace && curRecNow && curRecNow.isolatedPorts && Object.keys(curRecNow.isolatedPorts).length > 0 &&
                    h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
                      h('span', null, '本空间防冲突独立端口：'),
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
                          if (!r.ok) return store.toast(r.error || '保存失败', 'error')
                          store.set({ needsReload: true })
                          store.toast(modeChanged ? ('已平滑切换至' + (spIsoMode === 'isolated' ? '隔离模式' : '普通模式') + '，请重载本空间生效') : '已保存隔离高级选项，请重载生效')
                          void refreshSpaceInfo()
                        })
                      },
                    }, spIsoBusy ? '处理中...' : '保存运行模式与高级选项'),
                    isIsolatedSpace && h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      disabled: spIsoBusy,
                      onClick: function () { setSpSyncPlugModal(true) },
                    }, '⚙ 从主界面同步插件配置（按需勾选）'),
                    isIsolatedSpace && h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      disabled: spIsoBusy,
                      onClick: function () {
                        setSpIsoBusy(true)
                        postJson('/sync-credentials-snapshot', { mode: 'merge' }).then(function (r) {
                          setSpIsoBusy(false)
                          if (!r.ok) return store.toast(r.error || '凭据同步失败', 'error')
                          var d = r.data || {}
                          store.toast('已增量合并凭据快照：补齐 ' + (d.addedRefs || 0) + ' 项 Key，保留本空间私有 Key ' + (d.preservedLocalRefs || 0) + ' 项（已热生效）')
                          void refreshSpaceInfo()
                        })
                      },
                    }, '🔑 增量同步凭据快照'),
                    isIsolatedSpace && h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      disabled: spIsoBusy,
                      onClick: function () {
                        if (!window.confirm('确定用主界面凭据快照全量覆盖本空间私有凭据？（空间 Web 登录态会自动保留）')) return
                        setSpIsoBusy(true)
                        postJson('/sync-credentials-snapshot', { mode: 'overwrite' }).then(function (r) {
                          setSpIsoBusy(false)
                          if (!r.ok) return store.toast(r.error || '凭据同步失败', 'error')
                          var d = r.data || {}
                          store.toast('已全量覆盖为主界面凭据快照：写入 ' + ((d.addedRefs || 0) + (d.overwrittenRefs || 0)) + ' 项 Key（已热生效）')
                          void refreshSpaceInfo()
                        })
                      },
                    }, '全量覆盖主凭据快照'),
                    isIsolatedSpace && h('button', {
                      type: 'button',
                      className: 'dshws-btn dshws-btn-sm',
                      disabled: spIsoBusy,
                      onClick: function () {
                        setSpIsoBusy(true)
                        postJson('/refresh-isolated-assets', {}).then(function (r) {
                          setSpIsoBusy(false)
                          if (!r.ok) return store.toast(r.error || '刷新失败', 'error')
                          var cnt = (r.data && r.data.refreshedPlugins && r.data.refreshedPlugins.length) || 0
                          store.set({ needsReload: true })
                          store.toast('已刷新 ' + cnt + ' 个物理插件副本、Skills 与轻量工具副本，请重载生效')
                        })
                      },
                    }, '↻ 从主界面刷新物理插件副本')
                  )
                ),
                h('div', { className: 'dshws-panel', style: { fontSize: 12.5, lineHeight: 1.75 } },
                  h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 } },
                    h('strong', { style: { fontSize: 13.5 } }, '本空间独立 App 设置（与上方「空间设置」区分）'),
                    h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm',
                        onClick: function () {
                          var spName = (st.spaceInfo && st.spaceInfo.spaceName) || '工作空间'
                          void store.prompt({
                            owner: 'space-settings',
                            title: '将本空间「' + spName + '」存为模板',
                            description: '将完整保存本空间的全部配置（运行模式、隔离高级选项、白名单、上下文、环境变量、独立 App 设置与 Agent 预设）。',
                            placeholder: '输入模板名称',
                            defaultValue: spName + '模板',
                            confirmText: '保存模板',
                          }).then(function (tplName) {
                            if (!tplName || !tplName.trim()) return
                            void postJson('/save-as-template', { name: tplName.trim(), includeAppSettings: true }).then(function (r) {
                              store.toast(r.ok ? ('已将本空间存为模板「' + tplName.trim() + '」，新建空间时可直接选用！') : (r.error || '保存失败'), r.ok ? 'info' : 'error')
                            })
                          })
                        },
                      }, '💾 将本空间完整存为模板'),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm',
                        onClick: function () { setSpApplyTplModal(true) },
                      }, '📋 套用模板覆盖本空间'),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                        onClick: function () {
                          store.toast('正在从主界面同步设置并重载本空间...', 'info')
                          void postJson('/sync-app-settings', { autoReload: false }).then(function (r) {
                            if (!r.ok) { store.toast(r.error || '同步失败', 'error'); return }
                            store.toast('已同步 ' + ((r.data && r.data.count) || 0) + (isIsolatedSpace ? ' 项官方 App 通用设置（不含第三方插件配置）与 ' : ' 项 App/插件设置与 ') + ((r.data && r.data.presetsCopied) || 0) + ' 个预设文件，正在切换至新空间视图...')
                            triggerSpaceSelfReload()
                          })
                        },
                      }, isIsolatedSpace ? '↻ 从主界面同步官方 App 设置' : '↻ 从主界面同步最新 App 设置')
                    )
                  ),
                  h('div', { style: { color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                    '• 左侧上方「空间设置」：管理本工作空间的隔离规则（白名单、多目录、两层上下文、必载技能、共享数据目录）。'),
                  h('div', { style: { color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                    '• 左侧左下角「官方设置」：管理本空间完全独立的 DSH 应用自身设置（新建默认干净，互不干扰；弹窗顶部可直接一键「从主界面同步设置」或「恢复默认」，也可在主界面设置弹窗顶部一键推送到您勾选的工作空间名单）。')
                ),
                h('div', { className: 'dshws-panel', style: { fontSize: 12.5, lineHeight: 1.8, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                  h('div', null, '空间 ID：' + ((st.spaceInfo && st.spaceInfo.spaceId) || '') + ' · 运行模式：' + (isIsolatedSpace ? '隔离模式（零共享业务进程）' : '普通模式（混合共享）')),
                  h(ApplyTemplateModal, {
                    open: spApplyTplModal,
                    spaceId: (st.spaceInfo && st.spaceInfo.spaceId) || '',
                    spaceName: (st.spaceInfo && st.spaceInfo.spaceName) || '工作空间',
                    endpoint: '/apply-template',
                    templatesUrl: '/templates',
                    isLive: true,
                    onClose: function () { setSpApplyTplModal(false) },
                    onApplied: function (d) {
                      void refreshSpaceInfo()
                      if (d && d.reloading) triggerSpaceSelfReload()
                    },
                  }),
                  h('div', null, '凭据保护：' + (st.spaceInfo && st.spaceInfo.services && st.spaceInfo.services.credentialsSummary && st.spaceInfo.services.credentialsSummary.isolatedLocalOnly
                    ? ('极致文件断连（仅读取空间私有 .credentials.local.yaml，局部 Key ' + ((st.spaceInfo.services.credentialsSummary.localRefKeys && st.spaceInfo.services.credentialsSummary.localRefKeys.length) || 0) + ' 项，零监听主凭据）')
                    : (st.spaceInfo && st.spaceInfo.services && st.spaceInfo.services.credentialsMainReadOnly !== false
                      ? ('正常（空间局部可写 > 主界面只读回退，局部 Key ' + ((st.spaceInfo.services.credentialsSummary && st.spaceInfo.services.credentialsSummary.localRefKeys && st.spaceInfo.services.credentialsSummary.localRefKeys.length) || 0) + ' 项）')
                      : '检测中'))),
                  h('div', null, '已启用定时任务：' + ((st.spaceInfo && st.spaceInfo.scheduledTasks && st.spaceInfo.scheduledTasks.length) || 0) + ' 个'),
                  h('div', null, '多根沙箱后端：' + ((st.spaceInfo && st.spaceInfo.services && st.spaceInfo.services.sandboxRunner) || '未知')),
                  h('div', null, '工具门控引擎：' + ((st.spaceInfo && st.spaceInfo.services && st.spaceInfo.services.toolGateMode) || '未知')),
                  h('div', null, '共享 MCP 代理：' + (isIsolatedSpace ? '已停用（隔离模式全部 MCP 本空间独立直连）' : (st.spaceInfo && st.spaceInfo.mcpProxy && st.spaceInfo.mcpProxy.connected ? ('已连接（已同步 ' + ((st.spaceInfo.mcpRegisteredTools && st.spaceInfo.mcpRegisteredTools.length) || 0) + ' 个工具）') : '未连接/无共享池')))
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

        React.useEffect(function () { loadState() }, [loadState])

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
        var btnText = currentObj ? (currentObj.name || currentObj.id) : (currentId || '对话模式')

        function sourceLabel(kind) {
          if (kind === 'builtin') return '内置'
          if (kind === 'custom') return '自定义'
          return '插件'
        }

        function handleSwitch(p) {
          if (!p || busy || p.broken) return
          if (!sid) {
            store.toast('请先进入或创建一个对话再切换单对话模式（或点右侧「设为默认」）', 'error')
            return
          }
          if (p.id === currentId) { setOpen(false); return }
          setBusy('sw:' + p.id)
          void postJson('/preset-swap/switch', { sessionId: sid, presetId: p.id }).then(function (r) {
            setBusy('')
            if (r.ok && r.data && r.data.ok) {
              store.toast('已切换到「' + (p.name || p.id) + '」，下一条消息生效')
              loadState()
            } else {
              store.toast((r.data && r.data.error) || r.error || '切换模式失败', 'error')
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
              store.toast('已将空间默认模式设为「' + (p.name || p.id) + '」')
              loadState()
            } else {
              store.toast((r.data && r.data.error) || r.error || '设置默认模式失败', 'error')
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
              store.toast((r.data && r.data.error) || r.error || '读取预设详情失败', 'error')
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
                  h('strong', { style: { fontSize: 13 } }, '对话模式（Agent 预设）'),
                  h('span', { style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } },
                    data && data.live === false ? '冷会话 · 下一轮或唤醒可切' : '支持已聊对话热切'
                  )
                ),
                presets.length === 0
                  ? h('div', { style: { fontSize: 12, padding: 10, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, '未读取到可用预设列表')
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
                              isDef ? h('span', { className: 'dshws-badge', style: { fontSize: 10.5, borderColor: '#10b981', color: '#10b981' } }, '空间默认') : null
                            ),
                            h('div', { style: { display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 } },
                              h('button', {
                                type: 'button',
                                className: 'dshws-btn dshws-btn-sm',
                                style: { padding: '2px 7px', fontSize: 11 },
                                onClick: function (ev) { handleInspect(ev, p) },
                              }, detailLoading === p.id ? '…' : ((detail && detail.id === p.id) ? '收起' : '详情')),
                              !isDef && !p.broken
                                ? h('button', {
                                    type: 'button',
                                    className: 'dshws-btn dshws-btn-sm',
                                    style: { padding: '2px 7px', fontSize: 11 },
                                    disabled: Boolean(busy),
                                    onClick: function (ev) { handleSetDefault(ev, p) },
                                  }, busy === ('def:' + p.id) ? '…' : '设为默认')
                                : null
                            )
                          ),
                          h('div', { style: { fontSize: 11, opacity: 0.65, fontFamily: 'ui-monospace,Consolas,monospace', marginTop: 2 } },
                            p.id + (p.pluginCount ? (' · ' + p.pluginCount + ' 项组件') : '')
                          ),
                          p.description
                            ? h('div', { style: { fontSize: 11.5, marginTop: 4, lineHeight: 1.45, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, p.description)
                            : null,
                          p.broken
                            ? h('div', { style: { fontSize: 11, marginTop: 4, color: '#ef4444' } }, '激活异常：' + p.broken)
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
                                      h('strong', null, '包含插件/组件（' + detail.plugins.length + '）：'),
                                      h('div', { style: { fontFamily: 'ui-monospace,Consolas,monospace', wordBreak: 'break-all', marginTop: 2, opacity: 0.85 } }, detail.plugins.join(', '))
                                    )
                                  : null,
                                detail.document
                                  ? h('pre', { style: { margin: 0, maxHeight: 160, overflow: 'auto', whiteSpace: 'pre-wrap', fontFamily: 'ui-monospace,Consolas,monospace', fontSize: 10.5 } }, detail.document)
                                  : h('div', { style: { opacity: 0.7 } }, '（该预设未暴露额外 YAML 文档）')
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
            title: '当前对话模式：' + btnText + '（点击切换模式、查看说明与详情或设置空间默认模式）',
            onClick: function () { setOpen(function (v) { return !v }) },
          }, '● ' + btnText + ' ▲'),
          popNode
        )
      }

      // ── 组件 8：空间内对话快捷条（真正可点的「空间目录」按钮 + 社区级「本对话上下文」弹窗 + 内置模式热切按钮，Q48/Q50） ──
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
            navigator.clipboard.writeText(p).then(function () { store.toast('已复制路径') }).catch(function () {})
          }
        }

        function addExtraDirQuick() {
          if (!record) return store.toast('请等待空间配置加载完成', 'error')
          void pickDirectory(primaryDir, '添加工作空间附加目录').then(function (p) {
            if (!p) return
            if (p === primaryDir || extraDirs.indexOf(p) >= 0) {
              store.toast('该目录已在空间目录列表中')
              return
            }
            var next = extraDirs.concat([p])
            void postJson('/space-settings', { patch: { extraDirs: next } }).then(function (r) {
              store.toast(r.ok ? '已添加附加目录（下次重载生效沙箱，目录清单已更新）' : r.error)
              void refreshSpaceInfo()
            })
          })
        }

        function removeExtraDirQuick(target) {
          var next = extraDirs.filter(function (d) { return d !== target })
          void postJson('/space-settings', { patch: { extraDirs: next } }).then(function (r) {
            store.toast(r.ok ? '已移除附加目录' : r.error)
            void refreshSpaceInfo()
          })
        }

        return h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: 6 } },
          h(SpacePresetSwapPill, { sessionId: sid }),
          h('button', {
            type: 'button',
            className: 'dshws-btn dshws-btn-sm',
            title: '点击查看或管理本空间绑定的主目录与附加目录',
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
                      h('strong', { style: { fontSize: 15 } }, '📁 ' + t('dirsBadge') + '（全部平等可读写）'),
                      h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { setDirsOpen(false) } }, '×')
                    ),
                    h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                      h('div', { className: 'dshws-panel', style: { padding: '10px 12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
                        h('div', { style: { minWidth: 0 } },
                          h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 2 } },
                            h('span', { className: 'dshws-badge', style: { borderColor: '#3b82f6', color: '#60a5fa' } }, '主目录 · cwd · 台账'),
                            h('span', { style: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, '默认工作区指向此目录')
                          ),
                          h('div', { style: { fontSize: 12.5, wordBreak: 'break-all' } }, primaryDir)
                        ),
                        h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { copyDir(primaryDir) } }, '复制')
                      ),
                      extraDirs.map(function (d) {
                        return h('div', { key: d, className: 'dshws-panel', style: { padding: '10px 12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
                          h('div', { style: { minWidth: 0 } },
                            h('span', { className: 'dshws-badge', style: { marginBottom: 3 } }, '附加目录 · 可读写 · 自动加载 AGENTS.md'),
                            h('div', { style: { fontSize: 12.5, wordBreak: 'break-all' } }, d)
                          ),
                          h('div', { style: { display: 'flex', gap: 6 } },
                            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { copyDir(d) } }, '复制'),
                            h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-danger', onClick: function () { removeExtraDirQuick(d) } }, '移除')
                          )
                        )
                      })
                    ),
                    h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--dsw-alias-border-l2,rgba(255,255,255,0.1))' } },
                      h('span', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#9ca3af)' } }, '注：左侧「默认工作区」初始路径为主目录，但可读写权限覆盖以上全部目录。'),
                      h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm dshws-btn-primary', onClick: addExtraDirQuick }, '📁 添加附加目录')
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
              'node tools/patch-desktop.mjs   # 一键安装满血 WebContentsView 补丁（自动备份）\nnode tools/unpatch-desktop.mjs # 一键无损回滚')
          ),
          h('div', { className: 'dshws-panel', style: { fontSize: 12.5, lineHeight: 1.7 } },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, flexWrap: 'wrap', gap: 8 } },
              h('strong', null, '我的工作空间模板（' + ((st.catalog.templates && st.catalog.templates.length) || 0) + '）'),
              h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                st.spaces.filter(function (s) { return !s.archived }).length > 0 && h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm',
                  onClick: function () {
                    var active = st.spaces.filter(function (s) { return !s.archived })
                    var saveForSpace = function (sp) {
                      void store.prompt({
                        owner: 'global-settings',
                        title: '将空间「' + sp.name + '」存为模板',
                        placeholder: '输入模板名称',
                        defaultValue: sp.name + '模板',
                        confirmText: '保存模板',
                      }).then(function (n) {
                        if (!n || !n.trim()) return
                        void postJson('/templates/save-from-space', { spaceId: sp.id, name: n.trim(), includeAppSettings: true }).then(function (r) {
                          store.toast(r.ok ? ('已保存完整模板「' + n.trim() + '」') : r.error)
                          void refreshMainData()
                        })
                      })
                    }
                    if (active.length === 1) { saveForSpace(active[0]); return }
                    var names = active.map(function (x, i) { return (i + 1) + '. ' + x.name }).join('\n')
                    void store.prompt({
                      owner: 'global-settings',
                      title: '选择要存为模板的工作空间',
                      description: '输入序号：\n' + names,
                      defaultValue: '1',
                      confirmText: '下一步',
                    }).then(function (pick) {
                      if (!pick) return
                      var sp = active[Number(pick) - 1]
                      if (!sp) { store.toast('无效序号', 'error'); return }
                      saveForSpace(sp)
                    })
                  },
                }, '📥 从已有空间存为模板'),
                h('button', {
                  type: 'button',
                  className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
                  onClick: function () {
                    void store.prompt({
                      owner: 'global-settings',
                      title: '新建空白模板',
                      placeholder: '输入模板名称',
                      confirmText: '创建',
                    }).then(function (n) {
                      if (!n || !n.trim()) return
                      void postJson('/templates/save', { name: n.trim(), template: {} }).then(function (r) {
                        store.toast(r.ok ? '已创建模板「' + n.trim() + '」' : r.error)
                        void refreshMainData()
                      })
                    })
                  },
                }, '＋ 新建空白模板')
              )
            ),
            (!st.catalog.templates || st.catalog.templates.length === 0)
              ? h('div', { style: { color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, '暂无模板（可在空间详情页、空间设置或上方「从已有空间存为模板」一键生成，新建空间第一步即可套用）')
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
                          if (!window.confirm('确定删除模板「' + tpl.name + '」？')) return
                          void postJson('/templates/delete', { name: tpl.name }).then(function (r) {
                            store.toast(r.ok ? '已删除模板' : r.error)
                            void refreshMainData()
                          })
                        },
                      }, '删除')
                    )
                  })
                )
          ),
          h('div', { className: 'dshws-panel', style: { fontSize: 12.5, lineHeight: 1.7 } },
            h('div', { style: { fontWeight: 600, marginBottom: 6 } }, '主界面轻量 JS 工具管理（共 ' + ((st.catalog.localTools && st.catalog.localTools.length) || 0) + ' 个 · 勾选即在主界面零重启启用）'),
            (!st.catalog.localTools || st.catalog.localTools.length === 0)
              ? h('div', { style: { color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, '全局工具库暂无轻量 JS 工具（可在任意工作空间中让 AI 现场编写并热加载，完成后会自动收纳于此）')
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
                              store.toast(r.ok ? (checked ? '已在主界面停用 ' + lt.name : '已在主界面热启用 ' + lt.name) : r.error)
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
                          if (!window.confirm('确定从主界面工具库永久删除轻量工具「' + lt.name + '」？')) return
                          void postJson('/local-tools/delete', { name: lt.name }).then(function (r) {
                            store.toast(r.ok ? '已删除轻量工具' : r.error)
                            void refreshMainData()
                          })
                        },
                      }, '删除')
                    )
                  })
                )
          ),
          h('div', { className: 'dshws-panel', style: { fontSize: 12.5, lineHeight: 1.7 } },
            h('div', { style: { fontWeight: 600, marginBottom: 6 } }, '全局空间与共享 MCP 池状态'),
            h('div', null, '已创建工作空间：' + st.spaces.length + ' 个（活跃运行中：' + st.openTabs.length + ' 个）'),
            h('div', null, '主 Host 共享 MCP 服务器：' + ((st.catalog.mcp && st.catalog.mcp.servers) ? st.catalog.mcp.servers.length : 0) + ' 个（活跃工具：' + ((st.catalog.mcp && st.catalog.mcp.tools) ? st.catalog.mcp.tools.length : 0) + ' 个）'),
            h('div', null, '已发现可用模型：' + ((st.catalog.models && st.catalog.models.length) || 0) + ' 个')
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
            store.toast('请先勾选至少一个要同步的工作空间', 'error')
            return
          }
          setSyncing(true)
          void postJson('/app-settings/sync', {
            spaceIds: selected,
            saveTargets: true,
            autoReloadRunning: autoReload,
          }).then(function (r) {
            setSyncing(false)
            if (!r.ok) { store.toast('同步失败: ' + r.error, 'error'); return }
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
            store.toast('已将主界面设置同步到 ' + (r.data.syncedCount || 0) + ' 个工作空间' + (reloaded > 0 ? ('（已自动重载 ' + reloaded + ' 个运行中空间）') : ''))
            setOpen(false)
            void refreshMainData()
          })
        }

        return h(React.Fragment, null,
          h('button', {
            type: 'button',
            className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
            style: { marginRight: 6 },
            title: '将主界面当前 App 通用设置、Agent 预设与插件设置一键同步到勾选的工作空间',
            onClick: function () { setOpen(true) },
          }, '⇄ 同步设置到工作空间'),
          open && (typeof ReactDOM.createPortal === 'function'
            ? ReactDOM.createPortal(
                h('div', {
                  className: 'dshws-modal-mask',
                  style: { zIndex: 1400 },
                  onClick: function (ev) { if (ev.target === ev.currentTarget && !syncing) setOpen(false) },
                },
                  h('div', { className: 'dshws-modal-box', style: { width: 'min(540px,94vw)' } },
                    h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 } },
                      h('strong', { style: { fontSize: 15 } }, '⇄ 将主界面设置同步到工作空间'),
                      h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', disabled: syncing, onClick: function () { setOpen(false) } }, '×')
                    ),
                    h('div', { style: { fontSize: 12.5, color: 'var(--dsw-alias-label-secondary,#9ca3af)', lineHeight: 1.6, marginBottom: 12 } },
                      '把主界面当前的 App 通用设置（主题、字号、语言、快捷键、对话展示、权限预设）、Agent 预设及白名单插件配置一键推送到下方勾选的工作空间；系统会自动记住您的勾选名单。'),
                    h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 } },
                      h('span', { style: { fontSize: 12.5, fontWeight: 600 } }, '目标工作空间名单（已选 ' + selected.length + ' / ' + activeSpaces.length + '）'),
                      h('div', { style: { display: 'flex', gap: 6 } },
                        h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { setSelected(activeSpaces.map(function (s) { return s.id })) } }, '全选'),
                        h('button', { type: 'button', className: 'dshws-btn dshws-btn-sm', onClick: function () { setSelected([]) } }, '清空')
                      )
                    ),
                    activeSpaces.length === 0
                      ? h('div', { style: { padding: '12px 0', fontSize: 12.5, color: 'var(--dsw-alias-label-tertiary,#6b7280)' } }, '暂无活跃工作空间')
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
                              h('span', { className: 'dshws-badge' }, running ? '运行中' : '已休眠')
                            )
                          })
                        ),
                    h('label', { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, marginBottom: 14, cursor: 'pointer' } },
                      h('input', { type: 'checkbox', checked: autoReload, onChange: function (e) { setAutoReload(e.target.checked) } }),
                      h('span', null, '同步后自动重载正在运行中的目标工作空间（使主题/字号/通用设置立刻在界面生效）')
                    ),
                    h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8 } },
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn',
                        disabled: syncing,
                        onClick: function () {
                          void postJson('/app-settings/sync-targets', { spaceIds: selected }).then(function (r) {
                            store.toast(r.ok ? '已保存同步名单' : r.error)
                            void refreshMainData()
                          })
                        },
                      }, '仅保存名单'),
                      h('button', {
                        type: 'button',
                        className: 'dshws-btn dshws-btn-primary',
                        disabled: syncing || selected.length === 0,
                        onClick: runSync,
                      }, syncing ? '正在同步并重载...' : ('立即同步到 ' + selected.length + ' 个空间'))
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
        var spName = (st.spaceInfo && st.spaceInfo.spaceName) || '当前空间'

        function doSync() {
          setBusy(true)
          store.toast('正在从主界面拉取设置...', 'info')
          // 先在旧 Host 存活时安全落盘（避免 Failed to fetch），再经 Electron IPC 通知主窗口重载并立刻把本视图切到新端口
          void postJson('/sync-app-settings', { autoReload: false }).then(function (r) {
            setBusy(false)
            if (!r.ok) { store.toast(r.error || '同步失败', 'error'); return }
            store.toast('已同步 ' + ((r.data && r.data.count) || 0) + ' 项主界面设置，正在重载并切至新端口...')
            triggerSpaceSelfReload()
          })
        }

        function doReset() {
          if (!window.confirm('确定将「' + spName + '」的独立 App 设置重置为默认？（不会影响主界面，且会自动留存快照）')) return
          setBusy(true)
          void postJson('/reset-app-settings', { autoReload: false }).then(function (r) {
            setBusy(false)
            if (!r.ok) { store.toast(r.error || '重置失败', 'error'); return }
            store.toast('已重置为空间默认设置，正在重载并切至新端口...')
            triggerSpaceSelfReload()
          })
        }

        return h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, marginRight: 6, flexWrap: 'wrap' } },
          h('span', {
            className: 'dshws-badge dshws-tag-main',
            title: '此弹窗修改的设置仅保存在本工作空间内，与主界面完全独立',
          }, '空间独立设置 · ' + spName),
          h('button', {
            type: 'button',
            className: 'dshws-btn dshws-btn-sm dshws-btn-primary',
            disabled: busy,
            title: '从主界面拉取最新主题/字号/语言/对话/预设等设置并立刻重载本空间生效',
            onClick: doSync,
          }, busy ? '同步中...' : '↻ 从主界面同步'),
          h('button', {
            type: 'button',
            className: 'dshws-btn dshws-btn-sm',
            disabled: busy,
            title: '恢复本空间的默认 App 设置（不影响主界面）',
            onClick: doReset,
          }, '↺ 恢复默认')
        )
      }

      // ── 主插件激活入口（全部 ctx.slots.* 均在 apply 内方法调用） ───────────
      return {
        name: PLUGIN_ID,
        inject: ['slots'],
        apply: function apply(ctx) {
          var disposers = []
          var disposed = false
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
          if (window.dshWorkspaceTabs && typeof window.dshWorkspaceTabs.onRequestReload === 'function') {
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
                stNow.mode === 'space' && h('span', { className: 'dshws-ws-space-dot', title: '当前处于独立工作空间' })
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
              // 空间态：给 html 打标记激活空间侧栏真清空 CSS
              document.documentElement.setAttribute('data-dsh-workspace-mode', '1')
              disposers.push(function () { document.documentElement.removeAttribute('data-dsh-workspace-mode') })

              // 条件注册空间侧栏「设置」行 + 对应 main 面板（仅空间内存在，退出自动 dispose，Q30）
              var offSpaceSetMain = ctx.slots.inject('main', function () {
                return safeRegister('main', { name: 'main', key: SPACE_SETTINGS_PANEL_ID }, guardedPanel(SPACE_SETTINGS_PANEL_ID, SpaceSettingsPanel))
              })
              if (typeof offSpaceSetMain === 'function') disposers.push(offSpaceSetMain)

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
                      store.toast(r.ok ? '已在后台启动工作空间' : (r.error || '后台启动失败'), r.ok ? 'info' : 'error')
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
            for (var i = disposers.length - 1; i >= 0; i--) {
              try { disposers[i]() } catch (_e) {}
            }
          }
        },
      }
    },
  })
})()
