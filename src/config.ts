import path from "node:path";

export type ApprovalPolicy = "untrusted" | "on-failure" | "on-request" | "never";
export type SandboxMode = "read-only" | "workspace-write" | "danger-full-access";
export type ChatMode = "ask" | "plan" | "agent";

export interface BridgeConfig {
  host: string;
  port: number;
  token: string;
  maxBodyBytes: number;
  maxPromptChars: number;
  sessionFile: string;
  workingDirectory: string;
  approvalPolicy: ApprovalPolicy;
  sandboxMode: SandboxMode;
  networkAccess: boolean;
  replyPrefix: string;
  model?: string;
}

export function loadConfig(): BridgeConfig {
  const host = env("CODEX_BRIDGE_HOST", "127.0.0.1");
  const port = intEnv("CODEX_BRIDGE_PORT", 3457);
  const token = env("CODEX_BRIDGE_TOKEN", "");
  const maxBodyBytes = intEnv("CODEX_BRIDGE_MAX_BODY_BYTES", 65536);
  const maxPromptChars = intEnv("CODEX_BRIDGE_MAX_PROMPT_CHARS", 12000);
  const sessionFile = path.resolve(env("CODEX_BRIDGE_SESSION_FILE", "./sessions/user_threads.json"));
  const workingDirectory = env("CODEX_WORKING_DIRECTORY", process.cwd());
  const approvalPolicy = env("CODEX_APPROVAL_POLICY", "on-request") as ApprovalPolicy;
  const sandboxMode = env("CODEX_SANDBOX_MODE", "workspace-write") as SandboxMode;
  const networkAccess = boolEnv("CODEX_NETWORK_ACCESS", false);
  const replyPrefix = env("CODEX_REPLY_PREFIX", "");
  const model = emptyToUndefined(env("CODEX_MODEL", ""));

  if (!token.trim() || token === "change-me") {
    throw new Error("CODEX_BRIDGE_TOKEN is required and cannot be change-me");
  }
  if (!["127.0.0.1", "localhost"].includes(host)) {
    throw new Error(`CODEX_BRIDGE_HOST must be localhost only, got ${host}`);
  }
  if (!["untrusted", "on-failure", "on-request", "never"].includes(approvalPolicy)) {
    throw new Error(`invalid CODEX_APPROVAL_POLICY: ${approvalPolicy}`);
  }
  if (!["read-only", "workspace-write", "danger-full-access"].includes(sandboxMode)) {
    throw new Error(`invalid CODEX_SANDBOX_MODE: ${sandboxMode}`);
  }

  return {
    host,
    port,
    token,
    maxBodyBytes,
    maxPromptChars,
    sessionFile,
    workingDirectory,
    approvalPolicy,
    sandboxMode,
    networkAccess,
    replyPrefix,
    model,
  };
}

function env(key: string, fallback: string): string {
  return process.env[key] ?? fallback;
}

function intEnv(key: string, fallback: number): number {
  const raw = process.env[key];
  if (!raw) {
    return fallback;
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value)) {
    throw new Error(`invalid integer env ${key}: ${raw}`);
  }
  return value;
}

function boolEnv(key: string, fallback: boolean): boolean {
  const raw = process.env[key];
  if (!raw) {
    return fallback;
  }
  return raw === "true";
}

function emptyToUndefined(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}
