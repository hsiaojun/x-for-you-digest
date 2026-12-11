# X For You Digest V2.0（X Intel）任务进度档案

> 目标：将 `x-for-you-digest` 升级为个人 AI 技术情报聚合、发现、阅读与深度研究平台（X Intel），并与 `/Users/hsiaojun/Downloads/AI/x-to-chatgpt` 扩展联动形成研究闭环。  
> 主项目分支：`feature/personalized-intelligence-v2`（基线 `main @ 9df9592`）  
> 扩展项目分支（Phase 5）：`/Users/hsiaojun/Downloads/AI/x-to-chatgpt` -> `feature/digest-integration`  
> 约束：未经明确批准，严禁合并、提交或推送到 `main`。

---

## 已锁定架构决策

1. **Web 后端**：模块化重构现有零依赖 `node:http` + `zod`（保持 100% 兼容现有路由与 CLI）。
2. **Web 前端**：`web/` 目录使用 React + Vite + Tailwind CSS，生产构建产物输出到 `dist/web/` 并由 `npm run web` 单命令静态托管。
3. **默认端口**：沿用 `127.0.0.1:4317`（支持 `--port`）。
4. **`AGENTS.md` 范围微调**：保持全部 X 安全红线不变；正式纳入本地回环阅读/设置 Web 平台与 Phase 6 手动安装的低频 macOS `launchd` 模板；P1/P2 主动发现源延后至 V2.0 之后单独安全评审。
5. **实施节奏**：Phase 1 先行完成设计文档并提交评审，评审通过后再依次推进 Phase 2–6。

---

## 总览检查清单（6 个阶段）

- [x] **Phase 1 — 需求与架构设计**：完成双仓只读审计、`feature/personalized-intelligence-v2` 分支、`docs/PRD-V2.md`、`docs/ARCHITECTURE-V2.md`、`docs/DATABASE-MIGRATION-V2.md`、`docs/CHATGPT-INTEGRATION.md`、`TASK_PROGRESS.md` 与 `AGENTS.md` 范围对齐（待用户评审确认）。
- [x] **Phase 2 — 个性化兴趣系统**：`config/interests.json`、`src/domain/interest.ts`、DB v6 迁移、`src/jobs/classify.ts`（`npm run classify`）与 13 样本测试。
- [x] **Phase 3 — 外链提取与智能聚类增强**：`extractor.ts` 外链/媒体提取、`src/domain/entity.ts`、DB v7 迁移、项目/事件分面聚类与回归测试。
- [x] **Phase 4 — X Intel 本地 Web 平台**：模块化 V2 REST API、兼容旧接口、React 多视图情报台与 XSS 回归测试。
- [x] **Phase 5 — X to ChatGPT 联动**：`src/integration/chatgpt.ts` 与 `x-to-chatgpt`（`feature/digest-integration`）`TopicPayload` v1 桥接、`topic_research` 模板、去重与复制兜底。
- [x] **Phase 6 — 可选外部调度与完整验收**：`scripts/launchd/` 示例模板、安全红线审计与 15 项 V2.0 验收清单逐项核验。

---

## 执行日志

### [2026-12-10] Phase 1：代码审计与 V2.0 技术设计文档
- **计划（PLAN）**：阶段 1（分支建立、双仓只读审计、4 份设计文档、`TASK_PROGRESS.md`、`AGENTS.md` 范围对齐与字节精简）。
- **审计发现**：
  - 主仓库 `main @ 9df9592` 已存在初版 `src/web/`（端口 `4317`）及 10 项 Web 交互；`data/x.sqlite`（12 MB，schema v5）已沉淀 **1,286 条推文、455 个话题、8 次采集记录**。
  - `AGENTS.md` 原体积 25,970 字节（超过 24,000 字节规则上限，存在尾部截断风险）。
  - 辅助仓库 `hsiaojun/x-to-chatgpt`（`v0.1.0`）已具备 `WindowManager` 草稿保护与 `TaskManager` 状态机，仅需扩展 `content/digest`、通用 `dedupeKey`、`SEND_TOPIC_TO_CHATGPT` 与 `topic_research` 模板。
