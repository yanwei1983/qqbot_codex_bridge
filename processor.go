package main

import (
	"context"
	"fmt"
	"log"
	"strconv"
	"strings"
	"sync"
	"unicode/utf8"

	"github.com/tencent-connect/botgo/dto"
	"github.com/tencent-connect/botgo/openapi"
)

type ChatMode string

const (
	ModeAsk   ChatMode = "ask"
	ModePlan  ChatMode = "plan"
	ModeAgent ChatMode = "agent"
)

type PendingKind string

const (
	PendingApproval PendingKind = "approval"
	PendingInput    PendingKind = "input"
)

type PendingRequest struct {
	Kind      PendingKind
	RequestID string
	Questions []string
	Decisions []string
}

type Processor struct {
	cfg     Config
	bridge  *BridgeClient
	api     openapi.OpenAPI
	mu      sync.RWMutex
	modes   map[string]ChatMode
	pending map[string]PendingRequest
	listed  map[string][]sessionSummary
}

func NewProcessor(cfg Config, bridge *BridgeClient) *Processor {
	return &Processor{
		cfg:     cfg,
		bridge:  bridge,
		modes:   make(map[string]ChatMode),
		pending: make(map[string]PendingRequest),
		listed:  make(map[string][]sessionSummary),
	}
}

func (p *Processor) SetAPI(api openapi.OpenAPI) {
	p.api = api
}

func (p *Processor) HandleC2CMessage(data *dto.WSC2CMessageData) error {
	if p.api == nil {
		return fmt.Errorf("openapi client is not initialized")
	}

	input := strings.TrimSpace(data.Content)
	if input == "" {
		return nil
	}

	if handled, err := p.handleCommand(data, input); handled {
		return err
	}

	if pending, ok := p.getPending(data.Author.ID); ok {
		return p.handlePending(data, input, pending)
	}

	mode := p.getMode(data.Author.ID)
	log.Printf("incoming c2c message id=%s author=%s mode=%s promptChars=%d", data.ID, data.Author.ID, mode, len(input))

	checkpoint, err := p.bridge.Ask(data.Author.ID, input, mode)
	if err != nil {
		log.Printf("bridge ask failed id=%s author=%s err=%v", data.ID, data.Author.ID, err)
		return p.replyC2C(data, "Bridge error: "+err.Error())
	}

	return p.replyCheckpoint(data, checkpoint)
}

func (p *Processor) handlePending(data *dto.WSC2CMessageData, input string, pending PendingRequest) error {
	var (
		checkpoint bridgeCheckpointResponse
		err        error
	)

	switch pending.Kind {
	case PendingApproval:
		decision, ok := parseApprovalDecision(input, pending.Decisions)
		if !ok {
			return p.replyC2C(data, "当前有待审批操作。请按提示回复 yes/y/no/n 或编号。")
		}
		checkpoint, err = p.bridge.ResolveApproval(data.Author.ID, pending.RequestID, decision)
	case PendingInput:
		answers := make(map[string][]string, len(pending.Questions))
		for _, questionID := range pending.Questions {
			answers[questionID] = []string{input}
		}
		checkpoint, err = p.bridge.ResolveInput(data.Author.ID, pending.RequestID, answers)
	default:
		return p.replyC2C(data, "未知的待处理状态。")
	}

	if err != nil {
		log.Printf("bridge pending resolution failed author=%s request=%s err=%v", data.Author.ID, pending.RequestID, err)
		return p.replyC2C(data, "Bridge error: "+err.Error())
	}

	return p.replyCheckpoint(data, checkpoint)
}

