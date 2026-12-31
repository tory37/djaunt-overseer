# Overseer phone API, version 1

The host on the computer serves this API to a paired phone, over Tailscale only. Types: `src/phoneProtocol.ts`. Sample messages that the tests keep in step with the host: `test/fixtures/phone/api.json` and `chat-<ai>.json`.

## Connecting

- Plain HTTP and WebSocket on port 47653. Tailscale encrypts the traffic between the two devices.
- Use the `host` name from the pairing code (`<computer>.<tailnet>.ts.net`). Android blocks plain HTTP by default, and a network security config can allow it for `ts.net` subdomains alone. `address` is the fallback when the name doesn't resolve.
- The port is closed while no phone is paired and no pairing code is showing.

Every request and the WebSocket upgrade need these headers:

| Header | Value |
|---|---|
| `Authorization` | `Bearer <token>` (not for `POST /v1/pair`) |
| `X-Overseer-Protocol` | `1` |
| `Host` | The name or address from the pairing code, with the port. HTTP clients set it. |
| `Content-Type` | `application/json`, on a request with a body. `application/octet-stream` for a file. |

Never send `Origin` or any `Sec-Fetch-*` header: the host takes the sender for a browser and answers 403. Some WebSocket clients add `Origin` by themselves, so remove it.

## Errors

A failed request answers `{"error": "<code>", "message": "<text to show>"}`.

| Status | Codes |
|---|---|
| 400 | `badRequest`, `folderNotOffered`, `cliNotInstalled`, `codeIncomplete` |
| 401 | `unauthorized`: never paired, or revoked. Forget the token and pair again. |
| 403 | `pairingRefused`, `browserBlocked`, `wrongHost` |
| 404 | `notFound` |
| 409 | `askGone`, `askTooLong`, `alreadyRunning`, `notRunning`, `notHosted`, `notAtPrompt`, `screenChanged`, `modelNotSwitched`, `folderMissing`, `folderExists`, `folderNotMade`, `chatChanged`, `cantTakeOver`, `cantEnd`, `groupGone`, `groupsUnknown`, `takeOverStarted`, `cantNotify`, `signInFailed` |
| 413 | `tooLarge` |
| 426 | `updateNeeded`, with `update` (`"phone"` or `"computer"`: the side to update) and the host's `protocol` |
| 429 | `tooManyRequests` |
| 500 | `internal` |

A connection that is refused or times out means the computer is off, Tailscale is down, or Overseer Mobile is off.

## Pairing

The QR code holds a link:

```
overseer://pair?v=1&host=<name>&address=<ip>&port=47653&secret=<secret>&expires=<ms since 1970>
```

Scan it inside the app. Don't register `overseer://` as a system link, because another app could register it too and receive the secret.

`POST /v1/pair` with `{"secret", "phoneName"}` answers `{"phoneId", "token", "computerName", "protocol"}`. The code works once, for 5 minutes. Wrong guesses don't use it up; too many of them get `tooManyRequests`, but the right code still works. A version mismatch doesn't use it up. Keep the token in encrypted storage: the host has only its hash and can't show it again.

## Requests

