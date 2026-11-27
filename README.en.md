<p align="center">
  <img src="build/icon.png" width="160" alt="Momo">
</p>

<h1 align="center">Momo (墨墨)</h1>

<p align="center">An AI writing assistant for long-form fiction that runs on your own computer. The AI only proposes; you decide what goes in.</p>

<p align="center"><a href="README.md">简体中文</a> · <b>English</b></p>

---

Momo is a desktop app for macOS and Windows. Each book is a folder on your disk: chapters, outlines and world-building notes are plain Markdown files. Nothing is uploaded and nothing is locked into a format, so you can open your books without Momo.

You bring your own model (Anthropic, OpenAI or Gemini compatible APIs: official endpoints, proxies or local models). The AI can read the whole book, plan outlines, write chapters and keep notes up to date, but it **cannot write to any file**. Every change is a proposal that you review in a diff view, accepting or rejecting each part. Nothing touches the book until you click Apply.

> The app's interface is currently in Simplified Chinese only, and it is designed for writing fiction in Chinese.

## Features

**Writing**
- Bookshelf, volumes, chapters, outlines (whole-book / volume / chapter), setting cards (characters, factions, places, power systems, items, glossary), a foreshadowing table and a timeline, all with ready-made templates.
- The editor has focus mode, typewriter scrolling, find in chapter and find-and-replace across the book, plus snapshots and version history.

**AI roles that split the work**
- **Assistant**: talks with you in the chat panel, makes small edits, plans outlines and builds settings.
- **Writer**: writes a full chapter from its outline. It never sees the chat history; it gets a "writing pack" assembled by the app: the chapter outline, volume outline, current state of the characters in the scene, open foreshadowing, the end of the previous chapter, and your instructions.
- **Archivist**: after a chapter is written, updates character states, foreshadowing, the timeline and the next few chapter outlines, so the next chapter starts from the latest facts.
- **Reviewer**: checks logic only (contradictions, broken cause and effect, characters knowing things they shouldn't), not style. Serious problems go to a fixer that rewrites only those sentences, never the whole chapter.

**You have the final say**
- Reviews look like a code diff: original on the left, the AI's version on the right, with only the changed characters marked. Accept, reject (with a reason) or edit each change yourself.
- Rejection reasons are sent back to the AI and saved to the book's "author requirements".
- If reviewing every change is too slow, turn on Auto mode: proposals are applied directly and each one can be undone. Auto mode also allows writing several chapters in a row, at most 3 at a time, then it stops for you to read.

**Reference books**
- Import other novels (txt / md). The AI distills their prose style, structure and world-building techniques into profiles and writes with those techniques, **without copying content**.
- Drafts are compared word by word against the reference books. Copied sentences and borrowed names are flagged during review.

**Also**
- Dark, light and paper themes.
- Logs for every turn: model calls, tokens used, cache hits.
- API keys are encrypted with the system keychain and stored locally.

## Download

Get the installers from [Releases](../../releases):

| System | File |
|---|---|
| macOS (Apple Silicon) | `momo-<version>-mac-arm64.dmg` |
| macOS (Intel) | `momo-<version>-mac-x64.dmg` |
| Windows | `momo-<version>-win-x64.exe` (installer) or `.zip` (portable) |

The installers are not code-signed, so the system will block the first launch:

- **macOS**: when it says the developer cannot be verified, go to System Settings › Privacy & Security and click "Open Anyway" at the bottom.
- **Windows**: in the SmartScreen dialog, click "More info" › "Run anyway".

## Getting started

1. Open the app and add a model provider at the bottom of the left sidebar (模型服务商): an API endpoint and a key.
2. Create a book. Write the whole-book outline first, then volume and chapter outlines. The Writer follows the chapter outline, so the clearer it is, the less the draft drifts.
3. In the chat panel on the right, ask the Assistant to write chapter 1, or right-click a chapter and hand it to the Writer.
4. When the draft arrives, open the proposal, review it, and click Apply when you're happy.

Books are stored under `Documents/墨墨/novels/`, one folder per book:

```
<book>/
  正文/<volume>/0001-<chapter>.md       chapters
  大纲/总纲.md  大纲/卷纲/  大纲/章纲/   outlines: book / volume / chapter
  设定/角色/ 设定/势力/ 设定/地点/ ...   setting cards
  伏笔.md  时间线.md  作者要求.md       foreshadowing, timeline, author requirements
  .studio/                              snapshots, proposals, trash, logs (used by the app)
```

## Building from source

Requires Node 20+; tests run with [bun](https://bun.sh).

```bash
npm install
npm run dev          # start in development
npm test             # unit tests
npm run typecheck
npm run pack:mac     # build macOS installers
npm run pack:win     # build Windows installers (works on macOS too)
```

Stack: Electron + React + TypeScript, shadcn/ui + Less for the UI, LangGraph.js for the agents.

## More docs (in Chinese)

- [Detailed guide](docs/详细说明.md): every feature in detail, shortcuts, Auto mode and multi-chapter rules, packaging.
- [Multi-role writing architecture](docs/多角色写作架构.md): why the work is split into roles.
- [In-book workspace design](docs/书内工作区设计.md)
- [Architecture overview (web page)](docs/架构说明.html)

## Status

Early stage, used by the author. The Windows build has not been fully tested on real hardware yet. Issues are welcome.
