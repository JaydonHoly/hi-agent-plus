import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { AppError } from "../../dist/shared/errors.js";
import { createLogger } from "../../dist/shared/log.js";
import { WorkspaceStore } from "../../dist/service/workspace-store.js";
import { createTempProfile } from "../fixtures/temp-profile.mjs";

function setup(t) {
  const profile = createTempProfile({ baseUrl: "http://127.0.0.1:1" });
  t.after(() => profile.cleanup());
  const logger = createLogger(profile.paths.appLogFile);
  const store = new WorkspaceStore(profile.paths, logger);
  return { profile, logger, store };
}

test("seeds the default workspace and persists create, update, reorder and delete", (t) => {
  const { profile, logger, store } = setup(t);
  assert.deepEqual(
    store.list().map((item) => [item.id, item.name, item.path]),
    [["default", "默认目录", profile.paths.workspaceDir]],
  );
  assert.equal(store.defaultWorkspace().id, "default");
  assert.equal(store.require("default").path, profile.paths.workspaceDir);

  const firstDir = path.join(profile.dir, "first");
  const secondDir = path.join(profile.dir, "second");
  const movedDir = path.join(profile.dir, "moved");
  fs.mkdirSync(firstDir);
  fs.mkdirSync(secondDir);
  fs.mkdirSync(movedDir);
  const first = store.create({ path: firstDir, name: "  第一  " });
  const second = store.create({ path: secondDir });
  assert.equal(first.name, "第一");
  assert.equal(second.name, "");
  assert.match(first.id, /^w_[0-9a-f]{32}$/);
  assert.deepEqual(
    store.list().map((item) => item.id),
    [second.id, first.id, "default"],
  );

  const renamed = store.update(first.id, { name: "" });
  assert.equal(renamed.name, "");
  const moved = store.update(first.id, { path: movedDir });
  assert.equal(moved.path, movedDir);
  assert.throws(
    () => store.update(first.id, { path: secondDir }),
    (error) => error instanceof AppError && error.code === "invalid_request",
  );

  assert.throws(
    () => store.create({ path: secondDir, name: "重复" }),
    (error) => error instanceof AppError && error.code === "invalid_request",
  );
  assert.throws(
    () => store.create({ path: path.join(profile.dir, "missing") }),
    (error) => error instanceof AppError && error.code === "invalid_request",
  );
  assert.throws(
    () => store.create({ path: firstDir, name: "x".repeat(101) }),
    (error) => error instanceof AppError && error.code === "invalid_request",
  );
  assert.throws(
    () => store.delete("default"),
    (error) => error instanceof AppError && error.code === "invalid_request",
  );

  const reordered = store.reorder(["default", second.id, first.id]);
  assert.deepEqual(
    reordered.map((item) => item.id),
    ["default", second.id, first.id],
  );
  assert.throws(
    () => store.reorder(["default", second.id]),
    (error) => error instanceof AppError && error.code === "invalid_request",
  );
  assert.throws(
    () => store.update(first.id, {}),
    (error) => error instanceof AppError && error.code === "invalid_request",
  );
  assert.throws(
    () => store.require("w_missing"),
    (error) => error instanceof AppError && error.code === "not_found",
  );

  assert.equal(store.delete(first.id), true);
  assert.equal(store.delete(first.id), false);
  assert.equal(store.get(first.id), null);

  const reloaded = new WorkspaceStore(profile.paths, logger);
  assert.deepEqual(
    reloaded.list().map((item) => item.id),
    ["default", second.id],
  );
});

test("restores a missing default record and repairs legacy workspace file shape", (t) => {
  const { profile, logger, store } = setup(t);
  const extraDir = path.join(profile.dir, "extra");
  fs.mkdirSync(extraDir);
  assert.equal(store.list().length, 1);
  store.create({ path: extraDir });
  assert.equal(store.list().some((item) => item.id === "default"), true);

  const parsed = JSON.parse(fs.readFileSync(profile.paths.workspacesFile, "utf8"));
  parsed.workspaces = parsed.workspaces.filter((item) => item.id !== "default");
  fs.writeFileSync(profile.paths.workspacesFile, `${JSON.stringify(parsed)}\n`);
  const repaired = new WorkspaceStore(profile.paths, logger);
  assert.equal(repaired.list().some((item) => item.id === "default"), true);
});
