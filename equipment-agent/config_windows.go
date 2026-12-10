package main

import (
 "encoding/base64"
 "errors"
 "os"
 "unsafe"
 "golang.org/x/sys/windows"
)

func readConfig(path string) ([]byte,error) {
 encoded,err:=os.ReadFile(path)
 if err!=nil{return nil,err}
 data,err:=base64.StdEncoding.DecodeString(string(encoded))
 if err!=nil || len(data)==0 || len(data)>65536{return nil,errors.New("invalid protected configuration")}
 input:=windows.DataBlob{Size:uint32(len(data)),Data:&data[0]}
 var output windows.DataBlob
 if err=windows.CryptUnprotectData(&input,nil,nil,0,nil,1,&output);err!=nil{return nil,err}
 defer windows.LocalFree(windows.Handle(uintptr(unsafe.Pointer(output.Data))))
 if output.Data==nil || output.Size==0 || output.Size>65536{return nil,errors.New("invalid decrypted configuration")}
 return append([]byte(nil),unsafe.Slice(output.Data,int(output.Size))...),nil
}
