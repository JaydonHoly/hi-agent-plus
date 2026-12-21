import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const serviceMain = fileURLToPath(new URL("../../dist/service/main.js", import.meta.url));
export const cliMain = fileURLToPath(new URL("../../dist/cli/main.js", import.meta.url));

export function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitFor(predicate, timeoutMs = 10_000, intervalMs = 50) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await delay(intervalMs);
  }
  throw new Error(`waitFor timed out${lastError ? `: ${lastError.message}` : ""}`);
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

export function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

export async function checkService(discovery) {
  if (!discovery) return null;
  try {
    const health = await fetch(`http://127.0.0.1:${discovery.port}/health`, {
      signal: AbortSignal.timeout(1000),
    });
    if (!health.ok) return null;
    await health.arrayBuffer();
    const info = await fetch(`http://127.0.0.1:${discovery.port}/v2/info`, {
      headers: { Authorization: `Bearer ${discovery.token}` },
      signal: AbortSignal.timeout(1000),
    });
    if (!info.ok) return null;
    return await info.json();
  } catch {
    return null;
  }
}

export async function waitForService(home, timeoutMs = 15_000) {
  const serviceFile = path.join(home, "run", "service.json");
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const discovery = readJson(serviceFile);
    if (discovery) {
      const info = await checkService(discovery);
      if (info) {
        return {
          discovery,
          info,
          baseUrl: `http://127.0.0.1:${discovery.port}`,
        };
      }
    }
    await delay(100);
  }
  throw new Error(`service did not become ready at ${home}`);
}

export async function apiRequest(baseUrl, token, method, route, body) {
  const headers = { Authorization: `Bearer ${token}` };
  let payload;
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers,
    body: payload,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  let parsed = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  return { status: response.status, body: parsed, headers: response.headers };
}

export async function stopServiceGracefully(discovery) {
  if (!discovery) return;
  try {
    await fetch(`http://127.0.0.1:${discovery.port}/v2/service/stop`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${discovery.token}`,
        "Content-Type": "application/json",
      },
      body: "{}",
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    // Service may close the connection while stopping.
  }
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (!isPidAlive(discovery.pid)) return;
    await delay(100);
  }
}

export async function forceCleanupRuntime(home) {
  const serviceDiscovery = readJson(path.join(home, "run", "service.json"));
  const hiboDiscovery = readJson(path.join(home, "run", "api.json"));
  for (const pid of [serviceDiscovery?.pid, hiboDiscovery?.pid]) {
    if (typeof pid === "number" && pid > 0) {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        // Already gone.
      }
    }
  }
  if (serviceDiscovery || hiboDiscovery) {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const serviceAlive =
        typeof serviceDiscovery?.pid === "number" && isPidAlive(serviceDiscovery.pid);
      const hiboAlive =
        typeof hiboDiscovery?.pid === "number" && isPidAlive(hiboDiscovery.pid);
      if (!serviceAlive && !hiboAlive) break;
      await delay(100);
    }
  }
  for (const pid of [serviceDiscovery?.pid, hiboDiscovery?.pid]) {
    if (typeof pid === "number" && pid > 0) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
  }
}

export function runCli(home, args, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cliMain, "--home", home, ...args], {
      cwd: options.cwd,
      env: { ...process.env, ...(options.env ?? {}) },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    if (options.input !== undefined) child.stdin.end(options.input);
    else child.stdin.end();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, options.timeoutMs ?? 30_000);
    timer.unref();
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: 1, stdout, stderr: `${stderr}${error.message}`, signal: null, timedOut });
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, signal, timedOut });
    });
  });
}

export async function startServiceChild(home) {
  const child = spawn(process.execPath, [serviceMain, "--home", home], {
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  try {
    const ready = await waitForService(home);
    return {
      child,
      ready,
      logs: () => ({ stdout, stderr }),
      stop: async () => {
        await stopServiceGracefully(ready.discovery);
        if (child.exitCode === null && child.signalCode === null) {
          await Promise.race([
            new Promise((resolve) => child.once("exit", resolve)),
            delay(3000),
          ]);
        }
        if (child.exitCode === null && child.signalCode === null) child.kill();
      },
    };
  } catch (error) {
    child.kill();
    throw new Error(`${error.message}\nservice stderr: ${stderr}\nservice stdout: ${stdout}`);
  }
}