func (p *Processor) replyCheckpoint(data *dto.WSC2CMessageData, checkpoint bridgeCheckpointResponse) error {
	p.clearPending(data.Author.ID)

	switch checkpoint.Status {
	case "completed":
		return p.replyC2C(data, checkpoint.Text)
	case "failed":
		return p.replyC2C(data, "执行失败："+checkpoint.Message)
	case "approval_required":
		p.setPending(data.Author.ID, PendingRequest{
			Kind:      PendingApproval,
			RequestID: checkpoint.Request.RequestID,
			Decisions: supportedDecisionValues(checkpoint.Request.AvailableDecisions),
		})
		return p.replyC2C(data, formatApprovalMessage(checkpoint))
	case "input_required":
		questionIDs := make([]string, 0, len(checkpoint.Request.Questions))
		for _, q := range checkpoint.Request.Questions {
			questionIDs = append(questionIDs, q.ID)
		}
		p.setPending(data.Author.ID, PendingRequest{
			Kind:      PendingInput,
			RequestID: checkpoint.Request.RequestID,
			Questions: questionIDs,
		})
		return p.replyC2C(data, formatInputRequestMessage(checkpoint))
	default:
		return p.replyC2C(data, "bridge 返回了未知状态："+checkpoint.Status)
	}
}

func (p *Processor) replyC2C(data *dto.WSC2CMessageData, content string) error {
	msg := &dto.MessageToCreate{
		Content: truncateRunes(withPrefix(p.cfg.ReplyPrefix, content), p.cfg.MaxReplyRunes),
		MsgID:   data.ID,
	}

	_, err := p.api.PostC2CMessage(context.Background(), data.Author.ID, msg)
	if err != nil {
		return fmt.Errorf("send c2c reply: %w", err)
	}
	log.Printf("reply sent id=%s author=%s replyChars=%d", data.ID, data.Author.ID, len(msg.Content))
	return nil
}

func (p *Processor) handleCommand(data *dto.WSC2CMessageData, input string) (bool, error) {
	trimmed := strings.TrimSpace(input)
	lower := strings.ToLower(trimmed)

	switch {
	case lower == "/help":
		return true, p.replyC2C(data, strings.Join([]string{
			"可用命令：",
			"/mode 查看当前模式",
			"/mode ask 切换为普通问答",
			"/mode plan 切换为规划模式",
			"/mode agent 切换为代理模式",
			"/sessions 列出最近会话",
			"/resume <index|threadId> 切换到指定会话",
			"/new 新开一个话题",
			"/reset 清空当前会话绑定",
			"/help 查看帮助",
			"",
			"当机器人要求审批时，回复：同意 / 会话内同意 / 拒绝 / 取消",
		}, "\n"))
	case lower == "/mode":
		mode := p.getMode(data.Author.ID)
		return true, p.replyC2C(data, fmt.Sprintf("当前模式：%s", mode))
	case strings.HasPrefix(lower, "/mode "):
		modeValue := strings.TrimSpace(strings.TrimPrefix(lower, "/mode "))
		mode, ok := parseMode(modeValue)
		if !ok {
			return true, p.replyC2C(data, "无效模式。可用值：ask, plan, agent")
		}
		p.setMode(data.Author.ID, mode)
		return true, p.replyC2C(data, fmt.Sprintf("已切换模式：%s", mode))
	case lower == "/reset":
		if _, ok := p.getPending(data.Author.ID); ok {
			return true, p.replyC2C(data, "当前 turn 还在等待审批或输入，先回复：同意 / 拒绝 / 取消，或等当前 turn 结束。")
		}
		cleared, err := p.bridge.ResetSession(data.Author.ID)
		if err != nil {
			return true, p.replyC2C(data, "重置会话失败："+err.Error())
		}
		if cleared {
			return true, p.replyC2C(data, "已清空当前 Codex 会话。")
		}
		return true, p.replyC2C(data, "当前没有可清空的会话。")
	case lower == "/new":
		if _, ok := p.getPending(data.Author.ID); ok {
			return true, p.replyC2C(data, "当前 turn 还在等待审批或输入，不能新开话题。")
		}
		_, err := p.bridge.ResetSession(data.Author.ID)
		if err != nil {
			return true, p.replyC2C(data, "新开话题失败："+err.Error())
		}
		return true, p.replyC2C(data, "已新开话题。你下一条消息会创建新的 Codex 会话。")
	case lower == "/sessions":
		sessions, err := p.bridge.ListSessions(data.Author.ID, 10)
		if err != nil {
			return true, p.replyC2C(data, "列出会话失败："+err.Error())
		}
		if len(sessions) == 0 {
			return true, p.replyC2C(data, "当前目录下没有可用的 Codex 会话。")
		}
		p.setListedSessions(data.Author.ID, sessions)
		return true, p.replyC2C(data, formatSessionsMessage(sessions))
	case strings.HasPrefix(lower, "/resume "):
		if _, ok := p.getPending(data.Author.ID); ok {
			return true, p.replyC2C(data, "当前 turn 还在等待审批或输入，不能切换会话。")
		}
		target := strings.TrimSpace(trimmed[len("/resume "):])
		if target == "" {
			return true, p.replyC2C(data, "用法：/resume <index|threadId>")
		}
		threadID, summary, ok := p.resolveResumeTarget(data.Author.ID, target)
		if !ok {
			sessions, err := p.bridge.ListSessions(data.Author.ID, 10)
			if err == nil {
				p.setListedSessions(data.Author.ID, sessions)
				threadID, summary, ok = p.resolveResumeTarget(data.Author.ID, target)
			}
		}
		if !ok {
			return true, p.replyC2C(data, "找不到对应会话。先发 /sessions 查看编号，或直接传 threadId。")
		}
		_, err := p.bridge.UseSession(data.Author.ID, threadID)
		if err != nil {
			return true, p.replyC2C(data, "切换会话失败："+err.Error())
		}
		return true, p.replyC2C(data, "已切换到会话：\n"+sessionDisplayTitle(summary, threadID))
	default:
		return false, nil
	}
}

