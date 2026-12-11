# X For You Digest V2.0（X Intel）产品需求文档（PRD-V2）

> 版本：V2.0-draft（Phase 1 设计评审稿）  
> 分支：`feature/personalized-intelligence-v2`  
> 产品定位：**X Intel · 个人 AI 技术情报中心**（Discover · Collect · Classify · Cluster · Analyze）

---

## 1. 背景与升级目标

### 1.1 痛点与定位转变
当前 `x-for-you-digest` 已经能够以只读方式采集 X（Twitter）For You 推荐流、沉淀为本地 SQLite 话题库、生成 Markdown 日报/周报，并提供基础的本地 Web 阅读页。然而在日常深度使用中，仍存在以下痛点：
- **缺乏个性化兴趣过滤与优先级分层**：现有分类仅支持 10 个固定泛类（`AI / LLM`、`软件开发` 等），无法针对个人关注栈（如 OpenAI/Codex/Dots、Google AI/Gemini CLI/Antigravity、Claude Code/Cursor/Muse、AI Agent Skills/MCP、ROS2/SLAM、Mac/iOS 效率工具等）做精细化识别与 S/A/B 权重排序。
- **跨推文项目关联不足**：采集器当前仅记录 `has_image` / `has_video` 布尔标志，未提取推文内的 GitHub 仓库链接与官方资料 URL；同一开源项目不同推文难以靠项目链接高置信聚合，也无法区分「同一项目的版本发布 / 安全事件 / 独立讨论」。
- **阅读与研究尚未形成闭环**：虽然本地已有基础 Web 页面，但缺少多视图专题工作台、AI 摘要与原始推文的明确视觉隔离、「忽略」状态、跨日历史话题库及设置中心；深度研究时仍需要手动复制推文再去 ChatGPT 粘贴提问。

### 1.2 V2.0 核心定位与工作流闭环
本次升级不修改 GitHub 仓库名（仍为 `x-for-you-digest` 与 `x-to-chatgpt`），但将产品定位升级为 **X Intel（个人 AI 技术情报中心）**：

```
Twitter/X (For You 只读采集)
  ↓
x-for-you-digest (自动落库 → 兴趣识别 → 确定性聚类 → 可选轻量 LLM 卡片)
  ↓
X Intel 本地 Web 情报阅读中心 (127.0.0.1:4317，分类浏览 / 筛选 / 收藏 / 详情核查)
  ↓ (用户主动点击「深度分析」)
x-to-chatgpt 浏览器扩展 (结构化单推文 / 多来源 TopicPayload v1 协议)
  ↓
ChatGPT 网页深度研究 (topic_research 综合研究模板，复用已登录会话)
  ↓
Space / 有道云笔记 (个人长期知识库沉淀)
```

---

## 2. 现网代码审计基线（Reality-Check）

在规划 V2.0 之前，已对主仓库 `main`（`@ 9df9592`）与辅助扩展仓库 `hsiaojun/x-to-chatgpt`（`@ v0.1.0`）完成代码审计。**严禁推倒重来，所有 V2.0 能力均在现有基线上增量演进。**

