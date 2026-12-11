# X For You Digest V2.0（X Intel）技术架构设计（ARCHITECTURE-V2）

> 版本：V2.0-draft（Phase 1 设计评审稿）  
> 适用范围：主仓库 `hsiaojun/x-for-you-digest`（`feature/personalized-intelligence-v2`）与辅助扩展 `hsiaojun/x-to-chatgpt`（`feature/digest-integration`）

---

## 1. 架构总览与已锁定技术选型

V2.0 采用「**双仓解耦 + 本地优先 + 分层处理**」架构：
- **主项目（`x-for-you-digest`）**：负责 Playwright 只读采集、SQLite 持久化、兴趣分类、确定性项目/话题聚类、可选轻量 LLM 卡片归纳、本地 REST 服务与 React 情报阅读平台。
- **辅助项目（`/Users/hsiaojun/Downloads/AI/x-to-chatgpt`）**：保持独立 Chrome MV3 扩展，通过版本化消息协议接收用户主动触发的分析请求，复用现有窗口管理与 ChatGPT 页面自动化能力，不引入任何额外后端服务或 API Key 依赖。

### 1.1 已确认技术选型

| 层级 | V2.0 技术选型 | 选型依据 |
|---|---|---|
| 运行时与语言 | Node.js `>=20` + TypeScript (`ESM`) | 与主仓库完全一致，零跨语言运维负担（Mac M1 本地运行） |
| 采集引擎 | 现有 Playwright `1.63.0`（Chromium 1243） | 复用手工登录 Profile、单写者锁、硬上限与自适应停止 |
| 数据存储 | 现有 `better-sqlite3`（WAL 模式，单一 `data/x.sqlite`） | 无需 Redis / PostgreSQL / Elasticsearch / 向量数据库 |
| Web 后端 | 模块化 `node:http` + `zod`（`127.0.0.1:4317`） | 零新增 Web 框架依赖，100% 兼容现有 `/api/*` 与短连接 WAL 策略 |
| Web 前端 | `web/` 下 **React + Vite + Tailwind CSS** | 构建至 `dist/web/` 后由 `npm run web` 单命令静态托管，支持 10 视图与设置编辑器 |
| 兴趣与聚类 | 纯 TypeScript 确定性算法（`src/domain/`） | 零网络、零 LLM、可基于固定语料回归测试 |
| 轻量 AI 归纳 | 现有可插拔 `LlmProvider`（Codex / Claude / HTTP） | 失败可降级，按兴趣优先级 S → A → B 节省额度 |
| 深度研究 | `x-to-chatgpt` MV3 扩展 + `topic_research` 模板 | 复用用户已有 ChatGPT 网页会话，不占主项目调度与 API 额度 |
| 测试与质量 | `vitest` + `tsc --noEmit` + Playwright（离线 mock） | 绝不从测试访问真实 X 或真实 LLM |

### 1.2 系统总览图

```mermaid
flowchart LR
  subgraph Digest["x-for-you-digest (feature/personalized-intelligence-v2)"]
    Cap["Playwright 只读采集\n(For You + 外链/媒体提取)"]
    DB[("SQLite WAL\ndata/x.sqlite (v6/v7)")]
    Int["兴趣识别与评分\n(config/interests.json)"]
    Clu["确定性聚类增强\n(锚点 + 项目URL + 分面守卫)"]
    Llm["可插拔 LLM 卡片摘要\n(S/A/B 优先 + 降级可用)"]
    Api["本地 HTTP 服务\n(127.0.0.1:4317)"]
    Web["X Intel Web UI\n(React + Vite -> dist/web)"]
    Cap --> DB
    Cap --> Int --> DB
    Cap --> Clu --> DB
    DB --> Llm --> DB
    DB <--> Api <--> Web
  end

  subgraph Ext["x-to-chatgpt (feature/digest-integration)"]
    Bridge["content/digest.js\n(Origin/Schema/用户点击校验)"]
    BG["background + TaskManager\n(通用 dedupeKey + 状态机)"]
    TMPL["topic_research 模板\n(buildTopicPrompt)"]
    WM["WindowManager\n(复用标签 + 防覆盖未发草稿)"]
    CGPT["content/chatgpt.js\n(填充与按设置发送)"]
    Bridge --> BG --> TMPL
    BG --> WM --> CGPT
  end

  Web -- "1. 用户点击深度分析\nwindow.postMessage (TopicPayload v1)" --> Bridge
  Bridge -. "2. TASK_STATUS_UPDATE\n无扩展时降级复制提示词" .-> Web
```

