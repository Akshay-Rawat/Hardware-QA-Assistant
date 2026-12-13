import { ToolSchemaDefinition } from "../config/gemini.js";
import { getCpuInfo } from "./cpu.js";
import {
  ArgRule,
  SystemCapabilities,
  ToolResult,
  ToolValidationError,
  validateToolArgs,
} from "./executor.js";
import { getGpuInfo } from "./gpu.js";
import { getMemorySummary, getMemoryTopology } from "./memory.js";
import { getStorageDevices } from "./storage.js";

export interface RegisteredTool {
  name: string;
  declaration: ToolSchemaDefinition;
  argRules: Record<string, ArgRule>;
  isAvailable: (caps: SystemCapabilities) => boolean;
  execute: (args: Record<string, unknown>) => Promise<ToolResult<unknown>>;
}

export const TOOL_REGISTRY: Record<string, RegisteredTool> = {
  get_cpu_info: {
    name: "get_cpu_info",
    declaration: {
      name: "get_cpu_info",
      description:
        "Inspects host CPU model, architecture, sockets, physical cores, logical threads, clock speeds, caches, and virtualization support using `lscpu` or `/proc/cpuinfo`.",
      parameters: {
        type: "OBJECT",
        properties: {},
        required: [],
      },
    },
    argRules: {},
    isAvailable: (caps) =>
      caps.demoMode ||
      caps.platform === "win32" ||
      Boolean(caps.binaries.lscpu) ||
      caps.procReadable.cpuinfo,
    execute: () => getCpuInfo(),
  },
  get_memory_summary: {
    name: "get_memory_summary",
    declaration: {
      name: "get_memory_summary",
      description:
        "Inspects live OS RAM and swap totals, used, free, and available memory using `free -b` or `/proc/meminfo` (unprivileged).",
      parameters: {
        type: "OBJECT",
        properties: {},
        required: [],
      },
    },
    argRules: {},
    isAvailable: (caps) =>
      caps.demoMode ||
      caps.platform === "win32" ||
      Boolean(caps.binaries.free) ||
      caps.procReadable.meminfo,
    execute: () => getMemorySummary(),
  },
  get_memory_topology: {
    name: "get_memory_topology",
    declaration: {
      name: "get_memory_topology",
      description:
        "Inspects physical RAM slots, installed modules (capacity, DDR type, speed, form factor), free slots, maximum motherboard RAM capacity, and RAM upgrade headroom using `dmidecode -t memory` (falls back to `/proc/meminfo` if unprivileged).",
      parameters: {
        type: "OBJECT",
        properties: {
          include_empty_slots: {
            type: "BOOLEAN",
            description: "Whether to include empty/unpopulated DIMM slots in the slot list.",
          },
        },
        required: [],
      },
    },
    argRules: {
      include_empty_slots: { type: "boolean", default: true },
    },
    isAvailable: (caps) =>
      caps.demoMode ||
      caps.platform === "win32" ||
      Boolean(caps.binaries.dmidecode) ||
      caps.procReadable.meminfo,
    execute: (args) => getMemoryTopology(args),
  },
  get_storage_devices: {
    name: "get_storage_devices",
    declaration: {
      name: "get_storage_devices",
      description:
        "Inspects physical storage drives and partitions (NVMe vs SATA/USB transport, SSD vs HDD, size, model, mountpoints) using `lsblk -J`.",
      parameters: {
        type: "OBJECT",
        properties: {
          device_name: {
            type: "STRING",
            description:
              "Optional block device name without '/dev/' (e.g. 'nvme0n1', 'sda') to filter to a single disk.",
          },
          include_partitions: {
            type: "BOOLEAN",
            description: "Whether to include partitions under each physical disk.",
          },
        },
        required: [],
      },
    },
    argRules: {
      device_name: {
        type: "string",
        pattern: /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,31}$/,
      },
      include_partitions: { type: "boolean", default: true },
    },
    isAvailable: (caps) =>
      caps.demoMode || caps.platform === "win32" || Boolean(caps.binaries.lsblk),
    execute: (args) => getStorageDevices(args),
  },
  get_gpu_info: {
    name: "get_gpu_info",
    declaration: {
      name: "get_gpu_info",
      description:
        "Inspects integrated and discrete GPUs, PCI IDs, kernel drivers, and NVIDIA VRAM/temperature/driver version (via `lspci -nnk` and optional `nvidia-smi`).",
      parameters: {
        type: "OBJECT",
        properties: {},
        required: [],
      },
    },
    argRules: {},
    isAvailable: (caps) =>
      caps.demoMode || caps.platform === "win32" || Boolean(caps.binaries.lspci),
    execute: () => getGpuInfo(),
  },
};

export function getAvailableToolDeclarations(
  caps: SystemCapabilities
): ToolSchemaDefinition[] {
  return Object.values(TOOL_REGISTRY)
    .filter((tool) => tool.isAvailable(caps))
    .map((tool) => tool.declaration);
}

export function getAvailableToolNames(caps: SystemCapabilities): string[] {
  return Object.values(TOOL_REGISTRY)
    .filter((tool) => tool.isAvailable(caps))
    .map((tool) => tool.name);
}

function stableCacheKey(toolName: string, validatedArgs: Record<string, unknown>): string {
  const sortedEntries = Object.entries(validatedArgs).sort(([a], [b]) => a.localeCompare(b));
  return `${toolName}:${JSON.stringify(sortedEntries)}`;
}

/**
 * Validates and executes an allow-listed tool, reusing per-session cached hardware data
 * unless `refreshCache` is true.
 */
export async function dispatchSafeToolCall(
  toolName: string,
  rawArgs: unknown,
  sessionCache: Map<string, ToolResult<unknown>>,
  refreshCache = false
): Promise<ToolResult<unknown>> {
  const registered = TOOL_REGISTRY[toolName];
  if (!registered) {
    throw new ToolValidationError(`Unauthorized or unknown tool call rejected: '${toolName}'`);
  }

  const validatedArgs = validateToolArgs(toolName, rawArgs, registered.argRules);
  const cacheKey = stableCacheKey(toolName, validatedArgs);

  if (!refreshCache && sessionCache.has(cacheKey)) {
    const hit = sessionCache.get(cacheKey)!;
    return {
      ...hit,
      cached: true,
      durationMs: 0,
    };
  }

  const result = await registered.execute(validatedArgs);
  if (result.status === "ok" || result.status === "partial") {
    sessionCache.set(cacheKey, result);
  }
  return { ...result, cached: false };
}
