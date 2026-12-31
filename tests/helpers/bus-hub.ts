/**
 * A loopback stand-in for the bus hub as `eris bus run` sees it through the gateway,
 * written from the hub's behaviour, not from eris's
 * client:
 *
 *   GET /v1/bus/connect?machine=<id>   upgrade; the request's `authorization` and `machine` query
 *        are recorded. A first connect for a machine starts its cursor at the head; a reconnect
 *        keeps it. The hub sends `hello {seq_head, cursor, floor}`. A second socket for one machine
 *        replaces the first (close 1000).
 *   client `{t:"ack",seq}`  moves the cursor with MAX and answers `acked {cursor}`; an ack past
 *        the head answers `error ack_beyond_head` and moves nothing.
 *   client `{t:"replay",after}`  (bus-wire@2) answers up to `BUS_REPLAY_PAGE` log rows above
 *        `max(after, floor)` as `event` frames, then `replayed {through, floor, more}`, and holds
 *        live pushes from that socket while `more`. A replay moves no cursor. `beforeReplay` runs
 *        first, so a push it makes reaches the socket ahead of the page, as on the real hub.
 *
 * `POST /v1/bus/publish` records its body in `httpPublishes` and answers `httpAnswer`.
 *
 * A lease connect (`authorization: Bearer obl_…`) is the sandbox door, written from the hub's
 * `apps/bus/src/tenant.ts` (the "lease socket" paragraph): the socket gets no `hello`, no cursor row,
 * no envelope push and no roster. It records every client frame in `leaseFrames`, remembers a
 * session's `subscribe` patterns, and answers a `publish` by sending a `channel_event` to every lease
 * socket whose subscribed patterns include the message's `to` exactly. `revokeLeases()` closes every
 * lease socket 1008, as a revoke or an expiry does.
 *
 * A member socket's `bus-wire@3` channel frames are recorded in `memberFrames` and
 * answered with nothing; a test pushes a `channel_event` to the member socket with `sendRaw`.
 *
 * Session events follow the hub's ownership rules: `session_attach` makes the member socket the session's
 * owner and, when it was not, re-sends every owed event above the session's cursor; `event_subscribe` adds
 * patterns (the first at the head with `from_now`, else at the floor); a push also goes out as `session_event`
 * after its `event`; `event_ack` moves the cursor and a frame for a session the socket does not own answers
 * `session_unknown`. `takeSession` is another machine's attach: the socket gets `session_handover` and the
 * owed seqs are returned; `ackAway` is that machine's ack.
 *
 * `attached(machine)` is the sessions the hub holds for that machine: an attach adds one, a `session_detach`
 * drops it, and a closed socket drops them all only when no other socket of the machine is open, so a replaced
 * socket leaves its rows behind.
 *
 * `prune(n)` deletes the log's rows at or below `n` (a retention delete), so the floor is `n`.
 *
 * `push` appends an envelope at the next seq and sends it to the live socket (or, with
 * `deliver: false`, appends without sending: a push the hub lost). `pushRaw` does the same with an
 * envelope the contract would refuse; `sendRaw` sends any text frame; `repush` sends a stored seq
 * again (optionally with a corrected envelope); `dropAcks` swallows acks (an ack lost in flight); `drop` closes the socket server-side.
 * `until` resolves when a predicate over the fixture holds, re-checked on every socket event.
 */

import type { Server, ServerWebSocket, Socket } from "bun";
import { BUS_REPLAY_PAGE, matchSubject, parseSubjectPattern } from "eris/bus-contract";

interface SocketData {
  readonly machine: string;
  /** A lease socket: the bearer was an `obl_` lease. */
  readonly lease: boolean;
}

interface ProxyConn {
  readonly client: Socket<ProxyConn>;
  upstream: Socket<undefined> | null;
  readonly toUpstream: Buffer[];
  readonly toClient: Buffer[];
  stalled: boolean;
}

function flushBytes(socket: { write(data: Uint8Array): number } | null, queue: Buffer[]): void {
  if (socket === null) return;
  while (queue.length > 0) {
    const head = queue[0] as Buffer;
    const written = socket.write(head);
    if (written >= head.length) {
      queue.shift();
      continue;
    }
    if (written > 0) queue[0] = head.subarray(written);
    return;
  }
}

export interface HubUpgrade {
  readonly path: string;
  readonly authorization: string | null;
  readonly machine: string | null;
}

