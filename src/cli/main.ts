#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveHome } from "../shared/paths.js";
import { SERVICE_VERSION } from "../shared/protocol.js";
import {
  USAGE,
  commandChat,
  commandInit,
  commandRestart,
  commandRun,
  commandServe,
  commandSession,
  commandSessions,
  commandStop,
  commandWorkspace,
} from "./commands.js";
import { CliError } from "./local-client.js";

interface GlobalArgs {
  home?: string;
  help: boolean;
  version: boolean;
  rest: string[];
}

function parseGlobal(argv: string[]): GlobalArgs {
  let home: string | undefined;
  let index = 0;
  while (index < argv.length) {
    const arg = argv[index];
    if (arg === "--home") {
      const value = argv[index + 1];
      if (!value) throw new CliError("--home 需要参数");
      home = value;
      index += 2;
    } else if (arg?.startsWith("--home=")) {
      const value = arg.slice("--home=".length);
      if (!value) throw new CliError("--home 需要参数");
      home = value;
      index += 1;
    } else if (arg === "-h" || arg === "--help") {
      return { home, help: true, version: false, rest: argv.slice(index + 1) };
    } else if (arg === "--version") {
      return { home, help: false, version: true, rest: argv.slice(index + 1) };
    } else {
      break;
    }
  }
  return { home, help: false, version: false, rest: argv.slice(index) };
}

function reportError(error: unknown): number {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`错误: ${message}\n`);
  return error instanceof CliError ? error.exitCode : 1;
}

export async function main(argv: string[]): Promise<number> {
  let global: GlobalArgs;
  try {
    global = parseGlobal(argv);
  } catch (error) {
    return reportError(error);
  }
  if (global.version) {
    process.stdout.write(`hips ${SERVICE_VERSION}\n`);
    return 0;
  }
  if (global.help || global.rest.length === 0) {
    process.stdout.write(USAGE.global);
    return 0;
  }
  const command = global.rest[0];
  const args = global.rest.slice(1);
  if (command === "help") {
    process.stdout.write(USAGE.global);
    return 0;
  }
  const home = resolveHome(global.home);
  try {
    switch (command) {
      case "init":
        return await commandInit(home, args);
      case "serve":
        return await commandServe(home, args);
      case "run":
        return await commandRun(home, args);
      case "chat":
        return await commandChat(home, args);
      case "sessions":
        return await commandSessions(home, args);
      case "workspace":
        return await commandWorkspace(home, args);
      case "session":
        return await commandSession(home, args);
      case "restart":
        return await commandRestart(home, args);
      case "stop":
        return await commandStop(home, args);
      default:
        throw new CliError(`未知命令: ${String(command)}\n运行 hips --help 查看用法`);
    }
  } catch (error) {
    return reportError(error);
  }
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return fs.realpathSync(path.resolve(entry)) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(entry) === fileURLToPath(import.meta.url);
  }
}

if (isDirectRun()) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      process.stderr.write(`错误: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
}
