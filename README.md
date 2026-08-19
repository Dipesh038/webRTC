# WebRTC P2P

Two people, one room, a direct browser-to-browser connection. Video, audio,
screen sharing (with audio) and text chat travel straight between the two
browsers over WebRTC. A small Node server introduces the peers to each other
and then gets out of the way.

```
┌──────────────────┐                                    ┌──────────────────┐
│                  │        SDP offer / answer          │                  │
│   User A         │◄──────────────────────────────────►│   User B         │
│   Browser        │        ICE candidates              │   Browser        │
│                  │   (via the signaling server)       │                  │
└────────┬─────────┘                                    └─────────┬────────┘
         │                                                        │
         │              ┌───────────────────────┐                 │
         └─────────────►│  Signaling server     │◄────────────────┘
                        │  Node + Express + ws  │
                        │                       │
                        │  • room membership    │
                        │  • relays SDP + ICE   │
                        │  • never sees media   │
                        └───────────────────────┘

         ╔════════════════════════════════════════════════════════╗
         ║  After negotiation, everything that matters goes here: ║
         ║                                                        ║
  User A ║ ◄─ audio + screen audio ─ video/screen ─ chat (SCTP) ─► ║ User B
         ║        direct peer-to-peer, DTLS-encrypted             ║
         ╚════════════════════════════════════════════════════════╝
```

The signaling server carries a few kilobytes per call. Media never touches it.
That is the entire point of the architecture, and it is what lets one small
instance support a large number of simultaneous calls.

---

## Contents

