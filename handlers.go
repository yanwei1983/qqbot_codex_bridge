package main

import (
	"github.com/tencent-connect/botgo/dto"
	"github.com/tencent-connect/botgo/event"
)

func C2CMessageEventHandler(processor *Processor) event.C2CMessageEventHandler {
	return func(event *dto.WSPayload, data *dto.WSC2CMessageData) error {
		return processor.HandleC2CMessage(data)
	}
}
