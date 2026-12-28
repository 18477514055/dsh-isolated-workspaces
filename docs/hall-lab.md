# 实验室 / Labs · 2.0.0

从本机**主界面 → 工作空间大厅 → 实验室**，或从**独立大厅 → 实验室**进入。无需为使用最小内核先装桌面补丁。副本内不再显示实验室入口；遇到 `LAB_LOCAL_ONLY`，请从本机大厅重新进入。

## 第一次运行

展开「新建实验室」，填写名称，选择「最小内核」并创建。选中它，启动后在「任务与文件队列」输入 `你好`，点击「运行任务」。示例计算出 2 个字符，`modelSource: offline-demo` 表示没有调用在线模型。再点「验收当前实例」，查看「实测与构成」中的检查结果。完成后停止实例。

| 起点 | 适用场景与限制 |
|---|---|
| 最小内核 `kernel` | 随附离线示例。停机后查看工程目录的 `LAB-USAGE.md`，按[模型接入示例](./hall-lab-model.md)替换适配器。 |
| 空白工程 `blank` | 不含示例。先在工程目录写好 `lab-kernel.json` 和入口模块再启动。与最小内核一样，没有桌面窗口或预装的官方业务工具。 |
| 复现副本 `replica` | 运行独立 Desktop Host。可选干净环境、主端或指定空间；只复制选定插件与受支持的设置，不复制账号、原对话和项目。可选工作空间插件及实验对话桥。 |
| 登记外部工程 `attach` | 指定可信工程的绝对目录。只读引用从声明文件的临时副本运行；原地开发可能修改原件。注销登记不删除外部工程。 |

**桌面副本只支持符合要求的已解包 Windows 安装**，需要 `DeepSeek Harness.exe`、版本相符的 `resources/app/dsh` 和带 Node、pnpm 的 `resources/runtime/primary-runtime`。只有 `app.asar` 或缺少运行库时，不能据桌面端可以启动就推断能建副本。若出现 `LAB_DESKTOP_SOURCE`，先检查安装布局；构建失败会保留登记，查看日志并取回所需文件后再重建。

「对照来源」只比较列出的样本。副本验收检查 Host 启动，包含工作空间插件时还检查空间创建和启停，不代表完整桌面外壳、托盘或全部插件与主端等效。关闭副本窗口不会停止实例。独立进程和只读引用都不是操作系统沙箱，只运行可信代码。

## 对话工具与授权

- 主端直接对话可用 `workspaces_lab`。空间还需完整控制面、可用的跨实例通道，以及「权限与功能 → 高级权限」中的「申请修改其他空间设置」和「管理实验室」。以主端为复现来源还需允许申请修改主界面；空间不能指定其他空间为复现来源。安全模式、角色会话、受托会话、子代理及定时任务不能代用直接对话的权限。
- 用 `discover` 查工具、`scenario` 看步骤、`load_group` 按需展开，或用 `invoke` 调用。修改前先停机并做快照；将读取结果中的 `hash` 作为 `expectedHash` 提交，新建文件用 `"missing"`。启动后再执行 `verify`、查看 `report`。主端也可用 `workspaces_delegate` 只传已启动、支持任务协议的实验室 `spaceId` 与 `prompt`，单条同步派发。
- 对话工具不使用外部应用的终端授权。导出业务命令、生成设置迁移包、注册短命令、彻底删除或仅留交付物等操作还需宿主确认。大厅「主端保护设置」默认禁止实验室请求修改主界面。`export_to_space` 仅为普通空间生成选定设置的预检、采用和回退说明，不直接改目标；即使开启主端请求，也不能用此功能写入主界面。

## 本机管理 CLI

在插件目录使用 Node.js（建议 24）运行随包脚本，不依赖全局 `dsh-lab` 命令。以下为 PowerShell 示例，先从创建结果的 `lab.id` 取得实际 ID，再替换占位值。标准输出为 JSON。

```powershell
node tools/lab-cli.mjs --help
node tools/lab-cli.mjs self-check
node tools/lab-cli.mjs create --name demo --kind kernel
$id = '<lab.id>'
node tools/lab-cli.mjs start $id
node tools/lab-cli.mjs inspect $id
node tools/lab-cli.mjs verify $id
node tools/lab-cli.mjs stop $id
```

`self-check` 只检查临时运行库，不验收已建实例。CLI 创建默认是空白工程、常驻运行；可用 `--lifecycle follow-dsh` 或 `stop-on-idle` 改变生命周期。`--main-home` 可指定管理目录；否则使用 `DSH_HOME` 或用户目录下的 `.dsh`。

外部应用创建或登记工程时需交互确认。可验证的授权按**应用 × 实验室 ID** 保存；来源无法确认时每次单独批准。`--yes` 不代替应用授权。可在大厅「外部授权」撤销，或在本人交互终端运行 `node tools/lab-cli.mjs auth list`、`node tools/lab-cli.mjs auth revoke --lab $id`。名称、ID 和公开用途可供未授权调用方识别，请勿写入敏感信息。

## 交付与清理

业务命令由工程定义，和管理 CLI 分开。默认入口 `project/cli-entry.mjs` 导出 `export default async function ({args, workDir}) { return {args} }`。用 `package-cli` 封装；相对静态模块随快照，数据文件通过 `--include-paths-json` 明列，第三方包由作者预先打包。`export_cli` 与 `import_cli` 迁移命令，不迁移本机授权。

快照只覆盖允许的文本，范围外文件另行备份。到期仅归档符合条件的实例。释放运行副本前需预留压缩和校验空间，下次启动时重建。「仅留交付物」移除工作树，此后不能启动；先更新已封装命令的快照，按相对 `work/` 的路径列出其他保留文件并检查预览。删除托管副本不可撤销。
