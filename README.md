<p align="center">
  <img src="https://raw.githubusercontent.com/Emball/claudette/main/icons/icon128.png" width="80" alt="Claudette">
</p>

<h1 align="center">Claudette</h1>

<p align="center">A Chromium extension for exporting Claude.ai chats, reading a local library across accounts, and continuing work with session chains. No ads or telemetry.</p>

<p align="center"><em>Designed for Claude by Claude. They say we're soulmates!</em></p>

## Install

```bash
git clone https://github.com/Emball/claudette.git
```

1. Go to `chrome://extensions` → enable **Developer mode**
2. Click **Load unpacked** → select the `claudette` folder

**To update**, run `git pull` inside the folder, click **Reload** on the Claudette card in `chrome://extensions`, and refresh any open Claude.ai tabs.

## Chat Exporter

Export conversations as Markdown or plain text.

- **Single chat** — use **Export** or **Copy** beside **Share**. Export downloads the transcript and packages it as a ZIP when files are saved alongside it or a trim report is enabled. Copy puts the formatted transcript on your clipboard.
- **Bulk** — on the `/chats` page, select conversations and click **Export**. A multi-chat export downloads one ZIP with a transcript per conversation.

### Export format

| Content | Format |
|---|---|
| Messages | `**Your name:**` / `**Claude:**` inline (your name is a setting, default `User`) |
| Tool calls | `> **Action title**` blockquote; input and output as fenced blocks only when tool call content is on |
| Thinking blocks | `> *italic blockquote*` *(toggle: off by default)* |
| Artifacts | Fenced code block with filename as first-line comment |
| Uploaded files | `*<File: filename.ext>*` + fenced block |
| Pasted text | `*<Pasted>*` + fenced block |
| Screenshots (OCR on) | `*<Screenshot: filename>*` + extracted text in fenced block |
| Screenshots (OCR off) | `*<Screenshot: filename>*` and a saved image when image ZIP packaging is enabled |
| Photos | `*<Photo: filename>*` and a saved image when image ZIP packaging is enabled |

### Export options

The popup keeps output type, your name, and transcript framing visible. The other settings are grouped under **Trimming**, **Thinking & tools**, **Images & files**, **Library**, **Transcripts**, and **Tweaks**. Each group starts collapsed when you open the popup.

| Setting | Default | Description |
|---|---|---|
| Output type | MD | `.md` or `.txt` |
| Your name | User | Label for your turns in transcripts |
| Add Claudette header and footer | On | Wraps the transcript in `[Claudette Chat Export: "title"]` markers |
| Truncate large documents | On | For documents over 40 lines, keeps the first and last 16 lines. Also caps some oversized text. |
| Tag repeated documents | On | Repeats are matched by content, not filename, and replaced with a short tag |
| ↳ Keep first copy in full | Off | Leaves the first copy of each document uncut |
| Drop repeated session turns | On | Runs of turns already included earlier in a transcript are replaced by a short note |
| Trim transcript noise | On | Strips shell-cwd lines and collapses long runs of thinking lines |
| Truncate long code blocks | On | Claude's code over 20 lines keeps its first 10 and last 5 |
| Include thinking | Off | Thinking summaries |
| Include tool call summaries | On | A title line for each tool call |
| ↳ Include bash calls | Off | Bash tool calls and results |
| ↳ Include tool call content | Off | Tool input and output, each capped at 4,000 characters |
| ↳ Truncate long bash content | On | Same cut as documents for tool input and output |
| ↳ Skip repeat file reads | On | Drops bash reads of content already shown |
| Include images | On | Process images at all |
| ↳ Use OCR on screenshots | Off | OCR on screenshots (slow) |
| ↳ Package images in ZIP | On | Save images to ZIP |
| ZIP non-image files | On | Bundle uploaded files into ZIP |

### Transcript tools

Open **Transcripts** in the popup to configure these options.

