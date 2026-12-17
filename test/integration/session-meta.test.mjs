import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { AppError } from "../../dist/shared/errors.js";
import { createLogger } from "../../dist/shared/log.js";
import { SessionMetaStore } from "../../dist/service/session-meta.js";
import { createTempProfile } from "../fixtures/temp-profile.mjs";
import { delay } from "../fixtures/service-process.mjs";

function setup(t) {
  const profile = createTempProfile({ baseUrl: "http://127.0.0.1:1" });
  t.after(() => profile.cleanup());
  const logger = createLogger(profile.paths.appLogFile);
  const store = new SessionMetaStore(profile.paths, logger, profile.paths.workspaceDir);
  return { profile, store };
}

test("creates, reads, renames and lists per-session metadata files", async (t) => {
  const { profile, store } = setup(t);
  const first = store.create({ title: "  第一个会话  " });
  assert.match(first.id, /^s_[0-9a-f]{32}$/);
  assert.equal(first.title, "第一个会话");
  assert.equal(first.workingDirectory, profile.paths.workspaceDir);
  const file = path.join(profile.paths.sessionMetaDir, `${first.id}.json`);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), first);

  const customDir = path.join(profile.dir, "project");
  fs.mkdirSync(customDir);
  const second = store.create({ cwd: customDir });
  assert.equal(second.title, "新会话");
  assert.equal(second.workingDirectory, customDir);
  assert.equal(store.list().length, 2);
  assert.equal(store.get(first.id)?.title, "第一个会话");
  assert.equal(store.require(second.id).workingDirectory, customDir);

  await delay(15);
  const renamed = store.rename(first.id, "  改名后  ");
  assert.equal(renamed?.title, "改名后");
  assert.ok(renamed.updatedAt >= first.updatedAt);
  assert.equal(store.list()[0]?.id, first.id);
  assert.equal(store.rename("s_missing", "x"), null);
});

test("rejects invalid directories, titles and ids", (t) => {
  const { profile, store } = setup(t);
  assert.throws(
    () => store.create({ cwd: path.join(profile.dir, "missing") }),
    (error) => error instanceof AppError && error.code === "invalid_request",
  );
  const file = path.join(profile.dir, "not-a-dir.txt");
  fs.writeFileSync(file, "x");
  assert.throws(
    () => store.create({ cwd: file }),
    (error) => error instanceof AppError && error.code === "invalid_request",
  );
  assert.throws(
    () => store.create({ title: "x".repeat(201) }),
    (error) => error instanceof AppError && error.code === "invalid_request",
  );
  assert.throws(
    () => store.get("../escape"),
    (error) => error instanceof AppError && error.code === "invalid_request",
  );
  assert.throws(
    () => store.require("s_does_not_exist"),
    (error) => error instanceof AppError && error.code === "not_found",
  );
});

test("delete removes only the target file and is idempotent", (t) => {
  const { profile, store } = setup(t);
  const keep = store.create({ title: "保留" });
  const remove = store.create({ title: "删除" });
  store.delete(remove.id);
  assert.equal(store.get(remove.id), null);
  assert.equal(fs.existsSync(path.join(profile.paths.sessionMetaDir, `${remove.id}.json`)), false);
  assert.equal(store.get(keep.id)?.title, "保留");
  store.delete(remove.id);
});

test("list skips corrupt files while get reports the corruption", (t) => {
  const { profile, store } = setup(t);
  const good = store.create({ title: "正常" });
  const corruptId = "s_corrupt";
  fs.writeFileSync(path.join(profile.paths.sessionMetaDir, `${corruptId}.json`), "{bad json");
  assert.deepEqual(
    store.list().map((item) => item.id),
    [good.id],
  );
  assert.throws(
    () => store.get(corruptId),
    (error) => error instanceof AppError && error.code === "internal",
  );
});
