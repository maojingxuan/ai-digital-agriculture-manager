import type {
  AgricultureSnapshot,
  DiagnosisRecord,
  EnvironmentDashboard,
  GreenhouseSummary,
  PatrolReport,
  Product,
  SensorAnomaly,
  SensorHistorySeries,
  SensorSummary,
  KnowledgeChunkItem,
  KnowledgeDocumentPage,
  KnowledgeDocumentSummary,
  KnowledgeSearchResult,
  LlmStatus,
  AuthResponse,
  AuthUser,
  DeviceSummary,
  DeviceCommandSummary,
  DemoRun,
  DemoScenario,
  DemoCommand,
  StartDemoInput,
  VideoDiagnosisRecord,
} from "@agri/shared";

const apiBaseUrl = import.meta.env.VITE_API_BASE_URL ?? "/api";
const authTokenKey = "agri_auth_token";

export const authToken = {
  get: () =>
    sessionStorage.getItem(authTokenKey) ?? localStorage.getItem(authTokenKey),
  set: (token: string, persistent = false) => {
    sessionStorage.removeItem(authTokenKey);
    localStorage.removeItem(authTokenKey);
    (persistent ? localStorage : sessionStorage).setItem(authTokenKey, token);
  },
  clear: () => {
    sessionStorage.removeItem(authTokenKey);
    localStorage.removeItem(authTokenKey);
  },
};

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const headers = new Headers(options?.headers);
  if (!(options?.body instanceof FormData))
    headers.set("Content-Type", "application/json");
  const token = authToken.get();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(`${apiBaseUrl}${path}`, {
    ...options,
    headers,
  });

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      message?: string;
    } | null;
    if (response.status === 401 && path !== "/auth/login") {
      authToken.clear();
      window.dispatchEvent(new Event("agri:unauthorized"));
    }
    throw new Error(body?.message ?? `请求失败：${response.status}`);
  }

  return response.status === 204 ? undefined as T : response.json() as Promise<T>;
}

