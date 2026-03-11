package main

import (
	"context"
	"log"
	"time"

	"github.com/tencent-connect/botgo"
	"github.com/tencent-connect/botgo/event"
	"github.com/tencent-connect/botgo/openapi"
	"github.com/tencent-connect/botgo/token"
)

func main() {
	cfg, err := LoadConfig()
	if err != nil {
		log.Fatalf("load config: %v", err)
	}

	botgo.SetLogger(sdkLogger{})

	bridgeClient := NewBridgeClient(cfg)
	processor := NewProcessor(cfg, bridgeClient)

	creds := &token.QQBotCredentials{
		AppID:     cfg.QQBotAppID,
		AppSecret: cfg.QQBotAppSecret,
	}

	tokenSource := token.NewQQBotTokenSource(creds)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	if err := token.StartRefreshAccessToken(ctx, tokenSource); err != nil {
		log.Fatalf("start access token refresh: %v", err)
	}

	var api openapi.OpenAPI
	if cfg.QQBotSandbox {
		api = botgo.NewSandboxOpenAPI(cfg.QQBotAppID, tokenSource)
	} else {
		api = botgo.NewOpenAPI(cfg.QQBotAppID, tokenSource)
	}
	api = api.WithTimeout(5 * time.Second).SetDebug(false)
	processor.SetAPI(api)

	intent := event.RegisterHandlers(C2CMessageEventHandler(processor))
	log.Printf("registered qqbot handlers with intent=%d", intent)

	wsInfo, err := api.WS(ctx, nil, "")
	if err != nil {
		log.Fatalf("get websocket gateway: %v", err)
	}

	log.Printf("qqbot websocket gateway acquired, shards=%d", wsInfo.Shards)
	sessionManager := botgo.NewSessionManager()
	if err := sessionManager.Start(wsInfo, tokenSource, &intent); err != nil {
		log.Fatalf("start websocket session manager: %v", err)
	}
}
