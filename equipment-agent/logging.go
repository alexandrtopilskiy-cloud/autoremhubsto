package main

import (
 "fmt"
 "os"
 "path/filepath"
 "sync"
)

const logLimit int64 = 5 * 1024 * 1024
const logBackups = 5

type agentLog struct {
 mu sync.Mutex
 path string
 file *os.File
 size int64
}
func openAgentLog(dir string) (*agentLog,error) {
 dir=filepath.Join(dir,"logs")
 if err:=os.MkdirAll(dir,0700);err!=nil{return nil,err}
 l:=&agentLog{path:filepath.Join(dir,"agent.log")}
 if err:=l.open();err!=nil{return nil,err}
 return l,nil
}
func (l *agentLog) open() error {
 f,err:=os.OpenFile(l.path,os.O_CREATE|os.O_APPEND|os.O_WRONLY,0600)
 if err!=nil{return err}
 info,err:=f.Stat();if err!=nil{f.Close();return err}
 l.file=f;l.size=info.Size();return nil
}
func (l *agentLog) rotate() error {
 if err:=l.file.Close();err!=nil{return err}
 l.file=nil
 for i:=logBackups;i>=1;i-- {
  dst:=fmt.Sprintf("%s.%d",l.path,i)
  src:=l.path
  if i>1{src=fmt.Sprintf("%s.%d",l.path,i-1)}
  if err:=os.Remove(dst);err!=nil&&!os.IsNotExist(err){return err}
  if err:=os.Rename(src,dst);err!=nil&&!os.IsNotExist(err){return err}
 }
 return l.open()
}
func (l *agentLog) Write(p []byte)(int,error){
 l.mu.Lock();defer l.mu.Unlock()
 if l.file==nil {if err:=l.open();err!=nil{return 0,err}}
 if l.size+int64(len(p))>logLimit {
  if err:=l.rotate();err!=nil{return 0,err}
 }
 n,err:=l.file.Write(p);l.size+=int64(n);return n,err
}
func (l *agentLog) Close()error{
 l.mu.Lock();defer l.mu.Unlock()
 if l.file==nil{return nil}
 err:=l.file.Close();l.file=nil;return err
}
