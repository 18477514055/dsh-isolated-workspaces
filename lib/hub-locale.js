// Private adapter for the pinned Session Hub 1.1.0 client. Keep the upstream
// bundle (including its hash) intact. Only replace reviewed source literals
// on the indicated lines, never rendered text or user-supplied data.
const copy = [
  // Tool visibility
  [92, '从未', 'Never'],
  [[94, 96], '刚刚', 'Just now'],
  [97, ' 分钟前', ' min ago'],
  [99, ' 小时前', ' hr ago'],
  [101, ' 天前', ' d ago'],
  [196, '返回了不同对话的设置', 'Received settings for a different session'],
  [211, '已保存，但刷新失败：', 'Saved, but refresh failed: '],
  [211, '读取对话设置失败：', 'Could not load session settings: '],
  [249, '读取模板失败：', 'Could not load templates: '],
  [437, '常驻', 'Always on'],
  [437, '按需', 'On demand'],
  [437, '关闭', 'Off'],
  [464, '设为', 'Set to '],
  [535, '保存对话设置失败：', 'Could not save session settings: '],
  [585, '模板操作失败：', 'Template operation failed: '],
  [604, '已新建模板「', 'Created template “'],
  [[604, 611, 625, 2924], '」', '”'],
  [611, '已覆盖模板「', 'Replaced template “'],
  [618, '已设为新对话默认', 'Set as the default for new sessions'],
  [618, '已取消新对话默认', 'Cleared the default for new sessions'],
  [625, '已删除模板「', 'Deleted template “'],
  [636, '已载入「', 'Loaded a draft from “'],
  [636, '」的草稿', '”'],
  [636, '此模板与当前设置相同', 'This template matches the current settings'],
  [651, '「', '“'],
  [651, '」暂未在本对话挂载。草稿已更新；工具挂载后才会应用这项设置。', '” is not loaded in this session. The draft was updated. This setting takes effect when the tools load.'],
  [[767, 1163], ' 个按需', ' on demand'],
  [768, ' 个关闭', ' off'],
  [770, ' · 全部常驻', ' · Always on'],
  [[820, 856], 'MCP 服务器', 'MCP server'],
  [[820, 856], '插件', 'Plugin'],
  [820, '未归类', 'Uncategorized'],
  [[846, 912], '收起', 'Collapse '],
  [[846, 912], '展开', 'Expand '],
  [847, '收起', 'Collapse'],
  [847, '展开该组的工具', 'Show tools in this group'],
  [856, '系统预设 · 不可整组改', 'System preset · Edit tools individually'],
  [864, '这组工具在当前 preset 里没有任何一个被挂载 —— 改状态不会改变模型能看到的工具', 'This preset loads none of these tools. Changing their status will not affect what the model sees.'],
  [865, '本对话只挂载了这些；其余属于全局注册表但当前 preset 未启用', 'Only these tools are loaded in this session. The preset excludes the other registered tools.'],
  [867, '本对话未启用', 'Off in this session'],
  [867, '本对话 ', 'In this session: '],
  [871, '单关 ', 'Off individually: '],
  [876, ' 个 · ', ' · '],
  [882, '系统预设组不可整组改（防新工具静默消失）', 'Edit system tools individually to avoid hiding new tools.'],
  [891, '（该组暂无工具明细）', 'No tool details for this group.'],
  [913, '收起定义', 'Hide definition'],
  [913, '查看工具定义', 'Show tool definition'],
  [924, '本对话没有挂载这个工具（当前 preset 未启用）', 'This session’s preset does not load this tool.'],
  [926, 'run_code 不可隐藏/按需（PTC 唯一调用通道）', 'PTC requires run_code to be always on.'],
  [934, '未启用', 'Off'],
  [935, '已加载', 'Loaded'],
  [951, '加载定义中…', 'Loading definition…'],
  [953, '取不到定义：', 'Could not load definition: '],
  [[989, 1186, 3763], '工具可见性门控', 'Tool visibility'],
  [990, '加载中…', 'Loading…'],
  [999, '刷新', 'Refresh'],
  [[1001, 3571], '关闭（Esc）', 'Close (Esc)'],
  [[1001, 3571], '关闭', 'Close'],
  [1016, '搜索工具名或说明', 'Search tool names or descriptions'],
  [1018, '搜索工具名或说明…', 'Search tool names or descriptions…'],
  [1030, '常驻表 ≈ ', 'Always on ≈ '],
  [1031, '按需可省 ≈ ', 'On-demand savings ≈ '],
  [1052, '模板', 'Templates'],
  [[1052, 1161, 2398], '（', ' ('],
  [[1052, 2398, 3502], '）', ')'],
  [1053, '新对话默认：', 'Default for new sessions: '],
  [1060, '正在读取模板…', 'Loading templates…'],
  [1063, '重试', 'Retry'],
  [1065, '还没有模板。可将当前工具设置存成第一套。', 'No templates yet. Save your current tool settings to create one.'],
  [1067, '选择模板', 'Choose a template'],
  [1079, '默认', 'Default'],
  [1090, '载入草稿', 'Load draft'],
  [1094, '更新中…', 'Updating…'],
  [[1094, 3449, 3451], '取消默认', 'Clear default'],
  [[1094, 3451], '设为默认', 'Set as default'],
  [1097, '载入会替换草稿，点底部「保存」后对本对话生效。', 'Loading replaces the draft. Select Save below to apply it to this session.'],
  [1098, '载入会替换预览草稿。设为默认后，新对话将使用该模板。', 'Loading replaces the preview. Set this template as the default to use it in new sessions.'],
  [1100, '管理此模板', 'Manage template'],
  [1105, '用当前工具设置和草稿覆盖此模板，保留名称', 'Replace this template with the current settings and draft, keeping its name'],
  [1106, '覆盖中…', 'Replacing…'],
  [1106, '覆盖模板', 'Replace template'],
  [1113, '删除模板…', 'Delete template…'],
  [1116, '删除共享模板「', 'Delete shared template “'],
  [1116, '」？已保存的对话设置会保留。', '”? Saved session settings will be kept.'],
  [1124, '取消', 'Cancel'],
  [1128, '删除中…', 'Deleting…'],
  [1128, '确认删除', 'Confirm deletion'],
  [[1135, 3461], '新模板名称', 'New template name'],
  [1139, '例如：写作工具', 'e.g. Writing tools'],
  [1147, '用当前工具设置和草稿新建一个共享模板', 'Create a shared template from the current tool settings and draft'],
  [1148, '新建中…', 'Creating…'],
  [1148, '新建模板', 'Create template'],
  [1150, '模板库在对话之间共享。新建和覆盖会记录当前草稿。', 'Templates are shared across sessions. Creating or replacing a template saves the current draft.'],
  [1160, '仅开启系统组', 'System groups only'],
  [1160, '兼容旧版模板', 'Legacy template'],
  [1161, ' 个未列出）', ' unlisted)'],
  [[1162, 1163, 1397, 2122, 2459, 3502, 3838], '，', ', '],
  [1168, '正在保存到当前对话…', 'Saving to this session…'],
  [1170, '有改动待保存', 'Unsaved changes'],
  [1170, '预览草稿未保存；请先发一条消息', 'Preview not saved. Send a message first.'],
  [1171, '对话设置在下一轮生效，模板单独保存。', 'Settings take effect next turn. Templates are saved separately.'],
  [1171, '可设置默认模板供新对话使用。', 'Set a default template for new sessions.'],
  [1172, '放弃', 'Discard'],
  [[1177, 3609], '保存中…', 'Saving…'],
  [1177, '保存', 'Save'],
  [1199, '当前对话：继承默认模板「', 'This session inherits the default template “'],
  [1199, '」；保存只影响本对话。', '”. Saving affects only this session.'],
  [1200, '当前对话：保存只影响本对话。', 'Saving affects only this session.'],
  [1201, '新对话预览：建立对话前仅预览，不会修改全局设置。', 'New session preview. No global settings will change.'],
  [1221, '知道了', 'Got it'],
  [1232, '正在读取工具设置…', 'Loading tool settings…'],
  [1234, '点击顶部「刷新」重新读取工具设置。', 'Select Refresh above to reload tool settings.'],
  [1236, '暂无工具分组。发一条消息后可刷新查看。', 'No tool groups yet. Send a message, then refresh.'],
  [1238, '没有匹配「', 'No tools match “'],
  [1238, '」的工具。', '”.'],
  [[1314, 1315], '已关 ', 'Off: '],
  [1331, '工具门控：新对话预览', 'Tool visibility: preview for new sessions'],
  [1332, '工具门控：', 'Tool visibility: '],
  [1332, '（点击调整本对话工具）', ' (edit session tools)'],
  [1333, '工具门控：查看本对话工具设置', 'Tool visibility: view session tool settings'],
  [1337, '工具门控', 'Tools'],
  [[1388, 3773], '工具门控', 'Tool visibility'],
  [[1358, 2104, 2438], '：', ': '],
  [1360, '[dsh-session-hub-gate] 槽位注册失败：', '[dsh-session-hub-gate] Slot registration failed: '],
  [1396, '[dsh-session-hub-gate] 客户端半边已加载', '[dsh-session-hub-gate] Client loaded'],
  [[1397, 2459], ' 个槽位注册失败', ' slot registrations failed'],

  // Prompts already has its own ZH/EN dictionaries.
  [2094, 'locale：', 'locale: '],
  [2106, '[dsh-session-hub-prompts] 槽位注册失败：', '[dsh-session-hub-prompts] Slot registration failed: '],
  [[2116, 3773], '提示词', 'Prompts'],
  [2121, '[dsh-session-hub-prompts] 客户端半边已加载', '[dsh-session-hub-prompts] Client loaded'],
  [2122, ' 项失败', ' failed'],

  // Agent presets
  [2205, '未记录', 'Not recorded'],
  [2235, '读取失败', 'Loading failed'],
  [2308, '聊天模式', 'Chat'],
  [2330, '已经是这个模式', 'Already using this preset'],
  [2330, '已切到「', 'Switched to “'],
  [2330, '」，下一条消息生效', '” for the next message'],
  [2333, '切换失败', 'Switch failed'],
  [[2334, 2338], '切换失败：', 'Switch failed: '],
  [[2350, 2354, 2398, 2450], 'Agent 预设', 'Agent preset'],
  [2355, '暂不可切换', 'Switching unavailable'],
  [2355, '切换后下一条消息生效', 'Applies to the next message'],
  [2358, '正在读取预设…', 'Loading presets…'],
  [2358, '请先打开会话。', 'Open a session first.'],
  [2358, '没有可用预设。', 'No presets available.'],
  [2377, '该预设激活异常：', 'Could not activate this preset: '],
  [2384, '。恢复空闲后重新打开菜单即可刷新。', '. Reopen the menu once the session is idle.'],
  [2398, ' · 点击切换', ' · Click to switch'],
  [2439, '[dsh-session-hub-presets] 槽位注册失败：', '[dsh-session-hub-presets] Slot registration failed: '],
  [2458, '[dsh-session-hub-presets] 客户端半边已加载', '[dsh-session-hub-presets] Client loaded'],

  // Model routing
  [2577, '未知错误', 'Unknown error'],
  [2601, '宿主返回的不是 JSON（HTTP ', 'Host returned a non-JSON response (HTTP '],
  [2601, '）：', '): '],
  [[2818, 2822], '第 ', 'Row '],
  [2818, ' 行：说明不能为空', ': enter a description'],
  [2822, ' 行（', ' ('],
  [2822, '）：provider 与 model 必须同时填', '): enter both provider and model'],
  [2924, '当前继承默认模板「', 'Inheriting default template “'],
  [2924, '继承父会话 ', 'Inheriting from parent session '],
  [2930, '读本对话设置失败：', 'Could not load session settings: '],
  [2948, '读模板列表失败：', 'Could not load templates: '],
  [2985, '先给模板起个名字', 'Name the template first'],
  [2996, '覆盖已有模板「', 'Replace existing template “'],
  [2996, '」？', '”?'],
  [[2999, 3472], '模板「', 'Template “'],
  [2999, '」已保存。', '” saved.'],
  [[3007, 3023, 3039, 3444, 3449, 3454], '先选一个模板', 'Choose a template first'],
  [3012, '用模板「', 'Apply template “'],
  [3012, '」覆盖本对话当前的子代理配置？\n（只影响本对话，模板本身不变）', '” to replace this session’s subagent settings?\nOnly this session will change, not the template.'],
  [3015, '已套用模板「', 'Applied template “'],
  [[3015, 3032], '」。', '”.'],
  [3031, '已取消默认模板。', 'Default template cleared.'],
  [3032, '没有独立设置的对话会自动继承「', 'Sessions without custom settings will inherit “'],
  [3043, '删掉模板「', 'Delete template “'],
  [3043, '」？不影响已经套用过它的对话。', '”? Sessions that already applied it will not change.'],
  [3044, '模板已删除。', 'Template deleted.'],
  [3057, '取模型清单失败：', 'Could not load models: '],
  [3197, '已保存。', 'Saved.'],
  [3217, '已清空本对话的设置。', 'Session settings cleared.'],
  [3232, '试算失败：', 'Test failed: '],
  [3283, '删掉这一条', 'Remove this entry'],
  [3293, '+ 加一个允许的模型', '+ Allow a model'],
  [3299, '子代理白名单', 'Subagent allowlist'],
  [3302, '约束本模块的显式选择和任务路由。未命中且未显式指定时，子代理继承本对话模型，不受这张表限制。', 'Limits explicit model choices and task routes in this module. If neither applies, subagents inherit the session model regardless of this list.'],
  [3308, '未设置（不禁）', 'Not set (no restrictions)'],
  [3313, '禁止（只准继承本对话模型）', 'Block explicit choices (inherit only)'],
  [3318, '只允许下面这些', 'Allow only the following models'],
  [3322, '「未设置」与「禁止」不是一回事：前者不限制，后者把显式路由全部挡掉。', 'Not set allows all explicit routes. Block rejects all explicit routes.'],
  [3344, '任务说明或关键词', 'Task description or keywords'],
  [3357, '删掉这一行', 'Remove this row'],
  [3368, '任务路由', 'Task routes'],
  [3370, '按任务说明匹配模型。先匹配整句，再匹配最长关键词，最后使用 * 作为默认规则。', 'Match the full task description first, then the longest keyword. Use * as the fallback.'],
  [3379, '+ 添加路由', '+ Add route'],
  [3398, '还没有路由可删', 'No routes to remove'],
  [3399, '删掉最后一条路由（要删指定的一行，用那行右侧的 ×）', 'Remove the last route. Use × to remove a specific row.'],
  [3401, '删除末行', 'Remove last row'],
  [3409, '主模型复用', 'Main model reuse'],
  [3416, '允许子代理使用本对话的主模型', 'Allow subagents to use this session’s main model'],
  [3419, '关闭后，指向当前主模型的委派将被拒绝。', 'When off, delegations to the main model are rejected.'],
  [3430, '路由模板', 'Routing templates'],
  [3432, '没有独立设置的对话跟随默认模板。套用后生成独立副本，不再跟随模板变化。', 'Sessions without custom settings follow the default template. Applying a template creates a separate copy that no longer follows changes.'],
  [3435, '选择路由模板', 'Choose a routing template'],
  [3438, '（还没有模板）', '(No templates yet)'],
  [3438, '（选一个模板）', '(Choose a template)'],
  [3440, '　★默认', ' ★ Default'],
  [3444, '用这个模板覆盖本对话的配置（模板本身不变）', 'Replace session settings without changing the template'],
  [3446, '套用到本对话', 'Apply to session'],
  [3449, '设为无独立配置对话的默认模板', 'Set as default for sessions without custom settings'],
  [3454, '删掉这个模板', 'Delete this template'],
  [3456, '删除模板', 'Delete template'],
  [3466, '把当前这套配置存成模板', 'Save the current settings as a template'],
  [3468, '存为模板', 'Save as template'],
  [3472, '」里：', '”: '],
  [3475, '白名单未设置', 'No allowlist'],
  [3476, '白名单 ', 'Allowlist: '],
  [3477, ' · 自我指定', ' · Main model reuse: '],
  [3477, '允许', 'allowed'],
  [3477, '禁止', 'blocked'],
  [3487, '路由试算', 'Test routing'],
  [3488, '使用已保存的规则和白名单进行匹配，不启动子代理。', 'Test saved routes and the allowlist without starting a subagent.'],
  [3492, '例如：帮我翻译文档', 'e.g. Translate a document'],
  [3492, '试算任务说明', 'Task description for the test'],
  [3494, '试算', 'Test'],
  [3499, '失败', 'Failed'],
  [3502, '（命中：', ' (matched: '],
  [3504, '没有命中任何路由 ⇒ 子代理继承本对话自己的模型。\n', 'No matching route. The subagent inherits this session’s model.\n'],
  [3512, '已保存的路由说明', 'Saved routing instructions'],
  [3515, '保存路由后，可在这里查看发给主模型的说明。', 'Save routes to see the instructions sent to the main model.'],
  [3521, '宿主在解读设置时发现这些情况（已按可用的部分生效）：\n· ', 'The host applied the valid settings and reported these issues:\n· '],
  [3536, '委派工具未注册：', 'Delegation tool not registered: '],
  [[3536, 3537], '未知原因', 'unknown reason'],
  [3537, '路由说明未接入提示词：', 'Routing instructions not added to the prompt: '],
  [3538, '数据目录不可写：', 'Data directory is not writable: '],
  [3539, '读设置文件失败：', 'Could not read settings file: '],
  [3567, '本对话的模型路由', 'Model routing for this session'],
  [[3570, 3768], '子代理模型路由', 'Subagent model routing'],
  [3573, '仅影响本对话的 ', 'Applies only to '],
  [3573, ' 委派，不更改主模型或原生 subagent。', ' in this session. The main model and native subagents are unchanged.'],
  [3574, '。下方编辑的是本对话独立配置，保存后将取代继承。', '. Saving these session settings replaces inherited settings.'],
  [3582, '正在读取设置…（也可以直接手填，下面就是输入框）', 'Loading settings… You can also enter them below.'],
  [3588, '（模型清单不可用：', '(Model list unavailable: '],
  [3588, '　仍可直接手填 provider/model）', '. You can still enter a provider and model.)'],
  [3592, '数据文件位置', 'Data file location'],
  [3597, '本对话还没有任何设置', 'No settings for this session yet'],
  [3597, '清空本对话的设置（不影响别的对话）', 'Clear settings for this session only'],
  [3599, '清空这个对话的全部模型路由设置？只影响本对话。', 'Clear all model routing settings for this session only?'],
  [3602, '清空本对话设置', 'Clear session settings'],
  [3605, '重新读取', 'Reload'],
  [3609, '保存本对话设置', 'Save session settings'],
  [3609, '已保存', 'Saved'],
  [3676, '本对话已设子代理模型路由（点开修改）', 'Edit subagent model routing for this session'],
  [3676, '给本对话设子代理模型路由', 'Set up subagent model routing for this session'],
  [3680, '路由', 'Routes'],
  [3703, '模型路由', 'Model routing'],

  // Settings and migration
  [3762, '会话工具', 'Session tools'],
  [3763, '按插件或 MCP 服务器选择模型可使用的工具。', 'Choose tools the model can use by plugin or MCP server.'],
  [3764, '提示词面板', 'Prompt palette'],
  [3764, '管理常用提示词，按需插入会话输入框。', 'Manage saved prompts and insert them into the composer.'],
  [3765, '预设切换器', 'Preset switcher'],
  [3765, '在输入框旁切换当前会话的 Agent 预设。', 'Switch the current session’s agent preset beside the composer.'],
  [3767, '模型选择', 'Model selection'],
  [3768, '为当前会话的子代理任务指定模型。', 'Choose models for subagent tasks in this session.'],
  [3769, '模型搜索', 'Model search'],
  [3769, '在输入框的模型菜单中按关键词查找模型。', 'Find models by keyword in the composer’s model menu.'],
  [3770, '分类标签与收藏', 'Tags and favorites'],
  [3770, '按提供商筛选模型，收藏常用模型。', 'Filter by provider and save favorite models.'],
  [3773, '预设', 'Presets'],
  [3773, '子代理路由', 'Subagent routing'],
  [3773, '模型筛选与收藏', 'Model filters and favorites'],
  [3774, '已导入', 'Imported'],
  [3774, '保留已有数据', 'Kept existing data'],
  [3774, '未找到旧数据', 'No legacy data found'],
  [3774, '沿用宿主预设', 'Using host presets'],
  [3774, '旧插件运行中，暂缓迁移', 'Migration deferred while the legacy plugin is running'],
  [3774, '部分导入', 'Partially imported'],
  [3774, '导入失败', 'Import failed'],
  [3829, '暂无自动迁移记录。', 'No automatic migration records yet.'],
  [3831, '自动迁移简报', 'Automatic migration report'],
  [3835, '状态未知', 'Unknown status'],
  [3860, '正在同步…', 'Syncing…'],
  [3866, '已同步', 'Synced'],
  [3888, '已由旧插件接管。', 'Handled by the legacy plugin. '],
  [3889, '停用旧插件并重载后生效。', ' Disable the legacy plugin and reload to apply.'],
  [3890, '此开关仅保存会话中枢的启用偏好，不影响旧插件。', ' This switch saves the Session Hub preference only. It does not affect the legacy plugin.'],
  [[3904, 3915], '会话中枢', 'Session Hub'],
  [3906, '同步设置', 'Sync settings'],
  [3908, '正在读取会话中枢设置…', 'Loading Session Hub settings…'],

  // Composer model picker
  [4010, '收藏仅保存在此浏览器', 'Favorites saved in this browser only'],
  [4010, '收藏未保存，仅本次有效', 'Favorites not saved. Changes last only for this session.'],
  [4049, '收藏已满，请先取消一个收藏', 'Favorites full. Remove a favorite first.'],
  [4062, '搜索模型、ID 或提供方', 'Search models, IDs or providers'],
  [4070, '筛选提供方或收藏（Alt+T）', 'Filter by provider or favorites (Alt+T)'],
  [4077, '清空筛选', 'Clear filters'],
  [4128, '★ 收藏', '★ Favorites'],
  [4130, '全部', 'All'],
  [4239, '没有符合筛选条件的模型', 'No models match the filters'],
  [4240, '还没有收藏，点模型旁的 ☆ 添加', 'No favorites yet. Select ☆ beside a model to add it.'],
  [4240, '正在读取收藏…', 'Loading favorites…'],
  [4355, '加载失败', 'Loading failed'],
  [4379, '界面注册失败，请刷新后重试。', 'UI registration failed. Refresh and try again.'],
  [4392, '模型菜单挂载失败，请刷新后重试。', 'Could not mount the model menu. Refresh and try again.'],
  [4408, '未能连接会话中枢', 'Could not connect to Session Hub'],
  [4426, '暂时无法连接宿主，正在重试。', 'Host unavailable. Retrying…'],
]

