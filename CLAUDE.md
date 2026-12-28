# CLAUDE.md — 内部 fork 维护与部署

本仓库是 `tiann/hapi` 的私有 fork，**只做内部维护，不向上游提 PR**。
上游代码通过 merge 进入，内部改动通过分支进入，部署只认冻结的 `release/*`。
`AGENTS.md` 是上游文件，保持只读，不要把内部约定写进去。

## 远端

| remote | URL | 用途 |
|---|---|---|
| `origin` | `https://github.com/tiann/hapi.git` | 上游，只 fetch，不 push |
| `fork` | `git@github.com:goldenmilestech/hapi.git` | 内部，唯一推送目标 |

## 分支模型

```text
origin/main (tiann/hapi)
      │  git merge origin/main（上游发版后，在 main 上做一次）
      ▼
fork/main  ← feat/* fix/* 本地 merge 合入（不开 PR）
      │  git switch -c release/YYYYMMDD-N main
      ▼
release/YYYYMMDD-N   ← 切出即冻结，只接受热修 cherry-pick
      │  构建 + 上传
      ▼
VPS  →  tag: deploy-YYYYMMDD-N
```

| 分支 | 生命周期 | 规则 |
|---|---|---|
| `main` | 永久 | 唯一集成基线 = 上游最新 + 全部内部定制；只放已验收代码 |
| `feat/*` `fix/*` | ≤ 2 周 | 从 `main` 切；用 rebase 跟进 `main`；合回后删除 |
| `release/*` | 长期保留 | 从 `main` 切出后冻结；不开发新特性，只 cherry-pick 热修 |
| `hotfix/*` | 小时级 | 从当前 `release` 切；合回 `main` 并 cherry-pick 回 `release` |

## 常规操作

### 开新功能

```bash
git fetch fork
git switch -c feat/<slug> fork/main
# 开发、测试
```

分支存在超过两周时，先 `git rebase fork/main` 再继续，避免再次出现落后数百个提交的分支。

### 合入 main

```bash
git switch main
git merge --no-ff feat/<slug>
bun run typecheck && bun run test
git push fork main
git branch -d feat/<slug>
```

### 部署

每次部署从 `main` 新切一个 `release` 分支，不在旧 release 上继续提交。

```bash
git fetch fork
git switch -c release/2026-11-10 fork/main

# 完整构建（含 tunwg 下载 + web 构建 + 嵌入资源）
bun run build:single-exe
# 只重建 Linux 二进制（web 资源已生成时）
(cd cli && bun run build:exe:allinone --target bun-linux-x64-baseline --outdir dist-exe)

SHA=$(git rev-parse --short=8 HEAD)
# 产物：dist-exe/bun-linux-x64-baseline/hapi（约 160 MB，gzip 后约 80 MB）
gzip -c dist-exe/bun-linux-x64-baseline/hapi \
  | ssh root@124.220.24.3 "gunzip > /usr/local/bin/hapi.new"

ssh root@124.220.24.3 "
  set -e
  systemctl stop hapi-hub
  cp /usr/local/bin/hapi /usr/local/bin/hapi.bak-\$(date +%Y%m%d-%H%M)
  mv /usr/local/bin/hapi.new /usr/local/bin/hapi
  chmod +x /usr/local/bin/hapi
  echo '$SHA' > /etc/hapi/DEPLOYED_COMMIT
  systemctl start hapi-hub
  sleep 2
  systemctl is-active hapi-hub
  curl -sf http://172.30.0.1:3006/health
"

git tag deploy-2026-11-10-1 release/2026-11-10
git push fork --tags
```

部署后必须确认 `/health` 返回正常，并记录产物 SHA 与 tag 的对应关系。

### 热修

```bash
git switch -c hotfix/<slug> release/<current>
# 修复、验证
git switch release/<current> && git merge --no-ff hotfix/<slug>   # 重新构建部署
git switch main && git cherry-pick <sha>                          # 主线同步修复
```

### 上游同步

```bash
git fetch origin
git switch main
git merge origin/main
bun run typecheck && bun run test
git push fork main
```

冲突只在 `main` 上解决一次。`main` 不要 rebase：它是共享基线，且 `release/*` 从它切出，改写 SHA 会让线上 commit 失去对应关系。

## 部署环境

| 项 | 值 |
|---|---|
| hub 主机 | `124.220.24.3`（腾讯云 Debian 13） |
| 域名 | `hapi.goldenmilestech.com`（Traefik → `172.30.0.1:3006`） |
| 二进制 | `/usr/local/bin/hapi` |
| 服务 | systemd `hapi-hub.service`，参数 `hapi hub --no-relay` |
| 部署记录 | `/etc/hapi/DEPLOYED_COMMIT`（本次构建的 git SHA） |
| 备份 | `/usr/local/bin/hapi.bak-<时间戳>`，保留上一版即可 |
| 数据 | `/home/hapi/.hapi`（SQLite + token） |

排障顺序：`systemctl status hapi-hub` → `journalctl -u hapi-hub -n 100` → Traefik 路由 → DNS。

## 禁止事项

- 不向 `origin` 提 PR，不向 `origin` push。
- 不从 `feat/*` 或 `main` 直接部署；部署只认 `release/*` 的冻结提交。
- 不 rebase `main`，不 force-push `main` / `release/*` / 已上线的 tag。
- 不把未验收的代码合进 `main`；实验性功能留在 `feat/*`。
- 不在 `release/*` 上开发新特性。

## 内部定制清单

