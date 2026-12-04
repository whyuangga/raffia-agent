# Phone access

[Bahasa Indonesia](../phone.md) · **English**

Raffia on your phone is a "remote" for the Raffia running on your PC. Models, chats and files stay on the PC.

## APK + QR scan (easiest)

1. Install **`Raffia-Agent-<version>.apk`** from [Releases](https://github.com/whyuangga/raffia-agent/releases/latest) on your phone.
2. On the PC: **Settings → Phone access → Turn on**. Pick an address, then **Show QR code**. Windows may ask for Firewall permission: choose *Allow* for Private.
3. On the phone: open Raffia → **Scan QR** (on the start screen, or Settings → General). The address and token are filled in and tested right away.

No camera? Click **Copy link** on the PC and paste it on the scan screen. You can also scan the QR with the phone's regular camera: Raffia opens in the phone browser and the token is saved automatically.

Phone access is **off by default**. Turning it on opens the server to the network with a random **Access Token**. You can change the token any time (tray → **Change Access Token…**).

## From anywhere with Tailscale

Without Tailscale, the phone must be on the same Wi-Fi as the PC. With [Tailscale](https://tailscale.com) (free for personal use), it connects from anywhere, including mobile data:

1. Install Tailscale on the PC and the phone, and sign in with the same account.
2. In **Settings → Phone access**, pick the address marked *Tailscale* (100.x or the MagicDNS name) before showing the QR.

That page shows whether Tailscale is installed and connected, with step-by-step instructions.

## Without the APK: PWA

Scan the QR with the phone camera, then in Chrome choose menu ⋮ → **Add to Home screen**. Over an `http://` address Raffia runs like a regular website: voice input and the full app mode (*Install app*) need the APK or HTTPS.

## From source

A server run from source (`npm start`) only accepts connections from that PC. For a phone, set in `.env`:

```env
RAFFIA_HOST=0.0.0.0
RAFFIA_AUTH_TOKEN=a-long-random-token
```

Restart, then open **Settings → Phone access** in the PC browser for the QR. To build the APK yourself: `npm run mobile:apk` (needs the Android SDK).
