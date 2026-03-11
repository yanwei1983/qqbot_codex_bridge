import { EventEmitter } from "node:events";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import readline from "node:readline";

type JsonRpcId = string | number;

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: JsonRpcId;
  method: string;
  params?: unknown;
}

interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
}

interface JsonRpcSuccess {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result: unknown;
}

interface JsonRpcFailure {
  jsonrpc: "2.0";
  id: JsonRpcId | null;
  error: {
    code: number;
    message: string;
    data?: unknown;
  };
}

type JsonRpcMessage = JsonRpcRequest | JsonRpcNotification | JsonRpcSuccess | JsonRpcFailure;

export interface ServerRequestEvent {
  id: JsonRpcId;
  method: string;
  params: any;
}

export interface ServerNotificationEvent {
  method: string;
  params: any;
}

interface Deferred {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

export class AppServerClient extends EventEmitter {
  private child: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private readonly pending = new Map<JsonRpcId, Deferred>();

  async start(): Promise<void> {
    if (this.child) {
      return;
    }

    const child = spawn("codex", ["app-server", "--listen", "stdio://"], {
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;

    child.stderr.on("data", (chunk) => {
      process.stderr.write(chunk);
    });

    child.once("exit", (code, signal) => {
      const detail = signal ? `signal ${signal}` : `code ${code ?? 1}`;
      const error = new Error(`codex app-server exited with ${detail}`);
      for (const deferred of this.pending.values()) {
        deferred.reject(error);
      }
      this.pending.clear();
      this.emit("fatal", error);
      this.child = null;
    });

    const rl = readline.createInterface({
      input: child.stdout,
      crlfDelay: Infinity,
    });
    rl.on("line", (line) => this.handleLine(line));

    await this.request("initialize", {
      clientInfo: {
        name: "qqbot-codex-bridge",
        title: "QQBot Codex Bridge",
        version: "0.0.1",
      },
      capabilities: {
        experimentalApi: true,
      },
    });
    this.notify("initialized");
  }

  async request<T>(method: string, params?: unknown): Promise<T> {
    const id = this.nextId++;
    const payload: JsonRpcRequest = {
      jsonrpc: "2.0",
      id,
      method,
      params,
    };
    const promise = new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: (value) => resolve(value as T),
        reject,
      });
    });
    this.send(payload);
    return promise;
  }

  notify(method: string, params?: unknown): void {
    const payload: JsonRpcNotification = {
      jsonrpc: "2.0",
      method,
      params,
    };
    this.send(payload);
  }

  respond(id: JsonRpcId, result: unknown): void {
    this.send({
      jsonrpc: "2.0",
      id,
      result,
    });
  }

  respondError(id: JsonRpcId, code: number, message: string, data?: unknown): void {
    this.send({
      jsonrpc: "2.0",
      id,
      error: { code, message, data },
    });
  }

  private handleLine(line: string): void {
    if (!line.trim()) {
      return;
    }

    let message: JsonRpcMessage;
    try {
      message = JSON.parse(line) as JsonRpcMessage;
    } catch (error) {
      this.emit("fatal", new Error(`failed to parse app-server message: ${line}`));
      return;
    }

    if ("method" in message && "id" in message) {
      this.emit("serverRequest", {
        id: message.id,
        method: message.method,
        params: message.params,
      } satisfies ServerRequestEvent);
      return;
    }

    if ("method" in message) {
      this.emit("notification", {
        method: message.method,
        params: message.params,
      } satisfies ServerNotificationEvent);
      return;
    }

    if (message.id === null) {
      return;
    }

    const deferred = this.pending.get(message.id);
    if (!deferred) {
      return;
    }
    this.pending.delete(message.id);

    if ("error" in message) {
      deferred.reject(new Error(message.error.message));
      return;
    }

    deferred.resolve(message.result);
  }

  private send(payload: unknown): void {
    if (!this.child?.stdin) {
      throw new Error("codex app-server is not running");
    }
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }
}
