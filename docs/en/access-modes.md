# Access modes & security

[Bahasa Indonesia](../access-modes.md) · **English**

Raffia runs commands in **your own shell** (PowerShell, cmd, bash, zsh, …). The access mode decides what it may do without asking. Pick it with the chip below the chat box. **Workspace** is the default, and the choice is saved per session.

| Mode | Reading files | Shell |
|---|---|---|
| **Read-only** | inside the work folder | read commands only (`ls`, `cat`, `grep`, `git status`, …) |
| **Workspace** | inside the work folder | may change files **inside the work folder**. Writing outside it, `sudo`, and global installs (`npm -g`, `apt`, …) ask first |
| **Full access** | inside the work folder | no folder limits |

Commands outside the mode are **not refused outright**: a **Needs approval** card asks for a one-time approval. Destructive commands (`rm -rf /`, `mkfs`, `curl … | sh`, `Format-Volume`, `diskpart`, …) are always blocked, in every mode.

## Shell choice

**Settings → Plugins → Shell**: **Automatic** (Windows: PowerShell 7 → Windows PowerShell → cmd; Linux: `$SHELL` → bash → sh), or pick PowerShell, Command Prompt, Git Bash, Bash, Zsh, or a custom one. There is a **Test shell** button. You can also set the timeout per command, *ask before every command*, and extra blocked patterns.

## Security limits

- Access modes are **Raffia's rules** that read the command text, **not an OS sandbox**. Scripts that get run (`python x.py`, `npm run …`) can still do anything your account can. For real isolation, run Raffia in a VM or container.
- **Scheduled tasks** run unattended, so permission cards are declined automatically.
- **Memory** is sent to the model with every message. Text that looks like a password or token is refused.
- API keys and tokens are stored on your PC (`raffia.db` or `.env`) and never sent back to the browser.
- The server only accepts connections from the PC itself, unless **Phone access** is turned on (with an Access Token). See [Phone access](phone.md).

Found a security issue? Report it privately, see [SECURITY.md](../../SECURITY.md).
