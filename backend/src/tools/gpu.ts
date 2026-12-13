import {
  DEMO_RAW_FIXTURES,
  ToolResult,
  executeAllowListedBinary,
  isDemoMode,
  resolveAllowedBinary,
} from "./executor.js";
import { getWindowsGpuInfo } from "./windows.js";

export interface GpuDevice {
  pciSlot: string;
  deviceClass: string;
  description: string;
  vendor: string;
  pciId: string | null;
  kernelDriverInUse: string | null;
  kernelModules: string[];
  vramTotalMiB?: number | null;
  vramUsedMiB?: number | null;
  driverVersion?: string | null;
  temperatureC?: number | null;
}

export interface GpuInfo {
  gpus: GpuDevice[];
  gpuCount: number;
}

const GPU_CLASS_RE = /^(VGA compatible controller|3D controller|Display controller)/i;

function inferVendor(description: string): string {
  const lower = description.toLowerCase();
  if (lower.includes("nvidia")) return "NVIDIA";
  if (lower.includes("amd") || lower.includes("ati") || lower.includes("radeon")) return "AMD";
  if (lower.includes("intel")) return "Intel";
  return "Unknown";
}

/**
 * Parses `lspci -nnk` output and extracts VGA/3D/Display controllers + kernel drivers.
 */
export function parseLspciGpuOutput(stdout: string): GpuDevice[] {
  const gpus: GpuDevice[] = [];
  let current: GpuDevice | null = null;

  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;

    // Top-level PCI device line starts without leading whitespace: "01:00.0 VGA compatible controller ..."
    if (!/^\s/.test(line)) {
      if (current) {
        gpus.push(current);
        current = null;
      }

      const match = line.match(/^([0-9a-fA-F:.]+)\s+([^:]+):\s+(.+)$/);
      if (!match) continue;

      const pciSlot = match[1];
      const rawClass = match[2].replace(/\s*\[[0-9a-fA-F]+\]$/, "").trim();
      if (!GPU_CLASS_RE.test(rawClass)) continue;

      const description = match[3].trim();
      const pciIdMatch = description.match(/\[([0-9a-fA-F]{4}:[0-9a-fA-F]{4})\]/);

      current = {
        pciSlot,
        deviceClass: rawClass,
        description,
        vendor: inferVendor(description),
        pciId: pciIdMatch ? pciIdMatch[1] : null,
        kernelDriverInUse: null,
        kernelModules: [],
      };
    } else if (current) {
      const driverMatch = line.match(/^\s+Kernel driver in use:\s*(.+)$/i);
      if (driverMatch) {
        current.kernelDriverInUse = driverMatch[1].trim();
        continue;
      }
      const modulesMatch = line.match(/^\s+Kernel modules:\s*(.+)$/i);
      if (modulesMatch) {
        current.kernelModules = modulesMatch[1]
          .split(",")
          .map((m) => m.trim())
          .filter(Boolean);
      }
    }
  }

  if (current) gpus.push(current);
  return gpus;
}

export interface NvidiaSmiRow {
  name: string;
  memoryTotalMiB: number | null;
  memoryUsedMiB: number | null;
  driverVersion: string | null;
  temperatureC: number | null;
}

export function parseNvidiaSmiOutput(stdout: string): NvidiaSmiRow[] {
  const rows: NvidiaSmiRow[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(",").map((p) => p.trim());
    if (parts.length < 5) continue;
    const total = Number.parseInt(parts[1], 10);
    const used = Number.parseInt(parts[2], 10);
    const temp = Number.parseInt(parts[4], 10);
    rows.push({
      name: parts[0],
      memoryTotalMiB: Number.isFinite(total) ? total : null,
      memoryUsedMiB: Number.isFinite(used) ? used : null,
      driverVersion: parts[3] || null,
      temperatureC: Number.isFinite(temp) ? temp : null,
    });
  }
  return rows;
}

function mergeNvidiaDetails(gpus: GpuDevice[], smiRows: NvidiaSmiRow[]): GpuDevice[] {
  let smiIdx = 0;
  return gpus.map((gpu) => {
    if (gpu.vendor !== "NVIDIA" || smiIdx >= smiRows.length) return gpu;
    const row = smiRows[smiIdx++];
    return {
      ...gpu,
      vramTotalMiB: row.memoryTotalMiB,
      vramUsedMiB: row.memoryUsedMiB,
      driverVersion: row.driverVersion,
      temperatureC: row.temperatureC,
    };
  });
}

export async function getGpuInfo(): Promise<ToolResult<GpuInfo>> {
  const start = Date.now();

  if (isDemoMode()) {
    const gpus = mergeNvidiaDetails(
      parseLspciGpuOutput(DEMO_RAW_FIXTURES.lspciGpu),
      parseNvidiaSmiOutput(DEMO_RAW_FIXTURES.nvidiaSmi)
    );
    return {
      toolName: "get_gpu_info",
      status: "ok",
      source: "lspci -nnk + nvidia-smi (demo fixture)",
      data: { gpus, gpuCount: gpus.length },
      durationMs: Date.now() - start,
    };
  }

  if (process.platform === "win32") {
    return getWindowsGpuInfo();
  }

  if (!(await resolveAllowedBinary("lspci"))) {
    return {
      toolName: "get_gpu_info",
      status: "unavailable",
      source: "none",
      data: { gpus: [], gpuCount: 0 },
      error: "`lspci` binary was not found on this system (usually provided by `pciutils`).",
      durationMs: Date.now() - start,
    };
  }

  try {
    const lspciRes = await executeAllowListedBinary("lspci", ["-nnk"]);
    let gpus = parseLspciGpuOutput(lspciRes.stdout);
    let source = "lspci -nnk";

    if (gpus.some((g) => g.vendor === "NVIDIA") && (await resolveAllowedBinary("nvidia-smi"))) {
      try {
        const smiRes = await executeAllowListedBinary("nvidia-smi", [
          "--query-gpu=name,memory.total,memory.used,driver_version,temperature.gpu",
          "--format=csv,noheader,nounits",
        ]);
        gpus = mergeNvidiaDetails(gpus, parseNvidiaSmiOutput(smiRes.stdout));
        source = "lspci -nnk + nvidia-smi";
      } catch {
        // nvidia-smi optional enrichment failure is non-fatal
      }
    }

    return {
      toolName: "get_gpu_info",
      status: "ok",
      source,
      data: { gpus, gpuCount: gpus.length },
      durationMs: Date.now() - start,
    };
  } catch (err) {
    return {
      toolName: "get_gpu_info",
      status: "error",
      source: "lspci",
      data: { gpus: [], gpuCount: 0 },
      error: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - start,
    };
  }
}