export const api = {
  login: (identifier: string, password: string, rememberPassword = false) =>
    request<AuthResponse>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ identifier, password, rememberPassword }),
    }),
  register: (
    name: string,
    identifier: string,
    password: string,
    role?: "admin" | "user",
    adminCode?: string,
  ) =>
    request<AuthResponse>("/auth/register", {
      method: "POST",
      body: JSON.stringify({ name, identifier, password, role, adminCode }),
    }),
  getCurrentUser: () => request<AuthUser>("/auth/me"),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ success: boolean; message: string }>("/auth/change-password", {
      method: "POST",
      body: JSON.stringify({ currentPassword, newPassword }),
    }),
  getAgricultureData: () =>
    request<AgricultureSnapshot>("/agriculture-data/current"),
  listGreenhouses: (signal?: AbortSignal) =>
    request<GreenhouseSummary[]>("/greenhouses", { signal }),
  createGreenhouse: (data: {
    name: string;
    location?: string;
    area?: number;
    adminPassword: string;
  }) =>
    request<GreenhouseSummary>("/greenhouses", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  deleteGreenhouse: (id: string, adminPassword: string) =>
    request<{ success: boolean }>(`/greenhouses/${id}`, {
      method: "DELETE",
      body: JSON.stringify({ adminPassword }),
    }),
  listSensors: (greenhouseId: string) =>
    request<SensorSummary[]>(`/sensors?greenhouseId=${greenhouseId}`),
  getRealtimeSensorData: (greenhouseId: string) =>
    request<AgricultureSnapshot>(
      `/sensor-data/realtime?greenhouseId=${greenhouseId}`,
    ),
  getSensorHistory: (greenhouseId: string, hours = 24) =>
    request<SensorHistorySeries[]>(
      `/sensor-data/history?greenhouseId=${greenhouseId}&hours=${hours}`,
    ),
  getSensorAnomalies: (greenhouseId: string, hours = 24) =>
    request<SensorAnomaly[]>(
      `/sensor-data/anomalies?greenhouseId=${greenhouseId}&hours=${hours}`,
    ),
  getEnvironmentDashboard: (greenhouseId: string) =>
    request<EnvironmentDashboard>(
      `/dashboard/environment?greenhouseId=${greenhouseId}`,
    ),
  sendAgentMessage: (message: string, signal?: AbortSignal) =>
    request<{
      id: string;
      role: "assistant";
      content: string;
      createdAt: string;
    }>("/agent/chat", {
      method: "POST",
      body: JSON.stringify({ message }),
      signal,
    }),
  createDiagnosis: (formData: FormData) =>
    request<DiagnosisRecord>("/diagnosis", {
      method: "POST",
      body: formData,
    }),
  diagnoseVideo: (formData: FormData) =>
    request<VideoDiagnosisRecord>("/diagnosis/video", {
      method: "POST",
      body: formData,
    }),
  listDiagnosis: () => request<DiagnosisRecord[]>("/diagnosis"),
  deleteDiagnosis: (id: string) => request<void>(`/diagnosis/${encodeURIComponent(id)}`, { method: "DELETE" }),
  createPatrol: (formData: FormData) =>
    request<PatrolReport>("/patrols", {
      method: "POST",
      body: formData,
    }),
  listPatrols: () => request<PatrolReport[]>("/patrols"),
  deletePatrol: (id: string) => request<void>(`/patrols/${encodeURIComponent(id)}`, { method: "DELETE" }),
  getDemoScenarios: (signal?: AbortSignal) =>
    request<DemoScenario[]>("/patrol-demo/scenarios", { signal }),
  getCurrentDemo: (signal?: AbortSignal) =>
    request<DemoRun | null>("/patrol-demo/current", { signal }),
  getDemoRun: (id: string, signal?: AbortSignal) =>
    request<DemoRun>(`/patrol-demo/runs/${encodeURIComponent(id)}`, { signal }),
  startDemo: (payload: StartDemoInput, signal?: AbortSignal) =>
    request<DemoRun>("/patrol-demo/runs", {
      method: "POST",
      body: JSON.stringify(payload),
      signal,
    }),
  commandDemo: (id: string, command: DemoCommand, signal?: AbortSignal) =>
    request<DemoRun>(`/patrol-demo/runs/${encodeURIComponent(id)}/command`, {
      method: "POST",
      body: JSON.stringify({ command }),
      signal,
    }),
  reviewDemo: (id: string, signal?: AbortSignal) =>
    request<DemoRun>(`/patrol-demo/runs/${encodeURIComponent(id)}/review`, {
      method: "POST",
      body: JSON.stringify({ confirmed: true }),
      signal,
    }),
  listProducts: () => request<Product[]>("/products"),
  createProduct: (
    payload: Pick<
      Product,
      | "name"
      | "category"
      | "origin"
      | "harvestTime"
      | "cultivationMethod"
      | "traceabilityInfo"
    >,
  ) =>
    request<Product>("/products", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  deleteProducts: (ids: string[]) =>
    request<{ deleted: number }>("/products", {
      method: "DELETE",
      body: JSON.stringify({ ids }),
    }),
  listDevices: () => request<DeviceSummary[]>("/devices"),
  listDeviceCommands: () => request<DeviceCommandSummary[]>("/device-commands"),
  controlDevice: (deviceId: string, command: string) =>
    request<DeviceCommandSummary>(`/devices/${deviceId}/commands`, {
      method: "POST",
      body: JSON.stringify({ command, confirmExecution: true }),
    }),
  listKnowledgeDocuments: (params?: {
    page?: number;
    pageSize?: number;
    category?: string;
    search?: string;
    dateFrom?: string;
    dateTo?: string;
    sourceType?: string;
    source?: string;
    sortBy?: "newest" | "oldest";
  }) => {
    const query = new URLSearchParams();
    if (params?.page) query.set("page", String(params.page));
    if (params?.pageSize) query.set("pageSize", String(params.pageSize));
    if (params?.category) query.set("category", params.category);
    if (params?.search) query.set("search", params.search);
    if (params?.dateFrom) query.set("dateFrom", params.dateFrom);
    if (params?.dateTo) query.set("dateTo", params.dateTo);
    if (params?.sourceType) query.set("sourceType", params.sourceType);
    if (params?.source) query.set("source", params.source);
    if (params?.sortBy) query.set("sortBy", params.sortBy);
    const qs = query.toString();
    return request<KnowledgeDocumentPage>(
      `/knowledge/documents${qs ? `?${qs}` : ""}`,
    );
  },
  getKnowledgeDocumentDetail: (id: string) =>
    request<KnowledgeDocumentSummary & { chunks: KnowledgeChunkItem[] }>(
      `/knowledge/documents/${id}`,
    ),
  uploadKnowledgeFile: (formData: FormData) =>
    request<KnowledgeDocumentSummary>("/knowledge/upload", {
      method: "POST",
      body: formData,
    }),
  createKnowledgeDocument: (payload: {
    title: string;
    category: string;
    content: string;
  }) =>
    request<KnowledgeDocumentSummary>("/knowledge/documents", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  deleteKnowledgeDocument: (id: string) =>
    request<{ success: boolean; message: string }>(
      `/knowledge/documents/${id}`,
      {
        method: "DELETE",
      },
    ),
  searchKnowledge: (query: string, topK = 5, minScore = 0.16) =>
    request<KnowledgeSearchResult[]>(
      `/knowledge/search?query=${encodeURIComponent(query)}&topK=${topK}&minScore=${minScore}`,
    ),
  getLlmStatus: (signal?: AbortSignal) =>
    request<LlmStatus>("/llm/status", { signal }),
  setLlmProvider: (provider: "ollama" | "deepseek") =>
    request<LlmStatus>("/llm/provider", {
      method: "PUT",
      body: JSON.stringify({ provider }),
    }),

  /** 离线 TTS：返回 wav Blob */
  synthesizeSpeech: async (
    text: string,
    signal?: AbortSignal,
  ): Promise<Blob> => {
    const headers = new Headers();
    const token = authToken.get();
    if (token) headers.set("Authorization", `Bearer ${token}`);
    headers.set("Content-Type", "application/json");
    const resp = await fetch(`${apiBaseUrl}/tts`, {
      method: "POST",
      headers,
      body: JSON.stringify({ text }),
      signal,
    });
    if (!resp.ok) {
      const body = (await resp.json().catch(() => null)) as { message?: string } | null;
      throw new Error(body?.message ?? `语音合成失败：${resp.status}`);
    }
    return resp.blob();
  },

  /** 离线语音识别：上传 16kHz 单声道 WAV，返回识别文本 */
  recognizeSpeech: async (wav: Blob, signal?: AbortSignal): Promise<string> => {
    const headers = new Headers();
    const token = authToken.get();
    if (token) headers.set("Authorization", `Bearer ${token}`);
    headers.set("Content-Type", "audio/wav");
    const resp = await fetch(`${apiBaseUrl}/asr`, {
      method: "POST",
      headers,
      body: wav,
      signal,
    });
    if (!resp.ok) {
      const body = (await resp.json().catch(() => null)) as { message?: string } | null;
      throw new Error(body?.message ?? `语音识别失败：${resp.status}`);
    }
    const data = (await resp.json()) as { text?: string };
    return (data.text ?? "").trim();
  },
};