| 分支/提交 | 内容 | 主要改动面 |
|---|---|---|
| `feat/session-share-v034`（2026-11-11 已合入 `main`） | 会话分享链接（带作用域的临时 token；token 由 share id 推导，可在弹窗中再次查看/复制并续期，旧随机 token 记录可恢复） | hub 分享接口 + web 分享页 |
| `feat/auto-title-provider-v034`（2026-11-11 已合入 `main`） | hub 用首条用户消息自动生成会话标题 | `hub/src/sync/titleSuggestion.ts`、`syncEngine.ts`、`socket/handlers/cli/sessionHandlers.ts`、`startHub.ts` |
| `feat/btw-side-question-v034`（2026-11-11 已合入 `main`） | `/btw` 侧问题（不打断主会话） | cli + web |
| `main`（2026-11-11） | Missions 控制台：Manager/Worker 分组、审批收件箱、停止/归档操作、work-graph 时间线，以及 `work-graph-updated` SSE 实时刷新 | `web/src/routes/missions/`、`web/src/lib/missions.ts`、`hub/src/sync/syncEngine.ts`、`hub/src/web/routes/workGraph.ts`、`shared/src/schemas.ts` |
| `main`（2026-11-11） | 会话列表完成圆点：回合结束且未读时显示，打开行后立即清除 | `web/src/components/SessionList.tsx`、`SessionRowSummary.tsx`、`web/src/lib/locales/` |
| `fix/session-running-spinner`（2026-11-11 已合入 `main`） | 运行中会话在 presence 呼吸点之外恢复转圈动画（上游 0.34.4 移除了行内 spinner） | `web/src/components/SessionRowSummary.tsx` |
| `main`（2026-11-11） | 旧 runner 兼容：只有声明 `spawn-reserved-session-id` 能力的 runner 才预分配会话 id；旧 CLI 直接走创建流程，避免 “Runner reported unexpected session id” 误报和无法 adopt 的幽灵 stub | `shared/src/runnerCapabilities.ts`、`hub/src/sync/syncEngine.ts`、`hub/src/sync/syncEngineSpawnPrealloc.test.ts` |
| `main`（2026-11-11，2026-11-12 改为默认开启） | 会话列表分组「收起到活跃」：有活跃会话的分组默认只显示活跃行与当前打开会话，展开后按批次恢复非活跃行，可再次收起 | `web/src/components/SessionList.tsx`、`web/src/lib/locales/` |
| `fix/session-fold-pinned`（2026-11-12 已合入 `main`） | 「收起到活跃」与预览折叠不再隐藏置顶会话；仅剩置顶行不活跃的分组不折叠、不显示折叠按钮 | `web/src/components/SessionList.tsx`、`web/src/components/SessionList.directory-action.test.tsx` |
| `main`（2026-11-11） | 旧 CLI（≤0.30.x）把首条 prompt 原样写进 `summary`，首条消息带图片时标题变成上传路径。Hub 丢弃这类上传路径标题、按首条用户文本回填 `promptTitle`，启动时修复已有会话，并允许 AI 标题重新生成 | `hub/src/sync/uploadPathTitle.ts`、`promptTitle.ts`、`sessionCache.ts`、`titleSuggestion.ts`、`automaticTitleSuggestion.ts`、`socket/handlers/cli/sessionHandlers.ts`、`syncEngine.ts` |
| `feat/slash-menu-skills`（2026-11-11 已合入 `main`） | Web `/` 菜单并入会话全部 skills（全局/工作区/插件），技能行以 `$name` 插入，`$` 菜单不变；覆盖所有 flavor | `web/src/hooks/queries/useSlashCommands.ts`、`useSkills.ts`、`web/src/hooks/useActiveSuggestions.ts` |
| `main`（2026-11-11） | 每会话 context 上限与自动压缩：上下文 popover 内可设置 100k–1M 上限；Claude 会话通过原生 `autoCompactWindow`（`CLAUDE_CODE_AUTO_COMPACT_WINDOW`）自动压缩，其他支持压缩的 flavor 由 hub 在用量达到有效上限 90% 时自动投递 `/compact`（Cursor/Gemini 为 `/compress`）；popover 底部「压缩上下文」按钮直接发送压缩命令 | `shared/src/contextLimit.ts`、`shared/src/schemas.ts`、`hub/src/store/`、`hub/src/sync/contextUsage.ts`、`hub/src/sync/syncEngine.ts`、`hub/src/web/routes/sessions.ts`、`web/src/components/AssistantChat/StatusBar.tsx`、`cli/src/claude/utils/contextLimit.ts` |
| `main`（2026-11-11） | 会话列表右键「分叉会话」不再限 Codex：按 `capabilities.conversationHistory.forkCurrent` 开放给所有 flavor（Claude/Grok/Pi 等）；归档分叉仍只支持 Codex | `web/src/components/SessionList.tsx`、`web/src/components/SessionList.directory-action.test.tsx` |
| `main`（2026-11-11） | Claude 历史分叉：助手回答的 hover 操作栏可「分叉」，从该回答处截断原生 transcript 生成新会话（copy `~/.claude/projects/<cwd>/<session>.jsonl` 到边界 uuid 的祖先链并 resume）。assistant 消息用 Claude transcript uuid 作为 hub localId，hub 对其立即标记 invoked | `shared/src/conversationHistory.ts`、`cli/src/claude/historyFork.ts`、`cli/src/claude/runClaude.ts`、`cli/src/claude/utils/sdkToLogConverter.ts`、`cli/src/api/apiSession.ts`、`hub/src/store/messages.ts`、`hub/src/sync/forkTranscript.ts`、`hub/src/sync/syncEngine.ts`、`web/src/components/AssistantChat/messages/AssistantMessage.tsx`、`web/src/lib/assistant-runtime.ts` |
| `feat/multi-token-access`（2026-11-11） | 多 token 凭证：owner 在 Settings 签发绑定 namespace 的独立 token（token 由 hub secret 派生，可重复查看；库中只存 SHA-256）；每个 namespace 只允许一个有效 token，绑定后该 namespace 对 legacy 共享 token 关闭（含已签发的 legacy JWT）；JWT 带 `tid`，吊销立即生效并断开对应 CLI/terminal socket 与 SSE；legacy `base:namespace` 由 `HAPI_LEGACY_SHARED_TOKEN` 控制，默认保留 | `hub/src/store/accessTokens.ts`、`hub/src/config/accessTokenSecret.ts`、`hub/src/accessTokens/personalToken.ts`、`hub/src/utils/accessTokenResolver.ts`、`hub/src/web/routes/accessTokens.ts`、`hub/src/web/middleware/auth.ts`、`hub/src/socket/server.ts`、`hub/src/sse/sseManager.ts`、`shared/src/apiTypes.ts`、`web/src/routes/settings/tokens.tsx` |
| `feat/feishu-login`（2026-11-12） | 飞书网页登录：授权码 → hub 换 `open_id` → 首次登录自动分配 `fs_<hash(open_id)>` namespace，或按 owner 配置的邮箱绑定到已有 namespace；owner 由 `FEISHU_OWNER_OPEN_ID` / `FEISHU_OWNER_EMAIL` 映射到 `default`；登录响应返回个人 token（供 Web 持久会话和 CLI 使用）；设置页提供「我的访问令牌」和飞书邮箱绑定管理 | `hub/src/feishu/`、`hub/src/store/feishuBindings.ts`、`hub/src/accessTokens/personalToken.ts`、`hub/src/web/routes/{auth,feishu,meAccessToken}.ts`、`web/src/lib/feishuAuth.ts`、`web/src/hooks/useAuthSource.ts`、`web/src/components/LoginPrompt.tsx`、`web/src/routes/auth/feishu.tsx`、`web/src/routes/settings/tokens.tsx` |
| `feat/cli-update-command`（2026-11-12） | `hapi update`：从 fork 的 `cli-*` GitHub Release 读取最新版本，按平台下载单文件、校验 `checksums.txt`、备份并原子替换当前二进制，等待 runner mtime 自交接；`--check`、`--tag`、`--force`、`--bin`、`--keep`、`--no-wait`；runner 设置 `HAPI_AUTO_UPDATE=1` 时每 6 小时（失败 1 小时）后台检查一次，带抖动 | `cli/src/commands/update.ts`、`cli/src/update/`、`cli/src/commands/registry.ts`、`cli/src/commands/help.ts`、`cli/src/runner/run.ts` |
| `fix/resume-stale-runner-child`（2026-11-12） | 恢复会话自愈：runner 重启后 spawn 去重会把“进程存活但 hub 会话 socket 已死”的恢复子进程当作可复用结果返回，hub 等 active 超时后会话无法恢复；hub 现在在激活超时后先 `stopRunnerSession` 清理陈旧子进程并重试 spawn 一次（PTY/Pi 仍走各自的持久化 reconciliation），并发历史操作与归档分叉使用不同报错文案；runner 记录 spawn 去重命中与恢复子进程日志 | `hub/src/sync/syncEngine.ts`、`hub/src/sync/syncEngineResumeStaleRunnerChild.test.ts`、`cli/src/runner/run.ts` |
| `feat/session-outline-full`（2026-11-12，2026-11-13 优化） | 会话大纲始终展示整个会话的 prompt（不再受已加载消息窗口限制）：hub 新增 `/api/sessions/:id/outline` 会话级索引（仅含已投递用户消息，跳过 CLI 回显），web 在会话打开时预取索引，索引未到时面板显示 loading（不先渲染窗口子集），与已加载窗口合并时已加载条目优先；点击未加载条目按需加载目标上下文后跳转，点击时先关闭尾随吸附；历史上下文窗口在 `viewMode=history` 时跳过后台 tail sync，避免 SSE 重连/失效通知把视图替换回最新页 | `hub/src/store/messages.ts`、`hub/src/store/messageStore.ts`、`hub/src/sync/messageService.ts`、`hub/src/sync/syncEngine.ts`、`hub/src/web/routes/messages.ts`、`hub/src/web/middleware/auth.ts`、`shared/src/apiTypes.ts`、`web/src/api/client.ts`、`web/src/chat/outline.ts`、`web/src/components/SessionChat.tsx`、`web/src/components/AssistantChat/HappyThread.tsx`、`web/src/lib/message-window-store.ts` |
| `feat/open-workspace-in-vscode`（2026-11-12） | 会话头部 VS Code 按钮：runner 新增 `open-workspace` machine RPC（目录校验限制在工作区根内），hub 暴露 `POST /api/machines/:id/open-workspace`，web 按 runner 能力显示按钮，点击在会话所在机器用 VS Code 打开会话工作目录 | `shared/src/rpcMethods.ts`、`shared/src/runnerCapabilities.ts`、`shared/src/apiTypes.ts`、`cli/src/modules/common/openWorkspace.ts`、`cli/src/api/apiMachine.ts`、`hub/src/sync/rpcGateway.ts`、`hub/src/sync/syncEngine.ts`、`hub/src/web/routes/machines.ts`、`web/src/api/client.ts`、`web/src/components/SessionHeader.tsx`、`web/src/lib/locales/` |
| `feat/feishu-bot-send`（2026-11-13） | Claude 会话主动发飞书消息：私聊本人直接发送；私聊他人和群消息生成会话内审批卡，批准后由 hub 发送并回执；群消息自动带发送人并 `<at>` 发送人，发送人无法解析、不在群内或成员列表被截断时拒绝；收件人支持 open_id/邮箱/姓名，群支持 chat_id/群名；新增 `feishu_send_message` / `feishu_send_status` MCP 工具 | `hub/src/feishu/outbound/`、`hub/src/store/feishuProfiles.ts`、`hub/src/web/routes/{feishuSend,permissions}.ts`、`hub/src/startHub.ts`、`hub/src/web/server.ts`、`shared/src/apiTypes.ts`、`cli/src/modules/feishu/`、`cli/src/claude/utils/startHappyServer.ts`、`cli/src/codex/{happyMcpStdioBridge,utils/buildHapiMcpBridge}.ts`、`web/src/components/ToolCard/`、`web/src/lib/locales/` |
| `feat/feishu-bot-binding`（2026-11-13） | 飞书机器人会话绑定：Hub 暴露 `/api/feishu/events` 接收 `im.message.receive_v1`（签名校验、AES 解密、事件去重），飞书对话通过 `/bind <绑定码>` 与 Hapi 会话 1:1 绑定，`/unbind` 解绑；普通消息进入会话，每轮结束把最终回答发回飞书；设置页生成绑定码并管理绑定，会话列表显示飞书绑定标识 | `hub/src/feishu/bot/`、`hub/src/store/feishuBotBindings.ts`、`hub/src/web/routes/feishuBot.ts`、`hub/src/web/server.ts`、`hub/src/startHub.ts`、`hub/src/configuration.ts`、`shared/src/apiTypes.ts`、`shared/src/sessionSummary.ts`、`web/src/routes/settings/feishu.tsx`、`web/src/components/SessionRowSummary.tsx` |
| `feat/feishu-cards-picker`（2026-11-13） | 飞书回复改为卡片：每轮结束先发折叠的「思考过程/执行过程」卡片（thinking + 工具调用），再发 Markdown 回答卡片（顶部「会话来自：<会话标题>」），卡片失败回退文本；按存储回答 id 去重，过滤模型输出的 `<at>` 标签；设置页会话选择器改为可搜索、按项目分组、带运行状态与已绑定标记的列表 | `hub/src/feishu/bot/{cards,turnSummary,feishuApi,feishuBot}.ts`、`web/src/components/SessionPicker.tsx`、`web/src/lib/sessionPicker.ts`、`web/src/routes/settings/feishu.tsx`、`web/src/lib/locales/` |
| `feat/feishu-bound-icon`（2026-11-13） | 飞书绑定标记：会话列表 tag 移到标题前，会话头部元信息行最左增加同款 tag；统一用 Lucide Link 链环图标，列表 10px、头部 12px 跟随元信息字号；hub 的 `GET /sessions/:id` 返回 `feishuBound`，绑定/解绑后同时失效列表与会话详情缓存 | `web/src/components/{FeishuBoundTag,SessionRowSummary,SessionHeader}.tsx`、`web/src/routes/settings/feishu.tsx`、`hub/src/web/routes/sessions.ts`、`shared/src/schemas.ts` |
| `feat/feishu-live-progress`（2026-11-13） | 飞书思考过程卡片改为实时更新：订阅 hub 的 `message-received` 事件，在首条 reasoning/工具调用时创建卡片，按 2 秒节流原地更新；每轮结束用 Claude `turn_duration.resultSummary` 的 tokens/时长定稿，再发 Markdown 回答卡；新增 `PATCH /im/v1/messages/:message_id` 卡片更新，处理重连/重复 ready 与并发刷新去重 | `hub/src/feishu/bot/{cards,turnSummary,feishuApi,feishuBot}.ts`、`hub/src/startHub.ts` |
| `fix/feishu-progress-parity`（2026-11-13） | 飞书执行过程卡与 Agent Teams 对齐：时长只统计思考窗口（首条 thinking → 转入工具调用），窗口未结束不显示，不再回退到 `turn_duration` 或消息时间戳；头部去掉「用时/生成」前缀，工具步骤用 `🔧 名称`；思考内容按 Agent Teams 规则截断（9000 字上限、保留首尾 8000 字）；运行中不显示 token，轮结束才带上 | `hub/src/feishu/bot/cards.ts`、`hub/src/feishu/bot/feishuBot.ts` |
| `fix/feishu-progress-dup-questions`（2026-11-13） | 飞书实时进度卡不再重复：仅在 `session.thinking` 时刷新，活跃轮次按最新用户消息（含尚未被 CLI 消费的排队 prompt）定界，turnKey 变化复用同一张卡；`ready` 时即使 prompt 行漂移也定稿现有卡并补 token；AskUserQuestion / request_user_input 请求转发到绑定会话（问题、选项、Hapi 链接，按 request id 去重） | `hub/src/feishu/bot/{feishuBot,cards,turnSummary}.ts`、`hub/src/sync/userPromptRows.ts`、`hub/src/startHub.ts` |
| `feat/feishu-question-card-actions`（2026-11-13） | 飞书问题卡改为编号列表 + 聊天回复数字作答：单选回复 `1`，多选 `1,3`，多问题按顺序用 `1;2`；回复「跳过」等价 web 的 esc（调用 `denyPermission`）；回复其他文字时先自动跳过待回答问题再把新消息转发给会话，避免后续消息一直排队；hub 解析数字后直接调用 `approvePermission`，回执选择摘要并通过消息 PATCH 把卡片改为已回答；已在 Hapi 回答或请求失效时提示并替换卡片；AskUserQuestion / CursorAskQuestion / request_user_input 三种答案格式分别编码；该链路不依赖飞书卡片回调配置（旧的 `card.action.trigger` 处理保留兼容旧卡片）；对齐 Agent Teams 的聊天反馈：收到转发消息时给用户消息加 `Typing` 表情，回答发出后给回答消息加 `DONE` | `hub/src/feishu/bot/{cards,eventParser,feishuBot,feishuApi}.ts`、`hub/src/web/routes/feishuBot.ts` |
| `fix/feishu-hapi-command-gate`（2026-11-13） | 飞书插件只把 `/hapi` 当命令：`/hapi <消息>` 发给绑定会话，`/hapi bind <码>` / `/hapi unbind` 管理绑定；私聊里普通消息仍进入绑定会话（私聊没有 Manager 监听），群聊里的普通消息静默交给 Manager；在 Hapi Web 里回答或跳过问题后，飞书问题卡原地改为「已失效」；设置页绑定命令改为 `/hapi bind <码>`，旧 `/bind`、`/unbind` 保留兼容 | `hub/src/feishu/bot/{feishuBot,eventParser}.ts`、`web/src/routes/settings/feishu.tsx` |
| `feat/session-stats`（2026-11-13） | 会话状态栏统计：在上下文进度条后显示整会话的「N 轮 M 步 · tok/s」与「累积 tok · 缓存命中 %」；hub 新增 `GET /api/sessions/:id/stats`（按消息日志 epoch+最新 seq 缓存，复用用量看板口径），web 在运行中 5s 轮询、思考结束后刷新；窄屏降级为 tok/s + 缓存命中，DSH 会话因 ACP 无 token 用量只显示轮次 | `hub/src/sync/sessionStats.ts`、`hub/src/sync/userPromptRows.ts`、`hub/src/sync/usageService.ts`、`hub/src/sync/messageService.ts`、`hub/src/sync/syncEngine.ts`、`hub/src/web/routes/messages.ts`、`hub/src/web/middleware/auth.ts`、`shared/src/apiTypes.ts`、`web/src/api/client.ts`、`web/src/components/SessionChat.tsx`、`web/src/components/AssistantChat/StatusBar.tsx`、`web/src/lib/locales/` |
| `feat/session-stats-popovers`（2026-11-17） | 会话统计浮窗：点击「N 轮 M 步 · tok/s」显示会话统计（模型用时、工具调用用时、输出速度），点击「tok · 缓存命中」显示 Token 用量明细（缓存命中、未缓存输入、缓存读取/写入、输出）；token 速度口径排除工具执行——优先 Claude `turn_duration.resultSummary.generation_ms`（`duration_api_ms`）与 round-summary 的 `generation_ms`，其次按最后一个工具结果/用户消息到请求末条 usage 行的窗口计算，ACP 整轮 usage 行不参与；hub 统计新增 `toolMs`，按工具调用/结果行配对；同时修复统计文字与上下文 chip 的基线对齐（进度条改为绝对定位） | `hub/src/sync/sessionStats.ts`、`shared/src/apiTypes.ts`、`web/src/components/AssistantChat/StatusBar.tsx`、`web/src/lib/locales/` |
| `fix/session-stats-api-deltas`（2026-11-18） | 修正会话 tok/s 被 Claude 累计 API 时钟稀释：streaming-input 会话里 `duration_api_ms` 按累计值返回，CLI 改为存「本回合增量」并标记 `generation_ms_scope: 'turn'`、同时保留累计 `api_duration_ms` 供跳过错峰回合；hub 读取旧行时自动把累计 `generation_ms` 折成增量，遇到 error/compaction 行只推进时钟不计量，避免整段 API 时间计入下一回合 | `cli/src/claude/utils/sdkToLogConverter.ts`、`hub/src/sync/sessionStats.ts` |
| `main`（2026-11-16，上游全量同步 0.34.4 → 0.36.1 / `47b3fb6b`） | 带入 passkey 登录、分块上传、Usage 配额与限流、本地会话导入 registry、会话附加任务（`session_jobs`）、模型错误通知、稳定会话 id（`session_redirects`）、权限请求失效清理、ACP tool-call 折叠等。合并时的约定：① schema 编号冲突——fork 的 v32 是 `context_limit`，上游 v32 是 `session_jobs`，`v32→v33` 先补建 jobs 表再 ALTER，保证线上 v32 库可直接升到 v36；② 会话列表保留 fork 版本（收起到活跃、置顶分组、完成圆点、spinner、飞书 tag），未采用上游 presence badge 重做、quick-unpin、pending-request 路由和行级折叠，`SessionList.quick-unpin` / `SessionList.pending-request` 测试未引入；③ `pin-in-progress` 保留上游三档设置但默认值仍为 `off`；④ agent 消息带 localId 时按 fork 约定插入即 `invoked`（上游改为保持 NULL 并在队列查询里按 role 过滤），相关上游测试已按 fork 约定调整；⑤ 认证保留 fork 的 `resolveHubAccessToken` 多 token 解析与 `tid`/`sid` JWT 声明，passkey 分支并入同一路由；⑥ 保留 open-workspace RPC、`SpawnReservedSessionId` 能力 gate、outline/stats/share、飞书登录与机器人全部链路 | `hub/src/store/{index,messages}.ts`、`hub/src/sync/{syncEngine,messageService}.ts`、`hub/src/socket/`、`hub/src/web/`、`shared/src/{apiTypes,runnerCapabilities}.ts`、`cli/src/`、`web/src/components/SessionList*.tsx`、`web/src/hooks/usePinInProgressSessions.ts`、`web/src/lib/{message-window-store,locales}`、`CLAUDE.md` |