| 能力域 | V1 实际现状（已验证） | V2.0 升级目标 |
|---|---|---|
| 自动采集 | `src/browser/` Playwright 持久 Profile + 只读 DOM 提取 + 硬上限 + 自适应停止（默认 200 帖 / 80 轮 / 10 分钟 / 8 轮低产停 / 24h 时效过滤） | 保留全部限制与安全红线；增强外链（GitHub/官方文档）与媒体 URL 提取 |
| 登录会话 | `npm run login` 手工登录，`session.ts` 仅做 `auth_token` 存在性检查 | 100% 保留 |
| 持久化库 | `data/x.sqlite`（schema v5，14 张表；实库已有 **1,286 条推文、455 个话题、8 次采集**） | 增量迁移至 v6/v7，零丢失保留全部历史数据与既有标记/卡片 |
| 兴趣标签 | 无独立模块，仅 `topic.ts` + `web/view.ts` 硬编码 10 个通用类别 | 新增 `config/interests.json` + 14 类三级标签体系 + 多标签相关性评分 + CLI/Web 重分类 |
| 话题聚类 | `terms.ts` + `topic.ts` + `cluster.ts` 确定性锚点 + 版本冲突保护 | 增强规范化 GitHub/文章 URL 锚点、事件分面隔离与 `projects` 关联 |
| AI 摘要 | `src/llm/` 可插拔后端（Codex CLI / Claude / OpenAI 兼容 HTTP），失败优雅降级 | 保留可插拔机制；按兴趣优先级（S → A → B）择优生成卡片以节省额度 |
| Web 阅读台 | `src/web/` 已存在（`node:http` 监听 `127.0.0.1:4317`），含按日分类、进度条、详情弹窗、已读/收藏、反馈、拆分、划词解释、评论总结、主题追问 | 升级为模块化 REST API + React/Vite/Tailwind 多视图阅读与设置平台（保持 4317 端口与旧接口兼容） |
| ChatGPT 联动 | 仅支持 `chatgpt.com/?q=...` 200 字浅层深链接 | 与 `x-to-chatgpt` 扩展打通单推文 & 整个话题 `TopicPayload` v1 一键发送，并提供离线复制提示词兜底 |
| 日报 / 周报 / CLI | `brief` / `weekly` / `library` / `topic` / `search` / `merge` / `recluster` / `doctor` / `stats` / `llm` | 100% 保留兼容，新增 `classify` 命令 |

---

## 3. 个性化三级兴趣标签体系（可配置）

兴趣体系必须长期可维护，通过 `config/interests.json` 配置并在 Web 设置中心支持可视化增删改，**严禁写死在业务逻辑中**。

### 3.1 优先级定义
- **S（核心关注）**：优先采集展示、默认高亮、优先分配 LLM 卡片生成额度。
- **A（长期关注）**：正常匹配、分类展示与卡片生成。
- **B（扩展关注）**：命中高相关性阈值时在对应专区展示。
- **C（一般内容）**：默认不进入主情报推荐视图（折叠或仅在全库视图可见），但**推文全量保留在本地 SQLite 中，绝不因未命中兴趣而永久丢弃**。

### 3.2 一级分类、核心关键词与优先级矩阵

