import assert from "node:assert/strict";
import test from "node:test";
import { parseLscpuOutput, parseProcCpuinfo } from "../src/tools/cpu.js";
import { DEMO_RAW_FIXTURES } from "../src/tools/executor.js";
import { parseLspciGpuOutput, parseNvidiaSmiOutput } from "../src/tools/gpu.js";
import {
  parseDmidecodeMemory,
  parseFreeOutput,
  parseProcMeminfo,
} from "../src/tools/memory.js";
import { parseLsblkOutput } from "../src/tools/storage.js";
import {
  parseWin32CpuJson,
  parseWin32GpuJson,
  parseWin32MemoryJson,
  parseWin32MemoryTopologyJson,
  parseWin32StorageJson,
} from "../src/tools/windows.js";

test("parseLscpuOutput handles both JSON and classic text formats", () => {
  const fromJson = parseLscpuOutput(DEMO_RAW_FIXTURES.lscpuJson);
  assert.equal(fromJson.modelName, "AMD Ryzen 7 7840HS w/ Radeon 780M Graphics");
  assert.equal(fromJson.physicalCores, 8);
  assert.equal(fromJson.logicalCpus, 16);
  assert.equal(fromJson.virtualization, "AMD-V");
  assert.equal(fromJson.caches["L3 cache"], "16 MiB (1 instance)");

  const classic = `Architecture: x86_64
CPU(s): 12
Thread(s) per core: 2
Core(s) per socket: 6
Socket(s): 1
Model name: Intel(R) Core(TM) i7-1255U
L3 cache: 12 MiB
`;
  const fromText = parseLscpuOutput(classic);
  assert.equal(fromText.modelName, "Intel(R) Core(TM) i7-1255U");
  assert.equal(fromText.physicalCores, 6);
  assert.equal(fromText.logicalCpus, 12);
});

test("parseProcCpuinfo parses fallback /proc/cpuinfo cleanly", () => {
  const proc = `processor\t: 0
vendor_id\t: GenuineIntel
model name\t: Intel Core Ultra 7
physical id\t: 0
core id\t\t: 0

processor\t: 1
vendor_id\t: GenuineIntel
model name\t: Intel Core Ultra 7
physical id\t: 0
core id\t\t: 0
`;
  const parsed = parseProcCpuinfo(proc);
  assert.equal(parsed.modelName, "Intel Core Ultra 7");
  assert.equal(parsed.logicalCpus, 2);
  assert.equal(parsed.physicalCores, 1);
});

test("parseDmidecodeMemory calculates RAM slots and upgrade headroom accurately", () => {
  const topo = parseDmidecodeMemory(DEMO_RAW_FIXTURES.dmidecodeMemory, true);
  assert.equal(topo.maximumCapacityGB, 64);
  assert.equal(topo.totalSlots, 2);
  assert.equal(topo.usedSlots, 1);
  assert.equal(topo.freeSlots, 1);
  assert.equal(topo.installedTotalGB, 16);
  assert.equal(topo.maxModulePerSlotGB, 32);
  assert.equal(topo.addableIntoFreeSlotsGB, 32);
  assert.equal(topo.maxGainWithReplacementGB, 48);
  assert.equal(topo.slots.length, 2);
  assert.equal(topo.slots[0].type, "DDR5");
  assert.equal(topo.slots[0].speedMTs, 5600);
  assert.equal(topo.slots[1].populated, false);
  assert.match(topo.upgradeAssessment, /1 free slot\(s\) available; you can add up to 32 GB/);

  const populatedOnly = parseDmidecodeMemory(DEMO_RAW_FIXTURES.dmidecodeMemory, false);
  assert.equal(populatedOnly.slots.length, 1);
});

test("parseDmidecodeMemory detects soldered non-upgradeable RAM", () => {
  const soldered = `Handle 0x0010, DMI type 16, 23 bytes
Physical Memory Array
	Location: System Board Or Motherboard
	Use: System Memory
	Maximum Capacity: 16 GB
	Number Of Devices: 1

Handle 0x0011, DMI type 17, 92 bytes
Memory Device
	Size: 16 GB
	Form Factor: Row Of Chips
	Locator: Controller0-ChannelA
	Type: LPDDR5
	Speed: 6400 MT/s
`;
  const topo = parseDmidecodeMemory(soldered, true);
  assert.equal(topo.freeSlots, 0);
  assert.match(topo.upgradeAssessment, /soldered/i);
});

test("parseFreeOutput and parseProcMeminfo normalize memory sizes", () => {
  const freeMem = parseFreeOutput(DEMO_RAW_FIXTURES.freeBytes);
  assert.equal(freeMem.totalBytes, 16059068416);
  assert.ok(freeMem.totalGiB > 14.9 && freeMem.totalGiB < 15.1);

  const procMem = parseProcMeminfo(
    "MemTotal:       16384000 kB\nMemFree:         4096000 kB\nMemAvailable:    8192000 kB\nSwapTotal:       2048000 kB\nSwapFree:        2048000 kB\n"
  );
  assert.equal(procMem.totalBytes, 16384000 * 1024);
  assert.equal(procMem.availableBytes, 8192000 * 1024);
});

