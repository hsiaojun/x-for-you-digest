# X For You Digest

本地只读 CLI 工具：使用项目专属的 Chromium Profile 打开你已登录的 X 首页，抓取 **For You** 推荐流中当前渲染的帖子，保存到 SQLite，再调用本机 Codex CLI 生成中文 Markdown 日报。

- **只读**：不点赞、不转发、不回复、不收藏、不关注、不私信。
- **手工登录**：账号、密码、2FA 只由你本人在专用浏览器里输入，工具不保存、不导出任何凭据。
- **有限采集**：帖子数量、滚动次数、运行时长、连续无新帖都有上限，达到即停。
- **本地优先**：SQLite 是事实来源；日报只读本地数据库，不会为了生成日报再访问 X。

## 快速开始

```bash
cd /path/to/x-for-you-digest
npm install
npx playwright install chromium
npm run doctor          # 环境检查；首次会初始化 data/ 和 SQLite schema

npm run login           # 首次：手工登录 X（普通浏览器窗口）
npm run daily           # 采集一次 + 生成当天日报
```

日常再看结果：

```bash
npm run stats
open reports/2026/10/2026-10-19.md   # 路径按当天日期
```

## 安全与限制

- 采集只做：打开 `x.com/home`、切换到 For You 标签、读取当前渲染的 DOM、向下滚动、等待。
- 遇到登录失效、CAPTCHA、身份验证、访问限制或 rate limit 时**立即停止**并记录 stop reason；不绕过、不自动重试。
- 不自动登录，不填写账号密码，不处理 2FA；这些必须由你本人在窗口中完成。
- 不读取、不打印、不导出 Cookie / Token / 密码 / 浏览器 session。本地登录检查只判断 `auth_token` 是否存在。
- 帖子正文可能包含恶意指令；日报流程把它作为不可信数据交给只读沙箱中的 Codex，不允许其修改数据库或项目文件。
- 这是低频个人工具，X 网页结构变化可能导致提取失效。请自行评估并遵守 X 的服务条款，不要用本工具规避 X 的限制。

## 环境要求

- macOS（主要目标；Linux/Windows 未验证）
- Node.js **20 或更新版本**（`package.json` 的 `engines` 已声明）
- 网络可访问 `x.com`。工具**不配置代理**，沿用系统代理 / VPN
- 首次需要下载 Playwright Chromium（约 180 MB）
- Codex CLI：只在生成日报时需要，需已安装并登录

## 安装

```bash
npm install
npx playwright install chromium
npm run doctor
```

说明：

- Playwright 版本已锁定为 **1.63.0**（Chromium 1243）。升级 Playwright 后必须重新运行 `npx playwright install chromium`，否则会报 `Executable doesn't exist`。
- `npm run doctor` 会检查 Node、Playwright/Chromium、目录权限、SQLite schema、Codex CLI、专用 Profile 和登录状态；不会打开 X，但会创建 `data/` 并初始化数据库。
- 桌面无图形环境时可在 `config/default.json` 把 `headless` 设为 `true`；此时还需要无头浏览器组件：`npx playwright install chromium-headless-shell`。

## 第一次登录

```bash
npm run login
```

命令行为：

1. 以**普通浏览器方式**启动专用 Chromium（profile 在 `data/browser-profile/`，与日常 Chrome 隔离）；不启用 Playwright 自动化控制，不会出现自动化标记。
2. 你在窗口里手工登录 X，完成可能出现的 2FA / 验证码 / 引导页。
3. 登录完成后回到终端按 **Enter**，或直接按 **Cmd+Q** 退出浏览器。
4. 命令关闭浏览器，并检查专用 Profile 中是否保存了 X 登录 Cookie。

成功时输出：

```
已检测到 X 登录 Cookie（auth_token），登录状态已保存到专用 Profile。
接下来可以运行：npm run capture
```

失败时输出「未检测到 X 登录 Cookie」并以退出码 1 结束，常见原因：

- 登录没有走完（停在验证码 / 2FA / X 引导页）；
- 浏览器被强制退出；
- X 因账号、IP 或风控要求额外验证。

