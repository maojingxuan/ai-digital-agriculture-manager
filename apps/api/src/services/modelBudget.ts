import { AsyncLocalStorage } from "node:async_hooks";

export class ModelBudgetError extends Error {}

export const modelUser = new AsyncLocalStorage<string>();

export function positiveInt(value: string | undefined, fallback: number) {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new Error("安全限额必须是正整数。");
  return parsed;
}

type ModelKind = "llm" | "yolo" | "tts" | "asr";
const defaults: Record<ModelKind, [number, number, number]> = {
  llm: [3, 120, 1200],
  yolo: [1, 50, 300],
  tts: [2, 200, 2000],
  asr: [2, 300, 3000],
};

const budgets = new Map<ModelKind, {
  active: number; day: number; total: number; users: Map<string, number>;
}>();

export async function runModel<T>(kind: ModelKind, work: () => Promise<T>): Promise<T> {
  const prefix = `MODEL_${kind.toUpperCase()}`;
  const [defaultConcurrency, defaultUser, defaultTotal] = defaults[kind];
  const concurrency = positiveInt(process.env[`${prefix}_CONCURRENCY`], defaultConcurrency);
  const userLimit = positiveInt(process.env[`${prefix}_USER_DAILY`], defaultUser);
  const totalLimit = positiveInt(process.env[`${prefix}_GLOBAL_DAILY`], defaultTotal);
  const user = modelUser.getStore() ?? "system";
  const day = Math.floor(Date.now() / 86_400_000);
  let budget = budgets.get(kind);
  if (!budget) {
    budget = { active: 0, day, total: 0, users: new Map() };
    budgets.set(kind, budget);
  }
  if (budget.day !== day) {
    budget.day = day;
    budget.total = 0;
    budget.users.clear();
  }
  const spent = budget.users.get(user) ?? 0;
  if (budget.active >= concurrency) throw new ModelBudgetError("模型当前繁忙，请稍后重试。");
  if (spent >= userLimit || budget.total >= totalLimit) {
    throw new ModelBudgetError("今日模型调用额度已用完，请稍后再试。");
  }
  budget.users.set(user, spent + 1);
  budget.total += 1;
  budget.active += 1;
  try {
    return await work();
  } finally {
    budget.active -= 1;
  }
}
