import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

// Starts the two local processes required when the UI is opened in a browser.
// Tauri development starts its own Python process, so it uses `dev:web` instead.
const isWindows = process.platform === "win32";
// Prefer the project's .venv, which has backend/requirements.txt installed
// (USB backup needs the cryptography package).
const venvPython = isWindows ? join(".venv", "Scripts", "python.exe") : join(".venv", "bin", "python");
const useVenv = existsSync(venvPython);
const python = useVenv ? venvPython : isWindows ? "py" : "python3";
const pythonArgs = useVenv || !isWindows ? ["backend/app.py"] : ["-3", "backend/app.py"];
const vite = join("node_modules", ".bin", isWindows ? "vite.cmd" : "vite");

const api = spawn(python, pythonArgs, { stdio: "inherit" });
const web = spawn(vite, [], { stdio: "inherit" });
let stopping = false;

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  api.kill();
  web.kill();
  process.exit(code);
}

api.on("error", error => {
  console.error(`Could not start Python (${python}): ${error.message}`);
  stop(1);
});
web.on("error", error => {
  console.error(`Could not start Vite: ${error.message}`);
  stop(1);
});
api.on("exit", code => { if (!stopping) { console.error(`Local POS service stopped (exit ${code ?? "unknown"}).`); stop(code || 1); } });
web.on("exit", code => { if (!stopping) stop(code || 0); });
process.on("SIGINT", () => stop());
process.on("SIGTERM", () => stop());
