//go:build !windows

package main
import "os"
func readConfig(path string)([]byte,error){return os.ReadFile(path)}
