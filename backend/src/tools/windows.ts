import os from "node:os";
import type { CpuInfo } from "./cpu.js";
import { ToolResult, executeStaticWindowsCim } from "./executor.js";
import type { GpuDevice, GpuInfo } from "./gpu.js";
import type { MemorySlot, MemorySummary, MemoryTopology } from "./memory.js";
import type { StorageDrive, StorageInfo } from "./storage.js";

function toArray<T>(parsed: T | T[] | null | undefined): T[] {
  if (!parsed) return [];
  return Array.isArray(parsed) ? parsed : [parsed];
}

function mapWinArchitecture(archCode: number | undefined): string | null {
  switch (archCode) {
    case 0:
      return "x86";
    case 5:
      return "ARM";
    case 9:
      return "x86_64";
    case 12:
      return "ARM64";
    default:
      return os.arch() || null;
  }
}

function mapSmbiosMemoryType(code: number | undefined): string | null {
  switch (code) {
    case 20:
      return "DDR";
    case 21:
      return "DDR2";
    case 24:
      return "DDR3";
    case 26:
      return "DDR4";
    case 29:
      return "LPDDR3";
    case 30:
      return "LPDDR4";
    case 34:
      return "DDR5";
    case 35:
      return "LPDDR5";
    default:
      return null;
  }
}

function mapFormFactor(code: number | undefined): string | null {
  switch (code) {
    case 8:
      return "DIMM";
    case 12:
      return "SODIMM";
    case 0:
    case 2:
    default:
      return null;
  }
}

function mapBusType(code: number | string | undefined): string | null {
  if (typeof code === "string") return code.toLowerCase();
  switch (code) {
    case 3:
      return "ata";
    case 7:
      return "usb";
    case 8:
      return "raid";
    case 10:
      return "sas";
    case 11:
      return "sata";
    case 17:
      return "nvme";
    default:
      return null;
  }
}

interface RawWin32Processor {
  Name?: string;
  Manufacturer?: string;
  Architecture?: number;
  NumberOfCores?: number;
  NumberOfLogicalProcessors?: number;
  MaxClockSpeed?: number;
  L2CacheSize?: number;
  L3CacheSize?: number;
  VirtualizationFirmwareEnabled?: boolean | null;
}

export function parseWin32CpuJson(stdout: string): CpuInfo {
  const list = toArray(JSON.parse(stdout) as RawWin32Processor | RawWin32Processor[]);
  const first = list[0];
  if (!first) {
    throw new Error("Win32_Processor returned no CPU entries.");
  }

  const caches: Record<string, string> = {};
  if (typeof first.L2CacheSize === "number" && first.L2CacheSize > 0) {
    caches["L2 cache"] = `${first.L2CacheSize} KiB`;
  }
  if (typeof first.L3CacheSize === "number" && first.L3CacheSize > 0) {
    caches["L3 cache"] = `${first.L3CacheSize} KiB`;
  }

  const physicalCores = list.reduce((sum, p) => sum + (p.NumberOfCores ?? 0), 0) || null;
  const logicalCpus =
    list.reduce((sum, p) => sum + (p.NumberOfLogicalProcessors ?? 0), 0) || null;

  return {
    modelName: first.Name?.trim() ?? null,
    architecture: mapWinArchitecture(first.Architecture),
    vendorId: first.Manufacturer?.trim() ?? null,
    sockets: list.length,
    physicalCores,
    logicalCpus,
    threadsPerCore:
      physicalCores && logicalCpus ? Math.round(logicalCpus / physicalCores) : null,
    maxMhz: typeof first.MaxClockSpeed === "number" ? first.MaxClockSpeed : null,
    minMhz: null,
    virtualization:
      first.VirtualizationFirmwareEnabled === true
        ? "Enabled"
        : first.VirtualizationFirmwareEnabled === false
        ? "Disabled in firmware"
        : null,
    caches,
  };
}

interface RawWin32OsMemory {
  TotalVisibleMemorySize?: number;
  FreePhysicalMemory?: number;
  TotalVirtualMemorySize?: number;
  FreeVirtualMemory?: number;
}

