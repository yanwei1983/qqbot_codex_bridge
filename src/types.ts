import type { ChatMode } from "./config.js";

export type ErrorCode =
  | "unauthorized"
  | "invalid_request"
  | "body_too_large"
  | "prompt_too_long"
  | "turn_in_progress"
  | "no_pending_request"
  | "server_request_mismatch"
  | "internal_error";

export interface HealthResponse {
  ok: true;
  status: "ok";
}

export interface AskRequestBody {
  userId: string;
  prompt: string;
  mode?: ChatMode;
}

export interface ResetSessionRequestBody {
  userId: string;
}

export interface ListSessionsRequestBody {
  userId: string;
  limit?: number;
}

export interface UseSessionRequestBody {
  userId: string;
  threadId: string;
}

export interface ResolveApprovalRequestBody {
  userId: string;
  requestId: string;
  decision: "accept" | "acceptForSession" | "decline" | "cancel";
}

export interface ResolveInputRequestBody {
  userId: string;
  requestId: string;
  answers: Record<string, string[]>;
}

export interface ErrorResponse {
  ok: false;
  error: {
    code: ErrorCode;
    message: string;
  };
}

export interface CompletedTurnResponse {
  ok: true;
  status: "completed";
  threadId: string;
  turnId: string;
  text: string;
}

export interface ApprovalRequiredResponse {
  ok: true;
  status: "approval_required";
  threadId: string;
  turnId: string;
  request: {
    requestId: string;
    kind: "commandExecution" | "fileChange" | "permissions";
    reason?: string;
    command?: string;
    cwd?: string;
    availableDecisions?: string[];
    permissions?: {
      network?: unknown;
      fileSystem?: unknown;
      macos?: unknown;
    };
  };
}

export interface InputRequiredResponse {
  ok: true;
  status: "input_required";
  threadId: string;
  turnId: string;
  request: {
    requestId: string;
    kind: "userInput";
    questions: Array<{
      id: string;
      header: string;
      question: string;
      isOther: boolean;
      isSecret: boolean;
      options: Array<{
        label: string;
        description: string;
      }> | null;
    }>;
  };
}

export interface FailedTurnResponse {
  ok: true;
  status: "failed";
  threadId: string;
  turnId: string;
  message: string;
}

export type TurnCheckpointResponse =
  | CompletedTurnResponse
  | ApprovalRequiredResponse
  | InputRequiredResponse
  | FailedTurnResponse;

export interface ResetSessionResponse {
  ok: true;
  cleared: boolean;
}

export interface SessionSummary {
  id: string;
  name: string | null;
  preview: string;
  createdAt: number;
  updatedAt: number;
  cwd: string;
  archived: boolean;
  current: boolean;
}

export interface ListSessionsResponse {
  ok: true;
  sessions: SessionSummary[];
}

export interface UseSessionResponse {
  ok: true;
  threadId: string;
}