| Request | Body | Answer |
|---|---|---|
| `GET /v1/status` | | `{phoneId, computerName, protocol}` |
| `GET /v1/sessions` | | `{sessions, groups?}` |
| `POST /v1/groups` | `{requestId, name}` | `{groupId}` |
| `POST /v1/groups/:id/rename` | `{requestId, name}` | `{}` |
| `POST /v1/groups/:id/delete` | `{requestId}` | `{}` |
| `POST /v1/groups/order` | `{requestId, groupIds}` | `{}` |
| `POST /v1/sessions/:id/move` | `{requestId, groupId}` | `{}` |
| `GET /v1/asks` | | `{asks}` |
| `POST /v1/sessions/:id/asks/:askId/answer` | `{requestId, decision, message?, answers?}` | `{}` |
| `GET /v1/usage` | | `{usage}`, up to about 20 seconds later |
| `POST /v1/files?name=` | The file's bytes | `{path}` |
| `POST /v1/notifications` | `{token}` | `{canNotify}` |
| `POST /v1/notifications/test` | `{}` | `{}` |
| `POST /v1/sign-in` | | `{signInId, url}`, up to about 20 seconds later |
| `POST /v1/sign-in/code` | `{requestId, signInId, code}` | `{}`, up to about 45 seconds later |
| `GET /v1/start-options` | | `{folders, projects, places, ais, claudeModels, commands}` |
| `POST /v1/sessions` | `{requestId, folder or newFolder, cli, name?, prompt?, groupId?, model?}` | `{sessionId}` |
| `GET /v1/sessions/:id/messages?before=&limit=` | | `{messages, before, after}` |
| `GET /v1/sessions/:id/file?path=` | | The file's bytes (see "Reading files") |
| `GET /v1/sessions/:id/files?dir=` | | `{folder, dir, parent, entries, isCut}` |
| `POST /v1/sessions/:id/prompt` | `{requestId, text}` | `{}` |
| `GET /v1/sessions/:id/screen` | | `{screenId, text}` (see "Screens") |
| `POST /v1/sessions/:id/screen/input` | `{requestId, screenId, key or text}` | `{screenId, text}`, up to about 2 seconds later |
| `POST /v1/sessions/:id/model` | `{requestId, model}` | `{}`, up to about 30 seconds later (see "Models") |
| `POST /v1/sessions/:id/stop` | | `{}` |
| `POST /v1/sessions/:id/suspend` | | `{}`, up to about 25 seconds later |
| `POST /v1/sessions/:id/remove` | | `{}`, up to about 25 seconds later (see "Removing") |
| `POST /v1/sessions/:id/resume` | | `{}` |
| `GET /v1/sessions/:id/take-over` | | `{canTakeOver, reason, activity, backgroundWork}` |
| `POST /v1/sessions/:id/take-over` | `{requestId, when}` | `{}` |
| `POST /v1/sessions/:id/take-over/cancel` | `{requestId}` | `{}` |
| `POST /v1/terminal-stall` | `{stage}` | `{}` (see "Screens") |
| `GET /v1/app` | | `{release}`, or `{release: null}` |
| `GET /v1/app/apk` | | The APK's bytes |

`requestId` is a random id (letters, digits, `_`, `.`, `-`, up to 128). If an answer is lost, send the same request with the same `requestId`: it runs once, and both get the first answer, also when that was an error. Use a new one when the user tries again. The host forgets them when it restarts.

### Sessions

In sidebar order. Sessions the sidebar doesn't have yet come last, with `group: null`.

```json
{"sessionId": "...", "title": "Fix the build", "group": "Work", "groupId": "...", "status": "Blocked", "ai": "claude",
 "folder": "C:\\Code\\app", "state": "working", "isHosted": true}
```

- `ai`: `claude`, `codex` or `agy`. `group`, `groupId`, `status` and `folder` can be `null`.
- `state`: `working`, `ready` (finished, not looked at yet), `idle`, `suspended`. Reading a chat marks it as looked at while VS Code is closed.
- `isHosted: false`: read-only. Only the chat can be read. A suspended session can be resumed and a running one taken over (see "Taking over"); both make it hosted.
- `takeOver`: missing, or how a take over of this session goes (see "Taking over").
- `launchId`: a new Codex or Antigravity session has no id of its own until its first prompt. Until then `sessionId` is the launch id. Both ids work in every request.
- `needsAnswer: true`: the session waits for an answer that a phone can give (see "Asks"). The field is missing otherwise, and `state` keeps its own value.
- `needsScreen: true`: the session waits for something that only its screen shows, so offer the screen (see "Screens"). Either a session that a phone started with a first prompt hasn't started its chat, and its screen stands still, and no chat exists that could be its own, or Claude asks in its terminal and no ask is pending. The field is missing otherwise, and from an older host.
- `isCompacting: true`: Claude is compacting the chat. The field is missing otherwise, and `state` is `working` meanwhile. It needs Overseer's compact hooks in Claude's settings.
- `context`: `{"usedPercent": 18, "tokens": 70002}`, how full the chat's context is. For Claude, 100 is where it compacts by itself. Missing while the host doesn't know: for Antigravity, for a session outside the host, before the first answer, and between a compaction and the next answer.
- `model`: such as `Opus 5.6`, or Claude's own id for a model without such a name. Missing while the host doesn't know it: for the other AIs, for a session outside the host, and until Claude's status line has run.
- After `/clear`, a hosted Claude session shows up under a new `sessionId`.

