import { BridgeConfig, type ChatMode } from "./config.js";
import { SessionStore } from "./session-store.js";
import { UserLocks } from "./user-locks.js";
import { buildPrompt } from "./prompt.js";
import { AppServerClient, type ServerNotificationEvent, type ServerRequestEvent } from "./app-server-client.js";
import type {
  ApprovalRequiredResponse,
  CompletedTurnResponse,
  FailedTurnResponse,
  InputRequiredResponse,
  SessionSummary,
  TurnCheckpointResponse,
} from "./types.js";

interface ThreadResponse {
  thread: {
    id: string;
  };
}

interface ThreadListResponse {
  data: Array<{
    id: string;
    name: string | null;
    preview: string;
    createdAt: number;
    updatedAt: number;
    cwd: string;
  }>;
}

interface TurnStartResponse {
  turn: {
    id: string;
  };
}

interface TurnCompletedNotification {
  threadId: string;
  turn: {
    id: string;
    status: string;
    error: {
      message: string;
    } | null;
  };
}

interface ItemCompletedNotification {
  threadId: string;
  turnId: string;
  item: {
    type: string;
    id: string;
    text?: string;
  };
}

interface AgentMessageDeltaNotification {
  threadId: string;
  turnId: string;
  itemId: string;
  delta: string;
}

interface ErrorNotification {
  threadId: string;
  turnId: string;
  error: {
    message: string;
  };
}

interface PendingRequest {
  id: string;
  rpcId: string | number;
  method:
    | "item/commandExecution/requestApproval"
    | "item/fileChange/requestApproval"
    | "item/tool/requestUserInput"
    | "item/permissions/requestApproval";
  params: any;
}

type Checkpoint = TurnCheckpointResponse;

class TurnExecution {
  public turnId = "";
  public pendingRequest: PendingRequest | null = null;
  private readonly queue: Checkpoint[] = [];
  private waiter: ((value: Checkpoint) => void) | null = null;
  private readonly buffers = new Map<string, string>();
  private finalText = "";

  constructor(public readonly userId: string, public readonly threadId: string, private readonly replyPrefix: string) {}

  setTurnId(turnId: string): void {
    this.turnId = turnId;
  }

  appendDelta(itemId: string, delta: string): void {
    this.buffers.set(itemId, (this.buffers.get(itemId) ?? "") + delta);
  }

  completeItem(item: { type: string; id: string; text?: string }): void {
    if (item.type === "agentMessage") {
      this.finalText = item.text ?? this.buffers.get(item.id) ?? "";
    }
  }

  requireApproval(requestId: string, rpcId: string | number, method: PendingRequest["method"], params: any): void {
    this.pendingRequest = { id: requestId, rpcId, method, params };
    if (method === "item/tool/requestUserInput") {
      const checkpoint: InputRequiredResponse = {
        ok: true,
        status: "input_required",
        threadId: this.threadId,
        turnId: this.turnId,
        request: {
          requestId,
          kind: "userInput",
          questions: params.questions ?? [],
        },
      };
      this.emit(checkpoint);
      return;
    }

    const checkpoint: ApprovalRequiredResponse = {
      ok: true,
      status: "approval_required",
      threadId: this.threadId,
      turnId: this.turnId,
      request: {
        requestId,
        kind:
          method === "item/commandExecution/requestApproval"
            ? "commandExecution"
            : method === "item/fileChange/requestApproval"
              ? "fileChange"
              : "permissions",
        reason: params.reason ?? undefined,
        command: params.command ?? undefined,
        cwd: params.cwd ?? undefined,
        availableDecisions: params.availableDecisions ?? undefined,
        permissions: params.permissions ?? undefined,
      },
    };
    this.emit(checkpoint);
  }

  clearPendingRequest(requestId: string): void {
    if (this.pendingRequest?.id === requestId) {
      this.pendingRequest = null;
    }
  }

  fail(message: string): void {
    const checkpoint: FailedTurnResponse = {
      ok: true,
      status: "failed",
      threadId: this.threadId,
      turnId: this.turnId,
      message,
    };
    this.emit(checkpoint);
  }

  complete(): void {
    const text = `${this.replyPrefix}${this.finalText}`.trim() || "模型返回了空内容。";
    const checkpoint: CompletedTurnResponse = {
      ok: true,
      status: "completed",
      threadId: this.threadId,
      turnId: this.turnId,
      text,
    };
    this.emit(checkpoint);
  }

  nextCheckpoint(): Promise<Checkpoint> {
    if (this.queue.length > 0) {
      return Promise.resolve(this.queue.shift()!);
    }
    return new Promise<Checkpoint>((resolve) => {
      this.waiter = resolve;
    });
  }

