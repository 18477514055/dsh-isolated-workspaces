# 大厅空间管理器：运行、恢复与验收

## 谁负责哪个生命周期

- 增强桌面壳使用 [`connectOwner`](../lib/hall/owner.js) 连接同一主家下的独立管理器。仅壳可在未发现端点时启动 [`tools/hall-owner.mjs`](../tools/hall-owner.mjs)。它是本次会话的 Node 进程（桌面为 `ELECTRON_RUN_AS_NODE=1`），不是操作系统服务，不写登录项，不改全局环境，不凭进程名扫描或接管应用。
- 主端插件使用 `connectOwnerSync` 取得同样的 `hostManager` 接口；`await owner.ensure()` 等待初次同步或重连。断开时同步查询保守返回 `starting` 和 `busy:true`；异步操作必须先完成连接。断开的原操作不重发。主端不自启管理器，插件卸载和 `owner.close()` 仅断开自己；壳 `close({all:true})` 才停掉已确认的空间、共享服务和管理器。管理器没有连接且没有自管空间时，15 秒后回收。
- 原有 [`SpaceHostManager`](../lib/host-manager.js) 仍服务未适配的启动路径。启动前如存在独立空间的活动标记或受损/不可确认的记录，拒绝另启；PID 仅作存活否决条件。体检用 `doctorLease`，仅在新建时授予，复用会撤销，停止时再次核对。
- 同一主家同时请求连接时，只允许一个管道监听者。启动、重载、任务检查和活动汇总均在同一个 [`OwnerManager`](../lib/hall/owner-manager.js) 里执行。启停主界面的授权和桌面联动由独立大厅实现，不向空间开放管理器的命令接口。

## 信任与故障边界

- [`owner-channel.js`](../lib/hall/owner-channel.js) 使用本机命名管道（Unix 使用本地 socket）。Windows 新建 `<mainHome>/.workspace-runtime` 时用当前用户 SID 限制继承和访问，POSIX 以 0700 创建。双端各生成一次性 Ed25519 密钥，交换随机挑战并对端点用途和双方挑战签名；私钥只在内存，目录短暂保存挑战对应的公钥。此信任边界是可写入该目录的操作系统用户，不能代替同用户恶意本地代码之间的操作系统隔离。
- [`owner-space.js`](../lib/hall/owner-space.js) 由管理器在本次启动的 web Host 内预加载。`space-<id>.json` 只记 PID 与本次实例随机标识；不落盘恢复密钥、业务令牌或登录 URL。断开父进程输出管道不导致 web Host 因 EPIPE 退出。重建管理器时核对注册记录、双向身份、空间 ID、实例标识、PID，并由原空间在验证后提供内存中的状态。对认回实例的停止请求由该实例自行退出；身份不明不发终止请求，全部退出结果中单列 `unverified`。
- [`owner-relay.js`](../lib/hall/owner-relay.js) 只在普通空间运行。它持有本空间的回环 HTTP 入口，业务请求白名单限目录、调用、自重载与插件桥。每次请求通过业务专用管道认证并以这次连接的公钥和请求生成 HMAC，不把管理口令或旧端口交给转发者；管理器离线则失败，不向旧地址试发、不重放。目录响应等待上限 10 秒，其他响应 610 秒，请求体上限 4 MiB。隔离空间不继承业务桥。精简控制范围及安全模式不注入主端控制令牌。
- 主端在时注册回环共享服务，断联或明确退出立即撤销；旧请求可中断，新请求由共享模块按能力处理。重开主端不恢复已中断的请求。没有强制关闭任何非本次自管进程的兜底逻辑。管理器本身崩溃后的恢复依赖壳重连或重新打开大厅，不依赖系统保活。认回的是仍在运行的空间，不承诺重建已崩溃 web Host 的内存、草稿或未完成模型流。

## 在独立工程目录验证

常规回归（真实进程、管道和 HTTP，模拟 web CLI 与主端；不会连接用户正在运行的桌面）：

```powershell
node --test tests/hall-owner.mjs tests/host-audit.mjs tests/hall-services.mjs
```

本机安装可用时，可在临时隔离档案中额外验证官方 web Host。以下环境变量只在当前 PowerShell 进程设置，测试会新建和回收自己的临时空间，既不用真实凭据也不发起模型请求：

```powershell
$env:DSH_HALL_TEST_EXE = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\DeepSeek Harness.exe'
$env:DSH_HALL_TEST_REAL = '1'
node --test tests/hall-owner.mjs
```

[`tests/hall-owner.mjs`](../tests/hall-owner.mjs) 验证主端退出前后普通与隔离空间 PID 和内存计数、壳重连、管理器崩溃认回、旧端口被占用时零连接、伪造标记及身份校验、体检租约、救援路径与退出回收。可选真实测试在管理器退出前、缺席时、重连后三次用同一登录 cookie 请求空间活动接口，并核对 PID、端口及全部退出。它不测试真实可见桌面、托盘点击、真实模型或正在执行的用户任务。