| `feat/sticky-prompt-bar`（2026-11-19） | 会话提问吸顶条：提问滚出视口顶部后，消息区顶部显示全宽条（提问原文、会话内序号、时间、定位/上一条/下一条按钮）；点击提问或定位按钮回到原消息并用既有 pending-target 动画高亮；上/下一条、定位和大纲跳转都把提问气泡落在吸顶条下方（`getStickyRevealDelta`，条高 + 间距 - 4px 重叠）；当前提问仍可见时条改为显示**上一条**消息（`stepItem`/`stepPosition` 与显示项分离，上一条箭头正好落到条上显示的那条，下一条箭头进到下一轮）；连续点击从本次跳转目标续跳；目标未加载时按页生长窗口再按距离缓动滚动（`animateStickyScroll`）；加载窗口从某条回答中间开始时，条显示窗口前一条提问，可用定位或上一条加载；大纲面板或搜索跳转占顶时让位 | `web/src/components/AssistantChat/StickyPromptBar.tsx`、`StickyPromptBar.test.ts`、`StickyPromptBar.test.tsx`、`web/src/components/AssistantChat/HappyThread.tsx`、`HappyThread.test.tsx`、`web/src/index.css`、`web/src/lib/locales/` |
| `fix/history-window-forward`（2026-11-19） | 历史上下文窗口的前向阅读：底部常驻「加载后续消息」按钮，滚到窗口底部继续下滑（滚轮/上滑触摸）也会触发下一页；前向加载期间顶部不再显示「加载中」，改在底部显示；窗口外的新消息不再直接拼接到历史窗口尾部（`ingestIncomingMessages` 按 `contextNewest` 过滤），由前向分页按顺序加载 | `web/src/lib/message-window-store.ts`、`message-window-store.test.ts`、`web/src/components/AssistantChat/HappyThread.tsx`、`web/src/lib/locales/` |
| `fix/session-file-name-fallback`（2026-11-27） | 裸文件名文件链接兜底：聊天里自动链接的 `proposal.md` 等裸名字按工作区根目录解析，文件实际在子目录时读取报 ENOENT；文件页现在按同名在工作区搜索，唯一命中自动打开，多个命中按最近修改列出候选；请求路径带目录时要求候选路径包含该请求路径（绝对路径先剥工作区根），没有包含匹配就只保留原错误；绝对路径不自动跳转只列候选，搜索失败或找不到时保留原错误 | `web/src/routes/sessions/file.tsx`、`web/src/components/FileFallbackCandidates.tsx`、`web/src/lib/file-name-fallback.ts`、`web/src/lib/locales/` |
| `fix/cjk-autolink-boundary`（2026-12-03）、`fix/cjk-autolink-close-bracket`（2026-12-10）、`fix/cjk-autolink-more-boundaries`（2026-12-10） | 裸 URL 的 CJK 正文边界截断：GFM 只把空白当 autolink 边界，URL 后直接跟中文正文会把正文吞进链接（`…/pull/1417（base rc，当前…`、`飞书文档（https://…）`、`…/path后续`、`…/path,然后`、`…/path(说明)`）。规则：CJK 句读标点/引号/全角符号首次出现即截断；全角开括号截断；链接内不成对括号（含 `[ ] { } < >`、`〔〕〖〗`）截断、配对保留；ASCII 标点后紧跟 CJK 截断（`?q=x`、`:8080` 保留）；CJK 字母紧跟 ASCII 字母数字截断；含 CJK 的配对 ASCII 括号视为正文；`www.` 链接（GFM 的 `http://` 前缀）一并处理。`?`/`#` 之后改为 URL 优先：参数/锚点内的裸中文与值内标点保留，只剥离尾部句读标点。刻意不切：URL 合法 ASCII 字符、`·`（维基中文路径）、生僻 Unicode 标点块 | `web/src/lib/remark-strip-cjk-autolink.ts`、`remark-strip-cjk-autolink.test.ts`、`web/src/components/assistant-ui/markdown-text.tsx` |
| `fix/feishu-send-any-content`（2026-12-09） | 飞书发送修复与扩展：① CLI 上传文件时沿用了 `authHeaders` 的 `Content-Type: application/json`，axios 把 FormData 序列化成 JSON，hub 报 `Invalid form data`，文件发送全部失败——multipart 请求改用不带 Content-Type 的 `authHeadersForMultipart`；② `feishu_send_message` 的 z.union 入参在 MCP `tools/list` 里被渲染成空 schema，模型只能猜参数，改为扁平对象 schema，`kind` 可省略并按 `to`/`chat` 推断，`text` 可与 `file` 同时出现作为附带说明；③ 图片（png/jpg/jpeg/gif/webp/bmp/tiff/heic）≤10MB 走 `im/v1/images` 以 `msg_type=image` 内联发送，超大或失败回退文件；④ 附件可发群聊：先发发送人 @ 提及文本（含 caption），再发图片/文件；`fileKey` 用 `image:` 前缀标记图片上传通道，旧 CLI 原样透传也能正确路由 | `cli/src/modules/feishu/feishuSend.ts`、`cli/src/modules/pingPeer/pingPeer.ts`、`cli/src/claude/utils/startHappyServer.ts`、`cli/src/codex/happyMcpStdioBridge.ts`、`cli/src/modules/feishu/feishuApprovalTracker.ts`、`hub/src/feishu/outbound/{service,feishuApi}.ts`、`shared/src/apiTypes.ts`、`web/src/components/ToolCard/views/FeishuSendView.tsx`、`web/src/lib/locales/` |
| `fix/session-stats-speed-range`（2026-12-10） | 会话统计修正与速度极值：① Claude `--resume` 时会从 transcript 的 `cost-state` 恢复累计 `duration_api_ms`，首条 result 被当成单轮 `generation_ms`（7~8h），会话模型用时被重复累加（截图 39h27m 对应真实 8h01m）；CLI 按本轮 `duration_ms` 封顶，hub 读取 `resultSummary.duration_ms` 对存量行同样封顶，历史会话在新 hub 上自动回落；② `SessionStatsResponse` 新增 `generationSpeedMax`/`generationSpeedMin`，与平均速度同源采样（provider 按轮、窗口回退按请求）；③ 统计浮窗改为平均/最快/最慢输出速度 | `cli/src/claude/utils/sdkToLogConverter.ts`、`hub/src/sync/sessionStats.ts`、`shared/src/apiTypes.ts`、`web/src/components/AssistantChat/StatusBar.tsx`、`web/src/lib/locales/`、`docs/api/client-contract/rest.md` |

