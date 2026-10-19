import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readlinkSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { chromium } from "playwright";
import { acquireBrowserProfileLock } from "./lock.js";
import { hasXAuthCookie } from "./session.js";

type LoginEnd = "enter" | "exit" | "interrupt";

/**
 * 使用普通浏览器方式打开专用 Chromium 完成手工登录。
 * 不通过 Playwright/CDP 控制页面：不自动输入账号密码，也不启用自动化标记，
 * 只等待用户登录完成（按 Enter 或退出浏览器），然后检查 Profile 中是否已有登录 Cookie。
 */
export async function manualLogin(profilePath: string): Promise<boolean> {
  const releaseLock = acquireBrowserProfileLock();
  try {
    const executable = chromium.executablePath();
    if (!existsSync(executable)) {
      throw new Error(
        `未找到 Playwright Chromium：${executable}\n请先运行：npx playwright install chromium`,
      );
    }
    const profile = resolve(profilePath);
    mkdirSync(profile, { recursive: true, mode: 0o700 });
    const runningPid = anotherBrowserRunning(profile);
    if (runningPid !== null) {
      throw new Error(
        `专用浏览器似乎仍在运行（PID ${runningPid}），请先退出那个浏览器窗口再运行 npm run login。`,
      );
    }

    console.log("正在打开专用 Chromium（普通浏览器模式，不启用自动化控制）。");
    console.log("请在这个窗口中手工登录 X，完成可能出现的 2FA / 验证码；工具不会填写任何账号信息。");
    console.log("登录完成后按 Enter 结束（直接按 Cmd+Q 退出浏览器也可以）。");

    const child = spawn(executable, loginArgs(profile), { stdio: "ignore" });
    const exited = waitForBrowserExit(child);
    const end = await waitForEnd(exited);

    if (end === "interrupt") {
      await terminateBrowser(child, exited);
      console.log("\n已取消登录，浏览器已关闭，Profile 锁已释放。");
      process.exitCode = 130;
      return false;
    }
    if (end === "enter") await terminateBrowser(child, exited);

    const loggedIn = await detectLogin(profile);
    if (loggedIn) {
      console.log("已检测到 X 登录 Cookie（auth_token），登录状态已保存到专用 Profile。");
      console.log("接下来可以运行：npm run capture");
    } else {
      console.error("未检测到 X 登录 Cookie，登录状态没有保存。");
      console.error("常见原因：登录没有走完（例如停在验证码 / 2FA / X 的引导页）、窗口被强制退出，或账号被 X 要求额外验证。");
      console.error("请重新运行 npm run login 再试一次；本工具不会自动登录、重试或绕过 X 的验证。");
      process.exitCode = 1;
    }
    return loggedIn;
  } finally {
    releaseLock();
  }
}

/** 读取 Chrome 的 SingletonLock（hostname-pid），用于发现仍在占用 Profile 的浏览器。 */
function anotherBrowserRunning(profile: string): number | null {
  try {
    const target = readlinkSync(resolve(profile, "SingletonLock"));
    const pid = Number(target.slice(target.lastIndexOf("-") + 1));
    if (!Number.isInteger(pid) || pid <= 0) return null;
    try {
      process.kill(pid, 0);
      return pid;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EPERM" ? pid : null;
    }
  } catch {
    return null;
  }
}

/** 与 Playwright 启动参数保持一致的关键项，保证 Cookie 加密方式兼容后续 capture。 */
function loginArgs(profile: string): string[] {
  return [
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-session-crashed-bubble",
    "--password-store=basic",
    "--use-mock-keychain",
    "--new-window",
    "https://x.com/home",
  ];
}

function waitForBrowserExit(child: ChildProcess): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    let settled = false;
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      reject(new Error(`无法启动专用 Chromium：${error.message}`));
    });
    child.once("exit", () => {
      if (settled) return;
      settled = true;
      resolvePromise();
    });
  });
}

async function waitForEnd(exited: Promise<void>): Promise<LoginEnd> {
  // 没有交互式终端时无法按 Enter，只等待浏览器退出。
  if (!stdin.isTTY) {
    console.log("当前不是交互式终端：登录后请按 Cmd+Q 退出浏览器，命令会自动结束。");
    await exited;
    return "exit";
  }
  const prompt = createInterface({ input: stdin, output: stdout });
  let reminder: NodeJS.Timeout | undefined;
  const onInterrupt = (): void => { interruptResolve("interrupt"); };
  let interruptResolve: (end: LoginEnd) => void = () => {};
  const interrupted = new Promise<LoginEnd>((resolvePromise) => { interruptResolve = resolvePromise; });
  try {
    process.once("SIGINT", onInterrupt);
    reminder = setInterval(() => {
      console.log("仍在等待登录完成：按 Enter 结束，或按 Cmd+Q 退出浏览器。");
    }, 60_000);
    const entered = prompt.question("登录完成后按 Enter 结束（或 Cmd+Q 退出浏览器）：").then(() => "enter" as const);
    const inputClosed = new Promise<LoginEnd>((resolvePromise) => { prompt.once("close", () => resolvePromise("enter")); });
    const closed = exited.then(() => "exit" as const);
    const end = await Promise.race([entered, inputClosed, closed, interrupted]);
    if (end === "enter") console.log("正在关闭专用浏览器并保存登录状态…");
    return end;
  } finally {
    if (reminder) clearInterval(reminder);
    prompt.close();
    process.removeListener("SIGINT", onInterrupt);
  }
}

async function terminateBrowser(child: ChildProcess, exited: Promise<void>): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    await exited;
    return;
  }
  child.kill("SIGTERM");
  const force = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* already gone */ } }, 10_000);
  try { await exited; } finally { clearTimeout(force); }
}

async function detectLogin(profile: string): Promise<boolean> {
  for (let attempt = 0; attempt < 5; attempt++) {
    if (hasXAuthCookie(profile)) return true;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 400));
  }
  return false;
}