| 一级分类 ID | 分类名称 | 优先级 | 核心采集关键词 / 二级标签 | 典型 URL / 别名特征 |
|---|---|---|---|---|
| `openai` | OpenAI 生态 | **S** | `ChatGPT`, `GPT`, `Codex`, `Dots`, `Astra`, `Skills`, `MCP`, `Spaces`, `OpenAI` | `openai.com`, `chatgpt.com` |
| `google-ai` | Google AI 生态 | **S** | `Gemini`, `Gemini CLI`, `AI Studio`, `Antigravity`, `Google AI Pro` | `aistudio.google.com`, `ai.google.dev`, `deepmind.google` |
| `ai-coding` | AI 编程工具 | **S** | `Claude Code`, `Cursor`, `OpenClaw`, `Muse`, `AI Coding`, `Agent`, `WorkBuddy`, `Alma`, `herdr` | `cursor.com`, `claude.ai` |
| `github-oss` | GitHub 开源项目 | **S** | `GitHub`, `Open Source`, `开源项目`, `Self-hosted`, `MIT`, `Apache`, `开源` | `github.com` |
| `ai-agent` | AI Agent 能力扩展 | **S** | `Multi-Agent`, `Subagent`, `Agent Skills`, `Memory`, `Workflow`, `Harness`, `Agent Reach`, `MCP` | 多智能体调度 / 记忆治理 / 能力扩展 |
| `llm-inference` | AI 模型与推理 | **A** | `LLM`, `DeepSeek`, `Qwen`, `Claude`, `Token`, `Benchmark`, `Inference`, `Magpie`, `Fallback` | `huggingface.co`, `arxiv.org` |
| `ai-productivity` | AI 效率工具 | **A** | `AI PPT`, `AI 绘图`, `知识管理`, `文档生成`, `自动化办公`, `Diagram Design`, `GordenPPTSkill`, `Lieflat`, `Less AI Tone` | PPT / SVG / 写作优化 |
| `software-dev` | 软件开发技术 | **A** | `Go`, `Python`, `TypeScript`, `Rust`, `Docker`, `Redis`, `后端架构`, `Liquid Glass` | 前端组件 / 后端架构 |
| `infra-network` | 网络与数字基础设施 | **A** | `VPS`, `Cloudflare`, `OpenWrt`, `代理`, `域名`, `免费托管`, `CloudCone` | `cloudflare.com`, `workers.dev` |
| `scraping` | 信息采集技术 | **A** | `Playwright`, `Scrapling`, `爬虫`, `OCR`, `RSS`, `Browser Agent` | 网页抓取 / 浏览器自动化 |
| `mac-ios` | Mac 与 iOS 实用工具 | **A** | `macOS`, `iPhone`, `Homebrew`, `浏览器扩展`, `iPadn`, `侧载`, `IPA`, `App Store`, `TestFlight`, `M1` | Apple 生态工具 |
| `free-deals` | 免费资源与优惠 | **A** | `免费 API`, `免费 Token`, `AI 会员优惠`, `免费 VPS`, `免费域名`, `免费额度` | 促销 / 免费额度 |
| `robotics` | 机器人软件技术 | **A** | `ROS2`, `SLAM`, `机器人导航`, `点云`, `地图`, `传感器标定` | 具身 / 导航 / 点云 |
| `learning` | 学习与生产力 | **B** | `英语学习`, `开源教育工具`, `知识管理`, `学习方法` | 个人学习与知识沉淀 |

### 3.3 多标签命中原则与 `config/interests.json` 结构规范
- **多分类允许**：同一条推文与同一个话题可以同时命中多个分类（如一篇介绍 Codex 开源 Skills 的推文同时归属于 `OpenAI 生态`、`GitHub 开源项目` 与 `AI Agent 能力扩展`），并推导出一个主分类（最高优先级 + 最高得分）与多个辅助分类/专题标签。
- **配置结构**：包含 `version: 1`、`defaultLanguage: "zh-CN"`、`categories[]`（每项含 `id`、`name`、`priority`、`enabled`、`keywords`、`aliases`、`urlPatterns`、`subtags`）。

### 3.4 Phase 2 分类回归样本集（13 条真实近期内容）
以下 13 条样本必须纳入自动化测试，验证分类召回与专题标签准确性：

| # | 内容样本 | 期望所属分类（含主分类） | 期望专题标签 |
|---|---|---|---|
| 1 | Muse 十三个开源扩展 | AI Agent 能力扩展 / AI 编程工具 / GitHub 开源项目 | `Muse`, `Agent Extensions` |
| 2 | Diagram Design | AI 效率工具 / 软件开发技术 | `Diagram Design`, `技术架构绘图` |
| 3 | GordenPPTSkill | GitHub 开源项目 / AI 效率工具 | `AI PPT`, `Skills` |
| 4 | Lieflat Less AI Tone | GitHub 开源项目 / AI 效率工具 | `AI 写作优化` |
| 5 | Magpie | AI 模型与推理 / 软件开发技术 | `模型代理`, `Fallback` |
| 6 | Alma、herdr | AI 编程工具 | `多模型`, `远程控制` |
| 7 | Agent Reach | AI Agent 能力扩展 / 信息采集技术 | `信息采集`, `Agent Reach` |
| 8 | Scrapling | 信息采集技术 / GitHub 开源项目 | `网页抓取`, `Scrapling` |
| 9 | iPadn | Mac 与 iOS 实用工具 | `IPA`, `App Store`, `iPadn` |
| 10 | ChatGPT Dots 独立邮箱 | OpenAI 生态 / AI Agent 能力扩展 | `Dots`, `AI Agent`, `邮件自动化` |
| 11 | Liquid Glass 组件库 | 软件开发技术 | `UI`, `前端组件`, `Liquid Glass` |
| 12 | WorkBuddy | AI 编程工具 / 免费资源与优惠 | `WorkBuddy`, `免费额度` |
| 13 | CloudCone | 网络与数字基础设施 / 免费资源与优惠 | `VPS 优惠`, `CloudCone` |

