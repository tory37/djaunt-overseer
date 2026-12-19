# Overseer Mobile

The Android app for Overseer's phone host. This folder has everything below the screens: pairing, network, state, app lock and updates. `WiringCheck.kt` is a placeholder for the real UI. The host's API is in `../host/API.md`.

## Commands

Run these in `mobile/`. They need JDK 17 and Android SDK 36. The tests also need Node and `npm ci` in the repo root and in `host/`, because one test runs the app's client against the real host code.

```bash
./gradlew testDebugUnitTest      # all tests
./gradlew lintDebug
./gradlew assembleDebug          # com.djaunt.overseer.mobile.debug, installs beside the real app
./gradlew assembleRelease        # unsigned until there is a signing key
node scripts/create-signing-key.mjs                  # once; keep a backup of the folder it names
node scripts/publish-app.mjs --notes "What changed"  # signs, then offers the app to paired phones
```

- `OVERSEER_SIGNING_DIR` moves the key folder. `OVERSEER_KEYSTORE`, `OVERSEER_KEYSTORE_PASSWORD` and `OVERSEER_KEY_ALIAS` replace it.
- `publish-app.mjs --host-dir <folder>` writes somewhere other than this computer's host.
- A debug build can't update itself, because it has another package name.

## How a screen gets its state

`AppContainer` (from `OverseerMobileApp.container`) makes every state holder. A screen takes the interface, not the view model, so a preview or a screenshot test can pass the sample from `sample/SampleModels.kt`. `SampleData` has more states to pass to a sample, such as `sessionListTailscaleOff`.

```kotlin
val sessions = viewModel { container.sessionList() }   // the app
SessionListScreen(sessions)
SessionListScreen(SampleSessionList(SampleData.sessionListTailscaleOff))   // a preview
```

`state` is always a `StateFlow`. Collect it with `collectAsStateWithLifecycle()`.

| Screen | Interface and file | From `AppContainer` | State | Actions | Sample |
| --- | --- | --- | --- | --- | --- |
| Pairing | `PairingScreenModel`, `screens/Pairing.kt` | `pairing()` | `PairingState`: `Waiting`, `Pairing`, `Paired(pcId, pcName)`, `Failed(problem)` | `scanned(text)`, `enterByHand(address, code)`, `startOver()` | `SamplePairing` |
| PC list | `PcListScreenModel`, `screens/PcList.kt` | `pcList()` | `pcs: List<PcRow>`, `selected` | `select`, `rename`, `unpair` | `SamplePcList` |
| Session list | `SessionListScreenModel`, `screens/SessionList.kt` | `sessionList()` | `status`, `pcName`, `groups`, `query`, `matches`, `isAnyWorking`, `lastOnlineAtMs` | `retry`, `toggleGroup`, `search` | `SampleSessionList` |
| Chat | `ChatScreenModel`, `screens/Chat.kt` | `chat(sessionId)` | `status`, `session`, `items`, `outgoing`, `hasOlder`, `isLoadingOlder`, `didOlderFail`, `connectionFailure`, `pendingAction`, `actionFailure`, `commands` | `loadOlder`, `sendPrompt`, `retryPrompt`, `discardPrompt`, `stop`, `suspendSession`, `resume`, `dismissActionFailure`, `loadCommands`, `retryConnection` | `SampleChat` |
| New session | `NewSessionScreenModel`, `screens/NewSession.kt` | `newSession()` | `options`, `folders`, `ais`, `commands`, the form, `canStart`, `start` | `loadOptions`, `chooseFolder`, `chooseAi`, `setName`, `setPrompt`, `start` | `SampleNewSession` |
| Terminal | `TerminalScreenModel`, `screens/Terminal.kt` | `terminal(sessionId)` | `status: StateFlow<TerminalStatus>`, `output: Flow<TerminalOutput>` | `attach(cols, rows)`, `resize`, `type`, `press(TerminalKey)`, `detach` | `SampleTerminal` |
| Updates | `UpdateScreenModel`, `update/AppUpdater.kt` | `updater` | `installedVersionName`, `available`, `isOffered`, `isChecking`, `checkResult`, `install` | `checkNow`, `dismissCheckResult`, `notNow`, `install`, `cancelDownload` | `SampleUpdates` |
| App lock | `AppLockScreenModel`, `lock/AppLock.kt` | `appLock` | `isEnabled`, `gate`, `canAsk` | `setEnabled`, `unlock(ownerCheck)` | `SampleAppLock` |
| Theme | `ThemeChoice`, `theme/ThemeChoice.kt` | `theme` | `current: StateFlow<OverseerTheme>` | `choose(theme)` | none: use `OverseerTheme` |

