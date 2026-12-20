# Installing Raffia

[Bahasa Indonesia](../install.md) · **English**

Everything is on the **[Releases](https://github.com/whyuangga/raffia-agent/releases/latest)** page. No Node.js, git, or terminal needed.

## Windows

1. Download **`Raffia-Agent-Setup-<version>.exe`** and run it.
2. If **"Windows protected your PC"** appears, click **More info → Run anyway**. It appears because the installer is not signed with a paid certificate, and you only need to do this once.
3. Raffia opens like any other app, with icons on the Desktop and in the Start Menu.

## Linux

- **AppImage** (any distro): download **`Raffia-Agent-<version>.AppImage`**, make it executable (`chmod +x Raffia-Agent-*.AppImage` or *Properties → Allow executing*), and double-click it. It updates itself. Ubuntu 22.04 and later need `libfuse2` first: `sudo apt install libfuse2` (Ubuntu 24.04: `libfuse2t64`).
- **Debian / Ubuntu**: download **`Raffia-Agent-<version>.deb`**, then run `sudo apt install ./Raffia-Agent-<version>.deb`. Raffia shows up in the app menu and as the `raffia` command.

On GNOME, the tray icon needs the *AppIndicator* extension (preinstalled on Ubuntu).

## Android

Download **`Raffia-Agent-<version>.apk`** on your phone and install it (allow *Install unknown apps*). The APK connects to the Raffia running on your PC. See [Phone access](phone.md).

## First steps

1. Open **Settings** (bottom left) → **Models** → **Add provider**.
2. Pick a preset (OpenRouter, Gemini, Groq, DeepSeek, OpenAI, Ollama, …) or a **custom provider** with an OpenAI-compatible address, then enter its API key.
3. Click **Test connection & fetch models**, tick the models you want, then click **Save**.
4. Back on Home, pick a model at the bottom right of the chat box and start typing.

Raffia has no built-in model. Many providers have free plans (Gemini, Groq, OpenRouter), and you can also use a local server such as Ollama or LM Studio.

## Day to day

| | |
|---|---|
| Server | starts in the background when Raffia opens, and stops on **Quit**. If Raffia is closed by force (a crash, or ended from the Task Manager), the server stops too, along with the commands it was running, so nothing is left behind |
| Closing the window | Raffia keeps running in the **tray**. Right-click the icon → **Quit** to really close it. Turn off **Closing the window keeps it in the tray** in the tray menu to change this |
| Work folder | `Documents/Raffia` by default: the shell's working folder and the Workspace-mode boundary. Change it via the tray → **Work folder → Change folder…** |
| Start automatically | tray → **Start automatically with Windows** / **at login** (starts hidden in the tray) |
| Plugins from npm/GitHub | need [Node.js](https://nodejs.org) installed. The built-in browser plugin works without Node |
| Language | the app, tray menu and dialogs follow **Settings → General → Language** (Automatic = the system language) |

## Updates

Raffia checks for new releases regularly.
- **Windows and AppImage**: the new version downloads in the background, then you are offered **Restart now / Later**. If you leave it, the new version is installed when Raffia closes.
- **`.deb`**: a **"Version x is available · Download"** banner appears. Install the new `.deb` over the old one.

Configure this in **Settings → General → Updates**. Your data is kept when you update.

## Where your data lives

| OS | Folder |
|---|---|
| Windows | `%APPDATA%\Raffia Agent` |
| Linux | `~/.config/Raffia Agent` |

It contains `raffia.db` (chats, providers, settings, memory, scheduled tasks), `plugins/`, `skills/`, `backups/` and `logs/server.log`. Open it from the tray → **Open data folder**. Uninstalling the app does not delete this folder.
