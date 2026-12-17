import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { createLogger } from "../../dist/shared/log.js";
import { ServiceInstance } from "../../dist/service/service-instance.js";
import { createTempProfile } from "../fixtures/temp-profile.mjs";
import { readJson } from "../fixtures/service-process.mjs";

function setup(t) {
  const profile = createTempProfile({ baseUrl: "http://127.0.0.1:1/v1" });
  t.after(() => profile.cleanup());
  return { profile, logger: createLogger(profile.paths.appLogFile) };
}

test("acquires one instance per home and cleans discovery files", async (t) => {
  const { profile, logger } = setup(t);
  const first = await ServiceInstance.acquire(profile.paths, logger);
  const discovery = first.writeDiscovery(4321);
  assert.equal(discovery.token, first.token);
  assert.equal(readJson(profile.paths.serviceFile)?.port, 4321);
  assert.equal(readJson(profile.paths.serviceLockFile)?.token, first.token);

  await assert.rejects(
    () => ServiceInstance.acquire(profile.paths, logger),
    /本地服务已在运行/,
  );

  await first.cleanup();
  assert.equal(fs.existsSync(profile.paths.serviceFile), false);
  assert.equal(fs.existsSync(profile.paths.serviceLockFile), false);
  await first.cleanup();
  const second = await ServiceInstance.acquire(profile.paths, logger);
  assert.notEqual(second.token, first.token);
  await second.cleanup();
});

test("concurrent acquire calls produce exactly one winner", async (t) => {
  const { profile, logger } = setup(t);
  fs.writeFileSync(
    profile.paths.serviceLockFile,
    JSON.stringify({ pid: 999999, token: "stale-token", startedAt: "2020-01-01T00:00:00.000Z" }),
  );
  const results = await Promise.allSettled(
    Array.from({ length: 6 }, () => ServiceInstance.acquire(profile.paths, logger)),
  );
  const winners = results.filter((result) => result.status === "fulfilled");
  const losers = results.filter((result) => result.status === "rejected");
  assert.equal(winners.length, 1, JSON.stringify(results));
  assert.equal(losers.length, 5);
  for (const loser of losers) {
    assert.match(String(loser.reason?.message ?? loser.reason), /本地服务已在运行/);
  }
  const winner = winners[0].value;
  const lock = readJson(profile.paths.serviceLockFile);
  assert.equal(lock?.pid, process.pid);
  assert.equal(lock?.token, winner.token);
  await winner.cleanup();
  assert.equal(fs.existsSync(profile.paths.serviceLockFile), false);
});

test("stale lock and discovery files from a crashed service are replaced", async (t) => {
  const { profile, logger } = setup(t);
  fs.writeFileSync(
    profile.paths.serviceLockFile,
    JSON.stringify({ pid: 999999, token: "dead-token", startedAt: "2020-01-01T00:00:00.000Z" }),
  );
  fs.writeFileSync(profile.paths.serviceFile, JSON.stringify({ token: "dead-token", port: 1 }));
  const instance = await ServiceInstance.acquire(profile.paths, logger);
  assert.equal(readJson(profile.paths.serviceLockFile)?.token, instance.token);
  assert.equal(fs.existsSync(profile.paths.serviceFile), false);
  await instance.cleanup();
});