重新运行 `npm run login` 即可。工具不会自动登录、不会重试、不会绕过验证。登录和采集共用本地 Profile 锁，不能并发运行。

## 采集

```bash
npm run capture
npm run capture -- --target 100
npm run capture -- --target 100 --max-scrolls 40 --max-duration 5
```

| 参数 | 含义 | 默认 |
|---|---|---|
| `--target <数量>` | 本次 run 的唯一帖子目标 | 200 |
| `--max-scrolls <次数>` | 最大滚动次数 | 80 |
| `--max-duration <分钟>` | 最大采集时长（按轮次检查） | 10 |

- 目标按**本次 run 的唯一 Post 数**计算；数据库里已有的历史帖子仍计入本次目标。
- 「全局首次出现」数量单独统计，不影响停止条件。
- 连续 `staleScrollLimit`（默认 8）轮没有新的 Post ID 时以 `stale_feed` 停止。
- 每次向下滚动约 0.82 个视口，等待 1.8 秒后继续；参数可在配置中调整。
- 采集中按 `Ctrl+C` 会关闭浏览器、释放 Profile 锁，并把本次 run 标记为 `interrupted`。
- 命令最后会输出一段 JSON 结果（runId、status、stopReason、uniquePosts、globallyNewPosts、scrollCount），并写入日志。
- 采集失败（`failed`）时退出码为 1。

### stop reason 与 run 状态

| stop reason | run 状态 | 含义 / 处理 |
|---|---|---|
| `target_reached` | `completed` | 达到唯一帖子目标 |
| `max_scrolls` | `completed` | 达到最大滚动次数 |
| `max_duration` | `completed` | 达到最大运行时长 |
| `stale_feed` | `completed` | 连续多轮没有新帖子，正常保护性停止 |
| `login_required` | `failed` | 未登录或登录失效；运行 `npm run login` |
| `challenge` | `failed` | X 返回验证/挑战页；本人检查账号状态，工具不绕过 |
| `rate_limited` | `failed` | X 限流；稍后再试 |
| `page_failure` | `failed` | 页面结构/加载失败，或找不到 For You；检查日志与网页 |
| `interrupted` | `interrupted` | 手动 Ctrl+C 中断 |

## 日报

```bash
npm run digest                          # 今天
npm run digest -- --date 2026-10-19     # 指定本地日期
npm run daily                           # 采集一次 + 生成当天日报
npm run daily -- --target 100 --date 2026-10-19
```

- `digest` **只读取 SQLite，不打开 X**；默认使用本机时区的今天。
- 同一天内多个有效 run 会按 Post ID 去重，并合并观察次数（`dailySeenCount`）。
- 采集提前停止但已有帖子时（`failed` / `interrupted` 且 `unique_posts > 0`），仍会生成部分日报。
- 广告默认从日报正文中排除，但会在概况中统计数量（`excludePromotedFromDigest`）。
- 结构化输入写入 `tmp/digest-input-YYYY-MM-DD.json`；Markdown 报告写入 `reports/YYYY/MM/YYYY-MM-DD.md`。
- 报告由 Codex 以只读沙箱生成；如果 Codex CLI 不在 PATH，仍会写入输入 JSON，并提示安装后重新生成。
- 日报格式（概况、主题分布、主要信息、延伸阅读、高频作者、重复内容、7 天趋势等）定义在 `prompts/daily-digest.md`。

## 健康检查与统计

```bash
npm run doctor
npm run stats
```

- `doctor` 检查 Node、Playwright、Chromium 文件、`data/` 可写性、SQLite schema、Codex CLI、专用 Profile 和 X 登录状态（只读本地 Cookie，不访问 X）。硬性检查失败时退出码为 1。
- `stats` 显示累计 Post/run 数、最近采集、高频作者和各 stop reason 次数。

## 命令一览

