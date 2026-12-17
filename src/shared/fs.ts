import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function writeFileAtomic(filePath: string, data: string, mode = 0o600): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temp, data, { encoding: "utf8", mode });
    fs.renameSync(temp, filePath);
  } catch (error) {
    try {
      fs.unlinkSync(temp);
    } catch {
      // Ignore cleanup failure.
    }
    throw error;
  }
}