### Taking over

Moves a running session with `isHosted: false` into the host: its program on the computer ends, and the same chat is resumed in the host.

Ask `GET .../take-over` first and show the user what it says:

- `canTakeOver: false`: `reason` is the text to show. The host only ends a program that it can prove to be this session's. It can't for `codex` and `agy`, whose files don't name their program.
- `activity`: `idle` (safe now), `busy` (a turn runs), `background` (`backgroundWork` counts `subagents`, `shells`, `monitors` and `wakeups`, which end with the program), or `unknown` (the chat doesn't tell, and `backgroundWork` is `null`).
- A text that was typed on the computer but not sent is always lost, and the host can't see if there is one. Say so before the user confirms.

Then send `when`:

- `"now"` ends the program at once, also in the middle of a turn.
- `"idle"` waits until the turn and all background work are over, for up to 4 hours. The wait goes on without the phone. It ends when every phone that asked for it is removed, or when Overseer Mobile is turned off. Cancel it with `.../take-over/cancel`, or on the computer.

`{}` means it was proven and has started or waits. `cantTakeOver` means nothing was changed. The rest is in the session list, so follow it over the live connection. `takeOver` is:

- `{"stage": "waiting", "endsAtMs"}`: a second request joins it, and `"now"` ends the wait early.
- `{"stage": "running"}`: the state can be `suspended` for a moment, so don't offer Resume. Cancelling gets `takeOverStarted`.
- `{"stage": "failed", "message"}`: show the message. The session either still runs as before, or is `suspended` and can be resumed. `cancel` clears the message, and so does another try.
- Missing with `isHosted: true`: done.

### Groups

`groups` lists the sidebar's groups in its order, as `{groupId, title}`, with the empty ones. Ungrouped has `groupId: null` and is there only while it holds a session. `groups` is missing until VS Code has told the host its groups, and then every edit fails with `groupsUnknown`.

- A name is one line of up to 100 characters. A new group comes first.
- A deleted group's sessions go to Ungrouped.
- `order` takes the group ids in their new order, with `null` for Ungrouped. Groups it doesn't name follow.
- `move` with `groupId: null` puts the session in Ungrouped. A moved session comes first in its group.
- `groupGone`: no group has that id any more.

The groups belong to VS Code. The host shows an edit at once and keeps it until VS Code has made it too, so it also works while VS Code is closed.

### Removing

Ends the session at once, also in the middle of a turn, and takes it off the list here and in the VS Code sidebar. Ask the user first. Its chat stays saved on the computer, where All Sessions can resume it.

- A suspended session only leaves the list.
- A Claude that runs outside the host is ended only when it is proven to run this session. Otherwise the answer is `cantEnd` with the text to show, and nothing was changed. It is always that for a running `codex` or `agy` outside the host.
- A take over that waits is cancelled. One that runs gets `takeOverStarted`.
- `notFound` after a lost answer means it was removed.

### Starting

- `folder` must be one of `folders` (recent) or `projects` (those in the user's main folders, sorted, up to 500), character for character. A folder can be in both.
- `newFolder`: `{place, name}` makes a folder and starts in it. `place` must be one of `places`, character for character. `name` is one folder name of up to 100 characters that Windows can store, not starting with `-`, `.` or `$`. `folderExists`: the name is taken. `folder` is ignored.
- A main folder that can't be read within 5 seconds, such as one on a lost drive, is left out of `projects` and `places`.
- `projects` and `places` are empty until the user sets a main folder in Overseer's settings, and missing from an older host.
- `name`: one line, up to 100 characters, not starting with `-`. `prompt`: up to 8,000 characters. Line breaks in a first prompt become spaces.
- `commands` are the user's saved prompts. Ask for each of `parameters` and replace `{parameter}` in `prompt` before sending it.
- A first prompt that is a slash command with a path in it, such as `/review src/app`, may reach the AI as plain text. Start without a prompt and send it with `prompt` instead.

### Models

`claudeModels` in the start options lists `{alias, name, description}`. An older host leaves it out. `model` in a request is one of the aliases, which Claude takes as the latest model of that family. Only Claude sessions take one.

- A new session with a `model` starts on it. Without one, it starts on the user's default.
- `POST /v1/sessions/:id/model` switches a hosted session. The host works Claude's own `/model` menu with its key for this session only, so the user's default stays. If Claude asks to confirm because the chat is cached, the host says yes.
- Like a prompt, it replaces a draft in the session's prompt box, and `notAtPrompt` means the session is asking something.
- `modelNotSwitched`: Claude is working, or its menu didn't answer as expected. The host closes the menu again.

### Prompting

Up to 100,000 characters. Control characters are removed. It replaces a draft in the session's prompt box. The host types the prompt and presses Enter only once it has proved that the prompt box holds it, which can take some seconds. `notAtPrompt` means the session is asking something, such as a permission, or is still starting: offer its screen (see "Screens"). While an ask is pending, every prompt gets `notAtPrompt`.

### Screens

What a hosted session's terminal shows, as text, and keys to answer it. It works for every question of every AI, without a terminal view.

- `text` is the visible screen with its layout, so show it in a monospace font. It has no colors, and no spaces or empty lines at the end. Show it as plain text, never as Markdown or links.
- `screenId` stays the same while the text does.
- Input needs the `screenId` that the user saw. `screenChanged` means the screen shows something else by now, and nothing was typed: show the new screen first.
- `key`: `up`, `down`, `left`, `right`, `enter`, `escape`, `tab` or `space`. `text`: one line of up to 4,000 characters without control characters, typed without Enter. Send one of the two.
- The answer is the screen after the input, once it stands still, or as it is after about 1.5 seconds. Read it again if it can still change.
- While an ask is pending, input gets `notAtPrompt`: answer the ask.

`POST /v1/terminal-stall` tells the host that the app's terminal view got stuck, for its log. `stage` is the step that never came: `page`, `size` or `draw`.

### Files

`POST /v1/files?name=<name>` saves a file on the computer, for a prompt to name. It needs no session, so it also works before a new one.

- The answer's `path` is absolute. Put it in the prompt's text between backticks: ``Look at `C:\...\photo.png` ``. Claude Code turns a bare path to a picture into an attachment, and the host could then not prove that the prompt box holds the prompt.
- Up to 50 MB, otherwise `tooLarge`. `Content-Length` is optional. The upload breaks off after 60 seconds without data.
- The host changes a name that Windows can't store, so use the name at the end of `path`.
- Sending a file again saves a second copy, which does no harm. An upload that broke off leaves nothing behind.
- The files are kept for 30 days, in `uploads` in the host's data directory. Nothing opens or runs them by itself.
- A host that doesn't know this request answers `notFound`: Overseer on the computer needs an update.

### Reading files

A phone can read the files a session's chat names (`files` in "Chat messages") and browse the session's folder. Nothing is ever written or deleted.

`GET .../file?path=<absolute path>` sends one file:

- Send `path` back as the host gave it, from `files` or a folder entry.
- Allowed when the file, after links, is inside the session's folder, or the host named it in this session's `files` since it started. After a host restart, read the chat again first.
- `Content-Type` comes from the extension: `image/png` and the other images, `text/markdown; charset=utf-8`, `text/plain; charset=utf-8` for other text, or `application/octet-stream`. With `Content-Length`, `Content-Disposition: attachment`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, and `X-File-Modified-Ms`: the sent file's modified time, whole milliseconds.
- `notFound`: missing, not allowed, refused, or not a file. The phone can't tell which.
- `tooLarge`: over 25 MB.
- It breaks off when the phone is revoked or Overseer Mobile is turned off, and after 60 seconds in which the phone reads nothing.

`GET .../files?dir=<absolute path>` lists a folder. Without `dir`, the session's folder.

```json
{"folder": "C:\\Code\\app", "dir": "C:\\Code\\app\\src", "parent": "C:\\Code\\app", "isCut": false,
 "entries": [{"name": "main.ts", "path": "C:\\Code\\app\\src\\main.ts", "isFolder": false, "sizeBytes": 812,
 "modifiedAtMs": 1767323041000, "kind": "text"}]}
```

- `dir` must be inside the session's folder, after links. `parent` is `null` at the session's folder.
- Folders first, then files, each by name without case. A folder has `sizeBytes: 0` and `kind: "other"`.
- Links and refused files are left out. `.git` and `node_modules` are listed, but list empty when opened.
- Up to 2,000 entries, then `isCut: true`.
- `notFound`: the session has no folder, the folder is inside a refused folder, or `dir` is outside it, refused or not a folder. `folderMissing`: the folder is gone.

Refused files are never named, listed or sent:

- By name, without case: `.env` and `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`, `id_rsa*`, `id_ed25519*`, `id_ecdsa*`, `*.ppk`, `.npmrc`, `.netrc`, `.git-credentials`, `credentials*` and `*secret*` (except source code: kt, java, ts, tsx, js, jsx, py, rs, go, cs, cpp, c, h, swift, rb, php, dart, gd), `*service-account*.json`, `google-services.json`, `.credentials.json`, `*.env`, `.envrc`, `.claude.json`, `auth.json`, `hosts.yml`, `.pypirc`, `.pgpass`, `*.kdbx`, `*.tfstate`, `*.tfstate.*`, `known_hosts`, `authorized_keys`.
- By any folder in the path: `.ssh`, `.gnupg`, `.aws`, `.azure`, `.kube`, `.docker`, `.overseer-mobile`, `.git`, `secrets`, `.secrets`, `gcloud`, `.password-store`, and the host's data directory.
- Network paths, also when a link leads to one, and on Windows any path with a `:` after the drive (a file's stream, such as `::$DATA`).

### Asks

An ask is a permission request or a question from a hosted Claude session, or the question of a hosted Claude or Codex session whether to trust its folder. Everything else that Codex and Antigravity ask stays in their terminals.

```json
{"askId": "...", "sessionId": "...", "askedAtMs": 1767323041000, "folder": "C:\\Code\\app", "agentName": null,
 "kind": "permission", "toolName": "Bash", "fields": [{"name": "command", "text": "git push"}], "isCut": false}
{"askId": "...", "sessionId": "...", "askedAtMs": 1767323042000, "folder": "C:\\Code\\app", "agentName": null,
 "kind": "question", "questions": [{"header": "Color", "question": "Which color?", "isMultiSelect": false,
 "options": [{"label": "Red", "description": "Warm", "preview": "..."}]}]}
```

- `fields` is the tool's whole input. Show all of it, and wrap long text: never shorten it on the screen.
- `isCut: true`: the input is too long to send whole, and the cut fields have `isCut` too. Such an ask can be denied, but to allow it the user must open the terminal (`askTooLong`).
- The text can come from a hostile file. The host replaces characters that are invisible or change the reading order with a mark such as `⟨U+202E⟩`. It does not mark letters that only look like other letters. Show everything as plain text, never as Markdown or links.
- `agentName` is the subagent that asks, or `null`.
- Before Claude or Codex starts in a folder for the first time, it asks whether to trust it. That comes as a `permission` with `isFolderTrust: true`, and its `fields` say what trust means for that AI. `allow` trusts the folder for good, so never call it a one-time permission, and `deny` ends the session. When the question has other words than the host knows, or names another folder, it stays in the terminal, and `needsScreen` offers its screen.

Answers:

| `decision` | For | Also send |
|---|---|---|
| `allow` | `permission` | Nothing. It allows this one use, except with `isFolderTrust`. There is no "always allow". |
| `deny` | Both kinds | `message`, optional, up to 4,000 characters, which Claude reads, except with `isFolderTrust` |
| `answer` | `question` | `answers`: one `{"selected": [<option indexes>], "text": "<free text>"}` for each question, in order |

Every question needs an answer. With `isMultiSelect: false` that is one option or a text. Otherwise it is any number of options, and a text if wanted.

The first answer wins. `askGone` means the ask was answered, moved or closed already, or belongs to another session. The host holds an ask only while a phone has a live connection or can be notified (see "Notifications"), for 7 days at most, and never while its VS Code tab is in front. Opening the session's terminal or typing in it moves the ask to the terminal, also when a phone does that. Nothing but an answer ever allows or denies: an ask that ends in any other way is asked in the terminal as usual.

### Signing in to Claude

When Claude's sign-in on the computer has run out, its answer in the chat is a message with `needsSignIn: true`. The phone can then sign in for the computer, without anyone there:

1. `POST /v1/sign-in` starts Claude's own sign-in and answers with its `url`. Open it in the phone's browser.
2. The page ends with a code. Send it as `code`, whole, with the `#` in the middle.

- `codeIncomplete`: not a whole code. The same link still works.
- `signInFailed`: Claude refused the code, or the sign-in is over. Start again with a new link.
- If the answer to `code` is lost, send it again with the same `requestId`. The link still works.
- One sign-in runs at a time. A new one ends the one before, also another phone's. It ends by itself after 10 minutes.
- Show or keep the code nowhere, and never log it.
- It signs in the whole computer. Nothing is sent again by itself, so let the user send the failed prompt once more.

### Notifications

The host sends them through Firebase, so they arrive while the app is closed and off Tailscale. The computer needs a Firebase service account key in `~/.overseer-mobile/firebase-service-account.json`.

1. `POST /v1/notifications` with the phone's Firebase registration `token`. Send it again whenever Firebase changes it and after pairing. `null` turns them off. `canNotify: false` means the computer has no key yet.
2. `POST /v1/notifications/test` sends one now. `cantNotify` has the reason when that fails.

Each is a data message, so the app shows it in its own words:

```json
{"kind": "needsAnswer", "phoneId": "<the phoneId from pairing>", "sessionId": "..."}
```

- `kind`: `needsAnswer` (a session asks something that the phone can answer, with an ask or on its screen), `finished` (a hosted session's turn ended) or `test`, which has no `sessionId`.
- `phoneId` tells the app which of its paired computers sent it.
- Google can read these fields. Nothing a person wrote is ever in them.
- `needsAnswer` for `needsScreen` comes once each time the session starts to need it, and not while its tab is in front in VS Code. For an ask, it comes once more if the question is still open 10 minutes after it was asked, or later if a phone has a live connection then.
- None is sent while any phone has a live connection. `finished` isn't sent either while someone uses a terminal tab in VS Code.
- The host forgets a token that Firebase calls dead.

### Usage limits

How much of each AI's limits is used. The numbers are the last ones each AI gave this computer, so show their age.

```json
{"readAtMs": 1767323100000, "ais": [
 {"ai": "claude", "unavailable": null, "windows": [
  {"kind": "short", "windowMinutes": 300, "group": null, "usedPercent": 23.5,
   "resetsAtMs": 1767326700000, "measuredAtMs": 1767322980000}]},
 {"ai": "agy", "unavailable": "notInstalled", "windows": []}]}
```

- `kind`: `short` (a day or less), `weekly` or `other`. An AI can report one, both or none.
- `group`: the models that share the limit, or `null`. Antigravity has a short and a weekly window for each of its groups.
- `usedPercent`: 0 to 100. `null` means the window has reset since it was measured, so the number is unknown. Never show it as 0%.
- `resetsAtMs` can be `null`. The window has then reset at the latest `windowMinutes` after `measuredAtMs`.
- A window can reset while the phone is offline. Take its number off the screen then.
- `readAtMs` is the computer's clock when it sent this. The difference to the phone's clock corrects all the other times.
- `unavailable` is set only when `windows` is empty: `noData` (no session has reported any lately), `notInstalled`, `tooOld` (agy before 1.5.22) or `failed`.
- Claude and Codex numbers change only when a session runs. The host asks Antigravity every 5 minutes while a phone is connected, and for this request when the last time is over a minute ago.
- A host that doesn't know this request answers `notFound`: Overseer on the computer needs an update.

## App updates

The host offers the app that `mobile/scripts/publish-app.mjs` put in the `app` folder of its data directory. It offers one version, the newest.

```json
{"versionCode": 8, "versionName": "1.0.8", "sizeBytes": 18000000, "sha256": "<hex>",
 "notes": [{"versionCode": 8, "versionName": "1.0.8", "text": "Faster reconnects."}]}
```

- `notes` is newest first, up to 30 versions back. Show those newer than the installed one.
- Both requests need the token, but answer any `X-Overseer-Protocol`, so an app that is too old can still update.
- `GET /v1/app/apk` is `notFound` without an app. It breaks off when the phone is revoked or Overseer Mobile is turned off, and after 60 seconds in which the phone reads nothing. A new version can arrive between the two requests, so check the size and `sha256`.
- Before installing, the phone refuses another package name, an equal or older version, another signing certificate, or a wrong `sha256`.

## Chat messages

Every message has `id` (unique in its session, and stable) and `atMs` (or `null`).

| `kind` | Fields |
|---|---|
| `user`, `assistant`, `notice` | `text` |
| `toolCall` | `callId`, `name`, `summary` (one line), `input` |
| `toolResult` | `callId`, `text`, `isError` |

`assistant` and `toolCall` can have `files`, the files they name, missing when there are none:

```json
"files": [{"path": "C:\\Code\\app\\frames\\variant_1.png", "name": "variant_1.png", "kind": "image", "sizeBytes": 1404823,
  "modifiedAtMs": 1767323041000}]
```

- `path` is absolute, in the computer's own form. Read the file with it (see "Reading files").
- `kind`: `image` (png, jpg, jpeg, gif, webp, bmp), `text` (source, config, logs, csv, Markdown and other text, or no extension, under 1 MB and no NUL byte in its first 8 KB), or `other`.
- Up to 12, in the order the message names them, each once. Only files that existed when the host read the message, and are not refused. Each page and each live batch looks again, so a file made later shows on the next message that names it.
- From a `toolCall`: its `file_path`, `path`, `notebook_path` and `AbsolutePath`. From `assistant` text: absolute paths (also `/c/...`), paths relative to the session's folder, also in backticks and Markdown links, and file names with an extension. A relative path or a name is looked for in the session's folder, then in the 50 folders the chat named last before that message: by absolute path, or by a path that was found in the session's folder. Reading an older page never changes what a newer message names. A replaced transcript starts with no folders; files already given stay readable.
- A page looks up at most 500 paths, newest messages first; a folder's names count once, so a word such as `Node.js` that names no file costs nothing more. When that runs out, older messages on the page come without `files`; they get them when read again in a smaller page.
- `watchChat` with a saved `after` first reads the page before it, so the live chat knows the folders named earlier, also after the host restarted.
- A text is read up to its 40th different path.
- `modifiedAtMs`: whole milliseconds. A file's version is `sizeBytes` plus `modifiedAtMs`; the file request answers with the real one in `Content-Length` and `X-File-Modified-Ms`.

Show a call and the result with the same `callId` as one collapsed row. A result can be on a later page than its call, and a call without one is still running or was interrupted. `isTruncated: true` means the host cut the text. `assistant` text is Markdown. Messages arrive when the AI has written them, not word by word. Skip a `kind` you don't know.

Loading a chat without gaps or repeats:

1. `GET .../messages` gives the newest page, oldest message first. `limit` is about 50 by default, 200 at most. A page ends on a whole transcript line, so it can hold a few more.
2. For earlier messages, ask again with `before` set to the page's `before`. `null` means the start was reached. A page can be empty and still have a `before`.
3. Send `watchChat` with the first page's `after`. Save the `after` of every `messages` event once its messages are stored.
4. After a reconnect, send `watchChat` with the saved `after`.
5. On `chatReset`, or `chatChanged` from a page, the chat was replaced or is too far ahead: load it from step 1.

Cursors are opaque text. `"start"` is the cursor of a chat that has no messages yet.

## Live connection

`GET /v1/live` upgrades to a WebSocket with JSON text messages. One connection follows the session list, one chat and one terminal. A phone can have 4 connections.

To the host:

| Message | Effect |
|---|---|
| `{"type":"watchChat","sessionId","after"}` | Streams that chat. Replaces the chat watched before. |
| `{"type":"unwatchChat"}` | Stops it. |
| `{"type":"attach","sessionId","cols","rows"}` | Shows that session's terminal. Hosted sessions only. |
| `{"type":"input","data"}` | Types raw keys into it. |
| `{"type":"resize","cols","rows"}` | Resizes it, 1 to 1000. |
| `{"type":"detach"}` | Leaves it. The session runs on. |

From the host:

| Message | Meaning |
|---|---|
| `sessions` with `sessions`, `groups?` | The whole list: on connect and after every change. |
| `asks` with `asks` | All pending asks of every session: on connect and after every change. |
| `usage` with `usage` | All usage limits (see "Usage limits"): soon after connecting and after every change. |
| `askClosed` with `askId`, `sessionId`, `outcome` | That ask ended: `allowed`, `denied`, `answered`, `movedToTerminal`, `expired` (both: the terminal may still ask it), or `withdrawn` (Claude no longer asks, or it was answered on the computer). |
| `messages` with `sessionId`, `messages`, `after` | New chat messages. |
| `chatReset` with `sessionId` | Load the chat again. The watch ended. |
| `attached` with `sessionId` | Terminal messages from here on are this session's. |
| `screen` with `data` | Clear the terminal and write this. It can come again after a slow spell. |
| `output` with `data` | Write this. |
| `exit` with `exitCode` | The program ended. |
| `error` with `code`, `message` | The last message was refused, or the watch failed. The connection stays open. |

The terminal has one size, and the last client that typed or resized sets it, so a phone and a VS Code tab take turns.

The host pings every 20 seconds and drops a connection that doesn't answer. Close codes: 4001 revoked, 4002 Overseer Mobile was turned off, 1008 too many messages. A close code can get lost, so reconnect and let the answer (401, or no answer) decide.

## Limits

Per phone: bursts of 60 requests, then 20 a second, and bursts of 300 live messages, then 100 a second. A body is up to 512 KB (a file: 50 MB), a live message up to 256 KB. A file sent to the phone is up to 25 MB.
