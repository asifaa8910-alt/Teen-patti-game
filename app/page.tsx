"use client";
import { useCallback, useEffect, useRef, useState } from "react";

type CardT = { rank: number; suit: string } | null;
interface Seat {
  playerId: string; username: string; coins: number; seen: boolean; packed: boolean;
  allIn: boolean; left: boolean; contribution: number; isDealer: boolean; isTurn: boolean;
  isBot: boolean; isAdmin: boolean; handName: string | null; cards: CardT[];
}
interface Room {
  code: string; maxPlayers: number; isPublic: boolean; hostId: string; status: string;
  pot: number; lastPot: number; boot: number; nextBoot: number | null; locked: boolean;
  mode: string; isAdmin: boolean; currentChaal: number; round: number;
  turnDeadline: number | null; winnerIds: string[]; message: string; version: number;
  feed: { id: number; text: string; at: number }[];
  serverNow: number; seats: Seat[];
}
interface Me { id: string; username: string; coins: number }
type Phase = "landing" | "username" | "password" | "home" | "table";

const SUITS: Record<string, string> = { S: "♠", H: "♥", D: "♦", C: "♣" };
const rankLabel = (r: number) => ({ 11: "J", 12: "Q", 13: "K", 14: "A" } as Record<number, string>)[r] ?? String(r);
const fmt = (n: number) => n.toLocaleString("en-IN");
const BOOTS = [10, 20, 50, 100, 200, 500];

async function api(path: string, body?: unknown) {
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? "Something went wrong");
  return data;
}

/* ---------------- realistic playing card ---------------- */
function PlayingCard({ card, faceDown, delay = 0, small = false }: {
  card: CardT; faceDown?: boolean; delay?: number; small?: boolean;
}) {
  if (faceDown || !card) {
    return (
      <div className={`pcard back ${small ? "small" : ""}`} style={{ animationDelay: `${delay}s` }} aria-label="Face-down card">
        <div className="pcard-back-inner">♠</div>
      </div>
    );
  }
  const red = card.suit === "H" || card.suit === "D";
  const label = rankLabel(card.rank);
  const face = card.rank >= 11;
  return (
    <div className={`pcard ${red ? "red" : "black"} ${small ? "small" : ""}`}
      style={{ animationDelay: `${delay}s` }} aria-label={`${label} of ${card.suit}`}>
      <div className="pcard-corner tl"><b>{label}</b><span>{SUITS[card.suit]}</span></div>
      <div className={`pcard-center ${face ? "face" : ""}`}>
        {face ? <span className="face-letter">{label}</span> : <span className="pip">{SUITS[card.suit]}</span>}
        {face && <span className="face-suit">{SUITS[card.suit]}</span>}
      </div>
      <div className="pcard-corner br"><b>{label}</b><span>{SUITS[card.suit]}</span></div>
    </div>
  );
}

/* ---------------- chip stack ---------------- */
function Chips({ amount, label }: { amount: number; label?: string }) {
  if (amount <= 0) return null;
  const denoms: [number, string][] = [[1000, "black"], [500, "purple"], [100, "blue"], [50, "green"], [10, "red"]];
  let rest = amount;
  const chips: string[] = [];
  for (const [value, color] of denoms) {
    while (rest >= value && chips.length < 8) { chips.push(color); rest -= value; }
  }
  if (chips.length === 0) chips.push("red");
  return (
    <div className="chips" key={amount} title={label ?? `${fmt(amount)} coins`}>
      <div className="chip-stack">
        {chips.map((c, i) => <span key={i} className={`chip ${c}`} style={{ bottom: i * 4 }} />)}
      </div>
      <span className="chip-amount">{fmt(amount)}</span>
    </div>
  );
}

/* ---------------- animated logo / landing ---------------- */
function Logo({ big = false }: { big?: boolean }) {
  return (
    <div className={`logo-anim ${big ? "big" : ""}`} aria-label="Teen Patti">
      <div className="fan">
        <div className="fan-card left"><PlayingCard card={{ rank: 12, suit: "H" }} small={!big} /></div>
        <div className="fan-card mid"><PlayingCard card={{ rank: 14, suit: "S" }} small={!big} /></div>
        <div className="fan-card right"><PlayingCard card={{ rank: 13, suit: "D" }} small={!big} /></div>
        <span className="logo-chip c1" /><span className="logo-chip c2" /><span className="logo-chip c3" />
      </div>
      <div className="logo-text">TEEN&nbsp;PATTI</div>
      <div className="logo-sub">Three cards · One winner</div>
    </div>
  );
}

