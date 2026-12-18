import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { AppError } from "../../dist/shared/errors.js";
import { createLogger } from "../../dist/shared/log.js";
import { SessionMetaStore } from "../../dist/service/session-meta.js";
import { WorkspaceStore } from "../../dist/service/workspace-store.js";
import { createTempProfile } from "../fixtures/temp-profile.mjs";
import { delay } from "../fixtures/service-process.mjs";

function setup(t) {
  const profile = createTempProfile({ baseUrl: "http://127.0.0.1:1" });
  t.after(() => profile.cleanup());
  const logger = createLogger(profile.paths.appLogFile);
  const workspaceStore = new WorkspaceStore(profile.paths, logger);
  const store = new SessionMetaStore(profile.paths, logger, workspaceStore);
  return { profile, logger, workspaceStore, store };
}

test("creates, reads, renames and lists per-session metadata files", async (t) => {
  const { profile, store } = setup(t);
  const first = store.create({ title: "  第一个会话  " });
  assert.match(first.id, /^s_[0-9a-f]{32}$/);
  assert.equal(first.title, "第一个会话");
  assert.equal(first.workingDirectory, profile.paths.workspaceDir);
  assert.equal(first.workspaceId, "default");
  assert.equal(first.archived, false);
  const file = path.join(profile.paths.sessionMetaDir, `${first.id}.json`);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), first);

  const customDir = path.join(profile.dir, "project");
  fs.mkdirSync(customDir);
  const second = store.create({ cwd: customDir });
  assert.equal(second.title, "新会话");
  assert.equal(second.workingDirectory, customDir);
  assert.match(second.workspaceId, /^w_[0-9a-f]{32}$/);
  assert.equal(second.archived, false);
  assert.equal(store.list().length, 2);
  assert.equal(store.get(first.id)?.title, "第一个会话");
  assert.equal(store.require(second.id).workingDirectory, customDir);

  await delay(15);
  const renamed = store.rename(first.id, "  改名后  ");
  assert.equal(renamed?.title, "改名后");
  assert.ok(renamed.updatedAt >= first.updatedAt);
  assert.equal(store.list()[0]?.id, first.id);
  assert.equal(store.rename("s_missing", "x"), null);
  assert.equal(store.setArchived(first.id, true)?.archived, true);
  assert.equal(store.require(first.id).archived, true);
  assert.equal(store.setArchived(first.id, false)?.archived, false);
});

test("migrates legacy session metadata with workspaceId and archived", (t) => {
  const { profile, store, workspaceStore } = setup(t);
  const customDir = path.join(profile.dir, "legacy-project");
  fs.mkdirSync(customDir);
  const id = "s_legacy000000000000000000000000000";
  const legacy = {
    schemaVersion: 1,
    id,
    title: "旧会话",
    workingDirectory: customDir,
    createdAt: "2026-12-17T03:00:00.000Z",
    updatedAt: "2026-12-17T03:00:00.000Z",
  };
  fs.writeFileSync(
    path.join(profile.paths.sessionMetaDir, `${id}.json`),
    `${JSON.stringify(legacy)}\n`,
  );
  const meta = store.require(id);
  assert.equal(meta.archived, false);
  const workspace = workspaceStore.findByPath(customDir);
  assert.ok(workspace);
  assert.equal(meta.workspaceId, workspace.id);
  const migrated = JSON.parse(
    fs.readFileSync(path.join(profile.paths.sessionMetaDir, `${id}.json`), "utf8"),
  );
  assert.equal(migrated.workspaceId, workspace.id);
  assert.equal(migrated.archived, false);

  const missingId = "s_legacy_missing_dir_0000000000000";
  const missingLegacy = {
    ...legacy,
    id: missingId,
    workingDirectory: path.join(profile.dir, "deleted-project"),
  };
  fs.writeFileSync(
    path.join(profile.paths.sessionMetaDir, `${missingId}.json`),
    `${JSON.stringify(missingLegacy)}\n`,
  );
  const fallback = store.require(missingId);
  assert.equal(fallback.workspaceId, "default");
  assert.equal(fallback.workingDirectory, profile.paths.workspaceDir);
  const fallbackMigrated = JSON.parse(
    fs.readFileSync(path.join(profile.paths.sessionMetaDir, `${missingId}.json`), "utf8"),
  );
  assert.equal(fallbackMigrated.workspaceId, "default");
  assert.equal(fallbackMigrated.workingDirectory, profile.paths.workspaceDir);
});

test("rejects invalid directories, titles and ids", (t) => {
  const { profile, store } = setup(t);
  assert.throws(
    () => store.create({ cwd: profile.paths.workspaceDir, workspaceId: "default" }),
    (error) => error instanceof AppError && error.code === "invalid_request",
  );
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