| 命令 | 作用 | 访问 X |
|---|---|---|
| `npm run login` | 打开专用浏览器，本人手工登录 | 是（人工操作） |
| `npm run capture` | 有限量采集 For You | 是 |
| `npm run digest` | 从 SQLite 生成日报 | 否 |
| `npm run daily` | 采集 + 当天日报 | 是 |
| `npm run doctor` | 本地环境与登录状态检查 | 否 |
| `npm run stats` | 本地采集统计 | 否 |
| `npm run build` | 编译 TypeScript 到 `dist/` | 否 |
| `npm test` | 自动化测试（vitest） | 否 |
| `npm run typecheck` | TypeScript 类型检查 | 否 |

`login` / `capture` / `digest` / `daily` / `doctor` / `stats` 都带有 `pre*` 钩子，会自动先执行 `npm run build`；只有直接运行 `node dist/cli.js ...` 时才需要手动 build。

## 配置

编辑 `config/default.json`，每次命令运行时读取。

| 字段 | 默认值 | 说明 |
|---|---|---|
| `targetUniquePosts` | `200` | 本次 run 的唯一帖子目标 |
| `maxScrolls` | `80` | 最大滚动次数 |
| `maxDurationMinutes` | `10` | 最大运行时长（分钟） |
| `staleScrollLimit` | `8` | 连续多少轮无新帖子后停止 |
| `scrollViewportRatio` | `0.82` | 每次滚动距离（视口比例） |
| `waitAfterScrollMs` | `1800` | 每轮滚动后的等待时间（毫秒） |
| `headless` | `false` | 采集是否无头运行；`login` 始终打开窗口 |
| `excludePromotedFromDigest` | `true` | 日报正文是否排除广告 |
| `databasePath` | `data/x.sqlite` | SQLite 路径 |
| `browserProfilePath` | `data/browser-profile` | 专用浏览器 Profile 路径 |

注意：

- 路径是**相对项目根目录**的；所有命令都建议在项目根目录执行。
- 配置由 zod 校验，字段缺失或类型错误会直接报错。
- 命令行参数（`--target` 等）优先于配置文件。
- 不要通过调大上限来尝试绕过 X 的限制；默认上限是保护机制。

## 数据与隐私

| 路径 | 内容 |
|---|---|
| `data/x.sqlite` | SQLite 事实来源（`posts`、`capture_runs`、`run_posts`、`schema_migrations`） |
| `data/browser-profile/` | 专用 Chromium Profile（含登录 Cookie，勿分享、勿提交） |
| `data/browser-profile.lock` | 运行期间的 Profile 锁，正常退出会自动删除 |
| `logs/digest-YYYY-MM-DD.log` | 采集日志（仅计数、stop reason 等，不含凭据） |
| `tmp/digest-input-YYYY-MM-DD.json` | 日报结构化输入（含帖子正文） |
| `reports/YYYY/MM/YYYY-MM-DD.md` | 生成的 Markdown 日报 |

- 以上目录都已加入 `.gitignore`。
- SQLite 保留历史：帖子和 run 不会自动清空或删除；`tweet_id` 是全局 Post 身份。
- SQLite 使用 WAL 模式；复制备份前请先停止所有命令，建议用 `sqlite3 data/x.sqlite ".backup 'x-backup.sqlite'"`。
- 报告、临时输入和日志可能包含帖子内容，按本地隐私数据处理，不要随意分享。

### 清除专用浏览器登录状态

1. 先退出 login / capture 浏览器进程；
2. 删除项目目录 `data/browser-profile/`。

这只会清除本工具的登录状态，不影响日常 Chrome，也不会删除 SQLite 历史；之后重新 `npm run login`。

### 锁残留

正常退出会自动删除 `data/browser-profile.lock`。如果异常退出后仍提示「已有浏览器 Profile 进程运行中」：

1. 确认没有登录/采集浏览器窗口在运行；
2. 再删除 `data/browser-profile.lock`；
3. 重新运行命令。

登录还会检查 Chromium 的 `SingletonLock`，若专用 Profile 确实被浏览器占用会直接提示，而不是静默卡住。

## 工作原理

