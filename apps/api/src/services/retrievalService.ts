import { PrismaClient } from "@prisma/client";
import { embeddingService, EmbeddingService, majorCrops } from "./embeddingService.js";
import { llmService, LlmService } from "./llmService.js";
import { agricultureNotice, offlineGuidance } from "./agricultureGuidance.js";

type RetrievalOptions = {
  topK?: number;
  minScore?: number;
  envContext?: string;
};

type SearchResult = {
  chunkId: string;
  documentId: string;
  title: string;
  documentTitle: string;
  category: string;
  content: string;
  score: number;
};

const safetyKeywords = ["农药", "施药", "用药", "喷药", "药剂", "杀菌剂", "杀虫剂", "安全间隔期", "中毒", "残留"];

export class RetrievalService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly embeddings: EmbeddingService = embeddingService,
    private readonly llm: LlmService = llmService
  ) {}

  private detectCrops(text: string): string[] {
    return majorCrops.filter((crop) => text.includes(crop));
  }

  private detectChunkCrop(text: string): string | null {
    for (const crop of majorCrops) {
      if (text.includes(crop)) return crop;
    }
    return null;
  }

  async search(query: string, options: RetrievalOptions = {}) {
    const topK = Math.min(10, Math.max(1, Math.floor(Number.isFinite(options.topK) ? options.topK! : 5)));
    const minScore = Math.min(1, Math.max(0.18, Number.isFinite(options.minScore) ? options.minScore! : 0.18));
    const queryEmbedding = this.embeddings.createEmbedding(query);
    const queryTerms = this.searchTerms(query);
    const queryCrops = this.detectCrops(query);

    const chunks = await this.prisma.knowledgeChunk.findMany({
      where: {
        document: {
          status: "active"
        }
      },
      include: {
        document: true
      }
    });

    return chunks
      .map((chunk) => {
        const fullChunkText = `${chunk.document.title}\n${chunk.document.category}\n${chunk.content}`;
        const embedding = Array.isArray(chunk.embedding) ? (chunk.embedding as number[]) : [];
        const lexicalScore = this.lexicalScore(queryTerms, fullChunkText);
        const vectorScore = this.embeddings.similarity(queryEmbedding, embedding);

        let baseScore = vectorScore * 0.70 + lexicalScore * 0.30;
        const chunkCrop = this.detectChunkCrop(fullChunkText);

        // 作物消歧与精准过滤机制
        if (queryCrops.length > 0) {
          if (chunkCrop && queryCrops.includes(chunkCrop)) {
            // 同作物文档给予权重提振
            baseScore *= 1.35;
          } else if (chunkCrop && !queryCrops.includes(chunkCrop)) {
            return null;
          }
        }

        const finalScore = Number(Math.min(1, baseScore).toFixed(6));

        return {
          chunkId: chunk.id,
          documentId: chunk.documentId,
          title: chunk.title,
          documentTitle: chunk.document.title,
          category: chunk.document.category,
          content: chunk.content,
          chunkIndex: chunk.chunkIndex,
          tokenCount: chunk.tokenCount,
          score: finalScore
        };
      })
      .filter((result) => result !== null)
      .filter((result) => result.score >= minScore)
      .sort((left, right) => right.score - left.score)
      .slice(0, topK);
  }

  async answer(query: string, options: RetrievalOptions = {}) {
    const topK = Math.min(10, Math.max(1, Math.floor(Number.isFinite(options.topK) ? options.topK! : 5)));
    const minScore = Math.min(1, Math.max(0.18, Number.isFinite(options.minScore) ? options.minScore! : 0.18));
    const results = await this.search(query, { topK, minScore });
    const safetyNotice = this.requiresSafetyNotice(query, results)
      ? agricultureNotice
      : undefined;
    const chunks = results.map((result, index) => ({
      index: index + 1, title: result.documentTitle, category: result.category, content: result.content,
    }));
    const generated = chunks.length && this.llm.isConfigured()
      ? await this.llm.generateGroundedAnswer({ query, chunks, envContext: options.envContext })
      : undefined;
    const modelAnswer = generated && generated.ok && generated.citations?.length ? generated : undefined;
    const guidance = modelAnswer ?? offlineGuidance(chunks);
    const sources = results.map((result, index) => ({
      index: index + 1,
      documentId: result.documentId,
      chunkId: result.chunkId,
      title: result.documentTitle,
      category: result.category,
      score: result.score
    })).filter((source) => guidance?.citations?.includes(source.index));
    await this.logRetrieval(topK, minScore, sources, guidance ? "success" : "no_reliable_answer");
    return {
      answer: guidance?.answer ?? "没有检索到足够可靠的农业观察证据，系统不能编造结论。建议补充清晰照片并咨询当地农技人员。",
      reliable: Boolean(guidance),
      sources,
      safetyNotice,
      results,
      llmModel: modelAnswer?.model ?? (guidance ? "本地农业观察规则" : undefined)
    };
  }

  async listLogs(limit = 20) {
    return this.prisma.knowledgeRetrievalLog.findMany({
      orderBy: {
        createdAt: "desc"
      },
      take: limit
    });
  }

  private requiresSafetyNotice(query: string, results: SearchResult[]) {
    const text = `${query}\n${results.map((r) => r.content).join("\n")}`;
    return safetyKeywords.some((keyword) => text.includes(keyword));
  }

  private searchTerms(text: string) {
    const normalized = text.toLowerCase();
    const terms = new Set<string>();
    for (const crop of majorCrops) {
      if (normalized.includes(crop)) terms.add(crop);
    }
    for (const token of normalized.match(/[a-z0-9]+|[\u4e00-\u9fa5]{2,4}/g) ?? []) {
      terms.add(token);
    }
    return [...terms];
  }

  private lexicalScore(queryTerms: string[], text: string) {
    if (queryTerms.length === 0) return 0;
    const normalized = text.toLowerCase();
    let matches = 0;
    for (const term of queryTerms) {
      if (normalized.includes(term)) matches += 1;
    }
    return matches / queryTerms.length;
  }

  private async logRetrieval(
    topK: number,
    minScore: number,
    results: Array<{ chunkId: string; documentId: string; score: number }>,
    status: string
  ) {
    await this.prisma.knowledgeRetrievalLog.create({
      data: {
        query: "",
        topK,
        minScore,
        results: results.map((result) => ({
          chunkId: result.chunkId,
          documentId: result.documentId,
          score: result.score,
        })),
        status
      }
    });
  }
}