export function parseWin32MemoryJson(stdout: string): MemorySummary {
  const raw = JSON.parse(stdout) as RawWin32OsMemory;
  const totalBytes = (raw.TotalVisibleMemorySize ?? 0) * 1024;
  const availableBytes = (raw.FreePhysicalMemory ?? 0) * 1024;
  const usedBytes = Math.max(0, totalBytes - availableBytes);
  const totalVirtualBytes = (raw.TotalVirtualMemorySize ?? 0) * 1024;
  const freeVirtualBytes = (raw.FreeVirtualMemory ?? 0) * 1024;
  const swapTotalBytes = Math.max(0, totalVirtualBytes - totalBytes);
  const swapUsedBytes = Math.max(0, swapTotalBytes - Math.max(0, freeVirtualBytes - availableBytes));

  return {
    totalBytes,
    usedBytes,
    freeBytes: availableBytes,
    availableBytes,
    totalGiB: Math.round((totalBytes / 1024 ** 3) * 100) / 100,
    availableGiB: Math.round((availableBytes / 1024 ** 3) * 100) / 100,
    swapTotalBytes,
    swapUsedBytes,
  };
}

interface RawWin32PhysicalMemory {
  DeviceLocator?: string;
  BankLabel?: string;
  Capacity?: number | string;
  Speed?: number;
  ConfiguredClockSpeed?: number;
  MemoryType?: number;
  SMBIOSMemoryType?: number;
  FormFactor?: number;
  Manufacturer?: string;
  PartNumber?: string;
}

interface RawWin32MemoryArray {
  MaxCapacity?: number;
  MaxCapacityEx?: number;
  MemoryDevices?: number;
  Use?: number;
}