  private emit(checkpoint: Checkpoint): void {
    if (this.waiter) {
      const resolve = this.waiter;
      this.waiter = null;
      resolve(checkpoint);
      return;
    }
    this.queue.push(checkpoint);
  }
}

export class CodexService {
  private readonly sessions: SessionStore;
  private readonly locks = new UserLocks();
  private readonly client = new AppServerClient();
  private readonly activeByUser = new Map<string, TurnExecution>();
  private readonly activeByThread = new Map<string, TurnExecution>();

  constructor(private readonly config: BridgeConfig) {
    this.sessions = new SessionStore(config.sessionFile);
  }

  async init(): Promise<void> {
    await this.sessions.load();
    this.client.on("notification", (event: ServerNotificationEvent) => this.onNotification(event));
    this.client.on("serverRequest", (event: ServerRequestEvent) => this.onServerRequest(event));
    this.client.on("fatal", (error: Error) => this.onFatal(error));
    await this.client.start();
  }

  async ask(userId: string, prompt: string, mode: ChatMode = "ask"): Promise<TurnCheckpointResponse> {
    return this.locks.runExclusive(userId, async () => {
      if (this.activeByUser.has(userId)) {
        throw new Error("turn_in_progress");
      }

      const promptText = buildPrompt(mode, prompt);
      const threadId = await this.ensureThread(userId);
      const execution = new TurnExecution(userId, threadId, this.config.replyPrefix);
      this.activeByUser.set(userId, execution);
      this.activeByThread.set(threadId, execution);

      try {
        const response = await this.client.request<TurnStartResponse>("turn/start", {
          threadId,
          input: [
            {
              type: "text",
              text: promptText,
              text_elements: [],
            },
          ],
        });
        execution.setTurnId(response.turn.id);
        return await execution.nextCheckpoint();
      } catch (error) {
        this.cleanupExecution(execution);
        throw error;
      }
    });
  }

  async resolveApproval(
    userId: string,
    requestId: string,
    decision: "accept" | "acceptForSession" | "decline" | "cancel",
  ): Promise<TurnCheckpointResponse> {
    return this.locks.runExclusive(userId, async () => {
      const execution = this.requirePendingExecution(userId, requestId);
      if (
        execution.pendingRequest?.method !== "item/commandExecution/requestApproval" &&
        execution.pendingRequest?.method !== "item/fileChange/requestApproval" &&
        execution.pendingRequest?.method !== "item/permissions/requestApproval"
      ) {
        throw new Error("server_request_mismatch");
      }

      if (execution.pendingRequest.method === "item/permissions/requestApproval") {
        this.client.respond(execution.pendingRequest.rpcId, {
          permissions: decision.startsWith("accept")
            ? mapGrantedPermissions(execution.pendingRequest.params.permissions)
            : {},
        });
      } else {
        this.client.respond(execution.pendingRequest.rpcId, { decision });
      }
      execution.clearPendingRequest(requestId);
      return await execution.nextCheckpoint();
    });
  }

  async resolveInput(
    userId: string,
    requestId: string,
    answers: Record<string, string[]>,
  ): Promise<TurnCheckpointResponse> {
    return this.locks.runExclusive(userId, async () => {
      const execution = this.requirePendingExecution(userId, requestId);
      if (execution.pendingRequest?.method !== "item/tool/requestUserInput") {
        throw new Error("server_request_mismatch");
      }

      this.client.respond(execution.pendingRequest.rpcId, { answers: mapAnswers(answers) });
      execution.clearPendingRequest(requestId);
      return await execution.nextCheckpoint();
    });
  }

  async reset(userId: string): Promise<boolean> {
    return this.locks.runExclusive(userId, async () => {
      if (this.activeByUser.has(userId)) {
        throw new Error("turn_in_progress");
      }
      return this.sessions.delete(userId);
    });
  }

  async listSessions(userId: string, limit = 10): Promise<SessionSummary[]> {
    return this.locks.runExclusive(userId, async () => {
      const currentThreadId = this.sessions.get(userId);
      const response = await this.client.request<ThreadListResponse>("thread/list", {
        limit,
        archived: false,
        cwd: this.config.workingDirectory,
      });

      return response.data.map((thread) => ({
        id: thread.id,
        name: thread.name,
        preview: thread.preview,
        createdAt: thread.createdAt,
        updatedAt: thread.updatedAt,
        cwd: thread.cwd,
        archived: false,
        current: thread.id === currentThreadId,
      }));
    });
  }