export interface BusHub {
  /** `http://127.0.0.1:<port>`: the login URL eris is given. */
  readonly url: string;
  readonly upgrades: HubUpgrade[];
  /** Every `hello` sent, in order. */
  readonly hellos: Array<{ readonly seq_head: number; readonly cursor: number; readonly floor: number }>;
  /** Every `replay` request's `after`, in order. */
  readonly replays: number[];
  /** Every ack seq received, refused ones included, in order. */
  readonly acks: number[];
  /** Every `POST /v1/bus/publish` body, parsed, in order. */
  readonly httpPublishes: Array<Record<string, unknown>>;
  /** The answer to each of them; `200 { c_seq: 7, delivered: 1 }` until replaced. */
  httpAnswer: () => Response;
  /** Every `bus-wire@3` channel frame a member socket sent (`session_attach`, `subscribe`, `channel_ack`, …), parsed, in order. */
  readonly memberFrames: Array<Record<string, unknown>>;
  /** The sessions the hub holds for `machine` (the only machine when omitted), sorted. */
  attached(machine?: string): string[];
  /** Attach `session` as another machine of the same member: the owed seqs it is sent. */
  takeSession(session: string): number[];
  /** Ack `seq` for `session` as that other machine. */
  ackAway(session: string, seq: number): void;
  /** A session's patterns and cursor as the hub holds them. */
  eventSession(session: string): { readonly patterns: string[]; readonly cursor: number; readonly owner: "member" | "other" | "none" } | null;
  /** Every client frame a lease socket sent, parsed, in order. */
  readonly leaseFrames: Array<Record<string, unknown>>;
  /** Close every lease socket `1008`, as a lease revoke or expiry does. */
  revokeLeases(): void;
  /** Send one text frame to every open lease socket. */
  sendRawToLeases(text: string): void;
  /** How many lease sockets are open. */
  leaseConnected(): number;
  /** Every close code a client socket closed with, in order. */
  readonly closes: number[];
  /** Every WebSocket ping control frame the hub received. */
  readonly pings: number[];
  head(): number;
  /** The cursor for `machine` (the only machine when omitted); `null` before its first connect. */
  cursor(machine?: string): number | null;
  /** Live sockets. */
  connected(): number;
  push(envelope: unknown, options?: { readonly deliver?: boolean }): number;
  pushRaw(envelope: unknown): number;
  sendRaw(text: string): void;
  /** Send `seq` again, with `envelope` in place of the appended one when given. */
  repush(seq: number, envelope?: unknown): void;
  dropAcks: boolean;
  /** Miss the client's side going away, as the hub does for a half-open socket: its rows stay until another socket replaces it. */
  missCloses: boolean;
  /** Runs when a `replay` frame arrives, before the hub answers it: a push from here is the live
   *  push the real hub sends between `hello` and reading the request. */
  beforeReplay: (() => void) | null;
  /** Answer every upgrade with this HTTP status instead of upgrading (a refused connect), or `null`. */
  refuseUpgrade: number | null;
  /** Delete the log's rows at or below `seq`: the floor becomes `seq`. */
  prune(seq: number): void;
  /** Report this floor on every `replayed` frame instead of the log's (a tenant raising it for withheld rows), or `null`. */
  replayedFloor: number | null;
  drop(): void;
  /** Close every open client socket `1000 "unsubscribed"`, as the hub does when a machine row is removed. */
  unsubscribe(): void;
  /** Close every open client socket `1000 "replaced"`, as the hub does when another connection takes the machine. */
  replaced(): void;
  /** Freeze every currently open client TCP socket in place (no frames, no pong, no close frame); a later reconnect flows normally. */
  stall(): void;
  /** Blackhole all current and future client TCP sockets when `true`; restore normal flow for subsequent connections when `false`. */
  silence(blackhole: boolean): void;
  until(predicate: () => boolean, label: string, timeoutMs?: number): Promise<void>;
  stop(): void;
}