export function parseWin32MemoryTopologyJson(
  stdout: string,
  includeEmptySlots = true
): MemoryTopology {
  const parsed = JSON.parse(stdout) as {
    modules?: RawWin32PhysicalMemory | RawWin32PhysicalMemory[];
    arrays?: RawWin32MemoryArray | RawWin32MemoryArray[];
  };

  const modules = toArray(parsed.modules);
  const arrays = toArray(parsed.arrays).filter((a) => a.Use === undefined || a.Use === 3);

  let maximumCapacityGB: number | null = null;
  let declaredSlots = 0;

  for (const arr of arrays) {
    const kb = arr.MaxCapacityEx && arr.MaxCapacityEx > 0 ? arr.MaxCapacityEx : arr.MaxCapacity;
    if (typeof kb === "number" && kb > 0) {
      maximumCapacityGB = (maximumCapacityGB ?? 0) + Math.round((kb / (1024 * 1024)) * 100) / 100;
    }
    if (typeof arr.MemoryDevices === "number" && arr.MemoryDevices > 0) {
      declaredSlots += arr.MemoryDevices;
    }
  }

  const populatedSlots: MemorySlot[] = modules.map((mod, idx) => {
    const capBytes =
      typeof mod.Capacity === "string"
        ? Number.parseInt(mod.Capacity, 10)
        : typeof mod.Capacity === "number"
        ? mod.Capacity
        : 0;
    const sizeGB = capBytes > 0 ? Math.round((capBytes / 1024 ** 3) * 100) / 100 : 0;

    return {
      locator: mod.DeviceLocator?.trim() || `DIMM ${idx}`,
      bankLocator: mod.BankLabel?.trim() || null,
      populated: capBytes > 0,
      sizeBytes: capBytes > 0 ? capBytes : 0,
      sizeGB,
      type: mapSmbiosMemoryType(mod.SMBIOSMemoryType) ?? mapSmbiosMemoryType(mod.MemoryType),
      formFactor: mapFormFactor(mod.FormFactor),
      speedMTs: typeof mod.Speed === "number" && mod.Speed > 0 ? mod.Speed : null,
      configuredSpeedMTs:
        typeof mod.ConfiguredClockSpeed === "number" && mod.ConfiguredClockSpeed > 0
          ? mod.ConfiguredClockSpeed
          : null,
      manufacturer: mod.Manufacturer?.trim() || null,
      partNumber: mod.PartNumber?.trim() || null,
    };
  });

  const totalSlots = Math.max(declaredSlots, populatedSlots.length) || null;
  const usedSlots = populatedSlots.filter((s) => s.populated).length;
  const freeSlots = totalSlots !== null ? Math.max(0, totalSlots - usedSlots) : null;
  const installedTotalGB = populatedSlots.reduce((sum, s) => sum + (s.sizeGB ?? 0), 0);

  const slots: MemorySlot[] = [...populatedSlots];
  if (includeEmptySlots && freeSlots !== null && freeSlots > 0) {
    for (let i = 0; i < freeSlots; i++) {
      slots.push({
        locator: `Empty Slot ${i + 1}`,
        bankLocator: null,
        populated: false,
        sizeBytes: 0,
        sizeGB: 0,
        type: null,
        formFactor: null,
        speedMTs: null,
        configuredSpeedMTs: null,
        manufacturer: null,
        partNumber: null,
      });
    }
  }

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

  let upgradeAssessment = "Insufficient SMBIOS data to assess upgrade headroom.";
  if (freeSlots !== null && freeSlots > 0 && maximumCapacityGB !== null) {
    if (maximumCapacityGB <= installedTotalGB) {
      upgradeAssessment = `${freeSlots} empty physical slot(s) reported by SMBIOS, though motherboard SMBIOS MaxCapacity also reports ${maximumCapacityGB} GB (some OEM laptop firmware under-reports board maximum when only one stick is factory-installed; verify your laptop model's spec sheet before buying a second module).`;
    } else {
      upgradeAssessment = `${freeSlots} free slot(s) available; you can add up to ${addableIntoFreeSlotsGB} GB into free slot(s) (max ${maxModulePerSlotGB ?? addableIntoFreeSlotsGB} GB per slot, ${maximumCapacityGB} GB board maximum).`;
    }
  } else if (freeSlots === 0 && maxGainWithReplacementGB !== null && maxGainWithReplacementGB > 0) {
    upgradeAssessment = `All ${totalSlots} slot(s) are occupied, but replacing existing sticks supports up to ${maximumCapacityGB} GB total (+${maxGainWithReplacementGB} GB net gain).`;
  } else if (freeSlots === 0 && maxGainWithReplacementGB === 0) {
    upgradeAssessment = `All ${totalSlots} slot(s) are occupied and SMBIOS maximum (${maximumCapacityGB} GB) is reached.`;
  }

  return {
    maximumCapacityGB,
    totalSlots,
    usedSlots,
    freeSlots,
    installedTotalGB,
    addableIntoFreeSlotsGB,
    maxGainWithReplacementGB,
    maxModulePerSlotGB,
    slots,
    upgradeAssessment,
  };
}

interface RawWinPhysicalDisk {
  DeviceId?: string;
  FriendlyName?: string;
  MediaType?: number | string;
  BusType?: number | string;
  Size?: number | string;
}

export function parseWin32StorageJson(
  stdout: string,
  options: { deviceName?: string } = {}
): StorageInfo {
  const disks = toArray(JSON.parse(stdout) as RawWinPhysicalDisk | RawWinPhysicalDisk[]);
  const drives: StorageDrive[] = [];

  for (const d of disks) {
    const name = d.DeviceId ? `disk${d.DeviceId}` : "disk0";
    if (options.deviceName && name !== options.deviceName) continue;

    const sizeBytes =
      typeof d.Size === "number"
        ? d.Size
        : typeof d.Size === "string"
        ? Number.parseInt(d.Size, 10)
        : null;
    const sizeGB =
      sizeBytes !== null && Number.isFinite(sizeBytes)
        ? Math.round((sizeBytes / 1e9) * 100) / 100
        : null;

    const transport = mapBusType(d.BusType);
    const isSsd = d.MediaType === 4 || d.MediaType === "SSD";
    const isHdd = d.MediaType === 3 || d.MediaType === "HDD";
    const isNvme = transport === "nvme";

    let mediaKind: StorageDrive["mediaKind"] = "Unknown";
    if (isNvme) mediaKind = "NVMe SSD";
    else if (isSsd) mediaKind = "SATA/Other SSD";
    else if (isHdd) mediaKind = "HDD";

    drives.push({
      name,
      model: d.FriendlyName?.trim() || null,
      sizeBytes: sizeBytes !== null && Number.isFinite(sizeBytes) ? sizeBytes : null,
      sizeGB,
      transport,
      rotational: isHdd ? true : isSsd ? false : null,
      mediaKind,
      isNvme,
      isSsd,
      mountpoints: [],
      partitions: [],
    });
  }

  return {
    drives,
    totalPhysicalDrives: drives.length,
  };
}

