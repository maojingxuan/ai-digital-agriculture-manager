import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import { projectRootDir, voicePythonExecutable } from "../config/paths.js";
import { pythonEnvironment } from "../config/pythonEnvironment.js";
import { runModel } from "./modelBudget.js";

type Worker = {
  process: ChildProcessWithoutNullStreams;
  ready: Promise<void>;
  buffer: Buffer;
  pending?: { id: number; finish: (error?: Error, wav?: Buffer) => void };
};

export class SherpaTtsService {
  private worker?: Worker;
  private requests = Promise.resolve();
  private nextId = 0;

  private start(): Worker {
    if (this.worker) return this.worker;
    const python = voicePythonExecutable();
    const script = path.join(projectRootDir, "apps/api/scripts/sherpa_tts_server.py");
    const proc = spawn(python, ["-I", script], { env: pythonEnvironment(python), windowsHide: true });
    let markReady!: () => void;
    let rejectReady!: (error: Error) => void;
    const ready = new Promise<void>((resolve, reject) => { markReady = resolve; rejectReady = reject; });
    const worker: Worker = { process: proc, ready, buffer: Buffer.alloc(0) };
    this.worker = worker;
    let initialized = false;
    const startupTimer = setTimeout(() => stop(new Error("TTS 模型加载超时")), 30_000);

    const stop = (error: Error) => {
      clearTimeout(startupTimer);
      if (this.worker !== worker) return;
      this.worker = undefined;
      rejectReady(error);
      worker.pending?.finish(error);
      proc.kill();
    };
    proc.on("error", stop);
    proc.on("exit", () => stop(new Error("TTS 进程退出")));
    proc.stdin.on("error", stop);
    proc.stderr.on("data", (data: Buffer) => console.error("[TTS Python]", data.toString().trim().slice(0, 500)));
    proc.stdout.on("data", (data: Buffer) => {
      if (this.worker !== worker) return;
      worker.buffer = Buffer.concat([worker.buffer, data]);
      if (!initialized) {
        if (worker.buffer.length < 5) return;
        if (worker.buffer.toString("ascii", 0, 5) !== "READY") {
          stop(new Error("TTS 启动协议错误"));
          return;
        }
        worker.buffer = worker.buffer.subarray(5);
        initialized = true;
        clearTimeout(startupTimer);
        markReady();
      }
      if (worker.buffer.length === 0) return;
      if (!worker.pending) return stop(new Error("收到无对应请求的 TTS 响应"));
      if (worker.buffer.length < 8) return;
      const id = worker.buffer.readUInt32LE(0);
      const size = worker.buffer.readUInt32LE(4);
      if (id !== worker.pending.id || size > 16 * 1024 ** 2 || worker.buffer.length > size + 8) {
        return stop(new Error("TTS 请求关联或响应大小无效"));
      }
      if (worker.buffer.length < size + 8) return;
      const wav = worker.buffer.subarray(8);
      worker.buffer = Buffer.alloc(0);
      if (size === 0) worker.pending.finish(new Error("TTS 合成失败"));
      else worker.pending.finish(undefined, wav);
    });
    return worker;
  }

  private async send(text: string): Promise<Buffer> {
    const worker = this.start();
    await worker.ready;
    if (this.worker !== worker) throw new Error("TTS 进程已退出");
    const id = this.nextId = (this.nextId + 1) >>> 0;
    const payload = Buffer.from(text, "utf8");
    const header = Buffer.alloc(8);
    header.writeUInt32LE(id, 0);
    header.writeUInt32LE(payload.length, 4);
    return new Promise<Buffer>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.worker = undefined;
        worker.process.kill();
        worker.pending?.finish(new Error("TTS 合成超时"));
      }, 60_000);
      worker.pending = { id, finish: (error, wav) => {
        clearTimeout(timer);
        worker.pending = undefined;
        if (error) reject(error);
        else resolve(wav!);
      } };
      worker.process.stdin.write(Buffer.concat([header, payload]));
    });
  }

  async warmup() {
    await this.start().ready;
  }

  async synthesize(text: string): Promise<Buffer> {
    const trimmed = text.trim().slice(0, 500);
    if (!trimmed) throw new Error("合成文本为空");
    return runModel("tts", () => {
      const request = this.requests.then(() => this.send(trimmed));
      this.requests = request.then(() => undefined, () => undefined);
      return request;
    });
  }
}

export const ttsService = new SherpaTtsService();