- **修改（EXECUTE）**：
  - 新建分支 `feature/personalized-intelligence-v2`
  - 新增 `docs/PRD-V2.md`
  - 新增 `docs/ARCHITECTURE-V2.md`
  - 新增 `docs/DATABASE-MIGRATION-V2.md`
  - 新增 `docs/CHATGPT-INTEGRATION.md`
  - 新增 `TASK_PROGRESS.md`
  - 更新 `AGENTS.md`（更新 Non-goals、补充 V2 设计文档索引，并将文件体积精简至 `< 24,000` 字节且完整保留所有安全/数据/测试硬性规则）
- **验证基线**：
  - `npm run typecheck`：通过（零错误）
  - `npm test`：通过（23 个测试文件 / 205 条测试用例）
  - 业务代码与数据库状态：`src/`、`config/`、`tests/`、`package.json`、`data/x.sqlite` 及 `/Users/hsiaojun/Downloads/AI/x-to-chatgpt` 均未改动。
- **阻碍**：无。
- **状态**：`[已评审确认]`

---

### [2026-12-10] Phase 2：个性化兴趣系统与 SQLite v6 增量迁移
- **计划（PLAN）**：阶段 2（`config/interests.json`、`src/domain/interest.ts`、配置原子读写、v6 迁移与 `dismissed_at`、`Repository` 扩展、`src/jobs/classify.ts` 与采集/CLI 接入、13 样本与迁移回归测试）。
- **修改（EXECUTE）**：
  - 新增 `config/interests.json`（14 个一级分类：5 S / 8 A / 1 B，支持关键词、大小写敏感词、别名、URL 模式与子标签）
  - 新增 `src/domain/interest.ts`（Zod 校验、`DEFAULT_INTERESTS_CONFIG`、`termMatchesText` 词边界与 `Go`/`MIT` 误伤防护、`classifyPost`、`aggregateTopicInterests`）
  - 修改 `src/config.ts`（新增 `loadInterestsConfig` 缺失兜底读取与 `saveInterestsConfig` 原子写入）
  - 新增 `src/db/migrations.ts`（`ensureColumn`、`getSchemaVersion`、`runMigrations` v6）
  - 修改 `src/db/schema.sql`、`src/db/index.ts`（新增 `post_interests`、`topic_interests`、`post_tags`，安全追加 `topic_marks.dismissed_at`）
  - 修改 `src/db/repository.ts`（新增 `setTopicDismissed`、更新 `pruneEmptyMark`、新增兴趣读写与聚合刷新，并在 `mergeTopics`/`splitTopic` 中同步刷新 `topic_interests`）
  - 新增 `src/jobs/classify.ts`，接入 `src/jobs/capture.ts`、`src/cli.ts`、`package.json`（`npm run classify`）与 `src/help.ts`
  - 新增 `tests/interest.test.ts`、`tests/migration-v6.test.ts`，更新 `tests/topic-marks.test.ts`、`tests/help.test.ts`
- **验证结果**：
  - `npm run typecheck`：通过（零错误）
  - `npm run build`：通过
  - `npm test`：通过（25 个测试文件 / 224 条测试用例，含 13 样本与 v5 → v6 幂等迁移测试）
  - 独立备份库实测（`tmp/phase2-verify.sqlite`，测后已删除，`data/x.sqlite` 保持未改）：
    - 连续两次 `openDatabase()` 升级至 `ver = 6`，`integrity_check = ok`，`foreign_key_check = []`，原有 `1,286` 条推文、`455` 个话题、`8` 次采集 100% 完整保留；
    - `classifyAll` 命中 `367` 条推文（未命中 `919` 条完整保留）、覆盖 `53` 个话题，14 个分类全部产生有效命中。
- **阻碍**：无。
- **状态**：`[已评审确认]`

---