interface RawWinVideoController {
  Name?: string;
  AdapterCompatibility?: string;
  AdapterRAM?: number;
  DriverVersion?: string;
  PNPDeviceID?: string;
}

export function parseWin32GpuJson(stdout: string): GpuDevice[] {
  const controllers = toArray(
    JSON.parse(stdout) as RawWinVideoController | RawWinVideoController[]
  );

  return controllers.map((c, idx) => {
    const name = c.Name?.trim() || "Unknown GPU";
    const compat = c.AdapterCompatibility?.trim() || "";
    const lower = `${name} ${compat}`.toLowerCase();
    const vendor = lower.includes("nvidia")
      ? "NVIDIA"
      : lower.includes("amd") || lower.includes("radeon")
      ? "AMD"
      : lower.includes("intel")
      ? "Intel"
      : compat || "Unknown";

    const pciMatch = c.PNPDeviceID?.match(/VEN_([0-9A-F]{4})&DEV_([0-9A-F]{4})/i);
    const pciId = pciMatch ? `${pciMatch[1].toLowerCase()}:${pciMatch[2].toLowerCase()}` : null;
    const vramMiB =
      typeof c.AdapterRAM === "number" && c.AdapterRAM > 0
        ? Math.round(c.AdapterRAM / (1024 * 1024))
        : null;

    return {
      pciSlot: `video${idx}`,
      deviceClass: "Display controller",
      description: name,
      vendor,
      pciId,
      kernelDriverInUse: c.DriverVersion ? `wddm:${c.DriverVersion}` : null,
      kernelModules: [],
      vramTotalMiB: vramMiB,
      driverVersion: c.DriverVersion?.trim() || null,
    };
  });
}

export async function getWindowsCpuInfo(): Promise<ToolResult<CpuInfo>> {
  const start = Date.now();
  try {
    const stdout = await executeStaticWindowsCim(
      "Get-CimInstance Win32_Processor | Select-Object Name,Manufacturer,Architecture,NumberOfCores,NumberOfLogicalProcessors,MaxClockSpeed,L2CacheSize,L3CacheSize,VirtualizationFirmwareEnabled | ConvertTo-Json -Compress"
    );
    return {
      toolName: "get_cpu_info",
      status: "ok",
      source: "Windows CIM (Win32_Processor)",
      data: parseWin32CpuJson(stdout),
      durationMs: Date.now() - start,
    };
  } catch (err) {
    // Fallback to Node.js built-in os.cpus()
    const cpus = os.cpus();
    return {
      toolName: "get_cpu_info",
      status: "partial",
      source: "Node.js os.cpus() fallback",
      data: {
        modelName: cpus[0]?.model?.trim() ?? null,
        architecture: os.arch(),
        vendorId: null,
        sockets: 1,
        physicalCores: null,
        logicalCpus: cpus.length || null,
        threadsPerCore: null,
        maxMhz: cpus[0]?.speed ?? null,
        minMhz: null,
        virtualization: null,
        caches: {},
      },
      warnings: [err instanceof Error ? err.message : String(err)],
      durationMs: Date.now() - start,
    };
  }
}

