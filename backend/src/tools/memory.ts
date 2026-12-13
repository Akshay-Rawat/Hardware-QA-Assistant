import {
  DEMO_RAW_FIXTURES,
  ToolResult,
  executeAllowListedBinary,
  isDemoMode,
  readSafeSysFile,
  resolveAllowedBinary,
} from "./executor.js";
import { getWindowsMemorySummary, getWindowsMemoryTopology } from "./windows.js";

export interface MemorySummary {
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
  availableBytes: number;
  totalGiB: number;
  availableGiB: number;
  swapTotalBytes: number;
  swapUsedBytes: number;
}

export interface MemorySlot {
  locator: string;
  bankLocator: string | null;
  populated: boolean;
  sizeBytes: number | null;
  sizeGB: number | null;
  type: string | null;
  formFactor: string | null;
  speedMTs: number | null;
  configuredSpeedMTs: number | null;
  manufacturer: string | null;
  partNumber: string | null;
}

export interface MemoryTopology {
  maximumCapacityGB: number | null;
  totalSlots: number | null;
  usedSlots: number | null;
  freeSlots: number | null;
  installedTotalGB: number | null;
  addableIntoFreeSlotsGB: number | null;
  maxGainWithReplacementGB: number | null;
  maxModulePerSlotGB: number | null;
  slots: MemorySlot[];
  upgradeAssessment: string;
}

const BYTES_PER_GIB = 1024 ** 3;

function bytesToGiB(bytes: number): number {
  return Math.round((bytes / BYTES_PER_GIB) * 100) / 100;
}

function parseDmiSizeToGB(raw: string | undefined): { bytes: number | null; gb: number | null; populated: boolean } {
  if (!raw) return { bytes: null, gb: null, populated: false };
  const cleaned = raw.trim();
  if (/no module installed|unknown|not installed|empty/i.test(cleaned)) {
    return { bytes: 0, gb: 0, populated: false };
  }
  const match = cleaned.match(/^(\d+(?:\.\d+)?)\s*(TB|GB|MB|KB|B)$/i);
  if (!match) return { bytes: null, gb: null, populated: false };
  const val = Number.parseFloat(match[1]);
  const unit = match[2].toUpperCase();
  const multipliers: Record<string, number> = {
    B: 1,
    KB: 1024,
    MB: 1024 ** 2,
    GB: 1024 ** 3,
    TB: 1024 ** 4,
  };
  const gbDivisors: Record<string, number> = {
    B: 1 / 1024 ** 3,
    KB: 1 / 1024 ** 2,
    MB: 1 / 1024,
    GB: 1,
    TB: 1024,
  };
  return {
    bytes: Math.round(val * multipliers[unit]),
    gb: Math.round(val * gbDivisors[unit] * 100) / 100,
    populated: val > 0,
  };
}

function parseSpeedMTs(raw: string | undefined): number | null {
  if (!raw || /unknown/i.test(raw)) return null;
  const match = raw.match(/(\d+)/);
  return match ? Number.parseInt(match[1], 10) : null;
}

function cleanDmiField(raw: string | undefined): string | null {
  if (!raw) return null;
  const val = raw.trim();
  if (!val || /^(unknown|none|not specified|not provided|to be filled by o\.e\.m\.)$/i.test(val)) {
    return null;
  }
  return val;
}

/**
 * Parses `free -b` output into normalized byte & GiB metrics.
 */
export function parseFreeOutput(stdout: string): MemorySummary {
  let memLine: string[] | null = null;
  let swapLine: string[] | null = null;

  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("Mem:")) {
      memLine = trimmed.split(/\s+/);
    } else if (trimmed.startsWith("Swap:")) {
      swapLine = trimmed.split(/\s+/);
    }
  }

  if (!memLine || memLine.length < 4) {
    throw new Error("Unable to parse Mem line from `free -b` output.");
  }

  const totalBytes = Number.parseInt(memLine[1], 10);
  const usedBytes = Number.parseInt(memLine[2], 10);
  const freeBytes = Number.parseInt(memLine[3], 10);
  const availableBytes = memLine[6] ? Number.parseInt(memLine[6], 10) : freeBytes;

  const swapTotalBytes = swapLine && swapLine[1] ? Number.parseInt(swapLine[1], 10) : 0;
  const swapUsedBytes = swapLine && swapLine[2] ? Number.parseInt(swapLine[2], 10) : 0;

  return {
    totalBytes,
    usedBytes,
    freeBytes,
    availableBytes,
    totalGiB: bytesToGiB(totalBytes),
    availableGiB: bytesToGiB(availableBytes),
    swapTotalBytes,
    swapUsedBytes,
  };
}