func (p *Processor) getMode(authorID string) ChatMode {
	p.mu.RLock()
	defer p.mu.RUnlock()
	mode, ok := p.modes[authorID]
	if !ok {
		return ModeAsk
	}
	return mode
}

func (p *Processor) setMode(authorID string, mode ChatMode) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.modes[authorID] = mode
}

func (p *Processor) getPending(authorID string) (PendingRequest, bool) {
	p.mu.RLock()
	defer p.mu.RUnlock()
	req, ok := p.pending[authorID]
	return req, ok
}

func (p *Processor) setPending(authorID string, req PendingRequest) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.pending[authorID] = req
}

func (p *Processor) clearPending(authorID string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	delete(p.pending, authorID)
}

func (p *Processor) setListedSessions(authorID string, sessions []sessionSummary) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.listed[authorID] = sessions
}

func (p *Processor) resolveResumeTarget(authorID string, target string) (string, *sessionSummary, bool) {
	normalized := normalizeResumeTarget(target)
	if idx, err := strconv.Atoi(normalized); err == nil {
		p.mu.RLock()
		defer p.mu.RUnlock()
		sessions := p.listed[authorID]
		if idx < 1 || idx > len(sessions) {
			return "", nil, false
		}
		session := sessions[idx-1]
		return session.ID, &session, true
	}
	return normalized, nil, true
}

func parseMode(value string) (ChatMode, bool) {
	switch value {
	case string(ModeAsk):
		return ModeAsk, true
	case string(ModePlan):
		return ModePlan, true
	case string(ModeAgent):
		return ModeAgent, true
	default:
		return "", false
	}
}

func parseApprovalDecision(input string, available []string) (string, bool) {
	value := strings.ToLower(strings.TrimSpace(input))

	if idx, err := strconv.Atoi(normalizeResumeTarget(value)); err == nil {
		if idx >= 1 && idx <= len(available) {
			return available[idx-1], true
		}
	}

	switch value {
	case "同意", "允许", "accept", "yes", "y":
		return choosePreferredDecision(available, []string{"accept", "acceptForSession"})
	case "会话内同意", "session", "acceptforsession":
		return choosePreferredDecision(available, []string{"acceptForSession"})
	case "拒绝", "deny", "decline", "no", "n":
		return choosePreferredDecision(available, []string{"decline", "cancel"})
	case "取消", "cancel":
		return choosePreferredDecision(available, []string{"cancel"})
	default:
		return "", false
	}
}

