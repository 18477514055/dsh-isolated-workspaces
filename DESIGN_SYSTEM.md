# Design System — dsh-isolated-workspaces

本设计系统遵循 `desktop-principles`、`fluent-tokens`（Windows Fluent 2 语义标度）与 `frontend-design` 反模板原则，深度融入 DeepSeek Harness 原生亮暗双主题（优先绑定 `--dsw-alias-*` 语义变量，无色板外硬编码刺眼杂色）。

## 1. 设计理念（桌面原生 · 空间掌控感）
- **主体定位**：DeepSeek Harness 桌面工作空间控制台（不是营销页，也不是移动卡片墙）。
- **核心观感**：冷静、克制、高信息密度但呼吸感明确；把视觉重量花在「当前状态（运行中 / 常驻 / 待审批）」与「主操作按钮」上，其余边界保持 1px 细腻发丝线。
- **反 AI 味硬指标**：
  - 0 处无意义大渐变卡片装饰；
  - 0 处嵌套多层同心圆角卡片；
  - 0 处静止无反馈的可交互按钮（全部具备 120ms `:hover` 与 `:focus-visible` 焦点环）；
  - 0 处 `window.prompt()` 原生断层对话框，全部统一自定义模态层。

## 2. 色彩与语义层级（自适应 DSH 亮/暗主题）
所有前景、背景、边框均以 DSH 官方 CSS 变量为第一优先级，提供暗色回退值：
- **画布底面（Canvas）**：`var(--dsw-alias-bg-base, #101217)`
- **一级面板（Surface L1）**：`var(--dsw-alias-bg-layer-1, #161922)`
- **抬升面 / 弹窗 / 悬浮（Surface L2）**：`var(--dsw-alias-bg-layer-2, #1c202c)`
- **交互悬停面（Hover）**：`var(--dsw-alias-interactive-bg-hover, rgba(148,163,184,0.10))`
- **主文字 / 次文字 / 弱文字**：`--dsw-alias-label-primary` / `--dsw-alias-label-secondary` / `--dsw-alias-label-tertiary`
- **发丝线边框**：`var(--dsw-alias-border-l2, rgba(148,163,184,0.16))`
- **语义强调色（仅 4 组，受控使用）**：
  - 品牌主色（Primary / Selected）：`#2563eb`（悬停 `#1d4ed8`；浅填充 `rgba(37,99,235,0.12)`）
  - 运行/常驻健康（Success）：`#16a34a` / `#22c55e`（浅填充 `rgba(22,163,74,0.13)`）
  - 需关注/待审批（Warning）：`#d97706`（浅填充 `rgba(217,119,6,0.14)`）
  - 破坏/强制中断（Danger）：`#dc2626`（浅填充 `rgba(220,38,38,0.12)`）

## 3. 字体排印与标度
- **字族**：直接继承宿主系统字体栈（`Segoe UI Variable`, `Microsoft YaHei UI`, system-ui），路径/ID/键值使用等宽字体（`Cascadia Mono`, `Consolas`, monospace）。
- **字号层级**：
  - 大厅主标题：`22px / 600`，字距 `-0.015em`
  - 页面标题：`17px / 600`
  - 区块标题：`13.5px / 600`
  - 正文与表单：`13px / 400`，行高 `1.55`
  - 辅助说明 / 徽章：`11.5px–12px / 500`

## 4. 间距、圆角与指针精度
- **间距基准**：4px 步进（`6 / 8 / 12 / 16 / 20 / 24px`），面板内边距统一 `16px–20px`，页面内容最大宽度 `1080px`。
- **圆角层级（按体量区分，绝不一刀切）**：
  - 微徽章 / 标签：`999px`（胶囊）或 `5px`
  - 按钮 / 输入框 / 导航行：`7px`
  - 内容卡片 / 面板：`10px`
  - 模态弹窗 / 浮层：`12px`
- **桌面目标尺寸**：所有可点击按钮最小高度 `28px`（常规 `32px`），图标按钮 ≥ `28×28px`（满足 WCAG 2.5.8 ≥ 24px）。

## 5. 动效与键盘可达性
- 过渡统一 `120ms cubic-bezier(0.2, 0, 0, 1)`，仅作用于 `background-color`、`border-color`、`color`、`box-shadow`；尊重 `@media (prefers-reduced-motion: reduce)`。
- 全部可交互控件保留 `:focus-visible { outline: 2px solid #3b82f6; outline-offset: 1px }`。
- 弹窗支持 `Enter` 确认与 `Escape` 取消，支持遮罩点击安全关闭。
