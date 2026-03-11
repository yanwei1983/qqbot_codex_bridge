import type { ChatMode } from "./config.js";

export function buildPrompt(mode: ChatMode, input: string): string {
  switch (mode) {
    case "plan":
      return [
        "你当前处于 planning mode。",
        "只输出计划、假设、风险、测试点，不要声称已经执行任何修改或命令。",
        "回答要面向工程实现，简洁但可执行。",
        "",
        input,
      ].join("\n");
    case "agent":
      return [
        "你当前处于 agent mode。",
        "请像资深 coding agent 一样回答，必要时可以使用工具、执行命令、修改文件。",
        "如果需要审批、额外权限或用户输入，请明确提出，系统会把请求转交给用户。",
        "",
        input,
      ].join("\n");
    default:
      return input;
  }
}
