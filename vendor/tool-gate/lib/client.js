/**
 * dsh-int-tool-visibility-gate —— 客户端半边（浏览器里跑的那一半）
 * ============================================================================
 *
 * ★ 形态：**经典脚本，不是 ESM**。
 *   · 不能有顶层 `export`；
 *   · 不能用 `import`；
 *   · `require()` 只能用平台共享模块表里的名字（本文件只 require('react')）。
 *
 * ★ `id` 必须等于包名 `dsh-int-tool-visibility-gate`。
 *   漏改这里不会报错 —— 宿主半边照常加载、启动图里也公告了，
 *   但浏览器半边永远不 apply，界面一个挂载点都没有。
 *
 * ★ 界面形态（2026-10-19 改版）：
 *   · **dock 只放一条窄按钮**，点开后在**全屏浮层**里展开完整面板；
 *   · 不再用"向下顶开"的列表 —— 那会把整个对话界面顶走。
 *   · 面板三层：① 来源分组 → ② 组内工具 → ③ 单个工具的完整定义。
 *
 * ★ 样式纪律（真事故逼出来的）：
 *   ① 只用真实存在的 CSS 变量；
 *   ② 凡是自己画了背景的元素，必须同时显式写 `color`。
 */

;(function () {
  'use strict'

  if (typeof window === 'undefined' || !window.__ModuleLoader__) return

  // 幂等：同一个 id 已注册过就直接返回（热重载会走到这里）
  if (window.__ModuleLoader__.modules && window.__ModuleLoader__.modules['dsh-int-tool-visibility-gate']) return

  window.__ModuleLoader__.load({
    id: 'dsh-int-tool-visibility-gate',

    // factory 必须无副作用：只返回 { inject, apply }
    factory: function (require) {
      var React = require('react')
      var h = React.createElement

      /**
       * ★★ 2026-11-05 修复面板错位：浮层必须挂到 document.body。
       *
       * 症状（用户两次截图）：对话框贴左下方，遮不住整屏，看起来"错位"。
       *
       * 根因：浮层原先直接渲染在 `conversation.input.right` 那个按钮的 DOM
       *   子树里。当祖先链上存在 `transform` / `filter` / `backdrop-filter` /
       *   `contain` / `will-change` 时，CSS 规范规定 `position:fixed` 会
       *   **相对那个祖先**而不是视口定位（含 `inset:0` 的满屏）。
       *   输入框区域正好用了这类属性做动效，于是"全屏浮层"被压成一小块。
       *
       * 修法：用 createPortal 把浮层送到 document.body 下，
       *   祖先链不存在了，`position:fixed` 才是真正的视口级。
       *
       * ★ 兼容：拿不到 react-dom 时退回直接渲染（至少不会崩）。
       */
      var createPortal = null
      try {
        var ReactDOM = require('react-dom')
        createPortal = ReactDOM.createPortal ?? ReactDOM.default?.createPortal ?? null
      } catch {
        createPortal = null
      }

      var CSS_ID = 'dsh-int-tool-visibility-gate-style'
      var API = '/dsh-int-tool-visibility-gate'

      function ensureStyles() {
        if (typeof document === 'undefined') return
        if (document.getElementById(CSS_ID)) return
        var style = document.createElement('style')
        style.id = CSS_ID
        style.setAttribute('data-plugin', 'dsh-int-tool-visibility-gate')
        style.textContent = [
          // ── 输入框右侧的小按钮（2026-10-24 从 dock 迁来）────────────────
          //
          // ★ 位置很窄（同排还有魔搭出图等），所以：
          //   · 不占满宽（`width:auto`），不换行；
          //   · 文案极短：「工具门控」+ 有隐藏时才出「已关 N 组」；
          //   · 视觉上做成一个 pill（圆角按钮），与同排其他插件按钮一致。
          '.dsvtv-trigger-wrap{display:inline-flex;align-items:center}',
          '.dsvtv-trigger{display:inline-flex;align-items:center;gap:5px;width:auto;',
          'max-width:220px;padding:3px 9px;border:1px solid var(--dsw-alias-border-l2);',
          'border-radius:var(--dsw-radius-md);background:transparent;',
          'color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;',
          'cursor:pointer;text-align:left;white-space:nowrap}',
          '.dsvtv-trigger:hover{background:var(--dsw-alias-interactive-bg-hover);',
          'color:var(--dsw-alias-label-primary)}',
          '.dsvtv-trigger-label{flex:0 0 auto;font-weight:600;color:inherit}',
          // 有隐藏项时点亮，一眼能看出"这个对话关过东西"
          '.dsvtv-trigger-on{border-color:var(--dsw-alias-state-warn-primary);',
          'color:var(--dsw-alias-state-warn-primary)}',
          '.dsvtv-trigger-badge{flex:0 0 auto;font-size:11px;font-weight:600;',
          'padding:0 5px;border-radius:var(--dsw-radius-sm);',
          'background:var(--dsw-alias-state-warn-primary);',
          'color:var(--dsw-alias-bg-base)}',
          '.dsvtv-trigger-err{color:var(--dsw-alias-state-error-primary)}',

          // ── 全屏浮层（盖在主界面上，不顶开任何东西）───────────────────
          '.dsvtv-overlay{position:fixed;inset:0;z-index:2147483000;',
          'display:flex;align-items:center;justify-content:center;',
          'background:rgba(0,0,0,.42);padding:24px;',
          'color:var(--dsw-alias-label-primary)}',
          '.dsvtv-dialog{display:flex;flex-direction:column;width:min(920px,100%);',
          'max-height:min(80vh,760px);border:1px solid var(--dsw-alias-border-l2);',
          'border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-2);',
          'color:var(--dsw-alias-label-primary);font-size:15px;line-height:22px;',
          'box-shadow:0 12px 48px rgba(0,0,0,.28);overflow:hidden}',
          '.dsvtv-head{display:flex;align-items:center;gap:10px;padding:12px 16px;',
          'border-bottom:1px solid var(--dsw-alias-border-l2);',
          'background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
          '.dsvtv-title{font-size:16px;font-weight:600;color:var(--dsw-alias-label-primary)}',
          '.dsvtv-head-summary{flex:1 1 auto;color:var(--dsw-alias-label-tertiary);font-size:13px}',
          '.dsvtv-body{flex:1 1 auto;overflow-y:auto;padding:8px 12px 12px;',
          'background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
          '.dsvtv-foot{display:flex;align-items:center;gap:10px;padding:8px 16px;',
          'border-top:1px solid var(--dsw-alias-border-l2);',
          'background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-tertiary);font-size:12px}',
          // ── 保存栏（草稿模式，2026-10-23）──────────────────────────
          '.dsvtv-savebar{display:flex;align-items:center;gap:10px;padding:10px 16px;',
          'border-top:1px solid var(--dsw-alias-border-l2);',
          'background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
          '.dsvtv-savedot{flex:1 1 auto;font-size:13px;font-weight:600;',
          'color:var(--dsw-alias-state-warn-primary)}',
          '.dsvtv-saveidle{flex:1 1 auto;font-size:13px;',
          'color:var(--dsw-alias-label-tertiary)}',

          // ── 模板区（2026-10-23）────────────────────────────────────────
          '.dsvtv-scope{padding:6px 16px;font-size:13px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}',
          '.dsvtv-tplbar{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;padding:6px 16px;',
          'border-bottom:1px solid var(--dsw-alias-border-l2);flex-shrink:0;color:var(--dsw-alias-label-primary)}',
          '.dsvtv-tpltoggle,.dsvtv-tplmore>summary{cursor:pointer;color:var(--dsw-alias-label-primary)}',
          '.dsvtv-tpltoggle{display:inline-flex;align-items:center;gap:8px;padding:4px 8px;min-height:32px;font:inherit;font-size:14px;font-weight:600;',
          'border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary)}',
          '.dsvtv-tpltoggle:hover,.dsvtv-tplmore>summary:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
          '.dsvtv-tplworkspace{--dsvtv-tpl-gap:8px;--dsvtv-tpl-text:16px;--dsvtv-tpl-small:13px;',
          'padding:8px 4px 12px;margin-bottom:4px;border-bottom:1px solid var(--dsw-alias-border-l2)}',
          '.dsvtv-tplgrid{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,3fr);gap:calc(2 * var(--dsvtv-tpl-gap));align-items:start}',
          '.dsvtv-tpllist{min-width:0;max-height:208px;overflow:auto;border-radius:var(--dsw-radius-md);padding:4px;margin:0;',
          'border:0;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}',
          '.dsvtv-tplitem{display:flex;align-items:center;gap:var(--dsvtv-tpl-gap);min-height:36px;padding:4px 8px;box-sizing:border-box;',
          'border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-primary);cursor:pointer}',
          '.dsvtv-tplitem:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
          '.dsvtv-tplitem:has(input:checked){background:var(--dsw-alias-label-primary);color:var(--dsw-alias-bg-base)}',
          '.dsvtv-tplitem:active,.dsvtv-tpltoggle:active,.dsvtv-tplmore>summary:active,.dsvtv-tplworkspace .dsvtv-btn:active:not(:disabled){transform:translateY(1px)}',
          '.dsvtv-tplitem input{margin:0;flex:none;accent-color:var(--dsw-alias-state-success-primary);cursor:pointer}',
          '.dsvtv-tplname{flex:1 1 auto;min-width:0;overflow-wrap:anywhere;font-size:var(--dsvtv-tpl-text);line-height:1.35}',
          '.dsvtv-tplitem:has(input:checked) .dsvtv-tplname{font-weight:600}',
          '.dsvtv-tpltag{flex:none;font-size:var(--dsvtv-tpl-small);font-weight:600;padding:0 6px;',
          'border-radius:var(--dsw-radius-sm);border:1px solid currentColor;color:inherit}',
          '.dsvtv-tpldetail{min-width:0;display:grid;gap:var(--dsvtv-tpl-gap)}',
          '.dsvtv-tpltitle{margin:0;font-size:var(--dsvtv-tpl-text);line-height:1.35;font-weight:600;overflow-wrap:anywhere}',
          '.dsvtv-tplmeta{margin:0;color:var(--dsw-alias-label-secondary);font-size:var(--dsvtv-tpl-small);overflow-wrap:anywhere}',
          '.dsvtv-tplactions,.dsvtv-tplnew{display:flex;align-items:center;gap:var(--dsvtv-tpl-gap);flex-wrap:wrap}',
          '.dsvtv-tplnew{margin-top:var(--dsvtv-tpl-gap)}',
          '.dsvtv-tplnew label{font-size:var(--dsvtv-tpl-small)}',
          '.dsvtv-input{flex:1 1 120px;min-width:0;font:inherit;font-size:var(--dsvtv-tpl-text);box-sizing:border-box;',
          'min-height:32px;padding:4px 8px;border:1px solid var(--dsw-alias-border-l3);',
          'border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}',
          '.dsvtv-tplmore{min-width:0;color:var(--dsw-alias-label-secondary);font-size:var(--dsvtv-tpl-small)}',
          '.dsvtv-tplmore>summary{width:fit-content;min-height:28px;padding:3px 6px;border-radius:var(--dsw-radius-sm)}',
          '.dsvtv-tplmore .dsvtv-tplactions{padding:4px 0}',
          '.dsvtv-tplworkspace .dsvtv-btn{min-height:32px}',
          '.dsvtv-tpldanger:not(:disabled){color:var(--dsw-alias-state-error-primary)}',
          '.dsvtv-tplitem:has(input:focus-visible),.dsvtv-dialog :is(button,input,summary,[tabindex]):focus-visible,.dsvtv-trigger:focus-visible{',
          'outline:2px solid var(--dsw-alias-state-success-primary);outline-offset:2px}',
          '.dsvtv-tplitem:has(input:focus-visible){outline-offset:-2px}',
          '.dsvtv-tplitem input:focus-visible{outline-offset:0}',
          '@media(forced-colors:active){.dsvtv-tplitem:has(input:checked){forced-color-adjust:none;background:Highlight;color:HighlightText}}',
          '@media(prefers-reduced-motion:reduce){.dsvtv-tplitem:active,.dsvtv-tpltoggle:active,.dsvtv-tplmore>summary:active,.dsvtv-tplworkspace .dsvtv-btn:active:not(:disabled){transform:none}}',
          '@media(max-width:600px){.dsvtv-overlay{padding:8px}.dsvtv-dialog{max-height:calc(100dvh - 16px)}',
          '.dsvtv-head,.dsvtv-searchbar,.dsvtv-savebar,.dsvtv-foot{flex-wrap:wrap}.dsvtv-head-summary{min-width:0}',
          '.dsvtv-tplgrid{grid-template-columns:minmax(0,1fr);gap:var(--dsvtv-tpl-gap)}.dsvtv-tpllist{max-height:150px}',
          '.dsvtv-row{flex-wrap:wrap}.dsvtv-desc{min-width:0}.dsvtv-modes{margin-left:0}}',

          // ── 按钮 ───────────────────────────────────────────────────────
          '.dsvtv-btn{font:inherit;font-size:13px;line-height:20px;padding:3px 12px;cursor:pointer;',
          'border:1px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);',
          'background:transparent;color:var(--dsw-alias-label-primary)}',
          '.dsvtv-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);',
          'color:var(--dsw-alias-label-primary)}',
          '.dsvtv-btn:disabled{cursor:default;color:var(--dsw-alias-label-tertiary)}',
          '.dsvtv-btn.dsvtv-btn-primary:not(:disabled){background:var(--dsw-alias-state-success-primary);',
          'border-color:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-bg-base);font-weight:600}',
          '.dsvtv-btn.dsvtv-btn-primary:hover:not(:disabled){box-shadow:inset 0 0 0 1px currentColor}',

          // ── 三层树 ─────────────────────────────────────────────────────
          '.dsvtv-kicker{padding:10px 4px 3px;font-size:12px;font-weight:600;',
          'color:var(--dsw-alias-label-tertiary);text-transform:uppercase;letter-spacing:.04em}',
          '.dsvtv-row{display:flex;align-items:center;gap:8px;padding:4px 6px;',
          'border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-primary)}',
          '.dsvtv-row:hover{background:var(--dsw-alias-interactive-bg-hover);',
          'color:var(--dsw-alias-label-primary)}',
          '.dsvtv-caret{flex:0 0 auto;width:14px;height:14px;display:inline-flex;',
          'align-items:center;justify-content:center;cursor:pointer;',
          'color:var(--dsw-alias-label-tertiary);font-size:11px;user-select:none}',
          '.dsvtv-caret-spacer{flex:0 0 auto;width:14px;height:14px}',
          // ★★ 三段按钮组 + 搜索条 + 行内描述（2026-11-22 对齐 Alkaid 面板形态）
          '.dsvtv-searchbar{display:flex;align-items:flex-start;gap:12px;',
          'padding:10px 16px;border-bottom:1px solid var(--dsw-alias-border-l2);',
          'background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
          '.dsvtv-search{flex:1 1 auto;min-width:0;font-size:14px;padding:6px 10px;',
          'border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l3);',
          'background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);',
          'outline:none;box-sizing:border-box}',
          '.dsvtv-search:focus{border-color:var(--dsw-alias-state-success-primary)}',
          '.dsvtv-reading{flex:0 0 auto;text-align:right;font-size:12px;line-height:18px;',
          'color:var(--dsw-alias-label-tertiary)}',
          '.dsvtv-reading-lazy{color:var(--dsw-alias-state-warn-primary)}',
          '.dsvtv-modes{flex:0 0 auto;display:inline-flex;gap:0;margin-left:8px}',
          '.dsvtv-mode{font-size:12px;line-height:18px;padding:2px 9px;cursor:pointer;',
          'border:1px solid var(--dsw-alias-border-l3);background:transparent;',
          'color:var(--dsw-alias-label-secondary);white-space:nowrap}',
          '.dsvtv-mode:first-child{border-radius:var(--dsw-radius-sm) 0 0 var(--dsw-radius-sm)}',
          '.dsvtv-mode:last-child{border-radius:0 var(--dsw-radius-sm) var(--dsw-radius-sm) 0}',
          '.dsvtv-mode+.dsvtv-mode{border-left:none}',
          '.dsvtv-mode:hover{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-label-tertiary)}',
          // 当前态：深底浅字（与 Alkaid 一致，一眼看出在哪一档）
          '.dsvtv-mode-on{background:var(--dsw-alias-label-primary);',
          'color:var(--dsw-alias-bg-base);border-color:var(--dsw-alias-label-primary);font-weight:600}',
          '.dsvtv-modes-off{opacity:.45}',
          '.dsvtv-modes-off .dsvtv-mode{cursor:default}',
          '.dsvtv-label-group{display:flex;align-items:baseline;gap:8px}',
          '.dsvtv-kind{flex:0 0 auto;font-size:11px;font-weight:400;',
          'color:var(--dsw-alias-label-tertiary)}',
          '.dsvtv-desc{flex:1 1 240px;min-width:0;overflow:hidden;text-overflow:ellipsis;',
          'white-space:nowrap;font-size:12px;color:var(--dsw-alias-label-tertiary);padding-left:6px}',
          '.dsvtv-label{flex:0 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
          '.dsvtv-label-grow{flex:1 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
          '.dsvtv-meta{flex:0 0 auto;color:var(--dsw-alias-label-tertiary);font-size:12px}',
          '.dsvtv-badge{flex:0 0 auto;font-size:11px;line-height:16px;padding:0 5px;',
          'border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l3);',
          'color:var(--dsw-alias-label-tertiary)}',
          '.dsvtv-tool{padding-left:22px}',
          '.dsvtv-tool-hidden .dsvtv-label{color:var(--dsw-alias-label-tertiary);',
          'text-decoration:line-through}',
          // 本会话未挂载（preset 没启用）：整体压暗，明确"勾了也没用"
          '.dsvtv-tool-unmounted .dsvtv-label{color:var(--dsw-alias-label-tertiary)}',
          '.dsvtv-tool-unmounted .dsvtv-meta{opacity:.6}',
          // ★ 整组都没挂载（2026-10-23 用户指出后的修正）：
          //   压暗整行 + 勾选框不可点，别再让人以为"这组在用"。
          '.dsvtv-group-unmounted .dsvtv-label-grow{color:var(--dsw-alias-label-tertiary)}',
          '.dsvtv-group-unmounted .dsvtv-meta{opacity:.6}',
          '.dsvtv-badge-off{color:var(--dsw-alias-label-tertiary);',
          'border-style:dashed;opacity:.85}',
          '.dsvtv-defdesc{margin:2px 0 4px 22px;padding:6px 10px;',
          'border-left:2px solid var(--dsw-alias-border-l3);',
          'color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;',
          'white-space:pre-wrap;word-break:break-word}',
          '.dsvtv-def{margin:2px 0 6px 22px;padding:8px 10px;',
          'border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);',
          'background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);',
          'font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;',
          'font-size:12px;line-height:18px;white-space:pre-wrap;word-break:break-word;',
          'max-height:320px;overflow:auto}',
          '.dsvtv-desc{padding:2px 0 4px 22px;color:var(--dsw-alias-label-tertiary);',
          'font-size:11px;line-height:16px;white-space:pre-wrap;word-break:break-word}',
          '.dsvtv-note{padding:6px 4px;font-size:11px;color:var(--dsw-alias-label-tertiary)}',
          // 一次性提示条（说明"为什么勾了没用"）
          // ★ 变量名已核：`--dsw-alias-bg-layer-2` 存在，`--dsw-alias-bg-l2` **不存在**
          //   （本项目第三次踩"用了不存在的 CSS 变量"，会渲染成透明）。
          '.dsvtv-notice{padding:8px 10px;border-radius:var(--dsw-radius-sm);',
          'border:1px solid var(--dsw-alias-border-l2);',
          'background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);',
          'font-size:12px;line-height:18px}',
          '.dsvtv-warn{padding:4px 4px;font-size:11px;color:var(--dsw-alias-state-warn-primary)}',
          '.dsvtv-err{padding:4px 4px;font-size:11px;color:var(--dsw-alias-state-error-primary)}',
        ].join('')
        document.head.appendChild(style)
      }

      /** 格式化字节数为人类可读。 */
      function fmtBytes(bytes) {
        var n = Number(bytes)
        if (!isFinite(n) || n <= 0) return '0 B'
        if (n < 1024) return n + ' B'
        if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
        return (n / 1024 / 1024).toFixed(1) + ' MB'
      }

      /** 格式化相对时间。 */
      function fmtAgo(ts) {
        if (!ts) return '从未'
        var diff = Date.now() - Number(ts)
        if (!isFinite(diff) || diff < 0) return '刚刚'
        var min = Math.floor(diff / 60000)
        if (min < 1) return '刚刚'
        if (min < 60) return min + ' 分钟前'
        var hour = Math.floor(min / 60)
        if (hour < 24) return hour + ' 小时前'
        var day = Math.floor(hour / 24)
        return day + ' 天前'
      }

      function fetchJson(url, options) {
        return fetch(url, options).then(function (r) {
          return r.json().then(function (data) {
            if (!r.ok) {
              var msg = data && data.error ? data.error : 'HTTP ' + r.status
              throw new Error(msg)
            }
            return data
          })
        })
      }

      /** 键值对：把 JSON 格式化得好看一点（给第三层看）。 */
      function prettyJson(value) {
        try {
          return JSON.stringify(value, null, 2)
        } catch (_) {
          return String(value)
        }
      }

      /**
       * 全屏弹窗。
       *
       * ★ 为什么用固定定位浮层而不是"向下展开的列表"：
       *   列表会顶开输入框，把整个对话界面挤走；浮层不影响布局。
       *   （用户 2026-10-19 明确要求）
       *
       * ★ 为什么要 `stopPropagation`：底层可能有自己的快捷键/点击处理，
       *   不拦会把点击漏给对话区。
       */
      function ToolGateDialog(props) {
        var onClose = props.onClose
        var sessionId = props.sessionId || ''
        var hasSession = sessionId !== ''

        var s = React.useState({
          status: 'idle',
          error: '',
          data: null,
          // 展开的组 id
          openGroups: {},
          // 展开的工具名
          openTools: {},
          // 工具名 → 完整定义（按需加载）
          defs: {},
          // 工具名 → 'loading' | 错误串
          defState: {},
          notice: '',
          draft: null,
          saving: false,
          templates: [],
          templateAllGroups: [],
          defaultTplId: null,
          tplStatus: 'idle',
          tplError: '',
          tplOpen: false,
          tplId: null,
          tplName: '',
          tplBusy: '',
          tplMessage: '',
          tplConfirm: null,
          // ★ 搜索过滤（2026-11-22）：按工具名或描述过滤，只影响显示不改草稿
          filter: '',
        })
        var state = s[0]
        var setState = s[1]

        // ToolGateTrigger keys the dialog by conversation. Generations also reject
        // stale replies after refresh and during the React effect cleanup/replay.
        var requests = React.useRef({ active: false, groups: 0, templates: 0, life: 0, saving: false, templateWrite: false })
        var stateRef = React.useRef(state)
        stateRef.current = state
        var dialogRef = React.useRef(null)
        var bodyRef = React.useRef(null)
        var closeRef = React.useRef(null)
        var toggleRef = React.useRef(null)
        var focusRequest = React.useRef(null)
        var id = React.useId()

        var load = React.useCallback(function (afterSave) {
          var request = requests.current
          if (!request.active) return Promise.resolve(false)
          var version = ++request.groups
          setState(function (prev) {
            return Object.assign({}, prev, { status: 'loading', error: '' })
          })
          var url = API + '/groups' + (sessionId ? '?sessionId=' + encodeURIComponent(sessionId) : '?preview=1')
          return fetchJson(url)
            .then(function (data) {
              if (!request.active || request.groups !== version) return false
              if (!data || (Object.prototype.hasOwnProperty.call(data, 'sessionId') && (data.sessionId || '') !== sessionId)) {
                throw new Error('返回了不同对话的设置')
              }
              setState(function (prev) {
                return Object.assign({}, prev, {
                  status: 'ok', error: '', data: data,
                  draft: afterSave ? null : prev.draft,
                })
              })
              return true
            })
            .catch(function (err) {
              if (!request.active || request.groups !== version) return false
              setState(function (prev) {
                return Object.assign({}, prev, {
                  status: 'err',
                  error: (afterSave ? '已保存，但刷新失败：' : '读取对话设置失败：') + errorText(err),
                  draft: afterSave ? null : prev.draft,
                })
              })
              return false
            })
        }, [sessionId])

        var loadTemplates = React.useCallback(function (selectedId) {
          var request = requests.current
          if (!request.active) return Promise.resolve(false)
          var version = ++request.templates
          setState(function (prev) {
            return Object.assign({}, prev, { tplStatus: 'loading', tplError: '' })
          })
          return fetchJson(API + '/templates')
            .then(function (data) {
              if (!request.active || request.templates !== version) return false
              var templates = data && Array.isArray(data.templates) ? data.templates : []
              var defaultId = data && typeof data.defaultId === 'string' ? data.defaultId : null
              setState(function (prev) {
                var wanted = selectedId || prev.tplId
                var selected = templates.find(function (tpl) { return tpl.id === wanted }) ||
                  templates.find(function (tpl) { return tpl.id === defaultId }) || templates[0]
                return Object.assign({}, prev, {
                  templates: templates,
                  templateAllGroups: cleanIds(data && data.allGroups),
                  defaultTplId: defaultId,
                  tplId: selected ? selected.id : null,
                  tplStatus: 'ok',
                  tplError: '',
                })
              })
              return true
            })
            .catch(function (err) {
              if (!request.active || request.templates !== version) return false
              setState(function (prev) {
                return Object.assign({}, prev, { tplStatus: 'err', tplError: '读取模板失败：' + errorText(err) })
              })
              return false
            })
        }, [])

        React.useEffect(function () {
          var request = requests.current
          request.active = true
          load()
          loadTemplates()
          return function () {
            request.active = false
            request.groups++
            request.templates++
            request.life++
          }
        }, [load, loadTemplates])

        React.useEffect(function () {
          if (typeof document === 'undefined' || !dialogRef.current) return undefined
          var dialog = dialogRef.current
          var previous = document.activeElement
          if (closeRef.current) closeRef.current.focus()
          function onKey(e) {
            if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              if (stateRef.current.tplConfirm) {
                focusRequest.current = 'more'
                setState(function (prev) { return Object.assign({}, prev, { tplConfirm: null }) })
              } else {
                onClose()
              }
            } else if (e.key === 'Tab') {
              var nodes = [].filter.call(dialog.querySelectorAll('button,input,summary,[tabindex]'), function (node) {
                return !node.disabled && node.tabIndex >= 0 && node.getClientRects().length &&
                  (!node.matches('input[type="radio"]') || node.checked)
              })
              var first = nodes[0]
              var last = nodes[nodes.length - 1]
              if (first && (!dialog.contains(document.activeElement) ||
                  (e.shiftKey ? document.activeElement === first : document.activeElement === last))) {
                e.preventDefault()
                e.stopPropagation()
                ;(e.shiftKey ? last : first).focus()
              }
            }
          }
          document.addEventListener('keydown', onKey, true)
          return function () {
            document.removeEventListener('keydown', onKey, true)
            // A changing conversation may remove both the trigger and dialog.
            if (previous && previous.isConnected &&
                (dialog.contains(document.activeElement) || document.activeElement === document.body)) previous.focus()
          }
        }, [onClose])

        React.useEffect(function () {
          var target = focusRequest.current
          if (!target || !dialogRef.current) return
          focusRequest.current = null
          var selector = target === 'confirm' ? '[data-tpl-cancel]' : target === 'more' ? '.dsvtv-tplmore summary' : '.dsvtv-tplitem input:checked'
          var element = dialogRef.current.querySelector(selector) || toggleRef.current
          if (element) element.focus()
        }, [state.tplConfirm, state.tplBusy, state.tplId])
        /** 在数组里加/删一个值（就地改，调用方负责返回）。 */
        function toggleInList(list, value, on) {
          var i = list.indexOf(value)
          if (on) {
            if (i < 0) list.push(value)
          } else if (i >= 0) {
            list.splice(i, 1)
          }
          return list
        }

        function cleanIds(values) {
          return Array.isArray(values) ? Array.from(new Set(values.filter(function (v) {
            return typeof v === 'string' && v !== ''
          }))) : []
        }

        function catalogIds(data, extra) {
          var groups = data && Array.isArray(data.groups) ? data.groups : []
          return cleanIds(groups.map(function (g) { return g.id }).concat(extra || []))
        }

        function draftFromData(data) {
          var groups = []
          var tools = []
          var lazyGroups = []
          var lazyTools = []
          if (data && Array.isArray(data.groups)) {
            data.groups.forEach(function (g) {
              if (g.hidden) groups.push(g.id)
              if (g.lazy) lazyGroups.push(g.id)
              ;(g.tools || []).forEach(function (t) {
                if (t.hidden) tools.push(t.name)
                if (t.lazy) lazyTools.push(t.name)
              })
            })
          }
          // Raw fields preserve rules for offline tools/groups absent from the rendered tree.
          return {
            groups: cleanIds(Array.isArray(data?.hiddenGroups) ? data.hiddenGroups : groups),
            tools: cleanIds(Array.isArray(data?.hiddenTools) ? data.hiddenTools : tools),
            lazyGroups: cleanIds(Array.isArray(data?.lazyGroups) ? data.lazyGroups : lazyGroups),
            lazyTools: cleanIds(Array.isArray(data?.lazyTools) ? data.lazyTools : lazyTools),
            allowedGroups: Array.isArray(data?.allowedGroups) ? cleanIds(data.allowedGroups.concat('ungrouped')) : null,
            knownGroupIds: catalogIds(data),
            exact: false,
          }
        }

        function allowOf(data, draft, extra) {
          if (draft.allowedGroups !== null) return draft.allowedGroups.slice()
          var hidden = new Set(draft.groups)
          return cleanIds(catalogIds(data, (extra || []).concat(draft.knownGroupIds))
            .filter(function (groupId) { return !hidden.has(groupId) }).concat('ungrouped'))
        }

        function draftFromTemplate(tpl, data, allGroups) {
          var isWhitelist = tpl.legacy !== true && Array.isArray(tpl.groups)
          var legacyHidden = cleanIds(tpl.hidden).filter(function (groupId) { return groupId !== 'ungrouped' })
          var known = catalogIds(data, allGroups.concat(isWhitelist ? [] : legacyHidden))
          var allowed = isWhitelist ? cleanIds(tpl.groups.concat('ungrouped')) : null
          var tools = cleanIds(tpl.hiddenTools).filter(function (name) { return name !== 'run_code' })
          var allowedSet = allowed === null ? null : new Set(allowed)
          var hiddenSet = new Set(legacyHidden)
          var hiddenToolSet = new Set(tools)
          return {
            groups: isWhitelist ? known.filter(function (groupId) { return !allowedSet.has(groupId) }) : legacyHidden,
            tools: tools,
            lazyGroups: cleanIds(tpl.lazy).filter(function (groupId) {
              return groupId !== 'ungrouped' && (allowedSet ? allowedSet.has(groupId) : !hiddenSet.has(groupId))
            }),
            lazyTools: cleanIds(tpl.lazyTools).filter(function (name) { return name !== 'run_code' && !hiddenToolSet.has(name) }),
            allowedGroups: allowed,
            knownGroupIds: known,
            exact: isWhitelist,
            legacyTemplate: !isWhitelist,
          }
        }

        function groupMode(draft, groupId) {
          if (draft.allowedGroups === null) return modeIn(draft.groups, draft.lazyGroups, groupId)
          if (!draft.allowedGroups.includes(groupId)) return 'disabled'
          return draft.lazyGroups.includes(groupId) ? 'lazy' : 'resident'
        }

        function sameIds(a, b) {
          if (a.length !== b.length) return false
          var seen = new Set(b)
          return a.every(function (id) { return seen.has(id) })
        }

        function isDirty(cur) {
          if (!cur.data || !cur.draft) return false
          var saved = draftFromData(cur.data)
          var a = cur.draft
          if ((a.allowedGroups === null) !== (saved.allowedGroups === null)) return true
          if (a.allowedGroups === null ? !sameIds(a.groups, saved.groups) : !sameIds(a.allowedGroups, saved.allowedGroups)) return true
          return ['tools', 'lazyGroups', 'lazyTools'].some(function (key) { return !sameIds(a[key], saved[key]) })
        }

        function errorText(err) {
          return err && err.message ? err.message : String(err)
        }
        /** 三态取值。primary=关闭集合，secondary=按需集合。 */
        function modeIn(disabledList, lazyList, id) {
          if (disabledList.indexOf(id) >= 0) return 'disabled'
          if (lazyList.indexOf(id) >= 0) return 'lazy'
          return 'resident'
        }

        /**
         * 把一个名字设成指定三态（两个集合里先都删掉，再按目标态加）。
         * ★ 这一步保证「同一名字不可能同时在两个集合里」—— 后端也会去重，但前端先干净。
         */
        function setModeIn(disabledList, lazyList, id, mode) {
          toggleInList(disabledList, id, false)
          toggleInList(lazyList, id, false)
          if (mode === 'disabled') disabledList.push(id)
          else if (mode === 'lazy') lazyList.push(id)
        }

        /** 三态的展示文案（给 title / 读数用）。 */
        var MODE_LABEL = { resident: '常驻', lazy: '按需', disabled: '关闭' }

        /**
         * ★★ 三段按钮组（2026-11-22，对齐 Alkaid 的面板形态）。
         *
         * 为什么不是"一个圈循环点"：
         *   循环点不知道点几下能到目标态，也看不出还有哪几档可选。
         *   三段平铺后"有哪些选择"和"现在在哪一档"同时可见 —— Alkaid 就是这么做的。
         *
         * @param {string} current - 'resident' | 'lazy' | 'disabled'
         * @param {Function} onPick - (mode) => void
         * @param {boolean} disabled - 整行不可操作（如 run_code / 未挂载）
         * @param {string} lockedTitle - disabled 时的说明
         */
        function modeButtons(current, onPick, disabled, lockedTitle) {
          return h(
            'span',
            { className: 'dsvtv-modes' + (disabled ? ' dsvtv-modes-off' : '') },
            ['resident', 'lazy', 'disabled'].map(function (m) {
              return h(
                'button',
                {
                  key: m,
                  'aria-pressed': current === m,
                  className: 'dsvtv-mode' + (current === m ? ' dsvtv-mode-on' : ''),
                  type: 'button',
                  disabled: disabled === true,
                  title: disabled === true ? lockedTitle : '设为' + MODE_LABEL[m],
                  onClick: function (e) {
                    e.stopPropagation()
                    if (disabled === true) return
                    onPick(m)
                  },
                },
                MODE_LABEL[m],
              )
            }),
          )
        }

        var patchDraft = React.useCallback(function (mutator) {
          if (requests.current.saving) return
          setState(function (prev) {
            if (prev.status !== 'ok' || !prev.data) return prev
            var source = prev.draft || draftFromData(prev.data)
            var draft = Object.assign({}, source, {
              groups: source.groups.slice(), tools: source.tools.slice(),
              lazyGroups: source.lazyGroups.slice(), lazyTools: source.lazyTools.slice(),
              allowedGroups: source.allowedGroups === null ? null : source.allowedGroups.slice(),
              knownGroupIds: source.knownGroupIds.slice(),
            })
            var notice = mutator(draft) || ''
            return Object.assign({}, prev, { draft: draft, notice: notice, error: '' })
          })
        }, [])

        var discardDraft = React.useCallback(function () {
          if (requests.current.saving) return
          setState(function (prev) { return Object.assign({}, prev, { draft: null, notice: '' }) })
        }, [])

        function postJson(route, payload) {
          return fetchJson(API + route, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          })
        }

        var saveDraft = React.useCallback(function () {
          var cur = stateRef.current
          var request = requests.current
          // No persisted conversation: edits are preview-only, never global settings.
          if (!hasSession || !request.active || request.saving || request.templateWrite || cur.status !== 'ok' || !isDirty(cur)) return
          var target = cur.draft
          var payload = { sessionId: sessionId, hiddenTools: target.tools, lazyGroups: target.lazyGroups, lazyTools: target.lazyTools }
          if (target.exact) {
            payload.allowedGroups = target.allowedGroups
          } else if (target.legacyTemplate) {
            payload.legacy = true
            payload.hiddenGroups = target.groups
          } else {
            payload.knownGroupIds = target.knownGroupIds
            // Derive flags from the complete allow list when available, without passing
            // that list on an ordinary edit; the host preserves out-of-catalog policy.
            payload.hiddenGroups = target.allowedGroups === null ? target.groups : target.knownGroupIds.filter(function (groupId) {
              return groupMode(target, groupId) === 'disabled'
            })
          }
          var life = request.life
          request.saving = true
          setState(function (prev) { return Object.assign({}, prev, { saving: true, notice: '', error: '' }) })
          return postJson('/save', payload)
            .then(function () {
              if (request.active && request.life === life) return load(true)
            })
            .catch(function (err) {
              if (!request.active || request.life !== life) return
              setState(function (prev) { return Object.assign({}, prev, { error: '保存对话设置失败：' + errorText(err) }) })
            })
            .finally(function () {
              request.saving = false
              if (!request.active || request.life !== life) return
              setState(function (prev) { return Object.assign({}, prev, { saving: false }) })
            })
        }, [sessionId, hasSession, load])

        function templatePayload(cur, name, templateId) {
          var src = cur.draft || draftFromData(cur.data)
          var allowed = allowOf(cur.data, src, cur.templateAllGroups)
          var payload = {
            name: name,
            groups: allowed,
            hiddenTools: src.tools,
            lazy: src.lazyGroups.filter(function (groupId) { return allowed.includes(groupId) }),
            lazyTools: src.lazyTools,
          }
          if (templateId) payload.id = templateId
          return payload
        }

        function writeTemplate(busy, route, payload, success, affectsDefault) {
          var cur = stateRef.current
          var request = requests.current
          if (!request.active || request.templateWrite || request.saving || cur.tplStatus !== 'ok') return
          var life = request.life
          function current() { return request.active && request.life === life }
          request.templateWrite = true
          setState(function (prev) { return Object.assign({}, prev, { tplBusy: busy, tplError: '', tplMessage: '' }) })
          return postJson(route, payload)
            .then(function (result) {
              if (!current()) return
              setState(function (prev) {
                return Object.assign({}, prev, {
                  tplName: busy === 'create' ? '' : prev.tplName,
                  tplConfirm: null,
                  tplMessage: success,
                })
              })
              // Changing a default can change the current conversation's inherited baseline.
              // Refresh its read view only; the user's local draft is never dropped here.
              return Promise.all([
                loadTemplates(result?.template?.id),
                affectsDefault && cur.data?.source !== 'session' ? load() : null,
              ])
            })
            .catch(function (err) {
              if (!current()) return
              setState(function (prev) { return Object.assign({}, prev, { tplError: '模板操作失败：' + errorText(err) }) })
            })
            .finally(function () {
              request.templateWrite = false
              if (!current()) return
              if ((busy === 'create' || busy === 'delete') &&
                  !dialogRef.current?.contains(document.activeElement)) focusRequest.current = 'selected'
              setState(function (prev) { return Object.assign({}, prev, { tplBusy: '' }) })
            })
        }

        function saveAsTemplate(e) {
          if (e) {
            e.preventDefault()
            e.stopPropagation()
          }
          var cur = stateRef.current
          var name = cur.tplName.trim()
          if (!name || !cur.data || cur.status !== 'ok') return
          return writeTemplate('create', '/templates', templatePayload(cur, name), '已新建模板「' + name + '」', false)
        }

        function overwriteTemplate(tpl) {
          var cur = stateRef.current
          if (!tpl || !cur.data || cur.status !== 'ok') return
          return writeTemplate('overwrite', '/templates', templatePayload(cur, tpl.name, tpl.id),
            '已覆盖模板「' + tpl.name + '」', cur.defaultTplId === tpl.id)
        }

        function toggleDefaultTemplate(tpl) {
          if (!tpl) return
          var makeDefault = stateRef.current.defaultTplId !== tpl.id
          return writeTemplate('default', '/templates/default', { id: makeDefault ? tpl.id : null },
            makeDefault ? '已设为新对话默认' : '已取消新对话默认', true)
        }

        function deleteTemplate(tpl) {
          var cur = stateRef.current
          if (!tpl || cur.tplConfirm !== tpl.id) return
          return writeTemplate('delete', '/templates/delete', { id: tpl.id },
            '已删除模板「' + tpl.name + '」', cur.defaultTplId === tpl.id)
        }

        function applyTemplate(tpl) {
          var cur = stateRef.current
          if (!tpl || !cur.data || cur.status !== 'ok' || requests.current.saving || requests.current.templateWrite) return
          var draft = draftFromTemplate(tpl, cur.data, cur.templateAllGroups)
          var changed = isDirty({ data: cur.data, draft: draft })
          setState(function (prev) {
            return Object.assign({}, prev, {
              draft: draft, notice: '', error: '',
              tplMessage: changed ? '已载入「' + tpl.name + '」的草稿' : '此模板与当前设置相同',
            })
          })
        }

        var dirty = isDirty(state)
        /** ★ 直接把某个组设成指定态（三段按钮用，不再循环）。 */
        var setGroupMode = React.useCallback(
          function (group, mode) {
            if (!group || group.locked) return
            patchDraft(function (d) {
              setModeIn(d.groups, d.lazyGroups, group.id, mode)
              if (d.allowedGroups !== null) toggleInList(d.allowedGroups, group.id, mode !== 'disabled')
              toggleInList(d.knownGroupIds, group.id, true)
              if (group.mountedCount === 0 && group.toolCount > 0) {
                return '「' + group.label + '」暂未在本对话挂载。草稿已更新；工具挂载后才会应用这项设置。'
              }
            })
          },
          [patchDraft],
        )

        /** ★ 直接把某个工具设成指定态。 */
        var setToolMode = React.useCallback(
          function (tool, mode) {
            if (!tool || tool.locked) return
            patchDraft(function (d) {
              setModeIn(d.tools, d.lazyTools, tool.name, mode)
            })
          },
          [patchDraft],
        )

        // Opening a tool is read-only. Merge replies into the live state instead of
        // reconstructing it (which used to discard the template and draft fields).
        function toggleGroupOpen(groupId) {
          setState(function (prev) {
            var groups = Object.assign({}, prev.openGroups)
            groups[groupId] = !groups[groupId]
            return Object.assign({}, prev, { openGroups: groups })
          })
        }

        function toggleToolOpen(toolName) {
          var request = requests.current
          var cur = stateRef.current
          var willOpen = !cur.openTools[toolName]
          var needFetch = willOpen && cur.defs[toolName] === undefined && cur.defState[toolName] !== 'loading'
          setState(function (prev) {
            var open = Object.assign({}, prev.openTools, { [toolName]: willOpen })
            var status = needFetch ? Object.assign({}, prev.defState, { [toolName]: 'loading' }) : prev.defState
            return Object.assign({}, prev, { openTools: open, defState: status })
          })
          if (!needFetch) return

          var life = request.life
          return fetchJson(API + '/tool?name=' + encodeURIComponent(toolName) +
            (sessionId ? '&sessionId=' + encodeURIComponent(sessionId) : ''))
            .then(function (data) {
              if (!request.active || request.life !== life) return
              setState(function (prev) {
                var defState = Object.assign({}, prev.defState)
                delete defState[toolName]
                return Object.assign({}, prev, {
                  defs: Object.assign({}, prev.defs, { [toolName]: data }), defState: defState,
                })
              })
            })
            .catch(function (err) {
              if (!request.active || request.life !== life) return
              setState(function (prev) {
                return Object.assign({}, prev, { defState: Object.assign({}, prev.defState, { [toolName]: errorText(err) }) })
              })
            })
        }
        var data = state.data

        /**
         * ★ 把草稿「套」到已保存数据上（2026-10-23 草稿模式）。
         *
         * 为什么这么做：渲染层到处读 `g.hidden` / `t.hidden`，
         * 如果逐个改会漏、会分叉。这里统一生成一份"叠加了草稿"的视图，
         * 渲染只认这份；`hidden` 一律以草稿为准（没草稿时草稿就是当前状态）。
         */
        var viewGroups = (function () {
          var raw = data && Array.isArray(data.groups) ? data.groups : []
          if (!state.draft) return raw
          var dt = state.draft.tools
          var dlt = state.draft.lazyTools
          return raw.map(function (g) {
            // ★ 三态：先判关闭，再判按需（与后端 resolveToolModes 同顺序）
            var gMode = g.locked ? 'resident' : groupMode(state.draft, g.id)
            var tools = Array.isArray(g.tools)
              ? g.tools.map(function (t) {
                  return Object.assign({}, t, {
                    hidden: modeIn(dt, dlt, t.name) === 'disabled',
                    lazy: modeIn(dt, dlt, t.name) === 'lazy',
                  })
                })
              : g.tools
            var hiddenToolCount = Array.isArray(tools)
              ? tools.filter(function (t) { return t.hidden }).length
              : 0
            var lazyToolCount = Array.isArray(tools)
              ? tools.filter(function (t) { return t.lazy }).length
              : 0
            return Object.assign({}, g, {
              hidden: gMode === 'disabled',
              lazy: gMode === 'lazy',
              mode: gMode,
              tools: tools,
              hiddenToolCount: hiddenToolCount,
              lazyToolCount: lazyToolCount,
            })
          })
        })()

        var groups = viewGroups
        var totalTools = data && typeof data.totalTools === 'number' ? data.totalTools : 0
        var hiddenGroupCount = groups.filter(function (g) { return g.hidden }).length
        var lazyGroupCount = groups.filter(function (g) { return g.lazy }).length
        var hiddenToolCount = groups.reduce(function (sum, g) {
          return sum + (typeof g.hiddenToolCount === 'number' ? g.hiddenToolCount : 0)
        }, 0)
        var lazyToolCount = groups.reduce(function (sum, g) {
          return sum + (typeof g.lazyToolCount === 'number' ? g.lazyToolCount : 0)
        }, 0)

        var summary = totalTools + ' 个工具'
        if (lazyGroupCount > 0) summary += ' · ' + lazyGroupCount + ' 组按需'
        if (hiddenGroupCount > 0) summary += ' · ' + hiddenGroupCount + ' 组关闭'
        if (lazyToolCount > 0) summary += ' · ' + lazyToolCount + ' 个按需'
        if (hiddenToolCount > 0) summary += ' · ' + hiddenToolCount + ' 个关闭'
        if (hiddenGroupCount === 0 && hiddenToolCount === 0 && lazyGroupCount === 0 && lazyToolCount === 0) {
          summary += ' · 全部常驻'
        }

        // ── 渲染三层 ──────────────────────────────────────────────────────
        var body = []
        var lastKind = ''

        /**
         * ★ 搜索关键字必须**在 body 渲染之前**赋值。
         *   放到后面会因 var 提升变成 undefined ⇒
         *   `if (filterText === '')` 不成立 ⇒ 所有组都被过滤掉（面板整片空白）。
         */
        var filterText = (state.filter || '').trim().toLowerCase()

        /**
         * 组在**当前态下**实际占的字节。
         * 关掉/按需的组不进常驻表，所以显示 0 —— 与 Alkaid 面板一致
         * （关闭的大 server 显示 0.0 KB，而不是虚报一堆体积）。
         */
        function gModeBytes(g) {
          var m = g.mode || (g.hidden ? 'disabled' : g.lazy ? 'lazy' : 'resident')
          if (m !== 'resident') return 0
          return g.bytes || 0
        }

        /** 搜索过滤：命中工具名或描述；整组名命中则整组留。 */
        function groupMatches(g) {
          if (filterText === '') return true
          if (String(g.label).toLowerCase().includes(filterText)) return true
          if (String(g.id).toLowerCase().includes(filterText)) return true
          return (g.tools || []).some(function (t) {
            return (
              String(t.name).toLowerCase().includes(filterText) ||
              String(t.description || '').toLowerCase().includes(filterText)
            )
          })
        }

        function toolMatches(t) {
          if (filterText === '') return true
          return (
            String(t.name).toLowerCase().includes(filterText) ||
            String(t.description || '').toLowerCase().includes(filterText)
          )
        }

        groups.forEach(function (g) {
          if (!groupMatches(g)) return
          if (g.kind !== lastKind) {
            lastKind = g.kind
            var kicker = g.kind === 'mcp' ? 'MCP 服务器' : g.kind === 'plugin' ? '插件' : '未归类'
            body.push(h('div', { key: 'k-' + g.id, className: 'dsvtv-kicker' }, kicker))
          }

          // ★ 搜索时强制展开，否则搜到了却看不见工具行
          var expanded = state.openGroups[g.id] === true || (filterText !== '' && (g.tools || []).some(toolMatches))
          var tools = Array.isArray(g.tools) ? g.tools : []
          // ★ 本对话完全没挂载这组（mountedCount === 0 且组里有工具）
          //   ⇒ 勾它没有意义：它本来就不在模型能看到的工具表里。
          //   （2026-10-23 用户指出：面板上整组还是绿勾，像是"在用"）
          var groupUnmounted =
            typeof g.mountedCount === 'number' && g.mountedCount === 0 && g.toolCount > 0

          // 第一层：组
          body.push(
            h(
              'div',
              {
                key: 'g-' + g.id,
                className: 'dsvtv-row' + (groupUnmounted ? ' dsvtv-group-unmounted' : ''),
              },
              tools.length > 0
                ? h(
                    'span',
                    {
                      className: 'dsvtv-caret',
                      role: 'button',
                      tabIndex: 0,
                      title: expanded ? '收起' : '展开该组的工具',
                      onClick: function () { toggleGroupOpen(g.id) },
                      onKeyDown: function (e) {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          toggleGroupOpen(g.id)
                        }
                      },
                    },
                    expanded ? '▾' : '▸',
                  )
                : h('span', { className: 'dsvtv-caret-spacer' }),
              h('span', {
                className: 'dsvtv-label-grow dsvtv-label-group',
                title: g.label,
              }, g.label, h('span', { className: 'dsvtv-kind' }, g.kind === 'mcp' ? 'MCP 服务器' : g.kind === 'plugin' ? '插件' : '系统预设 · 不可整组改')),
              // 本会话实际挂载数（全局有但本 preset 没挂的，这里会小于总数）
              typeof g.mountedCount === 'number' && g.mountedCount < g.toolCount
                ? h(
                    'span',
                    {
                      className: 'dsvtv-badge' + (groupUnmounted ? ' dsvtv-badge-off' : ''),
                      title: groupUnmounted
                        ? '这组工具在当前 preset 里没有任何一个被挂载 —— 改状态不会改变模型能看到的工具'
                        : '本对话只挂载了这些；其余属于全局注册表但当前 preset 未启用',
                    },
                    groupUnmounted ? '本对话未启用' : '本对话 ' + g.mountedCount + '/' + g.toolCount,
                  )
                : null,
              typeof g.hiddenToolCount === 'number' && g.hiddenToolCount > 0
                ? h('span', { className: 'dsvtv-badge' }, '单关 ' + g.hiddenToolCount)
                : null,
              h(
                'span',
                { className: 'dsvtv-meta' },
                g.toolCount + ' 个 · ' + fmtBytes(gModeBytes(g)) + ' · ~' + Math.round(gModeBytes(g) / 4 / 1000) + 'k tok · ' + fmtAgo(g.lastUsedAt),
              ),
              modeButtons(
                g.mode || (g.hidden ? 'disabled' : g.lazy ? 'lazy' : 'resident'),
                function (m) { setGroupMode(g, m) },
                g.locked === true || state.saving || state.status !== 'ok',
                g.locked ? '系统预设组不可整组改（防新工具静默消失）' : '',
              ),
            ),
          )

          if (!expanded) return

          // 第二层：组内工具
          if (tools.length === 0) {
            body.push(h('div', { key: 'empty-' + g.id, className: 'dsvtv-note' }, '（该组暂无工具明细）'))
            return
          }

          tools.forEach(function (t) {
            if (!toolMatches(t)) return
            var tOpen = state.openTools[t.name] === true
            // 本会话没挂载的工具：灰掉、不可勾选（但它仍在列表里，因为列表是全局全集）
            var notMounted = t.mounted === false
            var rowClass = 'dsvtv-row dsvtv-tool'
              + (t.hidden ? ' dsvtv-tool-hidden' : '')
              + (notMounted ? ' dsvtv-tool-unmounted' : '')

            body.push(
              h(
                'div',
                { key: 't-' + t.name, className: rowClass },
                h(
                  'span',
                  {
                    className: 'dsvtv-caret',
                    role: 'button',
                    tabIndex: 0,
                    title: tOpen ? '收起定义' : '查看工具定义',
                    onClick: function () { toggleToolOpen(t.name) },
                    onKeyDown: function (e) {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        toggleToolOpen(t.name)
                      }
                    },
                  },
                  tOpen ? '▾' : '▸',
                ),
                // ★ 三段按钮组（2026-11-22）：与组级一致，取代原来的三态圈
                modeButtons(
                  t.hidden ? 'disabled' : t.lazy ? 'lazy' : 'resident',
                  function (m) { setToolMode(t, m) },
                  t.locked === true || state.saving || state.status !== 'ok' || notMounted,
                  notMounted
                    ? '本对话没有挂载这个工具（当前 preset 未启用）'
                    : t.locked
                      ? 'run_code 不可隐藏/按需（PTC 唯一调用通道）'
                      : '',
                ),
                h('span', { className: 'dsvtv-label', title: t.name }, t.name),
                // ★ 行内描述摘要（2026-11-22 对齐 Alkaid）—— 不点开也能判断要不要常驻
                t.description
                  ? h('span', { className: 'dsvtv-desc', title: t.description }, t.description)
                  : null,
                notMounted ? h('span', { className: 'dsvtv-badge' }, '未启用') : null,
                t.loaded ? h('span', { className: 'dsvtv-badge dsvtv-badge-on' }, '已加载') : null,
                h(
                  'span',
                  { className: 'dsvtv-meta' },
                  fmtBytes(t.bytes) + ' · ~' + Math.round((t.bytes || 0) / 4 / 1000) + 'k tok · ' + fmtAgo(t.lastUsedAt),
                ),
              ),
            )

            // 第三层：完整定义（按需加载，点 ▸ 才取）
            if (!tOpen) return

            var def = state.defs[t.name]
            var ds = state.defState[t.name]

            if (ds === 'loading') {
              body.push(h('div', { key: 'def-' + t.name, className: 'dsvtv-note' }, '加载定义中…'))
            } else if (typeof ds === 'string') {
              body.push(h('div', { key: 'def-' + t.name, className: 'dsvtv-err' }, '取不到定义：' + ds))
            } else if (def !== undefined) {
              // 描述放在第三层顶部（有才显示）
              var desc = def.schema && def.schema.description
              if (typeof desc === 'string' && desc !== '') {
                body.push(h('div', { key: 'desc-' + t.name, className: 'dsvtv-defdesc' }, desc))
              }
              body.push(
                h('div', { key: 'def-' + t.name, className: 'dsvtv-def' }, prettyJson(def.schema)),
              )
            }
          })
        })

        /**
         * ★★ 两个读数（2026-11-22，对齐 Alkaid 的做法）：
         *   · **常驻表** = 当前真的会被下发到 tools 数组里的那些工具的字节和
         *   · **按需可省** = 被设为「按需」的那些工具的字节和（它们不进表，省掉了）
         *
         * ★ 关闭的工具两边都不算 —— 它既不在表里，也不是"懒加载换来的节省"，
         *   是用户主动不要的。把它算进"可省"会虚报收益。
         */
        var residentBytes = 0
        var lazyBytes = 0
        groups.forEach(function (g) {
          var gMode = g.mode || (g.hidden ? 'disabled' : g.lazy ? 'lazy' : 'resident')
          ;(g.tools || []).forEach(function (t) {
            var tMode = gMode === 'disabled' ? 'disabled' : t.hidden ? 'disabled' : t.lazy ? 'lazy' : gMode === 'lazy' ? 'lazy' : 'resident'
            if (tMode === 'resident') residentBytes += t.bytes || 0
            else if (tMode === 'lazy') lazyBytes += t.bytes || 0
          })
        })

        var head = h(
          'div',
          { className: 'dsvtv-head' },
          h('span', { className: 'dsvtv-title' }, '工具可见性门控'),
          h('span', { className: 'dsvtv-head-summary' }, state.status === 'loading' && !data ? '加载中…' : summary),
          h(
            'button',
            {
              className: 'dsvtv-btn',
              type: 'button',
              onClick: function () { load() },
              disabled: state.status === 'loading' || state.saving || !!state.tplBusy,
            },
            '刷新',
          ),
          h('button', { className: 'dsvtv-btn', type: 'button', ref: closeRef, onClick: onClose }, '关闭'),
        )

        /**
         * 搜索 + 双读数条（2026-11-22）。
         *
         * ★ 搜索按**工具名或描述**过滤，命中工具所在组自动展开（否则搜了看不见）。
         * ★ 过滤只影响显示，不影响草稿 —— 改完保存照旧是完整目标状态。
         * ★ filterText 已在 body 渲染前赋值（见上）。
         */
        var searchBar = h(
          'div',
          { className: 'dsvtv-searchbar' },
          h('input', {
            className: 'dsvtv-search',
            type: 'search',
            placeholder: '搜索工具名或说明…',
            value: state.filter || '',
            onChange: function (e) {
              var v = e && e.target ? e.target.value : ''
              setState(function (prev) {
                return Object.assign({}, prev, { filter: v })
              })
            },
          }),
          h(
            'div',
            { className: 'dsvtv-reading' },
            h('div', { className: 'dsvtv-reading-line' }, '常驻表 ≈ ' + fmtBytes(residentBytes) + ' (~' + Math.round(residentBytes / 4 / 1000) + 'k tok)'),
            h('div', { className: 'dsvtv-reading-line dsvtv-reading-lazy' }, '按需可省 ≈ ' + fmtBytes(lazyBytes) + ' (~' + Math.round(lazyBytes / 4 / 1000) + 'k tok)'),
          ),
        )

        var errLine = state.error ? h('div', { className: 'dsvtv-err dsvtv-scope', role: 'alert' }, state.error) : null

        var selectedTpl = state.templates.find(function (tpl) { return tpl.id === state.tplId })
        var templateBusy = !!state.tplBusy
        var templatesReady = state.tplStatus === 'ok' && !templateBusy && !state.saving
        var canSnapshot = templatesReady && state.status === 'ok' && !!data
        var defaultTpl = state.templates.find(function (tpl) { return tpl.id === state.defaultTplId })

        var tplRow = h('div', { className: 'dsvtv-tplbar' },
          h('button', {
            type: 'button', className: 'dsvtv-tpltoggle', ref: toggleRef, id: id + '-tpl-toggle',
            'aria-expanded': state.tplOpen, 'aria-controls': id + '-templates',
            onClick: function () {
              if (!state.tplOpen && bodyRef.current) bodyRef.current.scrollTop = 0
              setState(function (prev) { return Object.assign({}, prev, { tplOpen: !prev.tplOpen, tplConfirm: null }) })
            },
          }, h('span', { 'aria-hidden': true }, state.tplOpen ? '▾' : '▸'),
          '模板' + (state.tplStatus === 'ok' || state.templates.length > 0 ? '（' + state.templates.length + '）' : '')),
          defaultTpl ? h('span', { className: 'dsvtv-tplmeta' }, '新对话默认：' + defaultTpl.name) : null,
        )

        var tplList = h('section', {
          id: id + '-templates', className: 'dsvtv-tplworkspace',
          'aria-labelledby': id + '-tpl-toggle', hidden: !state.tplOpen,
        }, state.tplOpen ? h(React.Fragment, null,
          state.tplStatus === 'loading' ? h('p', { className: 'dsvtv-tplmeta', role: 'status' }, '正在读取模板…') : null,
          state.tplError ? h('div', { className: 'dsvtv-tplactions' },
            h('p', { className: 'dsvtv-tplmeta', role: 'alert' }, state.tplError),
            state.tplStatus === 'err' ? h('button', { type: 'button', className: 'dsvtv-btn', onClick: function () { loadTemplates() } }, '重试') : null,
          ) : null,
          state.tplStatus === 'ok' && !selectedTpl ? h('p', { className: 'dsvtv-tplmeta' }, '还没有模板。可将当前工具设置存成第一套。') : null,
          selectedTpl ? h('div', { className: 'dsvtv-tplgrid' },
            h('fieldset', { className: 'dsvtv-tpllist', 'aria-label': '选择模板' }, state.templates.map(function (tpl) {
              var isDefault = tpl.id === state.defaultTplId
              return h('label', { key: tpl.id, className: 'dsvtv-tplitem' },
                h('input', {
                  type: 'radio', name: id + '-template', checked: tpl.id === state.tplId,
                  onChange: function () {
                    setState(function (prev) {
                      return Object.assign({}, prev, { tplId: tpl.id, tplConfirm: null, tplMessage: '' })
                    })
                  },
                }),
                h('span', { className: 'dsvtv-tplname' }, tpl.name),
                isDefault ? h('span', { className: 'dsvtv-tpltag' }, '默认') : null,
              )
            })),
            h('div', { className: 'dsvtv-tpldetail', key: selectedTpl.id },
              h('h3', { className: 'dsvtv-tpltitle' }, selectedTpl.name),
              h('p', { className: 'dsvtv-tplmeta' }, templateSummary(selectedTpl)),
              h('div', { className: 'dsvtv-tplactions' },
                h('button', {
                  type: 'button', className: 'dsvtv-btn', disabled: !canSnapshot,
                  onClick: function () { applyTemplate(selectedTpl) },
                  'aria-describedby': id + '-apply-tip',
                }, '载入草稿'),
                h('button', {
                  type: 'button', className: 'dsvtv-btn', disabled: !templatesReady,
                  onClick: function () { toggleDefaultTemplate(selectedTpl) },
                }, state.tplBusy === 'default' ? '更新中…' : selectedTpl.id === state.defaultTplId ? '取消默认' : '设为默认'),
              ),
              h('p', { className: 'dsvtv-tplmeta', id: id + '-apply-tip' }, hasSession
                ? '载入会替换草稿，点底部「保存」后对本对话生效。'
                : '载入会替换预览草稿。设为默认后，新对话将使用该模板。'),
              h('details', { className: 'dsvtv-tplmore' },
                h('summary', null, '管理此模板'),
                h('div', { className: 'dsvtv-tplactions' },
                  h('button', {
                    type: 'button', className: 'dsvtv-btn', disabled: !canSnapshot,
                    onClick: function () { overwriteTemplate(selectedTpl) },
                    title: '用当前工具设置和草稿覆盖此模板，保留名称',
                  }, state.tplBusy === 'overwrite' ? '覆盖中…' : '覆盖模板'),
                  state.tplConfirm !== selectedTpl.id ? h('button', {
                    type: 'button', className: 'dsvtv-btn dsvtv-tpldanger', disabled: !templatesReady,
                    onClick: function () {
                      focusRequest.current = 'confirm'
                      setState(function (prev) { return Object.assign({}, prev, { tplConfirm: selectedTpl.id, tplMessage: '' }) })
                    },
                  }, '删除模板…') : null,
                ),
                state.tplConfirm === selectedTpl.id ? h('div', null,
                  h('p', { className: 'dsvtv-tplmeta', role: 'status' }, '删除共享模板「' + selectedTpl.name + '」？已保存的对话设置会保留。'),
                  h('div', { className: 'dsvtv-tplactions' },
                    h('button', {
                      type: 'button', className: 'dsvtv-btn', 'data-tpl-cancel': true, disabled: templateBusy,
                      onClick: function () {
                        focusRequest.current = 'more'
                        setState(function (prev) { return Object.assign({}, prev, { tplConfirm: null }) })
                      },
                    }, '取消'),
                    h('button', {
                      type: 'button', className: 'dsvtv-btn dsvtv-tpldanger', disabled: !templatesReady,
                      onClick: function () { deleteTemplate(selectedTpl) },
                    }, state.tplBusy === 'delete' ? '删除中…' : '确认删除'),
                  ),
                ) : null,
              ),
            ),
          ) : null,
          h('form', { className: 'dsvtv-tplnew', onSubmit: saveAsTemplate },
            h('label', { htmlFor: id + '-tpl-name' }, '新模板名称'),
            h('input', {
              id: id + '-tpl-name', className: 'dsvtv-input', type: 'text', value: state.tplName, maxLength: 60,
              required: true, disabled: !canSnapshot,
              placeholder: '例如：写作工具',
              onChange: function (e) {
                var value = e.target.value
                setState(function (prev) { return Object.assign({}, prev, { tplName: value }) })
              },
            }),
            h('button', {
              type: 'submit', className: 'dsvtv-btn', disabled: !canSnapshot || state.tplName.trim() === '',
              title: '用当前工具设置和草稿新建一个共享模板',
            }, state.tplBusy === 'create' ? '新建中…' : '新建模板'),
          ),
          h('p', { className: 'dsvtv-tplmeta', role: 'status' }, state.tplMessage || '模板库在对话之间共享。新建和覆盖会记录当前草稿。'),
        ) : null)

        function templateSummary(tpl) {
          var allow = tpl.legacy !== true && Array.isArray(tpl.groups)
          var chosen = allow ? cleanIds(tpl.groups).filter(function (id) { return id !== 'ungrouped' }) : []
          var shown = new Set(catalogIds(data))
          var unlisted = data ? chosen.filter(function (id) { return !shown.has(id) }).length : 0
          var hiddenCount = cleanIds(tpl.hiddenTools).length
          var lazyCount = cleanIds(tpl.lazy).length + cleanIds(tpl.lazyTools).length
          return (allow ? (chosen.length ? chosen.length + ' 个自选组开启' : '仅开启系统组') : '兼容旧版模板') +
            (unlisted ? '（' + unlisted + ' 个未列出）' : '') +
            (hiddenCount > 0 ? '，' + hiddenCount + ' 个工具单独关闭' : '') +
            (lazyCount > 0 ? '，' + lazyCount + ' 个按需' : '')
        }

        var footBar = h('div', { className: 'dsvtv-savebar' },
          h('span', { className: dirty ? 'dsvtv-savedot' : 'dsvtv-saveidle', role: 'status' }, state.saving
            ? '正在保存到当前对话…'
            : dirty
              ? (hasSession ? '有改动待保存' : '预览草稿未保存；请先发一条消息')
              : (hasSession ? '没有未保存的改动' : '新对话预览；设置默认模板可供新对话使用')),
          h('button', { className: 'dsvtv-btn', type: 'button', disabled: !dirty || state.saving, onClick: discardDraft }, '放弃'),
          h('button', {
            className: 'dsvtv-btn dsvtv-btn-primary', type: 'button',
            disabled: !hasSession || !dirty || state.saving || templateBusy || state.status !== 'ok',
            onClick: saveDraft,
          }, state.saving ? '保存中…' : '保存'),
        )
        var foot = h(
          'div',
          { className: 'dsvtv-foot' },
          h('span', { style: { flex: '1 1 auto' } }, '对话设置在下一轮生效；模板库单独保存。'),
        )

        var overlay = h(
          'div',
          {
            className: 'dsvtv-overlay',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': '工具可见性门控',
            // 点遮罩关闭；点对话框内部不关闭
            onClick: function (e) {
              if (e.target === e.currentTarget) onClose()
            },
            onKeyDown: function (e) { e.stopPropagation() },
          },
          h(
            'div',
            { className: 'dsvtv-dialog', ref: dialogRef },
            head,
            h('div', { className: 'dsvtv-scope' }, hasSession
              ? (data?.source === 'default-template' && data.sourceTemplate
                  ? '当前对话：继承默认模板「' + data.sourceTemplate + '」；保存只影响本对话。'
                  : '当前对话：保存只影响本对话。')
              : '新对话预览：建立对话前仅预览，不会修改全局设置。'),
            errLine,
            // ★ 一次性提示（目前用于"这组没挂载，勾了也不会生效"）
            state.notice
              ? h(
                  'div',
                  { className: 'dsvtv-notice', style: { margin: '0 16px 8px' } },
                  state.notice,
                  h(
                    'button',
                    {
                      className: 'dsvtv-btn',
                      type: 'button',
                      style: { marginLeft: '8px' },
                      onClick: function () {
                        setState(function (prev) {
                          return Object.assign({}, prev, { notice: '' })
                        })
                      },
                    },
                    '知道了',
                  ),
                )
              : null,
            searchBar,
            tplRow,
            h(
              'div',
              { className: 'dsvtv-body', ref: bodyRef },
              tplList,
              !data && (state.status === 'idle' || state.status === 'loading')
                ? h('div', { className: 'dsvtv-note', role: 'status' }, '正在读取工具设置…')
                : state.status === 'err' && !data
                  ? h('div', { className: 'dsvtv-note' }, '点击顶部「刷新」重新读取工具设置。')
                  : groups.length === 0
                    ? h('div', { className: 'dsvtv-note' }, '暂无工具分组。发一条消息后可刷新查看。')
                    : filterText !== '' && body.length === 0
                      ? h('div', { className: 'dsvtv-note' }, '没有匹配「' + state.filter + '」的工具。')
                      : body,
            ),
            foot,
            footBar,
          ),
        )

        // ★ 挂到 body 下，摆脱祖先的 transform/contain 对 fixed 的影响
        if (createPortal !== null && typeof document !== 'undefined' && document.body) {
          return createPortal(overlay, document.body)
        }
        return overlay
      }

      /**
       * 输入框右侧的小按钮（2026-10-24 从 dock 迁过来）。
       *
       * ★ 为什么要迁：`conversation.composer.dock` 在**新对话**里不存在
       *   （还没有消息，composer 的结构没铺开），导致新对话根本点不到这个插件。
       *   而 `conversation.input.right` 是输入框右侧的常驻按钮位 —— 魔搭出图
       *   就用这个槽位，新对话里也在。
       *
       * ★ 位置很少（要和别的插件挤在一行），所以文案压到极短：
       *   「工具门控」+ 「已关 N 组」（N=0 时不显示后半句）。
       *   ——用户 2026-10-24 明确要求：「工具门控四个字加已关几组就可以了」。
       */
      function ToolGateTrigger(props) {
        var sessionId = props && props.sessionId ? String(props.sessionId).trim() : ''
        var s = React.useState({ open: false, summarySessionId: null, hiddenGroupCount: 0, hiddenToolCount: 0, status: 'idle' })
        var state = s[0]
        var setState = s[1]

        // 只在收起状态下取一次摘要（打开时由弹窗自己取）
        React.useEffect(function () {
          if (state.open) return
          var url = API + '/groups' + (sessionId ? '?sessionId=' + encodeURIComponent(sessionId) : '?preview=1')
          var cancelled = false
          fetchJson(url)
            .then(function (data) {
              if (cancelled) return
              if (!data || (Object.prototype.hasOwnProperty.call(data, 'sessionId') && (data.sessionId || '') !== sessionId)) return
              var groups = Array.isArray(data.groups) ? data.groups : []
              var hg = groups.filter(function (g) { return g.hidden }).length
              var ht = groups.reduce(function (sum, g) {
                return sum + (typeof g.hiddenToolCount === 'number' ? g.hiddenToolCount : 0)
              }, 0)
              setState(function (prev) {
                return Object.assign({}, prev, { summarySessionId: sessionId, hiddenGroupCount: hg, hiddenToolCount: ht, status: 'ok' })
              })
            })
            .catch(function () {
              if (cancelled) return
              setState(function (prev) {
                return Object.assign({}, prev, { summarySessionId: sessionId, status: 'err', hiddenGroupCount: 0, hiddenToolCount: 0 })
              })
            })
          return function () {
            cancelled = true
          }
        }, [sessionId, state.open])

        var openDialog = React.useCallback(function () {
          setState(function (prev) {
            return Object.assign({}, prev, { open: true })
          })
        }, [])

        var closeDialog = React.useCallback(function () {
          setState(function (prev) {
            return Object.assign({}, prev, { open: false })
          })
        }, [])

        // ★ 极短文案：组数优先；没有关组但有单关工具时，退化成「N 个」
        var badge = ''
        var matchingSummary = state.summarySessionId === sessionId
        if (matchingSummary && state.hiddenGroupCount > 0) badge = '已关 ' + state.hiddenGroupCount + ' 组'
        else if (matchingSummary && state.hiddenToolCount > 0) badge = '已关 ' + state.hiddenToolCount + ' 个'

        return h(
          'span',
          { className: 'dsvtv-trigger-wrap' },
          h(
            'button',
            {
              className:
                'dsvtv-trigger' +
                (matchingSummary && state.status === 'err' ? ' dsvtv-trigger-err' : '') +
                (badge ? ' dsvtv-trigger-on' : ''),
              type: 'button',
              'aria-haspopup': 'dialog',
              'aria-expanded': state.open,
              onClick: openDialog,
              title: !sessionId ? '工具门控：新对话预览' : badge
                ? '工具门控：' + badge + '（点击调整本对话工具）'
                : '工具门控：查看本对话工具设置',
            },
            h('span', { className: 'dsvtv-trigger-label' }, '工具门控'),
            badge ? h('span', { className: 'dsvtv-trigger-badge' }, badge) : null,
          ),
          state.open ? h(ToolGateDialog, { key: sessionId, sessionId: sessionId, onClose: closeDialog }) : null,
        )
      }

      return {
        inject: ['slots'],

        apply: function apply(ctx) {
          ensureStyles()

          var failures = []

          function mount(slotName, register) {
            try {
              ctx.slots.inject(slotName, register)
            } catch (err) {
              failures.push(slotName + '：' + (err && err.message ? err.message : err))
              try {
                ctx.logger?.warn?.('[dsh-int-tool-visibility-gate] 槽位注册失败：' + slotName)
              } catch (_) {
                /* ignore */
              }
            }
          }

          // ★ 2026-10-24 从 `conversation.composer.dock` 迁到
          //   `conversation.input.right`（输入框右侧的小按钮位）。
          //
          //   ＊旧槽位为什么不行**：`composer.dock` 只在已有消息的对话里铺开，
          //     新对话（还没有任何消息）根本没有那个容器 —— 所以新对话里
          //     整个插件都点不到，工具设置做不了。
          //
          //   ＊为什么选 `input.right`**：它是输入框右侧的**常驻**按钮位，
          //     新对话里也在。魔搭出图（dsh-int-modelscope）就用这个槽位，
          //     用户明确要求"和魔搭出图注册在同一类位置上"。
          //     （证据：04-其余插件/14.modelscope/lib/client.js:69 `SLOT`）
          //
          //   ★ `ctx.slots.inject` 必须**方法调用**，解构出来会丢 `this.ctx`
          //     （同一份证据里也标了这条）。
          mount('conversation.input.right', function () {
            return ctx.slots.register(
              {
                name: 'conversation.input.right',
                id: 'dsh-int-tool-visibility-gate-bar',
                // order 比魔搭的 110 稍大，排在它右边，不抢位置
                order: 120,
                label: '工具门控',
              },
              ToolGateTrigger,
            )
          })

          try {
            ctx.logger?.info?.(
              '[dsh-int-tool-visibility-gate] 客户端半边已加载' +
                (failures.length ? '，' + failures.length + ' 个槽位注册失败' : ''),
            )
          } catch (_) {
            /* ignore */
          }

          return function dispose() {
            /* 槽位卸载由 ctx.slots.inject 的返回值自动管理；
               这里只保留失败记录，不做额外清理。 */
          }
        },
      }
    },
  })
})()
