import process from "node:process";
/** Builds the app and runs it the way the Dockerfile does, on its own port and with an empty data folder. */
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync } from "node:fs";

const { PORT, DATA_DIR, E2E_SKIP_BUILD } = process.env;
if (!PORT || !DATA_DIR?.includes("gofind-e2e-")) throw new Error("Chạy qua: npm run e2e:assignment");

if (!E2E_SKIP_BUILD) {
  const build = spawnSync("npm", ["run", "build"], { stdio: "inherit" });
  if (build.status !== 0) process.exit(build.status ?? 1);
}
const root = ".next/standalone";
cpSync(".next/static", `${root}/.next/static`, { recursive: true });
cpSync("data", `${root}/data`, { recursive: true });
rmSync(DATA_DIR, { recursive: true, force: true });
mkdirSync(DATA_DIR, { recursive: true });

const server = spawn(process.execPath, ["server.js"], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, NODE_ENV: "production", HOSTNAME: "127.0.0.1" },
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.kill(signal));
server.on("exit", (code) => process.exit(code ?? 0));