新增定制时在合并进 `main` 的同一个提交里更新此表，上游同步时按表逐项验证。

## 迁移记录

- 2026-11-11：三条 0.30.7 定制分支已按 session-share → auto-title → btw 的顺序 cherry-pick 到上游 0.34.4 基线并合入 `main`，旧的 0.30.7 分支仅作历史保留，不再合入。
- 2026-11-11：`main` 直接新增 Missions 控制台（含 `work-graph-updated` SSE）和会话列表完成圆点，见上表。
- 2026-11-11：上游 0.34.4 的会话行改版移除了行内 spinner，仅保留 presence 呼吸点；已在 `SessionRowSummary.tsx` 恢复转圈并与呼吸点并存。
- 2026-11-11：修复旧 runner（0.30.7）从 Web 创建会话时报 “Runner reported unexpected session id”、但会话实际已创建的问题：hub 改为按 runner 能力协商是否预分配会话 id，旧 runner 不再产生误报和无法 adopt 的幽灵 stub。
- auto-title 的注入点（`sessionHandlers.ts` 的 `socket.on('message')`）已随合入适配到 0.34.4；后续上游同步时仍需按定制清单做端到端验证。
- 2026-11-11：`sessions` 表新增 `context_limit`（schema v32），旧库启动时自动 ALTER；`contextLimit` 作为可选字段进入 Session 协议，旧客户端/旧 runner 不受影响。
- 2026-11-12：「收起到活跃」改为默认行为：有活跃会话的分组默认只渲染活跃行与当前打开会话，`expandedFromActiveGroups` 记录用户展开过的分组（空集合 = 全部默认收起）；展开时至少多显示一个预览批次，保证非活跃行在预览上限之后也能被展开看到。
- 2026-11-12：修复「恢复会话失败」（`resume_failed` / `Session failed to become active`）：CLI 与 hub 的会话 socket 断开且未重连后，runner 仍把该进程当作可用子进程并去重掉重试 spawn，导致会话永久无法恢复。hub 现在在激活超时后停止陈旧子进程并重试一次；同时区分并发历史操作与归档分叉的报错文案。已人工归档重开一个受影响会话验证。
- 2026-11-16：上游全量同步到 0.36.1（`47b3fb6b`，105+ 提交）。48 个文件冲突，修复要点：schema v32 编号冲突（见定制表）、`SessionList`/`SessionRowSummary` 保留 fork 版（上游 presence/activity 重做、quick-unpin、pending-request 未采纳）、`pin-in-progress` 默认仍为 `off`、队列清理按 fork 的「agent localId 插入即 invoked」约定、恢复丢失的 locale key（`sessions.activeSection`、`session.item.active/idle`）、`HubSettings` 注入的 `autoBridgeTransientModelErrors` 仅对 default namespace 生效。回归：typecheck 全绿；hub 2244 pass、web 4613 pass + 1 expected fail、shared/relay 0 fail、cli 11 fail（均为既有环境失败：disclaimExec 4、startHookServer 3、opencodeBackend 1、cursorNotifyRuleOverlay 3，其中后 3 个是 macOS `/private/var` realpath 断言）。**部署注意**：schema 32→36 启动即迁移，旧二进制无法在 v36 库上启动，回滚必须同时恢复二进制与 DB 备份（`20261116` 备份集）。
- 2026-11-19：新增会话提问吸顶条（`feat/sticky-prompt-bar`），复用会话大纲索引与 `handleOutlineSelect` 的定位链路，只改 web，不动 hub/CLI 协议；定位高亮复用既有 `hapi-pending-target-highlight` 动画（新增 `.hapi-user-bubble-flash` 仅作用在气泡上，避免覆盖气泡圆角）。
- 2026-11-19：历史上下文窗口补前向阅读（`fix/history-window-forward`）：底部「加载后续消息」按钮 + 滚轮/上滑触摸触发下一页，前向加载状态显示在底部；`ingestIncomingMessages` 在 bounded context 窗口（`hasMoreNewer` 且 `contextNewest` 存在）里过滤掉窗口外的实时光消息，避免新输出直接拼到旧历史后面，改由前向分页按顺序加载。
- 2026-11-23：吸顶条上下条跳转修正：提问根节点停在吸顶条下边缘（`getStickyPromptParkDelta`），回答第一行不再被条覆盖；连续点击按「本次跳转目标」续跳（`resolveStickyStepTarget`），不再依赖尚未跟上的实时几何；目标未加载时按页生长窗口（旧页前插 / 新页后附，`revealStepTarget`）再平滑滚动，不再替换为有界上下文导致瞬移；跳转加载期间旧动画的 `scrollend` 不再误结束新跳转。
- 2026-11-23：吸顶条定位/大纲跳转改为落在条下方（`getStickyRevealDelta` = 条高 40 + 间距 12），提问气泡与定位高亮不再藏在吸顶条后面；上/下一条与定位改为自绘的按距离缓动滚动（`getStickyScrollDuration`，260ms–2400ms，`animateStickyScroll`），不再使用原生 smooth（远距离被压成几百毫秒、观感像瞬移），也不会被加载/前插产生的额外 `scrollend` 或 resize recenter 提前 instant settle；`prefers-reduced-motion` 时直接落地。
- 2026-11-23：吸顶条上/下一条也改为把提问气泡落在条下方；落点再上移 4px（`STICKY_REVEAL_OVERLAP_PX`），避免刚好落在阅读线上时因亚像素舍入被判定为 above-first、条回退到上一回合；缓动放慢到 0.6ms/px、上限 4.5s，前插页面时保留 `historyAnchorRef` 让行锚点修正在加载期间保持阅读位置。
- 2026-11-23：吸顶条改为「当前提问可见时展示上一条消息」：`resolvePinnedPrompt` 的 visible 状态不再隐藏条，而是显示当前回合的前一条（去掉此前的 `heldItem`）；条内部把显示项（`item`/`position`）与步进基准（`stepItem`/`stepPosition`）分开，上一条箭头落到条上显示的那条、下一条进到下一轮；第一条提问自身可见时没有上一条，条隐藏。
- 2026-11-27：裸文件名文件链接兜底（`fix/session-file-name-fallback`）：聊天自动链接把 `proposal.md` 这类裸名字按工作区根目录解析，文件在子目录时 runner `realpath` 抛 ENOENT；文件页在 ENOENT 时用既有 `/sessions/:id/files?query=<basename>` 搜索同名文件，唯一命中自动 `replace` 打开，多个命中按修改时间列出候选；请求路径带目录时（如 `specs/foo/spec.md`）候选路径必须先包含该请求路径（绝对路径先剥离工作区根前缀，大小写不敏感兜底），没有包含匹配就只显示原错误，避免列出全仓几百个同名 `spec.md`；绝对路径只列候选不自动跳转。纯 web 改动，不改 hub/CLI 协议。
- 2026-11-27：修复重启会话丢失上下文上限（`fix/context-limit-bootstrap`）：CLI 手工重组 Session 时漏了 `contextLimit`，`hapi claude --resume` 走 `bootstrapExistingSession` 读不到 hub 上已持久化的上限，`CLAUDE_CODE_AUTO_COMPACT_WINDOW` 未设置，Claude 进程继续按模型原生窗口自动压缩；`createSession` 和 `getSession` 两处映射补回 `contextLimit`（`cli/src/api/api.ts`、`api.getSession.activeAt.test.ts`）。
- 2026-12-03：聊天裸 URL 的链接探测修复（`fix/cjk-autolink-boundary`）：GFM autolink 扫描到下一个空白为止，中文正文紧贴 URL 时（如 `…/pull/1417（base rc，当前 MERGEABLE…`）会把 `（base` 吞进链接；`remark-strip-cjk-autolink` 从「只剥尾随 CJK 标点」扩展为首次出现即截断（CJK 句读标点/引号、全角开括号、未配对 ASCII `(`），配对 ASCII 括号与单独尾随闭括号保持原样，并补上 `www.` 链接处理。纯 web 改动，不改 hub/CLI 协议。
- 2026-12-03：选择性合入上游 0.36.4 的 HTML 沙箱预览（`43746944`，#2453）：`.html/.htm` 文件页复用 Markdown 的 Source/Preview 切换，预览在 `sandbox="allow-scripts"`（无 `allow-same-origin`）iframe 中运行；相对资源经会话文件 API 内联（限 HTML 所在目录子树、拒绝点文件与符号链接、单文件 4MB / 合计 12MB / 最多 64 个），支持全屏与「在新窗口打开」。cherry-pick 与 fork 的 `file.tsx`（裸文件名兜底）冲突只涉及 import，保留双方；测试 mock 补 `useNavigate`。纯 web 改动，不改 hub/CLI 协议；0.36.2–0.36.4 其余提交未同步。
- 2026-12-09：飞书发送文件失败修复与「发任何内容」扩展（`fix/feishu-send-any-content`）：线上日志确认 `feishu_send_message` 自带 `file` 时先报 MCP 入参校验失败、重试后 hub 返回 `Invalid form data`。根因两条：① CLI 的 `uploadFeishuFile` 复用 `authHeaders`，固定带 `Content-Type: application/json`，axios 将 FormData 序列化为 JSON（probe 实测 body 变成 `{"file":{}}`），hub `c.req.formData()` 解析失败；multipart 请求改用不带 Content-Type 的 `authHeadersForMultipart`，由运行时生成 boundary。② `feishu_send_message` 的入参是 `z.union`，MCP SDK 的 `normalizeObjectSchema` 对 union 返回 null，`tools/list` 暴露空 schema，调用方只能猜参数（日志中模型猜成 `{to,file,message}`）；改为扁平对象 schema，`kind` 可省略并按 `to`/`chat` 推断，`text` 可与 `file` 并用作为 caption。同时扩展内容类型：图片 ≤10MB 走 `im/v1/images`、以 `msg_type=image` 内联发送（超大或上传失败回退文件）；群聊可发图片/文件，先发带发送人 `<at>` 的文本（含 caption）再发附件；`FeishuSendRequestSchema` 改为 discriminated union（text/file 均可选、至少一个），`fileKey` 用 `image:` 前缀标记图片通道，旧 CLI 透传 fileKey 也能正确路由。审批卡增加附件名/大小 pill。无 DB schema 变更。
- 2026-12-10：会话统计修正与速度极值（`fix/session-stats-speed-range`）：排查「模型用时 39h27m / 1.4 tok/s」时确认 Claude Code 在 `--resume` 时会把 transcript `cost-state` 里的 `totalAPIDuration` 恢复到 `duration_api_ms`，hapi 的转换器每个进程从 `lastResultApiMs=null` 起步，首条 result 于是把整段历史累计（约 7.7–8.0h）记成单轮 `generation_ms`，hub 又信任 `generation_ms_scope: 'turn'` 不再 diff，导致每次 resume 重复计入。同一会话 transcript 的最终 `totalAPIDuration` 为 8h00m58s，截图 39h27m 与真实值加约 4 次 resume 重复量吻合。CLI 现在用 `resultMsg.duration_ms`（本轮墙钟）封顶，hub 读取 `resultSummary.duration_ms` 对存量行同样封顶，历史会话在新 hub 上重新计算即回落；同时 `SessionStatsResponse` 增加 `generationSpeedMax`/`generationSpeedMin`（与平均速度同源：provider 按轮、窗口回退按请求），统计浮窗显示平均/最快/最慢输出速度。口径仍为「输出 tokens / 模型 API 请求用时」，不含工具与轮次间空闲，但包含网关排队、TTFT、重试。
- 2026-12-10：链接探测补充闭括号截断（`fix/cjk-autolink-close-bracket`）：全角 `）` 等闭括号跟在 URL 后会被 GFM 吞进链接（`飞书文档（https://…）` 的右括号、`https://…）后续`、`(URL)后续`），#486 的「孤立闭括号保留」让这些链接仍带右括号；改为按链接范围内的括号平衡判断——闭括号在链接内没有匹配开括号（含开括号在链接外的包装写法）即截断，配对括号（`Foo_(bar)`）保留；原「`路径）` 保留」用例改为剥离。纯 web 改动，不改 hub/CLI 协议。
- 2026-12-10：链接探测边界收敛（`fix/cjk-autolink-more-boundaries`）：补齐 ASCII 标点后接中文（`URL,然后`）、`[ ] { } < >`/`〔〕〖〗` 与全角符号、中文紧贴 ASCII 路径段（`/path后续`）、含 CJK 的配对 ASCII 括号（`path(说明)`）与 `www.` 前缀链接；`?`/`#` 之后改为 URL 优先（`?q=abc中文`、`?wd=你好，世界` 保留，仅剥离 `?q=1。` 的尾部标点）。用全部 ASCII 标点 + 7 个 Unicode 标点区块（约 500 字符）扫描确认收敛；刻意保留 URL 合法 ASCII 字符、`·` 与生僻标点块。已知限制：中文紧贴 `www.` 不被 GFM 识别、query URL 后直接粘正文会留在链接、多个 URL 并列时第二个不重链。纯 web 改动，不改 hub/CLI 协议。
- 2026-12-28：分享 Codex 会话加载模型 403 修复（`fix/share-codex-models-403`）：分享 JWT 的 endpoint 白名单只有消息/大纲/技能等路径，`SessionChat` 对 Codex 会话默认请求机器级 `GET /api/machines/:id/codex-models`（分享 token 不允许），且会话级 `/api/sessions/:id/codex-models` 也不在白名单，分享页因此显示「加载 Codex 模型失败: HTTP 403 Share token does not grant access to this endpoint」。现在白名单仅开放被分享会话的 `GET /api/sessions/:id/codex-models`（机器级接口和其他会话仍 403）；`useCodexModels` 新增 `sessionOnly`，分享访客只查会话级目录，不再探测机器目录或回退到机器接口。无 DB/CLI 协议变更。