  async useSession(userId: string, threadId: string): Promise<string> {
    return this.locks.runExclusive(userId, async () => {
      if (this.activeByUser.has(userId)) {
        throw new Error("turn_in_progress");
      }

      const response = await this.client.request<ThreadResponse>("thread/read", {
        threadId,
        includeTurns: false,
      });
      await this.sessions.set(userId, response.thread.id);
      return response.thread.id;
    });
  }

  private async ensureThread(userId: string): Promise<string> {
    const savedThreadId = this.sessions.get(userId);
    if (savedThreadId) {
      const response = await this.client.request<ThreadResponse>("thread/resume", {
        threadId: savedThreadId,
        persistExtendedHistory: false,
      });
      return response.thread.id;
    }

    const response = await this.client.request<ThreadResponse>("thread/start", {
      cwd: this.config.workingDirectory,
      approvalPolicy: this.config.approvalPolicy,
      sandbox: this.config.sandboxMode,
      model: this.config.model,
      experimentalRawEvents: false,
      persistExtendedHistory: false,
      personality: "pragmatic",
      config: {
        sandbox_workspace_write: {
          network_access: this.config.networkAccess,
        },
      },
    });
    await this.sessions.set(userId, response.thread.id);
    return response.thread.id;
  }

  private onNotification(event: ServerNotificationEvent): void {
    switch (event.method) {
      case "turn/started":
        this.activeByThread.get(event.params.threadId)?.setTurnId(event.params.turn.id);
        return;
      case "item/agentMessage/delta": {
        const params = event.params as AgentMessageDeltaNotification;
        this.activeByThread.get(params.threadId)?.appendDelta(params.itemId, params.delta);
        return;
      }
      case "item/completed": {
        const params = event.params as ItemCompletedNotification;
        this.activeByThread.get(params.threadId)?.completeItem(params.item);
        return;
      }
      case "turn/completed": {
        const params = event.params as TurnCompletedNotification;
        const execution = this.activeByThread.get(params.threadId);
        if (!execution) {
          return;
        }
        if (params.turn.status === "failed" || params.turn.status === "interrupted") {
          execution.fail(params.turn.error?.message ?? `turn ended with status ${params.turn.status}`);
        } else {
          execution.complete();
        }
        this.cleanupExecution(execution);
        return;
      }
      case "error": {
        const params = event.params as ErrorNotification;
        const execution = this.activeByThread.get(params.threadId);
        if (!execution) {
          return;
        }
        execution.fail(params.error.message);
        this.cleanupExecution(execution);
        return;
      }
      case "serverRequest/resolved":
        return;
      default:
        return;
    }
  }

  private onServerRequest(event: ServerRequestEvent): void {
    const threadId = event.params?.threadId as string | undefined;
    if (!threadId) {
      this.client.respondError(event.id, -32602, "missing threadId");
      return;
    }

    const execution = this.activeByThread.get(threadId);
    if (!execution) {
      this.client.respondError(event.id, -32000, "no active execution for thread");
      return;
    }

    if (
      event.method === "item/commandExecution/requestApproval" ||
      event.method === "item/fileChange/requestApproval" ||
      event.method === "item/permissions/requestApproval" ||
      event.method === "item/tool/requestUserInput"
    ) {
      execution.requireApproval(String(event.id), event.id, event.method, event.params);
      return;
    }

    this.client.respondError(event.id, -32601, `unsupported server request: ${event.method}`);
  }

  private onFatal(error: Error): void {
    for (const execution of this.activeByUser.values()) {
      execution.fail(error.message);
    }
    this.activeByUser.clear();
    this.activeByThread.clear();
  }

  private requirePendingExecution(userId: string, requestId: string): TurnExecution {
    const execution = this.activeByUser.get(userId);
    if (!execution?.pendingRequest) {
      throw new Error("no_pending_request");
    }
    if (execution.pendingRequest.id !== requestId) {
      throw new Error("server_request_mismatch");
    }
    return execution;
  }

  private cleanupExecution(execution: TurnExecution): void {
    this.activeByUser.delete(execution.userId);
    this.activeByThread.delete(execution.threadId);
  }
}

function mapAnswers(answers: Record<string, string[]>): Record<string, { answers: string[] }> {
  return Object.fromEntries(
    Object.entries(answers).map(([key, value]) => [key, { answers: value }]),
  );
}

function mapGrantedPermissions(permissions: any): Record<string, unknown> {
  if (!permissions || typeof permissions !== "object") {
    return {};
  }
  return {
    network: permissions.network ?? undefined,
    fileSystem: permissions.fileSystem ?? undefined,
    macos: permissions.macos ?? undefined,
  };
}
