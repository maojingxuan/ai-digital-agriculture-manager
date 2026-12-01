import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const pinned = {
  YOLO_MODEL_SHA256: "6390ce42e949b59a8a9a0e104bf2c58e3b8e594209116d9b7bac580ec82b52f5",
  YOLO_SCRIPT_SHA256: "ff33e08df22e5fb99fdcbb6c7504564dc087f65496914358a44f3d098ce351c1",
  YOLO_VIDEO_SCRIPT_SHA256: "8452128f51068d068009961bd0c06d6047fc4e9deb17e709ee268252d209f69e",
};

async function verifiedCopy(source: string, target: string, key: keyof typeof pinned, maxBytes: number) {
  const expected = (process.env[key]?.trim() || pinned[key]).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(expected)) throw new Error(`${key} 不是有效的 SHA-256。`);
  const file = await stat(source);
  if (!file.isFile() || file.size > maxBytes) throw new Error(`${key} 对应文件无效或超过大小限制。`);
  await copyFile(source, target);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(target)) hash.update(chunk);
  if (hash.digest("hex") !== expected) throw new Error(`${key} 校验失败，拒绝加载 YOLO 文件。`);
}

export async function withYoloAssets<T>(
  model: string, imageScript: string, videoScript: string | undefined,
  work: (files: { script: string; model: string; cwd: string }) => Promise<T>,
): Promise<T> {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "agri-yolo-"));
  try {
    const modelCopy = path.join(cwd, "corn_disease_best.pt");
    const imageCopy = path.join(cwd, "yolo_inference.py");
    const videoCopy = path.join(cwd, "yolo_video_diagnosis.py");
    await verifiedCopy(imageScript, imageCopy, "YOLO_SCRIPT_SHA256", 1024 ** 2);
    if (videoScript) await verifiedCopy(videoScript, videoCopy, "YOLO_VIDEO_SCRIPT_SHA256", 1024 ** 2);
    await verifiedCopy(model, modelCopy, "YOLO_MODEL_SHA256", 512 * 1024 ** 2);
    return await work({ script: videoScript ? videoCopy : imageCopy, model: modelCopy, cwd });
  } finally {
    await rm(cwd, { recursive: true, force: true }).catch((error) => console.error("[YOLO] 临时文件清理失败", error));
  }
}
