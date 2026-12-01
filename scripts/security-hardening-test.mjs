import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { isolatedStore, projectRoot } from "./stage2-test-support.mjs";
import { validateGuidance } from "../apps/api/dist/services/agricultureGuidance.js";
import { pythonEnvironment } from "../apps/api/dist/config/pythonEnvironment.js";
import { withYoloAssets } from "../apps/api/dist/services/yoloAssets.js";
import { RecordRetention } from "../apps/api/dist/services/recordRetention.js";

const { prisma, users, databasePath } = await isolatedStore();
const [admin, user] = users;
const temp = path.dirname(databasePath);
const uploads = path.join(temp, "uploads");
let api;
let modelCalls = 0;
const model = createServer((_req, res) => {
  modelCalls += 1;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ choices: [{ message: { content: "invalid product JSON" } }] }));
});

async function open(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

async function waitUntilReady(url, child) {
  const deadline = Date.now() + 15_000;
  do {
    if (child.exitCode !== null) throw new Error(`API exited with ${child.exitCode}`);
    if (await fetch(url, { signal: AbortSignal.timeout(500) }).then((res) => res.ok, () => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  throw new Error("API failed to become ready");
}

try {
  const evidence = [{ index: 1, content: "典型特征为叶片上的黄褐色斑点。" }];
  const candidate = { rule: "leaves", source: 1, quote: "叶片上的黄褐色斑点" };
  const answer = validateGuidance(JSON.stringify({ items: [candidate] }), evidence);
  assert.deepEqual(answer?.citations, [1]);
  assert.match(answer.answer, /记录叶片/);
  for (const item of [{ ...candidate, source: 2 }, { ...candidate, quote: "伪造的黄褐色斑点" },
    { ...candidate, text: "伪造的自由建议" }]) {
    assert.equal(validateGuidance(JSON.stringify({ items: [item] }), evidence), undefined);
  }

  process.env.AUTH_SECRET = "isolated-test-secret-at-least-32-characters";
  const python = process.env.SECURITY_TEST_PYTHON;
  assert.equal(pythonEnvironment(python ?? "python").AUTH_SECRET, undefined);
  const modelPath = path.join(projectRoot, "apps/api/models/corn_disease_best.pt");
  const scripts = path.join(projectRoot, "apps/api/scripts");
  const imageScript = path.join(scripts, "yolo_inference.py");
  const videoScript = path.join(scripts, "yolo_video_diagnosis.py");
  const badScript = path.join(temp, "unverified.py");
  await writeFile(badScript, "# test only\n");
  await assert.rejects(withYoloAssets(modelPath, badScript, undefined, () => assert.fail("unverified asset opened")), /校验失败/);
  await withYoloAssets(modelPath, imageScript, videoScript, async (assets) => {
    assert.notEqual(assets.model, modelPath);
    assert.deepEqual(await readFile(assets.script), await readFile(videoScript));
  });

  const expired = await prisma.knowledgeRetrievalLog.create({
    data: { query: "expired", topK: 1, minScore: 0.2, results: [], status: "success", createdAt: new Date("2000-01-01") },
  });
  await new RecordRetention(prisma).expire();
  assert.equal(await prisma.knowledgeRetrievalLog.count({ where: { id: expired.id } }), 0);

  const greenhouse = await prisma.greenhouse.create({
    data: { ownerId: admin.id, name: "管理员自定义棚", location: "隔离验证" },
  });
  await prisma.device.create({ data: {
    greenhouseId: greenhouse.id, name: "隔离验证设备", deviceType: "ventilation", status: "online",
  } });
  const modelPort = await open(model);
  const holder = createServer();
  const port = await open(holder);
  await new Promise((resolve) => holder.close(resolve));
  const base = `http://127.0.0.1:${port}/api`;
  const modelBase = `http://127.0.0.1:${modelPort}/v1`;
  api = spawn(process.execPath, ["apps/api/dist/server.js"], {
    cwd: projectRoot,
    windowsHide: true,
    env: {
      ...process.env, API_PORT: String(port), API_BIND_HOST: "127.0.0.1", API_TRUSTED_PROXIES: "127.0.0.1",
      HTTPS_ENABLED: "false", UPLOAD_DIR: uploads, DATABASE_URL: `file:${databasePath.replaceAll("\\", "/")}`,
      DATA_RETENTION_ENABLED: "false", UPLOAD_USER_MIB: "11", UPLOAD_TOTAL_MIB: "128", UPLOAD_DISK_FREE_MIB: "1",
      ADMIN_INVITE_CODE: "isolated-test-invite", LLM_PROVIDER: "ollama", OLLAMA_BASE_URL: modelBase,
      DEEPSEEK_BASE_URL: modelBase, DEEPSEEK_API_KEY: "isolated-fake-key",
      MODEL_LLM_USER_DAILY: "2", MODEL_LLM_GLOBAL_DAILY: "10", MODEL_LLM_CONCURRENCY: "1",
      PYTHON_EXEC: python ?? "agri-test-python-disabled", PYTHON_ENV_PATH: "",
      YOLO_CONFIG_DIR: path.join(temp, "yolo"), YOLO_MODEL_PATH: modelPath, YOLO_SCRIPT_PATH: imageScript,
    },
    stdio: ["ignore", "inherit", "inherit"],
  });
  await waitUntilReady(`${base}/health`, api);
  const login = (identity, password, clientIp) => fetch(`${base}/auth/login`, {
    method: "POST",
    signal: AbortSignal.timeout(15_000),
    headers: { "Content-Type": "application/json", "X-Forwarded-For": clientIp },
    body: JSON.stringify({ identifier: identity.email, password }),
  });
  for (let attempt = 0; attempt < 5; attempt += 1) {
    assert.equal((await login(user, "isolated-invalid-password", "192.0.2.10")).status, 401);
  }
  assert.equal((await login(user, user.password, "192.0.2.10")).status, 429);
  const authenticated = await login(user, user.password, "192.0.2.11");
  assert.equal(authenticated.status, 200, "A separate proxy client retains its login budget");
  const { token } = await authenticated.json();
  const apiCall = (route, options = {}) => fetch(`${base}${route}`, {
    signal: AbortSignal.timeout(15_000),
    ...options,
    headers: { Authorization: `Bearer ${token}`, ...options.headers },
  });
  assert.ok((await (await apiCall("/greenhouses")).json()).every((item) => item.id !== greenhouse.id));
  assert.deepEqual(await (await apiCall("/devices")).json(), []);
  for (const route of ["/sensors", "/dashboard/environment", "/sensor-data/realtime", "/sensor-data/history", "/sensor-data/anomalies"]) {
    assert.equal((await apiCall(`${route}?greenhouseId=${greenhouse.id}`)).status, 404);
  }
  const sample = await readFile(path.join(projectRoot, "apps/web/public/backgrounds/corn-bg.jpg"));
  const patrol = (greenhouseId, image = sample) => {
    const body = new FormData();
    body.set("greenhouseId", greenhouseId);
    body.set("image", new Blob([image], { type: "image/jpeg" }), "sample.jpg");
    return apiCall("/patrols", { method: "POST", body });
  };
  assert.equal((await patrol(greenhouse.id)).status, 404);
  assert.deepEqual(await readdir(uploads), [".staging"], "Rejected upload is removed");
  assert.equal(sample.length > 1024 ** 2 / 3 && sample.length < 1024 ** 2 / 2, true);
  const savedResponse = await patrol("demo-gh-1");
  assert.equal(savedResponse.status, 200);
  const saved = await savedResponse.json();
  assert.ok(await (await apiCall("/patrols")).json().then((rows) => rows.some((row) => row.id === saved.id)));
  assert.equal((await patrol("demo-gh-1")).status, 200);
  assert.equal((await patrol("demo-gh-1")).status, 200);
  assert.equal((await patrol("demo-gh-1")).status, 413, "Quota counts earlier files before allowing a new upload");
  assert.equal((await apiCall(`/patrols/${saved.id}`, { method: "DELETE" })).status, 204);
  const media = saved.imageUrl.split("?")[0].split("/").pop();
  assert.equal(existsSync(path.join(uploads, media)), false);
  assert.equal((await patrol("demo-gh-1")).status, 200, "Deleting a record frees personal storage");

  const product = await apiCall("/products", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "玉米", category: "粮食", origin: "测试" }),
  });
  assert.equal(product.status, 429);
  assert.equal(modelCalls, 2, "Each provider retry is charged to the caller");
  console.log("Passed proxy login, greenhouse access, upload quotas, record deletion and model retry charges.");

  if (python) {
    const audio = (message) => apiCall("/tts", {
      signal: AbortSignal.timeout(75_000),
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: message }),
    }).then(async (res) => {
      assert.equal(res.status, 200, await res.clone().text().then((text) => text.slice(0, 100)));
      return Buffer.from(await res.arrayBuffer());
    });
    const [first, second] = await Promise.all([audio("你好"), audio("温室当前湿度正常，请记录巡检结果。")]);
    assert.equal(first.toString("ascii", 0, 4), "RIFF");
    assert.equal(second.toString("ascii", 0, 4), "RIFF");
    assert.notDeepEqual(first, second);
    console.log("Passed paired TTS requests.");
    process.env.PYTHON_EXEC = python;
    process.env.YOLO_CONFIG_DIR = path.join(temp, "yolo");
    const { YoloDiagnosisService } = await import("../apps/api/dist/services/yoloDiagnosisService.js");
    const yolo = new YoloDiagnosisService();
    const sampleFile = path.join(temp, "sample.jpg");
    await writeFile(sampleFile, sample);
    assert.equal((await yolo.runInference(sampleFile, path.join(temp, "annotated.jpg"))).success, true);
    console.log("Passed verified YOLO image inference.");
    const videoFile = path.join(temp, "sample.avi");
    execFileSync(python, ["-I", "-c", "import cv2,sys,numpy as np; v=cv2.VideoWriter(sys.argv[1],cv2.VideoWriter_fourcc(*'MJPG'),10,(160,120)); [v.write(np.full((120,160,3),128,dtype=np.uint8)) for _ in range(12)]; v.release()", videoFile], {
      env: pythonEnvironment(python), windowsHide: true,
    });
    assert.equal((await yolo.runVideoInference(videoFile, path.join(temp, "frames"), 2)).success, true);
  }
  console.log("Security hardening integration tests passed.");
} finally {
  if (api && api.exitCode === null) {
    api.kill();
    await once(api, "exit");
  }
  if (model.listening) await new Promise((resolve) => model.close(resolve));
  await prisma.$disconnect();
  await rm(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
}
