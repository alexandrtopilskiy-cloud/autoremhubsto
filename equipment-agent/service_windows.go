package main

import (
 "context"
 "os"
 "os/signal"
 "golang.org/x/sys/windows/svc"
)

const serviceName = "AutoRemHubEquipment"
type equipmentService struct { path string }
func (s equipmentService) Execute(_ []string, requests <-chan svc.ChangeRequest, status chan<- svc.Status) (bool,uint32) {
 status <- svc.Status{State:svc.StartPending}
 ctx,cancel:=context.WithCancel(context.Background())
 defer cancel()
 done:=make(chan error,1)
 go func(){done<-run(ctx,s.path)}()
 current:=svc.Status{State:svc.Running,Accepts:svc.AcceptStop|svc.AcceptShutdown}
 status<-current
 for {
  select {
  case err:=<-done:
   if err!=nil{return true,1};return false,0
  case req,ok:=<-requests:
   if !ok {cancel();<-done;return false,0}
   switch req.Cmd {
   case svc.Interrogate:status<-current
   case svc.Stop,svc.Shutdown:
    status<-svc.Status{State:svc.StopPending,WaitHint:70000}
    cancel()
    <-done
    return false,0
   }
  }
 }
}
func platformRun(path string) error {
 service,err:=svc.IsWindowsService()
 if err!=nil{return err}
 if service{return svc.Run(serviceName,equipmentService{path:path})}
 ctx,cancel:=signal.NotifyContext(context.Background(),os.Interrupt)
 defer cancel()
 return run(ctx,path)
}
