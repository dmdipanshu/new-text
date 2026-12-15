"use client";

import { useCallback, useEffect, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import { Peer } from "peerjs";

type PeerInstance = InstanceType<typeof Peer>;
type PeerDataConnection = ReturnType<PeerInstance["connect"]>;
type ReceivedFile = {
  id: string;
  name: string;
  size: number;
  mime: string;
  url: string;
  receivedAt: number;
};
type IncomingFile = {
  id: string;
  name: string;
  size: number;
  mime: string;
  chunks: ArrayBuffer[];
  received: number;
};
type WireMessage =
  | { type: "text"; text: string; updatedAt: number }
  | { type: "file-start"; id: string; name: string; size: number; mime: string }
  | { type: "file-end"; id: string }
  | { type: "file-error"; id: string; message: string }
  | { type: "ping" };
type SavedDraft = { text: string; updatedAt: number };

const DRAFT_KEY = "quickshare-local-draft-v3";
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const CHUNK_BYTES = 16 * 1024;
const BUFFER_HIGH_WATER = 1024 * 1024;
const PEER_OPTIONS = {
  host: "0.peerjs.com",
  port: 443,
  path: "/",
  secure: true,
  debug: 1,
  config: {
    iceServers: [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun1.l.google.com:19302" },
    ],
  },
};

function makeRoomCode() {
  const random = new Uint32Array(1);
  crypto.getRandomValues(random);
  return String(1000 + (random[0] % 9000));
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function fileGlyph(name: string) {
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  if (["png", "jpg", "jpeg", "gif", "webp", "svg"].includes(extension)) return "IMG";
  if (extension === "pdf") return "PDF";
  if (["zip", "rar", "7z", "tar"].includes(extension)) return "ZIP";
  if (["doc", "docx", "odt"].includes(extension)) return "DOC";
  if (["xls", "xlsx", "csv"].includes(extension)) return "XLS";
  if (["mp3", "wav", "mp4", "mov"].includes(extension)) return "MED";
  return "FILE";
}

function loadDraft(): SavedDraft {
  try {
    const value = localStorage.getItem(DRAFT_KEY);
    if (value) {
      const parsed = JSON.parse(value) as SavedDraft;
      if (typeof parsed.text === "string" && typeof parsed.updatedAt === "number") return parsed;
    }
  } catch {
    // Start with an empty draft when browser storage is unavailable.
  }
  return { text: "", updatedAt: 0 };
}

function getErrorType(error: unknown) {
  return typeof error === "object" && error !== null && "type" in error
    ? String((error as { type: unknown }).type)
    : "";
}

export default function HomePage() {
  const [content, setContent] = useState("");
  const [updatedAt, setUpdatedAt] = useState(0);
  const [roomCode, setRoomCode] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [connectionState, setConnectionState] = useState("Ready to connect");
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [receivedFiles, setReceivedFiles] = useState<ReceivedFile[]>([]);
  const [sendingFile, setSendingFile] = useState("");
  const [dragging, setDragging] = useState(false);
  const [localSaved, setLocalSaved] = useState(false);
  const peerRef = useRef<PeerInstance | null>(null);
  const channelRef = useRef<PeerDataConnection | null>(null);
  const incomingRef = useRef<Map<string, IncomingFile>>(new Map());
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textTimerRef = useRef<number | null>(null);
  const ignoreRemoteRef = useRef(false);
  const currentTextRef = useRef("");
  const currentUpdatedAtRef = useRef(0);
  const connectedRef = useRef(false);

  const setConnection = useCallback((isConnected: boolean, label?: string) => {
    connectedRef.current = isConnected;
    setConnected(isConnected);
    setConnectionState(label ?? (isConnected ? "Connected · encrypted peer-to-peer" : "Ready to connect"));
  }, []);

  useEffect(() => {
    const draft = loadDraft();
    currentTextRef.current = draft.text;
    currentUpdatedAtRef.current = draft.updatedAt;
    setContent(draft.text);
    setUpdatedAt(draft.updatedAt);
    setLocalSaved(true);
  }, []);

  useEffect(() => () => {
    if (textTimerRef.current) window.clearTimeout(textTimerRef.current);
    channelRef.current?.close();
    peerRef.current?.destroy();
    receivedFiles.forEach((file) => URL.revokeObjectURL(file.url));
    // Received object URLs are intentionally cleaned up when the page is closed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sendWireMessage = useCallback((message: WireMessage) => {
    const channel = channelRef.current;
    if (!channel || !channel.open) return false;
    try {
      channel.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }, []);

  const appendIncomingChunk = useCallback((buffer: ArrayBuffer) => {
    const active = incomingRef.current.values().next().value as IncomingFile | undefined;
    if (active) {
      active.chunks.push(buffer);
      active.received += buffer.byteLength;
    }
  }, []);

  const handleIncomingData = useCallback((data: unknown) => {
    if (data instanceof ArrayBuffer) {
      appendIncomingChunk(data);
      return;
    }

    if (data instanceof Blob) {
      void data.arrayBuffer().then(appendIncomingChunk);
      return;
    }

    if (typeof data !== "string") return;

    let message: WireMessage;
    try {
      message = JSON.parse(data) as WireMessage;
    } catch {
      return;
    }

    if (message.type === "text") {
      if (message.updatedAt > currentUpdatedAtRef.current) {
        ignoreRemoteRef.current = true;
        currentTextRef.current = message.text;
        currentUpdatedAtRef.current = message.updatedAt;
        setContent(message.text);
        setUpdatedAt(message.updatedAt);
        try {
          localStorage.setItem(DRAFT_KEY, JSON.stringify({ text: message.text, updatedAt: message.updatedAt }));
          setLocalSaved(true);
        } catch {
          setLocalSaved(false);
        }
        window.setTimeout(() => { ignoreRemoteRef.current = false; }, 0);
      }
    } else if (message.type === "file-start") {
      incomingRef.current.set(message.id, {
        id: message.id,
        name: message.name,
        size: message.size,
        mime: message.mime || "application/octet-stream",
        chunks: [],
        received: 0,
      });
      setNotice(`Receiving ${message.name}…`);
      setError("");
    } else if (message.type === "file-end") {
      const incoming = incomingRef.current.get(message.id);
      if (!incoming) return;
      const blob = new Blob(incoming.chunks, { type: incoming.mime });
      const url = URL.createObjectURL(blob);
      setReceivedFiles((previous) => [{
        id: incoming.id,
        name: incoming.name,
        size: incoming.size,
        mime: incoming.mime,
        url,
        receivedAt: Date.now(),
      }, ...previous]);
      incomingRef.current.delete(message.id);
      setNotice(`Received ${incoming.name}. It is ready to download.`);
    } else if (message.type === "file-error") {
      incomingRef.current.delete(message.id);
      setError(`File transfer failed: ${message.message}`);
    }
  }, [appendIncomingChunk]);

  const attachConnection = useCallback((connection: PeerDataConnection) => {
    if (channelRef.current?.open) {
      connection.close();
      return;
    }
    channelRef.current = connection;
    connection.on("open", () => {
      if (connection.dataChannel) connection.dataChannel.binaryType = "arraybuffer";
      setConnection(true, "Connected · encrypted peer-to-peer");
      sendWireMessage({ type: "text", text: currentTextRef.current, updatedAt: currentUpdatedAtRef.current });
      setNotice("Your devices are connected. Text and files now transfer directly between browsers.");
      setError("");
    });
    connection.on("data", handleIncomingData);
    connection.on("close", () => {
      if (channelRef.current === connection) channelRef.current = null;
      setConnection(false, "Connection closed");
      setNotice("The other device disconnected. Your local draft is still saved.");
    });
    connection.on("error", (cause) => {
      setConnection(false, "Connection error");
      setError(cause instanceof Error ? cause.message : "The peer connection encountered an error.");
    });
  }, [handleIncomingData, sendWireMessage, setConnection]);

  const openPeer = useCallback((id?: string) => new Promise<PeerInstance>((resolve, reject) => {
    const peer = id ? new Peer(id, PEER_OPTIONS) : new Peer(PEER_OPTIONS);
    let settled = false;
    const timeout = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      peer.destroy();
      reject(new Error("The signaling service did not respond. Check your internet connection and try again."));
    }, 16000);

    peer.on("open", () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      resolve(peer);
    });
    peer.on("error", (cause) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      peer.destroy();
      reject(cause);
    });
  }), []);

  const createRoom = async () => {
    setBusy(true);
    setError("");
    setNotice("Creating a private device room…");
    setRoomCode("");
    channelRef.current?.close();
    peerRef.current?.destroy();
    channelRef.current = null;
    peerRef.current = null;
    setConnection(false, "Registering room code…");

    try {
      let registeredPeer: PeerInstance | null = null;
      let registeredCode = "";
      for (let attempt = 0; attempt < 14; attempt += 1) {
        const candidate = makeRoomCode();
        try {
          registeredPeer = await openPeer(candidate);
          registeredCode = candidate;
          break;
        } catch (cause) {
          if (getErrorType(cause) === "unavailable-id") continue;
          throw cause;
        }
      }
      if (!registeredPeer || !registeredCode) {
        throw new Error("Could not reserve a free 4-digit room code. Please try again.");
      }

      peerRef.current = registeredPeer;
      registeredPeer.on("connection", (connection) => attachConnection(connection));
      registeredPeer.on("error", (cause) => {
        if (getErrorType(cause) === "network") setError("The room signaling connection was interrupted. Check your internet connection.");
      });
      setRoomCode(registeredCode);
      setConnection(false, "Room is open · waiting for device");
      setNotice("Room created. Enter this 4-digit code on your other laptop. Keep this tab open.");
    } catch (cause) {
      setConnection(false);
      setError(cause instanceof Error ? cause.message : "Could not create a room.");
    } finally {
      setBusy(false);
    }
  };

  const joinRoom = async () => {
    const code = joinCode.trim();
    if (!/^\d{4}$/.test(code)) {
      setError("Enter the 4-digit room code shown on the other laptop.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("Finding the other laptop…");
    setConnection(false, "Connecting to room…");
    channelRef.current?.close();
    peerRef.current?.destroy();
    channelRef.current = null;
    peerRef.current = null;

    try {
      const peer = await openPeer();
      peerRef.current = peer;
      peer.on("error", (cause) => {
        if (getErrorType(cause) === "peer-unavailable") {
          setConnection(false, "Room not found");
          setError("That room code is not active. Check the 4 digits and make sure the host tab is still open.");
        } else if (getErrorType(cause) === "network") {
          setConnection(false, "Network issue");
          setError("Could not reach the signaling service. Check your internet connection.");
        }
      });
      const connection = peer.connect(code, {
        label: "quickshare-data",
        metadata: { app: "QuickShare" },
        reliable: true,
        serialization: "binary",
      });
      attachConnection(connection);
      setNotice("Room found. Establishing an encrypted direct connection…");
    } catch (cause) {
      setConnection(false);
      setError(cause instanceof Error ? cause.message : "Could not join the room.");
    } finally {
      setBusy(false);
    }
  };

  const onTextChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    const nextText = event.target.value;
    const now = Date.now();
    currentTextRef.current = nextText;
    currentUpdatedAtRef.current = now;
    setContent(nextText);
    setUpdatedAt(now);
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify({ text: nextText, updatedAt: now }));
      setLocalSaved(true);
    } catch {
      setLocalSaved(false);
    }
    if (!ignoreRemoteRef.current && textTimerRef.current) window.clearTimeout(textTimerRef.current);
    if (!ignoreRemoteRef.current) {
      textTimerRef.current = window.setTimeout(() => {
        sendWireMessage({ type: "text", text: currentTextRef.current, updatedAt: currentUpdatedAtRef.current });
      }, 90);
    }
  };

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(roomCode);
      setCopied(true);
      setNotice("4-digit room code copied. Enter it on the other laptop.");
      window.setTimeout(() => setCopied(false), 1700);
    } catch {
      setError("Clipboard permission was blocked. You can type the 4 digits manually.");
    }
  };

  const waitForBuffer = async (connection: PeerDataConnection) => {
    while (connection.open && connection.dataChannel && connection.dataChannel.bufferedAmount > BUFFER_HIGH_WATER) {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 30));
    }
    if (!connection.open) throw new Error("The connection closed during this transfer.");
  };

  const sendFile = async (file: File) => {
    const channel = channelRef.current;
    if (!channel || !channel.open) {
      setError("Connect to the other laptop before sending files.");
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setError(`${file.name} is larger than the 25 MB per-file limit.`);
      return;
    }
    const id = crypto.randomUUID();
    setSendingFile(file.name);
    setError("");
    setNotice(`Sending ${file.name}…`);
    try {
      channel.send(JSON.stringify({ type: "file-start", id, name: file.name, size: file.size, mime: file.type || "application/octet-stream" } satisfies WireMessage));
      for (let offset = 0; offset < file.size; offset += CHUNK_BYTES) {
        await waitForBuffer(channel);
        const chunk = await file.slice(offset, offset + CHUNK_BYTES).arrayBuffer();
        channel.send(chunk);
      }
      channel.send(JSON.stringify({ type: "file-end", id } satisfies WireMessage));
      setNotice(`Sent ${file.name} successfully.`);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Unknown transfer error.";
      sendWireMessage({ type: "file-error", id, message });
      setError(`Could not send ${file.name}: ${message}`);
    } finally {
      setSendingFile("");
    }
  };

  const handleSelectedFiles = async (files: FileList | File[]) => {
    for (const file of Array.from(files)) await sendFile(file);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const onDrop = async (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    await handleSelectedFiles(event.dataTransfer.files);
  };

  const downloadFile = (file: ReceivedFile) => {
    const link = document.createElement("a");
    link.href = file.url;
    link.download = file.name;
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  const disconnect = () => {
    channelRef.current?.close();
    peerRef.current?.destroy();
    channelRef.current = null;
    peerRef.current = null;
    incomingRef.current.clear();
    setRoomCode("");
    setJoinCode("");
    setConnection(false);
    setNotice("Disconnected. Your local draft remains saved on this device.");
    setError("");
  };

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label="QuickShare home">
          <span className="brand-icon">Q</span>
          <span className="brand-name">Quick<span>Share</span></span>
        </a>
        <div className="topbar-right">
          <span className="privacy-label"><span className="privacy-icon">◇</span> Private transfer workspace</span>
          <div className={`connection-badge ${connected ? "online" : "offline"}`}><i />{connectionState}</div>
        </div>
      </header>

      <section className="intro">
        <div className="intro-main">
          <div className="eyebrow"><span className="eyebrow-dot" /> SIMPLE. PRIVATE. DEVICE TO DEVICE.</div>
          <h1>Move work.<br /><span>Not attachments.</span></h1>
          <p className="intro-copy">A focused workspace for sharing text and files between your devices. Connect with a 4-digit code, then send directly from one browser to the other.</p>
          <div className="privacy-chips">
            <span><b>01</b> Local text drafts</span>
            <span><b>02</b> Direct encrypted transfer</span>
            <span><b>03</b> No database or cloud files</span>
          </div>
        </div>
        <div className="hero-side-card">
          <div className="hero-card-top"><span className="hero-card-mark">QS</span><span>QUICKSHARE / PRIVATE</span></div>
          <div className="orbit-art" aria-hidden="true"><span className="orbit orbit-one" /><span className="orbit orbit-two" /><span className="orbit-center"><span>↔</span></span><i className="orbit-node node-one" /><i className="orbit-node node-two" /></div>
          <div className="hero-card-bottom"><strong>Direct by design</strong><span>Your files stay between connected devices.</span></div>
        </div>
      </section>

      <section className="pairing-card">
        <div className="section-title-row">
          <div><div className="section-kicker">01 / DEVICE CONNECTION</div><h2>Connect your devices</h2></div>
          <span className={`status-tag ${connected ? "connected" : ""}`}><i />{connected ? "CONNECTED" : "AWAITING CONNECTION"}</span>
        </div>
        <p className="pairing-help">Open this same website on both laptops. Create a room on the first device, then enter its 4-digit code on the second.</p>

        <div className="pairing-grid">
          <div className="pairing-step host-step">
            <div className="step-heading"><span className="step-number">01</span><span className="step-label">HOST DEVICE</span></div>
            <h3>Create a room</h3>
            <p>Generate a temporary 4-digit room code on this laptop.</p>
            {!roomCode ? (
              <button className="primary-button" onClick={() => void createRoom()} disabled={busy || connected}>
                {busy ? <span className="spinner" /> : <span className="button-icon">＋</span>} Create 4-digit code <span className="button-arrow">→</span>
              </button>
            ) : (
              <div className="room-code-wrap">
                <div className="room-code-label">YOUR TEMPORARY ROOM CODE</div>
                <div className="room-code" aria-label={`Room code ${roomCode}`}>{roomCode.split("").map((digit, index) => <span key={`${digit}-${index}`}>{digit}</span>)}</div>
                <div className="room-code-actions">
                  <button className="primary-button" onClick={() => void copyCode()}><span className="button-icon">{copied ? "✓" : "▢"}</span>{copied ? "Copied" : "Copy code"}</button>
                  <button className="text-action" onClick={disconnect}>Close room</button>
                </div>
              </div>
            )}
            <div className="step-footnote"><span className="secure-dot" /> This tab must stay open while sharing.</div>
          </div>

          <div className="pairing-step join-step">
            <div className="step-heading"><span className="step-number">02</span><span className="step-label">RECEIVING DEVICE</span></div>
            <h3>Join with a code</h3>
            <p>Enter the 4 digits displayed on the host laptop.</p>
            <label className="input-label" htmlFor="join-code">4-DIGIT ROOM CODE</label>
            <input
              id="join-code"
              className="room-code-input"
              value={joinCode}
              onChange={(event) => setJoinCode(event.target.value.replace(/\D/g, "").slice(0, 4))}
              onKeyDown={(event) => { if (event.key === "Enter" && joinCode.length === 4 && !busy) void joinRoom(); }}
              placeholder="0000"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={4}
              aria-label="4-digit room code"
            />
            <button className="primary-button join-button" onClick={() => void joinRoom()} disabled={busy || connected || joinCode.length !== 4}>
              {busy ? <span className="spinner" /> : <span className="button-icon">↗</span>} Join room <span className="button-arrow">→</span>
            </button>
            <div className="step-footnote"><span className="secure-dot" /> No account or sign-in required.</div>
          </div>
        </div>

        <div className="pairing-footer"><span>Room codes are temporary and close when the host leaves or refreshes.</span><button onClick={disconnect} disabled={!roomCode && !joinCode && !connected}>Disconnect / reset</button></div>
        {notice && <div className="notice success-notice" role="status"><span>✓</span>{notice}</div>}
        {error && <div className="notice error-notice" role="alert"><span>!</span>{error}</div>}
      </section>

      <section className="workspace-heading"><div><div className="section-kicker">02 / SHARING WORKSPACE</div><h2>Your connected workspace</h2></div><span className="workspace-hint"><i /> {connected ? "Live connection active" : "Connect devices to start sharing"}</span></section>
      <section className="workspace-grid">
        <article className="panel text-panel">
          <div className="panel-heading">
            <div className="panel-title-icon text-icon">T</div>
            <div className="panel-title-copy"><div className="section-kicker">LIVE TEXT PAD</div><h2>Shared text</h2></div>
            <div className={`save-state ${localSaved ? "saved" : "unsaved"}`}><i />{localSaved ? "Saved locally" : "Local save unavailable"}</div>
          </div>
          <p className="panel-description">Your draft saves in this browser. When connected, changes sync directly to the other laptop.</p>
          <textarea className="shared-textarea" value={content} onChange={onTextChange} placeholder="Type or paste text here…\n\nYour text will appear on the connected laptop." spellCheck={false} />
          <div className="text-toolbar"><span>{content.length.toLocaleString()} characters</span><div>
            <button className="text-action" onClick={() => { void navigator.clipboard.writeText(content).then(() => setNotice("Text copied to clipboard.")).catch(() => setError("Clipboard permission was blocked.")); }}>Copy text</button>
            <button className="text-action danger" onClick={() => {
              const now = Date.now();
              currentTextRef.current = "";
              currentUpdatedAtRef.current = now;
              setContent("");
              setUpdatedAt(now);
              try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ text: "", updatedAt: now })); setLocalSaved(true); }
              catch { setLocalSaved(false); }
              sendWireMessage({ type: "text", text: "", updatedAt: now });
            }}>Clear</button>
          </div></div>
        </article>

        <article className="panel files-panel">
          <div className="panel-heading">
            <div className="panel-title-icon file-icon">↑</div>
            <div className="panel-title-copy"><div className="section-kicker">DIRECT FILE TRANSFER</div><h2>Send & receive</h2></div>
            <span className="file-count">{receivedFiles.length.toString().padStart(2, "0")} RECEIVED</span>
          </div>
          <p className="panel-description">Send documents, images and other files directly to the connected device.</p>
          <div className={`drop-zone ${dragging ? "drag-active" : ""} ${!connected || !!sendingFile ? "disabled" : ""}`} onDragOver={(event) => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={(event) => void onDrop(event)}>
            <div className="upload-symbol"><span>↑</span></div>
            <strong>{sendingFile ? `Sending ${sendingFile}…` : connected ? "Drop files to send" : "Your transfer area"}</strong>
            <span>{connected ? "Files move directly between your devices" : "Connect both laptops to enable file transfer"}</span>
            <button className="choose-file-button" onClick={() => fileInputRef.current?.click()} disabled={!connected || !!sendingFile}>Choose files <span>＋</span></button>
            <input ref={fileInputRef} className="hidden-input" type="file" multiple onChange={(event) => { if (event.target.files) void handleSelectedFiles(event.target.files); }} />
            <small>MAXIMUM 25 MB PER FILE</small>
          </div>
          <div className="file-list-heading"><span>RECEIVED FILES</span><span>DOWNLOAD</span></div>
          <div className="file-list">
            {receivedFiles.length === 0 ? (
              <div className="empty-files"><span>⇩</span><p>No files received yet</p><small>Incoming files will appear here.</small></div>
            ) : receivedFiles.map((file) => (
              <div className="file-row" key={file.id}>
                <div className="file-type-icon">{fileGlyph(file.name)}</div>
                <div className="file-info"><strong title={file.name}>{file.name}</strong><span>{formatBytes(file.size)} · {new Date(file.receivedAt).toLocaleTimeString()}</span></div>
                <button className="download-button" onClick={() => downloadFile(file)} title={`Download ${file.name}`} aria-label={`Download ${file.name}`}>↓</button>
              </div>
            ))}
          </div>
        </article>
      </section>

      <section className="notes-grid">
        <div className="note-card"><span className="note-icon">⌂</span><div><strong>Stored on your device</strong><p>Text drafts use this browser’s local storage. They are not a shared cloud document.</p></div></div>
        <div className="note-card"><span className="note-icon">↔</span><div><strong>Direct data transfer</strong><p>PeerJS Cloud is used only for connection setup. Text and files travel over the encrypted peer-to-peer link.</p></div></div>
        <div className="note-card"><span className="note-icon">!</span><div><strong>Use codes privately</strong><p>A 4-digit code is convenient, not strong authentication. Share it only with the intended person and close the room afterward.</p></div></div>
      </section>

      <footer className="footer"><span>QUICKSHARE <i>•</i> PRIVATE DEVICE TRANSFER</span><span>VERCEL HOSTING · NO DATABASE · NO CLOUD FILE STORAGE</span></footer>
    </main>
  );
}