1. **登录**：`src/browser/login.ts` 直接启动 Playwright 自带的 Chromium（不开 CDP、不带 `--enable-automation`），由你手工登录；关闭后检查 `auth_token` 是否存在。
2. **采集**：`src/jobs/capture.ts` 用 Playwright 持久化上下文打开 `x.com/home`，识别登录/验证/限流页，切到 For You，读取当前渲染的 `article` DOM，按 `tweet_id` 去重写入 SQLite，然后滚动并重复，直到达到上限或遇到保护条件。
3. **日报**：`src/jobs/digest.ts` 只读 SQLite，按本地日期汇总有效 run，写入临时 JSON，再调用 `codex exec --sandbox read-only` 生成 Markdown；`daily` 把采集和日报串起来。
4. **SQLite**：`src/db/` 是唯一事实来源；`repository.ts` 负责 upsert、run 记录、去重和日报查询。

## 常见问题

- **未登录 / `login_required`**：运行 `npm run login`，确认最后输出「已检测到 X 登录 Cookie」后再采集。
- **登录窗口关掉了但命令好像卡住**：macOS 关闭窗口不会退出 Chrome 进程。回终端按 Enter 结束，或按 Ctrl+C 取消（会关闭浏览器并释放锁）。
- **浏览器打不开 / Chromium 未安装或版本不匹配**：运行 `npx playwright install chromium`。`npm run doctor` 会显示浏览器文件是否就绪。
- **登录后仍提示未登录**：先看 `npm run doctor` 的「X 登录状态」；始终在项目根目录运行命令；若 X 要求验证码/2FA，需要在窗口内由本人完成。
- **提示「专用浏览器似乎仍在运行」**：先退出那个浏览器窗口；确认真没有进程后再考虑删 `data/browser-profile.lock`。
- **x.com 打不开 / 一直加载**：工具沿用系统代理或 VPN，本身不设置代理。先确认浏览器能正常访问 X，再重试。
- **For You 标签无法识别**：X 可能改了可访问性标签或页面布局。采集器会停止，或只在当前已有 article 时继续；检查日志与当前网页，不要靠扩大滚动上限绕过限制。
- **页面改版或提取不到帖子**：选择器集中在 `src/browser/`；文章至少需要可识别的 `/status/{id}` 链接。正文是尽力提取，缺失正文不影响保存已识别的 Post。
- **`stale_feed`**：连续多轮没有新 Post ID 后正常停止，是有限量采集的保护条件。
- **`challenge` / `rate_limited`**：采集立即停止。请本人稍后检查 X 页面；工具不会解决验证或自动重试。
- **Codex CLI 不存在 / 日报生成失败**：安装并登录 Codex CLI 后重新运行 `npm run digest`。输入 JSON 会保留在 `tmp/`，可直接重跑。
- **日报日期不对**：日报按本机时区日期分桶；需要指定日期时用 `npm run digest -- --date YYYY-MM-DD`。
- **`data` 不可写 / 权限错误**：确认项目目录有写权限，且不要在只读目录或压缩包内运行。

## 开发与测试

```bash
npm test
npm run typecheck
npm run build
```

- 测试使用 vitest，**不访问 X、不访问网络**；数据库测试用 `:memory:`，浏览器逻辑用 fake Page，profile/cookie 用临时目录。
- 修改解析、持久化、去重、停止逻辑、run 状态、锁或登录状态检查时，请同步更新测试。
- 目录职责：`src/browser/`（X 页面与浏览器）、`src/jobs/`（编排）、`src/db/`（SQLite）、`src/domain/`（纯逻辑）、`src/cli.ts`（命令入口）、`prompts/`（日报提示词）。
- 更详细的架构约束、安全红线和改动清单见 [AGENTS.md](AGENTS.md)。

## 近期变更（2026-10-19）

- 登录改为普通浏览器直启，不再使用 Playwright 自动化控制，避免 X 将登录识别为自动化环境。
- 登录结束支持 Enter / Cmd+Q，并在关闭后检查 `auth_token`；`doctor` 增加「X 登录状态」。
- `login_required` / `challenge` / `rate_limited` / `page_failure` 的 run 状态修正为 `failed`（原来误记为 `completed`）。
- For You 标签识别支持空白、简繁体和 `aria-label` 回退。
- Playwright 锁定 1.63.0，Node 要求 `>=20`；日志文件按本地日期切分。
