import { execFile } from "node:child_process";
import { access, constants, readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type ToolStatus = "ok" | "partial" | "unavailable" | "error";

export interface ToolResult<T = Record<string, unknown>> {
  toolName: string;
  status: ToolStatus;
  source: string;
  data: T;
  warnings?: string[];
  error?: string;
  cached?: boolean;
  durationMs?: number;
}

export interface SystemCapabilities {
  platform: NodeJS.Platform;
  isLinux: boolean;
  demoMode: boolean;
  isRoot: boolean;
  sudoDmidecodeReady: boolean;
  binaries: Record<string, string | null>;
  procReadable: {
    cpuinfo: boolean;
    meminfo: boolean;
    dmiId: boolean;
  };
}

export class ToolValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolValidationError";
  }
}

export interface ArgRule {
  type: "boolean" | "string" | "integer";
  pattern?: RegExp;
  enum?: readonly string[];
  default?: unknown;
  required?: boolean;
}

/**
 * Static allow-list of inspection binaries.
 * Only read-only system inspection utilities may ever be executed.
 */
const ALLOWED_BINARIES = new Set([
  "lscpu",
  "lsblk",
  "free",
  "lspci",
  "dmidecode",
  "nvidia-smi",
  "sudo",
  "uname",
  "powershell.exe",
]);

const SEARCH_DIRS = ["/usr/sbin", "/usr/bin", "/sbin", "/bin", "/usr/local/bin"];

const SAFE_ENV: NodeJS.ProcessEnv = {
  LC_ALL: "C",
  LANG: "C",
  PATH: "/usr/sbin:/usr/bin:/sbin:/bin",
};

const COMMAND_TIMEOUT_MS = 5000;
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;

export function isDemoMode(): boolean {
  const raw = (process.env.DEMO_MODE ?? "").trim().toLowerCase();
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  return process.platform !== "linux" && process.platform !== "win32";
}

/**
 * Validates LLM-provided scalar tool arguments against a strict per-tool schema.
 * Rejects unknown keys, shell metacharacters, path traversal, and flag injection.
 */
export function validateToolArgs(
  toolName: string,
  rawArgs: unknown,
  rules: Record<string, ArgRule>
): Record<string, unknown> {
  const argsObj = rawArgs == null ? {} : rawArgs;
  if (typeof argsObj !== "object" || Array.isArray(argsObj)) {
    throw new ToolValidationError(`Arguments for '${toolName}' must be a JSON object.`);
  }

  const input = argsObj as Record<string, unknown>;
  const unknownKeys = Object.keys(input).filter((k) => !(k in rules));
  if (unknownKeys.length > 0) {
    throw new ToolValidationError(
      `Disallowed argument(s) for '${toolName}': ${unknownKeys.join(", ")}`
    );
  }

  const validated: Record<string, unknown> = {};

  for (const [key, rule] of Object.entries(rules)) {
    if (!(key in input) || input[key] === undefined) {
      if (rule.required) {
        throw new ToolValidationError(`Missing required argument '${key}' for '${toolName}'.`);
      }
      if ("default" in rule) {
        validated[key] = rule.default;
      }
      continue;
    }

    const val = input[key];
    if (rule.type === "boolean") {
      if (typeof val !== "boolean") {
        throw new ToolValidationError(`Argument '${key}' for '${toolName}' must be boolean.`);
      }
    } else if (rule.type === "integer") {
      if (typeof val !== "number" || !Number.isInteger(val)) {
        throw new ToolValidationError(`Argument '${key}' for '${toolName}' must be an integer.`);
      }
    } else if (rule.type === "string") {
      if (typeof val !== "string") {
        throw new ToolValidationError(`Argument '${key}' for '${toolName}' must be a string.`);
      }
      if (val.includes("..") || val.includes("/") || val.includes("\\") || val.startsWith("-")) {
        throw new ToolValidationError(`Argument '${key}' contains unsafe path or flag characters.`);
      }
      if (rule.enum && !rule.enum.includes(val)) {
        throw new ToolValidationError(
          `Argument '${key}'='${val}' must be one of: ${rule.enum.join(", ")}`
        );
      }
      if (rule.pattern && !rule.pattern.test(val)) {
        throw new ToolValidationError(`Argument '${key}'='${val}' failed format validation.`);
      }
    }

    validated[key] = val;
  }

  return validated;
}