### [2026-12-10] Phase 3：外链/媒体提取、SQLite v7 迁移与项目/分面感知聚类增强
- **计划（PLAN）**：阶段 3（`post.ts`/`extractor.ts` 外链与媒体提取、`src/domain/entity.ts`、v7 迁移与 `Repository` 项目/实体方法、`topic.ts` 分面与泛平台词守卫、`cluster.ts`/`classify.ts`/`enrich.ts` 接入、回归测试与实库备份验证）。
- **修改（EXECUTE）**：
  - 修改 `src/domain/post.ts`、`src/browser/extractor.ts`（保持 `evaluateAll` 自包含；提取 `externalLinks` 与 `mediaUrls`，解析非截断 `t.co` 显示地址并过滤 X 站内链接与头像表情）
  - 新增 `src/domain/entity.ts`（`normalizeExternalUrl`、`normalizeLinks`、`detectEventFacet`、`facetsConflict`、`extractStandaloneVersion`、`extractTopicEntities`）
  - 修改 `src/domain/topic.ts`（支持 `url` 锚点、`BROAD_PLATFORM_TERMS` 泛平台词防单点误合并、`facetsConflict` 分面冲突守卫、`fallbackTitle`/`topicSlug` 兼容 `repo:`/`url:` 前缀）
  - 修改 `src/db/schema.sql`、`src/db/migrations.ts`、`src/db/repository.ts`（v7 新增 `post_links`、`post_media`、`projects`、`topic_projects`、`topic_entities` 及对应持久化/查询方法，`recordPost` 与 `mergeTopics` 同步维护）
  - 修改 `src/jobs/cluster.ts`、`src/jobs/classify.ts`、`src/jobs/enrich.ts`（注入项目 URL 锚点与分面冲突保护、构建 `externalLinks`/`projects` 摘要输入、按 `S > A > B > C` 优先级调度卡片归纳）
  - 更新 `tests/extractor.test.ts`、`tests/migration-v6.test.ts`；新增 `tests/entity-cluster.test.ts`、`tests/migration-v7.test.ts`
- **验证结果**：
  - `npm run typecheck`：通过（零错误）
  - `npm run build`：通过
  - `npm test`：通过（27 个测试文件 / 234 条测试用例，含 Muse 3 帖、GordenPPTSkill 2 帖、同仓库跨语言聚合、同仓库 `v1.0`/`v2.0`/安全漏洞分离并关联同项目、泛平台词防误合并、S 级优先归纳、v5 → v7 幂等迁移）
  - 独立备份库实测（`tmp/phase3-verify.sqlite`，测后已删除，`data/x.sqlite` 保持未改）：
    - 连续两次 `openDatabase()` 升级至 `ver = 7`，`integrity_check = ok`，`foreign_key_check = []`，原有 `1,286` 条推文、`455` 个话题、`8` 次采集 100% 完整保留；因历史推文正文未存显式 `https://` 外链，回填 `postLinks = 0`（印证后续采集启用新版 `extractor.ts` 提取外链的必要性）。
- **阻碍**：无。
- **状态**：`[已评审确认]`

---

### [2026-12-10] Phase 4：X Intel 本地 Web 情报阅读与设置平台
- **计划（PLAN）**：阶段 4（`src/integration/chatgpt.ts`、`Repository` V2 查询与统计、`src/web/api-v2.ts` 与 `src/web/server.ts` 模块化改造、`web/` React + Vite + Tailwind 多视图 UI、V2 REST API 与安全回归测试、隔离备份实库冒烟测试）。
- **修改（EXECUTE）**：
  - 新增 `src/integration/chatgpt.ts`（`TopicPayload` v1 构建、离线兜底 `topic_research` 与单推文提示词、Markdown 导出）
  - 修改 `src/db/repository.ts`（新增 `queryTopicsV2`、`getDashboardStats`、`listCaptureRuns`、`getTopTags`、`searchTopics`）
  - 新增 `src/web/api-v2.ts`、修改 `src/web/server.ts`（拆分 V2 REST API 路由与 `createWebRequestHandler`；保留全部 13 个 V1 路由兼容；静态托管 `dist/web-ui/` 并拦截路径穿越；`/api/settings/llm` 严格脱敏仅返回 `apiKeyPresent` 布尔值）
  - 新增 `web/` 前端工程（React 19 + Vite 6 + Tailwind v4 + Lucide 图标，包含今日情报、OpenAI/Google AI/GitHub/AI Agent/实用工具专区、历史话题库、我的收藏、全局搜索、采集记录、设置中心、AI 摘要与原始推文视觉隔离的独立话题详情页、`safeExternalHref` 协议白名单校验）
  - 修改 `package.json`、`.gitignore`（新增 `build:web`、`typecheck:web`、`preweb` 编译前后端；忽略 `web/node_modules/`）
  - 新增 `tests/chatgpt-payload.test.ts`、`tests/web-api-v2.test.ts`
