package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
)

type BridgeClient struct {
	baseURL string
	token   string
	client  *http.Client
}

type askRequest struct {
	UserID string   `json:"userId"`
	Prompt string   `json:"prompt"`
	Mode   ChatMode `json:"mode,omitempty"`
}

type resolveApprovalRequest struct {
	UserID    string `json:"userId"`
	RequestID string `json:"requestId"`
	Decision  string `json:"decision"`
}

type resolveInputRequest struct {
	UserID    string              `json:"userId"`
	RequestID string              `json:"requestId"`
	Answers   map[string][]string `json:"answers"`
}

type resetSessionRequest struct {
	UserID string `json:"userId"`
}

type listSessionsRequest struct {
	UserID string `json:"userId"`
	Limit  int    `json:"limit,omitempty"`
}

type useSessionRequest struct {
	UserID   string `json:"userId"`
	ThreadID string `json:"threadId"`
}

type bridgeCheckpointResponse struct {
	OK       bool   `json:"ok"`
	Status   string `json:"status"`
	ThreadID string `json:"threadId"`
	TurnID   string `json:"turnId"`
	Text     string `json:"text"`
	Message  string `json:"message"`
	Request  struct {
		RequestID          string `json:"requestId"`
		Kind               string `json:"kind"`
		Reason             string `json:"reason"`
		Command            string `json:"command"`
		CWD                string `json:"cwd"`
		AvailableDecisions []any  `json:"availableDecisions"`
		Questions          []struct {
			ID       string `json:"id"`
			Header   string `json:"header"`
			Question string `json:"question"`
			IsOther  bool   `json:"isOther"`
			IsSecret bool   `json:"isSecret"`
			Options  []struct {
				Label       string `json:"label"`
				Description string `json:"description"`
			} `json:"options"`
		} `json:"questions"`
	} `json:"request"`
	Error struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

type resetSessionResponse struct {
	OK      bool `json:"ok"`
	Cleared bool `json:"cleared"`
	Error   struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

type sessionSummary struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Preview   string `json:"preview"`
	CreatedAt int64  `json:"createdAt"`
	UpdatedAt int64  `json:"updatedAt"`
	CWD       string `json:"cwd"`
	Archived  bool   `json:"archived"`
	Current   bool   `json:"current"`
}

type listSessionsResponse struct {
	OK       bool             `json:"ok"`
	Sessions []sessionSummary `json:"sessions"`
	Error    struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

type useSessionResponse struct {
	OK       bool   `json:"ok"`
	ThreadID string `json:"threadId"`
	Error    struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

func NewBridgeClient(cfg Config) *BridgeClient {
	return &BridgeClient{
		baseURL: strings.TrimRight(cfg.BridgeURL, "/"),
		token:   cfg.BridgeToken,
		client: &http.Client{
			Timeout: cfg.BridgeTimeout,
		},
	}
}

func (c *BridgeClient) Ask(userID string, prompt string, mode ChatMode) (bridgeCheckpointResponse, error) {
	return c.postCheckpoint("/ask", askRequest{
		UserID: userID,
		Prompt: prompt,
		Mode:   mode,
	})
}

func (c *BridgeClient) ResolveApproval(userID string, requestID string, decision string) (bridgeCheckpointResponse, error) {
	return c.postCheckpoint("/approval/resolve", resolveApprovalRequest{
		UserID:    userID,
		RequestID: requestID,
		Decision:  decision,
	})
}

func (c *BridgeClient) ResolveInput(userID string, requestID string, answers map[string][]string) (bridgeCheckpointResponse, error) {
	return c.postCheckpoint("/input/resolve", resolveInputRequest{
		UserID:    userID,
		RequestID: requestID,
		Answers:   answers,
	})
}

func (c *BridgeClient) ResetSession(userID string) (bool, error) {
	body, err := json.Marshal(resetSessionRequest{UserID: userID})
	if err != nil {
		return false, fmt.Errorf("marshal reset request: %w", err)
	}

	req, err := http.NewRequest(http.MethodPost, c.baseURL+"/session/reset", bytes.NewReader(body))
	if err != nil {
		return false, fmt.Errorf("create reset request: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Content-Type", "application/json")

	resp, err := c.client.Do(req)
	if err != nil {
		return false, fmt.Errorf("call reset: %w", err)
	}
	defer resp.Body.Close()

	var payload resetSessionResponse
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return false, fmt.Errorf("decode reset response: %w", err)
	}
	if resp.StatusCode >= 300 || !payload.OK {
		return false, fmt.Errorf("bridge error: status=%d code=%s message=%s", resp.StatusCode, payload.Error.Code, payload.Error.Message)
	}
	return payload.Cleared, nil
}

func (c *BridgeClient) ListSessions(userID string, limit int) ([]sessionSummary, error) {
	body, err := json.Marshal(listSessionsRequest{
		UserID: userID,
		Limit:  limit,
	})
	if err != nil {
		return nil, fmt.Errorf("marshal session list request: %w", err)
	}

	req, err := http.NewRequest(http.MethodPost, c.baseURL+"/session/list", bytes.NewReader(body))
	if err != nil {
		return nil, fmt.Errorf("create session list request: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Content-Type", "application/json")

	resp, err := c.client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("call session list: %w", err)
	}
	defer resp.Body.Close()

	var payload listSessionsResponse
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return nil, fmt.Errorf("decode session list response: %w", err)
	}
	if resp.StatusCode >= 300 || !payload.OK {
		return nil, fmt.Errorf("bridge error: status=%d code=%s message=%s", resp.StatusCode, payload.Error.Code, payload.Error.Message)
	}
	return payload.Sessions, nil
}

func (c *BridgeClient) UseSession(userID string, threadID string) (string, error) {
	body, err := json.Marshal(useSessionRequest{
		UserID:   userID,
		ThreadID: threadID,
	})
	if err != nil {
		return "", fmt.Errorf("marshal session use request: %w", err)
	}

	req, err := http.NewRequest(http.MethodPost, c.baseURL+"/session/use", bytes.NewReader(body))
	if err != nil {
		return "", fmt.Errorf("create session use request: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Content-Type", "application/json")

	resp, err := c.client.Do(req)
	if err != nil {
		return "", fmt.Errorf("call session use: %w", err)
	}
	defer resp.Body.Close()

	var payload useSessionResponse
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return "", fmt.Errorf("decode session use response: %w", err)
	}
	if resp.StatusCode >= 300 || !payload.OK {
		return "", fmt.Errorf("bridge error: status=%d code=%s message=%s", resp.StatusCode, payload.Error.Code, payload.Error.Message)
	}
	return payload.ThreadID, nil
}

func (c *BridgeClient) postCheckpoint(path string, requestBody any) (bridgeCheckpointResponse, error) {
	body, err := json.Marshal(requestBody)
	if err != nil {
		return bridgeCheckpointResponse{}, fmt.Errorf("marshal bridge request: %w", err)
	}

	req, err := http.NewRequest(http.MethodPost, c.baseURL+path, bytes.NewReader(body))
	if err != nil {
		return bridgeCheckpointResponse{}, fmt.Errorf("create bridge request: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Content-Type", "application/json")

	resp, err := c.client.Do(req)
	if err != nil {
		return bridgeCheckpointResponse{}, fmt.Errorf("call bridge: %w", err)
	}
	defer resp.Body.Close()

	var payload bridgeCheckpointResponse
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return bridgeCheckpointResponse{}, fmt.Errorf("decode bridge response: %w", err)
	}
	if resp.StatusCode >= 300 || !payload.OK {
		return bridgeCheckpointResponse{}, fmt.Errorf("bridge error: status=%d code=%s message=%s", resp.StatusCode, payload.Error.Code, payload.Error.Message)
	}

	return payload, nil
}