// Embedded once per private factory, not in the global loader. Keep one
// listener per active Hub. React and picker controls update in place so
// changing language does not discard a draft or reapply a module.
function createHubLocale() {
  const key = 'dsh-workspaces/lang'
  function detect() {
    try {
      const saved = window.localStorage?.getItem(key)
      if (saved === 'zh' || saved === 'en') return saved
      return typeof navigator === 'undefined' || /^zh/i.test(navigator.language || 'zh') ? 'zh' : 'en'
    } catch { return 'zh' }
  }
  let lang = 'zh'
  const listeners = new Set()
  function change(next) {
    if (next === lang || (next !== 'zh' && next !== 'en')) return
    lang = next
    for (const listener of listeners) listener()
  }
  function start(signal) {
    change(detect())
    window.addEventListener('dsh-workspaces-language', event => change(event.detail), { signal })
    window.addEventListener('storage', event => { if (event.key === key) change(event.newValue || detect()) }, { signal })
  }
  function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) }
  const snapshot = () => lang
  function useLanguage(React) { React.useSyncExternalStore(subscribe, snapshot, snapshot) }
  function text(zh, en) { return lang === 'en' ? en : zh }

  // Only translate known built-in names and diagnostics. Never rewrite
  // custom presets, prompt text, route instructions, tool schemas or IDs.
  function preset({ id, name }) {
    const defaults = { standard: ['标准模式', 'Standard'], ptc: ['PTC 模式', 'PTC'], minimal: ['极简模式', 'Minimal'], cordis: ['创造模式', 'Creative'] }
    const item = defaults[id]
    return item && item[0] === name ? text(...item) : name
  }
  function group(g) { return g.kind === 'ungrouped' && g.label === '未归类' ? text(g.label, 'Uncategorized') : g.label }
  const messages = {
    '等待宿主服务就绪，请稍后同步设置。': 'Waiting for host services. Sync settings again later.',
    '模块启动失败，请检查宿主日志。': 'Module startup failed. Check the host log.',
    '无法读取配置或数据目录，请检查后重新加载。': 'Could not read the configuration or data directory. Check both and reload.',
    '旧数据未完整导入，请检查源文件后重载。': 'Legacy data import incomplete. Check the source files and reload.',
    '模块启动或释放失败，请查看宿主日志。': 'Could not start or stop the module. Check the host log.',
    '操作失败，请检查数据目录及宿主日志。': 'Operation failed. Check the data directory and host log.',
    '数据目录或配置异常，未写入。': 'Invalid data directory or configuration. Changes were not saved.',
    '无效开关': 'Invalid toggle',
    '请求方法不正确': 'Incorrect request method',
    '请求方法不支持': 'Unsupported request method',
    '仅限同源请求': 'Same-origin requests only',
    '请使用 JSON 请求体': 'Use a JSON request body',
    '请求体过大': 'Request body too large',
    '请求体不是 JSON': 'Request body is not JSON',
    '缺少 sessionId': 'Missing sessionId',
    'sessionId 无效': 'Invalid sessionId',
    'sessionId 过长': 'Session ID too long',
    '缺少 presetId': 'Missing presetId',
    '缺少 id': 'Missing id',
    '模板不存在': 'Template not found',
    '模板名不能为空': 'Enter a template name',
    '模板名太长（上限 60 字）': 'Template names can contain up to 60 characters',
    '模板 id 无效': 'Invalid template ID',
    '模板是空的（白名单未设置、也没有任何路由）—— 存了也没有意义': 'Set an allowlist or add a route before saving a template',
    '写模板文件失败': 'Could not save the template file',
    '保存设置失败；已保留原设置': 'Save failed. Original settings retained',
    '门控已停用': 'Tool visibility is disabled',
    '未归类组不可隐藏（防止新工具静默消失）': 'The uncategorized group must remain visible so new tools are shown',
    '未归类组不可设为按需（防止新工具静默消失）': 'The uncategorized group must stay on so new tools are shown',
    'run_code 不可隐藏（PTC 模式唯一调用通道）': 'PTC requires run_code to remain visible',
    'run_code 不可隐藏/按需（PTC 模式唯一调用通道）': 'PTC requires run_code to be always on',
    '模板不能把未归类组设为按需': 'Templates cannot set the uncategorized group to on demand',
    '模板不能把 run_code 设为按需': 'Templates cannot set run_code to on demand',
    '提示词列表格式错误': 'Invalid prompt list format',
    '提示词面板已停用': 'Prompt palette is disabled',
    '内容不能为空': 'Enter some text',
    '编号不合法': 'Invalid prompt number',
    '这条提示词已经不在了': 'This prompt no longer exists',
    'order 必须是编号数组': 'order must be an array of prompt numbers',
    '排序列表与现有条目数不一致': 'The sort order does not match the number of prompts',
    '预设切换已停用': 'Preset switching is disabled',
    '请先打开并恢复这个会话': 'Open and restore this session first',
    '实时切换已关闭': 'Live switching is off',
    '无法确认会话空闲，暂不切换': 'Switching paused because session status is unknown',
    '这一轮还在进行，请等会话空闲后再切换': 'A turn is in progress. Wait for the session to become idle',
    'agentPresets 服务不可用': 'The agentPresets service is unavailable',
    '该预设激活异常，不能切换': 'Cannot switch because preset activation failed',
    '当前内核没有可用的预设挂载服务': 'The host has no preset loading service',
    '会话有其他任务，稍后再试': 'Session busy. Try again later',
    '当前会话尚未就绪，暂不切换': 'This session is not ready to switch presets',
    '切换已取消': 'Switch canceled',
    '挂载结果与请求不一致，已恢复原预设': 'Loaded preset did not match the request. Original preset restored',
    '路由已停用': 'Routing is disabled',
    '路由表应为 JSON 对象，请先修复文件': 'Fix the routing file first. It must contain a JSON object',
    '整串相等': 'exact match',
    '关键词命中': 'keyword',
    '兜底': 'fallback',
    '没有显式路由 ⇒ 子代理继承本会话自己的模型，白名单不参与判断': 'No explicit route. The subagent inherits the session model without checking the allowlist.',
    '命中路由，且在本会话白名单内': 'Route matched and the model is on the session allowlist.',
    '命中路由，但**不在**本会话白名单内 ⇒ 真跑会被拒绝': 'Route matched, but the session allowlist would block this model.',
    '命中路由；本会话没有设置白名单（未设置 ≠ 禁止）⇒ 放行': 'Route matched and is allowed because no allowlist is set.',
    '本对话已禁止自我指定': 'Main model reuse is blocked in this session.',
  }
  function message(value) {
    if (lang !== 'en' || typeof value !== 'string') return value
    if (Object.hasOwn(messages, value)) return messages[value]
    const suffix = '；当前主模型未知，运行时再校验自我指定'
    if (value.endsWith(suffix)) return message(value.slice(0, -suffix.length)) + ' The main model is unknown. Reuse will be checked at runtime.'
    return value.replace(/^旧插件 (.+) 正在运行。停用旧插件并重载后自动接管。$/, 'Legacy plugin $1 is running. Disable it and reload to let Session Hub take over.')
      .replace(/^单条提示词最多 (\d+) 个字符$/, 'Prompts can contain up to $1 characters')
      .replace(/^最多保存 (\d+) 条提示词$/, 'You can save up to $1 prompts')
      .replace(/^编号 (\d+) 不存在$/, 'Prompt $1 not found')
      .replace(/^编号 (\d+) 重复$/, 'Duplicate prompt number: $1')
      .replace(/^提示词文件读取失败：/, 'Could not read prompts: ')
      .replace(/^未知预设：/, 'Unknown preset: ')
  }
  return { start, subscribe, useLanguage, text, preset, group, message, english: () => lang === 'en' }
}