- [Quick start](#quick-start)
- [How it works](#how-it-works)
  - [The vocabulary: SDP, ICE, STUN, TURN](#the-vocabulary-sdp-ice-stun-turn)
  - [The connection flow, step by step](#the-connection-flow-step-by-step)
  - [Perfect negotiation](#perfect-negotiation-and-why-there-is-a-polite-peer)
  - [Media streams](#media-streams)
  - [Screen sharing](#screen-sharing)
  - [Full screen](#full-screen)
  - [The DataChannel](#the-datachannel)
  - [Room architecture](#room-architecture)
- [Project structure](#project-structure)
- [Environment variables](#environment-variables)
- [Setting up TURN](#setting-up-turn)
- [Production deployment](#production-deployment)
- [Security model](#security-model)
- [Browser requirements](#browser-requirements)
- [Testing](#testing)
- [Known limitations](#known-limitations)

---

## Quick start

Requires Node 18.17 or newer.

```bash
git clone <your-repo-url> webrtc-p2p
cd webrtc-p2p

npm install
cp .env.example .env      # sensible defaults; no edits needed for local dev

npm run dev
```

Then open **http://localhost:5173** in two separate tabs or browsers.

1. Tab one: click **Create Room**.
2. Copy the invite link.
3. Tab two: paste the link.

The two tabs connect directly to one another. Turn on a camera or microphone
with the controls at the bottom, hit **Share** to present a screen, window or
tab, open **Chat** for peer-to-peer text, and open **Details** to watch the
connection states and see whether the path is direct or relayed.

Keyboard shortcuts while in a call: <kbd>M</kbd> microphone, <kbd>V</kbd>
video, <kbd>S</kbd> screen share, <kbd>C</kbd> chat.

`npm run dev` starts both processes:

| Process          | Port | What it is                                     |
| ---------------- | ---- | ---------------------------------------------- |
| Vite dev server  | 5173 | The React app, with hot reload                 |
| Signaling server | 8080 | Express + WebSocket, plus `/api/ice-config`    |

Vite proxies `/api` and `/ws` through to port 8080, so the browser sees a
single origin in development exactly as it will in production. Nothing needs
configuring for the two to find each other.

### Other commands

```bash
npm run dev            # both servers, hot reload
npm run build          # typecheck + build both workspaces
npm start              # run the production build on one port (serves the client too)
npm run typecheck      # TypeScript across client, server and shared protocol
npm run dev:server     # signaling server only
npm run dev:client     # front end only
```

### Testing on a phone or second machine

WebRTC works fine across a LAN, but browsers only grant camera and microphone
access on a **secure context** — HTTPS, or `localhost`. Opening
`http://192.168.1.x:5173` on your phone will load the app and connect the data
channel, but `getUserMedia` will be unavailable and the app will tell you so.

To test media on a real device, put an HTTPS tunnel in front of it:

```bash
npx localtunnel --port 8080     # or ngrok http 8080, or cloudflared
```

Then set `CLIENT_URL` in `.env` to the public HTTPS origin, build the client,
and run `npm start` so both the app and signaling are served from that one
origin.

---

## How it works

### The vocabulary: SDP, ICE, STUN, TURN

These four acronyms cover almost everything WebRTC does before your voice
reaches the other person.

**SDP (Session Description Protocol)** is a plain-text description of what a
peer wants to send and receive: which codecs it supports, how many audio and
video streams, the encryption fingerprints, and so on. It is not a protocol
that transfers anything — it is a *document*. Peers exchange two of them: an
**offer** ("here is what I can do") and an **answer** ("here is what I'll do
of that"). Both sides then know the shape of the session.

**ICE (Interactive Connectivity Establishment)** is how the two browsers find
a network path to each other. Most computers are behind NAT and have no
publicly reachable address, so ICE gathers every plausible address — called a
**candidate** — and tries them in pairs until something works:

| Candidate type    | Where it came from                          | Direct? |
| ----------------- | ------------------------------------------- | ------- |
| `host`            | A local network interface                   | Yes — same LAN |
| `srflx`           | Server-reflexive, discovered via STUN       | Yes — across NAT |
| `prflx`           | Peer-reflexive, learned during checks       | Yes     |
| `relay`           | Allocated on a TURN server                  | **No** — relayed |

**STUN (Session Traversal Utilities for NAT)** answers one question: "what does
my address look like from the public internet?" A browser sends a small packet
to a STUN server, which replies with the source address it saw. That address —
your NAT's external mapping — is the `srflx` candidate. Once both peers know
their own external mappings and have exchanged them, they can usually punch
through and talk directly. STUN servers are cheap and stateless because they
never carry a single byte of your call.

**TURN (Traversal Using Relays around NAT)** is the fallback when direct
connection is impossible — symmetric NAT, restrictive corporate firewalls, some
mobile carriers. The TURN server allocates an address on the peer's behalf and
**forwards every packet** between the two. This works essentially always,
because it is a plain client-server connection from each browser's point of
view.

> **TURN means the connection is no longer peer-to-peer.** Media stops flowing
> browser-to-browser and starts flowing browser → relay → browser. Latency goes
> up, and you pay for the bandwidth. It stays encrypted end to end (the relay
> cannot read it — see [Security model](#security-model)), but the traffic does
> pass through a third machine.
>
> This app is honest about that. When the selected candidate pair involves a
> relay, the UI says so with a banner, and the Details panel reports
> `Relayed via TURN (not direct P2P)` rather than pretending it is direct.

In practice roughly 80–90% of connections succeed with STUN alone. The rest
need TURN. Without a TURN server those users simply cannot connect — which is
why this project is built to accept one through configuration from day one,
even though it ships STUN-only by default.

### The connection flow, step by step

```
   User A (impolite)              Signaling server            User B (polite)
        │                                │                          │
        │──── create-room ──────────────►│                          │
        │◄─── room-created {id} ─────────│                          │
        │                                │◄──── join-room {id} ─────│
        │◄─── peer-joined ───────────────│───── room-joined ───────►│
        │                                │                          │
   ┌────┴─────┐                          │                    ┌─────┴────┐
   │ new RTC  │                          │                    │ new RTC  │
   │ PeerConn │                          │                    │ PeerConn │
   │ + data   │                          │                    │          │
   │   channel│                          │                    │          │
   │ + a/v    │                          │                    │          │
   │   transc.│                          │                    │          │
   └────┬─────┘                          │                    └─────┬────┘
        │                                │                          │
   createOffer (implicit)                │                          │
   setLocalDescription()                 │                          │
        │──── offer {sdp} ──────────────►│──── offer {sdp} ────────►│
        │                                │                setRemoteDescription()
        │                                │                open send directions
        │                                │                createAnswer (implicit)
        │                                │                setLocalDescription()
        │◄─── answer {sdp} ──────────────│◄─── answer {sdp} ────────│
   setRemoteDescription()                │                          │
        │                                │                          │
        │◄══ ice-candidate ═════════════►│◄══ ice-candidate ═══════►│
        │        (many, in both directions, order not guaranteed)   │
        │                                │                          │
        │                        ICE connectivity checks            │
        │◄──────────────── DTLS handshake ─────────────────────────►│
        │                                │                          │
        │◄═══════ SRTP media + SCTP data channel ══════════════════►│
        │              direct, server no longer involved            │
```

The client code that implements this lives in
[`client/src/services/webrtc.ts`](client/src/services/webrtc.ts). Two details
in it are worth calling out.

**ICE candidates are buffered.** A peer starts gathering candidates the moment
it calls `setLocalDescription()`, and those candidates can easily arrive at the
other end *before* the SDP they belong to — `addIceCandidate()` would throw.
So incoming candidates are queued until a remote description exists, then
flushed. Arrival order does not matter.

**Setup requires exactly one negotiation.** See below.

### Perfect negotiation, and why there is a "polite" peer

Either side of a WebRTC connection may need to renegotiate at any moment. If
both do it simultaneously you get **glare**: two offers crossing on the wire,
with each peer in a signaling state that cannot accept the other's offer.

Rather than trying to prevent that with turn-taking, this app implements the
WebRTC specification's recommended **perfect negotiation** pattern. The
signaling server — the one authority that knows a room's membership — assigns
each peer a role:

- the **impolite** peer ignores a colliding offer and presses on;
- the **polite** peer rolls its own offer back and accepts the other.

Exactly one offer survives every collision, with no deadlock and no retry loop.
Roles are always complementary, including when someone leaves and a new person
joins (`RoomManager.join` derives the newcomer's role from the incumbent's
rather than from join order).

**Pre-negotiated transceivers.** The impolite peer creates an audio and a video
transceiver in `sendrecv` up front, before anyone has touched a camera, and the
polite peer opens its own send directions before answering. Turning media on
later is then just `sender.replaceTrack()`, which by specification requires no
renegotiation at all.

The alternative — `addTrack()` on demand — forces a full offer/answer round trip
every time somebody toggles their camera, which is slower and a reliable source
of glare. Here a call needs **one** negotiation for its entire lifetime, and
that is verified by the test suite: toggling camera and microphone on both
peers leaves the `negotiationneeded` count unchanged.

### Media streams

Audio and video are requested **separately and on demand**, via
[`client/src/services/media.ts`](client/src/services/media.ts). A combined
`{ audio: true, video: true }` request fails as a unit, so a user with a broken
webcam would lose their microphone too, and a single denial gives no clue which
device caused it. Per-device requests make both the failure and the advice
specific.

Turning a device off **stops the track** rather than merely disabling it. That
releases the hardware and turns the camera indicator light off — the behaviour
users expect when a UI says the camera is off. Re-enabling does not prompt
again once permission has been granted.

Permission failures are mapped to advice rather than exception names:

| DOMException                    | What the user is told                                      |
| ------------------------------- | ---------------------------------------------------------- |
| `NotAllowedError`               | Access blocked — allow it in site permissions, then retry   |
| `NotFoundError`                 | No such device; the rest of the call still works            |
| `NotReadableError`              | The device is in use by another application                 |
| `NotSupportedError` / insecure  | Camera/mic need an HTTPS page or localhost                  |

### Screen sharing

`getDisplayMedia()` produces a video track, and that track goes onto the **same
pre-negotiated video sender the camera uses**, via `replaceTrack()`. The
consequence is the interesting part: starting, stopping, and switching between
camera and screen all happen with **no renegotiation at all** — no offer, no
answer, no round trip. The peer just starts seeing different pixels. The test
suite asserts this directly by watching the `negotiationneeded` count stay flat
across a full camera → screen → camera cycle.

That is also why camera and screen are mutually exclusive: one sender, one
track. Starting a share releases the camera; stopping it puts the camera back
if it was on beforehand, so you end up where you left off.

Three details that matter in practice:

- **The browser's own "Stop sharing" bar bypasses the app entirely.** Most
  people stop sharing with it rather than with the in-page button, so the
  track's `ended` event is treated as the authoritative signal — without it the
  UI would keep claiming to share a track that is already dead.
- **Dismissing the picker is not an error.** It rejects with `NotAllowedError`,
  the same code as a genuine permission denial, but showing "access blocked"
  because someone changed their mind would be actively misleading. Cancellation
  is a distinct type (`ScreenShareCancelled`) and is silently ignored.
- **`contentHint = 'detail'`** biases the encoder toward sharper text over a
  higher frame rate, which is what makes shared code and documents legible at a
  low bitrate.

On the receiving side the tile switches to `object-fit: contain` and is never
mirrored — cropping a shared document to fill a 16:9 tile would cut off exactly
the edges the content lives in. The peer learns it is a screen rather than a
camera from the `media-state` message on the data channel.

#### Screen audio

If the user ticks "Share audio" in the picker, that audio travels too — on its
own dedicated transceiver.

There are **two** pre-negotiated audio transceivers for exactly this reason.
The microphone and the audio coming off a shared tab are different things: you
must be able to mute your voice without silencing the video you are presenting,
and the reverse. Mixing them into one track would make that impossible, and
adding a transceiver on demand would force a renegotiation. Negotiating both up
front costs one extra `m=audio` section in the SDP and buys independent,
instant, renegotiation-free control over each.

Muting shared audio sets `track.enabled = false` rather than dropping the
track: silence is immediate, unmuting is immediate, and the capture stays alive
throughout. The peer is told over the data channel so its tile shows the
speaker badge accordingly.

Screen audio is deliberately **excluded from your own local preview** — playing
your captured system audio back through your own speakers is a feedback loop.
It is still sent to the peer.

The control only appears when the browser actually returned an audio track,
which is the minority case: see the platform note under Known limitations.

### Full screen

Each video tile has a full-screen control, and it is built for phones as much
as desktops. iOS Safari on iPhone does not implement the Fullscreen API for
arbitrary elements — `document.fullscreenEnabled` is false and
`requestFullscreen` is simply missing — so a naive implementation does nothing
at all on the device where full screen matters most.

[`useFullscreen.ts`](client/src/hooks/useFullscreen.ts) therefore tries three
routes in order: `requestFullscreen()` on the tile (keeps our overlays),
`webkitRequestFullscreen()` for older Safari and some Android browsers, and
finally `video.webkitEnterFullscreen()`, which is the iPhone path and hands the
stream to the native iOS player.

The button state follows the browser's own `fullscreenchange` and
`webkitbeginfullscreen`/`webkitendfullscreen` events rather than assuming our
call succeeded, so pressing Escape or dismissing the native player leaves the
UI honest. On touch devices the control stays permanently visible at a 40px
target — a phone has no hover to reveal it with.

The control is **hidden, not disabled**, on browsers without `getDisplayMedia`
(iOS Safari and Android Chrome have no screen picker at all). Offering a button
that can only fail is worse than not offering one.

**Autoplay.** Browsers block autoplay of media *with audio* until a page has
user activation. Someone who opens an invite link and clicks nothing can end up
with a frozen, silent remote tile. Swallowing that rejection would leave them
with no idea why, so the video tile detects it and shows a click-to-play
overlay, which supplies the gesture the browser is asking for.

### The DataChannel

Chat runs over `RTCDataChannel`, not over the signaling WebSocket. The channel
is created by the impolite peer at construction time, which is also what
triggers the first negotiation — so the connection comes up as soon as both
people are present, whether or not anyone has enabled a camera.

Messages are SCTP over DTLS, ordered and reliable. Chat text therefore travels
directly between the two browsers and **the server never sees it**. There is a
test that proves the point: it kills the signaling server mid-call and confirms
that chat and video both keep working.

The same channel carries a tiny `media-state` message so a peer's tile can say
"camera off" instantly, rather than waiting for RTP to stop and the remote
track to fire a `mute` event.

### Room architecture

A room is a two-slot mailbox and nothing more. It holds no media, no chat and
no history, and it disappears once both participants are gone
([`server/src/rooms/RoomManager.ts`](server/src/rooms/RoomManager.ts)).

**Room IDs** are six characters from a 30-symbol alphabet with the visually
ambiguous characters removed — no `0`/`O`, no `1`/`I`/`L`, no `U` — because
codes get read aloud and retyped. They are drawn from a CSPRNG with rejection
sampling so every symbol is equally likely (`randomBytes % 30` would quietly
bias the first two symbols), and minted only after checking for collisions.

**Two participants, enforced server-side.** A third arrival is refused with
`ROOM_FULL` and the message *"Room is full. Only two participants are
allowed."* The two existing participants are unaffected.

**Empty rooms get a grace period** (`ROOM_EMPTY_TTL_MS`, 60s by default) before
a background sweeper collects them. This is what lets a lone participant
refresh the page without the room evaporating underneath them. It is also why
"Create Room" can navigate to `/room/:id` without a race.

**Slot reclaim.** Each browser tab holds a random per-tab client ID in
`sessionStorage`. If a participant with that ID is already in the room but its
socket is no longer open, a re-join *replaces* it rather than being rejected as
`ROOM_FULL`. A slot whose socket is still alive is never taken, so this cannot
be used to evict a healthy peer — it only makes a dropped connection
recoverable.

**Liveness.** The server pings every socket every 25 seconds and terminates
ones that stop answering, so a suspended laptop cannot hold a slot forever.

---

## Project structure

```
webrtc-p2p/
├── shared/
│   └── protocol.ts              # Wire protocol + limits, imported by BOTH sides
│
├── client/
│   ├── src/
│   │   ├── components/          # Presentational React components
│   │   │   ├── ChatPanel.tsx    #   DataChannel chat UI
│   │   │   ├── ControlBar.tsx   #   Mic / camera / share / shared audio / chat / hang up
│   │   │   ├── DebugPanel.tsx   #   Live connection diagnostics
│   │   │   ├── VideoTile.tsx    #   <video> + placeholder + autoplay recovery
│   │   │   └── ...
│   │   ├── hooks/
│   │   │   ├── SignalingProvider.tsx  # One WebSocket for the whole session
│   │   │   ├── useFullscreen.ts # Full screen incl. the iOS-only video path
│   │   │   └── useCall.ts       #   Orchestrates a room: the central hook
│   │   ├── pages/
│   │   │   ├── Landing.tsx      #   Create / join
│   │   │   └── Room.tsx         #   The call
│   │   ├── services/            # Framework-free logic, no React inside
│   │   │   ├── webrtc.ts        #   RTCPeerConnection + perfect negotiation
│   │   │   ├── signaling.ts     #   WebSocket client with reconnect
│   │   │   ├── iceConfig.ts     #   Fetches ICE servers from the API
│   │   │   ├── media.ts         #   getUserMedia / getDisplayMedia + error mapping
│   │   │   ├── stats.ts         #   getStats() → is this direct or relayed?
│   │   │   ├── dataProtocol.ts  #   DataChannel messages + sanitisation
│   │   │   └── ...
│   │   ├── styles/index.css     # Design tokens + all component styles
│   │   ├── types/               # View models
│   │   ├── router.tsx           # ~50-line History API router
│   │   └── App.tsx
│   └── vite.config.ts
│
├── server/
│   └── src/
│       ├── signaling/
│       │   ├── SignalingServer.ts  # WebSocket handling and relay
│       │   ├── schemas.ts          # Zod validation of every inbound frame
│       │   └── rateLimit.ts        # Per-connection token bucket
│       ├── rooms/
│       │   ├── RoomManager.ts      # Two-slot rooms, cleanup, reclaim
│       │   └── roomId.ts           # Unbiased ID generation
│       ├── ice/iceConfig.ts        # STUN/TURN config + ephemeral credentials
│       ├── http/routes.ts          # /api/health, /api/ice-config, SPA serving
│       ├── config.ts               # Environment parsing and validation
│       └── server.ts               # Entry point + graceful shutdown
│
├── .env.example
└── package.json                 # npm workspaces
```

The `services/` layer contains no React. `PeerSession` is a plain class that
emits events; `useCall` subscribes and mirrors the interesting parts into
render state. Keeping WebRTC out of the component tree is what makes the
lifecycle possible to reason about — and correct teardown is most of the
difficulty in a real WebRTC application.

`shared/protocol.ts` is compiled into both the Node build and the browser
bundle, so the two ends of the wire cannot drift apart.

---

## Environment variables

Everything lives in one `.env` at the repo root. Copy `.env.example` and edit.
**`.env` is git-ignored; never commit real credentials.**

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8080` | Signaling server port |
| `HOST` | `0.0.0.0` | Bind address (`127.0.0.1` for local-only) |
| `NODE_ENV` | `development` | `production` tightens the origin allowlist |
| `CLIENT_URL` | `http://localhost:5173` | Allowed browser origin(s), comma-separated |
| `SERVE_CLIENT` | `false` | Serve `client/dist` from the Node server |
| `LOG_LEVEL` | `info` | `error` \| `warn` \| `info` \| `debug` |
| `STUN_SERVER` | Google STUN ×2 | Comma-separated STUN URLs |
| `TURN_SERVER` | *(empty)* | Comma-separated TURN URLs |
| `TURN_USERNAME` / `TURN_PASSWORD` | *(empty)* | Static long-term TURN credentials |
| `TURN_SECRET` | *(empty)* | Shared secret for ephemeral credentials (preferred) |
| `TURN_CREDENTIAL_TTL` | `86400` | Lifetime in seconds of a minted credential |
| `FORCE_TURN_RELAY` | `false` | Force every call through TURN — **debug only** |
| `ROOM_EMPTY_TTL_MS` | `60000` | Grace period before an empty room is swept |
| `MAX_ROOMS` | `5000` | Cap on concurrent rooms held in memory |
| `RATE_LIMIT_BURST` | `120` | Token bucket size, per connection |
| `RATE_LIMIT_PER_SECOND` | `25` | Token refill rate, per connection |
| `VITE_SIGNALING_URL` | *(empty)* | Only for split-origin deployments; **build-time and public** |

Configuration is validated at boot and the server **refuses to start** on a
contradiction — `TURN_SERVER` without credentials, `FORCE_TURN_RELAY` without a
TURN server, a non-numeric `PORT`. A misconfigured relay is better caught at
startup than discovered by the 10% of users who need it.

`VITE_SIGNALING_URL` is the one variable inlined into the browser bundle.
Anything placed there is public. Normally leave it blank: the client derives
its WebSocket URL from the page origin, which is correct for both development
(Vite proxies `/ws`) and single-origin production.

---

## Setting up TURN

STUN-only is fine for development. For production, budget for TURN — without
it, a meaningful minority of your users will never connect.

[coturn](https://github.com/coturn/coturn) is the standard open-source choice.
A minimal `/etc/turnserver.conf` using the REST/ephemeral scheme:

```conf
listening-port=3478
tls-listening-port=5349
fingerprint
use-auth-secret
static-auth-secret=REPLACE_WITH_A_LONG_RANDOM_SECRET
realm=turn.example.com
# Required if the server is behind NAT (e.g. most cloud VMs):
external-ip=<public-ip>/<private-ip>
cert=/etc/letsencrypt/live/turn.example.com/fullchain.pem
pkey=/etc/letsencrypt/live/turn.example.com/privkey.pem
no-multicast-peers
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=192.168.0.0-192.168.255.255
```

Then in `.env`:

```bash
TURN_SERVER=turn:turn.example.com:3478,turns:turn.example.com:5349?transport=tcp
TURN_SECRET=REPLACE_WITH_A_LONG_RANDOM_SECRET
TURN_CREDENTIAL_TTL=86400
```

### Why ephemeral credentials

Two modes are supported. `TURN_USERNAME` / `TURN_PASSWORD` is simple, but the
same long-term credential is handed to every visitor and never expires on its
own — one leak and your relay is an open proxy until you rotate it manually.

`TURN_SECRET` uses coturn's `use-auth-secret` REST scheme
(draft-uberti-behave-turn-rest). The server mints, per request:

```
username   = "<unix-expiry>:<random-label>"
credential = base64(HMAC-SHA1(secret, username))
```

coturn recomputes that HMAC with the same shared secret, so no per-user
database is needed and a leaked credential dies at its expiry. **The shared
secret itself never leaves the Node process.** If `TURN_SECRET` is set it takes
precedence over the static pair.

Either way the browser fetches its ICE configuration at runtime from
`GET /api/ice-config`, served `Cache-Control: no-store`. Nothing is baked into
the bundle.

### Verifying TURN actually works

Set `FORCE_TURN_RELAY=true` and place a call. `iceTransportPolicy` switches to
`relay`, so the connection can only succeed through TURN — which lets you prove
the relay path works without hunting for a network that genuinely needs it.
The Details panel will show `Relayed via TURN`. **Never leave this on in
production**: it disables direct P2P for everyone.

---

## Production deployment

### Build

```bash
npm ci
npm run build
```

### Single origin (simplest)

Serve the built client from the signaling server, so the app and the WebSocket
share one origin and there is no CORS to think about:

```bash
NODE_ENV=production \
SERVE_CLIENT=true \
CLIENT_URL=https://example.com \
PORT=8080 \
npm start
```

Put a TLS-terminating reverse proxy in front. Nginx needs the WebSocket upgrade
headers explicitly:

```nginx
server {
  listen 443 ssl http2;
  server_name example.com;

  location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Upgrade    $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host       $host;
    proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;

    # WebSockets are long-lived; the 60s default would cut calls off.
    proxy_read_timeout  3600s;
    proxy_send_timeout  3600s;
  }
}
```

### Split origin (static host + separate signaling)

Deploy `client/dist` to any static host, and set at **build time**:

```bash
VITE_SIGNALING_URL=wss://signal.example.com/ws npm run build:client
```

Then set `CLIENT_URL=https://app.example.com` on the signaling server so the
origin allowlist and CORS accept it. Your static host must serve `index.html`
for unknown paths, or `/room/ABC123` will 404 on a hard refresh.

### Requirements and notes

- **HTTPS is mandatory.** `getUserMedia` is unavailable on insecure origins
  (localhost excepted), so a plain-http deployment gets no camera or microphone.
  Use `wss://` for signaling; a `ws://` socket from an `https://` page is
  blocked as mixed content.
- **Deployment sizing.** The server holds only room membership in memory and
  relays a few KB per call, so it is very light. TURN, if you run one, is the
  component that needs bandwidth.
- Graceful shutdown is implemented: `SIGTERM` closes sockets with code 1001 and
  drains before exit, so rolling deploys do not reset live connections abruptly.
- `GET /api/health` reports uptime, room count and participant count — suitable
  for a load-balancer probe.

---

## Security model

Being accurate about this matters more than sounding reassuring.

### What WebRTC actually guarantees

**Media and data are encrypted in transit, always.** This is not optional in
WebRTC: audio and video use SRTP with DTLS-negotiated keys, and the DataChannel
runs over DTLS. There is no way to run an unencrypted WebRTC session.

**Neither the signaling server nor a TURN relay can read your call.** The keys
come out of a DTLS handshake performed directly between the two browsers. A
TURN server forwards ciphertext it cannot decrypt.

### What it does *not* guarantee

**This is not end-to-end encryption in the sense a secure-messaging audit would
mean.** The honest framing:

- Encryption is **hop-by-hop between the two DTLS endpoints** — which happens
  to be the two browsers here, because there is no media server in between.
  That is a property of this two-person topology, not a cryptographic promise
  enforced against the server.
- The signaling server relays the SDP that carries each side's **DTLS
  certificate fingerprint**. A malicious or compromised signaling server could
  substitute its own fingerprints and mount a machine-in-the-middle attack.
  Nothing in this app detects that. Real end-to-end guarantees need an
  out-of-band way to verify fingerprints (a safety number you compare aloud),
  or SFrame/Insertable Streams. **Neither is implemented here.**
- **Room IDs are handles, not secrets.** Six characters from a 30-symbol
  alphabet is ~7.3×10⁸ combinations — enough that guessing a *specific* live
  room is impractical, not enough to be treated as a capability token. Anyone
  who obtains the link can take the second slot until it is filled. Rooms are
  first-come, first-served with no authentication.

Do not describe this app to users as providing end-to-end encrypted calling in
the Signal sense. It provides encrypted, directly-connected calling, which is a
real and useful property — just a different one.

### Privacy properties worth knowing

- **The server never sees media or chat.** Chat travels over the DataChannel;
  audio and video travel over SRTP. Neither reaches the Node process. Nothing
  is persisted anywhere — there is no database, and rooms are deleted when
  empty.
- **ICE reveals IP addresses to the peer.** This is inherent to peer-to-peer
  connectivity: to send packets directly, each side learns the other's address,
  including local network addresses. Anyone you call learns roughly where you
  are. Forcing TURN hides this from the peer at the cost of relaying (and the
  relay operator sees it instead). No amount of application code changes this
  trade-off.
- **The app logs no SDP, no ICE candidates and no chat.** SDP and candidates
  describe your network topology, including private addresses. The Details
  panel shows candidate *types* (`host`, `srflx`, `relay`) — which answers "is
  this direct?" — but never the addresses themselves.

### Server-side hardening

- **Every inbound frame is validated** with a strict Zod schema before any
  handler sees it ([`schemas.ts`](server/src/signaling/schemas.ts)). Unknown
  message types, unknown fields, wrong types and oversized payloads are all
  rejected. `.strict()` means a client cannot smuggle extra fields through the
  relay to its peer.
- **Bounded everything.** SDP is capped at 64 KB, ICE candidates at 1 KB, and
  `ws` enforces a 96 KB frame limit at the protocol layer, so an oversized frame
  is dropped before it is ever allocated as a message.
- **Malformed input cannot crash the server.** Message parsing never throws —
  every failure path returns a value — and the message handler is additionally
  wrapped. Process-level `unhandledRejection` and `uncaughtException` handlers
  log rather than dying silently.
- **Per-connection rate limiting** via a token bucket, sized generously because
  ICE candidate exchange is legitimately bursty. Its job is to stop one socket
  pinning the event loop, not to police normal use.
- **Origin allowlist on the WebSocket upgrade.** Browsers always send `Origin`
  and page script cannot forge it, so this stops a random third-party site
  opening signaling sockets on a visitor's behalf. It is not authentication —
  non-browser clients can send anything — and is not relied on as such.
- **No secrets in the bundle.** TURN credentials are minted server-side per
  request and served `no-store`.
- **Errors carry a machine code plus pre-approved user-facing copy.** Internal
  detail (validation paths, stack traces) stays in the server log. In the
  browser, raw error detail renders only in debug mode (`?debug=1`).

### Chat sanitisation

Chat is rendered as a React text node — never `dangerouslySetInnerHTML`, which
appears nowhere in this codebase — so markup from a peer is escaped by
construction. On top of that, incoming messages are parsed defensively, capped
at 2000 characters, and stripped of C0/C1 control characters and Unicode bidi
overrides (which can visually reverse displayed text). A peer-supplied message
ID is truncated before being used as a React key. There is an automated test
that sends `<img src=x onerror=...>` between two real browsers and asserts no
element is injected and no script runs.

---

## Browser requirements

Anything current will work. The app feature-detects rather than sniffing user
agents, and explains the specific problem when something is missing.

| Browser | Minimum | Notes |
| --- | --- | --- |
| Chrome / Edge | 90+ | Primary development target |
| Firefox | 90+ | Fully supported |
| Safari (macOS/iOS) | 15+ | `playsInline` is set, as iOS requires |

Requires `RTCPeerConnection`, `WebSocket`, and — for camera and microphone —
`navigator.mediaDevices.getUserMedia` on a secure origin. The implicit
`setLocalDescription()` form used for perfect negotiation needs Chrome 80+,
Firefox 75+ or Safari 15+.

Internet Explorer is not supported and cannot be: it has no WebRTC.

---

## Testing

The build and typecheck cover the static side:

```bash
npm run typecheck
npm run build
```

Behaviour was verified against real browsers rather than mocks. Every claim
below was checked with two independent Chromium browser sessions driving actual
`RTCPeerConnection` objects, reading real `getStats()` output:

**Signaling (43 checks)** — room creation and joining; complementary role
assignment; SDP offer/answer and ICE candidate relay including the
end-of-candidates marker; the two-participant limit; unknown rooms; invalid room
and client IDs; non-JSON, array, unknown-type and unknown-field payloads; type
and description mismatch; oversized SDP; oversized frames closing the socket
with 1009; rate limiting; peer-left on both explicit leave and socket close;
slot reclaim after a dropped socket; the empty-room grace period; the HTTP
endpoints; and the origin allowlist.

**Browser end-to-end (51 checks)** — create a room, join by invite link, and
confirm both sides reach `connectionState === "connected"` with a selected
candidate pair of `host → host` over UDP (a genuine direct P2P path, not a
relay); DataChannel chat in both directions; markup in chat rendering as inert
text; real video frames encoded and decoded with non-zero dimensions; real
audio packets flowing; **media toggling requiring no renegotiation**; media
state propagating over the DataChannel; the room-full path leaving the two real
participants undisturbed; invalid and nonexistent room links; page refresh
recovery; peer disconnect closing the RTCPeerConnection; and hang-up leaving
the server with zero participants.

**Failure paths (18 checks)** — camera and microphone denial producing specific,
actionable messages with no raw exception text and no crash; ICE failure under
`FORCE_TURN_RELAY` against a dead TURN server never falsely reporting success;
and — the one that best demonstrates the architecture — **killing the signaling
server mid-call**, after which video frames keep arriving and DataChannel chat
keeps working, because the server was never in the media path.

**Screen sharing (23 checks)** — a real 1920×1080 display capture reaching the
peer with frames decoded; the sender's track swapping from camera to screen;
**the whole camera → screen → camera cycle requiring zero renegotiation**;
`contentHint` set to `detail`; the peer being told over the data channel that
it is a screen; letterboxing rather than cropping on the receiver; no
mirroring; the camera being released while sharing and restored afterwards;
and chat surviving the media swap.

**Screen audio and full screen (30 checks)** — three transceivers negotiated
and mapped identically on both peers; microphone and screen audio arriving as
**two distinct inbound audio streams** each carrying real bytes; muting the
shared audio disabling only that track and leaving the microphone untouched;
the peer's notice updating; **zero renegotiation across the whole
share/mute/unmute cycle**; the control appearing and disappearing with the
share; and, for full screen, the correct element being targeted, the label
flipping, a browser-initiated exit keeping the button state honest, and a
40px touch target under `pointer: coarse`.

**Screen-share edge cases (15 checks)** — the browser's own "Stop sharing" bar
(the track `ended` path) restoring the camera and notifying the peer;
cancelling the picker producing **no** error banner while leaving the camera
untouched; a genuine capture failure still reporting a clean message; and the
control being hidden entirely on browsers with no `getDisplayMedia`.

**Autoplay (6 checks)** — a blocked remote stream showing a click-to-play
prompt, that prompt recovering playback, and no spurious prompt over
already-playing video.

Room cleanup was verified separately by watching `/api/health` drain from four
rooms to zero as the sweeper collected them.

The full suite was run against both the Vite dev server and the production
build served from Node; both pass identically.

---

## Known limitations

**Single process, in-memory state.** Rooms live in one Node process's memory.
Running multiple instances behind a load balancer would put two peers on
different instances and they would never find each other. Horizontal scaling
means moving room state to Redis and forwarding signaling messages over pub/sub
— the `RoomManager` interface is small and deliberately isolated to make that a
contained change.

**Exactly two participants.** This is a design constraint, not an oversight. A
mesh of N peers needs N−1 connections each and degrades quickly past three or
four; more than that wants an SFU (LiveKit, mediasoup, Janus), which is a
fundamentally different architecture in which media *does* pass through a
server.

**No TURN server included.** Ships STUN-only, so calls will fail on networks
that block direct connectivity — commonly symmetric NAT, corporate firewalls
and some mobile carriers. The architecture accepts one through configuration;
you have to supply it. See [Setting up TURN](#setting-up-turn).

**No authentication.** Rooms are first-come, first-served and anyone with a link
can take the free slot. Adding auth means gating `join-room` on a token your
application issues.

**No fingerprint verification.** As covered in the security model, a
compromised signaling server could mount a machine-in-the-middle attack. Real
end-to-end guarantees need out-of-band fingerprint comparison or Insertable
Streams.

**Screen sharing replaces the camera rather than adding a second stream.** Both
feed the one pre-negotiated video sender, which is what keeps the swap free of
renegotiation. Sending camera *and* screen at once would need a second video
transceiver and a full offer/answer round trip.

**Screen audio depends on the platform, not on this app.** Chrome offers the
"Share audio" checkbox for a tab on every desktop OS, and for a whole screen
only on Windows and ChromeOS. Firefox and Safari offer it in fewer cases still,
and macOS cannot capture whole-screen audio at all. When the browser returns no
audio track the shared-audio control simply does not appear — that is the
platform's limit, not a missing feature here.

**No recording or virtual backgrounds.**

**No bandwidth adaptation beyond what the browser does.** WebRTC's own
congestion control handles this well; there is no application-level simulcast
or resolution ladder.

**Chat is not persisted.** Messages exist only in the two browsers' memory and
are gone on refresh. Given the DataChannel design there is nowhere on the
server for them to be stored, which is the intended property.

---

## License

MIT.
