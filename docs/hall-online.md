# 本空间专属扩展：在线安装

[English](#english)

在**空间设置 → 插件、MCP 服务器、技能或轻量工具**中找到本空间专属扩展，选「在线搜索」或「指定来源」。普通空间与隔离空间都可使用；「本地添加」不依赖网络。仅打开已安装清单不会自动查更新。要让多个实例选用同一资源，请改用[资源管理中心的公共池](./hall-instances.md)。

| 页面 | 可用来源 | 说明 |
| --- | --- | --- |
| 插件 | DSH 社区 format 1 索引、npm 包名或包页面、标准 npm 注册表包地址、公开 GitHub 仓库首页或版本标签链接 | GitHub 只用于定位并交叉确认根目录对应的 npm 发行包，不执行仓库里的构建命令。插件需声明兼容的 DSH bundle，注册时校验补丁、入口和平台。核心组件及已有同名安装不能被替换。 |
| MCP 服务器 | MCP Registry、npm 本地包、直接 HTTPS 端点 | 本地安装需 Node 和 npm；多个启动入口时选择一个再预览。非敏感参数用 JSON 字符串数组，例如 `["--stdio"]`。远程直连不下载 npm 包，也没有本地版本可回退。认证和附加参数取决于服务；不要粘贴密钥、带令牌的 URL 或私密参数。 |
| 技能 | 公开 GitHub 仓库、子目录或 SKILL.md 链接 | 默认搜索 anthropics/skills。也可填写 owner/repo，选择一个技能目录；支持 GitHub 分支、标签、提交以及 GitHub 仓库归档链接解析。只下载选中目录，保留参考资料、模板和脚本。正文最多 128 KiB，附属文件最多 256 个、单件 4 MiB、合计 16 MiB。 |
| 轻量工具 | 公开 GitHub 仓库中的单个 .js 或 .mjs 文件 | 需要兼容现有单文件 ESM 工具约定的模块，并且本地名称符合 spacejs_ 前缀规则。普通 JS 文件不一定是工具。单文件最多 256 KiB。 |

## 核对、安装与回退

1. 搜索词会发送给相应公开来源（社区插件目录在本地过滤）。目录描述是第三方提供的文字，不是操作指令。核对包名、仓库、版本和依赖。目录收录版与 npm 最新版可能不同；预览以选定的准确版本为准，不会自动替换成最新版本。
2. 在同一空间确认安装。预览凭据十分钟有效，一次性使用。npm 依赖在当前空间的独立版本目录里安装，核对 SHA-512 并关闭安装脚本。GitHub 文件按固定提交和文件摘要复核。需要原生编译、特殊安装脚本、非标准补丁、私有来源或桌面主进程的包可能无法使用。这里不是任意 URL 下载器，也不支持任意 ZIP 解包。
3. 确认后宿主可能立即加载插件或启动连接。第三方代码以空间宿主权限运行，空间专属不是执行沙箱。安装不会自动放行 MCP 或扩大工具权限。必要时勾选「允许对话使用」或「点名放行」，再到「对话能力与设置对照」核对具体会话。切换版本或撤下后，建议空闲时手动重载本空间。已保存不等于已连接。
4. 在同一页检查更新，或进入「更新」选择目标版本。更新保留原来源和启动参数；显式提交号代表固定版本。停用会保留版本文件；更新后保留上一个版本，可离线回退。卸载只处理可核验的受管文件，不代删授权或插件业务数据。修改过的资源、同名冲突或联接异常会中止操作。遇到意外中断先刷新清单，对原项目核查后重试；可能需恢复后重新确认。

## 在对话中使用

普通空间对话可使用 `workspace_online_extensions`。先查询，再预览和确认，例如：

```js
workspace_online_extensions({kind:'skill',action:'search',source:'anthropics/skills',query:'skill-creator'})
workspace_online_extensions({kind:'skill',action:'preview',source:'anthropics/skills',path:'skills/skill-creator',version:'main'})
```

由同一会话用预览返回的 `token` 请求 `install`。每次写入均需用户原生一次性授权，令牌不能替代授权。用 `list` 检查结果；`updates` 仅查询。升级需 `preview` 携带 `update:true` 和原有 `name`，然后使用 `update`。`disable`、`enable`、`rollback`、`remove` 指定名称即可发起审批。绑定角色的会话和安全模式不允许写入。

## English

Open the workspace-only section of **Plugins**, **MCP servers**, **Skills**, or **JavaScript tools**. Choose **Browse online** or **Enter source**, check the exact version, then confirm. Normal and isolated workspaces both support local installations. Use the Resource Center pool to distribute a resource across instances.

- Plugins use the DSH community index and npm releases. A public GitHub repository or release tag URL resolves to the matching published npm package, not a source build. Standard DSH bundle, Web entry, patch and platform checks apply. Core components and name collisions are protected.
- MCP Registry can offer local npm/stdio packages and remote HTTPS endpoints. Pick a bin if necessary. Use only non-secret arguments. No automatic OAuth setup or tool permission grants. Remote endpoints have no local release to update.
- Choose a public GitHub skill folder, or one compatible single-file ESM tool with a `spacejs_` name. GitHub archives are resolved to repository refs, not unpacked. Skill resources are preserved up to 256 extra files, 4 MiB each, 16 MiB total. The main document limit is 128 KiB; JS is limited to 256 KiB.
- Local packages require Node.js and npm. Each release has an independent dependency tree. Installation scripts are disabled. Native builds, desktop-only packages and arbitrary archives are unsupported. Integrity verification is not a code sandbox. The host can run code or connect immediately after confirmation. Reload manually when idle to complete a version switch. Saved does not mean connected or authorized.
- Change a version using Update. One previous release is retained for offline rollback. Disable keeps files. Uninstall leaves grants and plugin data untouched. Modified or conflicting files are not overwritten. Interrupted operations may require recovery and fresh confirmation.
- Regular chats can call `workspace_online_extensions`. Search, list, check updates, list npm versions, or preview an install. Submit `install` or `update` with a single-use, ten-minute preview token in the original chat. Every mutation requires native one-time approval. Role chats and safe mode are read-only.
