//go:build !windows

package main
import ("context"; "os"; "os/signal")
func platformRun(path string) error {
 ctx,cancel:=signal.NotifyContext(context.Background(),os.Interrupt)
 defer cancel()
 return run(ctx,path)
}