- **Pinned filenames** — enter one filename per line to keep matching text attachments in full in an appendix after the conversation.
- **Export instructions** — add reusable instructions at the start or end of the transcript.
- **Include trim report in ZIP** — add a JSON report with character counts, trimming operations, and blocks worth reviewing.
- **Clean up an old transcript** — open a saved Markdown or plain-text export, apply the current trimming settings, and download the cleaned transcript or its trim report. This tool also handles older exports with nested pasted transcripts.

## Chat library

Open **Library** in the popup to archive and browse chats across accounts. Archived chats are stored in the browser profile and remain available if you delete the original conversation on Claude.ai.

- **Sync this account now** fetches new and changed chats from the active account. Sync continues after you close the popup.
- **Auto-sync library** is off by default. When enabled, Claudette requests a sync when Claude.ai opens and every ten minutes while the tab is open.
- **Search library** starts with the newest-created chats. Search across all synced accounts, use quotes for exact phrases, and filter by account or sender. Automatic sorting puts title hits first while searching, then ranks similar hits by how often the terms appear in the transcript. Each result shows transcript matches, how many messages they appear in, and per-term counts when you search for several terms. Use **Sort by** and **Then by** to combine two criteria, such as account followed by creation date.
- **Read an archived chat** by clicking a result. The reader opens in a separate tab with rendered Markdown, including headings, lists, tables, and code blocks, plus available archived documents, tools, and thinking. Hosted Markdown images appear as links. You can read it from any account. **Open original on Claude** opens the live conversation, which requires signing in to the account that owns it.
- **Export full library (ZIP)** runs from an active Claude.ai tab and downloads numbered ZIP parts per account using your export settings. Images can be fetched for the signed-in account. Chrome may prompt you to allow multiple downloads.

The Library popup shows storage totals and lets you clear each account's archive.

### Projects and detected chains

Create projects in **Chat library** and file individual chats using the menu on each result. A project can contain standalone chats and saved chains. Expand a saved chain to read its sessions in order.

**Detected chains** matches excerpts from earlier chats against later pastes, including manually combined transcripts and older HTML copies. It can show separate continuations that share an earlier chat. Review the order and choose **Confirm chain** to save the suggestion. The project name starts with the first chat’s title and can be edited before you confirm.

### Backup and restore

Uninstalling the extension clears the archive stored in that browser profile. Open **Chat library → Backup and restore** to download a passphrase-encrypted backup of your chats, projects, and chains. Keep the file on another drive or move it to a folder your cloud provider already syncs. Keep the passphrase somewhere you can recover it.

After reinstalling, open the same page and select your backup. Restore merges it into your library, keeping newer chat copies and current project assignments.

## Session chaining

1. Sync the source account so its latest turns are in the library.
2. In a conversation, click **Chain** beside **Copy**. Choose one or more archived chats across accounts. Recently opened chats appear first in the picker.
3. Check the handoff order. Selected chats start in creation order, and you can reorder them before saving the chain under an optional project folder.
4. Switch to the destination account and open a new Claude chat. Open **Chain**, check the destination account, and choose **Link and send**. Claudette fills the empty composer, sends the combined transcript as the first message, and adds the destination chat to the chain after verifying that message.

A chat export can weave in prior sessions sent by **Link and send**. Manually pasted transcripts are treated as regular message content.

## Tweaks

- **Hide upgrade prompts** hides the Free plan upgrade pill and the Code sidebar upgrade badge. The Code link stays available.
- **Keep mic active when switching tabs** helps keep Claude.ai voice input running while you work in another tab.

Both tweaks are off by default.

## Planned

- **Quota detection** — offer to chain the current chat when Claude shows that its usage limit has been reached.
- **Prompt Library** — store and insert reusable prompts.

## Technical

- **Auth** uses the existing Claude.ai browser session.
- **API and DOM** integration uses Claude.ai’s internal read endpoints and the browser composer for handoffs. See [AGENTS.md](AGENTS.md) for the discovery notes.
- **OCR** runs Tesseract.js v5 in an extension iframe and caches the language data after the first use.
- **Concurrency** is capped at three parallel export fetches and three OCR jobs. Library sync fetches chats in batches of 20.
