# QuickShare 3.0 — four-digit rooms, direct device-to-device transfer

QuickShare is a Vercel-hosted Next.js website for moving text and files between two browsers. It does not use an application database, cloud file bucket, login system, or file upload API.

## How it works

- **Vercel hosts the website.** Vercel does not store shared text or uploaded files.
- **Local draft:** each browser saves its own text draft in `localStorage`. Local storage is private to that browser/device; it is not shared automatically.
- **Four-digit room code:** the host reserves a temporary 4-digit PeerJS peer ID. The other device enters that same code to connect; there is no long SDP copy/paste step.
- **Signaling only:** the app uses the free PeerJS Cloud signaling service (`0.peerjs.com`) to introduce the two peers and exchange WebRTC connection setup data. This is an external signaling service, not a database or file store.
- **Direct content transfer:** after the handshake, text and files travel over a WebRTC data channel directly between browsers. Data channels are encrypted by WebRTC (DTLS). The signaling service does not carry the application text or file contents in the normal direct-connection path.
- **File transfer:** files are sent in 16 KB chunks. Maximum file size is 25 MB per file. Received files stay in the receiving page until downloaded; refreshing or closing the page clears the received-file list.
- **No TURN relay:** this version uses public STUN discovery but no TURN relay. Some strict corporate networks, VPNs, firewalls, or carrier NATs may prevent a direct connection.

## Important security note about four-digit codes

A four-digit code is convenient for pairing, but it has only 9,000 possible values (1000–9999) and is **not strong authentication**. Treat it as a short-lived room locator, not a password. Share it only with the intended recipient and close the room after transferring. Do not use this design for highly sensitive files or for public, unattended rooms.

## No database / no cloud storage

There is no Supabase, Firebase, Redis, Vercel KV, Vercel Blob, database, or file upload backend. The only outside service used by the app is PeerJS Cloud for temporary WebRTC signaling, plus public STUN servers for NAT discovery. If the requirement is also to avoid every external service (not just databases), the 4-digit join flow cannot work across separate networks without hosting your own signaling service; use a manually exchanged WebRTC offer/answer instead.

## Deploy to Vercel

1. Extract this ZIP.
2. Push the `quickshare-vercel` folder contents to a GitHub repository.
3. In Vercel, select **Add New → Project** and import the repository.
4. Keep the framework as **Next.js**. No environment variables are required.
5. Click **Deploy**.
6. Open the deployed URL on both laptops.

You can also run it locally with Node.js 20.9+:

```bash
npm install
npm run dev
```

Then open `http://localhost:3000`.

## Pair two laptops

1. Open the same deployed QuickShare URL on both laptops, keeping both tabs open.
2. On laptop A, click **Create 4-digit code**.
3. On laptop B, enter that code and click **Join room**.
4. Once the status changes to connected, text synchronizes in both directions and either laptop can send files.
5. Download received files from the receiving laptop.

The host tab must remain open to keep the room registered. Closing or refreshing it closes the room; create a new code to reconnect.

## Privacy and limitations

- Each browser's `localStorage` is separate. Cross-device sync only works while the peers are connected.
- PeerJS Cloud sees temporary peer IDs and the WebRTC signaling information needed to establish the connection. It is not an end-to-end content relay; text and files use the direct encrypted data channel when the direct route succeeds.
- The public STUN provider can observe connection-discovery requests and network metadata.
- Without a TURN relay, some networks cannot establish direct peer-to-peer connections.
- The 4-digit code can be guessed. Anyone who obtains the active code may attempt to join. Close rooms promptly and share codes privately.
- Text drafts remain in the browser's local storage. The in-page received-file list is cleared on refresh/close; downloaded files remain on the device.