- **验证结果**：
  - `npm run typecheck`、`npm run typecheck:web`、`npm run build`、`npm run build:web`：全部通过
  - `npm test`：通过（**29 个测试文件 / 240 条测试用例**全部通过，含 API Key 零泄露、路径穿越 403 拦截、V1 向后兼容与 `TopicPayload` 截断/隔离测试）
  - 独立备份库实测冒烟（`tmp/phase4-verify.sqlite`，测后已清理，`data/x.sqlite` 未改动）：HTTP 服务返回 200 React 首页、`400` 个可见话题、`14` 个分类、`8` 次采集历史。
- **阻碍**：发现并修复了 `vite build` 与 `tsc` 同写 `dist/web/` 导致服务端产物被清空的问题，已将前端产物输出隔离至 `dist/web-ui/`。
- **状态**：`[已评审确认]`

---

### [2026-12-10] Phase 5：X to ChatGPT 扩展联动与研究闭环
- **计划（PLAN）**：阶段 5（在 `/Users/hsiaojun/Downloads/AI/x-to-chatgpt` 新建 `feature/digest-integration` 分支，实现 `TopicPayload` v1 / `x-intel-to-x2gpt-v1` 桥接协议、`topic_research` 模板、`TaskManager` 通用 `dedupeKey` 去重、`manifest.json` 最小权限受限本地源注入，以及主仓库前端 `extensionBridge.ts` 发送与复制兜底）。
- **修改（EXECUTE）**：
  - 扩展仓（`feature/digest-integration`）：
    - 修改 `src/shared/constants.ts`、`src/shared/types.ts`、`src/shared/messaging.ts`（`DIGEST_BRIDGE_CHANNEL`、`ALLOWED_DIGEST_ORIGINS`、`TopicPayload`、`SendTopicMessage`、`dedupeKey`、`entityType`）
    - 修改 `src/prompts/templates.ts`、`src/prompts/builder.ts`（新增第 9 个内置模板 `topic_research` 及多来源截断格式化函数 `buildTopicPrompt`）
    - 修改 `src/background/task-manager.ts`、`src/background/index.ts`（通用 `dedupeKey` 防重、校验 `sender.tab.url` 与 `TopicPayload` 体积/数量上限、`SEND_TOPIC_TO_CHATGPT` 调度；未修改 `src/content/chatgpt/`）
    - 新增 `src/content/digest/validator.ts`、`src/content/digest/index.ts`（来源白名单、1.5 秒最小发送间隔、任务状态回传）
    - 修改 `manifest.json`、`scripts/build.mjs`（仅限 `127.0.0.1:4317` 与 `localhost:4317`，产出 `dist/content/digest.js`）
    - 更新 `tests/unit/prompt-builder.test.ts`、`tests/unit/task-manager.test.ts`，新增 `tests/unit/digest-bridge.test.ts`
  - 主仓库（`feature/personalized-intelligence-v2`）：
    - 新增 `web/src/api/extensionBridge.ts`（3 秒 ACK 超时自动降级、状态订阅）
    - 修改 `web/src/types.ts`、`web/src/api/client.ts`、`web/src/components/Sidebar.tsx`、`web/src/App.tsx`、`web/src/components/TopicDetailView.tsx`（扩展连接态展示、整个话题与单条推文一键发送、失败/未连扩展自动切换复制提示词兜底）
- **验证结果**：
  - 扩展仓：`pnpm verify` 通过（**7 个测试文件 / 26 条单元测试**全部通过），`pnpm test:e2e` 通过（**3 项 Playwright E2E** 全部通过）
  - 主仓库：`npm run typecheck:web && npm run build:web` 通过
- **阻碍**：修正了 `web/src/types.ts` 补齐 `TopicPayload` 导出、`src/background/index.ts` 对接 `WindowMode` 及 `src/content/digest/index.ts` 使用 `sendRuntimeMessage`。
- **状态**：`[已完成]`

---

### [2026-12-10] Phase 6：可选外部调度、文档归档与最终双仓验收
- **计划（PLAN）**：阶段 6（新增手动安装 macOS `launchd` 低频定时模板、更新 `README.md`、执行全量安全红线审计与双仓最终验证、逐项复核 15 条 V2.0 验收清单）。
- **修改（EXECUTE）**：
  - 新增 `scripts/launchd/run-daily.sh`（可执行，无重试循环）、`scripts/launchd/com.hsiaojun.x-for-you-digest.plist.example`、`scripts/launchd/README.md`
  - 更新 `README.md`（补充 V2.0 **X Intel**、`npm run classify`、`config/interests.json`、`x-to-chatgpt` 联动与可选 `launchd` 说明）
  - 更新 `TASK_PROGRESS.md`（完成 Phase 5/6 与最终 REVIEW 验收记录）