export async function resolveAllowedBinary(binary: string): Promise<string | null> {
  if (!ALLOWED_BINARIES.has(binary)) {
    throw new ToolValidationError(`Binary '${binary}' is not in the execution allow-list.`);
  }

  if (process.platform === "win32") {
    if (binary === "powershell.exe") {
      const winPs = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";
      try {
        await access(winPs, constants.F_OK);
        return winPs;
      } catch {
        return "powershell.exe";
      }
    }
    return null;
  }

  for (const dir of SEARCH_DIRS) {
    const candidate = path.posix.join(dir, binary);
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Continue searching standard system directories
    }
  }
  return null;
}

/**
 * Executes a static, read-only Windows PowerShell CIM inspection script with shell=false.
 * Only fixed internal scripts are permitted (no user/LLM interpolation).
 */
export async function executeStaticWindowsCim(script: string): Promise<string> {
  if (process.platform !== "win32") {
    throw new ToolValidationError("Windows CIM execution is only valid on win32 hosts.");
  }
  const psPath = (await resolveAllowedBinary("powershell.exe")) ?? "powershell.exe";
  const { stdout } = await execFileAsync(
    psPath,
    ["-NoProfile", "-NonInteractive", "-Command", script],
    {
      timeout: COMMAND_TIMEOUT_MS,
      maxBuffer: MAX_OUTPUT_BYTES,
      windowsHide: true,
    }
  );
  return String(stdout);
}

export interface CommandOutput {
  stdout: string;
  stderr: string;
  binaryPath: string;
}

/**
 * Executes an allow-listed system binary directly via execFile (no shell / subshell).
 */
export async function executeAllowListedBinary(
  binary: string,
  args: string[]
): Promise<CommandOutput> {
  if (!ALLOWED_BINARIES.has(binary)) {
    throw new ToolValidationError(`Unauthorized binary execution attempt: '${binary}'`);
  }

  // Prevent sudo from running anything outside our explicit allow-list
  if (binary === "sudo") {
    const target = args[1];
    if (args[0] !== "-n" || !target || !target.endsWith("/dmidecode")) {
      throw new ToolValidationError("sudo is only permitted non-interactively (-n) for dmidecode.");
    }
  }

  const resolved = await resolveAllowedBinary(binary);
  const targetBin = resolved ?? binary;

  const { stdout, stderr } = await execFileAsync(targetBin, args, {
    env: SAFE_ENV,
    timeout: COMMAND_TIMEOUT_MS,
    maxBuffer: MAX_OUTPUT_BYTES,
    windowsHide: true,
  });

  return {
    stdout: String(stdout),
    stderr: String(stderr),
    binaryPath: targetBin,
  };
}

/**
 * Safely reads read-only Linux pseudo-filesystem files under /proc or /sys.
 */
export async function readSafeSysFile(filePath: string): Promise<string> {
  const normalized = path.posix.normalize(filePath);
  if (!normalized.startsWith("/proc/") && !normalized.startsWith("/sys/")) {
    throw new ToolValidationError(`Refused to read path outside /proc or /sys: '${filePath}'`);
  }
  return readFile(normalized, "utf8");
}