`chat`, `newSession` and `terminal` return null when the selected computer has to be paired again, so look at `PcListState.selected` and its `needsPairing` first. Create them with `viewModel(key = sessionId) { ... }`, never outside a view model store: they start work at once.

## What each state means

`HostFailure` (`api/HostFailure.kt`) is the reason wherever something failed:

| Failure | Tell the user | Then |
| --- | --- | --- |
| `TailscaleOff` | The phone has no VPN running, so Tailscale is probably off. | Reconnects by itself when a VPN starts. |
| `Unreachable` | The computer doesn't answer. | Tries again by itself, 1 to 30 seconds apart. |
| `Revoked` | This phone was removed on the computer. | Pair again. |
| `AppTooOld` | Update the app. | `updater.checkNow()` still works. |
| `HostTooOld` | Update Overseer on the computer. | `retry()` after that. |
| `Refused(code, message)` | `message` is written for the user. | |

- **List:** `NoPc`, `Loading`, `Empty`, `Showing`, `Unavailable(failure, isRetrying)`. While unavailable, `groups` keeps the last known list and `lastOnlineAtMs` its age.
- **Groups:** `SessionGroupKind` is `NeedsYou` (finished, not looked at), `Sidebar(title)` or `NotInSidebar`. They come in display order.
- **Rows:** use the `can...` flags of `SessionRow` for buttons. `isReadOnly` marks a session that runs outside the host.
- **Chat:** `Loading`, `Empty`, `Showing`, `SessionGone`, `Unavailable(failure)`. Once loaded, the chat stays and `connectionFailure` reports a drop.
- **Chat items:** `FromUser`, `FromAi` (Markdown), `Notice`, `ToolUse`. Use `key` as the list key.
- **Outgoing prompts:** draw `outgoing` below the chat as `Sending`, `Sent` or `Failed`. Each leaves when the chat shows it. With `needsTerminal`, the session asks something that only its terminal can answer.

## Rules for screens

- Open one chat at a time. The live connection streams a single chat.
- Saved commands: call `loadCommands()`, ask for each of `parameters`, then send `filledPrompt(command, values)`.
- Terminal: the app has no terminal emulator yet, so the screen brings one. Call `attach` for each new view, and the whole screen comes again as `TerminalOutput.Replace`. Call `detach` when the view goes away. `type` returns false when the text went nowhere. `controlSequenceOf('c')` gives Ctrl+C.
- Camera: ask for the `CAMERA` permission, then show `QrCameraPreview` (`pairing/QrCameraPreview.kt`) and pass each code to `scanned`. It calls `onCameraFailed` when the phone has no usable camera, which leaves `enterByHand`.
- App lock: show nothing unless `gate` is `Open`. Unlock with `appLock.unlock(BiometricOwnerCheck(activity, title))`. `canAsk` is false when the phone has no screen lock.
- Updates: show the offer while `isOffered`. On `InstallStep.NeedsPermission`, start `installPermissionSettings(context)`. The install goes on when the user returns.
- Unpairing forgets the computer on this phone only. The computer lists the phone until it is removed there.
- Colors, text styles, spacing and motion are in `theme/DesignTokens.kt`. A test keeps them equal to `../mobile-design/tokens.json`. The fonts aren't bundled yet.

## Why it works this way

- **QR scanner:** CameraX and ZXing read the code on the phone. Google's scanner needs Play services and a download, and shows its own screen.
- **Bare Tailscale address:** Android allows plain HTTP by name only, never by address range. `HostRouter` therefore dials an address under a made-up `ts.net` name, and only an address in Tailscale's own ranges. Plain HTTP to any other host stays blocked.
- **Repeats:** a prompt or a new session keeps its request id until the host answers, so it runs once. Stop, suspend and resume are never repeated by themselves.