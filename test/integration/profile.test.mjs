import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { hipsPaths } from "../../dist/shared/paths.js";
import {
  ModelConfigInputError,
  ensureDefaultProfile,
  initProfile,
  isProfileInitialized,
  readModelConfig,
  updateModelConfig,
} from "../../dist/service/profile.js";

function tempHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hips-profile-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, ".hips");
}

test("ensureDefaultProfile creates the DeepSeek default config without overwriting", (t) => {
  const home = tempHome(t);
  ensureDefaultProfile(home);
  assert.equal(isProfileInitialized(home), true);
  const config = readModelConfig(home);
  assert.equal(config.provider, "openai-compatible");
  assert.equal(config.baseUrl, "https://api.deepseek.com/v1");
  assert.equal(config.model, "deepseek-chat");
  assert.equal(config.apiKeyConfigured, false);

  updateModelConfig(home, {
    provider: "anthropic",
    baseUrl: "https://api.anthropic.com",
    model: "claude",
    apiKey: "secret",
  });
  ensureDefaultProfile(home);
  const preserved = readModelConfig(home);
  assert.equal(preserved.provider, "anthropic");
  assert.equal(preserved.model, "claude");
  assert.equal(preserved.apiKeyConfigured, true);
});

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

test("readModelConfig and updateModelConfig preserve keys and update only model section", (t) => {
  const home = tempHome(t);
  const paths = initProfile(home, {
    provider: "openai-compatible",
    baseUrl: "http://127.0.0.1:4321/v1/",
    model: "mock-model",
    apiKey: 'key-"value"\\end',
  });
  const fsExtra = `\n# keep this comment\n[other]\nvalue = "stay"\n`;
  fs.appendFileSync(paths.configFile, fsExtra);
  const initial = readModelConfig(home);
  assert.equal(initial.provider, "openai-compatible");
  assert.equal(initial.baseUrl, "http://127.0.0.1:4321/v1");
  assert.equal(initial.model, "mock-model");
  assert.equal(initial.apiKeyConfigured, true);
  assert.equal(initial.configPath, paths.configFile);
  assert.doesNotMatch(JSON.stringify(initial), /key-|api_key/);

  const updated = updateModelConfig(home, {
    provider: "anthropic",
    baseUrl: "https://api.anthropic.com/",
    model: "claude-test",
  });
  assert.equal(updated.provider, "anthropic");
  assert.equal(updated.baseUrl, "https://api.anthropic.com");
  assert.equal(updated.model, "claude-test");
  assert.equal(updated.apiKeyConfigured, true);
  let text = fs.readFileSync(paths.configFile, "utf8");
  assert.match(text, /^provider = "anthropic"$/m);
  assert.match(text, /^base_url = "https:\/\/api\.anthropic\.com"$/m);
  assert.match(text, /^model = "claude-test"$/m);
  assert.match(text, /^api_key = "key-\\"value\\"\\\\end"$/m);
  assert.match(text, /^\[other\]$/m);
  assert.match(text, /keep this comment/);

  const replaced = updateModelConfig(home, {
    provider: "openai-compatible",
    baseUrl: "http://127.0.0.1:4321/v1",
    model: "mock-model",
    apiKey: "new-key",
  });
  assert.equal(replaced.apiKeyConfigured, true);
  text = fs.readFileSync(paths.configFile, "utf8");
  assert.match(text, /^api_key = "new-key"$/m);
  assert.doesNotMatch(text, /key-\\"value\\"/);

  const cleared = updateModelConfig(home, {
    provider: "openai-compatible",
    baseUrl: "http://127.0.0.1:4321/v1",
    model: "mock-model",
    clearApiKey: true,
  });
  assert.equal(cleared.apiKeyConfigured, false);
  assert.match(fs.readFileSync(paths.configFile, "utf8"), /^api_key = ""$/m);

  assert.throws(
    () =>
      updateModelConfig(home, {
        provider: "bad-provider",
        baseUrl: "http://127.0.0.1:4321/v1",
        model: "m",
      }),
    (error) => error instanceof ModelConfigInputError,
  );
  assert.throws(
    () =>
      updateModelConfig(home, {
        provider: "openai-compatible",
        baseUrl: "ftp://example.test",
        model: "m",
      }),
    (error) => error instanceof ModelConfigInputError,
  );
  assert.throws(
    () =>
      updateModelConfig(home, {
        provider: "openai-compatible",
        baseUrl: "http://127.0.0.1:4321/v1",
        model: "m",
        apiKey: "a",
        clearApiKey: true,
      }),
    (error) => error instanceof ModelConfigInputError,
  );
});

