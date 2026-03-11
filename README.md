# QQBot Codex Bridge

Minimal local HTTP bridge built on top of `codex app-server`.

## Scope

- Local HTTP API for a future QQ official bot adapter
- Per-user persistent `threadId` mapping
- Continuous multi-turn conversation
- Mid-turn approval handling
- Mid-turn request-user-input handling

## Architecture

```text
QQ user
-> QQBot adapter
-> local HTTP bridge
-> codex app-server (stdio JSON-RPC)
-> Codex
```

This project contains two runtimes:

- Node/TypeScript: local Codex app-server bridge
- Go: QQ official bot adapter

## Environment

- `CODEX_BRIDGE_HOST` default `127.0.0.1`
- `CODEX_BRIDGE_PORT` default `3457`
- `CODEX_BRIDGE_TOKEN` required
- `CODEX_BRIDGE_MAX_BODY_BYTES` default `65536`
- `CODEX_BRIDGE_MAX_PROMPT_CHARS` default `12000`
- `CODEX_BRIDGE_SESSION_FILE` default `./sessions/user_threads.json`
- `CODEX_WORKING_DIRECTORY` default current directory
- `CODEX_APPROVAL_POLICY` default `on-request`
- `CODEX_SANDBOX_MODE` default `workspace-write`
- `CODEX_NETWORK_ACCESS` default `false`
- `CODEX_REPLY_PREFIX` optional
- `CODEX_MODEL` optional

See [.env.example](/data/codex/qqbot_codex_bridge/.env.example).

## Start

```bash
cd /data/codex/qqbot_codex_bridge
cp .env.example .env
vim .env
```

Only start the Node bridge:

```bash
./scripts/start-bridge.sh
```

Only start the QQBot adapter:

```bash
./scripts/start-qqbot.sh
```

Start both:

```bash
./scripts/start-all.sh
```

## API

### `GET /health`

```json
{"ok":true,"status":"ok"}
```

### `POST /ask`

```json
{
  "userId": "qq-user-id",
  "prompt": "检查当前仓库并实现修复",
  "mode": "agent"
}
```

Possible responses:

Completed:

```json
{
  "ok": true,
  "status": "completed",
  "threadId": "thread-id",
  "turnId": "turn-id",
  "text": "最终回复"
}
```

Approval required:

```json
{
  "ok": true,
  "status": "approval_required",
  "threadId": "thread-id",
  "turnId": "turn-id",
  "request": {
    "requestId": "42",
    "kind": "commandExecution",
    "reason": "request for network access",
    "command": "npm install",
    "cwd": "/data/codex/qqbot_codex_bridge",
    "availableDecisions": ["accept", "decline"]
  }
}
```

User input required:

```json
{
  "ok": true,
  "status": "input_required",
  "threadId": "thread-id",
  "turnId": "turn-id",
  "request": {
    "requestId": "43",
    "kind": "userInput",
    "questions": [
      {
        "id": "approval",
        "header": "Action",
        "question": "Choose one",
        "isOther": false,
        "isSecret": false,
        "options": [
          {
            "label": "Allow",
            "description": "Approve this action"
          }
        ]
      }
    ]
  }
}
```

### `POST /approval/resolve`

```json
{
  "userId": "qq-user-id",
  "requestId": "42",
  "decision": "accept"
}
```

Returns the next checkpoint for the same active turn:

- another `approval_required`
- `input_required`
- `completed`
- `failed`

### `POST /input/resolve`

```json
{
  "userId": "qq-user-id",
  "requestId": "43",
  "answers": {
    "approval": ["Allow"]
  }
}
```

Returns the next checkpoint for the same active turn.

### `POST /session/reset`

```json
{
  "userId": "qq-user-id"
}
```

### `POST /session/list`

```json
{
  "userId": "qq-user-id",
  "limit": 10
}
```

### `POST /session/use`

```json
{
  "userId": "qq-user-id",
  "threadId": "thread-id"
}
```

## Notes

- Requests for the same `userId` are serialized.
- While a turn is pending approval or input, the same user cannot start another turn.
- The HTTP caller is expected to continue the active turn by calling `/approval/resolve` or `/input/resolve`.

## QQ commands

- `/mode`
- `/mode ask`
- `/mode plan`
- `/mode agent`
- `/sessions`
- `/resume <index|threadId>`
- `/new`
- `/reset`
- `/help`

When Codex asks for approval, the QQ user can reply:

- `同意`
- `会话内同意`
- `拒绝`
- `取消`
