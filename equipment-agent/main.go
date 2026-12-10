package main

import (
 "bytes"
 "context"
 "encoding/json"
 "errors"
 "fmt"
 "io"
 "log"
 "net/http"
 "net/url"
 "os"
 "os/signal"
 "path/filepath"
 "strings"
 "time"

 "autoremhubsto/equipment-agent/technovector"
)

type config struct {
 Server string
 AgentToken string
 StandHost string
 StandPort int
 StandToken string
}
type command struct {
 ID string
 Kind string
 ExternalID string
 LeaseToken string
 Payload json.RawMessage
}
type completion struct {
 ID string `json:"id"`
 LeaseToken string `json:"leaseToken"`
 Outcome string `json:"outcome"`
 ErrorCode string `json:"errorCode,omitempty"`
 PDF []byte `json:"pdfBase64,omitempty"`
}
type journal struct {
 Command command
 Result *completion
}
type agent struct {
 cfg config
 stand *technovector.Client
 http *http.Client
 path string
}
func (a *agent) post(ctx context.Context,path string,body any,out any) (int,error) {
 data,err:=json.Marshal(body);if err!=nil{return 0,err}
 req,err:=http.NewRequestWithContext(ctx,"POST",a.cfg.Server+path,bytes.NewReader(data));if err!=nil{return 0,err}
 req.Header.Set("Authorization","Bearer "+a.cfg.AgentToken)
 req.Header.Set("Content-Type","application/json")
 resp,err:=a.http.Do(req);if err!=nil{return 0,err}
 defer resp.Body.Close()
 if resp.StatusCode!=200{return resp.StatusCode,fmt.Errorf("server HTTP %d",resp.StatusCode)}
 if out!=nil {err=json.NewDecoder(io.LimitReader(resp.Body,8<<20)).Decode(out)}
 return resp.StatusCode,err
}
func (a *agent) save(j journal) error {
 data,err:=json.Marshal(j);if err!=nil{return err}
 f,err:=os.CreateTemp(filepath.Dir(a.path),"journal-*");if err!=nil{return err}
 defer os.Remove(f.Name())
 if _,err=f.Write(data);err!=nil{f.Close();return err}
 if err=f.Sync();err!=nil{f.Close();return err}
 if err=f.Close();err!=nil{return err}
 return os.Rename(f.Name(),a.path)
}
func execute(ctx context.Context,c *technovector.Client,cmd command) completion {
 r:=completion{ID:cmd.ID,LeaseToken:cmd.LeaseToken,Outcome:"SUCCESS"}
 var err error
 mutation:=false
 switch cmd.Kind {
 case "TEST":err=c.Test(ctx)
 case "ADD","UPDATE":
  mutation=true
  var order technovector.Order
  if json.Unmarshal(cmd.Payload,&order)!=nil || len(cmd.Payload)==0 || string(cmd.Payload)=="null" {r.Outcome="FAILED";r.ErrorCode="INVALID_RESPONSE";return r}
  order.ID=cmd.ExternalID
  if cmd.Kind=="ADD"{err=c.Add(ctx,order)}else{err=c.Update(ctx,order)}
 case "REMOVE":mutation=true;err=c.Remove(ctx,cmd.ExternalID)
 case "REPORT":r.PDF,err=c.Report(ctx,cmd.ExternalID)
 default:r.Outcome="FAILED";r.ErrorCode="INVALID_RESPONSE";return r
 }
 if err!=nil {
  r.PDF=nil;r.Outcome="FAILED"
  switch {
  case errors.Is(err,technovector.ErrUnauthorized):r.ErrorCode="UNAUTHORIZED"
  case errors.Is(err,technovector.ErrRejected):r.ErrorCode="REJECTED"
  case errors.Is(err,technovector.ErrReportUnavailable):r.Outcome="NOT_READY"
  default:r.ErrorCode="TRANSPORT";if mutation{r.Outcome="UNCERTAIN"}
  }
 }
 return r
}
func (a *agent) step(ctx context.Context) error {
 var j journal
 data,err:=os.ReadFile(a.path)
 if err==nil {
  if json.Unmarshal(data,&j)!=nil || j.Command.ID=="" {return errors.New("invalid journal; manual recovery required")}
  if j.Result==nil {
   // A crash may have happened after a mutation reached the stand.
   switch j.Command.Kind {
   case "ADD","UPDATE","REMOVE":j.Result=&completion{ID:j.Command.ID,LeaseToken:j.Command.LeaseToken,Outcome:"UNCERTAIN",ErrorCode:"TRANSPORT"}
   default:r:=execute(ctx,a.stand,j.Command);j.Result=&r
   }
   if err=a.save(j);err!=nil{return err}
  }
 }else if os.IsNotExist(err){
  var reply struct{Command *command}
  if _,err=a.post(ctx,"/api/equipment/agent/poll",struct{}{},&reply);err!=nil{return err}
  if reply.Command==nil{return nil}
  j.Command=*reply.Command
  if err=a.save(j);err!=nil{return err}
  r:=execute(ctx,a.stand,j.Command);j.Result=&r
  if err=a.save(j);err!=nil{return err}
 }else{return err}
 if _,err=a.post(ctx,"/api/equipment/agent/complete",j.Result,nil);err!=nil{return err}
 return os.Remove(a.path)
}
func run(ctx context.Context,configPath string) error {
 data,err:=os.ReadFile(configPath);if err!=nil{return errors.New("cannot read configuration")}
 var cfg config
 if json.Unmarshal(data,&cfg)!=nil{return errors.New("invalid configuration")}
 u,err:=url.Parse(cfg.Server)
 if err!=nil || u.Scheme!="https" || u.Host=="" || u.User!=nil || u.RawQuery!="" || u.Fragment!="" || (u.Path!="" && u.Path!="/") || cfg.AgentToken=="" {return errors.New("invalid HTTPS server configuration")}
 cfg.Server=strings.TrimRight(cfg.Server,"/")
 stand,err:=technovector.New(cfg.StandHost,cfg.StandPort,cfg.StandToken);if err!=nil{return err}
 a:=agent{cfg:cfg,stand:stand,path:filepath.Join(filepath.Dir(configPath),"pending-command.json"),http:&http.Client{Timeout:60*time.Second,CheckRedirect:func(*http.Request,[]*http.Request)error{return http.ErrUseLastResponse}}}
 for ctx.Err()==nil {
  if err=a.step(ctx);err!=nil{log.Print("equipment operation pending; retrying (check connectivity or journal)")}
  select{case <-ctx.Done():return nil;case <-time.After(5*time.Second):}
 }
 return nil
}
func main(){
 if len(os.Args)!=2{log.Fatal("usage: equipment-agent <config.json>")}
 ctx,cancel:=signal.NotifyContext(context.Background(),os.Interrupt);defer cancel()
 if err:=run(ctx,os.Args[1]);err!=nil{log.Fatal(err)}
}