---

## 4. 四层信息模型与智能聚类需求

### 4.1 四层信息模型（+ 项目归属层）
1. **分类 Category**：兴趣领域（如 `OpenAI 生态`、`GitHub 开源项目`）。
2. **标签 Tag**：细粒度主题/技术词（如 `Codex`、`Skills`、`MCP`、`SVG`）。
3. **话题 Topic**：围绕同一事件或具体项目动态的多条推文聚合体（如 `Muse 十三个开源扩展生态`、`GordenPPTSkill 原生中文 PPT 生成`），是知识沉淀与阅读的核心单元。
4. **推文 Post**：具体作者发布的原始观测记录。
5. **项目 Project（V2 新增关联）**：同一开源仓库或产品实体（如 `github.com/example/muse`），用于将同一项目的「首次发布」、「重大版本升级」、「安全漏洞」既保持各自独立 Topic，又可相互跳转关联。

### 4.2 聚类策略与可信度优先级

| 匹配依据 | 可信度 | 处理策略 |
|---|---|---|
| 相同 `tweet_id` | 确定 | 直接幂等去重，累加观察次数 |
| 相同规范化 GitHub 仓库 URL | **强匹配** | 优先识别同一项目；若事件分面与版本无冲突则归并，若有版本/重大安全漏洞冲突则新建独立话题并挂到同一 `projects` 记录 |
| 相同规范化官方文章 URL | **强匹配** | 识别同一事件，直接归并 |
| 相同项目名称 + 版本号 | **高** | 归并；版本号冲突时坚决拆分为独立话题 |
| 相同专有名词与具体功能锚点 | **中高** | 沿用并优化现有 `topic.ts` 实体锚点 + IDF 匹配 |
| 正文词面 / 语义相似度 | **辅助** | 仅作为加分项，不能单独促成弱相关合并 |
| **仅有相同泛分类标签**（如都含 `ChatGPT` / `AI`） | **禁止合并** | 绝不作为聚类合并依据，避免大杂烩话题 |

### 4.3 聚类基准验收用例
- **用例 A（Muse 扩展生态，3 帖聚合）**：
  - 推文 A：「Muse 发布十三个开源能力扩展。」
  - 推文 B：「Muse 的 memory-curator 扩展可以管理 Agent 长期记忆。」
  - 推文 C：「体验 Muse 新推出的 X Post Reader 扩展。」
  - **预期**：聚合成「Muse 开源扩展生态」相关话题，关联 A/B/C 三条推文并保留子扩展信息，归属 `AI Agent 能力扩展` / `GitHub 开源项目` 等分类。
- **用例 B（GordenPPTSkill，2 帖聚合）**：
  - 推文 D：「GordenPPTSkill 开源中文 PPT 模板。」
  - 推文 E：「实测 GordenPPTSkill 生成原生可编辑 PPT。」
  - **预期**：聚合成 1 个独立话题，汇总开源介绍与实际体验。
- **用例 C（同项目多事件隔离）**：
  - 同一 `github.com/org/tool` 仓库的「v1.0 首次开源」与「v2.0 重大架构重构」或「CVE 安全漏洞预警」，分别保留独立 Topic，并通过 `topic_projects` 关联同一 Project。

