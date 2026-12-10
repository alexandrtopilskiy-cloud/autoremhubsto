package technovector

import (
 "bytes"
 "context"
 "encoding/base64"
 "encoding/json"
 "errors"
 "fmt"
 "io"
 "net"
 "net/http"
 "net/url"
 "regexp"
 "strings"
 "time"
)

var ErrUnauthorized = errors.New("technovector: unauthorized")
var ErrRejected = errors.New("technovector: request rejected (406)")
var ErrReportUnavailable = errors.New("technovector: report unavailable or rejected (406)")
var uuidPattern = regexp.MustCompile("(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")

// Order is the wire format. A stable ID must be assigned by the caller before submission.
type Order struct {
 ID string
 IntegrationSource int
 ClientName string
 VIN string
 LicensePlate string
 Milleage *int
 Address string
 PhoneNumber string
 Email string
 Note string
 CarType string
 CarMark string
 CarModel string
 CarModification string
 CarGeneration string
 CarEquipment string
 CarSerie string
 CarYear *int
 ReportCallbackURL string
 ModelID *string
}

type Client struct {
 base string
 token string
 http *http.Client
}

// New accepts a literal private IPv4 address, not a URL or hostname.
// Requests never use a proxy or follow redirects.
func New(host string, port int, token string) (*Client, error) {
 ip := net.ParseIP(host)
 if ip == nil || ip.To4() == nil || !ip.IsPrivate() || port < 1 || port > 65535 || strings.TrimSpace(token) == "" || strings.ContainsAny(token, "\r\n") {
  return nil, errors.New("technovector: invalid local endpoint or token")
 }
 transport := &http.Transport{DialContext: (&net.Dialer{Timeout: 5*time.Second}).DialContext, ResponseHeaderTimeout: 25*time.Second}
 return &Client{base: (&url.URL{Scheme:"http", Host:net.JoinHostPort(host,fmt.Sprint(port))}).String(), token:token, http:&http.Client{Transport:transport, Timeout:30*time.Second, CheckRedirect:func(*http.Request,[]*http.Request)error{return http.ErrUseLastResponse}}},nil
}

func (c *Client) request(ctx context.Context, path, contentType string, body []byte, limit int64) ([]byte,error) {
 req,err:=http.NewRequestWithContext(ctx,http.MethodPost,c.base+path,bytes.NewReader(body))
 if err!=nil{return nil,err}
 req.Header.Set("Authorization",c.token)
 req.Header.Set("Accept","application/json")
 if contentType!=""{req.Header.Set("Content-Type",contentType)}
 resp,err:=c.http.Do(req)
 if err!=nil{return nil,fmt.Errorf("technovector %s: transport failure: %w",path,err)}
 defer resp.Body.Close()
 switch resp.StatusCode {
 case 401:return nil,ErrUnauthorized
 case 406:return nil,ErrRejected
 case 200:
 default:return nil,fmt.Errorf("technovector %s: HTTP %d",path,resp.StatusCode)
 }
 data,err:=io.ReadAll(io.LimitReader(resp.Body,limit+1))
 if err!=nil{return nil,err}
 if int64(len(data))>limit{return nil,errors.New("technovector: response too large")}
 return data,nil
}

func (c *Client) Test(ctx context.Context) error {
 data,err:=c.request(ctx,"/Test","",nil,1024)
 if err!=nil{return err}
 if strings.TrimSpace(string(data))!="OK"{return errors.New("technovector: unexpected test response")}
 return nil
}

func (c *Client) List(ctx context.Context) ([]Order,error) {
 data,err:=c.request(ctx,"/GetOrdersList","",nil,8<<20)
 if err!=nil{return nil,err}
 var orders []Order
 if err=json.Unmarshal(data,&orders);err!=nil{return nil,errors.New("technovector: invalid order list")}
 if orders==nil{return nil,errors.New("technovector: expected order array")}
 return orders,nil
}

func (c *Client) mutate(ctx context.Context,path,id,contentType string,body []byte) error {
 if !uuidPattern.MatchString(id){return errors.New("technovector: invalid order UUID")}
 data,err:=c.request(ctx,path,contentType,body,1024)
 if err!=nil{return err}
 if !strings.EqualFold(strings.TrimSpace(string(data)),id){return errors.New("technovector: unexpected order UUID in response")}
 return nil
}

func (c *Client) upsert(ctx context.Context,path string,order Order) error {
 data,err:=json.Marshal(order)
 if err!=nil{return err}
 return c.mutate(ctx,path,order.ID,"application/json",data)
}
func (c *Client) Add(ctx context.Context,order Order) error{return c.upsert(ctx,"/AddOrder",order)}
func (c *Client) Update(ctx context.Context,order Order) error{return c.upsert(ctx,"/UpdateOrder",order)}
func (c *Client) Remove(ctx context.Context,id string) error {
 // Content-Type matches the successful captured Delphi request; body is a bare UUID.
 return c.mutate(ctx,"/RemoveOrder",id,"application/json",[]byte(id))
}
func (c *Client) Report(ctx context.Context,id string) ([]byte,error) {
 if !uuidPattern.MatchString(id){return nil,errors.New("technovector: invalid order UUID")}
 data,err:=c.request(ctx,"/GetReport","text/plain",[]byte(id),32<<20)
 if errors.Is(err,ErrRejected){return nil,ErrReportUnavailable}
 if err!=nil{return nil,err}
 pdf,err:=base64.StdEncoding.DecodeString(strings.TrimSpace(string(data)))
 if err!=nil || !bytes.HasPrefix(pdf,[]byte("%PDF-")){return nil,errors.New("technovector: invalid base64 PDF")}
 return pdf,nil
}