- **验证结果**：
  - 主仓库：`npm run typecheck && npm run typecheck:web && npm run build && npm run build:web && npm test && npm run help` 全部退出码 `0`（**29 个测试文件 / 240 条单元测试**全部通过）
  - 扩展仓：`pnpm verify && pnpm test:e2e` 全部退出码 `0`（**7 个测试文件 / 26 条单元测试 + 3 条 E2E** 全部通过）
  - 安全审计：`web/src/` 中 `dangerouslySetInnerHTML` 命中 `0`；`src/web/server.ts` 固定 `HOST = "127.0.0.1"`；`AGENTS.md` 为 `22,618` 字节（`< 24,000`）；`x-to-chatgpt/manifest.json` 无 `<all_urls>`；真实数据库 `data/x.sqlite`（`12M`）未改；两仓库均停留在功能分支，未操作 `main`。

---

## `[MODE: REVIEW]` V2.0 最终验收复核（15/15）

| # | 验收标准 | 状态 | 实测依据 |
|---|---|---|---|
| 1 | 现有采集、日报、周报、CLI 功能正常 | 通过 | `brief`/`enrich`/`weekly`/`capture-run`/`help` 单元测试与 `npm run help` 全部通过 |
| 2 | 原有 SQLite 历史数据无丢失 | 通过 | 真实库 `data/x.sqlite`（12M）全程未改动；隔离备份库 v5→v7 迁移完整保留 1,286 帖 / 455 话题 / 8 次采集 |
| 3 | 支持自定义兴趣分类及关键词 | 通过 | `config/interests.json` 14 类体系 + 设置中心编辑保存 + `npm run classify` 重算 |
| 4 | 自动识别 GitHub 项目链接 | 通过 | `extractor.ts` 外链提取 + `entity.ts` URL/仓库键标准化 + `topic_projects` 持久化 |
| 5 | 同一事件的不同推文能够正确聚合 | 通过 | `entity-cluster.test.ts` 验证 Muse 3 帖、GordenPPTSkill 2 帖与同仓库跨语言聚合 |
| 6 | 不同版本、不同事件不会错误合并 | 通过 | `topic.ts`/`entity.ts` 分面冲突与版本号守卫，含 `v1.0`/`v2.0`/安全漏洞分离回归测试 |
| 7 | Web 页面支持分类、搜索及话题详情 | 通过 | `web/` React SPA + `api-v2.ts` 今日情报、专区、历史库、搜索、详情与采集记录页已构建并验证 |
| 8 | 支持查看每条推文原文及原始链接 | 通过 | `TopicDetailView` 与 `web-api-v2.test.ts` 验证原文、`tweetUrl` 与标准化外链展示（AI 摘要隔离） |
| 9 | 支持已读、收藏和忽略 | 通过 | `topic_marks.dismissed_at`、`PATCH /api/topics/:id/state` 与 `topic-marks.test.ts` |
| 10 | 支持单条推文发送至 ChatGPT | 通过 | `TopicDetailView` + `extensionBridge.ts` + `X2GPT_DIGEST_SEND_TWEET` 复用既有推文流 |
| 11 | 支持整个话题发送至 ChatGPT | 通过 | `TopicPayload` v1 + `topic_research` 模板 + `SEND_TOPIC_TO_CHATGPT` 后台任务调度 |
| 12 | 避免重复发送和覆盖未发送草稿 | 通过 | `TaskManager` `dedupeKey` 3 秒去重（`task-manager.test.ts`）+ `WindowManager` 草稿保护（E2E 通过） |
| 13 | LLM 不可用时仍能正常浏览情报 | 通过 | `resolveProvider` 安全降级；`web-api-v2` 与 `brief`/`weekly` 无后端路径全测通过 |
| 14 | 保留现有采集限制和安全机制 | 通过 | 200 帖/80 滚动/10 分钟/8 轮停限、零重试、XSS/协议过滤、脱敏响应、`127.0.0.1` 绑定全部保留 |
| 15 | 单元测试、类型检查、构建和端到端测试通过 | 通过 | 主仓 240 单测 + 前后端 `typecheck`/`build`；扩展仓 26 单测 + 3 Playwright E2E 全绿 |
