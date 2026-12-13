import {
  DEMO_RAW_FIXTURES,
  ToolResult,
  executeAllowListedBinary,
  isDemoMode,
  readSafeSysFile,
  resolveAllowedBinary,
} from "./executor.js";
import { getWindowsCpuInfo } from "./windows.js";

export interface CpuInfo {
  modelName: string | null;
  architecture: string | null;
  vendorId: string | null;
  sockets: number | null;
  physicalCores: number | null;
  logicalCpus: number | null;
  threadsPerCore: number | null;
  maxMhz: number | null;
  minMhz: number | null;
  virtualization: string | null;
  caches: Record<string, string>;
}

function toIntOrNull(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Number.parseInt(value.trim(), 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function toFloatOrNull(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Number.parseFloat(value.trim());
  return Number.isFinite(parsed) ? Math.round(parsed * 100) / 100 : null;
}

/**
 * Parses `lscpu -J` JSON or classic `lscpu` key:value output into normalized CPU info.
 */
export function parseLscpuOutput(stdout: string): CpuInfo {
  const fields = new Map<string, string>();
  const trimmed = stdout.trim();

  if (trimmed.startsWith("{")) {
    const parsed = JSON.parse(trimmed) as {
      lscpu?: Array<{ field?: string; data?: string }>;
    };
    for (const entry of parsed.lscpu ?? []) {
      if (entry.field && entry.data !== undefined) {
        fields.set(entry.field.replace(/:$/, "").trim(), String(entry.data).trim());
      }
    }
  } else {
    for (const line of stdout.split(/\r?\n/)) {
      const idx = line.indexOf(":");
      if (idx === -1) continue;
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim();
      if (key) fields.set(key, val);
    }
  }

  const sockets = toIntOrNull(fields.get("Socket(s)"));
  const coresPerSocket = toIntOrNull(fields.get("Core(s) per socket"));
  const physicalCores =
    sockets !== null && coresPerSocket !== null ? sockets * coresPerSocket : coresPerSocket;

  const caches: Record<string, string> = {};
  for (const [key, val] of fields.entries()) {
    if (key.toLowerCase().includes("cache")) {
      caches[key] = val;
    }
  }

  return {
    modelName: fields.get("Model name") ?? null,
    architecture: fields.get("Architecture") ?? null,
    vendorId: fields.get("Vendor ID") ?? null,
    sockets,
    physicalCores,
    logicalCpus: toIntOrNull(fields.get("CPU(s)")),
    threadsPerCore: toIntOrNull(fields.get("Thread(s) per core")),
    maxMhz: toFloatOrNull(fields.get("CPU max MHz")),
    minMhz: toFloatOrNull(fields.get("CPU min MHz")),
    virtualization: fields.get("Virtualization") ?? null,
    caches,
  };
}

/**
 * Fallback parser for `/proc/cpuinfo` when `lscpu` is unavailable.
 */
export function parseProcCpuinfo(content: string): CpuInfo {
  const blocks = content
    .trim()
    .split(/\r?\n\s*\r?\n/)
    .filter(Boolean);

  let modelName: string | null = null;
  let vendorId: string | null = null;
  const physicalIds = new Set<string>();
  const coreIds = new Set<string>();

  for (const block of blocks) {
    const kv = new Map<string, string>();
    for (const line of block.split(/\r?\n/)) {
      const idx = line.indexOf(":");
      if (idx === -1) continue;
      kv.set(line.slice(0, idx).trim(), line.slice(idx + 1).trim());
    }
    if (!modelName && kv.get("model name")) modelName = kv.get("model name") ?? null;
    if (!vendorId && kv.get("vendor_id")) vendorId = kv.get("vendor_id") ?? null;
    const physId = kv.get("physical id") ?? "0";
    const coreId = kv.get("core id");
    physicalIds.add(physId);
    if (coreId !== undefined) coreIds.add(`${physId}:${coreId}`);
  }

  const logicalCpus = blocks.length || null;
  const physicalCores = coreIds.size > 0 ? coreIds.size : null;

  return {
    modelName,
    architecture: process.arch || null,
    vendorId,
    sockets: physicalIds.size || null,
    physicalCores,
    logicalCpus,
    threadsPerCore:
      logicalCpus && physicalCores ? Math.round(logicalCpus / physicalCores) : null,
    maxMhz: null,
    minMhz: null,
    virtualization: null,
    caches: {},
  };
}

export async function getCpuInfo(): Promise<ToolResult<CpuInfo>> {
  const start = Date.now();

  if (isDemoMode()) {
    return {
      toolName: "get_cpu_info",
      status: "ok",
      source: "lscpu -J (demo fixture)",
      data: parseLscpuOutput(DEMO_RAW_FIXTURES.lscpuJson),
      durationMs: Date.now() - start,
    };
  }

  if (process.platform === "win32") {
    return getWindowsCpuInfo();
  }

  const lscpuPath = await resolveAllowedBinary("lscpu");
  if (lscpuPath) {
    try {
      const res = await executeAllowListedBinary("lscpu", ["-J"]);
      return {
        toolName: "get_cpu_info",
        status: "ok",
        source: "lscpu -J",
        data: parseLscpuOutput(res.stdout),
        durationMs: Date.now() - start,
      };
    } catch {
      // Older util-linux versions may lack -J; retry plain lscpu
      try {
        const res = await executeAllowListedBinary("lscpu", []);
        return {
          toolName: "get_cpu_info",
          status: "ok",
          source: "lscpu",
          data: parseLscpuOutput(res.stdout),
          durationMs: Date.now() - start,
        };
      } catch {
        // Fall through to /proc/cpuinfo
      }
    }
  }

  try {
    const procContent = await readSafeSysFile("/proc/cpuinfo");
    return {
      toolName: "get_cpu_info",
      status: "partial",
      source: "/proc/cpuinfo",
      data: parseProcCpuinfo(procContent),
      warnings: ["lscpu binary not available; fell back to /proc/cpuinfo (cache/frequency bounds omitted)."],
      durationMs: Date.now() - start,
    };
  } catch (err) {
    return {
      toolName: "get_cpu_info",
      status: "unavailable",
      source: "none",
      data: {
        modelName: null,
        architecture: null,
        vendorId: null,
        sockets: null,
        physicalCores: null,
        logicalCpus: null,
        threadsPerCore: null,
        maxMhz: null,
        minMhz: null,
        virtualization: null,
        caches: {},
      },
      error: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - start,
    };
  }
}
