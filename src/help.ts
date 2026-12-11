// 本项目的 npm run 命令清单与中文释义（npm run help 输出，也供 README 同步）。
// 抽取成独立模块，方便单元测试，避免改 cli.ts 时连带破坏入口。

export interface RunScript {
  script: string;
  meaning: string;
}

export const RUN_SCRIPTS: ReadonlyArray<RunScript> = [
  { script: "npm run login", meaning: "打开专用浏览器，由本人手工登录 X" },
  { script: "npm run capture", meaning: "有限量读取 For You，并把帖子归并进话题库" },
  { script: "npm run daily", meaning: "采集 → 归并话题 → 归纳卡片 → 渲染当天简报" },
  { script: "npm run web", meaning: "启动本地网页版：点按钮采集、按类浏览、查看原始链接、划词解释、拆分/反馈、主题追问与汇总" },
  { script: "npm run brief", meaning: "从话题库渲染当天的中文简报（不访问 X，不需要 LLM）" },
  { script: "npm run enrich", meaning: "用配置的 LLM 后端把话题归纳成卡片（是什么 / 为什么 / 关键事实）" },
  { script: "npm run review", meaning: "用配置的 LLM 后端生成区间综述（默认最近 7 天）" },
  { script: "npm run topic -- <idOrSlug>", meaning: "查看一个话题的完整卡片、时间线与相关帖子" },
  { script: "npm run library", meaning: "列出话题库（默认按最近活跃排序）" },
  { script: "npm run search -- <query>", meaning: "在本地话题库里检索历史内容（不访问 X）" },
  { script: "npm run merge -- <target> <sources...>", meaning: "手动合并话题（同一件事被拆成多个时），合并后自动学习" },
  { script: "npm run recluster", meaning: "清空话题归属并重新聚类（帖子本身不删除）" },
  { script: "npm run classify", meaning: "按个性化兴趣配置对全部历史推文与话题重新分类打标（不访问 X，不改话题卡片）" },
  { script: "npm run doctor", meaning: "检查本地运行环境并初始化 SQLite" },
  { script: "npm run stats", meaning: "显示本地采集与话题库统计" },
  { script: "npm run llm", meaning: "显示当前 LLM 后端配置与可用性（不产生任何模型调用）" },
  { script: "npm run help", meaning: "列出本项目的所有 npm run 命令及中文释义（即本命令）" },
  { script: "npm run build", meaning: "编译 TypeScript 到 dist/" },
  { script: "npm run typecheck", meaning: "TypeScript 类型检查" },
  { script: "npm run test", meaning: "运行 vitest 测试" },
];

// 生成可直接打印的中文命令清单文本。
export function renderRunHelp(): string {
  const width = Math.max(...RUN_SCRIPTS.map((entry) => entry.script.length));
  const lines = ["本项目的 npm run 命令清单（含中文释义）：", ""];
  for (const entry of RUN_SCRIPTS) {
    lines.push(`  ${entry.script.padEnd(width)}  ${entry.meaning}`);
  }
  lines.push("");
  lines.push("提示：npm run --help 显示的是 npm 自带的通用帮助；要看本项目的命令中文释义，请使用 npm run help。");
  return lines.join("\n");
}
