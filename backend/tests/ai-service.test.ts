import assert from "node:assert/strict";
import test from "node:test";
import { createTestHardwareAiService } from "../src/services/ai.service.js";
import { SystemCapabilities } from "../src/tools/executor.js";
import { getAvailableToolNames } from "../src/tools/index.js";

test("Gemini function calling loop handles RAM query, GPU follow-up, session cache, and rejected args", async () => {
  process.env.DEMO_MODE = "true";

  let callStep = 0;
  const service = createTestHardwareAiService(async ({ contents, tools }) => {
    callStep++;
    assert.equal(tools.length, 5);
    const lastUserText = JSON.stringify(contents[contents.length - 1]);

    // Turn 1: initial RAM question -> Gemini requests get_memory_topology
    if (callStep === 1) {
      return {
        role: "model",
        parts: [
          {
            functionCall: {
              name: "get_memory_topology",
              args: { include_empty_slots: true },
            },
          },
        ],
      };
    }

    // Turn 1 second round: Gemini synthesizes answer from tool JSON
    if (callStep === 2) {
      assert.match(lastUserText, /"maximumCapacityGB":64/);
      return {
        role: "model",
        parts: [
          {
            text: "You have 16 GB DDR5 installed in 1 of 2 slots. The motherboard supports up to 64 GB, so you can add up to 32 GB in the free slot.",
          },
        ],
      };
    }

    // Turn 2: follow-up GPU question + injection attempt
    if (callStep === 3) {
      return {
        role: "model",
        parts: [
          { functionCall: { name: "get_gpu_info", args: {} } },
          {
            functionCall: {
              name: "get_storage_devices",
              args: { device_name: "nvme0n1; rm -rf /" },
            },
          },
        ],
      };
    }

    if (callStep === 4) {
      assert.match(lastUserText, /GeForce RTX 4060/);
      assert.match(lastUserText, /"status":"rejected"/);
      return {
        role: "model",
        parts: [
          {
            text: "You have an NVIDIA GeForce RTX 4060 Max-Q / Mobile (8188 MiB VRAM) and an integrated AMD Phoenix1 GPU.",
          },
        ],
      };
    }

    // Turn 3: repeated RAM query -> should hit session hardware cache
    if (callStep === 5) {
      return {
        role: "model",
        parts: [
          {
            functionCall: {
              name: "get_memory_topology",
              args: { include_empty_slots: true },
            },
          },
        ],
      };
    }

    return {
      role: "model",
      parts: [{ text: "Still 16 GB in 1 of 2 slots." }],
    };
  });

  // 1. Ask RAM question
  const res1 = await service.chat({ message: "Can I add more RAM, and how much?" });
  assert.match(res1.reply, /16 GB DDR5/);
  assert.equal(res1.activeProvider, "gemini");
  assert.equal(res1.toolCalls.length, 1);
  assert.equal(res1.toolCalls[0].toolName, "get_memory_topology");
  assert.equal(res1.toolCalls[0].cached, false);

  // 2. Follow-up GPU question in same session
  const res2 = await service.chat({
    sessionId: res1.sessionId,
    message: "and what about the GPU?",
  });
  assert.match(res2.reply, /RTX 4060/);
  assert.equal(res2.toolCalls.length, 2);
  assert.equal(res2.toolCalls[0].toolName, "get_gpu_info");
  assert.equal(res2.toolCalls[1].status, "rejected");

  // 3. Re-asking RAM hits session cache
  const res3 = await service.chat({
    sessionId: res1.sessionId,
    message: "Remind me how many RAM slots I have?",
  });
  assert.equal(res3.toolCalls[0].cached, true);
});

test("Offline demo router executes allow-listed tools when no GEMINI_API_KEY is configured", async () => {
  process.env.DEMO_MODE = "true";
  const service = createTestHardwareAiService(async () => {
    throw new Error("Should not call Gemini in demo-router mode");
  }, false);

  const res = await service.chat({ message: "Can I add more RAM, and how much?" });
  assert.equal(res.activeProvider, "demo-router");
  assert.ok(res.toolCalls.some((t) => t.toolName === "get_memory_topology"));
  assert.match(res.reply, /16 GB/);
  assert.match(res.reply, /1 of 2/);
});

test("Dynamic tool registry omits tools whose binaries and fallbacks are missing", () => {
  const minimalLinuxCaps: SystemCapabilities = {
    platform: "linux",
    isLinux: true,
    demoMode: false,
    isRoot: false,
    sudoDmidecodeReady: false,
    binaries: {
      lscpu: null,
      lsblk: null,
      free: null,
      lspci: "/usr/bin/lspci",
      dmidecode: null,
      "nvidia-smi": null,
    },
    procReadable: {
      cpuinfo: true,
      meminfo: false,
      dmiId: false,
    },
  };

  const names = getAvailableToolNames(minimalLinuxCaps);
  assert.deepEqual(names, ["get_cpu_info", "get_gpu_info"]);
});