export function startBusHub(): BusHub {
  const log = new Map<number, unknown>();
  const cursors = new Map<string, number>();
  const live = new Map<string, ServerWebSocket<SocketData>>();
  const leaseLive = new Set<ServerWebSocket<SocketData>>();
  const leaseSubs = new Map<ServerWebSocket<SocketData>, Set<string>>();
  let leaseSeq = 0;
  const replaying = new Set<ServerWebSocket<SocketData>>();
  const conns = new Set<ProxyConn>();
  const waiters = new Set<() => void>();
  const changed = (): void => {
    for (const check of [...waiters]) check();
  };
  let head = 0;
  let silenced = false;

  /** A live push: every socket not mid-replay (it gets the row in a later page). */
  const send = (frame: unknown): void => {
    for (const ws of live.values()) if (!replaying.has(ws)) ws.send(JSON.stringify(frame));
  };
  interface EventSession {
    patterns: string[];
    cursor: number;
    owner: "member" | "other" | "none";
  }
  const eventSessions = new Map<string, EventSession>();
  const attachedBy = new Map<string, Set<string>>();
  const owedSeqs = (s: EventSession): number[] =>
    [...log].filter(([seq, envelope]) => seq > s.cursor && selected(s, envelope)).map(([seq]) => seq).sort((a, b) => a - b);
  const selected = (s: EventSession, envelope: unknown): boolean =>
    s.patterns.some((written) => {
      const pattern = parseSubjectPattern(written);
      return pattern !== null && (envelope as { subjects: string[] }).subjects.some((subject) => matchSubject(pattern, subject));
    });
  const sendOwed = (ws: ServerWebSocket<SocketData>, session: string, s: EventSession): void => {
    for (const seq of owedSeqs(s)) ws.send(JSON.stringify({ t: "session_event", session, seq, envelope: log.get(seq) }));
  };
  const stopStreams = (): void => {
    for (const s of eventSessions.values()) if (s.owner === "member") s.owner = "none";
  };
  const trackAttached = (machine: string, frame: Record<string, unknown>): void => {
    const rows = attachedBy.get(machine) ?? new Set<string>();
    attachedBy.set(machine, rows);
    if (frame.t === "session_attach") rows.add(String(frame.session));
    if (frame.t === "session_detach") rows.delete(String(frame.session));
  };
  /** The hub's answer to one member frame about a session's ownership or events. */
  const sessionFrame = (ws: ServerWebSocket<SocketData>, frame: Record<string, unknown>): void => {
    const id = String(frame.session);
    const s = eventSessions.get(id) ?? { patterns: [], cursor: 0, owner: "none" as const };
    if (frame.t === "session_attach") {
      const resumes = s.owner !== "member";
      eventSessions.set(id, { ...s, owner: "member" });
      if (resumes) sendOwed(ws, id, s);
      return;
    }
    if (frame.t !== "event_subscribe" && frame.t !== "event_unsubscribe" && frame.t !== "event_ack") return;
    if (s.owner !== "member") return void ws.send(JSON.stringify({ t: "error", code: "session_unknown" }));
    if (frame.t === "event_ack") s.cursor = Math.max(s.cursor, frame.seq as number);
    else if (frame.t === "event_unsubscribe") s.patterns = frame.patterns === undefined ? [] : s.patterns.filter((p) => !(frame.patterns as string[]).includes(p));
    else {
      const first = s.patterns.length === 0;
      s.patterns = [...new Set([...s.patterns, ...(frame.patterns as string[])])];
      if (first) s.cursor = frame.from_now === true ? head : floor();
      if (first && frame.from_now !== true) sendOwed(ws, id, s);
    }
  };
  const pushOwed = (seq: number): void => {
    for (const [session, s] of eventSessions) if (s.owner === "member" && selected(s, log.get(seq))) send({ t: "session_event", session, seq, envelope: log.get(seq) });
  };
  const floor = (): number => (log.size === 0 ? 0 : Math.min(...log.keys()) - 1);

  const server: Server<SocketData> = Bun.serve<SocketData>({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req, srv) {
      const url = new URL(req.url);
      if (req.method === "POST" && url.pathname === "/v1/bus/publish") {
        return req.json().then((body) => {
          hub.httpPublishes.push(body as Record<string, unknown>);
          return hub.httpAnswer();
        });
      }
      const machine = url.searchParams.get("machine");
      hub.upgrades.push({ path: url.pathname, authorization: req.headers.get("authorization"), machine });
      if (url.pathname !== "/v1/bus/connect" || machine === null) return new Response("not found", { status: 404 });
      if (hub.refuseUpgrade !== null) return new Response("refused", { status: hub.refuseUpgrade });
      const lease = req.headers.get("authorization")?.startsWith("Bearer obl_") === true;
      return srv.upgrade(req, { data: { machine, lease } }) ? undefined : new Response("upgrade required", { status: 426 });
    },
    websocket: {
      open(ws) {
        if (ws.data.lease) {
          leaseLive.add(ws);
          changed();
          return;
        }
        const machine = ws.data.machine;
        // The new socket is live before the old one's close is handled, as on the hub: its rows pass to the new socket,
        // and its event streams stop until each session attaches again.
        const old = live.get(machine);
        live.set(machine, ws);
        if (old !== undefined) {
          stopStreams();
          old.close(1000, "replaced");
        }
        if (!cursors.has(machine)) cursors.set(machine, head);
        const hello = { seq_head: head, cursor: cursors.get(machine) ?? head, floor: floor() };
        hub.hellos.push(hello);
        ws.send(JSON.stringify({ t: "hello", ...hello }));
        changed();
      },
      ping(_ws, data) {
        hub.pings.push(data.byteLength);
        changed();
      },
      message(ws, message) {
        if (ws.data.lease) {
          const lf = JSON.parse(String(message)) as Record<string, unknown>;
          hub.leaseFrames.push(lf);
          if (lf.t === "subscribe") {
            const subs = leaseSubs.get(ws) ?? new Set<string>();
            for (const pattern of lf.patterns as string[]) subs.add(pattern);
            leaseSubs.set(ws, subs);
          }
          if (lf.t === "publish") {
            const msg = lf.message as { to: string };
            leaseSeq += 1;
            for (const target of leaseLive) {
              if (leaseSubs.get(target)?.has(msg.to) !== true) continue;
              target.send(
                JSON.stringify({ t: "channel_event", c_seq: leaseSeq, session: (lf.session as string | undefined) ?? "operator", from: (lf.session as string | undefined) ?? "operator", sent_at: "2026-11-18T10:00:00Z", message: lf.message }),
              );
            }
          }
          changed();
          return;
        }
        const frame = JSON.parse(String(message)) as { t: string; seq: number; after: number };
        if (frame.t !== "replay" && frame.t !== "ack") {
          hub.memberFrames.push(frame as unknown as Record<string, unknown>);
          trackAttached(ws.data.machine, frame as unknown as Record<string, unknown>);
          sessionFrame(ws, frame as unknown as Record<string, unknown>);
          changed();
          return;
        }
        if (frame.t === "replay") {
          hub.replays.push(frame.after);
          hub.beforeReplay?.();
          const low = floor();
          const seqs = [...log.keys()].filter((seq) => seq > Math.max(frame.after, low)).sort((a, b) => a - b).slice(0, BUS_REPLAY_PAGE);
          for (const seq of seqs) ws.send(JSON.stringify({ t: "event", seq, envelope: log.get(seq) }));
          const through = seqs.at(-1) ?? head;
          const more = through < head;
          ws.send(JSON.stringify({ t: "replayed", through, floor: hub.replayedFloor ?? low, more }));
          if (more) replaying.add(ws);
          else replaying.delete(ws);
          changed();
          return;
        }
        if (frame.t !== "ack") return;
        hub.acks.push(frame.seq);
        if (!hub.dropAcks) {
          if (frame.seq > head) {
            ws.send(JSON.stringify({ t: "error", code: "ack_beyond_head" }));
          } else {
            const moved = Math.max(cursors.get(ws.data.machine) ?? 0, frame.seq);
            cursors.set(ws.data.machine, moved);
            ws.send(JSON.stringify({ t: "acked", cursor: moved }));
          }
        }
        changed();
      },
      close(ws, code) {
        leaseLive.delete(ws);
        leaseSubs.delete(ws);
        if (live.get(ws.data.machine) === ws && !hub.missCloses) {
          live.delete(ws.data.machine);
          attachedBy.delete(ws.data.machine);
          stopStreams();
        }
        replaying.delete(ws);
        hub.closes.push(code);
        changed();
      },
    },
  });

  const proxy = Bun.listen<ProxyConn>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(client) {
        const state: ProxyConn = { client, upstream: null, toUpstream: [], toClient: [], stalled: silenced };
        client.data = state;
        conns.add(state);
        if (state.stalled) return;
        void Bun.connect({
          hostname: "127.0.0.1",
          port: server.port ?? 0,
          socket: {
            open(up) {
              if (state.stalled || silenced) {
                up.end();
                return;
              }
              state.upstream = up;
              flushBytes(up, state.toUpstream);
            },
            data(_up, chunk) {
              if (state.stalled || silenced) return;
              state.toClient.push(Buffer.from(chunk));
              flushBytes(client, state.toClient);
            },
            drain(up) {
              if (state.stalled || silenced) return;
              flushBytes(up, state.toUpstream);
            },
            close() {
              if (state.stalled || silenced) return;
              client.end();
            },
            error() {
              if (state.stalled || silenced) return;
              client.end();
            },
          },
        });
      },
      data(client, chunk) {
        const state = client.data;
        if (state.stalled || silenced) return;
        state.toUpstream.push(Buffer.from(chunk));
        flushBytes(state.upstream, state.toUpstream);
      },
      drain(client) {
        const state = client.data;
        if (state.stalled || silenced) return;
        flushBytes(client, state.toClient);
      },
      close(client) {
        const state = client.data;
        conns.delete(state);
        state.upstream?.end();
      },
      error(client) {
        const state = client.data;
        conns.delete(state);
        state.upstream?.end();
      },
    },
  });

  const append = (envelope: unknown): number => {
    head += 1;
    log.set(head, envelope);
    return head;
  };

  const stallOpen = (): void => {
    for (const state of conns) {
      state.stalled = true;
      state.upstream?.end();
      state.upstream = null;
    }
  };

  const hub: BusHub = {
    url: `http://127.0.0.1:${proxy.port}`,
    upgrades: [],
    hellos: [],
    replays: [],
    acks: [],
    memberFrames: [],
    httpPublishes: [],
    httpAnswer: () => Response.json({ c_seq: 7, delivered: 1 }),
    leaseFrames: [],
    sendRawToLeases(text) {
      for (const ws of leaseLive) ws.send(text);
    },
    leaseConnected: () => leaseLive.size,
    revokeLeases() {
      for (const ws of leaseLive) ws.close(1008, "lease revoked");
    },
    attached(machine) {
      const key = machine ?? [...attachedBy.keys()][0];
      return key === undefined ? [] : [...(attachedBy.get(key) ?? [])].sort();
    },
    takeSession(session) {
      const s = eventSessions.get(session);
      if (s === undefined) throw new Error(`fixture: ${session} was never attached`);
      if (s.owner === "member") send({ t: "session_handover", session, new_owner_machine: "other-machine" });
      s.owner = "other";
      return owedSeqs(s);
    },
    ackAway(session, seq) {
      const s = eventSessions.get(session);
      if (s !== undefined) s.cursor = Math.max(s.cursor, seq);
    },
    eventSession(session) {
      const s = eventSessions.get(session);
      return s === undefined ? null : { patterns: [...s.patterns], cursor: s.cursor, owner: s.owner };
    },
    closes: [],
    pings: [],
    head: () => head,
    cursor(machine) {
      const key = machine ?? [...cursors.keys()][0];
      return key === undefined ? null : (cursors.get(key) ?? null);
    },
    connected: () => live.size,
    push(envelope, options = {}) {
      const seq = append(envelope);
      if (options.deliver !== false) {
        send({ t: "event", seq, envelope });
        pushOwed(seq);
      }
      return seq;
    },
    pushRaw(envelope) {
      const seq = append(envelope);
      send({ t: "event", seq, envelope });
      return seq;
    },
    sendRaw(text) {
      for (const ws of live.values()) ws.send(text);
    },
    repush(seq, envelope) {
      if (!log.has(seq)) throw new Error(`fixture: seq ${seq} was never appended`);
      send({ t: "event", seq, envelope: envelope ?? log.get(seq) });
    },
    dropAcks: false,
    missCloses: false,
    refuseUpgrade: null,
    beforeReplay: null,
    replayedFloor: null,
    prune(seq) {
      for (const key of [...log.keys()]) if (key <= seq) log.delete(key);
    },
    drop() {
      for (const ws of live.values()) ws.close(1001, "going away");
    },
    unsubscribe() {
      for (const ws of live.values()) ws.close(1000, "unsubscribed");
    },
    replaced() {
      for (const ws of live.values()) ws.close(1000, "replaced");
    },
    stall: stallOpen,
    silence(blackhole) {
      silenced = blackhole;
      if (blackhole) stallOpen();
    },
    until(predicate, label, timeoutMs = 2000) {
      if (predicate()) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiters.delete(check);
          reject(new Error(`bus-hub fixture: timed out waiting for ${label}`));
        }, timeoutMs);
        const check = (): void => {
          if (!predicate()) return;
          clearTimeout(timer);
          waiters.delete(check);
          resolve();
        };
        waiters.add(check);
      });
    },
    stop() {
      for (const state of [...conns]) {
        state.upstream?.end();
        state.client.end();
      }
      conns.clear();
      proxy.stop(true);
      server.stop(true);
    },
  };
  return hub;
}
