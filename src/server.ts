import http from "node:http";
import { loadConfig } from "./config.js";
import { RequestError, readJsonBody, writeJson } from "./http.js";
import { CodexService } from "./codex-service.js";
import type {
  AskRequestBody,
  ErrorCode,
  ErrorResponse,
  HealthResponse,
  ListSessionsRequestBody,
  ListSessionsResponse,
  ResetSessionRequestBody,
  ResetSessionResponse,
  ResolveApprovalRequestBody,
  ResolveInputRequestBody,
  UseSessionRequestBody,
  UseSessionResponse,
} from "./types.js";

function isAuthorized(headers: http.IncomingHttpHeaders, token: string): boolean {
  return headers.authorization === `Bearer ${token}`;
}

async function main(): Promise<void> {
  const config = loadConfig();
  const service = new CodexService(config);
  await service.init();

  const server = http.createServer((req, res) => {
    void route(req, res, service, config.token, config.maxBodyBytes, config.maxPromptChars);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, () => resolve());
  });

  console.log(`codex app-server bridge listening on http://${config.host}:${config.port}`);
}

async function route(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  service: CodexService,
  token: string,
  maxBodyBytes: number,
  maxPromptChars: number,
): Promise<void> {
  try {
    const method = req.method ?? "GET";
    const url = req.url ?? "/";

    if (method === "GET" && url === "/health") {
      const payload: HealthResponse = { ok: true, status: "ok" };
      writeJson(res, 200, payload);
      return;
    }

    if (!isAuthorized(req.headers, token)) {
      throw new RequestError(401, "unauthorized", "invalid bearer token");
    }

    const contentType = req.headers["content-type"] ?? "";
    if (!String(contentType).toLowerCase().includes("application/json")) {
      throw new RequestError(400, "invalid_request", "content-type must be application/json");
    }

    if (method === "POST" && url === "/ask") {
      const body = await readJsonBody<AskRequestBody>(req, maxBodyBytes);
      const userId = body.userId?.trim();
      const prompt = body.prompt?.trim();
      if (!userId) {
        throw new RequestError(400, "invalid_request", "userId is required");
      }
      if (!prompt) {
        throw new RequestError(400, "invalid_request", "prompt is required");
      }
      if (prompt.length > maxPromptChars) {
        throw new RequestError(400, "prompt_too_long", `prompt exceeds ${maxPromptChars} chars`);
      }

      const result = await service.ask(userId, prompt, body.mode ?? "ask");
      writeJson(res, 200, result);
      return;
    }

    if (method === "POST" && url === "/approval/resolve") {
      const body = await readJsonBody<ResolveApprovalRequestBody>(req, maxBodyBytes);
      const result = await service.resolveApproval(
        requireText(body.userId, "userId"),
        requireText(body.requestId, "requestId"),
        body.decision,
      );
      writeJson(res, 200, result);
      return;
    }

    if (method === "POST" && url === "/input/resolve") {
      const body = await readJsonBody<ResolveInputRequestBody>(req, maxBodyBytes);
      const result = await service.resolveInput(
        requireText(body.userId, "userId"),
        requireText(body.requestId, "requestId"),
        body.answers ?? {},
      );
      writeJson(res, 200, result);
      return;
    }

    if (method === "POST" && url === "/session/reset") {
      const body = await readJsonBody<ResetSessionRequestBody>(req, maxBodyBytes);
      const cleared = await service.reset(requireText(body.userId, "userId"));
      const payload: ResetSessionResponse = { ok: true, cleared };
      writeJson(res, 200, payload);
      return;
    }

    if (method === "POST" && url === "/session/list") {
      const body = await readJsonBody<ListSessionsRequestBody>(req, maxBodyBytes);
      const sessions = await service.listSessions(requireText(body.userId, "userId"), body.limit ?? 10);
      const payload: ListSessionsResponse = { ok: true, sessions };
      writeJson(res, 200, payload);
      return;
    }

    if (method === "POST" && url === "/session/use") {
      const body = await readJsonBody<UseSessionRequestBody>(req, maxBodyBytes);
      const threadId = await service.useSession(
        requireText(body.userId, "userId"),
        requireText(body.threadId, "threadId"),
      );
      const payload: UseSessionResponse = { ok: true, threadId };
      writeJson(res, 200, payload);
      return;
    }

    throw new RequestError(404, "invalid_request", "route not found");
  } catch (error) {
    const message = error instanceof Error ? error.message : "internal server error";
    const code = toErrorCode(message, error);
    const status = error instanceof RequestError ? error.statusCode : mapStatus(code);
    const payload: ErrorResponse = {
      ok: false,
      error: {
        code,
        message: humanMessage(code, message),
      },
    };
    writeJson(res, status, payload);
  }
}

function requireText(value: string | undefined, field: string): string {
  const trimmed = value?.trim();
  if (!trimmed) {
    throw new RequestError(400, "invalid_request", `${field} is required`);
  }
  return trimmed;
}

function toErrorCode(message: string, error: unknown): ErrorCode {
  if (error instanceof RequestError) {
    return error.code as ErrorCode;
  }
  switch (message) {
    case "turn_in_progress":
    case "no_pending_request":
    case "server_request_mismatch":
      return message;
    default:
      return "internal_error";
  }
}

function mapStatus(code: ErrorCode): number {
  switch (code) {
    case "turn_in_progress":
    case "server_request_mismatch":
      return 409;
    case "no_pending_request":
      return 404;
    default:
      return 500;
  }
}

function humanMessage(code: ErrorCode, message: string): string {
  switch (code) {
    case "turn_in_progress":
      return "A turn is already running for this user";
    case "no_pending_request":
      return "No pending approval or input request for this user";
    case "server_request_mismatch":
      return "The provided requestId does not match the current pending request";
    case "internal_error":
      return message;
    default:
      return message;
  }
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