test("updateModelConfig writes and clears thinking depth settings by provider", (t) => {
  const home = tempHome(t);
  const paths = initProfile(home, {
    provider: "openai-compatible",
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
    apiKey: "secret",
  });
  assert.equal(readModelConfig(home).thinking, "off");

  const enabled = updateModelConfig(home, {
    provider: "openai-compatible",
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
    thinking: "high",
  });
  assert.equal(enabled.thinking, "high");
  let text = fs.readFileSync(paths.configFile, "utf8");
  assert.match(text, /^reasoning = true$/m);
  assert.match(text, /^thinking = "high"$/m);
  assert.match(text, /^\[model\.default\.compat\]$/m);
  assert.match(text, /^thinking_format = "deepseek"$/m);
  assert.match(text, /^\[model\.default\.compat\.reasoning_effort_map\]$/m);
  assert.match(text, /^high = "high"$/m);
  assert.equal(readModelConfig(home).apiKeyConfigured, true);

  const preserved = updateModelConfig(home, {
    provider: "openai-compatible",
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
  });
  assert.equal(preserved.thinking, "high");
  text = fs.readFileSync(paths.configFile, "utf8");
  assert.match(text, /^\[model\.default\.compat\.reasoning_effort_map\]$/m);

  const anthropic = updateModelConfig(home, {
    provider: "anthropic",
    baseUrl: "https://api.anthropic.com",
    model: "claude-sonnet-4-5",
    thinking: "high",
  });
  assert.equal(anthropic.thinking, "high");
  text = fs.readFileSync(paths.configFile, "utf8");
  assert.match(text, /^anthropic_thinking = "budget"$/m);
  assert.match(text, /^\[model\.default\.compat\.thinking_budget_map\]$/m);
  assert.doesNotMatch(text, /^thinking_format = /m);
  assert.doesNotMatch(text, /reasoning_effort_map/);

  const disabled = updateModelConfig(home, {
    provider: "anthropic",
    baseUrl: "https://api.anthropic.com",
    model: "claude-sonnet-4-5",
    thinking: "off",
  });
  assert.equal(disabled.thinking, "off");
  text = fs.readFileSync(paths.configFile, "utf8");
  assert.doesNotMatch(text, /^reasoning = /m);
  assert.doesNotMatch(text, /^thinking = /m);
  assert.doesNotMatch(text, /anthropic_thinking|thinking_budget_map|thinking_format/);

  assert.throws(
    () =>
      updateModelConfig(home, {
        provider: "anthropic",
        baseUrl: "https://api.anthropic.com",
        model: "claude-sonnet-4-5",
        thinking: "ultra",
      }),
    (error) => error instanceof ModelConfigInputError,
  );
});

test("thinking config preserves custom compat and adjusts Anthropic budgets to max_tokens", (t) => {
  const home = tempHome(t);
  const paths = initProfile(home, {
    provider: "openai-compatible",
    baseUrl: "https://example.com/v1",
    model: "custom-model",
    apiKey: "secret",
  });
  fs.writeFileSync(
    paths.configFile,
    fs
      .readFileSync(paths.configFile, "utf8")
      .replace(
        /(api_key = "secret"\n)/,
        '$1reasoning = true\nthinking = "high"\nmax_tokens = 4096\n[model.default.compat]\nthinking_format = "openai"\n',
      ),
  );

  updateModelConfig(home, {
    provider: "openai-compatible",
    baseUrl: "https://example.com/v1",
    model: "custom-model",
    apiKey: "new-secret",
  });
  let text = fs.readFileSync(paths.configFile, "utf8");
  assert.match(text, /^reasoning = true$/m);
  assert.match(text, /^thinking = "high"$/m);
  assert.match(text, /^thinking_format = "openai"$/m);

  const anthropic = updateModelConfig(home, {
    provider: "anthropic",
    baseUrl: "https://api.anthropic.com",
    model: "claude-sonnet-4-5",
    thinking: "high",
  });
  assert.equal(anthropic.thinking, "high");
  text = fs.readFileSync(paths.configFile, "utf8");
  assert.match(text, /^max_tokens = 4096$/m);
  assert.match(text, /^high = 4095$/m);
  assert.match(text, /^max = 4095$/m);
  assert.doesNotMatch(text, /^high = 4096$/m);
});

