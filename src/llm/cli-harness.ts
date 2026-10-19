/**
 * 通用 CLI harness provider：把提示词喂给任意本地命令行 agent。
 *
 * 支持的形态（由配置里的 args 模板决定）：
 * - Codex:        codex exec --sandbox read-only --skip-git-repo-check -
 * - Claude Code:  claude -p
 * - 其他自定义:    任何「从 stdin 读提示词、往 stdout 写结果」的命令
 *
 * 设计取舍：不内置各家 CLI 的私有参数，而是让用户在 config 里声明 argv 模板，
 * 这样新增一个 harness 不需要改代码。`{prompt}` 占位符表示「提示词作为参数传入」；
 * 没有该占位符时，提示词走 stdin。
 */

import { spawn } from "node:child_process";
import type { LlmProvider, LlmRequest, LlmResponse } from "./provider.js";
import { redactSecrets } from "./provider.js";

export interface CliHarnessOptions {
  name: string;
  /** 可执行文件名或绝对路径。 */
  command: string;
  /** 参数模板；不支持 shell 展开。 */
  args: string[];
  /** 额外环境变量，例如某些 CLI 需要的模型选择变量。 */
  env?: Record<string, string>;
  /** 模型名，仅用于记录，不会自动拼进 argv（避免各家参数不一致）。 */
  model: string;
  timeoutMs: number;
  /** 用 stdin 传提示词（默认 true，除非 args 里含 {prompt}）。 */
  promptViaStdin?: boolean;
}

const PROMPT_PLACEHOLDER = "{prompt}";

export class CliHarnessProvider implements LlmProvider {
  readonly name: string;

  constructor(private readonly options: CliHarnessOptions) {
    this.name = options.name;
  }

  async available(): Promise<boolean> {
    return new Promise((resolve) => {
      const child = spawn(this.options.command, ["--version"], { stdio: "ignore", env: this.env() });
      const timer = setTimeout(() => { child.kill("SIGKILL"); resolve(false); }, 10_000);
      timer.unref?.();
      child.on("error", () => { clearTimeout(timer); resolve(false); });
      // 与 doctor 保持同一口径：只有 --version 正常退出（0）才算可用。
      // 否则会出现「npm run llm 说可用、npm run doctor 说不可用」的矛盾。
      child.on("close", (code) => { clearTimeout(timer); resolve(code === 0); });
    });
  }

  complete(request: LlmRequest): Promise<LlmResponse> {
    return new Promise((resolve) => {
      const usesPlaceholder = this.options.args.some((arg) => arg.includes(PROMPT_PLACEHOLDER));
      const args = this.options.args.map((arg) => arg.replace(PROMPT_PLACEHOLDER, request.prompt));
      const child = spawn(this.options.command, args, { stdio: ["pipe", "pipe", "pipe"], env: this.env() });
      let stdout = "";
      let stderr = "";
      let settled = false;

      const finish = (response: LlmResponse): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(response);
      };
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        finish({
          ok: false,
          text: "",
          provider: this.options.name,
          model: this.options.model,
          error: `${this.options.name} 超过 ${Math.round(this.options.timeoutMs / 1000)} 秒未返回`,
        });
      }, this.options.timeoutMs);
      timer.unref?.();

      child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
      child.on("error", (error: NodeJS.ErrnoException) =>
        finish({
          ok: false,
          text: "",
          provider: this.options.name,
          model: this.options.model,
          error: error.code === "ENOENT" ? `未找到命令 ${this.options.command}` : redactSecrets(error.message),
        }),
      );
      child.on("close", (code) => {
        if (code !== 0) {
          finish({
            ok: false,
            text: stdout,
            provider: this.options.name,
            model: this.options.model,
            error: `${this.options.name} 退出码 ${code}`,
            detail: redactSecrets(stderr),
          });
          return;
        }
        if (!stdout.trim()) {
          finish({
            ok: false,
            text: "",
            provider: this.options.name,
            model: this.options.model,
            error: `${this.options.name} 没有输出内容`,
            detail: redactSecrets(stderr),
          });
          return;
        }
        finish({ ok: true, text: stdout, provider: this.options.name, model: this.options.model });
      });

      // 只有确认走 stdin 时才写，避免有的 CLI 因为未关闭的 stdin 挂住。
      if (!usesPlaceholder && this.options.promptViaStdin !== false) child.stdin.end(request.prompt);
      else { child.stdin.end(); }
    });
  }

  private env(): NodeJS.ProcessEnv {
    return { ...process.env, ...(this.options.env ?? {}) };
  }
}

/** Codex CLI 的预设参数：只读沙箱，提示词走 stdin。 */
export function codexCliOptions(model: string, timeoutMs: number): CliHarnessOptions {
  return {
    name: "codex",
    command: "codex",
    args: ["exec", "--sandbox", "read-only", "--skip-git-repo-check", "-"],
    model,
    timeoutMs,
  };
}
