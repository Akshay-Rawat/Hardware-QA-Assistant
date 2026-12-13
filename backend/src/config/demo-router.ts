import { CpuInfo } from "../tools/cpu.js";
import { ToolResult } from "../tools/executor.js";
import { GpuInfo } from "../tools/gpu.js";
import { MemorySummary, MemoryTopology } from "../tools/memory.js";
import { StorageInfo } from "../tools/storage.js";

export interface PlannedToolCall {
  toolName: string;
  args: Record<string, unknown>;
}

/**
 * Deterministic keyword router used only when neither Ollama nor a Gemini API key
 * is configured, so the allow-listed inspection & parser pipeline can still be tested.
 */
export function planDemoRouterTools(message: string): PlannedToolCall[] {
  const q = message.toLowerCase();
  const planned: PlannedToolCall[] = [];

  const mentionsRam =
    /\b(ram|memory|dimm|sodimm|slot|slots|ddr\d?|upgrade|swap)\b/.test(q);
  const mentionsUpgradeOrSlots =
    /\b(upgrade|add|more|slot|slots|max|maximum|capacity|speed|ddr\d?|stick)\b/.test(q);
  const mentionsStorage =
    /\b(ssd|hdd|nvme|sata|disk|drive|storage|partition|mount|mountpoint)\b/.test(q);
  const mentionsCpu =
    /\b(cpu|processor|core|cores|thread|threads|ryzen|intel|amd|cache|clock|mhz|ghz)\b/.test(q);
  const mentionsGpu =
    /\b(gpu|graphics|vram|nvidia|radeon|geforce|rtx|driver|display|video)\b/.test(q);
  const mentionsOverview =
    /\b(spec|specs|hardware|system|everything|overview|all)\b/.test(q);

  if (mentionsOverview) {
    return [
      { toolName: "get_cpu_info", args: {} },
      { toolName: "get_memory_topology", args: { include_empty_slots: true } },
      { toolName: "get_memory_summary", args: {} },
      { toolName: "get_storage_devices", args: { include_partitions: true } },
      { toolName: "get_gpu_info", args: {} },
    ];
  }

  if (mentionsRam) {
    if (mentionsUpgradeOrSlots) {
      planned.push({ toolName: "get_memory_topology", args: { include_empty_slots: true } });
    }
    planned.push({ toolName: "get_memory_summary", args: {} });
  }
  if (mentionsStorage) {
    planned.push({ toolName: "get_storage_devices", args: { include_partitions: true } });
  }
  if (mentionsCpu) {
    planned.push({ toolName: "get_cpu_info", args: {} });
  }
  if (mentionsGpu) {
    planned.push({ toolName: "get_gpu_info", args: {} });
  }

  // Default fallback if question is unrecognized
  if (planned.length === 0) {
    planned.push(
      { toolName: "get_cpu_info", args: {} },
      { toolName: "get_memory_summary", args: {} },
      { toolName: "get_storage_devices", args: { include_partitions: false } },
      { toolName: "get_gpu_info", args: {} }
    );
  }

  return planned;
}

export function synthesizeDemoRouterReply(results: ToolResult<unknown>[]): string {
  const sections: string[] = [];

  for (const res of results) {
    if (res.status === "unavailable" || res.status === "error") {
      sections.push(`- **${res.toolName}**: Data unavailable (${res.error ?? "tool failed"}).`);
      continue;
    }

    if (res.toolName === "get_memory_topology") {
      const d = res.data as MemoryTopology;
      if (res.status === "partial" || d.totalSlots === null) {
        sections.push(
          `**Memory Topology (Partial — non-root fallback):** Installed total is ~${d.installedTotalGB ?? "unknown"} GB. ${d.upgradeAssessment}`
        );
      } else {
        const installedTypes = d.slots
          .filter((s) => s.populated)
          .map((s) => `${s.sizeGB} GB ${s.type ?? ""} ${s.speedMTs ? `@ ${s.speedMTs} MT/s` : ""}`.trim());
        sections.push(
          `**RAM & Upgrade Headroom:** You have **${d.installedTotalGB} GB** installed (${installedTypes.join(", ")}) in **${d.usedSlots} of ${d.totalSlots}** slots (${d.freeSlots} free). ${d.upgradeAssessment}`
        );
      }
    } else if (res.toolName === "get_memory_summary") {
      const d = res.data as MemorySummary;
      sections.push(
        `**Live OS Memory:** ${d.totalGiB} GiB usable total, ${d.availableGiB} GiB available.`
      );
    } else if (res.toolName === "get_storage_devices") {
      const d = res.data as StorageInfo;
      if (d.drives.length === 0) {
        sections.push("**Storage:** No physical block devices detected.");
      } else {
        const lines = d.drives.map(
          (drv) =>
            `- \`${drv.name}\` (${drv.model ?? "Unknown model"}): **${drv.sizeGB} GB** — **${drv.mediaKind}**${
              drv.mountpoints.length ? ` (mounted at ${drv.mountpoints.join(", ")})` : ""
            }`
        );
        sections.push(`**Storage Drives:**\n${lines.join("\n")}`);
      }
    } else if (res.toolName === "get_cpu_info") {
      const d = res.data as CpuInfo;
      sections.push(
        `**CPU:** ${d.modelName ?? "Unknown"} (${d.architecture ?? "unknown arch"}) — **${d.physicalCores ?? "?"} physical cores / ${d.logicalCpus ?? "?"} threads**, max ${d.maxMhz ? `${d.maxMhz} MHz` : "unknown clock"}${
          d.caches["L3 cache"] ? `, L3 cache: ${d.caches["L3 cache"]}` : ""
        }.`
      );
    } else if (res.toolName === "get_gpu_info") {
      const d = res.data as GpuInfo;
      if (d.gpus.length === 0) {
        sections.push("**GPU:** No display controllers detected.");
      } else {
        const lines = d.gpus.map(
          (g) =>
            `- **${g.vendor}** (${g.pciSlot}): ${g.description} | driver: \`${g.kernelDriverInUse ?? "none"}\`${
              g.vramTotalMiB ? ` | VRAM: ${g.vramTotalMiB} MiB` : ""
            }${g.driverVersion ? ` | NVIDIA driver: ${g.driverVersion}` : ""}`
        );
        sections.push(`**GPU(s):**\n${lines.join("\n")}`);
      }
    }
  }

  return (
    sections.join("\n\n") +
    `\n\n_[Answered by Offline Demo Router from verified tool JSON — add \`GEMINI_API_KEY\` in \`backend/.env\` or start local Ollama for full LLM reasoning.]_`
  );
}