export async function getWindowsMemorySummary(): Promise<ToolResult<MemorySummary>> {
  const start = Date.now();
  try {
    const stdout = await executeStaticWindowsCim(
      "Get-CimInstance Win32_OperatingSystem | Select-Object TotalVisibleMemorySize,FreePhysicalMemory,TotalVirtualMemorySize,FreeVirtualMemory | ConvertTo-Json -Compress"
    );
    return {
      toolName: "get_memory_summary",
      status: "ok",
      source: "Windows CIM (Win32_OperatingSystem)",
      data: parseWin32MemoryJson(stdout),
      durationMs: Date.now() - start,
    };
  } catch {
    const totalBytes = os.totalmem();
    const freeBytes = os.freemem();
    return {
      toolName: "get_memory_summary",
      status: "partial",
      source: "Node.js os.totalmem() fallback",
      data: {
        totalBytes,
        usedBytes: totalBytes - freeBytes,
        freeBytes,
        availableBytes: freeBytes,
        totalGiB: Math.round((totalBytes / 1024 ** 3) * 100) / 100,
        availableGiB: Math.round((freeBytes / 1024 ** 3) * 100) / 100,
        swapTotalBytes: 0,
        swapUsedBytes: 0,
      },
      durationMs: Date.now() - start,
    };
  }
}

export async function getWindowsMemoryTopology(
  includeEmptySlots = true
): Promise<ToolResult<MemoryTopology>> {
  const start = Date.now();
  try {
    const stdout = await executeStaticWindowsCim(
      "$obj = @{ modules = @(Get-CimInstance Win32_PhysicalMemory | Select-Object DeviceLocator,BankLabel,Capacity,Speed,ConfiguredClockSpeed,MemoryType,SMBIOSMemoryType,FormFactor,Manufacturer,PartNumber); arrays = @(Get-CimInstance Win32_PhysicalMemoryArray | Select-Object MaxCapacity,MaxCapacityEx,MemoryDevices,Use) }; $obj | ConvertTo-Json -Depth 4 -Compress"
    );
    return {
      toolName: "get_memory_topology",
      status: "ok",
      source: "Windows CIM (Win32_PhysicalMemory + Win32_PhysicalMemoryArray)",
      data: parseWin32MemoryTopologyJson(stdout, includeEmptySlots),
      durationMs: Date.now() - start,
    };
  } catch (err) {
    const approxGB = Math.round((os.totalmem() / 1024 ** 3) * 100) / 100;
    return {
      toolName: "get_memory_topology",
      status: "partial",
      source: "Node.js os.totalmem() fallback",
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
        upgradeAssessment: "Unable to query Win32_PhysicalMemory CIM slots.",
      },
      warnings: [err instanceof Error ? err.message : String(err)],
      durationMs: Date.now() - start,
    };
  }
}

export async function getWindowsStorageDevices(
  deviceName?: string
): Promise<ToolResult<StorageInfo>> {
  const start = Date.now();
  try {
    const stdout = await executeStaticWindowsCim(
      "Get-CimInstance -Namespace root\\Microsoft\\Windows\\Storage MSFT_PhysicalDisk | Select-Object DeviceId,FriendlyName,MediaType,BusType,Size | ConvertTo-Json -Compress"
    );
    return {
      toolName: "get_storage_devices",
      status: "ok",
      source: "Windows CIM (MSFT_PhysicalDisk)",
      data: parseWin32StorageJson(stdout, { deviceName }),
      durationMs: Date.now() - start,
    };
  } catch (err) {
    return {
      toolName: "get_storage_devices",
      status: "unavailable",
      source: "Windows CIM (MSFT_PhysicalDisk)",
      data: { drives: [], totalPhysicalDrives: 0 },
      error: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - start,
    };
  }
}

export async function getWindowsGpuInfo(): Promise<ToolResult<GpuInfo>> {
  const start = Date.now();
  try {
    const stdout = await executeStaticWindowsCim(
      "Get-CimInstance Win32_VideoController | Select-Object Name,AdapterCompatibility,AdapterRAM,DriverVersion,PNPDeviceID | ConvertTo-Json -Compress"
    );
    const gpus = parseWin32GpuJson(stdout);
    return {
      toolName: "get_gpu_info",
      status: "ok",
      source: "Windows CIM (Win32_VideoController)",
      data: { gpus, gpuCount: gpus.length },
      durationMs: Date.now() - start,
    };
  } catch (err) {
    return {
      toolName: "get_gpu_info",
      status: "unavailable",
      source: "Windows CIM (Win32_VideoController)",
      data: { gpus: [], gpuCount: 0 },
      error: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - start,
    };
  }
}