---

## 5. 采集范围与阶段边界

- **V2.0（Phase 1–6）自动采集来源**：仅保留 **For You 推荐流（P0）**，沿用现有默认上限（目标 200 唯一帖、最大 80 轮滚动、10 分钟、8 轮低产自适应停止、`maxPostAgeHours = 24`）及 `tweet-replies` 按需单推文评论只读读取。
- **延后至 V2.0 之后（P1/P2）**：指定关键词搜索结果、指定技术博主、官方产品账号、指定 X List、用户主动添加推文 URL。上述来源涉及额外访问模式与速率控制评估，不纳入 V2.0 首期实施。

---

## 6. X Intel 本地 Web 情报阅读平台规划

默认启动命令：`npm run web`，默认监听 `http://127.0.0.1:4317`（仅本机回环访问，支持 `--port` 与 `--no-open`）。

### 6.1 核心视图与页面规划

| 视图 / 模块 | 核心功能 |
|---|---|
| **今日情报** | 今日采集统计（今日推文 / 匹配兴趣数 / 聚合话题数 / S-A-B 分布）、按优先级排序、支持「只看未读」「隐藏已忽略」「生成汇总」「开始采集（实时进度条）」 |
| **OpenAI 专区** | 筛选 `openai` 分类话题与相关标签（ChatGPT / Codex / Dots / Astra 等） |
| **Google AI 专区** | 筛选 `google-ai` 分类话题（Gemini / Gemini CLI / AI Studio / Antigravity 等） |
| **GitHub 开源专区** | 筛选 `github-oss` 分类与含 GitHub 仓库关联的项目话题，展示项目卡片与同项目历史话题 |
| **AI Agent 专区** | 筛选 `ai-agent` / `ai-coding` 话题（Skills / MCP / Agent / Workflow / Harness） |
| **实用工具专区** | 筛选 `mac-ios` / `ai-productivity` / `infra-network` / `scraping` 等实用工具话题 |
| **历史话题库** | 跨日期检索与分页浏览全部历史话题（支持按分类、状态 `active`/`quiet`/`dormant`、时间范围过滤） |
| **我的收藏** | 集中展示用户标记为收藏的待研究/已沉淀话题 |
| **采集记录** | 展示历史 `capture_runs`（时间、状态、`stop_reason`、唯一帖数、全局新增帖数、耗时） |
| **设置中心** | 在线增删改 `config/interests.json`（分类开关、优先级、关键词、别名、URL 规则）并支持触发重分类；**只读脱敏展示**当前 LLM 后端可用性状态（绝不显示或编辑 API Key 明文） |

### 6.2 独立话题详情页规范
每个话题拥有独立详情视图，必须包含且**严格区分信息来源**：
1. **话题头部与实体区**：中文标题、所属分类与兴趣标签、关联项目（Project）、涉及版本/实体、推文数/作者数/累计推荐次数、首次发现时间 & 最近更新时间。
2. **AI 摘要卡片区（明确标注「AI 归纳 · 模型名称 · 可信度」，与原始推文区视觉隔离）**：
   - 是什么（`whatItIs`）
   - 为什么值得关注（`whyItMatters`）
   - 关键事实（`keyFacts`）
   - 存在争议或待核实事项（`openQuestions`）
   - *硬性要求：未生成卡片或 LLM 不可用时清晰提示「暂无 AI 摘要」，绝不影响原始链接与正文浏览。*
3. **外部资料与项目链接区**：去重后的 GitHub 仓库链接、官方博客/文档链接、外搜深链接。
4. **原始推文区（明确标注「原始采集推文 · 不可信网络内容」）**：
   - 所有相关推文正文、作者 `@handle`、发布时间、原始 X 链接、该帖提取的外链、评论区总结按钮（按需触发 `analyzeTweetComments`）以及「单条推文发送至 ChatGPT」按钮。
