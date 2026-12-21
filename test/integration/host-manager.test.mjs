import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { AppError } from "../../dist/shared/errors.js";
import { createLogger } from "../../dist/shared/log.js";
import { HostManager } from "../../dist/service/host-manager.js";
import { createTempProfile } from "../fixtures/temp-profile.mjs";
import { readJson, waitFor } from "../fixtures/service-process.mjs";

function makeManager(profile, overrides = {}) {
  return new HostManager(profile.paths, createLogger(profile.paths.appLogFile), {
    startTimeoutMs: 10_000,
    stopTimeoutMs: 3_000,
    pollMs: 50,
    probeTimeoutMs: 600,
    ...overrides,
  });
}

async function assertHostHealthy(manager) {
  const response = await fetch(`${manager.currentClient().baseUrl}/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok" });
}

test("HostManager starts, restarts with a new generation, and stops cleanly", async (t) => {
  const profile = createTempProfile({ baseUrl: "http://127.0.0.1:1/v1" });
  t.after(() => profile.cleanup());
  const manager = makeManager(profile);
  t.after(async () => {
    try {
      await manager.stop();
    } catch {
      // Already stopped.
    }
  });

  await manager.start();
  assert.equal(manager.isRunning(), true);
  const discovery1 = readJson(profile.paths.hiboApiFile);
  assert.equal(typeof discovery1.pid, "number");
  assert.equal(discovery1.home, profile.home);
  await assertHostHealthy(manager);
  const signal1 = manager.generationSignal();
  assert.equal(signal1.aborted, false);

  await manager.restart();
  assert.equal(signal1.aborted, true);
  const discovery2 = readJson(profile.paths.hiboApiFile);
  assert.notEqual(discovery2.pid, discovery1.pid);
  const signal2 = manager.generationSignal();
  assert.notEqual(signal2, signal1);
  assert.equal(signal2.aborted, false);
  await assertHostHealthy(manager);

  await manager.stop();
  assert.equal(manager.isRunning(), false);
  assert.equal(signal2.aborted, true);
  assert.equal(fs.existsSync(profile.paths.hiboApiFile), false);
  assert.throws(
    () => manager.currentClient(),
    (error) => error instanceof AppError && error.code === "host_unavailable",
  );
});

test("HostManager replaces a live host from the same home and removes stale discovery", async (t) => {
  const profile = createTempProfile({ baseUrl: "http://127.0.0.1:1/v1" });
  t.after(() => profile.cleanup());
  const first = makeManager(profile);
  const second = makeManager(profile);
  t.after(async () => {
    for (const manager of [first, second]) {
      try {
        await manager.stop();
      } catch {
        // Already stopped.
      }
    }
  });

  await first.start();
  const firstPid = readJson(profile.paths.hiboApiFile).pid;
  await second.start();
  await waitFor(() => first.isRunning() === false, 5_000);
  const secondDiscovery = readJson(profile.paths.hiboApiFile);
  assert.notEqual(secondDiscovery.pid, firstPid);
  await assertHostHealthy(second);
  await second.stop();

  fs.writeFileSync(
    profile.paths.hiboApiFile,
    JSON.stringify({
      pid: 999999,
      port: 1,
      home: profile.home,
      workspace: profile.paths.workspaceDir,
    }),
  );
  await second.start();
  const fresh = readJson(profile.paths.hiboApiFile);
  assert.notEqual(fresh.pid, 999999);
  await assertHostHealthy(second);
});

test("stale discovery from a different home is removed, live foreign host is refused", async (t) => {
  const profile = createTempProfile({ baseUrl: "http://127.0.0.1:1/v1" });
  t.after(() => profile.cleanup());
  const manager = makeManager(profile);
  t.after(async () => {
    try {
      await manager.stop();
    } catch {
      // Already stopped.
    }
  });

  fs.writeFileSync(
    profile.paths.hiboApiFile,
    JSON.stringify({
      pid: 999999,
      port: 1,
      home: path.join(profile.dir, "moved-home"),
      workspace: profile.paths.workspaceDir,
    }),
  );
  await manager.start();
  const fresh = readJson(profile.paths.hiboApiFile);
  assert.equal(fresh.home, profile.home);
  await manager.stop();

  const server = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "ok" }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  );
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  fs.writeFileSync(
    profile.paths.hiboApiFile,
    JSON.stringify({
      pid: process.pid,
      port: address.port,
      home: path.join(profile.dir, "foreign-home"),
      workspace: profile.paths.workspaceDir,
    }),
  );
  await assert.rejects(
    () => manager.start(),
    (error) => error instanceof AppError && error.code === "host_unavailable",
  );
  assert.equal(fs.existsSync(profile.paths.hiboApiFile), true);
  fs.unlinkSync(profile.paths.hiboApiFile);
});

test("HostManager surfaces a startup failure and leaves no discovery behind", async (t) => {
  const profile = createTempProfile({ baseUrl: "http://127.0.0.1:1/v1" });
  t.after(() => profile.cleanup());
  fs.writeFileSync(profile.paths.configFile, "version = 1\nunknown_field = true\n");
  const manager = makeManager(profile, {
    startTimeoutMs: 3_000,
    probeTimeoutMs: 300,
  });
  await assert.rejects(
    () => manager.start(),
    (error) => error instanceof AppError && error.code === "host_unavailable",
  );
  assert.equal(manager.isRunning(), false);
  assert.equal(fs.existsSync(profile.paths.hiboApiFile), false);
});
