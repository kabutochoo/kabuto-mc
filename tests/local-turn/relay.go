package main

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/pion/turn/v4"
)

func main() {
	const loop = "127.0.0.1"
	const realm = "local.test"
	const user = "mc"
	secret := make([]byte, 32)
	if _, err := rand.Read(secret); err != nil {
		panic(err)
	}
	pass := base64.RawURLEncoding.EncodeToString(secret)
	socket, err := net.ListenPacket("udp4", loop+":0")
	if err != nil {
		panic(err)
	}
	defer socket.Close()
	clientOK := func(addr net.Addr) bool {
		src, ok := addr.(*net.UDPAddr)
		return ok && src.IP.Equal(net.ParseIP(loop))
	}
	server, err := turn.NewServer(turn.ServerConfig{
		Realm: realm,
		AuthHandler: func(name, challenge string, addr net.Addr) ([]byte, bool) {
			if name != user || challenge != realm || !clientOK(addr) {
				return nil, false
			}
			return turn.GenerateAuthKey(user, realm, pass), true
		},
		PacketConnConfigs: []turn.PacketConnConfig{{
			PacketConn:            socket,
			RelayAddressGenerator: &turn.RelayAddressGeneratorStatic{RelayAddress: net.ParseIP(loop), Address: loop},
			PermissionHandler: func(addr net.Addr, peer net.IP) bool {
				return clientOK(addr) && peer.Equal(net.ParseIP(loop))
			},
		}},
	})
	if err != nil {
		panic(err)
	}
	defer server.Close()
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, os.Interrupt, syscall.SIGTERM)
	if err := json.NewEncoder(os.Stdout).Encode(map[string]any{
		"iceServers": []map[string]string{{
			"urls":     fmt.Sprintf("turn:%s?transport=udp", socket.LocalAddr()),
			"username": user, "credential": pass,
		}},
	}); err != nil {
		panic(err)
	}
	select {
	case <-sig:
	case <-time.After(4 * time.Minute):
	}
}
