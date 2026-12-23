import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import path from "node:path";

/**
 * Where a Windows service writes what the host and the app report: host.log in the logs folder. A service has no
 * window, and Windows keeps none of it. At the size limit the file becomes host.previous.log and a new one starts.
 * On Linux and in Docker the system's own log keeps it.
 */
export function serviceLog(folder: string, limit = 5 * 1024 * 1024): (text: string | Buffer) => void {
  const file = path.join(folder, "host.log");
  return (text) => {
    try {
      // Never makes the host folder itself: that has to be protected before anything is in it.
      if (!existsSync(folder)) mkdirSync(folder);
      const now = statSync(file, { throwIfNoEntry: false });
      if (now?.isFile() && now.size > limit) renameSync(file, path.join(folder, "host.previous.log"));
      appendFileSync(file, text);
    } catch { /* A full disk or a locked file must not stop the workspace. */ }
  };
}
