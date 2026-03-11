package main

import (
	"fmt"
	"os"
	"strconv"
	"time"
)

type Config struct {
	QQBotAppID       string
	QQBotAppSecret   string
	QQBotSandbox     bool
	BridgeURL        string
	BridgeToken      string
	BridgeTimeout    time.Duration
	ReplyPrefix      string
	MaxReplyRunes    int
}

func LoadConfig() (Config, error) {
	timeoutSeconds, err := strconv.Atoi(getEnv("BRIDGE_TIMEOUT_SECONDS", "300"))
	if err != nil {
		return Config{}, fmt.Errorf("invalid BRIDGE_TIMEOUT_SECONDS: %w", err)
	}

	maxReplyRunes, err := strconv.Atoi(getEnv("MAX_REPLY_RUNES", "4000"))
	if err != nil {
		return Config{}, fmt.Errorf("invalid MAX_REPLY_RUNES: %w", err)
	}

	cfg := Config{
		QQBotAppID:     os.Getenv("QQBOT_APP_ID"),
		QQBotAppSecret: os.Getenv("QQBOT_APP_SECRET"),
		QQBotSandbox:   getEnv("QQBOT_SANDBOX", "false") == "true",
		BridgeURL:      fmt.Sprintf("http://%s:%s", getEnv("CODEX_BRIDGE_HOST", "127.0.0.1"), getEnv("CODEX_BRIDGE_PORT", "3457")),
		BridgeToken:    os.Getenv("CODEX_BRIDGE_TOKEN"),
		BridgeTimeout:  time.Duration(timeoutSeconds) * time.Second,
		ReplyPrefix:    os.Getenv("REPLY_PREFIX"),
		MaxReplyRunes:  maxReplyRunes,
	}

	if cfg.QQBotAppID == "" {
		return Config{}, fmt.Errorf("QQBOT_APP_ID is required")
	}
	if cfg.QQBotAppSecret == "" {
		return Config{}, fmt.Errorf("QQBOT_APP_SECRET is required")
	}
	if cfg.BridgeToken == "" {
		return Config{}, fmt.Errorf("CODEX_BRIDGE_TOKEN is required")
	}

	return cfg, nil
}

func getEnv(key string, fallback string) string {
	value := os.Getenv(key)
	if value == "" {
		return fallback
	}
	return value
}
