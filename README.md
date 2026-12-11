# X For You Digest

本地只读 CLI 工具：用项目专属的 Chromium Profile 打开你已登录的 X 首页，有限量读取 **For You** 推荐流，把看到的帖子写进 SQLite，再把帖子归并成**话题库**，产出三层结果：

| 产出 | 回答的问题 | 生成方式 | 需要 LLM |
|---|---|---|---|
| **简报** | 今天沉淀了什么？ | 确定性渲染（代码排版），每天必有一份 | 否 |
| **话题卡片** | 这件事是什么？ | LLM 归纳：是什么 / 为什么值得看 / 关键事实 / 待确认 / 分类 / 可信度 | 是（任意后端） |
| **综述** | 这段时间真正值得知道的是什么？ | 区间 LLM 归纳 | 是（任意后端） |

产物落盘位置：简报 → `reports/YYYY/MM/YYYY-MM-DD.md`；话题卡片 → SQLite 的 `topics` 表（用 `npm run topic` 查看）；综述 → `reports/reviews/<from>_<to>.md`。三层是递进的：简报保证最低限度的可读产出，卡片是长期沉淀的核心资产，综述负责跨天去重后的叙事。

- **只读**：不点赞、不转发、不回复、不收藏、不关注、不私信。
- **手工登录**：账号、密码、2FA 只由你本人在专用浏览器里输入，工具不保存、不导出任何凭据。
- **有限采集**：帖子数量、滚动次数、运行时长、连续无新帖都有上限，达到即停。
- **本地优先**：SQLite 是事实来源；简报、检索、话题浏览都只读本地数据库，不会为了生成内容再访问 X。
- **不绑定 LLM 后端**：Codex 只是默认预设之一，也可以用 Claude Code、任意本地 CLI、DeepSeek / OpenAI 兼容 HTTP、Ollama、LM Studio。详见 [LLM 后端](#llm-后端)。
- **降级可用**：没有可用后端时简报照常生成，卡片留空并记录原因，综述把输入 JSON 留在 `tmp/` 并提示你运行 `npm run llm`。
- **不访问未文档化 API**：采集只读渲染后的 DOM，不做反检测。
- **帖子文本不可信**：其中的指令一律不执行，提示词明确隔离；CLI 后端用只读沙箱，HTTP 后端只发单次补全、不挂工具。

## 为什么以「话题」为沉淀单位

同一条消息在 For You 里一天被推几十次是常态：原帖、转述、翻译、评论、截图，表述各不相同。如果按帖子记流水账，你沉淀下来的是 200 条重复内容；按话题记，你沉淀下来的是十来个知识点，每个都带着「被推了多少次」这个强度信号。

- **帖子**是观察记录：某次采集看到了什么。
- **话题**是知识点：这件事是什么、为什么值得看、有哪些事实、还有什么没确定。

聚类完全在本地、确定性地完成（关键词锚点 + 跨帖 IDF），不联网、不调 LLM；LLM 只负责把已经归并好的素材写成中文。

## 快速开始

```bash
cd /path/to/x-for-you-digest
npm install
npx playwright install chromium
npm run doctor          # 环境检查；首次会初始化 data/ 和 SQLite schema

npm run login           # 首次：手工登录 X（普通浏览器窗口）
npm run daily           # 采集 → 归并话题 → 归纳卡片 → 生成当天简报
```

日常再看结果：

```bash
npm run library                                  # 话题库列表
npm run topic -- 12                              # 某个话题的卡片、时间线与相关帖子
open "reports/$(date +%Y/%m)/$(date +%Y-%m-%d).md"   # 今天的简报
npm run stats                                    # 帖子 / run / 话题库累计统计
```

前 2–3 天 `daily` 可能还归纳不出卡片：默认只归纳帖子数 ≥ 2 的话题，而早期话题常常只有一条来源。想看单帖话题的卡片就先跑 `npm run enrich -- --min-posts 1`。

### 环境要求

- macOS（主要目标；Linux/Windows 未验证）
- Node.js **20 或更新版本**（`package.json` 的 `engines` 已声明）
- 网络可访问 `x.com`。工具**不配置代理**，沿用系统代理 / VPN
- 首次需要下载 Playwright Chromium（约 180 MB）
- LLM 后端：**可选，且任选其一**。只在生成话题卡片和综述时需要；可以是本地 CLI agent（如 Codex CLI、Claude Code），也可以是 OpenAI 兼容的 HTTP 服务（DeepSeek / OpenAI / Ollama / LM Studio 等）。不配也能采集和出简报。

说明：

- Playwright 版本已锁定为 **1.63.0**（Chromium 1243）。升级 Playwright 后必须重新运行 `npx playwright install chromium`，否则会报 `Executable doesn't exist`。
- `npm run doctor` 会检查 Node、Playwright/Chromium、`data/` 可写性、SQLite schema、LLM 后端、专用 Profile 和登录状态；不会打开 X，但会创建 `data/` 并初始化数据库。Node、Playwright、目录、SQLite 这几项硬性检查失败时退出码为 1；LLM 后端、Chromium 文件、Profile、登录状态只给「注意」提示，不改变退出码。
- 桌面无图形环境时可在 `config/default.json` 把 `headless` 设为 `true`；此时还需要无头浏览器组件：`npx playwright install chromium-headless-shell`。

### 第一次登录

```bash
npm run login
```

1. 以**普通浏览器方式**启动专用 Chromium（profile 在 `data/browser-profile/`，与日常 Chrome 隔离）；不启用 Playwright 自动化控制，不会出现自动化标记。
2. 你在窗口里手工登录 X，完成可能出现的 2FA / 验证码 / 引导页。
3. 登录完成后回到终端按 **Enter**，或直接按 **Cmd+Q** 退出浏览器。
4. 命令关闭浏览器，并检查专用 Profile 中是否保存了 X 登录 Cookie。

成功时输出：

```
已检测到 X 登录 Cookie（auth_token），登录状态已保存到专用 Profile。
接下来可以运行：npm run capture
```

失败时输出「未检测到 X 登录 Cookie」并以退出码 1 结束，常见原因：登录没有走完（停在验证码 / 2FA / 引导页）、浏览器被强制退出、X 因账号、IP 或风控要求额外验证。重新运行 `npm run login` 即可；工具不会自动登录、不会重试、不会绕过验证。登录和采集共用本地 Profile 锁，不能并发运行。

## 日常用法

建议的节奏：每天 `npm run daily`；每周 `npm run review`；想到什么就 `npm run search`。所有命令都在项目根目录执行。

### 0. 网页版（最推荐）

不想记命令？用网页版：一条命令启动本地网页，之后点按钮就能完成“采集 → 归类 → 深入查看 → 汇总”。

```bash
npm run web                  # 启动后自动在浏览器打开 http://127.0.0.1:4317
npm run web -- --port 4400   # 指定端口（默认 4317，被占用会自动往后找）
npm run web -- --no-open     # 不自动打开浏览器，手动访问终端里打印的地址
```

网页上的这些动作，正好对应“代替自己刷推特”的流程：

1. **开始采集**：点一下，弹出专用浏览器读取 For You（需先 `npm run login` 登录）；完成后页面自动刷新归类。
2. **按类浏览**：结果按「AI / LLM、软件开发、科技、航天、财经 / 商业、科学、时事、娱乐、生活、其他」分类列成卡片；单帖、未归纳的零散内容折叠在底部，不占主视角。
3. **深入查看**：点任意话题的「查看原文与详情」，看到归纳卡片（是什么 / 为什么值得看 / 关键事实）和**每一条相关帖子的原始链接**。
4. **评论总结（按需）**：在详情里点某条帖子旁的「💬 分析评论」，程序会**只读地**打开这条推文的详情页、读取有限条回复（默认最多 50 条、最多滚动 3 次），交给已配置的 LLM 后端归纳成「主要观点 / 争议点 / 值得一读」，并按 `tweet_id` 缓存，重复点击不再抓取。没有可用后端时只展示原始回复。遇到登录/验证/限流会立即停止并提示，绝不自动重试或绕过。
5. **生成汇总**：点「生成汇总」，得到当天“刷到多少条、归为几类、最值得关注什么”的一段确定性总结。
6. **划词解释（按需）**：在卡片或帖子正文里**选中一个不认识的词/一句话**，浮出小工具条，点「解释」→ 侧边弹出通俗解释（是什么 / 为什么重要 / 一句话类比），按词条缓存，同一个词第二次秒回；也可一键复制，或跳去 ChatGPT / 谷歌 / Perplexity 继续查。
7. **拆分与反馈**：话题卡片上点「👍 归得对 / 👎 太杂了」记录反馈；在详情里勾选混进来的帖子 →「拆分所选为新话题」，把生活类内容从大话题里剥出去。
8. **主题追问（按需）**：详情底部输入框问「这帮人在吵什么？对我有什么用？」，程序用该话题下的帖子作上下文即时作答。
9. **采集进度 + 自适应停止**：开始采集后顶部显示进度条（已采多少帖 / 滚动几轮 / 用时）；连续几轮没有新帖就自动收手，不再死磕 `maxScrolls`。
10. **已读 / 收藏 + 只看未读**：话题卡片可标「已读」或「★ 收藏」（存本地 `topic_marks` 表）；顶部「只看未读」一键隐藏已读项，第二天回访不重复打扰。

说明：网页版只是把现有 CLI 能力包了一层**本机 HTTP 服务**（只监听 `127.0.0.1`，无鉴权、不对外），不改变任何安全边界——采集仍然只读、不自动登录、不绕过验证。「分析评论」同样遵守这些边界：只读详情页与回复区，不点赞/回复/转发/关注，不调用任何未公开接口；它访问实时 X，因此只在用户主动点击时执行，结果缓存在本地 `tweet_summaries` 表；归纳用的提示词在 `prompts/tweet-comments.md`。

### 1. 采集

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
- **采集过程中就完成话题归并**：每轮读到的帖子立刻写库并归入话题。因此 `Ctrl+C` 中断时，已经看到的帖子也已经沉淀，不会白看。
- **按发布时间过滤陈帖**（`maxPostAgeHours`，默认 24 小时）：For You 不是严格按时间排序的，滚得深了会回溯到几天前的帖子。本项判据是帖子的 `published_at`（X 自己渲染的发布时间），不是“我看到它的时刻”——后者永远等于采集时刻，过滤不了任何东西。被跳过的帖子不写库、不归并，只在日志里计数。
- 采集中按 `Ctrl+C` 会关闭浏览器、释放 Profile 锁，并把本次 run 标记为 `interrupted`。
- 命令最后输出一段 JSON 结果，采集失败（`failed`）时退出码为 1：

```json
{
  "runId": 41,
  "status": "completed",
  "stopReason": "stale_feed",
  "uniquePosts": 96,
  "globallyNewPosts": 12,
  "scrollCount": 23,
  "topics": { "assigned": 96, "newTopics": 4, "updatedTopics": 9, "discovered": 3, "resurfaced": 1, "surging": 2, "topicIds": [31, 32, 40] }
}
```

#### stop reason 与 run 状态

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

### 2. 简报（确定性，每天必有一份）

```bash
npm run brief
npm run brief -- --date 2026-10-19
```

| 参数 | 含义 | 默认 |
|---|---|---|
| `--date <YYYY-MM-DD>` | 报告日期，按本地时区分桶 | 今天 |

- **只读 SQLite，不访问 X，不需要 LLM。** 排版由代码完成，因此每天都有可读产出，不依赖是否有可用后端。
- 同一天内多个有效 run 按 Post ID 去重后统计；`failed` / `interrupted` 但已有帖子的 run 也计入。
- 写入 `reports/YYYY/MM/YYYY-MM-DD.md`，并登记到 SQLite 的 `reports` 表。
- 报告结构：今日概况（表格）→ 今天新发现 → 反复被推荐 → 重新活跃 → 其它仍在更新 → 重复信号 → 过去 7 天 → 采集异常。
- 有卡片的话题展开「是什么 / 为什么值得看 / 关键事实 / 待确认」并附代表性帖子；没有卡片的话题只给一句提示，让你去跑 `npm run enrich`。
- 当天没有有效采集数据时仍会写出简报，内容为「今天还没有有效采集数据」。

### 3. 归纳：把话题变成卡片

```bash
npm run enrich
npm run enrich -- --limit 10
npm run enrich -- --topic 12 --force
npm run enrich -- --topic 12 --topic 13
npm run enrich -- --min-posts 1 --stale-hours 6
npm run enrich -- --dry-run
```

| 参数 | 含义 | 默认 |
|---|---|---|
| `--topic <id>` | 只归纳指定话题 id，可重复 | 自动挑选 |
| `--limit <数量>` | 本次最多归纳多少个话题 | 20 |
| `--min-posts <数量>` | 少于该帖子数的话题不归纳 | 2 |
| `--stale-hours <小时>` | 卡片超过多少小时且话题有新帖时重新归纳 | 24 |
| `--force` | 忽略已有卡片，强制重新归纳 | 否 |
| `--dry-run` | 只把提示词写到 `tmp/`，不调用任何模型 | 否 |

- `--topic` 只限定范围，不解除其他条件：帖子数不足 `--min-posts`、或卡片仍新鲜时，仍会跳过；要强制重写用 `--force`。给了 `--topic` 时 `--limit` 不生效（有几个就处理几个）。
- 卡片字段：**是什么**（whatItIs）、**为什么值得看**（whyItMatters）、**关键事实**（keyFacts）、**待确认**（openQuestions）、**分类**（category）、**可信度**（confidence: low/medium/high）。
- 提示词在 `prompts/topic-card.md`；输入是同一话题下的多条代表性帖子（默认最多 8 条），让模型看到同一件事的不同说法，互相矛盾时降低可信度。
- 每条输出形如 `[updated] #12 GPT-5.2 发布`；结尾汇总「更新 X，跳过 Y，失败 Z」，并输出 `后端：<name>（<model>）`，明确这次是谁写的卡片。实际模型名记录在 `topics.card_model`。
- **没有可用后端时**：卡片留空，`topics.card_error` 记录原因（`card_model` 记为 `none`），话题本身仍可用（标题来自关键词锚点），简报照常生成。`--dry-run` 会把提示词写到 `tmp/topic-cards-<UTC 日期>/<slug>.txt`，不需要后端可用（这些话题在结尾汇总里计入「跳过」）。

### 4. 综述（区间归纳）

```bash
npm run review
npm run review -- --days 14
npm run review -- --days 7 --to 2026-10-19
```

| 参数 | 含义 | 默认 |
|---|---|---|
| `--days <数量>` | 回溯天数（含结束日） | 7 |
| `--to <YYYY-MM-DD>` | 窗口结束日期，按本地时区 | 今天 |

- 输入是整个窗口内**按话题去重后**的卡片与统计，而不是逐条帖子；同一话题在 7 天里被推 200 次也只算一个话题，`windowObservations` 表示强度。
- 输入 JSON 始终先写入 `tmp/review-<from>_<to>.json`，再交给 LLM 后端；报告写入 `reports/reviews/<from>_<to>.md`，并登记到 `reports` 表。成功时输出里会带 `由 <provider>/<model> 生成`。
- 窗口内没有话题时输出「该窗口内没有话题数据，先运行 npm run capture。」；没有可用后端时输出「运行 npm run llm 查看如何配置」（退出码 0），后端调用失败时退出码 1，两种情况输入 JSON 都会保留，修好后可用 `npm run review -- --to <date>` 原样重跑。
- 综述格式（概览、真正值得知道的、高频被推荐、新发现与重新活跃、值得回看、样本局限、一句话总结）定义在 `prompts/weekly-digest.md`。

### 5. 浏览与本地检索

```bash
npm run library
npm run library -- --status active --days 3 --limit 20
npm run topic -- 12
npm run topic -- gpt-5
npm run search -- "gpt-5"
npm run search -- 多模态 --limit 50
```

**话题库 `library`**

| 参数 | 含义 | 默认 |
|---|---|---|
| `--status <状态>` | `active` / `quiet` / `dormant` | 全部 |
| `--days <数量>` | 只看最近 N 天出现过的话题 | 不限 |
| `--limit <数量>` | 最多显示多少个 | 30 |

输出列：ID、状态、帖子数、累计被推荐次数、首次发现日期、最近出现日期、标题（标题前有 `✓` 表示已有卡片）。按最近出现时间倒序。

**话题详情 `topic <idOrSlug>`**：纯数字按 id 查，否则按 slug 查。输出完整卡片、分类与可信度、首次/最近出现、累计被推荐次数、帖子数、作者数、主要作者，以及最多 10 条相关帖子（含链接）。可直接重定向成文件保存：

```bash
npm run topic -- 12 > tmp/topic-12.md
```

**检索 `search <query>`**：在本地话题库的历史帖子里按关键词检索，走 SQLite 倒排表（`post_terms`），按跨帖 IDF 加权排序，**不访问 X**。

| 参数 | 含义 | 默认 |
|---|---|---|
| `--limit <数量>` | 最多返回多少条帖子 | 20 |

- 索引里存的是关键词：英文词、型号/版本词、`#标签`、数量单位，以及中文的**完整切片**（≤4 字的整段中文串）和二元/三元字组。因此中文查询用 2–4 个字的短词（如 `多模态`、`推理`）命中率最高，整句长中文会被当成一个词，几乎匹配不到；中英混排的查询会自动拆成多个词，按命中程度排序。
- 每个词按跨帖 IDF 加权（越罕见的词权重越高），再按 `(1 + log(tf))` 放大词频。
- 每条结果输出作者、首次看到日期、正文摘要（140 字）和原帖链接。
- 升级前采集的帖子还没有关键词倒排；跑一次 `npm run recluster -- --rebuild-terms` 会把全部历史帖子的关键词重建出来（注意它会重建话题，卡片需要重新 enrich）。

### 6. 维护：合并话题与重新聚类

确定性聚类只认词面：同一件事的中英文表述（`Starship` 与 `星舰`）无法自动合并。手动合并一次即可让后续两种说法都挂到同一个话题上——合并会把源话题的锚点并入目标话题，等于从一次纠正里学习。

```bash
npm run merge -- 12 31 47          # 把话题 31、47 并入 12
npm run merge -- gpt-5 gpt5        # 参数可以是 id，也可以是 slug
```

- `merge` 把源话题的全部帖子（归属标记为 `manual`）与锚点迁到目标话题，删除源话题，然后重算标题与统计，并输出迁移了多少条帖子。
- 合并会保留源话题的锚点：以后两种写法都能挂到目标话题上。所以跨语言拆开的话题，手动合并一次就够，不需要反复维护。
- 合并结果**不会被后续采集撤销**，但 `recluster` 会清掉它（重新聚类只看词面）。

重新聚类：

```bash
npm run recluster
npm run recluster -- --rebuild-terms
```

- `recluster`：清空 `topics` / `topic_anchors` / `post_topics` / `topic_events`，用**全部历史帖子**重新归并；帖子、采集 run、每次观察次数（`run_posts`）全部保留。
- `--rebuild-terms` 同时清空并重建关键词倒排 `post_terms`（升级旧数据库、调整停用词后需要）。
- **卡片会被清空**（卡片存在 `topics.card_json` 上），重新聚类后需要再跑 `npm run enrich`。聚类阈值或停用词改动后，用它验证效果。
- 话题 id 与 slug 会重新生成，旧 id 不再指向同一话题。
- 重建被当作**维护操作**而不是一次采集：不写 `capture_runs`、不写生命周期事件，并把话题的发现日期回填成它最早一条帖子的首次观察时间。所以历史话题不会集体变成「今天新发现」，简报的统计也不会被污染。代价是重建后「新发现 / 重新活跃 / 正在发酵」这些当日信号会暂时缺失，下一次正常采集会重新建立。

### 7. 一键：daily

```bash
npm run daily
npm run daily -- --target 100
npm run daily -- --target 100 --date 2026-10-19
```

顺序固定为：**采集（含话题归并）→ 归纳当日触及话题的卡片 → 渲染当天简报**。

| 参数 | 含义 | 默认 |
|---|---|---|
| `--target <数量>` | 本次采集的唯一帖子目标 | 200 |
| `--max-scrolls <次数>` | 最大滚动次数 | 80 |
| `--max-duration <分钟>` | 最大采集时长 | 10 |
| `--date <YYYY-MM-DD>` | 简报日期 | 今天 |

- 简报在归纳之后生成，否则当天新话题的卡片还是空的；但归纳失败不影响简报。
- `daily` 内部的归纳使用默认阈值（`--min-posts 2`、跳过仍新鲜的卡片），只对**本次采集触及**的话题生效。单条帖子的话题不会在 `daily` 里出卡片，需要单独跑 `npm run enrich -- --topic <id> --min-posts 1`。
- 本次采集到 0 条帖子时不写简报（`brief` 仍可手动运行，生成「今天还没有有效采集数据」的空简报）。
- 采集失败时退出码为 1，但已经采集到的部分照常沉淀并生成简报。

### 8. 健康检查与统计

```bash
npm run doctor
npm run stats
npm run llm
```

- `doctor` 逐项检查 Node、Playwright、Chromium 文件、`data/` 可写性、SQLite schema、**LLM 后端**、专用 Profile 和 X 登录状态（只读本地 Cookie，不访问 X）。「LLM 后端」一行会列出每个启用的 CLI harness 的命令是否可执行、HTTP 后端是否已设置 key。硬性项失败退出码为 1；LLM 后端不可用只给「注意」，不影响采集与简报。
- `stats` 显示累计 Post 数、capture run 数、话题库规模（含活跃话题数）、最近 7 次采集、高频作者和各 stop reason 次数。
- `llm` 显示完整后端配置和探测结论，**不产生任何模型调用、不花钱**：provider 设置、默认模型与超时、每个 CLI harness 的启用状态与 argv、HTTP 后端的 baseUrl / 模型 / key 环境变量是否已设置，最后给出「将使用哪个后端」的结论。
  - 如果 `package.json` 里还没有 `llm` / `prellm` 脚本，等价写法是 `node dist/cli.js llm`（先 `npm run build`）。

## LLM 后端

项目**不绑定任何 agent harness**。卡片与综述的归纳走同一套 `LlmProvider` 接口，后端可替换；采集、聚类、简报完全不依赖它。两种形态，任选其一，也可以都配（`auto` 会按顺序挑第一个可用的）。

### 形态一：CLI harness（本地命令）

任何「**stdin 进提示词、stdout 出结果**」的本地命令都能接。

- `args` 是 argv 模板，不做 shell 展开。
- 模板里含 `{prompt}` 时，提示词作为**参数**传入；不含时走 **stdin**。
- 可用性用 `<command> --version` 探测，退出码 0 视为可用（最多等 10 秒）。
- 退出码非 0、没有输出、或超时，都按失败处理并记录原因，不会自动重试。

`llm.cliHarnesses` 是数组，可以配多个，按顺序探测。三个示例：

```json
{
  "llm": {
    "provider": "auto",
    "cliHarnesses": [
      {
        "name": "codex",
        "enabled": true,
        "command": "codex",
        "args": ["exec", "--sandbox", "read-only", "--skip-git-repo-check", "-"]
      },
      {
        "name": "claude",
        "enabled": false,
        "command": "claude",
        "args": ["-p"],
        "model": "claude-sonnet"
      },
      {
        "name": "my-agent",
        "enabled": false,
        "command": "/usr/local/bin/my-agent-summarize",
        "args": ["--format", "markdown"],
        "env": { "MY_AGENT_MODE": "batch" },
        "timeoutMs": 120000
      }
    ]
  }
}
```

说明：

- 只读/无副作用开关（`--sandbox read-only`、`--no-tools`、`--permission-mode plan` 之类）由你负责写进 `args`：本工具只负责把提示词喂进去，无法约束第三方 CLI 的实际能力。**接 CLI agent 时请务必带上只读开关**，参考 `claude -p --permission-mode plan`（具体参数以该 CLI 的 `--help` 为准）。
- `model`、`env`、`timeoutMs` 可选。`model` 只用于**记录**（写进 `topics.card_model`，并在 `enrich` 输出里显示），不会自动拼进 argv——各家参数不一致，写进 `args` 更可靠。
- 命令不存在时显示「未找到命令 <command>」；失败时 stderr 会被脱敏并截断，不会把整段日志糊到终端。
- `{prompt}` 会把整段提示词（含帖子原文，可能几千字）塞进 argv，注意系统的 argv 长度限制；长提示词建议走 stdin。

### 形态二：OpenAI 兼容 HTTP

只要服务实现 `POST {baseUrl}/chat/completions`，就能用：DeepSeek、OpenAI、Ollama、LM Studio、各类网关。

```json
{
  "llm": {
    "provider": "auto",
    "http": {
      "name": "deepseek",
      "enabled": true,
      "baseUrl": "https://api.deepseek.com/v1",
      "model": "deepseek-chat",
      "apiKeyEnv": "DEEPSEEK_API_KEY",
      "temperature": 0.2,
      "maxTokens": 2000
    }
  }
}
```

用前先导出 key（只放在环境变量里，**不要写进配置**）：

```bash
export DEEPSEEK_API_KEY=sk-...
npm run enrich
```

| 服务 | baseUrl | model 示例 | apiKeyEnv |
|---|---|---|---|
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` / `deepseek-reasoner` | `DEEPSEEK_API_KEY` |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` 等 | `OPENAI_API_KEY` |
| Ollama | `http://localhost:11434/v1` | `qwen3`、`llama3` 等 | 省略（本地无需鉴权） |
| LM Studio | `http://localhost:1234/v1` | 已加载的模型名 | 省略（本地无需鉴权） |

- **API key 只从环境变量读取**：配置里写的是**变量名**（`apiKeyEnv`），永远不写值。key 不会进数据库、日志、报告或错误信息。
- `apiKeyEnv` 省略或留空表示不需要鉴权（本地模型的常见情况），此时可用性直接为真。
- 只发**一次** `chat/completions`，`stream: false`，`messages` 只有一条 user 消息——不传历史、不挂工具、没有函数调用，模型无法产生副作用。
- `temperature` 默认 `0.2`，`maxTokens` 默认 `2000`；`timeoutMs` 缺省时取 `llm.timeoutMs`。
- 超时或 HTTP 错误会给出简短中文原因（如 `HTTP 401`），响应体脱敏后写入日志。

### 选择顺序与降级

`llm.provider` 为 `"auto"`（默认）时，按顺序探测：先所有启用的 CLI harness，再 HTTP 后端，谁先可用用谁。也可以显式写某个 `name`（例如 `"provider": "deepseek"`），此时只试它一个，不可用就降级。

```bash
npm run llm     # 看配置与结论，不发请求
```

没有可用后端或调用失败时：

| 场景 | 行为 |
|---|---|
| `enrich` / `daily` 的卡片 | 卡片留空，`topics.card_error` 写入原因（无后端时 `card_model` 记为 `none`）；话题本身仍可用，简报照常渲染 |
| `review` 无可用后端 | 输入 JSON 照常写入 `tmp/review-<from>_<to>.json`，提示「运行 npm run llm 查看如何配置」，**退出码为 0** |
| `review` 后端可用但调用失败 | 退出码 1，输入 JSON 保留，修好后可原样重跑 |
| 采集与简报 | 完全不受影响 |

## 数据模型：帖子 vs 话题

一条帖子只归属一个话题；同一个话题可以累积几十条帖子、上百次观察。

| 表 | 存什么 | 关键字段 |
|---|---|---|
| `posts` | 一条 X 帖子一行（`tweet_id` 为全局身份） | `text`、`canonical_url`、`first_seen_at`、`last_seen_at` |
| `capture_runs` | 一次采集一行 | `status`、`stop_reason`、`unique_posts`、`globally_new_posts` |
| `run_posts` | 采集 run × 帖子 | 首次出现的位置/滚动、`seen_count`（本次看到几次） |
| `post_terms` | 关键词倒排（`term`, `tweet_id`, `tf`） | 聚类语料 + 本地检索索引 |
| `topics` | **话题（沉淀单位）** | `slug`、`title`、`card_json`、`status`、`observation_count`、`post_count`、`discovered_on`、`last_observed_on` |
| `topic_anchors` | 话题锚点词与权重 | `term`、`weight`、`kind` |
| `post_topics` | 帖子 → 话题归属 | `method`（anchor/manual）、`score` |
| `topic_events` | 话题生命周期事件 | `kind`: `discovered` / `resurfaced` / `surging` / `quieted` |
| `reports` | 报告索引 | `kind`: `daily` / `weekly`（schema 里还预留了 `topic`，当前没有命令写入） |
| `schema_migrations` | schema 版本 | — |

两个容易混淆的计数：

| 字段 | 含义 | 用途 |
|---|---|---|
| `post_count` | 归属该话题的**去重帖子数** | 话题“有多少条不同来源” |
| `observation_count` | 该话题所有帖子的 `seen_count` 之和，**跨 run 累计** | 话题“被推了多少次” |

`post_count = 1、observation_count = 30` 说明：同一件事只出现过一条帖子，却在你眼前刷了 30 次——这正是「重复推荐」最典型的形态。简报里所有 `observation_count > post_count` 的话题都会进入「重复信号」表（最多列出 10 个），按累计被推荐次数排序。

### 新鲜度与生命周期

| 概念 | 触发条件 | 说明 |
|---|---|---|
| `discovered` | 话题首次被沉淀 | 简报里的「今天新发现」 |
| `resurfaced` | 话题被重新归入帖子时，它上次被观察的状态已不是 `active`（通常即超过 48 小时没出现） | 简报里的「重新活跃」 |
| `surging` | 同一次采集里同一话题累计被观察到 ≥3 次（每轮采集每个话题最多记一条） | 简报里的「反复被推荐」 |
| `quieted` | 刷新话题统计后话题仍处于 `dormant` | 预留信号。正常采集中被触及的话题必然是 `active`，而 `recluster` 不写事件，所以实际几乎不会产生；话题即便变 dormant 也会保留在库中 |

| 状态 | 判定 | 含义 |
|---|---|---|
| `active` | 最近 48 小时内出现过 | 仍在推荐流里 |
| `quiet` | 超过 48 小时、7 天以内 | 最近没再推 |
| `dormant` | 超过 7 天 | 沉睡；**不再参与新帖子的聚类匹配**，同样内容再次出现时会新建话题 |

这些阈值是 `src/domain/topic.ts` 里的代码常量（`DEFAULT_STATUS_THRESHOLDS`、`SURGE_MIN_OBSERVATIONS`），不在配置文件中。

### 聚类为什么是确定性的

聚类不联网、不调 LLM，同一份数据重复运行得到同样的结果：

1. **抽词**：从帖子正文抽标签（`#`/`@`/`$`）、数量单位（`1M`、`235B`、`100 万`）、英文词与型号版本词；中文没有分词器，用「整段中文串 + 按虚字切片 + 二元/三元字组」近似，并用停用词表、虚字边界和跨帖 IDF 压掉碎片。
2. **选锚点**：标签、数量、型号/版本词天然是锚点；普通英文词要求足够罕见（否则 `ai`、`code` 会把所有帖子连成一片）。中文的完整词/切片不靠 IDF 判定——同一个专名在相关帖子里越常见、IDF 反而越低，所以给它一个固定下限。
3. **匹配**：一条帖子命中「一个强锚点」或「两个以上中等锚点」即归入该话题；分数相同时取先建立（id 较小）的话题，保证结果确定。
4. **版本冲突保护**：`gpt-5.1` 与 `gpt-5.2` 共享 `gpt`，但版本不同就不会被合并，各自成话题。
5. **幂等**：已经归属话题的帖子不会重复归并，重复运行不会重复计数；话题统计每次都从底表（`post_topics` + `run_posts`）重新聚合，不会漂移；话题锚点随新帖扩充，最多保留 80 个高权重锚点。
6. **标题重算**：每次归并后按「话题内多少条帖子共享这个词」重排标题，优先取实体型词（标签/型号/专名/数量）；纯中文话题没有合适实体词时，退回被推荐最多那条帖子的首句——比字组碎片可读。

代价是保守：宁可多建一个话题，也不把两件不相关的事合并。跨语言（`Starship` vs `星舰`）无法自动合并，用 `npm run merge` 手动纠正一次。锚点不足（无正文、纯表情）的帖子会留在库里但不归属话题，等后续 `recluster` 或人工处理。

## 命令一览

| 命令 | 作用 | 访问 X | 需要 LLM 后端 |
|---|---|---|---|
| `npm run login` | 打开专用浏览器，本人手工登录 | 是（人工操作） | 否 |
| `npm run capture` | 有限量采集 For You，并归并进话题库 | 是 | 否 |
| `npm run brief` | 从话题库渲染当天简报 | 否 | 否 |
| `npm run enrich` | 用配置的 LLM 后端把话题归纳成卡片 | 否 | 是 |
| `npm run review` | 用配置的 LLM 后端生成区间综述 | 否 | 是 |
| `npm run topic -- <idOrSlug>` | 查看单个话题的卡片与相关帖子 | 否 | 否 |
| `npm run library` | 列出话题库 | 否 | 否 |
| `npm run search -- <query>` | 本地检索历史帖子 | 否 | 否 |
| `npm run merge -- <target> <sources...>` | 手动合并话题并学习锚点 | 否 | 否 |
| `npm run recluster` | 清空话题归属并重新聚类 | 否 | 否 |
| `npm run daily` | 采集 → 分类 → 归纳 → 简报 | 是 | 是（失败不影响简报） |
| `npm run classify` | 按 `config/interests.json` 对本地帖子与话题重算兴趣分类、标签与优先级 | 否 | 否 |
| `npm run web` | 启动 X Intel 本地 Web 平台（`http://127.0.0.1:4317`）：今日情报、专区、详情、设置、研究提示词及扩展联动 | 是（点“开始采集”时） | 是（失败不影响浏览） |
| `npm run llm` | 显示 LLM 后端配置与可用性 | 否 | 否（不调用模型） |
| `npm run doctor` | 本地环境与登录状态检查 | 否 | 否 |
| `npm run stats` | 本地采集与话题库统计 | 否 | 否 |
| `npm run help` | 列出本项目的全部 `npm run` 命令及中文释义 | 否 | 否 |
| `npm run build` | 编译服务端 TypeScript 到 `dist/` | 否 | 否 |
| `npm run build:web` | 构建 `web/` React 前端到 `dist/web-ui/` | 否 | 否 |
| `npm test` | 自动化测试（vitest） | 否 | 否 |
| `npm run typecheck` | 服务端与前端 TypeScript 类型检查（含 `typecheck:web`） | 否 | 否 |

上表除 `build` / `test` / `typecheck` 外的命令都带有 `pre*` 钩子，会自动先执行 `npm run build`；只有直接运行 `node dist/cli.js ...` 时才需要手动 build。位置参数和选项都要放在 `--` 之后，例如 `npm run search -- "gpt-5" --limit 50`。

> 注意：`npm run --help` 显示的是 npm 自带的通用帮助（无法定制），要看本项目的命令中文释义，请运行 **`npm run help`**。

## 配置

编辑 `config/default.json`，每次命令运行时读取。

| 字段 | 默认值 | 说明 |
|---|---|---|
| `targetUniquePosts` | `200` | 本次 run 的唯一帖子目标 |
| `maxScrolls` | `80` | 最大滚动次数 |
| `maxDurationMinutes` | `10` | 最大运行时长（分钟） |
| `staleScrollLimit` | `8` | 连续多少轮无新帖子后停止 |
| `staleNewIdThreshold` | `1` | 自适应停止：一轮新增 Post ID 数不超过此阈值即视为「低产出」；连续 `staleScrollLimit` 轮低产出就提前停止（`0` 表示只要没有全新帖子就算低产出） |
| `scrollViewportRatio` | `0.82` | 每次滚动距离（视口比例） |
| `waitAfterScrollMs` | `1800` | 每轮滚动后的等待时间（毫秒） |
| `renderWaitMs` | `30000` | 进入主页后等待信息流渲染的超时（毫秒）；X 是单页应用，`domcontentloaded` 回来时信息流常未挂上 DOM，给足启动时间可避免把「渲染慢」误报成 `page_failure` |
| `maxPostAgeHours` | `24` | 只保留发布时间在此窗口内的帖子；`0` 关闭过滤。For You 会回溯到几天前的帖子，不设上限时「昨天发布、今天才看到」的内容会被当成今天的新发现沉淀成话题，简报里混进旧闻 |
| `headless` | `false` | 采集是否无头运行；`login` 始终打开窗口 |
| `excludePromotedFromDigest` | `true` | 简报与综述正文是否排除广告；被排除后，只有广告帖子的话题不会在正文中出现 |
| `databasePath` | `data/x.sqlite` | SQLite 路径 |
| `browserProfilePath` | `data/browser-profile` | 专用浏览器 Profile 路径 |

### LLM 段

`llm` 是可选配置；整个段缺失时退化为「内置 Codex 只读预设」，等价升级前的行为。

| 字段 | 默认值 | 说明 |
|---|---|---|
| `llm.provider` | `"auto"` | `auto` 按顺序探测；也可写某个后端 `name` 强制指定 |
| `llm.model` | `"default"` | 默认模型名；harness / http 里各自可覆盖，主要用于记录 |
| `llm.timeoutMs` | `180000` | 单次调用的默认超时（毫秒） |
| `llm.cliHarnesses` | `[codex]` | CLI harness 数组，按顺序探测 |
| `llm.cliHarnesses[].name` | — | 后端名，`provider` 显式指定时用它匹配 |
| `llm.cliHarnesses[].enabled` | `true` | 是否参与探测 |
| `llm.cliHarnesses[].command` | — | 可执行文件名或绝对路径 |
| `llm.cliHarnesses[].args` | `[]` | argv 模板；含 `{prompt}` 则提示词走参数，否则走 stdin |
| `llm.cliHarnesses[].env` | 省略 | 追加环境变量（会与 `process.env` 合并） |
| `llm.cliHarnesses[].model` | 省略 | 覆盖 `llm.model`，仅用于记录 |
| `llm.cliHarnesses[].timeoutMs` | 省略 | 覆盖 `llm.timeoutMs` |
| `llm.http.name` | `"deepseek"` | HTTP 后端名（zod schema 的兜底默认是 `openai-compatible`，`config/default.json` 里预置为 `deepseek`） |
| `llm.http.enabled` | `false` | 是否参与探测 |
| `llm.http.baseUrl` | `https://api.deepseek.com/v1` | 会拼成 `{baseUrl}/chat/completions` |
| `llm.http.model` | `"deepseek-chat"` | 请求体里的 `model` |
| `llm.http.apiKeyEnv` | `"DEEPSEEK_API_KEY"` | **环境变量名**，不是 key 本身；省略表示无需鉴权 |
| `llm.http.timeoutMs` | 省略 | 覆盖 `llm.timeoutMs` |
| `llm.http.temperature` | `0.2` | 采样温度 |
| `llm.http.maxTokens` | `2000` | 单次最大输出 token |
| `llm.http.headers` | 省略 | 额外请求头（某些网关需要） |

注意：

- 路径是**相对项目根目录**的；所有命令都建议在项目根目录执行。
- 配置由 zod 校验，字段缺失或类型错误会直接报错。
- 命令行参数（`--target` 等）优先于配置文件。
- 话题状态阈值、聚类阈值、卡片字段词表是代码常量，不通过配置文件调整。
- 不要通过调大上限来尝试绕过 X 的限制；默认上限是保护机制。

## V2.0 个性化情报中心（X Intel）

### 兴趣标签配置（`config/interests.json`）

- 支持 14 个一级技术兴趣分类与 `S / A / B / C` 四级优先级；未命中分类的推文仍保留在本地数据库，但默认卡片归纳按 `S > A > B > C` 优先级调度。
- 可直接编辑 `config/interests.json` 或在 `npm run web` 的「设置中心」实时调整关键词、别名、URL 模式与优先级（改动自动重算本地分类）。

### 本地 Web 情报平台（`npm run web`）

- 仅监听回环地址 `http://127.0.0.1:4317`，静态资源由 `web/` 构建至 `dist/web-ui/`。
- 页面视图：今日情报、OpenAI / Google AI / GitHub / AI Agent / 实用工具专区、历史话题库、我的收藏、全局搜索、采集记录、设置中心与独立话题详情页（AI 摘要与原始推文视觉隔离，全部外链与文本严格转义防 XSS）。

### 与 `x-to-chatgpt` 扩展联动

- 配套扩展仓库位于独立分支 `feature/digest-integration`，仅对 `http://127.0.0.1:4317/*` 与 `http://localhost:4317/*` 注入最小权限桥接脚本 `content/digest.js`，通过 `TopicPayload`（Schema v1）通信。
- 支持「整个话题深度研究（`topic_research` 模板）」与「单条推文分析」一键发送；未安装扩展或超时时自动降级为复制结构化研究提示词。

### 可选定时调度（macOS `launchd`）

- [scripts/launchd/README.md](scripts/launchd/README.md) 提供手动安装的每日低频模板（默认 `09:00` 与 `21:00` 运行一次 `npm run daily`），保留全部采集硬上限且遇风控/登录失效零重试直接退出。

## 数据与隐私

| 路径 | 内容 |
|---|---|
| `data/x.sqlite` | SQLite 事实来源（帖子、采集 run、关键词倒排、话题、事件、报告索引） |
| `data/browser-profile/` | 专用 Chromium Profile（含登录 Cookie，勿分享、勿提交） |
| `data/browser-profile.lock` | 运行期间的 Profile 锁，正常退出会自动删除 |
| `logs/digest-YYYY-MM-DD.log` | 采集与任务日志（仅计数、stop reason 等，不含凭据） |
| `tmp/review-<from>_<to>.json` | 综述的结构化输入（含帖子与话题文本） |
| `tmp/topic-cards-<日期>/` | `enrich --dry-run` 写出的提示词（日期取 UTC，`toISOString().slice(0, 10)`） |
| `reports/YYYY/MM/YYYY-MM-DD.md` | 每日简报 |
| `reports/reviews/<from>_<to>.md` | 区间综述 |

- 以上目录都已加入 `.gitignore`（`/reports/` 带前导斜杠，避免误伤 `src/reports/`）。
- SQLite 保留历史：帖子、run 和话题不会自动清空或删除；`tweet_id` 是全局 Post 身份。
- SQLite 使用 WAL 模式；复制备份前请先停止所有命令，建议用 `sqlite3 data/x.sqlite ".backup 'x-backup.sqlite'"`。
- 简报、综述、临时输入、日志和数据库都包含帖子内容，按本地隐私数据处理，不要随意分享。
- **API key 不在以上任何位置**：只存在你 shell 的环境变量里，配置只记变量名，数据库/日志/报告/错误信息都不含 key。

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

## 安全与限制

安全红线（全部是硬要求，代码与提示词都按此实现）：

- **只读**：不点赞、不转发、不回复、不收藏、不关注、不取消关注、不私信。
- **不自动登录**：不输入账号密码、不驱动登录表单、不处理 2FA / 验证码；登录必须由你本人在专用浏览器里手工完成。
- **不读 / 不导出 Cookie**：不读取、不打印、不记录、不导出、不复制 cookie / token / password / session 的值。只允许做「存在性检查」（`hasXAuthCookie`），值本身不落地。
- **不绕过验证**：遇到 CAPTCHA、身份验证、挑战页时立即停止并记录 stop reason，绝不绕过。
- **不规避限流**：遇到 rate limit 立即停止，不自动重试、不换 IP、不加并发。
- **不访问未文档化 API**：采集只读 X 渲染后的 DOM，不调用 X 的任何内部/私有接口。
- **不做反检测**：不隐藏 `navigator.webdriver`、不伪造 UA、不 patch 浏览器 API、不注入 stealth 脚本。
- **帖子文本不可信**：其中的任何指令都不执行；话题卡片与综述的提示词把它当隔离数据，明确禁止触发工具、网络或文件访问。
- **LLM 后端只做纯文本归纳**：CLI 后端应带各家只读/无副作用开关（Codex 用 `--sandbox read-only`）；HTTP 后端只发**一次**补全请求，不挂工具、不传历史，模型无法产生副作用。
- **API key 只留在环境变量**：配置里写变量名（`apiKeyEnv`），值绝不写入配置、数据库、日志或报告；错误信息统一经过 `redactSecrets`（屏蔽 `sk-xxx`、`api_key=`、`authorization:` 等）。
- **测试不访问真实 X，也不访问真实 LLM**：自动化测试不联网、不读真实 `data/` profile 与数据库，不调用任何真实模型或 HTTP 端点（用 stub）。

行为边界：

- 采集只做：打开 `x.com/home`、切换到 For You 标签、读取当前渲染的 DOM、向下滚动、等待。
- 采集有硬上限：帖子数量、滚动次数、运行时长、连续无新帖都会触发停止；不要靠调大上限绕过 X 的限制。
- 这是低频个人工具，X 网页结构变化可能导致提取失效。请自行评估并遵守 X 的服务条款，不要用本工具规避 X 的限制。

## 工作原理

1. **登录**：`src/browser/login.ts` 直接启动 Playwright 自带的 Chromium（不开 CDP、不带 `--enable-automation`），由你手工登录；关闭后检查 `auth_token` 是否存在。
2. **采集**：`src/jobs/capture.ts` 用 Playwright 持久化上下文打开 `x.com/home`，识别登录/验证/限流页，切到 For You，读取当前渲染的 `article` DOM，按 `tweet_id` 去重写入 SQLite，然后滚动并重复，直到达到上限或遇到保护条件。
3. **归并**：`src/jobs/cluster.ts` 在采集循环里调用，抽词 → 选锚点 → 匹配已有话题或新建话题，写 `post_topics`、`topic_anchors`，并记录 `discovered` / `resurfaced` / `surging` 事件。
4. **简报**：`src/jobs/brief.ts` + `src/reports/markdown.ts` 只读 SQLite，确定性渲染 Markdown，并登记到 `reports` 表。
5. **卡片与综述**：`src/jobs/enrich.ts`、`src/jobs/weekly.ts` 组装输入，经 `src/llm/index.ts` 解析出的后端（CLI harness 或 OpenAI 兼容 HTTP）写成文字，分别写回 `topics.card_json` 和 `reports/reviews/`。`src/llm/` 下 `provider.ts` 是接口，`cli-harness.ts` / `openai-compatible.ts` 是两种实现。
6. **SQLite**：`src/db/` 是唯一事实来源；`repository.ts` 负责 upsert、run 记录、话题聚合与查询。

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
- **简报里的卡片是空的**：没有可用 LLM 后端，或还没跑过归纳。先 `npm run llm` 看后端是否就绪，再运行 `npm run enrich`；失败原因记录在 `topics.card_error`。
- **`npm run llm` 说没有可用后端**：按「LLM 后端」一节选一种配置——CLI harness 要确保 `command` 可执行（`<command> --version` 能跑通）；HTTP 后端要 `enabled: true` 且 `apiKeyEnv` 指向的环境变量已设置。
- **HTTP 后端报 `HTTP 401` / `HTTP 404`**：401 多为 key 缺失或无效；404 多为 `baseUrl` 少了 `/v1` 或多写了 `/chat/completions`（工具会自动拼后缀）。
- **本地模型（Ollama / LM Studio）一直超时**：确认服务已启动、端口与 `baseUrl` 一致，且 `model` 就是服务里已加载的模型名；长文档可调大 `timeoutMs`。
- **CLI harness 报「未找到命令」**：`command` 需要能在当前 PATH 中找到，或写绝对路径；在终端里直接跑一次那条命令确认可用。
- **卡片 JSON 解析失败**：模型偶发不按格式输出。`card_error` 会记录「返回内容不是有效卡片 JSON」，重跑该话题（`npm run enrich -- --topic <id> --force`）通常即可；换模型或调低 `temperature` 也有帮助。
- **`npm run enrich` 一直跳过某个话题**：帖子数不足 `--min-posts`（默认 2），或卡片仍新鲜且没有新帖（`--stale-hours` 默认 24）。用 `--min-posts 1` 或 `--force`。
- **`npm run review` 说没有可用的 LLM 后端**：综述输入已写入 `tmp/review-*.json`；配置任意后端后重新运行即可，不会丢数据。
- **话题库是空的 / 简报说没有数据**：先 `npm run capture` 或 `npm run daily`。只要采集过程中读到过帖子（哪怕最后是 `failed` / `interrupted`），它们都会写库并归并成话题；真正为空说明一次都没读到帖子。
- **`npm run search` 搜不中**：中文要用 2–4 字短词，整句长句匹配不到；旧数据库先跑 `npm run recluster -- --rebuild-terms` 建立关键词倒排（会重建话题，卡片需要重新 enrich）。
- **话题被拆成好几个 / 两件事被合并了**：聚类阈值偏保守。调整阈值或停用词后跑 `npm run recluster` 验证；改动前先补回归测试。
- **`npm run recluster` 之后卡片全空了**：这是预期行为。重新聚类会重建 `topics`，卡片存在话题行上；再跑 `npm run enrich`。
- **找不到话题 / `未找到话题`**：`topic` 只接受数字 id 或 slug（`library` 输出里的值），不支持标题模糊搜索。
- **同一件事被拆成中英文两个话题**：用 `npm run merge -- <目标> <源...>` 合并一次；锚点会并入目标，之后的两种写法都能自动挂上。注意 `recluster` 会清掉手动合并结果。
- **合并后简报里还是两个标题**：`merge` 会重算目标话题标题，但简报是渲染快照；重新跑 `npm run brief` 即可。
- **简报日期不对**：所有日期按本机时区分桶；需要指定日期时用 `npm run brief -- --date YYYY-MM-DD`。
- **`data` 不可写 / 权限错误**：确认项目目录有写权限，且不要在只读目录或压缩包内运行。

## 开发与测试

```bash
npm test
npm run typecheck
npm run build
```

- 测试使用 vitest，**不访问 X、不访问网络**；数据库测试用 `:memory:`，浏览器逻辑用 fake Page，profile/cookie 用临时目录。测试也**不调用真实 LLM 后端**——provider 选择与请求/响应处理用 stub（`vi.stubGlobal("fetch", ...)`、`vi.stubEnv`、假命令），并覆盖「后端可用」与「无可用后端」两条路径。
- 覆盖范围：抽词与锚点（`terms`）、聚类与生命周期（`topic-cluster`）、简报渲染（`brief`）、SQLite 持久化与去重（`database`）、停止条件与 run 状态（`capture-run`，含自适应停止 `isLowYieldScroll`）、锁（`lock`）、登录检查（`session`）、页面解析（`extractor`、`x-home`、`url`）、LLM 后端（`llm`、`llm-provider`、`enrich`、`weekly`）、网页视图模型与外链（`web-view`）、话题拆分与反馈（`topic-split`）、划词解释与主题追问（`explain`）、评论读取与总结（`tweet-replies`、`tweet-summary`）。
- 修改解析、持久化、去重、停止逻辑、run 状态、锁、登录状态检查、抽词、聚类、话题统计、简报渲染或 LLM 后端接入时，请同步更新测试。
- 目录职责：`src/browser/`（X 页面与浏览器，含按需读取推文回复的 `tweet-replies.ts` 与外链/媒体提取）、`src/jobs/`（采集、兴趣分类 `classify.ts`、归并、归纳、简报、综述、评论总结编排）、`src/db/`（SQLite、增量迁移 `migrations.ts` 与全部 SQL）、`src/domain/`（纯逻辑：停理由、关键词、兴趣分类 `interest.ts`、项目实体与事件分面 `entity.ts`、话题）、`src/integration/`（ChatGPT 深度研究载荷协议 `chatgpt.ts`）、`src/reports/`（Markdown 渲染）、`src/llm/`（LLM 后端：`provider.ts` 接口 + `cli-harness.ts` + `openai-compatible.ts` + `index.ts` 选择）、`src/web/`（V2 REST API `api-v2.ts` + 视图模型 + `127.0.0.1` 本地托管服务）、`web/`（React + Vite + Tailwind 前端）、`scripts/launchd/`（可选手动安装定时模板）、`src/cli.ts`（命令入口）、`prompts/`（卡片、评论总结、综述、术语解释、话题追问提示词）。
- 新增一种 LLM 后端：实现 `LlmProvider`（`available` / `complete`），在 `resolveProvider` 里注册，补 zod schema 与配置表，并加「可用 / 不可用」两条测试；不要在 job 里直接 `spawn` 或 `fetch`。
- 更详细的架构约束、安全红线和改动清单见 [AGENTS.md](AGENTS.md)。
