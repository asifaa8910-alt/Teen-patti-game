"use client";
import { useCallback, useEffect, useRef, useState } from "react";

type CardT = { rank: number; suit: string } | null;
interface Seat {
  playerId: string; username: string; coins: number; seen: boolean; packed: boolean;
  allIn: boolean; left: boolean; sittingOut?: boolean; contribution: number; isDealer: boolean; isTurn: boolean;
  isBot: boolean; isAdmin: boolean; handName: string | null; cards: CardT[];
}
interface Room {
  code: string; maxPlayers: number; isPublic: boolean; hostId: string; status: string;
  pot: number; lastPot: number; boot: number; nextBoot: number | null; locked: boolean;
  mode: string; isAdmin: boolean; currentChaal: number; round: number;
  turnDeadline: number | null; winnerIds: string[]; winnerHand?: string | null;
  roundEndedAt?: number | null; nextRoundAt?: number | null;
  message: string; version: number;
  pendingSideShow?: { fromId: string; toId: string; fromUsername: string; toUsername: string; expiresAt: number } | null;
  sideShowReveal?: {
    targetId: string; targetUsername: string; targetCards: CardT[];
    targetHandName: string; winnerId: string; loserId: string; at: number;
  } | null;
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
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000); // 10s timeout
  let res: Response;
  try {
    res = await fetch(path, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
  } catch (e: any) {
    if (e?.name === "AbortError")
      throw new Error("The server is taking too long. Check your connection and try again.");
    throw new Error("Network problem. Check your connection and try again.");
  } finally {
    clearTimeout(timer);
  }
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


/* One labelled row of mutually-exclusive choices (bots/players/boot). */
function ChoiceRow({ label, options, value, onPick, wrap = false }: {
  label: string; options: { value: number; text: string }[];
  value: number; onPick: (n: number) => void; wrap?: boolean;
}) {
  return (<>
    <label>{label}</label>
    <div className={`mode-row ${wrap ? "wrap-row" : ""}`}>
      {options.map((o) => (
        <button key={o.value} className={`mode ${value === o.value ? "active" : ""}`}
          onClick={() => onPick(o.value)}>{o.text}</button>
      ))}
    </div>
  </>);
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
  const [joinCode, setJoinCode] = useState("");
  const [lobby, setLobby] = useState<any>(null);
  const [room, setRoom] = useState<Room | null>(null);
  const [showRules, setShowRules] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [playTab, setPlayTab] = useState<"bots" | "multi">("multi");
  const [openSection, setOpenSection] = useState<string | null>(null);
  // Optimistic UI (visual only): flip/dim instantly, server reconciles.
  const [optimistic, setOptimistic] = useState<{ seen?: boolean; packed?: boolean }>({});
  const [busy, setBusy] = useState(false);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [toast, setToast] = useState("");
  const roomCodeRef = useRef<string | null>(null);
  const roomRef = useRef<Room | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollInFlightRef = useRef(false);
  const pollQueuedRef = useRef(false);
  const pollFailsRef = useRef(0);
  const pendingRef = useRef<string | null>(null);
  const serverOffsetRef = useRef(0); // serverNow - clientNow, for timers
  const lastFeedRef = useRef(0);
  const landingDoneRef = useRef(false);
  roomCodeRef.current = room?.code ?? null;
  roomRef.current = room;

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

  // Accept a room payload without ever rolling back to a stale poll that
  // raced a newer action response. serverNow always refreshes the clock
  // offset used for turn/next-round countdowns.
  const acceptRoom = useCallback((data: Room, force = false) => {
    if (data.serverNow) serverOffsetRef.current = data.serverNow - Date.now();
    setRoom((prev) => {
      if (!prev || prev.code !== data.code) return data;
      if (data.version > prev.version || (force && data.version >= prev.version)) return data;
      return prev;
    });
  }, []);

  const pollRoom = useCallback(async () => {
    const code = roomCodeRef.current;
    if (!code || document.visibilityState === "hidden") return;
    if (pollInFlightRef.current) { pollQueuedRef.current = true; return; }
    pollInFlightRef.current = true;
    try {
      const data: Room = await api(`/api/rooms/${code}`);
      pollFailsRef.current = 0;
      acceptRoom(data);
    } catch {
      pollFailsRef.current += 1;
      if (pollFailsRef.current === 3) setToast("Connection slow — reconnecting…");
    } finally {
      pollInFlightRef.current = false;
      if (pollQueuedRef.current) { pollQueuedRef.current = false; void pollRoom(); }
    }
  }, [acceptRoom]);

  const schedulePoll = useCallback((delay?: number) => {
    if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
    const status = roomRef.current?.status;
    const base = delay ?? (status === "playing" || status === "finished" ? 450 : 1800);
    const backoff = Math.min(2000, pollFailsRef.current * 500);
    pollTimerRef.current = setTimeout(async () => {
      await pollRoom();
      if (roomCodeRef.current) schedulePoll();
    }, base + backoff);
  }, [pollRoom]);

  // Adaptive polling: ~450ms in a round, slower while waiting, paused when
  // the tab is hidden, instant resync on focus/visibility return.
  useEffect(() => {
    if (!room?.code) return;
    schedulePoll(0);
    const clock = setInterval(() => setNow(Date.now()), 250);
    const onVisible = () => {
      if (document.visibilityState === "visible") { void pollRoom(); schedulePoll(); }
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    window.addEventListener("online", onVisible);
    return () => {
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
      clearInterval(clock);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      window.removeEventListener("online", onVisible);
    };
  }, [room?.code, pollRoom, schedulePoll]); // eslint-disable-line react-hooks/exhaustive-deps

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

  const enterRoom = (data: Room) => {
    lastFeedRef.current = 0;
    if (data.serverNow) serverOffsetRef.current = data.serverNow - Date.now();
    setRoom(data); setPhase("table");
  };
  const createRoom = () => guard(async () => enterRoom(await api("/api/rooms", { maxPlayers: mode, isPublic, boot })));
  const playBots = () => guard(async () => enterRoom(await api("/api/rooms", { mode: "bots", botCount, boot })));
  const joinRoom = (code: string) => guard(async () => enterRoom(await api("/api/rooms", { joinCode: code })));
  const act = async (type: string, payload: Record<string, unknown> = {}) => {
    const current = roomRef.current;
    if (!current || pendingRef.current) return; // double-tap guard (sync)
    pendingRef.current = type;
    setPendingAction(type);
    setError("");
    // Instant feel: flip/dim immediately; coins/pot wait for the server.
    if (type === "see") setOptimistic({ seen: true });
    if (type === "pack") setOptimistic({ packed: true });
    try {
      const actionId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const data: Room = await api(`/api/rooms/${current.code}/action`, { actionId, type, ...payload });
      acceptRoom(data, true);
    } catch (e: any) {
      setError(e.message);
      void pollRoom(); // resync after a rejected/stale action
    } finally {
      pendingRef.current = null;
      setPendingAction(null);
      setOptimistic({});
      schedulePoll(300); // catch bot replies / next-round promptly
    }
  };
  const leaveToHome = () => guard(async () => {
    if (room) { try { await api(`/api/rooms/${room.code}/action`, { actionId: `${Date.now()}-leave`, type: "leave" }); } catch { /* ignore */ } }
    setRoom(null); setPhase("home"); await refreshLobby();
  });
  const copyText = async (text: string, label: string) => {
    try { await navigator.clipboard.writeText(text); setNotice(label); }
    catch { setNotice(text); }
  };
  const openHomeSection = (section: string) => {
    setMenuOpen(false); setPhase("home"); setOpenSection(section);
    setTimeout(() => document.getElementById(`home-${section}`)?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
  };
  const logout = () => guard(async () => {
    setMenuOpen(false);
    await api("/api/auth/logout", {}); setMe(null); setRoom(null); setPassword(""); setPhase("username");
  });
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

  const inGame = phase === "table" && room && room.status !== "waiting";
  return (
    <div className={`wrap ${inGame ? "wrap-game" : ""}`}>
      {!inGame && (<nav className="navbar">
        <button className="logo-mini" onClick={() => { if (me && phase !== "table") setPhase("home"); }} aria-label="Teen Patti home">
          <span className="logo-mini-cards">♠</span> Teen Patti
        </button>
        <div className="navbar-right">
          {me && <div className="pill coin-pill">🪙 <b>{fmt(room?.seats.find((s) => s.playerId === me.id)?.coins ?? me.coins)}</b></div>}
          {me ? (
            <div className="menu-wrap">
              <button className="btn ghost small menu-btn" aria-haspopup="menu" aria-expanded={menuOpen}
                onClick={() => setMenuOpen((v) => !v)}>
                <span className="menu-avatar">{me.username.slice(0, 1).toUpperCase()}</span>
                <span className="menu-name">{me.username}</span> ▾
              </button>
              {menuOpen && (
                <>
                  <div className="menu-backdrop" onClick={() => setMenuOpen(false)} />
                  <div className="menu-dropdown" role="menu">
                    <button role="menuitem" onClick={() => openHomeSection("profile")}>👤 Profile</button>
                    <button role="menuitem" onClick={() => openHomeSection("history")}>🧾 Coin history</button>
                    <button role="menuitem" onClick={() => openHomeSection("leaderboard")}>🏆 Leaderboard</button>
                    <button role="menuitem" onClick={() => openHomeSection("public")}>🌍 Public rooms</button>
                    <button role="menuitem" onClick={() => { setMenuOpen(false); setShowRules(true); }}>📖 How to play</button>
                    <button role="menuitem" className="menu-danger" onClick={logout}>Log out</button>
                  </div>
                </>
              )}
            </div>
          ) : (
            <button className="btn ghost small" onClick={() => setShowRules(true)}>Rules</button>
          )}
        </div>
      </nav>)}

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
          <div className="home-hero compact">
            <div className="home-hero-title">Welcome, {me.username} 👋</div>
            <div className="muted">Pick a table — bots for practice, or friends for the real game.</div>
          </div>

          <div className="play-tabs" role="tablist" aria-label="Choose how to play">
            <button role="tab" aria-selected={playTab === "multi"}
              className={`play-tab ${playTab === "multi" ? "active" : ""}`} onClick={() => setPlayTab("multi")}>
              👥 Multiplayer
            </button>
            <button role="tab" aria-selected={playTab === "bots"}
              className={`play-tab ${playTab === "bots" ? "active" : ""}`} onClick={() => setPlayTab("bots")}>
              🤖 Play vs Bots
            </button>
          </div>

          {playTab === "bots" ? (
            <div className="card-panel play-panel bots-panel">
              <h3>🤖 Play vs Bots</h3>
              <p className="muted compact-note">Instant practice table — coins won or lost are saved.</p>
              <ChoiceRow label="Number of bots" value={botCount} onPick={setBotCount}
                options={[1, 2, 3].map((n) => ({ value: n, text: `${n} Bot${n > 1 ? "s" : ""}` }))} />
              <ChoiceRow label="Boot (coins)" value={boot} onPick={setBoot} wrap
                options={BOOTS.map((b) => ({ value: b, text: String(b) }))} />
              <button className="btn big-btn" disabled={busy} onClick={playBots}>▶ Play vs Bots</button>
            </div>
          ) : (
            <div className="card-panel play-panel">
              <h3>👥 Multiplayer with Friends</h3>
              <ChoiceRow label="Players" value={mode} onPick={setMode}
                options={[2, 3, 4].map((n) => ({ value: n, text: n === 2 ? "1 vs 1" : `${n} Players` }))} />
              <label>Room type</label>
              <div className="mode-row">
                <button className={`mode ${!isPublic ? "active" : ""}`} onClick={() => setIsPublic(false)}>🔒 Private (code)</button>
                <button className={`mode ${isPublic ? "active" : ""}`} onClick={() => setIsPublic(true)}>🌍 Public</button>
              </div>
              <ChoiceRow label="Boot (coins)" value={boot} onPick={setBoot} wrap
                options={BOOTS.map((b) => ({ value: b, text: String(b) }))} />
              <p className="muted compact-note">You are the admin: assign coins &amp; control the table.</p>
              <button className="btn big-btn" disabled={busy} onClick={createRoom}>Create room</button>
              <hr className="sep" />
              <label>Join with a room code</label>
              <div className="join-row">
                <input className="field" value={joinCode} onChange={(e) => setJoinCode(e.target.value.toUpperCase())} placeholder="e.g. K7QX2P" maxLength={6} />
                <button className="btn" disabled={busy || joinCode.length < 4} onClick={() => joinRoom(joinCode)}>Join</button>
              </div>
            </div>
          )}

          {/* Collapsible sections — collapsed by default to keep home clean */}
          <Accordion id="home-public" title="🌍 Public rooms" open={openSection === "public"}
            onToggle={() => setOpenSection(openSection === "public" ? null : "public")}>
            {!lobby ? <SkeletonRows /> : (<>
              {(!lobby?.publicRooms?.length) && <p className="muted">No public rooms waiting right now. Create one above!</p>}
              {lobby?.publicRooms?.map((r: any) => (
                <div className="room-row" key={r.code}>
                  <div><b>{r.code}</b> · {r.seated}/{r.maxPlayers} players · admin {r.host}<br /><span className="muted">Boot {r.boot} coins</span></div>
                  <button className="btn small" disabled={busy} onClick={() => joinRoom(r.code)}>Join</button>
                </div>
              ))}
            </>)}
          </Accordion>

          <Accordion id="home-leaderboard" title="🏆 Leaderboard" open={openSection === "leaderboard"}
            onToggle={() => setOpenSection(openSection === "leaderboard" ? null : "leaderboard")}>
            {!lobby ? <SkeletonRows /> : (
              <table className="lb"><tbody>
                {lobby?.leaderboard?.map((p: any, i: number) => (
                  <tr key={p.username}><td>{i + 1}. {p.username}</td><td style={{ textAlign: "right" }}>🪙 {fmt(p.coins)}</td></tr>
                ))}
              </tbody></table>
            )}
          </Accordion>

          <Accordion id="home-history" title="🧾 Your recent coin history" open={openSection === "history"}
            onToggle={() => setOpenSection(openSection === "history" ? null : "history")}>
            {!lobby ? <SkeletonRows /> : lobby?.history?.length ? (
              <table className="lb"><tbody>
                {lobby.history.slice(0, 12).map((h: any, i: number) => (
                  <tr key={i}>
                    <td className="muted">{h.reason.replaceAll("_", " ")}{h.room ? ` · ${h.room}` : ""}</td>
                    <td style={{ textAlign: "right", color: h.amount >= 0 ? "#7be495" : "#ff9d9d" }}>
                      {h.amount >= 0 ? "+" : ""}{fmt(h.amount)}
                    </td>
                  </tr>
                ))}
              </tbody></table>
            ) : <p className="muted">No coin movements yet. Play a round!</p>}
          </Accordion>

          <Accordion id="home-profile" title="👤 Profile" open={openSection === "profile"}
            onToggle={() => setOpenSection(openSection === "profile" ? null : "profile")}>
            <div className="room-row"><div>Username</div><b>{me.username}</b></div>
            <div className="room-row"><div>Coin balance</div><b>🪙 {fmt(me.coins)}</b></div>
            <p className="muted">Virtual coins only — no real money. Your balance is saved between visits.</p>
            <button className="btn ghost" onClick={logout}>Log out</button>
          </Accordion>

          <Accordion id="home-rules" title="📖 How to play" open={openSection === "rules"}
            onToggle={() => setOpenSection(openSection === "rules" ? null : "rules")}>
            <p className="muted">Every player gets 3 cards. Pay the boot, play blind (half price) or see your cards and play chaal. Raise doubles, pack folds, show decides between the last two. Side show: the beside player can accept or decline; if accepted, only you see their cards and the loser packs. Best hand: Trail &gt; Pure Sequence &gt; Sequence &gt; Colour &gt; Pair &gt; High Card.</p>
            <button className="btn ghost" onClick={() => setShowRules(true)}>Full rules &amp; hand rankings</button>
          </Accordion>
        </div>
      )}

      {/* ---------- table ---------- */}
      {phase === "table" && me && room && (
        <Table room={room} me={me} busy={busy} pendingAction={pendingAction} now={now}
          serverOffset={serverOffsetRef.current} act={act} leave={leaveToHome}
          copyText={copyText} inviteLink={inviteLink} optimistic={optimistic}
          onRules={() => setShowRules(true)} />
      )}

      {showRules && (
        <div className="modal-back" onClick={() => setShowRules(false)}>
          <div className="card-panel modal" onClick={(e) => e.stopPropagation()}>
            <h3>How to play Teen Patti</h3>
            <p>Every player gets 3 cards. Everyone pays the <b>boot</b> into the pot. Play <b>blind</b> (half price, without seeing your cards) or <b>see</b> your cards and play <b>chaal</b> (full price). <b>Raise</b> doubles the chaal. <b>Pack</b> to fold. With two players left, ask for a <b>show</b>; with more, a seen player can request a <b>side show</b> from the previous seen player. That player can <b>accept or decline</b> (15 seconds). If they decline, nothing happens and the asker plays on. If they accept, the asker pays the chaal, only the asker sees the beside player&apos;s cards, and the loser packs (on a tie the asker packs). You have 30 seconds per turn.</p>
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


/* ---------------- collapsible home section + skeleton loader ---------------- */
function Accordion({ id, title, open, onToggle, children }: any) {
  return (
    <section className="accordion" id={id}>
      <button className="accordion-head" aria-expanded={open} onClick={onToggle}>
        <span>{title}</span><span className="accordion-chevron">{open ? "▲" : "▼"}</span>
      </button>
      {open && <div className="accordion-body">{children}</div>}
    </section>
  );
}
function SkeletonRows() {
  return (
    <div className="skeleton-wrap" aria-label="Loading">
      {[0, 1, 2].map((i) => (
        <div className="skeleton-row" key={i}>
          <span className="skeleton-bar wide" /><span className="skeleton-bar narrow" />
        </div>
      ))}
    </div>
  );
}

/* ---------------- game table (red oval arena) ---------------- */
const POT_LIMIT = 20000; // mirrors lib/config.ts
const MAX_BET = 1600; // seen-chaal cap, mirrors lib/config.ts maxChaal

function Table({ room, me, busy, pendingAction, now, serverOffset, act, leave, copyText, inviteLink, optimistic, onRules }: any) {
  const [showAdmin, setShowAdmin] = useState(false);
  const [dismissedRevealAt, setDismissedRevealAt] = useState(0);
  const mySeat: Seat | undefined = room.seats.find((s: Seat) => s.playerId === me.id);
  const seated = room.seats.filter((s: Seat) => !s.left);
  const activeCount = room.seats.filter((s: Seat) => !s.packed && !s.left).length;
  const mySeen = Boolean(mySeat?.seen || optimistic?.seen);
  const myPacked = Boolean(mySeat?.packed || optimistic?.packed);
  const myTurn = room.status === "playing" && mySeat?.isTurn && !myPacked && !mySeat?.sittingOut;
  const chaal = room.currentChaal;
  const myAmount = mySeen ? chaal : Math.ceil(chaal / 2);
  const raised = Math.min(chaal * 2, MAX_BET);
  const raiseAmount = mySeen ? raised : Math.ceil(raised / 2);
  const skew = -(serverOffset ?? (room.serverNow - Date.now()));
  const secondsLeft = room.turnDeadline
    ? Math.max(0, Math.ceil((room.turnDeadline - (now - skew)) / 1000)) : null;
  const nextRoundIn = room.nextRoundAt
    ? Math.max(0, Math.ceil((room.nextRoundAt - (now - skew)) / 1000)) : null;
  const full = seated.length >= room.maxPlayers;
  const isAdmin = room.isAdmin;
  const potAmount = room.status === "finished" ? room.lastPot : room.pot;
  const actBusy = Boolean(pendingAction);
  const pendingSS = room.pendingSideShow ?? null;
  const ssForMe = pendingSS?.toId === me.id;
  const ssByMe = pendingSS?.fromId === me.id;
  const ssSeconds = pendingSS
    ? Math.max(0, Math.ceil((pendingSS.expiresAt - (now - skew)) / 1000)) : null;
  const reveal = room.sideShowReveal && room.sideShowReveal.at !== dismissedRevealAt ? room.sideShowReveal : null;
  const winners: Seat[] = room.seats.filter((s: Seat) => room.winnerIds.includes(s.playerId));
  const winnerCards = winners.flatMap((w) => w.cards.filter(Boolean) as { rank: number; suit: string }[]);

  // Opponents around the oval; I sit bottom-centre. Empty seats only show
  // in the waiting room — during a round they are unnecessary clutter.
  const opponents = room.seats.filter((s: Seat) => s.playerId !== me.id && !s.left);
  const emptyCount = room.status === "waiting" ? Math.max(0, room.maxPlayers - seated.length) : 0;
  const slots: (Seat | null)[] = [...opponents, ...Array.from({ length: emptyCount }, () => null)];
  const slotPos = (i: number, total: number) => {
    if (total <= 1) return "pos-top";
    if (total === 2) return i === 0 ? "pos-top-left" : "pos-top-right";
    return ["pos-left", "pos-top", "pos-right"][i] ?? "pos-top";
  };

  const renderSeat = (seat: Seat, posClass: string, isMe: boolean) => {
    const seen = isMe ? mySeen : seat.seen;
    const packed = isMe ? myPacked : seat.packed;
    const winner = room.winnerIds.includes(seat.playerId);
    const showCards = seat.cards.length > 0 && room.status !== "waiting" && !seat.sittingOut;
    return (
      <div key={seat.playerId}
        className={`arena-seat ${posClass} ${isMe ? "me" : ""} ${seat.isTurn && room.status === "playing" ? "turn" : ""} ${winner ? "winner" : ""} ${packed ? "packed" : ""}`}>
        <div className="seat-top">
          <div className="avatar-wrap">
            <div className={`avatar ${seat.isBot ? "bot" : ""}`}>
              {seat.isBot ? "🤖" : seat.username.slice(0, 1).toUpperCase()}
            </div>
            {room.status === "playing" && !packed && !seat.left && !seat.sittingOut && (
              <span className={`state-pill ${seen ? "seen" : "blind"}`}>{seen ? "Seen" : "Blind"}</span>
            )}
            {seat.sittingOut && room.status === "playing" && <span className="state-pill packed-pill">Sitting out</span>}
            {packed && !seat.sittingOut && !seat.left && room.status === "playing" && <span className="state-pill packed-pill">Packed</span>}
            {seat.isDealer && room.status !== "waiting" && <span className="dealer-badge" title="Dealer">D</span>}
            {seat.isAdmin && <span className="admin-star" title="Table admin">★</span>}
          </div>
          {showCards && (
            <div className={`fan-hand ${isMe ? "my-hand" : ""} ${isMe && seen ? "flip-in" : ""} ${isMe && pendingAction === "see" ? "flipping" : ""}`}
              key={`${room.round}-${seat.playerId}-${isMe && seen ? "seen" : "blind"}`}>
              {seat.cards.map((c: CardT, i: number) => (
                <div key={`${room.round}-${i}`} className={`fan-slot f${i}`}>
                  {/* Own cards stay face-down until See Cards; the server also
                      withholds the faces from a blind player's client. */}
                  <PlayingCard card={c} faceDown={!c || (isMe && !seen)} small={isMe} delay={i * 0.09} />
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="name-plate">
          <span className="plate-name">{seat.username}{isMe ? " (you)" : ""}</span>
          <span className="plate-coins">
            {seat.contribution > 0 && room.status !== "waiting" && !seen && (
              <span className="blind-badge" title="Blind bet">B</span>
            )}
            🪙{fmt(seat.coins)}
            {seat.contribution > 0 && room.status !== "waiting" && (
              <span className="plate-bet"> ·{fmt(seat.contribution)}</span>
            )}
          </span>
        </div>
        {(seat.isTurn && room.status === "playing") || seat.handName || (seat.allIn && !packed && room.status === "playing") ? (
          <div className="seat-badges">
            {seat.allIn && !packed && room.status === "playing" && <span className="badge">All-in</span>}
            {seat.isTurn && room.status === "playing" && (
              <span className="badge turn-badge">{isMe ? "Your turn" : `${secondsLeft ?? ""}s`}</span>
            )}
            {seat.handName && <span className="badge hand-badge">{seat.handName}</span>}
            {seat.isTurn && room.status === "playing" && secondsLeft !== null && (
              <div className="seat-timer"><div style={{ width: `${Math.min(100, (secondsLeft / 30) * 100)}%` }} /></div>
            )}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div className="table-screen">
      <div className="arena">
        <div className="arena-room">
          <div className="oval-table">
            <div className="table-watermark">TEEN PATTI</div>
            <div className="pot-pill" title="Pot">
              <span aria-hidden="true">🪙</span> {fmt(potAmount)}
            </div>
            {room.status === "finished" && winners.length > 0 && (
              <div className="winner-overlay" key={`win-${room.round}`} role="status">
                <div className="winner-trophy">🏆</div>
                <div className="winner-text">
                  {winners.map((w) => w.username).join(" & ")} win{winners.length === 1 ? "s" : ""} {fmt(room.lastPot)} coins
                </div>
                {room.winnerHand && <div className="winner-hand">{room.winnerHand}</div>}
                {winnerCards.length > 0 && (
                  <div className="winner-cards">
                    {winnerCards.map((c, i) => <PlayingCard key={i} card={c} />)}
                  </div>
                )}
                <div className="winner-next">
                  {nextRoundIn !== null && nextRoundIn > 0
                    ? `Next round starts in ${nextRoundIn}s…`
                    : room.message}
                </div>
              </div>
            )}
          </div>

          <div className="arena-topbar">
            <button className="round-btn" disabled={busy} onClick={leave} aria-label="Leave table" title="Leave table">‹</button>
            {room.status === "waiting"
              ? <span className="arena-room-tag">{room.mode === "bots" ? "Bot table" : room.code}{room.locked ? " · 🔒" : ""}</span>
              : <span />}
            {isAdmin
              ? <button className="round-btn" disabled={busy} onClick={() => setShowAdmin((v) => !v)}
                  aria-label="Admin panel" title="Admin panel">⚙</button>
              : <span className="round-btn-spacer" />}
          </div>

          {slots.map((seat, i) => seat
            ? renderSeat(seat, slotPos(i, slots.length), false)
            : (
              <div key={`empty-${i}`} className={`arena-seat ${slotPos(i, slots.length)} empty-seat`}>
                <button className="invite-seat" disabled={busy}
                  onClick={() => copyText(inviteLink, "Invite link copied — send it to your friends!")}
                  aria-label="Invite a friend to this seat" title="Invite a friend">
                  <span className="invite-icon">👤+</span>
                </button>
                <div className="name-plate empty-plate">
                  <div className="plate-name">Invite friend</div>
                  {isAdmin && (
                    <button className="btn ghost small" disabled={busy} onClick={() => act("admin_add_bot")}>+ Add bot</button>
                  )}
                </div>
              </div>
            ))}
          {mySeat && renderSeat(mySeat, "pos-bottom", true)}
        </div>

        <div className="info-bar">
          {room.round > 0 && <span>Round <b>{room.round}</b></span>}
          <span>Boot <b>{fmt(room.boot)}</b>{room.nextBoot ? `→${fmt(room.nextBoot)}` : ""}</span>
          <span>Pot Limit <b>{fmt(POT_LIMIT)}</b></span>
          <span>Max Bet <b>{fmt(MAX_BET)}</b></span>
          <span>Chaal <b>{fmt(chaal)}</b> · Blind <b>{fmt(Math.ceil(chaal / 2))}</b></span>
        </div>
      </div>

      {room.status === "waiting" && (
        <>
          {room.feed?.length > 0 && (
            <div className="feed">
              {[...room.feed].slice(-3).reverse().map((f: any) => <div key={f.id} className="feed-item">{f.text}</div>)}
            </div>
          )}
          <div className="card-panel center waiting-panel">
            <div className="muted">Share this room code or invite link with your friends</div>
            <div className="code-big">{room.code}</div>
            <div className="controls">
              <button className="btn ghost" onClick={() => copyText(room.code, "Room code copied!")}>Copy code</button>
              <button className="btn ghost" onClick={() => copyText(inviteLink, "Invite link copied — send it to your friends!")}>Copy invite link</button>
              <button className="btn ghost" onClick={onRules}>Rules</button>
              {isAdmin
                ? <button className="btn" disabled={busy || !full} onClick={() => act("start")}>
                    {full ? "▶ Start game" : `Waiting (${seated.length}/${room.maxPlayers})`}
                  </button>
                : <span className="muted">{full ? "Waiting for the admin to start…" : `Waiting for players (${seated.length}/${room.maxPlayers})…`}</span>}
            </div>
          </div>
        </>
      )}

      {room.status === "playing" && mySeat && !mySeat.left && (
        <div className="action-bar">
          {pendingSS ? (
            <span className="muted">
              {ssForMe
                ? `${pendingSS.fromUsername} wants a side show with you — accept or decline above (${ssSeconds}s).`
                : ssByMe
                  ? `Waiting for ${pendingSS.toUsername} to accept your side show… (${ssSeconds}s)`
                  : `${pendingSS.fromUsername} requested a side show from ${pendingSS.toUsername}… (${ssSeconds}s)`}
            </span>
          ) : mySeat.sittingOut ? (
            <span className="muted">You are sitting out this round (not enough coins for the boot). The next round starts automatically.</span>
          ) : myPacked ? (
            <span className="muted">You packed — watching. Next round starts automatically.</span>
          ) : (
            <>
              {!mySeen && (
                <button className="btn see-btn" disabled={actBusy} onClick={() => act("see")}>{pendingAction === "see" ? "👁 Revealing…" : "👁 See cards"}</button>
              )}
              {myTurn ? (
                <>
                  <button className="btn" disabled={actBusy} onClick={() => act("chaal")}>
                    {mySeen ? `Chaal · ${fmt(myAmount)}` : `Play Blind · ${fmt(myAmount)}`}
                  </button>
                  <button className="btn" disabled={actBusy || chaal >= MAX_BET} onClick={() => act("raise")}>
                    Raise · {fmt(raiseAmount)}
                  </button>
                  {activeCount === 2 && (
                    <button className="btn" disabled={actBusy} onClick={() => act("show")}>Show · {fmt(myAmount)}</button>
                  )}
                  {activeCount > 2 && mySeen && (
                    <button className="btn ghost" disabled={actBusy} onClick={() => act("sideshow")}>Side show</button>
                  )}
                  <button className="btn danger" disabled={actBusy} onClick={() => act("pack")}>Pack</button>
                </>
              ) : (
                <span className="muted">Waiting for {room.seats.find((s: Seat) => s.isTurn)?.username ?? "…"}…</span>
              )}
            </>
          )}
        </div>
      )}

      {room.status === "finished" && (
        <div className="action-bar finished-bar">
          <span className="muted">
            {nextRoundIn !== null && nextRoundIn > 0
              ? `Next round starts automatically in ${nextRoundIn}s — stay at the table to keep playing.`
              : room.message}
          </span>
          <button className="btn ghost small" disabled={busy} onClick={leave}>Leave table</button>
        </div>
      )}

      {pendingSS && ssForMe && (
        <div className="modal-back sideshow-back" role="alertdialog" aria-label="Side show request">
          <div className="card-panel modal sideshow-prompt">
            <h3>🃏 Side show request</h3>
            <p><b>{pendingSS.fromUsername}</b> wants a side show with you.</p>
            <p className="muted">If you accept, only {pendingSS.fromUsername} will see your cards and the weaker hand packs. If you decline, the game continues as normal. ({ssSeconds}s left)</p>
            <div className="controls">
              <button className="btn big-btn" disabled={actBusy} onClick={() => act("sideshow_accept")}>✓ Accept</button>
              <button className="btn danger big-btn" disabled={actBusy} onClick={() => act("sideshow_decline")}>✕ Decline</button>
            </div>
          </div>
        </div>
      )}

      {reveal && (
        <div className="modal-back sideshow-back" role="dialog" aria-label="Side show result">
          <div className="card-panel modal sideshow-prompt">
            <h3>{reveal.winnerId === me.id ? "🎉 You win the side show!" : "Side show result"}</h3>
            <p className="muted">{reveal.targetUsername}&apos;s cards (only you can see these):</p>
            <div className="winner-cards sideshow-cards">
              {reveal.targetCards.map((c: CardT, i: number) => <PlayingCard key={i} card={c} />)}
            </div>
            <p><b>{reveal.targetHandName}</b></p>
            <p>{reveal.winnerId === me.id
              ? `${reveal.targetUsername} packs — you stay in. Play your turn.`
              : `${reveal.targetUsername} wins — you pack.`}</p>
            <div className="controls">
              <button className="btn big-btn" onClick={() => setDismissedRevealAt(reveal.at)}>Got it</button>
            </div>
          </div>
        </div>
      )}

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
