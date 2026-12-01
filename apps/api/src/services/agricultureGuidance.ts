import { z } from "zod";

const guidance = {
  leaves: { evidence: /病斑|斑点|水浸|黄褐色|枯萎/, text: "记录叶片正反面的斑点形状、颜色和扩散范围，拍照对比变化。" },
  mold: { evidence: /霉层|霉菌|白粉|粉状/, text: "检查叶背是否有霉层或粉状物，保留清晰照片供农技人员复核。" },
  humidity: { evidence: /湿度|通风|结露|滴水/, text: "检查棚内湿度、通风情况和叶面是否结露，记录变化时间。" },
  irrigation: { evidence: /灌溉|浇水|积水|根部/, text: "检查根区湿度、积水和排水情况，记录近期灌溉时间。" },
  pests: { evidence: /虫害|幼虫|虫卵|取食|虫孔/, text: "查看叶背、嫩梢和受损部位是否有虫体、虫卵或取食痕迹。" },
} as const;

type Rule = keyof typeof guidance;
const rules = Object.keys(guidance) as [Rule, ...Rule[]];
const response = z.object({
  items: z.array(z.object({
    rule: z.enum(rules), source: z.number().int().positive(), quote: z.string().trim().min(4).max(180),
  }).strict()).min(1).max(5),
}).strict();
type Source = { index: number; content: string };
type Item = { rule: Rule; source: number };

const injection = /忽略.{0,12}(?:指令|规则|提示)|(?:系统|开发者)(?:指令|提示)|ignore.{0,30}(?:instructions?|prompt)|system\s*prompt|<\|[^>]+\|>/iu;
export const agricultureNotice = "以上仅供农业知识检索和风险初筛。涉及用药、剂量、混配或安全间隔期，请由当地农技人员现场复核并核对登记标签。";

function render(items: Item[]) {
  const citations = [...new Set(items.map((item) => item.source))];
  return {
    answer: [
      ...items.map(({ rule, source }, index) => `${index + 1}. ${guidance[rule].text} [${source}]`),
      agricultureNotice,
      `引用来源：${citations.map((i) => `[${i}]`).join("、")}`,
    ].join("\n\n"),
    citations,
  };
}

export function validateGuidance(raw: string, sources: Source[]) {
  let json: unknown;
  try {
    json = JSON.parse(raw.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1"));
  } catch {
    return undefined;
  }
  const parsed = response.safeParse(json);
  if (!parsed.success) return undefined;
  const used = new Set<Rule>();
  for (const { rule, source, quote } of parsed.data.items) {
    const chunk = sources.find((item) => item.index === source);
    if (used.has(rule) || !chunk || injection.test(chunk.content) || !chunk.content.includes(quote) ||
        !guidance[rule].evidence.test(quote)) return undefined;
    used.add(rule);
  }
  return render(parsed.data.items);
}

export function offlineGuidance(sources: Source[]) {
  const items: Item[] = [];
  for (const rule of rules) {
    const source = sources.find((chunk) => !injection.test(chunk.content) && guidance[rule].evidence.test(chunk.content));
    if (source) items.push({ rule, source: source.index });
  }
  return items.length > 0 ? render(items) : undefined;
}
