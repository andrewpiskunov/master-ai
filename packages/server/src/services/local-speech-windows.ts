import { execFile, spawn } from "node:child_process";
import { readFile, realpath, rm } from "node:fs/promises";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";

export async function detectNvidia() {
  try {
    const { stdout } = await promisify(execFile)("nvidia-smi.exe", ["--query-gpu=name", "--format=csv,noheader"],
      { timeout: 3000, windowsHide: true });
    return stdout.trim().split(/\r?\n/)[0] || null;
  } catch {
    return null;
  }
}

export function launch(exe: string, args: string[], cwd: string) {
  return spawn(exe, args, { cwd, windowsHide: true, shell: false, stdio: ["ignore", "pipe", "pipe"] });
}

const pidNumber = z.number().int().positive().max(0x7fffffff);
const record = z.object({ pid: pidNumber, owner: pidNumber.optional(), exe: z.string() });

export async function recoverProcess(dir: string, folder: string) {
  const pidFile = join(dir, "server.pid");
  const raw = await readFile(pidFile, "utf8").catch(() => null);
  if (!raw) return;
  const { pid, owner, exe } = record.parse(JSON.parse(raw));
  // onReady выполняется до привязки порта. При повторном открытии мастерской
  // первая копия ещё может обслуживать игру.
  if (owner) {
    try { process.kill(owner, 0); return; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
  }
  if (!isAbsolute(exe) || !relative(dir, exe).startsWith(folder + sep)) return;
  const root = await realpath(dir);
  const target = await realpath(exe);
  const path = relative(root, target);
  if (isAbsolute(path) || !path.startsWith(folder + sep) || basename(path).toLowerCase() !== "whisper-server.exe") return;

  // После аварии PID мог перейти другой программе. Держим дескриптор процесса
  // от сверки полного пути до остановки. Путь не подставляем в код команды.
  const powershell = join(process.env.SystemRoot!, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  await promisify(execFile)(powershell, ["-NoProfile", "-NonInteractive", "-Command", [
    "$ErrorActionPreference = 'Stop'",
    "$p = Get-Process -Id " + pid + " -ErrorAction SilentlyContinue",
    "if ($p) { $null = $p.Handle; if ($p.Path -ieq $env:WHISPER_EXE) { $p.Kill(); $p.WaitForExit() } }",
  ].join("; ")], { windowsHide: true, timeout: 5000, env: { ...process.env, WHISPER_EXE: target } });
  await rm(pidFile, { force: true });
}