test("parseLsblkOutput classifies NVMe vs SATA SSD and respects filters", () => {
  const all = parseLsblkOutput(DEMO_RAW_FIXTURES.lsblkJson);
  assert.equal(all.totalPhysicalDrives, 2);
  assert.equal(all.drives[0].name, "nvme0n1");
  assert.equal(all.drives[0].isNvme, true);
  assert.equal(all.drives[0].mediaKind, "NVMe SSD");
  assert.deepEqual(all.drives[0].mountpoints, ["/boot/efi", "/"]);

  assert.equal(all.drives[1].name, "sda");
  assert.equal(all.drives[1].isNvme, false);
  assert.equal(all.drives[1].isSsd, true);
  assert.equal(all.drives[1].mediaKind, "SATA/Other SSD");

  const filtered = parseLsblkOutput(DEMO_RAW_FIXTURES.lsblkJson, {
    deviceName: "nvme0n1",
    includePartitions: false,
  });
  assert.equal(filtered.totalPhysicalDrives, 1);
  assert.equal(filtered.drives[0].partitions.length, 0);
});

test("parseLspciGpuOutput and parseNvidiaSmiOutput parse hybrid GPU setup", () => {
  const gpus = parseLspciGpuOutput(DEMO_RAW_FIXTURES.lspciGpu);
  assert.equal(gpus.length, 2);
  assert.equal(gpus[0].vendor, "NVIDIA");
  assert.equal(gpus[0].kernelDriverInUse, "nvidia");
  assert.equal(gpus[1].vendor, "AMD");
  assert.equal(gpus[1].kernelDriverInUse, "amdgpu");

  const smi = parseNvidiaSmiOutput(DEMO_RAW_FIXTURES.nvidiaSmi);
  assert.equal(smi.length, 1);
  assert.equal(smi[0].memoryTotalMiB, 8188);
  assert.equal(smi[0].driverVersion, "560.35.03");
});

test("Windows CIM parsers normalize 8 GB DDR4 laptop hardware accurately", () => {
  const cpu = parseWin32CpuJson(
    JSON.stringify({
      Name: "Intel(R) Core(TM) i5-10300H CPU @ 2.50GHz",
      Manufacturer: "GenuineIntel",
      Architecture: 9,
      NumberOfCores: 4,
      NumberOfLogicalProcessors: 8,
      MaxClockSpeed: 2496,
      L2CacheSize: 1024,
      L3CacheSize: 8192,
      VirtualizationFirmwareEnabled: false,
    })
  );
  assert.equal(cpu.physicalCores, 4);
  assert.equal(cpu.logicalCpus, 8);
  assert.equal(cpu.architecture, "x86_64");

  const mem = parseWin32MemoryJson(
    JSON.stringify({ TotalVisibleMemorySize: 8215604, FreePhysicalMemory: 1294368 })
  );
  assert.ok(mem.totalGiB > 7.8 && mem.totalGiB < 7.9);

  const topo = parseWin32MemoryTopologyJson(
    JSON.stringify({
      modules: [
        {
          DeviceLocator: "ChannelA-DIMM0",
          BankLabel: "BANK 0",
          Capacity: 8589934592,
          Speed: 3200,
          ConfiguredClockSpeed: 2933,
          SMBIOSMemoryType: 26,
          FormFactor: 12,
          Manufacturer: "Kingston",
          PartNumber: "ACR32D4S2S1ME-8",
        },
      ],
      arrays: [{ MaxCapacity: 8388608, MaxCapacityEx: 8388608, MemoryDevices: 2, Use: 3 }],
    }),
    true
  );
  assert.equal(topo.installedTotalGB, 8);
  assert.equal(topo.totalSlots, 2);
  assert.equal(topo.usedSlots, 1);
  assert.equal(topo.freeSlots, 1);
  assert.equal(topo.slots[0].type, "DDR4");
  assert.equal(topo.slots[0].formFactor, "SODIMM");
  assert.match(topo.upgradeAssessment, /under-reports/i);

  const storage = parseWin32StorageJson(
    JSON.stringify({
      FriendlyName: "KINGSTON OM8PCP3512F-AA",
      MediaType: 4,
      BusType: 17,
      Size: 512110190592,
      DeviceId: "0",
    })
  );
  assert.equal(storage.drives[0].isNvme, true);
  assert.equal(storage.drives[0].mediaKind, "NVMe SSD");

  const gpus = parseWin32GpuJson(
    JSON.stringify([
      {
        Name: "NVIDIA GeForce GTX 1650",
        AdapterCompatibility: "NVIDIA",
        AdapterRAM: 4293918720,
        DriverVersion: "31.0.15.3742",
        PNPDeviceID: "PCI\\VEN_10DE&DEV_1F99",
      },
    ])
  );
  assert.equal(gpus[0].vendor, "NVIDIA");
  assert.equal(gpus[0].pciId, "10de:1f99");
});