/**
 * Fallback parser for `/proc/meminfo` (available without root privileges).
 */
export function parseProcMeminfo(content: string): MemorySummary {
  const kbMap = new Map<string, number>();
  for (const line of content.split(/\r?\n/)) {
    const match = line.match(/^([^:]+):\s+(\d+)\s*kB/i);
    if (match) {
      kbMap.set(match[1].trim(), Number.parseInt(match[2], 10) * 1024);
    }
  }

  const totalBytes = kbMap.get("MemTotal") ?? 0;
  const freeBytes = kbMap.get("MemFree") ?? 0;
  const availableBytes = kbMap.get("MemAvailable") ?? freeBytes;
  const usedBytes = Math.max(0, totalBytes - availableBytes);
  const swapTotalBytes = kbMap.get("SwapTotal") ?? 0;
  const swapFreeBytes = kbMap.get("SwapFree") ?? 0;

  return {
    totalBytes,
    usedBytes,
    freeBytes,
    availableBytes,
    totalGiB: bytesToGiB(totalBytes),
    availableGiB: bytesToGiB(availableBytes),
    swapTotalBytes,
    swapUsedBytes: Math.max(0, swapTotalBytes - swapFreeBytes),
  };
}

/**
 * Parses `dmidecode -t memory` sections (Type 16 Physical Memory Array + Type 17 Memory Device).
 */
export function parseDmidecodeMemory(
  stdout: string,
  includeEmptySlots = true
): MemoryTopology {
  const sections = stdout.split(/\r?\n\s*\r?\n/);

  let maximumCapacityGB: number | null = null;
  let declaredDevices: number | null = null;
  const allSlots: MemorySlot[] = [];

  for (const section of sections) {
    const lines = section.split(/\r?\n/);
    const header = lines.find((l) => !l.startsWith("#") && !l.startsWith("Handle ") && l.trim().length > 0)?.trim();
    if (!header) continue;

    const kv = new Map<string, string>();
    for (const line of lines) {
      const match = line.match(/^\s+([^:]+):\s*(.*)$/);
      if (match) {
        kv.set(match[1].trim(), match[2].trim());
      }
    }

    if (header === "Physical Memory Array") {
      const use = kv.get("Use") ?? "System Memory";
      if (!/system memory/i.test(use)) continue;

      const cap = parseDmiSizeToGB(kv.get("Maximum Capacity"));
      if (cap.gb !== null && cap.gb > 0) {
        maximumCapacityGB = (maximumCapacityGB ?? 0) + cap.gb;
      }
      const numDev = Number.parseInt(kv.get("Number Of Devices") ?? "", 10);
      if (Number.isFinite(numDev)) {
        declaredDevices = (declaredDevices ?? 0) + numDev;
      }
    } else if (header === "Memory Device") {
      const sizeInfo = parseDmiSizeToGB(kv.get("Size"));
      const slot: MemorySlot = {
        locator: cleanDmiField(kv.get("Locator")) ?? `Slot ${allSlots.length + 1}`,
        bankLocator: cleanDmiField(kv.get("Bank Locator")),
        populated: sizeInfo.populated,
        sizeBytes: sizeInfo.bytes,
        sizeGB: sizeInfo.gb,
        type: cleanDmiField(kv.get("Type")),
        formFactor: cleanDmiField(kv.get("Form Factor")),
        speedMTs: parseSpeedMTs(kv.get("Speed")),
        configuredSpeedMTs: parseSpeedMTs(kv.get("Configured Memory Speed")),
        manufacturer: cleanDmiField(kv.get("Manufacturer")),
        partNumber: cleanDmiField(kv.get("Part Number")),
      };
      allSlots.push(slot);
    }
  }

  const totalSlots = allSlots.length > 0 ? allSlots.length : declaredDevices;
  const populatedSlots = allSlots.filter((s) => s.populated);
  const usedSlots = populatedSlots.length;
  const freeSlots = totalSlots !== null ? Math.max(0, totalSlots - usedSlots) : null;
  const installedTotalGB = populatedSlots.reduce((sum, s) => sum + (s.sizeGB ?? 0), 0);

  const maxGainWithReplacementGB =
    maximumCapacityGB !== null ? Math.max(0, maximumCapacityGB - installedTotalGB) : null;
  const maxModulePerSlotGB =
    maximumCapacityGB !== null && totalSlots && totalSlots > 0
      ? Math.floor(maximumCapacityGB / totalSlots)
      : null;
  const addableIntoFreeSlotsGB =
    freeSlots !== null && maxGainWithReplacementGB !== null
      ? maxModulePerSlotGB !== null
        ? Math.min(maxGainWithReplacementGB, maxModulePerSlotGB * freeSlots)
        : maxGainWithReplacementGB
      : null;

  const isSolderedOnly =
    populatedSlots.length > 0 &&
    populatedSlots.every((s) => s.formFactor && /row of chips|on board/i.test(s.formFactor)) &&
    freeSlots === 0;

  let upgradeAssessment = "Insufficient SMBIOS data to assess upgrade headroom.";
  if (isSolderedOnly) {
    upgradeAssessment =
      "Installed RAM appears soldered to the motherboard with 0 free slots; user upgrade is likely not possible.";
  } else if (freeSlots !== null && freeSlots > 0 && addableIntoFreeSlotsGB !== null) {
    upgradeAssessment = `${freeSlots} free slot(s) available; you can add up to ${addableIntoFreeSlotsGB} GB into free slot(s) (max ${maxModulePerSlotGB ?? addableIntoFreeSlotsGB} GB per slot, ${maximumCapacityGB} GB board maximum; +${maxGainWithReplacementGB} GB total gain if replacing existing stick(s)).`;
  } else if (freeSlots === 0 && maxGainWithReplacementGB !== null && maxGainWithReplacementGB > 0) {
    upgradeAssessment = `All ${totalSlots} slot(s) are occupied, but replacing existing sticks supports up to ${maximumCapacityGB} GB total (+${maxGainWithReplacementGB} GB net gain).`;
  } else if (freeSlots === 0 && maxGainWithReplacementGB === 0) {
    upgradeAssessment = `All ${totalSlots} slot(s) are occupied and board maximum (${maximumCapacityGB} GB) is already reached.`;
  }

  const visibleSlots = includeEmptySlots ? allSlots : populatedSlots;

  return {
    maximumCapacityGB,
    totalSlots,
    usedSlots,
    freeSlots,
    installedTotalGB,
    addableIntoFreeSlotsGB,
    maxGainWithReplacementGB,
    maxModulePerSlotGB,
    slots: visibleSlots,
    upgradeAssessment,
  };
}