func formatApprovalMessage(checkpoint bridgeCheckpointResponse) string {
	lines := []string{
		"Codex 需要审批：",
	}
	if checkpoint.Request.Reason != "" {
		lines = append(lines, "原因："+checkpoint.Request.Reason)
	}
	if checkpoint.Request.Command != "" {
		lines = append(lines, "命令："+checkpoint.Request.Command)
	}
	if checkpoint.Request.CWD != "" {
		lines = append(lines, "目录："+checkpoint.Request.CWD)
	}
	options := supportedDecisionValues(checkpoint.Request.AvailableDecisions)
	if len(options) > 0 {
		lines = append(lines, "可选操作：")
		for i, option := range options {
			lines = append(lines, fmt.Sprintf("%d. %s", i+1, approvalDecisionLabel(option)))
		}
		lines = append(lines, "请回复 yes/y/no/n 或编号。")
	} else {
		lines = append(lines, "请回复：同意 / 拒绝 / 取消")
	}
	return strings.Join(lines, "\n")
}

func formatInputRequestMessage(checkpoint bridgeCheckpointResponse) string {
	lines := []string{"Codex 需要你补充输入："}
	for _, q := range checkpoint.Request.Questions {
		lines = append(lines, q.Header+"："+q.Question)
		for _, opt := range q.Options {
			lines = append(lines, "- "+opt.Label+"： "+opt.Description)
		}
	}
	lines = append(lines, "请直接回复你的答案。")
	return strings.Join(lines, "\n")
}

func withPrefix(prefix string, content string) string {
	if prefix == "" {
		return content
	}
	return prefix + content
}

func truncateRunes(content string, maxRunes int) string {
	if maxRunes <= 0 || utf8.RuneCountInString(content) <= maxRunes {
		return content
	}
	runes := []rune(content)
	if maxRunes <= 3 {
		return string(runes[:maxRunes])
	}
	return string(runes[:maxRunes-3]) + "..."
}

func formatSessionsMessage(sessions []sessionSummary) string {
	lines := []string{"最近会话："}
	for i, session := range sessions {
		prefix := " "
		if session.Current {
			prefix = "*"
		}
		title := strings.TrimSpace(session.Name)
		if title == "" {
			title = strings.TrimSpace(session.Preview)
		}
		if title == "" {
			title = "(empty)"
		}
		title = truncateRunes(title, 60)
		lines = append(lines, fmt.Sprintf("%s %d. %s", prefix, i+1, title))
		lines = append(lines, fmt.Sprintf("   id: %s", session.ID))
	}
	lines = append(lines, "使用 /resume <index|threadId> 切换会话。带 * 的是当前会话。")
	return strings.Join(lines, "\n")
}

func normalizeResumeTarget(value string) string {
	trimmed := strings.TrimSpace(value)
	trimmed = strings.TrimSuffix(trimmed, ".")
	trimmed = strings.TrimSuffix(trimmed, "。")
	trimmed = strings.TrimSuffix(trimmed, "、")
	return strings.TrimSpace(trimmed)
}

func supportedDecisionValues(raw []any) []string {
	values := make([]string, 0, len(raw))
	for _, item := range raw {
		if value, ok := item.(string); ok {
			switch value {
			case "accept", "acceptForSession", "decline", "cancel":
				values = append(values, value)
			}
		}
	}
	return values
}

func approvalDecisionLabel(value string) string {
	switch value {
	case "accept":
		return "同意"
	case "acceptForSession":
		return "会话内同意"
	case "decline":
		return "拒绝"
	case "cancel":
		return "取消"
	default:
		return value
	}
}

func choosePreferredDecision(available []string, preferred []string) (string, bool) {
	for _, want := range preferred {
		for _, have := range available {
			if have == want {
				return have, true
			}
		}
	}
	return "", false
}

func sessionDisplayTitle(summary *sessionSummary, fallbackID string) string {
	if summary != nil {
		title := strings.TrimSpace(summary.Name)
		if title == "" {
			title = strings.TrimSpace(summary.Preview)
		}
		if title != "" {
			return truncateRunes(title, 120)
		}
	}
	return fallbackID
}
