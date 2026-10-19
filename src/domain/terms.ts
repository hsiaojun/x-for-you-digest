/**
 * 关键词提取（纯函数，无 I/O）。
 *
 * 目标：从一条帖子正文里抽出“用来区分话题”的词——专名、模型/产品名、版本号、
 * 数量单位、话题标签。中文没有分词器，用二元/三元字组近似，并靠停用词表 +
 * 跨帖 IDF 把虚词压下去。输出统一小写、可稳定比较，便于持久化到 SQLite。
 */

export type TermKind = "tag" | "quant" | "latin" | "cjk";

export interface Term {
  term: string;
  kind: TermKind;
}

const STOP_EN = new Set(
  `a an the and or but if then than that this these those is are was were be been being
   do does did done have has had having i you he she it we they me him her them us my your
   his its our their not no nor so as at by for from in into of on onto out over to up via
   with without about after before again against between during under above below
   can could will would shall should may might must just now new get got make made more most
   very much many such only also like amp rt https http www com co t co_ http_`
    .split(/\s+/)
    .filter(Boolean),
);

/**
 * 常见的“句首但不是专名”的英文词。只有出现在句首时才用这个表排除；
 * 出现在句中的大写词一律当作专名，不受此表影响。
 */
const SENTENCE_START_WORDS = new Set(
  `today tomorrow yesterday now here there this that these those it its they we you i he she
   the a an and but or so if when while after before because since although though
   new just also still even only more most good great bad best worst
   wow yes no ok okay thanks thank hello hi hey let lets
   one two three first second next last another some any all every each many much
   my our your their his her what who why how where which
   breaking update thread opinion note source via read watch listen
   monday tuesday wednesday thursday friday saturday sunday
   january february march april may june july august september october november december`
    .split(/\s+/)
    .filter(Boolean),
);

/** 高频中文虚词 / 套话。出现在二元、三元字组里就丢弃，避免“的评测”被当成话题词。 */
const STOP_ZH = new Set([
  "我们", "你们", "他们", "她们", "它们", "自己", "大家", "别人", "有人", "这个", "那个", "这些", "那些",
  "这样", "那样", "这种", "那种", "什么", "怎么", "为何", "如何", "为什么", "是不是", "有没有", "能不能",
  "可以", "可能", "应该", "需要", "已经", "正在", "曾经", "一直", "还是", "或者", "而且", "但是", "不过",
  "因为", "所以", "如果", "虽然", "然后", "因此", "于是", "以及", "并且", "而且", "就算", "即使",
  "非常", "特别", "十分", "比较", "有点", "一点", "一些", "很多", "不少", "所有", "每个", "任何",
  "真的", "其实", "确实", "基本", "大概", "大约", "几乎", "完全", "绝对", "肯定", "一定",
  "今天", "明天", "昨天", "刚刚", "刚才", "最近", "现在", "目前", "现在", "早上", "晚上", "今年", "去年",
  "看到", "觉得", "感觉", "认为", "知道", "发现", "表示", "介绍", "分享", "推荐", "关注", "了解",
  "发布", "新增", "推出", "上线", "更新", "支持", "提供", "实现", "使用", "进行", "通过", "开始", "结束",
  "消息", "新闻", "报道", "文章", "内容", "信息", "数据", "功能", "版本", "东西", "事情", "情况", "问题",
  "公司", "产品", "用户", "团队", "行业", "市场", "世界", "全球", "国内", "国外", "美国", "中国",
  "大幅", "显著", "明显", "巨大", "重要", "关键", "核心", "主流", "最新", "全新", "首个", "第一",
  "提升", "提高", "增加", "减少", "降低", "变化", "影响", "能力", "性能", "效果", "结果", "方向",
  "看起来", "听起来", "说起来", "说实话", "总体", "整体", "部分", "方面", "时候", "以及",
  "因为", "虽然", "然而", "另外", "此外", "同时", "其次", "首先", "最后", "总之", "简单",
  "来了", "值得", "需要", "希望", "期待", "建议", "尝试", "注意", "小心", "厉害", "强大",
]);

const MAX_CJK_GRAM = 4;