export async function getMemorySummary(): Promise<ToolResult<MemorySummary>> {
  const start = Date.now();

  if (isDemoMode()) {
    return {
      toolName: "get_memory_summary",
      status: "ok",
      source: "free -b (demo fixture)",
      data: parseFreeOutput(DEMO_RAW_FIXTURES.freeBytes),
      durationMs: Date.now() - start,
    };
  }

  if (process.platform === "win32") {
    return getWindowsMemorySummary();
  }

  if (await resolveAllowedBinary("free")) {
    try {
      const res = await executeAllowListedBinary("free", ["-b"]);
      return {
        toolName: "get_memory_summary",
        status: "ok",
        source: "free -b",
        data: parseFreeOutput(res.stdout),
        durationMs: Date.now() - start,
      };
    } catch {
      // Fallback to /proc/meminfo
    }
  }

  try {
    const meminfo = await readSafeSysFile("/proc/meminfo");
    return {
      toolName: "get_memory_summary",
      status: "ok",
      source: "/proc/meminfo",
      data: parseProcMeminfo(meminfo),
      durationMs: Date.now() - start,
    };
  } catch (err) {
    return {
      toolName: "get_memory_summary",
      status: "unavailable",
      source: "none",
      data: {
        totalBytes: 0,
        usedBytes: 0,
        freeBytes: 0,
        availableBytes: 0,
        totalGiB: 0,
        availableGiB: 0,
        swapTotalBytes: 0,
        swapUsedBytes: 0,
      },
      error: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - start,
    };
  }
}