test("readModelConfig accepts TOML literal, multiline and escaped strings", (t) => {
  const home = tempHome(t);
  const paths = initProfile(home, {
    provider: "openai-compatible",
    baseUrl: "http://127.0.0.1:4321/v1",
    model: "mock-model",
    apiKey: "old-key",
  });
  fs.writeFileSync(
    paths.configFile,
    [
      "version = 1",
      "",
      "[agent]",
      'model = "default"',
      "",
      "[model.default] # keep table comment",
      "provider = 'anthropic'",
      'base_url = "https://api.anthropic.com/v1"',
      "model = '''claude",
      "multi'''",
      "api_key = 'sk-literal'",
      'extra = "keep me"',
      "",
      "[other]",
      'value = "stay"',
      "",
    ].join("\n"),
  );
  const parsed = readModelConfig(home);
  assert.equal(parsed.provider, "anthropic");
  assert.equal(parsed.baseUrl, "https://api.anthropic.com/v1");
  assert.equal(parsed.model, "claude\nmulti");
  assert.equal(parsed.apiKeyConfigured, true);

  const updated = updateModelConfig(home, {
    provider: "openai-compatible",
    baseUrl: "http://127.0.0.1:4321/v1",
    model: "mock-model",
    apiKey: "claude-\\U0001F600",
  });
  assert.equal(updated.apiKeyConfigured, true);
  assert.equal(readModelConfig(home).model, "mock-model");
  const text = fs.readFileSync(paths.configFile, "utf8");
  assert.match(text, /^\[model\.default\] # keep table comment$/m);
  assert.match(text, /^extra = "keep me"$/m);
  assert.match(text, /^\[other\]$/m);
  assert.match(text, /^value = "stay"$/m);

  fs.writeFileSync(
    paths.configFile,
    [
      "[model.default]",
      'provider = "openai-compatible"',
      'base_url = "http://127.0.0.1:4321/v1"',
      'model = "claude-\\U0001F600-\\u0041"',
      'api_key = "old-key"',
      "",
    ].join("\n"),
  );
  const escaped = readModelConfig(home);
  assert.equal(escaped.model, "claude-😀-A");
  assert.equal(escaped.apiKeyConfigured, true);

  fs.writeFileSync(
    paths.configFile,
    [
      "[model.default]",
      'provider = "openai-compatible"',
      'base_url = """https://api.example.test/v1"""',
      'model = """claude',
      'model = "fake"',
      "[not-a-table]",
      'end"""',
      'api_key = "old-key"',
      'extra = """',
      'provider = "fake"',
      "[also-not-a-table]",
      '"""',
      "",
      "[other]",
      'value = "stay"',
      "",
    ].join("\n"),
  );
  const nested = readModelConfig(home);
  assert.equal(nested.provider, "openai-compatible");
  assert.equal(nested.model, 'claude\nmodel = "fake"\n[not-a-table]\nend');
  updateModelConfig(home, {
    provider: "openai-compatible",
    baseUrl: "http://127.0.0.1:4321/v1",
    model: "mock-model",
  });
  const nestedText = fs.readFileSync(paths.configFile, "utf8");
  assert.match(nestedText, /^model = "mock-model"$/m);
  assert.match(nestedText, /^extra = """$/m);
  assert.match(nestedText, /^\[other\]$/m);
  assert.match(nestedText, /^value = "stay"$/m);

  fs.writeFileSync(
    paths.configFile,
    [
      "[ model.default ]",
      'provider = "openai-compatible"',
      'base_url = """https://api.example.test/v1"""',
      'model = """claude-\\',
      '  multi"""',
      'api_key = "old-key"',
      "",
    ].join("\n"),
  );
  const multiline = readModelConfig(home);
  assert.equal(multiline.baseUrl, "https://api.example.test/v1");
  assert.equal(multiline.model, "claude-multi");

  fs.writeFileSync(
    paths.configFile,
    [
      "[agent]",
      'prompt = """',
      "[model.default]",
      'provider = "fake"',
      'base_url = "http://fake"',
      'model = "fake-model"',
      '"""',
      "",
      "[model.default]",
      '"provider" = "openai-compatible"',
      "base_url = 'http://127.0.0.1:4321/v1'",
      'model = "mock-model"',
      'extra.note = """',
      'model = "decoy"',
      "[not-a-table]",
      '"""',
      'extra = ["""',
      'model = "decoy2"',
      "[also-not-a-table]",
      '"""]',
      'api_key = "old-key"',
      "",
    ].join("\n"),
  );
  const advanced = readModelConfig(home);
  assert.equal(advanced.provider, "openai-compatible");
  assert.equal(advanced.baseUrl, "http://127.0.0.1:4321/v1");
  assert.equal(advanced.model, "mock-model");
  assert.equal(advanced.apiKeyConfigured, true);
  updateModelConfig(home, {
    provider: "openai-compatible",
    baseUrl: "http://127.0.0.1:4321/v1",
    model: "updated-model",
  });
  const advancedText = fs.readFileSync(paths.configFile, "utf8");
  assert.match(advancedText, /^model = "updated-model"$/m);
  assert.match(advancedText, /^model = "decoy"$/m);
  assert.match(advancedText, /^model = "decoy2"$/m);
  assert.match(advancedText, /^model = "fake-model"$/m);
  assert.equal(readModelConfig(home).model, "updated-model");

  fs.writeFileSync(
    paths.configFile,
    [
      '["model".default] # quoted header',
      'provider = "openai-compatible"',
      'base_url = "http://127.0.0.1:4321/v1"',
      'model = "crlf-model"',
      'api_key = "old-key"',
      "",
    ].join("\r\n"),
  );
  assert.equal(readModelConfig(home).model, "crlf-model");
  updateModelConfig(home, {
    provider: "openai-compatible",
    baseUrl: "http://127.0.0.1:4321/v1",
    model: "mock-model",
  });
  const crlfText = fs.readFileSync(paths.configFile, "utf8");
  assert.equal(crlfText.replace(/\r\n/g, "").includes("\n"), false);
  assert.match(crlfText, /^model = "mock-model"\r$/m);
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