/**
 * 中文虚字/词尾。出现在字组首尾说明这个字组跨越了词边界（"功了"、"次试"），
 * 不是词，应当丢弃。
 */
const CJK_BOUNDARY_CHARS = new Set(
  "的了着过是在和与及或也就都而及其这那有些个次们很更最不没要会能可让给对从把被并且但如果因为所以然后而且还是就已将于年月日时分秒第".split(""),
);

/** 一条帖子里出现的关键词及其原始词频。 */
export type TermFrequency = Map<string, number>;

/**
 * “结构化词”：来自完整中文切片、标签、型号、数量单位的词。
 *
 * 它们和二元组碎片的区别是**有资格独立代表一件事**。聚类时必须区别对待：
 * 碎片只能靠 IDF（罕见才有意义），而结构化词即便在学习语料里变得常见，
 * 也依然是同一件事的证据——否则“越重复越连不上”。
 */
export type StrongTerms = Set<string>;

/**
 * 专名候选：原文里首字母大写、且不是句首单词的英文词。
 *
 * 这是判断「这是不是一件事的名字」最可靠的信号，且不依赖语料规模：
 * Claude / Gemini / Starship 是专名，context / supports / window 不是。
 * 之前把所有词统一转小写，等于主动丢掉了这个信号，只能退而求其次用 IDF
 * 去猜——而 IDF 在小语料上会把「两个帖子都提到的同一个专名」判成常见词，
 * 导致越该合并的越连不上。
 */
export type ProperNouns = Set<string>;

const KIND_ORDER: TermKind[] = ["tag", "quant", "latin", "cjk"];