---

## 2. 主项目 V2.0 目录结构规划

```text
x-for-you-digest/
├── config/
│   ├── default.json               # 保留：采集上限、路径、LLM 配置
│   └── interests.json             # [新增] 14 类个性化兴趣标签、别名、URL 规则与优先级
├── docs/
│   ├── PRD-V2.md                  # [新增] Phase 1 产品需求
│   ├── ARCHITECTURE-V2.md         # [新增] Phase 1 技术架构
│   ├── DATABASE-MIGRATION-V2.md   # [新增] Phase 1 数据库迁移方案
│   └── CHATGPT-INTEGRATION.md     # [新增] Phase 1 浏览器扩展联动协议
├── prompts/                       # 保留：运行时只读提示词模板
├── scripts/
│   └── launchd/                   # [新增, Phase 6] 可选 macOS 定时任务模板
├── src/
│   ├── browser/
│   │   └── extractor.ts           # [扩展] 提取 externalLinks 与 mediaUrls（保持回调纯自包含）
│   ├── db/
│   │   ├── index.ts               # [扩展] 打开数据库后触发版本化增量迁移
│   │   ├── migrations.ts          # [新增] v6/v7 幂等迁移与 ensureColumn 工具
│   │   ├── repository.ts          # [扩展] 兴趣、链接、媒体、项目、V2 查询与状态更新
│   │   └── schema.sql             # [扩展] 幂等建表语句
│   ├── domain/
│   │   ├── entity.ts              # [新增] GitHub/文章 URL 规范化、项目键与事件分面识别
│   │   ├── interest.ts            # [新增] 兴趣配置 Zod 校验、推文/话题匹配评分（纯函数）
│   │   ├── post.ts                # [扩展] 新增可选 externalLinks / mediaUrls 字段
│   │   └── topic.ts               # [扩展] 强 URL 锚点、事件分面冲突守卫
│   ├── integration/
│   │   └── chatgpt.ts             # [新增] TopicPayload v1 组装、离线兜底提示词生成
│   ├── jobs/
│   │   ├── capture.ts             # [扩展] 落库外链/媒体并调用分类器（不丢弃未命中帖）
│   │   ├── classify.ts            # [新增] 历史全量重分类与标签回填任务
│   │   ├── cluster.ts             # [扩展] 接入规范化 URL 锚点与 projects 归属维护
│   │   └── enrich.ts              # [扩展] S/A/B 优先级调度与外链上下文透传
│   ├── web/
│   │   ├── routes/                # [新增] 模块化 REST 路由（dashboard/topics/search/settings/capture）
│   │   ├── server.ts              # [重构] 保持 127.0.0.1:4317，托管 dist/web 静态资源与 API
│   │   ├── view.ts                # [扩展] 保留兼容 StateView + V2 视图模型构建
│   │   └── page.ts                # [保留兜底] 当 dist/web 尚未构建时提供提示页或平滑过渡
│   └── cli.ts                     # [扩展] 新增 classify 命令，保留全部已有命令
├── web/                           # [新增, Phase 4] React + Vite + Tailwind 前端工程
│   ├── package.json / vite.config.ts
│   └── src/
│       ├── api/                   # REST 客户端与 X2GPTBridge 适配器
│       ├── components/            # 话题卡片、详情隔离视图、兴趣设置编辑器、状态反馈条
│       └── pages/                 # 今日情报、各大专区、历史库、收藏、采集记录、设置中心
├── tests/                         # Vitest 离线单元测试与回归测试
├── AGENTS.md
├── README.md
└── TASK_PROGRESS.md
```

---

## 3. 核心引擎设计

