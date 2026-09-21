import fs from "node:fs";
import path from "node:path";

/** The JSON in `file`, or `null` if it is missing or unreadable. */
export function readJsonFile(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Writes through a temporary file, so a power cut (the usual way a register
 * goes off) leaves the previous version instead of half a file.
 */
export function writeJsonFile(file: string, value: unknown): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = `${file}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(value, null, 2));
    fs.renameSync(temporary, file);
  } catch {
    // Losing a window position or a printer choice is not worth a crash.
  }
}