5. **操作与研究区**：已读 / 收藏 / 忽略、勾选拆分话题（`splitTopic`）、聚类质量反馈（`good`/`mixed`）、划词解释、主题追问、以及 **「整个话题发送至 ChatGPT 深度研究」** / **「复制分析提示词（兜底）」**。

---

## 7. 与 `x-to-chatgpt` 联动产品需求

- **双模式支持**：
  1. **单推文深度分析**：发送选中推文（正文、作者、原始链接、外链）至 ChatGPT。
  2. **整个话题深度分析**：将同一话题的多条推文、摘要、标签及参考链接打包为 `TopicPayload`（`schemaVersion: 1`），使用新增的 `topic_research` 综合研究模板一次性发起研究。
- **用户控制与状态反馈**：必须由用户主动点击触发；前端实时反馈扩展任务状态（发送中 / 已填充 / 已提交 / 需登录 ChatGPT / 未覆盖草稿新开标签 / 失败原因）。
- **无扩展或故障兜底**：未安装扩展或扩展异常时，按钮自动提供「一键复制完整研究提示词 + 打开 ChatGPT」，确保核心研究流程零阻塞。

---

## 8. V2.0 验收标准（15 项）与阶段映射

| # | 验收标准 | 归属阶段 | 验证方式 |
|---|---|---|---|
| 1 | 现有采集、日报、周报、CLI 功能正常 | Phase 2–6 全程 | `npm test` + `npm run brief/stats/doctor` |
| 2 | 原有 SQLite 历史数据（1,286 帖 / 455 话题）无丢失 | Phase 2 / 3 | 迁移前后行数 & `PRAGMA integrity_check` 对比测试 |
| 3 | 支持自定义兴趣分类、关键词、别名及优先级 | Phase 2 / 4 | `config/interests.json` + 13 样本单测 + 设置中心 |
| 4 | 自动识别 GitHub 项目链接与外部资料链接 | Phase 3 | `extractor.ts` + `entity.ts` 单测与库表验证 |
| 5 | 同一事件的不同推文能够正确聚合 | Phase 3 | Muse / GordenPPTSkill 固定语料回归测试 |
| 6 | 不同版本、不同重大事件不会错误合并（泛标签不合并） | Phase 3 | 版本冲突 & 分面隔离 & 泛标签防误合并测试 |
| 7 | Web 页面支持分类专区、全局搜索、历史库及话题详情 | Phase 4 | Web API 单测 + 浏览器交互验证 |
| 8 | 支持查看每条推文原文、作者及原始链接（与 AI 摘要隔离） | Phase 4 | 话题详情页 DOM 与 API 结构验证 |
| 9 | 支持已读、收藏和忽略（`dismissed`） | Phase 4 | `topic_marks` 持久化与状态筛选测试 |
| 10 | 支持单条推文发送至 ChatGPT | Phase 5 | `X2GPT_DIGEST_SEND_TWEET` 协议与 E2E 测试 |
| 11 | 支持整个话题发送至 ChatGPT | Phase 5 | `TopicPayload` v1 + `topic_research` + E2E 测试 |
| 12 | 避免重复发送和覆盖 ChatGPT 未发送草稿 | Phase 5 | `TaskManager` `dedupeKey` + `WindowManager` `protect_draft` 测试 |
| 13 | LLM 不可用时仍能正常浏览情报与使用阅读平台 | Phase 2–6 | 无 LLM 后端下运行采集/分类/聚类/Web 浏览测试 |
| 14 | 保留现有采集限制和安全机制（零越权/零反检测/零泄露） | 全程 | 安全审计清单逐项验证 |
| 15 | 单元测试、类型检查、构建和端到端测试通过 | 全程 | `npm run typecheck` / `npm run build` / `npm test` / 扩展 `pnpm verify` & `pnpm test:e2e` |