### 3.1 个性化兴趣识别与评分引擎（`src/domain/interest.ts`）
- **配置容错**：通过 `InterestsConfigSchema`（Zod）解析 `config/interests.json`；若配置文件暂不存在或部分字段缺失，使用内置默认规则兜底，不阻塞采集与阅读。
- **纯函数匹配**：`classifyPost(post, links, config)` 无任何 I/O，基于以下信号计算每个启用分类的得分（0–100）：
  1. **URL 模式精确匹配**（`urlPatterns` 命中 `post_links`）：高权重加分（如 `github.com`、`aistudio.google.com`）；
  2. **关键词命中**（`keywords` 大小写不敏感词边界/子串匹配，避免如 `ai` 误匹配英文单词内部字母）；
  3. **别名命中**（`aliases` 补充中文俗称与项目简称）。
- **多标签与主分类**：返回所有得分达到阈值的分类列表与命中的二级标签 `tags[]`。排序优先级：`priority`（`S > A > B > C`）→ `score` 降序 → 命中关键词数降序，取第一条作为 `is_primary = 1` 主分类。
- **未命中处理**：全部得分不达阈值的推文归为未分类/C 级留存库，**绝不删除或跳过入库**。
- **话题聚合（`aggregateTopicInterests`）**：每次话题增删推文或执行 `classify` 时，基于该话题下所有推文的分类命中结果重新聚合 `topic_interests`，确保与统计一致。

### 3.2 外链提取与项目级聚类增强（`src/browser/extractor.ts` + `src/domain/entity.ts` + `src/jobs/cluster.ts`）
1. **DOM 提取扩展**：
   - 在 `extractArticleElements` 内严格保持回调自包含（不引用外部模块）。
   - 提取推文正文及卡片区内的非 `x.com`/`twitter.com` 外部链接（优先读取显式可见链接文本与非 `t.co` 展开链接，对仍为 `t.co` 的链接原样保留域名标注，不发起外部 HTTP 跳转解析）和媒体图片 URL。
2. **规范化与实体提取（`src/domain/entity.ts`）**：
   - `normalizeExternalUrl(raw)`：去除跟踪参数（`utm_*`, `ref`, `s`）、锚点，将 `https://github.com/owner/repo/issues/12` 等规范化为 `project_key = "github:owner/repo"` 与 `normalized_url = "https://github.com/owner/repo"`；规范化官方博客/文档 URL。
   - `detectEventFacet(text, url)`：将同一项目的帖子识别为 `release`（发布/开源/首发）、`major_update`（大版本/架构重构）、`security`（漏洞/CVE/泄露）、`tutorial`（实测/教程/插件使用）、`general`。
3. **聚类强化规则（不破坏现有确定性）**：
   - 将 `repo:<owner>/<repo>` 与规范化文章 URL 作为强锚点注入 `TopicAnchors`；
   - **版本与重大事件隔离**：延续 `versions` 冲突守卫（如 `v1` vs `v2`、`gpt-5.1` vs `gpt-5.2` 不合并），并新增「`release` / `major_update` vs `security`」事件分面冲突守卫：同仓库不同大版本或安全事故各自创建独立话题，但同时写入 `projects` 与 `topic_projects` 建立项目关联；
   - **禁止泛分类合并**：`post_interests` 仅用于展示与检索，严禁作为 `matchTopic` 合并信号。

### 3.3 双层 AI 额度控制漏斗
```text
每日采集 (<= 200 条原始推文，确定性去重/过滤旧帖)
  └─▶ 本地分类 + 聚类 (0 LLM 调用)
        └─▶ 第一层轻量摘要 (enrich.ts，可选)
              ├─ 优先挑选 S 级 > A 级 > B 级 且 postCount >= 2 的话题
              ├─ 跳过已有新鲜卡片或 C 级/零散单帖（--force 除外）
              └─ 失败或无后端时留空并写 card_error，完全不影响阅读
                    └─▶ 第二层按需深度研究 (x-to-chatgpt)
                          └─ 仅对用户主动点击「深度分析」的话题发送至 ChatGPT 网页
```

---

## 4. 本地 REST API 设计（`127.0.0.1:4317`）

### 4.1 完全保留的 V1 兼容路由
以下路由必须保留原有请求/响应契约，确保既有行为与测试不受影响：
- `GET /api/state?date=`、`GET /api/topic/:id`、`GET /api/capture/status`、`GET /api/research-links?q=`
- `POST /api/capture`、`POST /api/tweet/:id/analyze`、`POST /api/explain`、`POST /api/summary?date=`
- `POST /api/topic/:id/(split|feedback|ask|read|favorite)`