export async function getMemoryTopology(
  args: Record<string, unknown> = {}
): Promise<ToolResult<MemoryTopology>> {
  const start = Date.now();
  const includeEmptySlots = args.include_empty_slots !== false;

  if (isDemoMode()) {
    return {
      toolName: "get_memory_topology",
      status: "ok",
      source: "sudo -n /usr/sbin/dmidecode -t memory (demo fixture)",
      data: parseDmidecodeMemory(DEMO_RAW_FIXTURES.dmidecodeMemory, includeEmptySlots),
      durationMs: Date.now() - start,
    };
  }

  if (process.platform === "win32") {
    return getWindowsMemoryTopology(includeEmptySlots);
  }

  const dmidecodePath = await resolveAllowedBinary("dmidecode");
  const isRoot = typeof process.getuid === "function" ? process.getuid() === 0 : false;

  if (dmidecodePath) {
    try {
      const res = isRoot
        ? await executeAllowListedBinary("dmidecode", ["-t", "memory"])
        : await executeAllowListedBinary("sudo", ["-n", dmidecodePath, "-t", "memory"]);

      return {
        toolName: "get_memory_topology",
        status: "ok",
        source: isRoot ? `${dmidecodePath} -t memory` : `sudo -n ${dmidecodePath} -t memory`,
        data: parseDmidecodeMemory(res.stdout, includeEmptySlots),
        durationMs: Date.now() - start,
      };
    } catch (err) {
      // Permission denied or sudoers not configured -> graceful non-root fallback
      const reason = err instanceof Error ? err.message : String(err);
      try {
        const meminfo = await readSafeSysFile("/proc/meminfo");
        const summary = parseProcMeminfo(meminfo);
        const approxGB = Math.round((summary.totalBytes / 1024 ** 3) * 100) / 100;
        return {
          toolName: "get_memory_topology",
          status: "partial",
          source: "/proc/meminfo (non-root fallback)",
          data: {
            maximumCapacityGB: null,
            totalSlots: null,
            usedSlots: null,
            freeSlots: null,
            installedTotalGB: approxGB,
            addableIntoFreeSlotsGB: null,
            maxGainWithReplacementGB: null,
            maxModulePerSlotGB: null,
            slots: [],
            upgradeAssessment:
              "Physical slot count and motherboard maximum capacity require root privileges via `dmidecode -t memory`.",
          },
          warnings: [
            `dmidecode requires scoped sudoers or root (${reason}). Configure /etc/sudoers.d/hw-assistant to unlock slot and max-capacity data.`,
          ],
          durationMs: Date.now() - start,
        };
      } catch {
        return {
          toolName: "get_memory_topology",
          status: "unavailable",
          source: "none",
          data: {
            maximumCapacityGB: null,
            totalSlots: null,
            usedSlots: null,
            freeSlots: null,
            installedTotalGB: null,
            addableIntoFreeSlotsGB: null,
            maxGainWithReplacementGB: null,
            maxModulePerSlotGB: null,
            slots: [],
            upgradeAssessment: "Unable to read memory topology.",
          },
          error: reason,
          durationMs: Date.now() - start,
        };
      }
    }
  }

  // dmidecode binary not installed at all
  try {
    const meminfo = await readSafeSysFile("/proc/meminfo");
    const summary = parseProcMeminfo(meminfo);
    return {
      toolName: "get_memory_topology",
      status: "partial",
      source: "/proc/meminfo (dmidecode missing)",
      data: {
        maximumCapacityGB: null,
        totalSlots: null,
        usedSlots: null,
        freeSlots: null,
        installedTotalGB: summary.totalGiB,
        addableIntoFreeSlotsGB: null,
        maxGainWithReplacementGB: null,
        maxModulePerSlotGB: null,
        slots: [],
        upgradeAssessment:
          "`dmidecode` is not installed, so DIMM slot count and maximum supported RAM cannot be determined.",
      },
      warnings: ["Install `dmidecode` and configure scoped sudoers for full RAM slot inspection."],
      durationMs: Date.now() - start,
    };
  } catch (err) {
    return {
      toolName: "get_memory_topology",
      status: "unavailable",
      source: "none",
      data: {
        maximumCapacityGB: null,
        totalSlots: null,
        usedSlots: null,
        freeSlots: null,
        installedTotalGB: null,
        addableIntoFreeSlotsGB: null,
        maxGainWithReplacementGB: null,
        maxModulePerSlotGB: null,
        slots: [],
        upgradeAssessment: "Memory data unavailable.",
      },
      error: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - start,
    };
  }
}