export function termKind(term: string): TermKind {
  if (/^[@#$]/.test(term)) return "tag";
  if (/^\d/.test(term)) return "quant";
  if (/^[a-z]/.test(term)) return "latin";
  return "cjk";
}

export function compareTermKind(a: TermKind, b: TermKind): number {
  return KIND_ORDER.indexOf(a) - KIND_ORDER.indexOf(b);
}

/** 归一化：去链接、去零宽字符、统一小写。不改变语义，只让同一含义落到同一个键。 */
export function normalizePostText(text: string): string {
  return text
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\b(?:t\.co|pic\.twitter\.com)\/\S*/gi, " ")
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .toLowerCase();
}

/** 数量 + 单位：1M / 100 万 / 235B 这类信息是区分话题的强信号。 */
const UNIT_PATTERN = /(\d+(?:[.,]\d+)?)\s*(万亿|百万|个基点|万|亿|千|k|m|b|%|％|bps|token|tokens|参数|gpu|美元)/g;

const LATIN_PATTERN = /[a-z][a-z0-9]*(?:[.\-_+][a-z0-9]+)*/g;

function ngrams(run: string, size: number): string[] {
  const out: string[] = [];
  for (let i = 0; i + size <= run.length; i++) out.push(run.slice(i, i + size));
  return out;
}

/**
 * 抽取关键词与词频。
 *
 * 这里的权重表示“这条帖子里有多强调它”；跨帖的区分度由 IDF 决定，
 * 所以标签 / 数量 / 英文词给更高权重，中文二元组给 1。
 */
export function extractTerms(text: string | null | undefined): TermFrequency {
  return extractTermDetail(text).frequency;
}

/** 同时返回词频与结构化词集合，供聚类区分“完整词”与“字组碎片”。 */
export function extractTermDetail(text: string | null | undefined): {
  frequency: TermFrequency;
  strong: StrongTerms;
  properNouns: ProperNouns;
} {
  const frequency: TermFrequency = new Map();
  const strong: StrongTerms = new Set();
  const properNouns: ProperNouns = new Set();
  if (!text) return { frequency, strong, properNouns };

  // 大小写是专名最可靠的信号，且不依赖语料规模，所以在 normalizePostText
  // （会转小写）之前先抓一遍。
  //
  // 句首是唯一歧义："Claude new version..." 的 Claude 是专名，但 "Today I..." 的
  // Today 不是——两者都大写。判断办法：把所有大写词的出现位置分成句首 / 非句首，
  // 非句首的大写出现足以证明是专名；只有句首出现时，要求它是个“不常见的词”
  // （停用表外、且不像是普通句首副词），这里用一个保守的句首白名单。
  for (const sentence of text.split(/(?<=[.!?\n])\s*/)) {
    const words = [...sentence.matchAll(/[A-Za-z][A-Za-z0-9]*(?:[.\-_+][A-Za-z0-9]+)*/g)];
    for (const [index, match] of words.entries()) {
      const word = match[0]!.replace(/[.\-_+]+$/, "");
      if (word.length < 2) continue;
      if (!/^[A-Z]/.test(word)) continue;
      const lower = word.toLowerCase();
      if (STOP_EN.has(lower)) continue;
      const atSentenceStart = index === 0;
      if (atSentenceStart && SENTENCE_START_WORDS.has(lower)) continue;
      properNouns.add(lower);
    }
  }
  const normalized = normalizePostText(text);
  const bump = (term: string, weight: number): void => {
    if (!term) return;
    frequency.set(term, (frequency.get(term) ?? 0) + weight);
  };

  const bumpStrong = (term: string, weight: number): void => {
    bump(term, weight);
    if (term) strong.add(term);
  };

  for (const match of normalized.matchAll(/[@#$][a-z0-9_]{2,}/g)) bumpStrong(match[0]!, 2);

  for (const match of normalized.matchAll(UNIT_PATTERN)) {
    bumpStrong(`${match[1]!.replace(",", ".")}${match[2]!.toLowerCase()}`, 3);
  }

  for (const match of normalized.matchAll(LATIN_PATTERN)) {
    const word = match[0]!.replace(/[.\-_+]+$/, "");
    if (word.length < 2 || STOP_EN.has(word)) continue;
    if (/^\d+$/.test(word)) continue;
    bumpStrong(word, 2);
  }

  // 中文没有词边界。直接切二元组会切出 "飞成"、"功了" 这类跨词碎片，
  // 它们既不是词、又会把不相关的帖子连起来。这里用两条启发式筛掉碎片：
  // 1. 停用字结尾/开头的字组多半是跨词边界（"功了"、"次试"）；
  // 2. 优先保留整段中文串本身（"星舰"、"助推器"）——它们才是最可能的专名。
  for (const match of normalized.matchAll(/[\u4e00-\u9fa5]{2,}/g)) {
    const run = match[0]!;
    const boundary = (gram: string): boolean => {
      const head = gram[0]!;
      const tail = gram[gram.length - 1]!;
      return CJK_BOUNDARY_CHARS.has(head) || CJK_BOUNDARY_CHARS.has(tail);
    };
    // 整段串（"助推器"、"星舰"）是最可信的候选，给最高权重。
    if (run.length <= MAX_CJK_GRAM && !STOP_ZH.has(run) && !boundary(run)) bumpStrong(run, 3);
    // 长串按词边界切开，再取切片（"星舰第" -> "星舰"）。
    for (const segment of run.split(/[的了着过是在和与及或也就都而及其这那有些个次第]/)) {
      const piece = segment.trim();
      if (piece.length < 2) continue;
      if (piece.length <= MAX_CJK_GRAM) {
        if (!STOP_ZH.has(piece)) bumpStrong(piece, 3);
        // 同时索引切片内部的二元组：同一个词在不同句子里可能被切成
        // "试飞成功" / "试飞" + "成功"，只有二元组能保证它们仍然相连。
        for (const gram of ngrams(piece, 2)) {
          if (!STOP_ZH.has(gram) && !boundary(gram)) bump(gram, 1);
        }
        continue;
      }
      for (const gram of ngrams(piece, 2)) {
        if (STOP_ZH.has(gram) || boundary(gram)) continue;
        bump(gram, 1);
      }
    }
    // 跨切片的三元组多是碎片，只在边界干净时保留。
    for (const gram of ngrams(run, 3)) {
      if (STOP_ZH.has(gram) || boundary(gram)) continue;
      bump(gram, 1);
    }
  }

  return { frequency, strong, properNouns };
}

export interface RankedTerm extends Term {
  weight: number;
}

/** 版本号 / 型号类词：一个词就足以锁定话题，但纯数量单位不算。 */
export function isVersionLike(term: string): boolean {
  return /\d/.test(term) && termKind(term) === "latin";
}
