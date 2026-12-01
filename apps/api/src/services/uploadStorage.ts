import fs from "node:fs";
import path from "node:path";
import type { PrismaClient } from "@prisma/client";
import { positiveInt } from "./modelBudget.js";

const MiB = 1024 ** 2;
const generatedEntry = /^(?:annotated_)?[a-f0-9]{32}(?:\.[a-z0-9]+|_frames)?$/;

function mediaEntry(url: string | null | undefined) {
  const entry = url?.match(/^\/uploads\/([^/?#]+)/)?.[1];
  return entry && generatedEntry.test(entry) ? entry : undefined;
}

type MediaRecord = { imageUrl?: string | null; annotatedImageUrl?: string | null; videoUrl?: string | null; keyFrames?: unknown };

function recordEntries(records: MediaRecord[]) {
  const entries = new Set<string>();
  function add(url: string | null | undefined) {
    const entry = mediaEntry(url);
    if (entry) entries.add(entry);
  }
  for (const record of records) {
    add(record.imageUrl);
    add(record.annotatedImageUrl);
    add(record.videoUrl);
    if (!Array.isArray(record.keyFrames)) continue;
    for (const frame of record.keyFrames) {
      if (frame && typeof frame === "object") {
        for (const url of [frame.imageUrl, frame.annotatedUrl]) if (typeof url === "string") add(url);
      }
    }
  }
  return entries;
}

function bytes(file: string): number {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat || stat.isSymbolicLink()) return 0;
  if (stat.isDirectory()) return fs.readdirSync(file).reduce((sum, name) => sum + bytes(path.join(file, name)), 0);
  return stat.size;
}

export class UploadQuotaError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export class UploadStorage {
  private readonly staging: string;
  private readonly active = new Set<string>();
  private readonly reserved = new Map<string, number>();
  private readonly userCap = positiveInt(process.env.UPLOAD_USER_MIB, 512) * MiB;
  private readonly totalCap = positiveInt(process.env.UPLOAD_TOTAL_MIB, 4096) * MiB;
  private readonly diskFloor = positiveInt(process.env.UPLOAD_DISK_FREE_MIB, 256) * MiB;

  constructor(private readonly root: string, private readonly prisma: PrismaClient) {
    this.staging = path.join(root, ".staging");
    fs.mkdirSync(this.staging, { recursive: true });
  }

  private async referenced(userId?: string) {
    const [diagnoses, patrols, products] = await Promise.all([
      this.prisma.diseaseDiagnosis.findMany({
        where: userId ? { userId } : undefined,
        select: { imageUrl: true, annotatedImageUrl: true, videoUrl: true, keyFrames: true },
      }),
      this.prisma.patrolRecord.findMany({ where: userId ? { userId } : undefined, select: { imageUrl: true } }),
      this.prisma.product.findMany({ where: userId ? { ownerId: userId } : undefined, select: { imageUrl: true } }),
    ]);
    return recordEntries([...diagnoses, ...patrols, ...products]);
  }

  async reserve(userId: string, maxBytes: number) {
    if (this.reserved.has(userId)) throw new UploadQuotaError(429, "已有上传正在处理，请稍后重试。");
    this.reserved.set(userId, 0);
    try {
      return await this.reserveForUser(userId, maxBytes);
    } catch (error) {
      this.reserved.delete(userId);
      throw error;
    }
  }

  private async reserveForUser(userId: string, maxBytes: number) {
    const refs = await this.referenced(userId);
    const userBytes = [...refs].reduce((sum, name) => sum + bytes(path.join(this.root, name)), 0);
    if (userBytes + maxBytes > this.userCap) throw new UploadQuotaError(413, "个人上传存储配额不足。");
    const reservedBytes = [...this.reserved.values()].reduce((sum, value) => sum + value, 0);
    const stored = fs.readdirSync(this.root).filter((name) => name !== ".staging" && !this.active.has(name))
      .reduce((sum, name) => sum + bytes(path.join(this.root, name)), 0);
    const volume = fs.statfsSync(this.root);
    if (stored + reservedBytes + maxBytes > this.totalCap ||
        volume.bavail * volume.bsize < this.diskFloor + reservedBytes + maxBytes) {
      throw new UploadQuotaError(507, "上传存储空间不足。");
    }
    const dir = fs.mkdtempSync(path.join(this.staging, "upload-"));
    const name = path.basename(dir);
    this.reserved.set(userId, maxBytes);
    this.active.add(name);
    const published: string[] = [];
    let kept = false;
    return {
      dir,
      publish: () => {
        if (bytes(dir) > maxBytes) throw new UploadQuotaError(413, "上传文件和生成的媒体超过空间配额。");
        for (const entry of fs.readdirSync(dir)) {
          if (!generatedEntry.test(entry)) throw new Error("上传媒体文件名无效。");
          const target = path.join(this.root, entry);
          if (fs.existsSync(target)) throw new Error("上传媒体名称冲突。");
          fs.renameSync(path.join(dir, entry), target);
          this.active.add(entry);
          published.push(entry);
          const now = new Date();
          fs.utimesSync(target, now, now);
        }
      },
      keep: () => { kept = true; },
      release: () => {
        try {
          if (!kept) for (const entry of published) this.remove(this.root, entry);
          this.remove(this.staging, name);
        } finally {
          this.active.delete(name);
          for (const entry of published) this.active.delete(entry);
          this.reserved.delete(userId);
        }
      },
    };
  }

  private remove(directory: string, entry: string) {
    try {
      fs.rmSync(path.join(directory, entry), { force: true, recursive: true });
    } catch (error) {
      console.error("[Storage] 媒体清理失败", error);
    }
  }

  async removeRecordMedia(record: MediaRecord) {
    const candidates = recordEntries([record]);
    if (!candidates.size) return;
    const refs = await this.referenced();
    for (const entry of candidates) {
      if (!refs.has(entry) && !this.active.has(entry)) this.remove(this.root, entry);
    }
  }

  async collectOrphans() {
    const refs = await this.referenced();
    const cutoff = Date.now() - 60 * 60_000;
    for (const [directory, isGenerated] of [
      [this.root, (name: string) => generatedEntry.test(name)],
      [this.staging, (name: string) => name.startsWith("upload-")],
    ] as const) {
      for (const entry of fs.readdirSync(directory)) {
        if (!isGenerated(entry) || refs.has(entry) || this.active.has(entry)) continue;
        const file = fs.lstatSync(path.join(directory, entry), { throwIfNoEntry: false });
        if (file && file.mtimeMs <= cutoff) this.remove(directory, entry);
      }
    }
  }
}
