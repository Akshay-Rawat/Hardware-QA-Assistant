import {
  DEMO_RAW_FIXTURES,
  ToolResult,
  executeAllowListedBinary,
  isDemoMode,
  resolveAllowedBinary,
} from "./executor.js";
import { getWindowsStorageDevices } from "./windows.js";

export interface StoragePartition {
  name: string;
  sizeBytes: number | null;
  sizeGB: number | null;
  mountpoint: string | null;
}

export interface StorageDrive {
  name: string;
  model: string | null;
  sizeBytes: number | null;
  sizeGB: number | null;
  transport: string | null;
  rotational: boolean | null;
  mediaKind: "NVMe SSD" | "SATA/Other SSD" | "HDD" | "Unknown";
  isNvme: boolean;
  isSsd: boolean;
  mountpoints: string[];
  partitions: StoragePartition[];
}

export interface StorageInfo {
  drives: StorageDrive[];
  totalPhysicalDrives: number;
}

interface RawLsblkNode {
  name?: string;
  size?: number | string | null;
  type?: string;
  mountpoint?: string | null;
  model?: string | null;
  rota?: boolean | number | string | null;
  tran?: string | null;
  children?: RawLsblkNode[];
}

function toBytes(val: number | string | null | undefined): number | null {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string") {
    const parsed = Number.parseInt(val, 10);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function bytesToDecimalGB(bytes: number | null): number | null {
  if (bytes === null) return null;
  return Math.round((bytes / 1e9) * 100) / 100;
}

function parseRota(val: boolean | number | string | null | undefined): boolean | null {
  if (typeof val === "boolean") return val;
  if (val === 1 || val === "1" || val === "true") return true;
  if (val === 0 || val === "0" || val === "false") return false;
  return null;
}

function collectMountpoints(node: RawLsblkNode): string[] {
  const mounts: string[] = [];
  if (node.mountpoint) mounts.push(node.mountpoint);
  for (const child of node.children ?? []) {
    mounts.push(...collectMountpoints(child));
  }
  return Array.from(new Set(mounts));
}

function collectPartitions(node: RawLsblkNode): StoragePartition[] {
  const parts: StoragePartition[] = [];
  for (const child of node.children ?? []) {
    const sizeBytes = toBytes(child.size);
    parts.push({
      name: child.name ?? "unknown",
      sizeBytes,
      sizeGB: bytesToDecimalGB(sizeBytes),
      mountpoint: child.mountpoint ?? null,
    });
    if (child.children && child.children.length > 0) {
      parts.push(...collectPartitions(child));
    }
  }
  return parts;
}

/**
 * Parses `lsblk -J -b -o NAME,SIZE,TYPE,MOUNTPOINT,MODEL,ROTA,TRAN` JSON output.
 */
export function parseLsblkOutput(
  stdout: string,
  options: { deviceName?: string; includePartitions?: boolean } = {}
): StorageInfo {
  const parsed = JSON.parse(stdout) as { blockdevices?: RawLsblkNode[] };
  const rawDevices = parsed.blockdevices ?? [];
  const includePartitions = options.includePartitions !== false;

  const drives: StorageDrive[] = [];

  for (const dev of rawDevices) {
    if (dev.type && dev.type !== "disk") continue;
    const name = dev.name ?? "";
    if (!name || name.startsWith("loop") || name.startsWith("zram")) continue;
    if (options.deviceName && name !== options.deviceName) continue;

    const sizeBytes = toBytes(dev.size);
    const transport = dev.tran ? dev.tran.trim().toLowerCase() : null;
    const rotational = parseRota(dev.rota);
    const isNvme = transport === "nvme" || name.startsWith("nvme");
    const isSsd = isNvme || rotational === false;

    let mediaKind: StorageDrive["mediaKind"] = "Unknown";
    if (isNvme) mediaKind = "NVMe SSD";
    else if (rotational === false) mediaKind = "SATA/Other SSD";
    else if (rotational === true) mediaKind = "HDD";

    drives.push({
      name,
      model: dev.model ? dev.model.trim() : null,
      sizeBytes,
      sizeGB: bytesToDecimalGB(sizeBytes),
      transport,
      rotational,
      mediaKind,
      isNvme,
      isSsd,
      mountpoints: collectMountpoints(dev),
      partitions: includePartitions ? collectPartitions(dev) : [],
    });
  }

  return {
    drives,
    totalPhysicalDrives: drives.length,
  };
}

export async function getStorageDevices(
  args: Record<string, unknown> = {}
): Promise<ToolResult<StorageInfo>> {
  const start = Date.now();
  const deviceName = typeof args.device_name === "string" ? args.device_name : undefined;
  const includePartitions = args.include_partitions !== false;

  if (isDemoMode()) {
    return {
      toolName: "get_storage_devices",
      status: "ok",
      source: "lsblk -J -b (demo fixture)",
      data: parseLsblkOutput(DEMO_RAW_FIXTURES.lsblkJson, {
        deviceName,
        includePartitions,
      }),
      durationMs: Date.now() - start,
    };
  }

  if (process.platform === "win32") {
    return getWindowsStorageDevices(deviceName);
  }

  if (!(await resolveAllowedBinary("lsblk"))) {
    return {
      toolName: "get_storage_devices",
      status: "unavailable",
      source: "none",
      data: { drives: [], totalPhysicalDrives: 0 },
      error: "`lsblk` binary was not found on this system.",
      durationMs: Date.now() - start,
    };
  }

  try {
    const res = await executeAllowListedBinary("lsblk", [
      "-J",
      "-b",
      "-o",
      "NAME,SIZE,TYPE,MOUNTPOINT,MODEL,ROTA,TRAN",
    ]);
    const data = parseLsblkOutput(res.stdout, { deviceName, includePartitions });
    return {
      toolName: "get_storage_devices",
      status: "ok",
      source: "lsblk -J -b",
      data,
      durationMs: Date.now() - start,
    };
  } catch (err) {
    return {
      toolName: "get_storage_devices",
      status: "error",
      source: "lsblk",
      data: { drives: [], totalPhysicalDrives: 0 },
      error: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - start,
    };
  }
}
