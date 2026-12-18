import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { hipsPaths } from "../../dist/shared/paths.js";
import { initProfile, isProfileInitialized } from "../../dist/service/profile.js";

function tempHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hips-profile-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, ".hips");
}

test("initProfile writes one config and creates the directory layout", (t) => {
  const home = tempHome(t);
  assert.equal(isProfileInitialized(home), false);
  const paths = initProfile(home, {
    provider: "openai-compatible",
    baseUrl: "http://127.0.0.1:4321/v1/",
    model: "mock-model",
    apiKey: 'key-"value"\\end',
  });
  assert.equal(isProfileInitialized(home), true);
  assert.equal(paths.configFile, hipsPaths(home).configFile);
  for (const dir of [
    paths.skillsDir,
    paths.workspaceDir,
    paths.runDir,
    paths.logsDir,
    paths.sessionMetaDir,
  ]) {
    assert.equal(fs.statSync(dir).isDirectory(), true, dir);
  }
  const skillFile = path.join(paths.skillsDir, "hips-workspace-tools", "SKILL.md");
  assert.equal(fs.existsSync(skillFile), true);
  const skill = fs.readFileSync(skillFile, "utf8");
  assert.match(skill, /name: hips-workspace-tools/);
  assert.match(skill, /hips workspace create/);
  assert.match(skill, /hips session archive/);
  const config = fs.readFileSync(paths.configFile, "utf8");
  assert.match(config, /^version = 1$/m);
  assert.match(config, /^\[agent\]$/m);
  assert.match(config, /^model = "default"$/m);
  assert.match(config, /^provider = "openai-compatible"$/m);
  assert.match(config, /^base_url = "http:\/\/127\.0\.0\.1:4321\/v1"$/m);
  assert.match(config, /^model = "mock-model"$/m);
  assert.match(config, /^api_key = "key-\\"value\\"\\\\end"$/m);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(paths.configFile).mode & 0o777, 0o600);
  }
});

test("initProfile refuses to overwrite an existing config", (t) => {
  const home = tempHome(t);
  const paths = initProfile(home, {
    provider: "anthropic",
    baseUrl: "https://example.test",
    model: "claude",
    apiKey: "secret",
  });
  const before = fs.readFileSync(paths.configFile, "utf8");
  assert.throws(
    () =>
      initProfile(home, {
        provider: "openai-compatible",
        baseUrl: "http://127.0.0.1:1",
        model: "other",
        apiKey: "",
      }),
    /已初始化/,
  );
  assert.equal(fs.readFileSync(paths.configFile, "utf8"), before);
  assert.doesNotMatch(fs.readFileSync(paths.configFile, "utf8"), /other/);
});

test("initProfile rejects invalid model inputs without creating a config", (t) => {
  const cases = [
    {
      provider: "bad-provider",
      baseUrl: "http://127.0.0.1:1",
      model: "m",
      apiKey: "",
    },
    { provider: "openai-compatible", baseUrl: "ftp://example.test", model: "m", apiKey: "" },
    { provider: "openai-compatible", baseUrl: "https://user:pass@example.test", model: "m", apiKey: "" },
    { provider: "openai-compatible", baseUrl: "https://example.test?x=1", model: "m", apiKey: "" },
    { provider: "openai-compatible", baseUrl: "http://127.0.0.1:1", model: "  ", apiKey: "" },
  ];
  for (const input of cases) {
    const home = tempHome(t);
    assert.throws(() => initProfile(home, input));
    assert.equal(isProfileInitialized(home), false);
    assert.equal(fs.existsSync(hipsPaths(home).configFile), false);
  }
});