async function isReadable(filePath: string): Promise<boolean> {
  try {
    await access(filePath, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

export async function discoverCapabilities(): Promise<SystemCapabilities> {
  const demoMode = isDemoMode();
  const isLinux = process.platform === "linux";
  const isRoot = typeof process.getuid === "function" ? process.getuid() === 0 : false;

  if (process.platform === "win32" && !demoMode) {
    const psPath = await resolveAllowedBinary("powershell.exe");
    return {
      platform: process.platform,
      isLinux: false,
      demoMode: false,
      isRoot: false,
      sudoDmidecodeReady: Boolean(psPath),
      binaries: {
        "Win32_Processor": psPath ? `${psPath} (CIM)` : null,
        "Win32_PhysicalMemory": psPath ? `${psPath} (CIM)` : null,
        "MSFT_PhysicalDisk": psPath ? `${psPath} (CIM)` : null,
        "Win32_VideoController": psPath ? `${psPath} (CIM)` : null,
      },
      procReadable: {
        cpuinfo: true,
        meminfo: true,
        dmiId: true,
      },
    };
  }

  if (!isLinux) {
    return {
      platform: process.platform,
      isLinux: false,
      demoMode,
      isRoot: false,
      sudoDmidecodeReady: demoMode,
      binaries: {
        lscpu: demoMode ? "/usr/bin/lscpu (demo)" : null,
        lsblk: demoMode ? "/usr/bin/lsblk (demo)" : null,
        free: demoMode ? "/usr/bin/free (demo)" : null,
        lspci: demoMode ? "/usr/bin/lspci (demo)" : null,
        dmidecode: demoMode ? "/usr/sbin/dmidecode (demo)" : null,
        "nvidia-smi": demoMode ? "/usr/bin/nvidia-smi (demo)" : null,
      },
      procReadable: {
        cpuinfo: demoMode,
        meminfo: demoMode,
        dmiId: demoMode,
      },
    };
  }

  const names = ["lscpu", "lsblk", "free", "lspci", "dmidecode", "nvidia-smi"];
  const resolvedEntries = await Promise.all(
    names.map(async (name) => [name, await resolveAllowedBinary(name)] as const)
  );
  const binaries = Object.fromEntries(resolvedEntries);

  let sudoDmidecodeReady = false;
  const dmidecodePath = binaries.dmidecode;
  if (dmidecodePath) {
    if (isRoot) {
      sudoDmidecodeReady = true;
    } else if (await resolveAllowedBinary("sudo")) {
      try {
        await executeAllowListedBinary("sudo", ["-n", dmidecodePath, "-V"]);
        sudoDmidecodeReady = true;
      } catch {
        sudoDmidecodeReady = false;
      }
    }
  }

  const [cpuinfo, meminfo, dmiId] = await Promise.all([
    isReadable("/proc/cpuinfo"),
    isReadable("/proc/meminfo"),
    isReadable("/sys/class/dmi/id/product_name"),
  ]);

  return {
    platform: process.platform,
    isLinux: true,
    demoMode,
    isRoot,
    sudoDmidecodeReady,
    binaries,
    procReadable: { cpuinfo, meminfo, dmiId },
  };
}

/**
 * Realistic raw Linux command fixtures used strictly when DEMO_MODE=true
 * (or running on non-Linux dev hosts). All outputs flow through the exact same
 * production parsers as live Linux execution.
 */
export const DEMO_RAW_FIXTURES = {
  lscpuJson: JSON.stringify({
    lscpu: [
      { field: "Architecture:", data: "x86_64" },
      { field: "CPU op-mode(s):", data: "32-bit, 64-bit" },
      { field: "CPU(s):", data: "16" },
      { field: "Thread(s) per core:", data: "2" },
      { field: "Core(s) per socket:", data: "8" },
      { field: "Socket(s):", data: "1" },
      { field: "Vendor ID:", data: "AuthenticAMD" },
      { field: "Model name:", data: "AMD Ryzen 7 7840HS w/ Radeon 780M Graphics" },
      { field: "CPU max MHz:", data: "5137.0000" },
      { field: "CPU min MHz:", data: "400.0000" },
      { field: "Virtualization:", data: "AMD-V" },
      { field: "L1d cache:", data: "256 KiB (8 instances)" },
      { field: "L2 cache:", data: "8 MiB (8 instances)" },
      { field: "L3 cache:", data: "16 MiB (1 instance)" },
    ],
  }),
  freeBytes: `               total        used        free      shared  buff/cache   available
Mem:     16059068416  5421842432  4123451392   412340224  6926114816 10185023488
Swap:     8589930496           0  8589930496
`,
  dmidecodeMemory: `# dmidecode 3.5
Getting SMBIOS data from sysfs.
SMBIOS 3.5.0 present.

Handle 0x0012, DMI type 16, 23 bytes
Physical Memory Array
	Location: System Board Or Motherboard
	Use: System Memory
	Error Correction Type: None
	Maximum Capacity: 64 GB
	Error Information Handle: Not Provided
	Number Of Devices: 2

Handle 0x0013, DMI type 17, 92 bytes
Memory Device
	Array Handle: 0x0012
	Error Information Handle: Not Provided
	Total Width: 64 bits
	Data Width: 64 bits
	Size: 16 GB
	Form Factor: SODIMM
	Set: None
	Locator: DIMM 0
	Bank Locator: P0 CHANNEL A
	Type: DDR5
	Type Detail: Synchronous Unbuffered (Unregistered)
	Speed: 5600 MT/s
	Manufacturer: Crucial Technology
	Serial Number: E7284910
	Asset Tag: 9876543210
	Part Number: CT16G56C46S5.M8G1
	Rank: 1
	Configured Memory Speed: 5600 MT/s

Handle 0x0014, DMI type 17, 92 bytes
Memory Device
	Array Handle: 0x0012
	Error Information Handle: Not Provided
	Total Width: Unknown
	Data Width: Unknown
	Size: No Module Installed
	Form Factor: Unknown
	Set: None
	Locator: DIMM 1
	Bank Locator: P0 CHANNEL B
	Type: Unknown
	Type Detail: Unknown
`,
  lsblkJson: JSON.stringify({
    blockdevices: [
      {
        name: "nvme0n1",
        size: 1024209543168,
        type: "disk",
        mountpoint: null,
        model: "Samsung SSD 990 PRO 1TB",
        rota: false,
        tran: "nvme",
        children: [
          {
            name: "nvme0n1p1",
            size: 536870912,
            type: "part",
            mountpoint: "/boot/efi",
            model: null,
            rota: false,
            tran: null,
          },
          {
            name: "nvme0n1p2",
            size: 1023670575104,
            type: "part",
            mountpoint: "/",
            model: null,
            rota: false,
            tran: null,
          },
        ],
      },
      {
        name: "sda",
        size: 2000398934016,
        type: "disk",
        mountpoint: null,
        model: "Crucial MX500 2TB",
        rota: false,
        tran: "sata",
        children: [
          {
            name: "sda1",
            size: 2000397885440,
            type: "part",
            mountpoint: "/mnt/data",
            model: null,
            rota: false,
            tran: null,
          },
        ],
      },
    ],
  }),
  lspciGpu: `01:00.0 VGA compatible controller [0300]: NVIDIA Corporation AD107M [GeForce RTX 4060 Max-Q / Mobile] [10de:28e0] (rev a1)
	Subsystem: Lenovo Device [17aa:3c0b]
	Kernel driver in use: nvidia
	Kernel modules: nouveau, nvidia_drm, nvidia
c4:00.0 VGA compatible controller [0300]: Advanced Micro Devices, Inc. [AMD/ATI] Phoenix1 [1002:15bf] (rev c2)
	Subsystem: Lenovo Device [17aa:3c0b]
	Kernel driver in use: amdgpu
	Kernel modules: amdgpu
`,
  nvidiaSmi: `NVIDIA GeForce RTX 4060 Laptop GPU, 8188, 3120, 560.35.03, 44`,
};
