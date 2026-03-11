package main

import "log"

type sdkLogger struct{}

func (sdkLogger) Debug(v ...interface{})                 {}
func (sdkLogger) Debugf(format string, v ...interface{}) {}
func (sdkLogger) Info(v ...interface{})                  {}
func (sdkLogger) Infof(format string, v ...interface{})  {}
func (sdkLogger) Warn(v ...interface{})                  { log.Print(v...) }
func (sdkLogger) Warnf(format string, v ...interface{})  { log.Printf(format, v...) }
func (sdkLogger) Error(v ...interface{})                 { log.Print(v...) }
func (sdkLogger) Errorf(format string, v ...interface{}) { log.Printf(format, v...) }
func (sdkLogger) Sync() error                            { return nil }