### 4.2 新增 V2 标准化 REST 路由

| Method | Path | 功能说明 | 安全与边界说明 |
|---|---|---|---|
| `GET` | `/api/dashboard?date=` | 首页统计（今日推文、匹配兴趣数、聚合话题数、S/A/B 分布、各分类话题数） | 只读 SQLite |
| `GET` | `/api/topics` | 分页与多维筛选（`date`, `category`, `priority`, `status`, `onlyUnread`, `onlyFavorite`, `includeDismissed`, `projectId`, `page`, `pageSize`） | 只读 SQLite |
| `GET` | `/api/topics/:id` | 独立话题详情（含分类标签、关联项目、同项目其它话题、区分隔离的 AI 卡片与原始推文） | 只读 SQLite |
| `GET` | `/api/topics/:id/posts` | 获取话题下完整推文列表与提取外链/媒体 | 只读 SQLite |
| `GET` | `/api/topics/:id/export` | 导出话题结构化 Markdown / JSON 研究包 | 只读，不写库 |
| `POST` | `/api/topics/:id/analyze` | 校验并组装 `TopicPayload` v1 与兜底纯文本 `topic_research` 提示词 | **绝不在服务端操控 ChatGPT** |
| `PATCH` | `/api/topics/:id/state` | 统一更新 `{ read?: boolean, favorite?: boolean, dismissed?: boolean }` | 写入 `topic_marks` |
| `GET` | `/api/categories` | 返回全部兴趣分类及当前话题计数 | 只读配置 + SQLite |
| `GET` | `/api/tags` | 返回热门标签与统计 | 只读 SQLite |
| `GET` | `/api/search?q=&scope=` | 本地倒排表与话题/项目联合搜索（`all` / `topics` / `posts`） | 纯本地搜索，绝不访问 X |
| `GET` | `/api/capture/runs` | 历史采集 run 列表（状态、`stop_reason`、数量、耗时） | 只读 SQLite |
| `POST` | `/api/capture/start` | 手动启动采集（复用 `capturing` 单任务锁与进度轮询） | 等价 `/api/capture` |
| `GET` | `/api/settings/interests` | 读取当前 `config/interests.json` | Zod 校验 |
| `PUT` | `/api/settings/interests` | 保存修改后的兴趣配置（可选 `reclassify: boolean` 触发局部重算） | Zod 校验 + 原子落盘 |
| `GET` | `/api/settings/llm` | 只读展示当前 LLM 后端可用性与模型名（**严格脱敏，绝不回传 Key 或环境变量值**） | 仅调用 `available()` |

---

## 5. 可选外部定时调度（Phase 6）

在保持工具核心纯被动 CLI/本地服务的前提下，Phase 6 将在 `scripts/launchd/` 提供需用户**手工复制加载**的 macOS `launchd` plist 示例模板：
- 默认建议频率：每天 1–2 次触发 `npm run daily`（通过项目根目录 Node 绝对路径运行）。
- **强约束**：保留全部采集硬上限；发生 `login_required` / `challenge` / `rate_limited` 时立即退出并写入 `logs/`，绝不配置自动重试、绝不拉起无上限循环。

---

## 6. 安全约束与 `AGENTS.md` 范围调整说明

1. **不可动摇的安全红线**：只读采集、手工登录、严禁读取/导出 Cookie/Token 值、遇到验证/限流立即停机不重试、禁止反检测与未文档化接口、推文正文按不可信数据做 XSS 转义与 Prompt 隔离、`127.0.0.1` 回环绑定、API Key 仅存环境变量且错误路径走 `redactSecrets`。
2. **经确认的 V2.0 范围微调**：
   - 允许内置本地 `127.0.0.1` 个人情报阅读与兴趣设置 Web 平台（仍禁止多用户/公网暴露/对外分析看板）；
   - 允许 Phase 6 提供手工启用的低频 macOS `launchd` 外部定时模板；
   - P1/P2 主动采集来源（关键词搜索、指定博主、X List、手动 URL）明确延后至 V2.0 之后单独安全评审。
