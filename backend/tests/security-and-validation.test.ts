import assert from "node:assert/strict";
import test from "node:test";
import {
  ToolValidationError,
  executeAllowListedBinary,
  readSafeSysFile,
  resolveAllowedBinary,
  validateToolArgs,
} from "../src/tools/executor.js";
import { dispatchSafeToolCall } from "../src/tools/index.js";

test("rejects unknown or dangerous tool names", async () => {
  const cache = new Map();
  await assert.rejects(
    () => dispatchSafeToolCall("run_command", { cmd: "rm -rf /" }, cache),
    ToolValidationError
  );
  await assert.rejects(
    () => dispatchSafeToolCall("bash", {}, cache),
    ToolValidationError
  );
});

test("rejects shell injection, path traversal, and flag injection in device_name", () => {
  const rules = {
    device_name: {
      type: "string" as const,
      pattern: /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,31}$/,
    },
  };

  assert.deepEqual(validateToolArgs("get_storage_devices", { device_name: "nvme0n1" }, rules), {
    device_name: "nvme0n1",
  });

  for (const bad of [
    "nvme0n1; rm -rf /",
    "nvme0n1 && id",
    "../etc/passwd",
    "/dev/nvme0n1",
    "-la",
    "--help",
    "sda`whoami`",
  ]) {
    assert.throws(
      () => validateToolArgs("get_storage_devices", { device_name: bad }, rules),
      ToolValidationError,
      `Expected rejection for: ${bad}`
    );
  }
});

test("rejects unknown argument keys and wrong scalar types", () => {
  const rules = {
    include_empty_slots: { type: "boolean" as const, default: true },
  };
  assert.throws(
    () => validateToolArgs("get_memory_topology", { extra_flag: "--evil" }, rules),
    ToolValidationError
  );
  assert.throws(
    () => validateToolArgs("get_memory_topology", { include_empty_slots: "yes" }, rules),
    ToolValidationError
  );
});

test("blocks non-allowlisted binaries, unsafe sudo usage, and non-/proc|/sys reads", async () => {
  await assert.rejects(() => resolveAllowedBinary("bash"), ToolValidationError);
  await assert.rejects(() => executeAllowListedBinary("rm", ["-rf", "/"]), ToolValidationError);
  await assert.rejects(
    () => executeAllowListedBinary("sudo", ["/bin/bash"]),
    ToolValidationError
  );
  await assert.rejects(() => readSafeSysFile("/etc/shadow"), ToolValidationError);
  await assert.rejects(() => readSafeSysFile("/proc/../etc/passwd"), ToolValidationError);
});