export default function Home() {
  const [phase, setPhase] = useState<Phase>("landing");
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [userExists, setUserExists] = useState<boolean | null>(null);
  const [mode, setMode] = useState(4);
  const [isPublic, setIsPublic] = useState(false);
  const [boot, setBoot] = useState(100);
  const [botCount, setBotCount] = useState(3);
  const [botBoot, setBotBoot] = useState(100);
  const [joinCode, setJoinCode] = useState("");
  const [lobby, setLobby] = useState<any>(null);
  const [room, setRoom] = useState<Room | null>(null);
  const [showRules, setShowRules] = useState(false);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [toast, setToast] = useState("");
  const roomCodeRef = useRef<string | null>(null);
  const lastFeedRef = useRef(0);
  const landingDoneRef = useRef(false);
  roomCodeRef.current = room?.code ?? null;

  const refreshLobby = useCallback(async () => {
    try { const data = await api("/api/lobby"); setLobby(data); setMe(data.me); } catch { /* ignore */ }
  }, []);

  // Landing splash: brief, skippable, then username (or home if logged in).
  const finishLanding = useCallback((loggedIn: Me | null) => {
    if (landingDoneRef.current) return;
    landingDoneRef.current = true;
    setPhase(loggedIn ? "home" : "username");
  }, []);

  useEffect(() => {
    let meData: Me | null = null;
    const params = new URLSearchParams(window.location.search);
    const code = params.get("room");
    if (code) setJoinCode(code.toUpperCase());
    (async () => {
      try { meData = await api("/api/me"); setMe(meData); await refreshLobby(); } catch { /* not logged in */ }
    })();
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const t = setTimeout(() => finishLanding(meData), reduced ? 400 : 2300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Poll the room for sync (serverless has no websockets). Version-guarded so
  // an unchanged poll never re-renders or replays animations.
  useEffect(() => {
    if (!room) return;
    const t = setInterval(async () => {
      const code = roomCodeRef.current;
      if (!code) return;
      try {
        const data: Room = await api(`/api/rooms/${code}`);
        setRoom((prev) => (prev && data.version <= prev.version ? prev : data));
      } catch { /* transient */ }
    }, 900);
    const clock = setInterval(() => setNow(Date.now()), 250);
    return () => { clearInterval(t); clearInterval(clock); };
  }, [room?.code]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (me && phase === "home") { refreshLobby(); const t = setInterval(refreshLobby, 5000); return () => clearInterval(t); }
  }, [me?.id, phase, refreshLobby]); // eslint-disable-line react-hooks/exhaustive-deps

  // Toast for the newest table-feed event (admin grants, joins, results...).
  useEffect(() => {
    if (!room?.feed?.length) return;
    const latest = room.feed[room.feed.length - 1];
    if (latest.id > lastFeedRef.current) {
      const first = lastFeedRef.current === 0;
      lastFeedRef.current = latest.id;
      if (!first) {
        setToast(latest.text);
        const t = setTimeout(() => setToast(""), 3400);
        return () => clearTimeout(t);
      }
    }
  }, [room?.feed]);

  async function guard(fn: () => Promise<void>) {
    setError(""); setBusy(true);
    try { await fn(); } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }

  const submitUsername = () => guard(async () => {
    const name = username.trim();
    const data = await api("/api/auth/check", { username: name });
    if (!data.valid) throw new Error(data.error ?? "Please choose a valid username.");
    setUserExists(data.exists);
    setPhase("password");
  });

  const submitPassword = () => guard(async () => {
    const data = await api(`/api/auth/${userExists ? "login" : "register"}`, { username: username.trim(), password });
    setMe(data);
    setNotice(userExists ? `Welcome back, ${data.username}!` : "Welcome! 10,000 free coins added to your account.");
    setPhase("home");
    await refreshLobby();
    if (joinCode) setNotice(`Welcome, ${data.username}! You have an invite for room ${joinCode} — join it below.`);
  });

  const enterRoom = (data: Room) => { lastFeedRef.current = 0; setRoom(data); setPhase("table"); };
  const createRoom = () => guard(async () => enterRoom(await api("/api/rooms", { maxPlayers: mode, isPublic, boot })));
  const playBots = () => guard(async () => enterRoom(await api("/api/rooms", { mode: "bots", botCount, boot: botBoot })));
  const joinRoom = (code: string) => guard(async () => enterRoom(await api("/api/rooms", { joinCode: code })));
  const act = (type: string, payload: Record<string, unknown> = {}) => guard(async () => {
    if (!room) return;
    const actionId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const data: Room = await api(`/api/rooms/${room.code}/action`, { actionId, type, ...payload });
    setRoom((prev) => (prev && data.version < prev.version ? prev : data));
  });
  const leaveToHome = () => guard(async () => {
    if (room) { try { await api(`/api/rooms/${room.code}/action`, { actionId: `${Date.now()}-leave`, type: "leave" }); } catch { /* ignore */ } }
    setRoom(null); setPhase("home"); await refreshLobby();
  });
  const copyText = async (text: string, label: string) => {
    try { await navigator.clipboard.writeText(text); setNotice(label); }
    catch { setNotice(text); }
  };
  const inviteLink = room && typeof window !== "undefined" ? `${window.location.origin}/?room=${room.code}` : "";

  /* ---------- landing ---------- */
  if (phase === "landing") {
    return (
      <div className="landing" onClick={() => finishLanding(me)} role="button" aria-label="Skip intro">
        <Logo big />
        <div className="landing-tag">Play with friends · Play vs bots · 10,000 free coins</div>
        <div className="landing-skip">Tap anywhere to continue</div>
      </div>
    );
  }

  return (
    <div className="wrap">
      <div className="topbar">
        <button className="logo-mini" onClick={() => me && phase === "table" ? undefined : me && setPhase("home")} aria-label="Teen Patti home">
          <span className="logo-mini-cards">♠</span> Teen Patti
        </button>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          {me && <div className="pill">{me.username} · 🪙 <b>{fmt(room?.seats.find((s) => s.playerId === me.id)?.coins ?? me.coins)}</b></div>}
          <button className="btn ghost small" onClick={() => setShowRules(true)}>Rules</button>
          {me && <button className="btn ghost small" onClick={() => guard(async () => {
            await api("/api/auth/logout", {}); setMe(null); setRoom(null); setPassword(""); setPhase("username");
          })}>Log out</button>}
        </div>
      </div>

      {error && <div className="error">{error}</div>}
      {notice && phase !== "table" && <div className="notice">{notice}</div>}
      {toast && phase === "table" && <div className="toast" key={toast}>{toast}</div>}

      {/* ---------- username step ---------- */}
      {phase === "username" && (
        <div className="auth-screen">
          <Logo />
          <div className="card-panel auth-panel">
            <h2>What&apos;s your name, player?</h2>
            <p className="muted">Enter your username. New players get <b>10,000 free virtual coins</b>.</p>
            <label>Username</label>
            <input className="field big-field" value={username} autoFocus
              onChange={(e) => setUsername(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && username.trim().length >= 3 && submitUsername()}
              placeholder="e.g. shaikh" autoComplete="username" maxLength={20} />
            <button className="btn big-btn" disabled={busy || username.trim().length < 3} onClick={submitUsername}>
              Continue →
            </button>
            {joinCode && <p className="muted center">You have an invite for room <b>{joinCode}</b> — enter your name to join it.</p>}
          </div>
        </div>
      )}

      {/* ---------- password step ---------- */}
      {phase === "password" && (
        <div className="auth-screen">
          <Logo />
          <div className="card-panel auth-panel">
            <h2>{userExists ? `Welcome back, ${username.trim()}!` : `Nice to meet you, ${username.trim()}!`}</h2>
            <p className="muted">{userExists
              ? "Enter your password to continue to your table."
              : "Set a password to create your account and claim 10,000 free coins."}</p>
            <label>Password</label>
            <input className="field big-field" type="password" value={password} autoFocus
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && password.length >= 6 && submitPassword()}
              placeholder="At least 6 characters"
              autoComplete={userExists ? "current-password" : "new-password"} />
            <button className="btn big-btn" disabled={busy || password.length < 6} onClick={submitPassword}>
              {userExists ? "Log in & play" : "Create account & get 10,000 coins"}
            </button>
            <button className="btn ghost" style={{ width: "100%", marginTop: 10 }}
              onClick={() => { setPhase("username"); setPassword(""); }}>← Use a different username</button>
          </div>
        </div>
      )}

      {/* ---------- home ---------- */}
      {phase === "home" && me && (
        <div className="home-screen">
          <div className="home-hero">
            <Logo />
            <div className="pill hero-pill">🪙 <b>{fmt(me.coins)}</b> coins · {me.username}</div>
          </div>

          <div className="grid" style={{ alignItems: "start" }}>
            <div className="card-panel play-panel bots-panel">
              <h3>🤖 Play vs Bots</h3>
              <p className="muted">Instant practice table. Bots play blind, chaal, raise, pack and show — your coins won or lost are saved.</p>
              <label>Number of bots</label>
              <div className="mode-row">
                {[1, 2, 3].map((n) => (
                  <button key={n} className={`mode ${botCount === n ? "active" : ""}`} onClick={() => setBotCount(n)}>
                    {n} Bot{n > 1 ? "s" : ""}
                  </button>
                ))}
              </div>
              <label>Boot (coins)</label>
              <div className="mode-row wrap-row">
                {BOOTS.map((b) => (
                  <button key={b} className={`mode ${botBoot === b ? "active" : ""}`} onClick={() => setBotBoot(b)}>{b}</button>
                ))}
              </div>
              <button className="btn big-btn" disabled={busy} onClick={playBots}>▶ Play vs Bots</button>
            </div>

            <div className="card-panel play-panel">
              <h3>👥 Multiplayer with Friends</h3>
              <label>Players</label>
              <div className="mode-row">
                {[2, 3, 4].map((n) => (
                  <button key={n} className={`mode ${mode === n ? "active" : ""}`} onClick={() => setMode(n)}>
                    {n === 2 ? "1 vs 1" : `${n} Players`}
                  </button>
                ))}
              </div>
              <label>Room type</label>
              <div className="mode-row">
                <button className={`mode ${!isPublic ? "active" : ""}`} onClick={() => setIsPublic(false)}>🔒 Private (code)</button>
                <button className={`mode ${isPublic ? "active" : ""}`} onClick={() => setIsPublic(true)}>🌍 Public</button>
              </div>
              <label>Boot (coins)</label>
              <div className="mode-row wrap-row">
                {BOOTS.map((b) => (
                  <button key={b} className={`mode ${boot === b ? "active" : ""}`} onClick={() => setBoot(b)}>{b}</button>
                ))}
              </div>
              <p className="muted">You are the table admin: assign coins, add bots, kick players and control the table.</p>
              <button className="btn big-btn" disabled={busy} onClick={createRoom}>Create room</button>
              <hr className="sep" />
              <label>Join with a room code</label>
              <input className="field" value={joinCode} onChange={(e) => setJoinCode(e.target.value.toUpperCase())} placeholder="e.g. K7QX2P" maxLength={6} />
              <button className="btn ghost" style={{ width: "100%" }} disabled={busy || joinCode.length < 4} onClick={() => joinRoom(joinCode)}>Join room</button>
            </div>
          </div>

          <div className="grid" style={{ alignItems: "start", marginTop: 16 }}>
            <div className="card-panel">
              <h3 className="panel-title">Public rooms</h3>
              {(!lobby?.publicRooms?.length) && <p className="muted">No public rooms waiting right now. Create one above!</p>}
              {lobby?.publicRooms?.map((r: any) => (
                <div className="room-row" key={r.code}>
                  <div><b>{r.code}</b> · {r.seated}/{r.maxPlayers} players · admin {r.host}<br /><span className="muted">Boot {r.boot} coins</span></div>
                  <button className="btn small" disabled={busy} onClick={() => joinRoom(r.code)}>Join</button>
                </div>
              ))}
            </div>
            <div className="card-panel">
              <h3 className="panel-title">Leaderboard</h3>
              <table className="lb"><tbody>
                {lobby?.leaderboard?.map((p: any, i: number) => (
                  <tr key={p.username}><td>{i + 1}. {p.username}</td><td style={{ textAlign: "right" }}>🪙 {fmt(p.coins)}</td></tr>
                ))}
              </tbody></table>
              {lobby?.history?.length > 0 && <>
                <h3 className="panel-title" style={{ marginTop: 18 }}>Your recent coin history</h3>
                <table className="lb"><tbody>
                  {lobby.history.slice(0, 8).map((h: any, i: number) => (
                    <tr key={i}>
                      <td className="muted">{h.reason.replaceAll("_", " ")}{h.room ? ` · ${h.room}` : ""}</td>
                      <td style={{ textAlign: "right", color: h.amount >= 0 ? "#7be495" : "#ff9d9d" }}>
                        {h.amount >= 0 ? "+" : ""}{fmt(h.amount)}
                      </td>
                    </tr>
                  ))}
                </tbody></table>
              </>}
            </div>
          </div>
        </div>
      )}

      {/* ---------- table ---------- */}
      {phase === "table" && me && room && (
        <Table room={room} me={me} busy={busy} now={now} act={act} leave={leaveToHome}
          copyText={copyText} inviteLink={inviteLink} />
      )}

      {showRules && (
        <div className="modal-back" onClick={() => setShowRules(false)}>
          <div className="card-panel modal" onClick={(e) => e.stopPropagation()}>
            <h3>How to play Teen Patti</h3>
            <p>Every player gets 3 cards. Everyone pays the <b>boot</b> into the pot. Play <b>blind</b> (half price, without seeing your cards) or <b>see</b> your cards and play <b>chaal</b> (full price). <b>Raise</b> doubles the chaal. <b>Pack</b> to fold. With two players left, ask for a <b>show</b>; with more, a seen player can ask the previous seen player for a <b>side show</b> (loser packs; on a tie the asker packs). You have 30 seconds per turn.</p>
            <p>The <b>table admin</b> (room creator) can assign coins to all players or one player, change the boot, add/remove bots, kick players, lock the room, reset a round with refunds, and transfer admin.</p>
            <h3>Hand rankings (highest first)</h3>
            <ol>
              <li><b>Trail</b> — three of a kind (A-A-A is highest)</li>
              <li><b>Pure Sequence</b> — consecutive, same suit (A-K-Q highest, then A-2-3)</li>
              <li><b>Sequence</b> — consecutive, mixed suits</li>
              <li><b>Colour</b> — three of the same suit</li>
              <li><b>Pair</b> — two of a kind</li>
              <li><b>High Card</b> — highest card wins</li>
            </ol>
            <p className="muted">Virtual coins only — no real money. New players get 10,000 coins once; your balance is saved between visits.</p>
            <button className="btn" onClick={() => setShowRules(false)}>Got it</button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------------- game table ---------------- */
function Table({ room, me, busy, now, act, leave, copyText, inviteLink }: any) {
  const [showAdmin, setShowAdmin] = useState(false);
  const mySeat: Seat | undefined = room.seats.find((s: Seat) => s.playerId === me.id);
  const seated = room.seats.filter((s: Seat) => !s.left);
  const activeCount = room.seats.filter((s: Seat) => !s.packed && !s.left).length;
  const myTurn = room.status === "playing" && mySeat?.isTurn && !mySeat.packed;
  const chaal = room.currentChaal;
  const myAmount = mySeat?.seen ? chaal : Math.ceil(chaal / 2);
  const secondsLeft = room.turnDeadline
    ? Math.max(0, Math.ceil((room.turnDeadline - (now - (Date.now() - room.serverNow))) / 1000)) : null;
  const full = seated.length >= room.maxPlayers;
  const isAdmin = room.isAdmin;
  const potAmount = room.status === "finished" ? room.lastPot : room.pot;

  return (
    <div className="table-screen">
      <div className="table">
        <div className="table-rim-text">TEEN PATTI</div>
        <div className="pot">
          <div className="sub">
            {room.mode === "bots" ? "Bot table" : room.isPublic ? "Public room" : "Private room"}
            {room.locked ? " · 🔒 Locked" : ""} · {room.code}
          </div>
          <div className="sub">{room.status === "waiting" ? "Waiting room" : `Round ${room.round} · Pot`}</div>
          <div className="pot-row">
            <Chips amount={potAmount} label={`Pot ${fmt(potAmount)}`} />
            <div className="amount">🪙 {fmt(potAmount)}</div>
          </div>
          <div className="sub">
            Boot {room.boot}{room.nextBoot ? ` → ${room.nextBoot} next round` : ""} · Chaal {chaal} · Blind {Math.ceil(chaal / 2)}
          </div>
          {room.status === "playing" && secondsLeft !== null && (
            <div className="timerbar"><div style={{ width: `${Math.min(100, (secondsLeft / 30) * 100)}%` }} /></div>
          )}
        </div>

        {room.status === "finished" && room.winnerIds.length > 0 && (
          <div className="winner-banner" key={`win-${room.round}`}>
            👑 {room.seats.filter((s: Seat) => room.winnerIds.includes(s.playerId)).map((s: Seat) => s.username).join(" & ")}
            {" "}wins {fmt(room.lastPot)} coins!
          </div>
        )}

        <div className="seats">
          {room.seats.map((seat: Seat, seatIdx: number) => {
            const isMe = seat.playerId === me.id;
            const winner = room.winnerIds.includes(seat.playerId);
            return (
              <div key={seat.playerId}
                className={`seat ${seat.isTurn ? "turn" : ""} ${winner ? "winner" : ""} ${seat.packed ? "packed" : ""} ${isMe ? "me" : ""}`}>
                {winner && <div className="crown">👑</div>}
                <div className={`avatar ${seat.isBot ? "bot" : ""}`}>{seat.isBot ? "🤖" : seat.username.slice(0, 1).toUpperCase()}</div>
                <div className="name">{seat.username}{isMe ? " (you)" : ""}</div>
                <div className="coins">🪙 {fmt(seat.coins)}</div>
                <div className="badges">
                  {seat.isAdmin && <span className="badge admin">★ Admin</span>}
                  {seat.isBot && <span className="badge bot-badge">Bot</span>}
                  {seat.isDealer && room.status !== "waiting" && <span className="badge">Dealer</span>}
                  {room.status === "playing" && !seat.packed && !seat.left &&
                    <span className={`badge ${seat.seen ? "" : "blind"}`}>{seat.seen ? "Seen" : "Blind"}</span>}
                  {seat.packed && !seat.left && <span className="badge">Packed</span>}
                  {seat.left && <span className="badge">Left</span>}
                  {seat.allIn && !seat.packed && <span className="badge">All-in</span>}
                  {seat.isTurn && <span className="badge turn-badge">{isMe ? "Your turn" : "Playing"}{secondsLeft !== null ? ` · ${secondsLeft}s` : ""}</span>}
                </div>
                <div className={`hand ${isMe && seat.seen ? "flip-in" : ""}`} key={`${room.round}-${seat.playerId}-${isMe && seat.seen ? "seen" : "blind"}`}>
                  {seat.cards.length === 0
                    ? <span className="muted">Waiting…</span>
                    : seat.cards.map((c: CardT, i: number) => (
                        <PlayingCard key={`${room.round}-${i}`} card={c} faceDown={!c}
                          delay={seatIdx * 0.12 + i * 0.09} />
                      ))}
                </div>
                {seat.handName && <div className="hand-name">{seat.handName}</div>}
                {seat.contribution > 0 && room.status !== "waiting" && (
                  <div className="bet-row"><Chips amount={seat.contribution} /><span className="muted">bet {fmt(seat.contribution)}</span></div>
                )}
              </div>
            );
          })}
          {Array.from({ length: Math.max(0, room.maxPlayers - seated.length) }).map((_, i) => (
            <div key={`empty-${i}`} className="seat empty">
              <div className="avatar ghost-avatar">?</div>
              <div className="name">Empty seat</div>
              <div className="muted">Waiting for a friend…</div>
              {isAdmin && room.status !== "playing" && (
                <button className="btn ghost small" disabled={busy} onClick={() => act("admin_add_bot")}>+ Add bot</button>
              )}
            </div>
          ))}
        </div>
        <div className="message" key={room.message}>{room.message}</div>
      </div>

      {room.feed?.length > 0 && (
        <div className="feed">
          {[...room.feed].slice(-4).reverse().map((f: any) => <div key={f.id} className="feed-item">{f.text}</div>)}
        </div>
      )}

      {room.status === "waiting" && (
        <div className="card-panel center" style={{ marginTop: 16 }}>
          <div className="muted">Share this room code or invite link with your friends</div>
          <div className="code-big">{room.code}</div>
          <div className="controls">
            <button className="btn ghost" onClick={() => copyText(room.code, "Room code copied!")}>Copy code</button>
            <button className="btn ghost" onClick={() => copyText(inviteLink, "Invite link copied — send it to your friends!")}>Copy invite link</button>
            {isAdmin
              ? <button className="btn" disabled={busy || !full} onClick={() => act("start")}>
                  {full ? "▶ Start game" : `Waiting for players (${seated.length}/${room.maxPlayers})`}
                </button>
              : <span className="muted">{full ? "Waiting for the admin to start…" : `Waiting for players (${seated.length}/${room.maxPlayers})…`}</span>}
          </div>
        </div>
      )}

      {room.status === "playing" && mySeat && !mySeat.packed && !mySeat.left && (
        <div className="controls action-bar">
          {!mySeat.seen && <button className="btn see-btn" disabled={busy} onClick={() => act("see")}>👁 See cards</button>}
          {myTurn && <>
            <button className="btn" disabled={busy} onClick={() => act("chaal")}>{mySeat.seen ? "Chaal" : "Blind"} · {fmt(myAmount)}</button>
            <button className="btn" disabled={busy || chaal >= 1600} onClick={() => act("raise")}>Raise ×2</button>
            {activeCount === 2 && <button className="btn" disabled={busy} onClick={() => act("show")}>Show · {fmt(myAmount)}</button>}
            {activeCount > 2 && mySeat.seen && <button className="btn ghost" disabled={busy} onClick={() => act("sideshow")}>Side show</button>}
            <button className="btn danger" disabled={busy} onClick={() => act("pack")}>Pack</button>
          </>}
          {!myTurn && <span className="muted">Waiting for {room.seats.find((s: Seat) => s.isTurn)?.username ?? "…"} to play…</span>}
        </div>
      )}
      {room.status === "playing" && mySeat?.packed && !mySeat.left &&
        <p className="center muted">You packed this round. Watching the table…</p>}

      {room.status === "finished" && (
        <div className="controls">
          {isAdmin
            ? <button className="btn" disabled={busy || !full} onClick={() => act("start")}>
                {full ? "▶ Play next round" : `Waiting for players (${seated.length}/${room.maxPlayers})`}
              </button>
            : <span className="muted">Waiting for the admin to start the next round…</span>}
        </div>
      )}

      <div className="controls">
        {isAdmin && (
          <button className="btn admin-btn" disabled={busy} onClick={() => setShowAdmin((v) => !v)}>
            ★ Admin panel {showAdmin ? "▲" : "▼"}
          </button>
        )}
        <button className="btn ghost small" disabled={busy} onClick={leave}>Leave table</button>
        {room.mode !== "bots" && (
          <button className="btn ghost small" onClick={() => copyText(inviteLink, "Invite link copied!")}>Copy invite link</button>
        )}
      </div>

      {isAdmin && showAdmin && <AdminPanel room={room} me={me} busy={busy} act={act} />}
    </div>
  );
}

/* ---------------- admin panel (room creator only) ---------------- */
function AdminPanel({ room, me, busy, act }: any) {
  const [grantAll, setGrantAll] = useState(1000);
  const [grantTarget, setGrantTarget] = useState("");
  const [grantOne, setGrantOne] = useState(1000);
  const [bootChoice, setBootChoice] = useState(room.nextBoot ?? room.boot);
  const seated: Seat[] = room.seats.filter((s: Seat) => !s.left);
  const others = seated.filter((s) => s.playerId !== me.id);
  const targetId = grantTarget || seated[0]?.playerId || "";

  return (
    <div className="card-panel admin-panel">
      <h3>★ Admin panel <span className="muted">(only you can see this)</span></h3>

      <div className="admin-section">
        <h4>🪙 Assign coins to ALL players</h4>
        <div className="mode-row wrap-row">
          {[100, 500, 1000, 5000, 10000].map((n) => (
            <button key={n} className={`mode ${grantAll === n ? "active" : ""}`} onClick={() => setGrantAll(n)}>{fmt(n)}</button>
          ))}
        </div>
        <div className="admin-row">
          <input className="field" type="number" min={10} max={50000} value={grantAll}
            onChange={(e) => setGrantAll(Number(e.target.value))} aria-label="Coins for all players" />
          <button className="btn" disabled={busy} onClick={() => act("admin_grant_all", { amount: grantAll })}>
            Give {fmt(grantAll || 0)} to everyone
          </button>
        </div>
      </div>

      <div className="admin-section">
        <h4>🪙 Assign coins to one player</h4>
        <div className="admin-row">
          <select className="field" value={targetId} onChange={(e) => setGrantTarget(e.target.value)} aria-label="Player">
            {seated.map((s) => <option key={s.playerId} value={s.playerId}>{s.username}{s.isBot ? " (bot)" : ""} — {fmt(s.coins)}</option>)}
          </select>
          <input className="field" type="number" min={10} max={50000} value={grantOne}
            onChange={(e) => setGrantOne(Number(e.target.value))} aria-label="Coins for player" />
          <button className="btn" disabled={busy || !targetId}
            onClick={() => act("admin_grant_player", { amount: grantOne, targetId })}>Give coins</button>
        </div>
      </div>

      <div className="admin-section">
        <h4>⚙ Table options</h4>
        <div className="admin-row">
          <span>Boot{room.status === "playing" ? " (next round)" : ""}:</span>
          <select className="field slim" value={bootChoice} onChange={(e) => setBootChoice(Number(e.target.value))} aria-label="Boot amount">
            {BOOTS.map((b) => <option key={b} value={b}>{b} coins</option>)}
          </select>
          <button className="btn ghost" disabled={busy} onClick={() => act("admin_set_boot", { amount: bootChoice })}>Set boot</button>
        </div>
        <div className="controls" style={{ justifyContent: "flex-start" }}>
          <button className="btn ghost small" disabled={busy || room.status === "playing" || seated.length >= room.maxPlayers}
            onClick={() => act("admin_add_bot")}>🤖 Add bot</button>
          <button className="btn ghost small" disabled={busy || !seated.some((s) => s.isBot)}
            onClick={() => act("admin_remove_bot", {})}>Remove bot</button>
          <button className="btn ghost small" disabled={busy}
            onClick={() => act("admin_set_public", { isPublic: !room.isPublic })}>
            {room.isPublic ? "🔒 Make private" : "🌍 Make public"}
          </button>
          <button className="btn ghost small" disabled={busy}
            onClick={() => act("admin_set_locked", { locked: !room.locked })}>
            {room.locked ? "🔓 Unlock room" : "🔒 Lock room"}
          </button>
          <button className="btn danger small" disabled={busy}
            onClick={() => { if (window.confirm("Reset this round? All bets will be refunded.")) act("admin_reset_round", {}); }}>
            Reset round (refund)
          </button>
        </div>
      </div>

      {others.length > 0 && (
        <div className="admin-section">
          <h4>👥 Players</h4>
          {others.map((s) => (
            <div className="room-row" key={s.playerId}>
              <div>{s.isBot ? "🤖 " : ""}<b>{s.username}</b> · 🪙 {fmt(s.coins)}{s.packed && room.status === "playing" ? " · packed" : ""}</div>
              <div style={{ display: "flex", gap: 8 }}>
                {!s.isBot && (
                  <button className="btn ghost small" disabled={busy}
                    onClick={() => { if (window.confirm(`Make ${s.username} the table admin?`)) act("admin_transfer", { targetId: s.playerId }); }}>
                    Make admin
                  </button>
                )}
                <button className="btn danger small" disabled={busy}
                  onClick={() => { if (window.confirm(`Remove ${s.username} from the table?`)) act(s.isBot ? "admin_remove_bot" : "admin_kick", { targetId: s.playerId }); }}>
                  {s.isBot ? "Remove bot" : "Kick"}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      <p className="muted">Coin grants are recorded in every player&apos;s coin history. Max 50,000 coins per grant.</p>
    </div>
  );
}