export function localizeHub(source) {
  const lines = source.split('\n')
  function edit(line, before, after) {
    if (!lines[line - 1]?.includes(before)) throw Error(`Session Hub 1.1.0 locale anchor changed at line ${line}`)
    lines[line - 1] = lines[line - 1].replaceAll(before, () => after)
  }
  for (const [locations, zh, en] of copy) {
    for (const line of [locations].flat()) {
      const quoted = JSON.stringify(zh)
      const literal = lines[line - 1]?.includes(quoted) ? quoted : `'${zh}'`
      edit(line, literal, `hubLocale.text(${literal}, ${JSON.stringify(en)})`)
    }
  }
  // Use conditional expressions for interpolation. Only evaluate the active
  // branch, and keep the upstream expression verbatim for Chinese.
  function template(line, zh, en) {
    edit(line, zh, `(hubLocale.english() ? ${en} : ${zh})`)
  }
  function count(line, value, suffix, singular, plural) {
    const quoted = lines[line - 1]?.includes(JSON.stringify(suffix)) ? JSON.stringify(suffix) : `'${suffix}'`
    template(line, `${value} + ${quoted}`, `${value} + (${value} === 1 ? ${JSON.stringify(singular)} : ${JSON.stringify(plural)})`)
  }
  count(764, 'totalTools', ' 个工具', ' tool', ' tools')
  count(765, 'lazyGroupCount', ' 组按需', ' group on demand', ' groups on demand')
  count(766, 'hiddenGroupCount', ' 组关闭', ' group off', ' groups off')
  count(1160, 'chosen.length', ' 个自选组开启', ' custom group on', ' custom groups on')
  count(1162, 'hiddenCount', ' 个工具单独关闭', ' tool off individually', ' tools off individually')
  count(1314, 'state.hiddenGroupCount', ' 组', ' group', ' groups')
  count(1315, 'state.hiddenToolCount', ' 个', ' tool', ' tools')
  count(3473, 'pickedTemplate.taskRoutes.length', ' 条路由 · ', ' route · ', ' routes · ')
  count(3476, 'pickedTemplate.allowedSubagents.length', ' 条', ' entry', ' entries')
  template(3831, '`已复制 ${report.copied} 个文件，${report.errors} 个错误`', '`Files copied: ${report.copied}, errors: ${report.errors}`')
  template(3836, '`复制 ${item.copied} 个文件`', '`Files copied: ${item.copied}`')
  template(3837, '`${item.errors} 个错误`', '`Errors: ${item.errors}`')
  template(3860, '`正在保存${label}…`', '`Saving ${label}…`')
  template(3866, '`已保存${label}偏好`', '`Saved: ${label}`')
  template(3868, "`${key ? '保存' : '同步'}失败：${error?.message || String(error)}。请重试。`", "`${key ? 'Save' : 'Sync'} failed: ${hubLocale.message(error?.message || String(error))}. Try again.`")
  template(3891, '`功能异常：${error}`', '`Feature error: ${hubLocale.message(error)}`')
  template(4157, '`${label} · Alt+T 转到标签，Alt+S 收藏高亮模型`', '`${label} · Alt+T: focus tags, Alt+S: favorite highlighted model`')
  template(4180, "`${on ? '取消收藏' : '加入收藏'}：${p} / ${m} (Alt+S)`", "`${on ? 'Remove from favorites' : 'Add to favorites'}: ${p} / ${m} (Alt+S)`")
  template(4241, '`当前列表中找不到已收藏的 ${favorites.size} 个模型`', '`None of your favorites (${favorites.size}) are in this list`')

  edit(3, 'const factories=Object.create(null);', `const factories=Object.create(null);const hubLocale=(${createHubLocale.toString()})();`)
  edit(4351, 'mounted = new Map()', 'mounted = new Map(); hubLocale.start(stop.signal)')
  edit(4436, 'theme.remove(); channel?.close()', 'stop.abort(); theme.remove(); channel?.close()')
  for (const line of [135, 1264, 1587, 2211, 2858, 3639, 3842]) {
    if (!/^\s*function \w+\(.*\) \{\s*$/.test(lines[line - 1])) throw Error(`Session Hub component changed at line ${line}`)
    lines[line - 1] += ' hubLocale.useLanguage(React);'
  }
  // Resolve metadata when read and keep stable keys for the settings rows.
  for (const line of [1388, 2116, 2450, 3703, 3915]) {
    const label = lines[line - 1].match(/label: (hubLocale\.text\(.+?\))/)?.[0]
    if (!label) throw Error(`Session Hub label changed at line ${line}`)
    edit(line, label, `get label() { return ${label.slice(7)} }`)
  }
  edit(2100, 'Object.assign({ name: slotName }, options)', '{ name: slotName, ...options, get label() { return options.label } }')
  edit(3761, 'const groups = [', 'const groups = () => [')
  edit(3773, 'const sources = {', 'const sources = () => ({')
  edit(3774, 'const statuses = {', 'const statuses = () => ({')
  for (const line of [3773, 3774]) lines[line - 1] += ')'
  edit(3832, 'Object.entries(sources)', 'Object.entries(sources())')
  edit(3835, 'statuses[item.status]', 'statuses()[item.status]')
  edit(3909, 'groups.map', 'groups().map')
  edit(3909, 'key: title', 'key: items[0][0]')
  edit(3888, 'String(conflict)', 'hubLocale.message(String(conflict))')
  // Keep saved/sync feedback in the currently selected language too.
  edit(3856, 'async function run(key, label)', 'async function run(key)')
  for (const line of [3860, 3866]) {
    edit(line, 'setFeedback(key ?', 'setFeedback(() => () => { const label = groups().flatMap(section => section[1]).find(item => item[0] === key)?.[1]; return key ?')
    lines[line - 1] = lines[line - 1].replace(/\)\s*$/, ' })')
  }
  edit(3905, '}, feedback)', '}, feedback && feedback())')
  edit(3868, 'const message = ', 'const message = () => ')
  edit(3892, '}, failures[key])', '}, failures[key]())')
  edit(3907, "}, failures[''])", "}, failures['']())")

  // The host locale may differ from the workspace selection. Use the
  // upstream prompt dictionaries directly, including the {n} counter.
  edit(1588, "props && typeof props.t === 'function' ? props.t : function (key) { return ZH[key] || key }",
    "(key, args) => (hubLocale.text(ZH, EN)[key] || key).replace('{n}', args?.n ?? '')")
  edit(1638, "String(result.error || '')", "hubLocale.message(String(result.error || ''))")
  edit(416, 'err && err.message ? err.message : String(err)', 'hubLocale.message(err && err.message ? err.message : String(err))')
  for (const line of [798, 821, 846, 855, 856]) edit(line, 'g.label', 'hubLocale.group(g)')
  edit(651, 'group.label', 'hubLocale.group(group)')
  edit(2206, 'return preset.name', 'return hubLocale.preset(preset)')
  edit(2235, '(d.message || d.code)', 'hubLocale.message(d.message || d.code)')
  edit(2333, 'd && d.message', 'd && hubLocale.message(d.message)')
  edit(2381, '/失败/.test(notice)', '/失败|^Switch failed:/.test(notice)')
  edit(2384, 'data.switchBlocked +', 'hubLocale.message(data.switchBlocked) +')
  edit(2416, 'data?.switchBlocked', 'hubLocale.message(data?.switchBlocked)')
  edit(2579, 'return e.message', 'return hubLocale.message(e.message)')
  edit(2886, 'const [inherited, setInherited] = useState("");', 'const [inheritance, setInherited] = useState({});')
  edit(2924, 'setInherited(d.fromTemplate', 'const describeSource = d => (d.fromTemplate')
  lines[2885] += ` ${lines[2923].trim()} const inherited = describeSource(inheritance);`
  lines[2923] = '          setInherited({ fromTemplate: d.fromTemplate, inheritedFrom: d.inheritedFrom });'
  edit(3502, 'testResult.matched.reason', 'hubLocale.message(testResult.matched.reason)')
  for (const line of [3499, 3503, 3504]) edit(line, 'testResult.why', 'hubLocale.message(testResult.why)')

  // Repaint only picker controls owned by this module, never the host
  // search input. Retain the selected tag, query, button nodes and focus.
  edit(4005, 'function refresh()', 'const offLanguage = hubLocale.subscribe(() => { for (const view of menus.values()) view.relabel() }); function refresh()')
  edit(4338, 'ended = true;', 'ended = true; offLanguage();')
  edit(4010, 'const fallback = cached', 'const fallback = () => cached')
  edit(4049, 'note = hubLocale.text', 'note = () => hubLocale.text')
  edit(4237, 'let msg = note;', "let msg = note ? note() : '';")
  edit(4302, 'return { list, update, dispose()', `return { list, update, relabel() {
    ${lines[4061].trim()} ${lines[4063].trim()} ${lines[4069].trim()} ${lines[4076].trim()}
    update();
  }, dispose()`)
  // Provider names stay the same; the keyboard shortcut tooltip still changes.
  edit(4157, 'b.title = ', 'const tagTitle = ')
  edit(4155, 'if (b.textContent !== label) {', `${lines[4156].trim()} if (b.textContent !== label || b.title !== tagTitle) {`)
  lines[4156] = '          b.title = tagTitle;'
  return lines.join('\n')
}
