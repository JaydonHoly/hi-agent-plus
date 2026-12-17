import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { hipsPaths } from "../../dist/shared/paths.js";
import { initProfile } from "../../dist/service/profile.js";

export function createTempProfile(options) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hips-test-"));
  const home = path.join(dir, ".hips");
  initProfile(home, {
    provider: options.provider ?? "openai-compatible",
    baseUrl: options.baseUrl,
    model: options.model ?? "mock-model",
    apiKey: options.apiKey ?? "test-key",
  });
  return {
    dir,
    home,
    paths: {
      ...hipsPaths(home),
      memoryFile: path.join(home, "data", "memory", "memory.jsonl"),
    },
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
