package technovector

import (
 "context"
 "encoding/base64"
 "encoding/json"
 "errors"
 "io"
 "net/http"
 "net/http/httptest"
 "testing"
)

const id = "8883226f-433a-4a7c-8d6d-6a504b780049"

func TestProtocol(t *testing.T) {
 pdf := []byte("%PDF-1.4\nexample")
 server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
  if r.Method!="POST" || r.Header.Get("Authorization")!="test-token" {t.Error("invalid request headers");w.WriteHeader(401);return}
  body,_:=io.ReadAll(r.Body)
  switch r.URL.Path {
  case "/Test":io.WriteString(w,"OK")
  case "/GetOrdersList":io.WriteString(w,"[]")
  case "/AddOrder","/UpdateOrder":
   var o Order
   if json.Unmarshal(body,&o)!=nil || o.ID!=id || o.ClientName!="Тест" {t.Error("invalid order")}
   io.WriteString(w,id)
  case "/RemoveOrder":
   if string(body)!=id || r.Header.Get("Content-Type")!="application/json" {t.Error("invalid remove body")}
   io.WriteString(w,id)
  case "/GetReport":
   if string(body)!=id {t.Error("invalid report body")}
   io.WriteString(w,base64.StdEncoding.EncodeToString(pdf))
  default:w.WriteHeader(404)
  }
 }))
 defer server.Close()
 c,err:=New("192.168.1.53",4444,"test-token")
 if err!=nil{t.Fatal(err)}
 c.base=server.URL
 ctx:=context.Background()
 if err=c.Test(ctx);err!=nil{t.Fatal(err)}
 if orders,err:=c.List(ctx);err!=nil || len(orders)!=0{t.Fatalf("list: %v",err)}
 o:=Order{ID:id,ClientName:"Тест"}
 for _,call:=range []func()error{func()error{return c.Add(ctx,o)},func()error{return c.Update(ctx,o)},func()error{return c.Remove(ctx,id)}}{
  if err:=call();err!=nil{t.Fatal(err)}
 }
 got,err:=c.Report(ctx,id)
 if err!=nil || string(got)!=string(pdf){t.Fatalf("report: %v",err)}
}

func TestFailures(t *testing.T) {
 for _,status:=range []int{401,406,302,500,200}{
  t.Run(http.StatusText(status),func(t *testing.T){
   s:=httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){w.WriteHeader(status);io.WriteString(w,"invalid")}))
   defer s.Close()
   c,_:=New("192.168.1.53",4444,"token")
   c.base=s.URL
   _,err:=c.Report(context.Background(),id)
   if err==nil{t.Fatal("expected error")}
   if status==401 && !errors.Is(err,ErrUnauthorized){t.Fatal(err)}
   if status==406 && !errors.Is(err,ErrReportUnavailable){t.Fatal(err)}
  })
 }
 if _,err:=New("8.8.8.8",4444,"token");err==nil{t.Fatal("public IP accepted")}
 c,_:=New("192.168.1.53",4444,"token")
 if err:=c.Remove(context.Background(),"invalid");err==nil{t.Fatal("invalid UUID accepted")}
}
