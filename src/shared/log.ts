import fs from "node:fs";
import path from "node:path";

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export function createLogger(logFile: string): Logger {
  const write = (level: string, message: string): void => {
    try {
      fs.mkdirSync(path.dirname(logFile), { recursive: true, mode: 0o700 });
      const line = `${new Date().toISOString()} ${level} ${message}\n`;
      fs.appendFileSync(logFile, line, { encoding: "utf8", mode: 0o600 });
    } catch {
      // Logging must not break the service.
    }
  };
  return {
    info: (message) => write("INFO", message),
    warn: (message) => write("WARN", message),
    error: (message) => write("ERROR", message),
  };
}
