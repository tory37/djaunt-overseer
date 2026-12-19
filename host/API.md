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
| `Content-Type` | `application/json`, on a request with a body |

Never send `Origin` or any `Sec-Fetch-*` header: the host takes the sender for a browser and answers 403. Some WebSocket clients add `Origin` by themselves, so remove it.

## Errors

A failed request answers `{"error": "<code>", "message": "<text to show>"}`.

| Status | Codes |
|---|---|
| 400 | `badRequest`, `folderNotOffered`, `cliNotInstalled` |
| 401 | `unauthorized`: never paired, or revoked. Forget the token and pair again. |
| 403 | `pairingRefused`, `browserBlocked`, `wrongHost` |
| 404 | `notFound` |
| 409 | `alreadyRunning`, `notRunning`, `notHosted`, `notAtPrompt`, `folderMissing`, `chatChanged` |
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
| `GET /v1/sessions` | | `{sessions}` |
| `GET /v1/start-options` | | `{folders, ais, commands}` |
| `POST /v1/sessions` | `{requestId, folder, cli, name?, prompt?}` | `{sessionId}` |
| `GET /v1/sessions/:id/messages?before=&limit=` | | `{messages, before, after}` |
| `POST /v1/sessions/:id/prompt` | `{requestId, text}` | `{}` |
| `POST /v1/sessions/:id/stop` | | `{}` |
| `POST /v1/sessions/:id/suspend` | | `{}`, up to about 25 seconds later |
| `POST /v1/sessions/:id/resume` | | `{}` |
| `GET /v1/app` | | `{release}`, or `{release: null}` |
| `GET /v1/app/apk` | | The APK's bytes |

`requestId` is a random id (letters, digits, `_`, `.`, `-`, up to 128). If an answer is lost, send the same request with the same `requestId`: it runs once, and both get the first answer, also when that was an error. Use a new one when the user tries again. The host forgets them when it restarts.

### Sessions

In sidebar order. Sessions the sidebar doesn't have yet come last, with `group: null`.

```json
{"sessionId": "...", "title": "Fix the build", "group": "Work", "status": "Blocked", "ai": "claude",
 "folder": "C:\\Code\\app", "state": "working", "isHosted": true}
```

- `ai`: `claude`, `codex` or `agy`. `group`, `status` and `folder` can be `null`.
- `state`: `working`, `ready` (finished, not looked at yet), `idle`, `suspended`. Reading a chat marks it as looked at while VS Code is closed.
- `isHosted: false`: read-only. Only the chat can be read, and a suspended session can be resumed, which makes it hosted.
- `launchId`: a new Codex or Antigravity session has no id of its own until its first prompt. Until then `sessionId` is the launch id. Both ids work in every request.
- After `/clear`, a hosted Claude session shows up under a new `sessionId`.

### Starting

- `folder` must be one of `folders`, character for character.
- `name`: one line, up to 100 characters, not starting with `-`. `prompt`: up to 8,000 characters. Line breaks in a first prompt become spaces.
- `commands` are the user's saved prompts. Ask for each of `parameters` and replace `{parameter}` in `prompt` before sending it.
- A first prompt that is a slash command with a path in it, such as `/review src/app`, may reach the AI as plain text. Start without a prompt and send it with `prompt` instead.

### Prompting

Up to 100,000 characters. Control characters are removed. It replaces a draft in the session's prompt box. The host types the prompt and presses Enter only once it has proved that the prompt box holds it, which can take some seconds. `notAtPrompt` means the session is asking something, such as a permission, or is still starting: offer its terminal.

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
| `sessions` with `sessions` | The whole list: on connect and after every change. |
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

Per phone: bursts of 60 requests, then 20 a second, and bursts of 300 live messages, then 100 a second. A body is up to 512 KB, a live message up to 256 KB.
