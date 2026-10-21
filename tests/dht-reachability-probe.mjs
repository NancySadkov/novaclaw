#!/usr/bin/env node

import { createLibp2p } from "libp2p"
import { kadDHT } from "@libp2p/kad-dht"
import { tcp } from "@libp2p/tcp"
import { noise } from "@chainsafe/libp2p-noise"
import { yamux } from "@chainsafe/libp2p-yamux"
import { identify } from "@libp2p/identify"
import { ping } from "@libp2p/ping"
import { bootstrap } from "@libp2p/bootstrap"
import { CID } from "multiformats/cid"
import { sha256 } from "multiformats/hashes/sha2"
import * as raw from "multiformats/codecs/raw"

const BOOTSTRAP = [
  "/dnsaddr/bootstrap.libp2p.io/p2p/QmNnooDu7bfjPFoTZYxMNLWUQJyrVwtbZg5gBMjTezGAJN",
  "/dnsaddr/bootstrap.libp2p.io/p2p/QmQCU2EcMqAqQPR2i9bChDtGNJchTbq5TbXJJ16u19uLTa",
  "/dnsaddr/bootstrap.libp2p.io/p2p/QmbLHAnMoJPWSCR5Zhtx6BHJX9KiKNN6tpvbUcqanj75Nb",
]

const ROOM = "novaclaw/community/1"
const roomCid = async () => CID.createV1(raw.code, await sha256.digest(new TextEncoder().encode(ROOM)))

const KNOWN = CID.parse("QmPZ9gcCEpqKTo6aq61g2nXGUhM4iCL3ewB6LDXZCtioEB")

const mode = process.argv[2] ?? "control"
const port = Number(process.argv[3] ?? 0)

const node = await createLibp2p({
  addresses: {
    listen: [`/ip4/0.0.0.0/tcp/${port}`, `/ip6/::/tcp/${port === 0 ? 0 : port + 1}`],
    ...(process.env.ANNOUNCE_ADDR ? { announce: [process.env.ANNOUNCE_ADDR] } : {}),
  },
  transports: [tcp()],
  connectionEncrypters: [noise()],
  streamMuxers: [yamux()],
  peerDiscovery: [bootstrap({ list: BOOTSTRAP })],
  services: {
    identify: identify(),
    ping: ping(),
    dht: kadDHT({ clientMode: mode !== "announce" }),
  },
})

console.log(`mode=${mode} peer=${node.peerId.toString()}`)
console.log("addrs:", node.getMultiaddrs().map(String))

await new Promise((resolve) => setTimeout(resolve, 25_000))
console.log("routing table:", node.services.dht.routingTable.size)

const search = async (cid, label) => {
  let found = 0
  const providers = []
  try {
    for await (const event of node.services.dht.findProviders(cid, { signal: AbortSignal.timeout(60_000) })) {
      if (event.name !== "PROVIDER") continue
      found += event.providers.length
      for (const provider of event.providers) providers.push(provider.id.toString())
      if (found >= 5) break
    }
  } catch (error) {
    console.log(`${label} error:`, String(error).slice(0, 140))
  }
  console.log(`${label}: ${found} provider(s)`, providers.slice(0, 5))
  return found
}

if (mode === "control") {
  const n = await search(KNOWN, "control (known public CID)")
  console.log(n > 0 ? "CONTROL PASSES — lookups work here" : "CONTROL FAILS — do not trust any other result")
} else if (mode === "announce") {
  const cid = await roomCid()
  console.log("room CID:", cid.toString())
  let sent = 0
  for await (const event of node.services.dht.provide(cid, node.getMultiaddrs())) {
    if (event.name === "PEER_RESPONSE" && event.messageName === "ADD_PROVIDER") sent += 1
  }
  console.log(`announced — record accepted by ${sent} peer(s).`)
  if (sent === 0) console.log("⚠️ NOBODY STORED IT. A `find` below would say nothing about reachability.")
  console.log("Leave this running, then run `find` elsewhere.")
  await new Promise(() => {})
} else {
  const cid = await roomCid()
  console.log("room CID:", cid.toString())
  const control = await search(KNOWN, "control (known public CID)")
  if (control === 0) console.log("⚠️ CONTROL FAILED — a zero below proves nothing about NovaClaw.")
  await search(cid, "novaclaw room")
}

await node.stop()
