# Overseer Mobile

The Android app for Overseer's phone host. Pair your PC, switch between computers, find a session, send prompts, or open a terminal. Settings controls the six themes, paired PCs, app lock and updates. The host API is in `../host/API.md`.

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

## Notifications

They need a Firebase project of your own. The free plan is enough.

1. In the Firebase console, add an Android app with the package name `com.djaunt.overseer.mobile`. Save its `google-services.json` in the key folder (`~/.overseer-mobile`). The release build reads it there. Without it, the app builds and works, and has no notifications.
2. On each computer that sends them, save a service account key (**Project settings → Service accounts → Generate new private key**) as `~/.overseer-mobile/firebase-service-account.json`. The host reads it for each message, so no restart is needed.
3. Publish the app, then turn on **Settings → Notifications** on the phone.

The service account key is a secret. Keep both files out of the repo. To stop, turn notifications off in the app, which ends the phone's address at Google, then delete the key in the Google Cloud console.

A debug build never has notifications, because its package name isn't in the Firebase project. `notices/` holds the code. The host's side is in `../host/API.md`.

## How a screen gets its state

`AppContainer` (from `OverseerMobileApp.container`) makes every state holder. A screen takes the interface, not the view model, so a preview or a screenshot test can pass the sample from `sample/SampleModels.kt`. `SampleData` has more states to pass to a sample, such as `sessionListTailscaleOff`.

### Screen lifetimes

- `MainActivity` applies edge-to-edge insets and the selected theme. `ui/Navigation.kt` gates the entire interface, including dialogs and the helmet, behind the app lock. Android handles owner verification.
- `PhoneNavigation` uses Android's back dispatcher and an entry-scoped view model store. Opening the terminal keeps the chat. Leaving the session clears its live subscription. Drafts live in memory per PC and session until sent, unpaired or the process exits.
- `ui/Home.kt`, `Forms.kt` and `Preferences.kt` draw the session list, pairing, session creation, settings and update screens. `Controls.kt` maps the design tokens to Compose. The bundled fonts come from the repository's WOFF2 files, converted to TTF. Licenses are in `app/src/main/assets/licenses`.
- `ChatHistory.kt` uses stable message keys and a bounded cache of CommonMark trees. `Markdown.kt` draws text, tables and code in Compose. A message shows as its plain source when drawing it could crash or freeze the app: over 16 levels deep (quotes, lists, links and styles together), a table over 50 columns wide, over 5,000 blocks, table cells and links in all, or over 200 links in one paragraph. The parser stops as soon as it is over the depth or the count. A paragraph with over 1,000 `*`, `_`, `[` and `<` marks stays plain by itself. Remote images are never fetched.
- `Chomper.kt` animates the flat helmet on the chat divider while the AI works. Two helmets squeeze the line during compaction. Reduced motion keeps them still.
- `TerminalPage.kt` serves only the bundled terminal assets. Web messages carry terminal data. The assets include xterm.js 6.0.0, addon-fit 0.11.0 and addon-unicode11 0.9.0 with their licenses. Keep the xterm and Unicode versions in sync with the host.
- `Artwork.kt` places a single transparent helmet over the active slot. Gradle's `copyHelmet` task stages the repository model as `helmet.glb`. The two ES 3.0 passes live in `app/src/main/assets/helmet`. The fallback and adaptive icon use the flat artwork.

### Screen tests

`./gradlew testDebugUnitTest` records Roborazzi images in the ignored `screenshots/` folder. Use `--rerun-tasks` to regenerate deleted images when Gradle considers tests up to date. `PhoneTest` drives sample models through Comic screens, the six themes, large text and landscape. Its still helmet comes from the mock. The camera and terminal use stand-ins. Compare with `../mobile-design/screens/` after a visual change.

Check camera permission, QR focus, PIN and biometric prompts, installer permission, the keyboard, TalkBack, gesture and cutout insets on a phone. Verify the live terminal after resize, backgrounding and reconnect. Check helmet motion, reduced motion, touch passthrough and context recreation. Measure scrolling with a long streaming chat on the device.

`state` is always a `StateFlow`. Collect it with `collectAsStateWithLifecycle()`.

| Screen | Interface and file | From `AppContainer` | State | Actions | Sample |
| --- | --- | --- | --- | --- | --- |
| Pairing | `PairingScreenModel`, `screens/Pairing.kt` | `pairing()` | `PairingState`: `Waiting`, `Pairing`, `Paired(pcId, pcName)`, `Failed(problem)` | `scanned(text)`, `enterByHand(address, code)`, `startOver()` | `SamplePairing` |
| PC list | `PcListScreenModel`, `screens/PcList.kt` | `pcList()` | `pcs: List<PcRow>`, `selected` | `select`, `rename`, `unpair` | `SamplePcList` |
| Session list | `SessionListScreenModel`, `screens/SessionList.kt` | `sessionList()` | `status`, `pcName`, `groups`, `query`, `matches`, `isAnyWorking`, `lastOnlineAtMs`, `needsTerminal` | `retry`, `toggleGroup`, `search` | `SampleSessionList` |
| Groups | `GroupsScreenModel`, `screens/Groups.kt` | `groups()` | `groups`, `canEdit`, `edit` | `create`, `rename`, `moveUp`, `moveDown`, `delete`, `moveSession`, `dismissEdit` | `SampleGroups` |
| Chat | `ChatScreenModel`, `screens/Chat.kt` | `chat(sessionId)` | `status`, `session`, `items`, `outgoing`, `hasOlder`, `isLoadingOlder`, `didOlderFail`, `connectionFailure`, `pendingAction`, `actionFailure`, `commands`, `claudeModels`, `choices`, `asks`, `takeOverAdvice` | `loadOlder`, `sendPrompt`, `retryPrompt`, `discardPrompt`, `allow`, `deny`, `answerQuestions`, `dismissAsk`, `stop`, `suspendSession`, `resume`, `checkTakeOver`, `takeOver`, `cancelTakeOver`, `dismissActionFailure`, `loadChoices`, `switchModel`, `retryConnection` | `SampleChat` |
| New session | `NewSessionScreenModel`, `screens/NewSession.kt` | `newSession()` | `options`, `folders`, `projects`, `places`, `newFolder`, `groups`, `groupId`, `ais`, `claudeModels`, `modelAlias`, `commands`, the form, `canStart`, `start` | `loadOptions`, `chooseFolder`, `makeFolderIn`, `setFolderName`, `chooseGroup`, `chooseAi`, `chooseModel`, `setName`, `setPrompt`, `start` | `SampleNewSession` |
| Sign in to Claude | `ClaudeSignInScreenModel`, `screens/ClaudeSignIn.kt` | `claudeSignIn()` | `GettingLink`, `NeedsCode`, `Checking`, `Done`, `Failed` | `start`, `submit` | `SampleClaudeSignIn` |
| Session files | `SessionFilesScreenModel`, `screens/SessionFiles.kt` | `sessionFiles(sessionId)` | `folder: StateFlow<FolderState>` (`listing`, `isLoading`, `failure`, `filter`, `shownEntries`), `viewer: StateFlow<FileViewerState>` (`file`, `content`) | `showFolder(dir)`, `reloadFolder`, `goUp`, `filter`, `open(file)`, `retryFile`, `localCopy(file)`, `newestCopy(path)` | `SampleSessionFiles` |
| Terminal | `TerminalScreenModel`, `screens/Terminal.kt` | `terminal(sessionId)` | `status: StateFlow<TerminalStatus>`, `output: Flow<TerminalOutput>` | `attach(cols, rows)`, `resize`, `type`, `press(TerminalKey)`, `detach`, `reportStall` | `SampleTerminal` |
| Session screen | `SessionScreenModel`, `screens/SessionScreen.kt` | `sessionScreen(sessionId)` | `content`: `Loading`, `Showing(text)`, `Failed(failure)`; `isSending`, `notice`, `canType` | `show`, `hide`, `press(ScreenKey)`, `type(text)`, `refresh` | `SampleSessionScreen` |
| Usage limits | `UsageScreenModel`, `screens/Usage.kt` | `usage()` | `status`, `cards: List<UsageCard>`, `isRefreshing`, `refreshFailure` | `refresh`, `dismissRefreshFailure` | `SampleUsage` |
| Updates | `UpdateScreenModel`, `update/AppUpdater.kt` | `updater` | `installedVersionName`, `available`, `isOffered`, `isChecking`, `checkResult`, `install` | `checkNow`, `dismissCheckResult`, `notNow`, `install`, `cancelDownload` | `SampleUpdates` |
| Notifications | `NotificationsScreenModel`, `notices/Notifications.kt` | `notifications` | `isAvailable`, `isEnabled`, `isAllowed`, `setup`, `test` | `setEnabled`, `checkAllowed`, `sendTest`, `dismissTest` | `SampleNotifications` |
| App lock | `AppLockScreenModel`, `lock/AppLock.kt` | `appLock` | `isEnabled`, `gate`, `canAsk` | `setEnabled`, `unlock(ownerCheck)` | `SampleAppLock` |
| Theme | `ThemeChoice`, `theme/ThemeChoice.kt` | `theme` | `current: StateFlow<OverseerTheme>` | `choose(theme)` | none: use `OverseerTheme` |

`chat`, `newSession`, `claudeSignIn`, `terminal`, `sessionScreen`, `sessionFiles` and `usage` return null when the selected computer has to be paired again. Check `PcListState.selected` and its `needsPairing` first. Create them in a view model store because they start work at once.

## What each state means

`HostFailure` (`api/HostFailure.kt`) is the reason wherever something failed:

| Failure | Tell the user | Then |
| --- | --- | --- |
| `TailscaleOff` | No VPN with a Tailscale address carries this app: Tailscale is off, or its split tunneling leaves this app out. | Reconnects by itself when a VPN starts. |
| `Unreachable` | The computer doesn't answer. | Tries again by itself, 1 to 30 seconds apart. |
| `Revoked` | This phone was removed on the computer. The app forgets its token and empties the file cache, and keeps unsent prompts and drafts. | Pair again. |
| `AppTooOld` | Update the app. | `updater.checkNow()` still works. |
| `HostTooOld` | Update Overseer on the computer. | `retry()` after that. |
| `Refused(code, message)` | `message` is written for the user. | |

- **List:** `NoPc`, `Loading`, `Empty`, `Showing`, `Unavailable(failure, isRetrying)`. While unavailable, `groups` keeps the last known list and `lastOnlineAtMs` its age.
- **Groups:** `SessionGroupKind` is `NeedsYou` (sessions with `needsAnswer` or `needsScreen`, ready sessions and hosted sessions with a blocked prompt on this PC), `Sidebar(title, groupId)` or `NotInSidebar`. They come in display order. Only the user's own groups have an ID.
- **Needs answer:** `SessionRow.needsAnswer` means the chat has an ask. It is separate from `state`, and from `needsScreen` and `needsTerminal`, which the session screen solves.
- **Rows:** use the `can...` flags of `SessionRow` for buttons. `isReadOnly` marks a session that runs outside the host.
- **Model:** `SessionRow.model` is what a Claude chat runs on now, such as "Opus 5.6". `switchModel` changes that chat only, while `canSwitchModel`. A new Claude session can start on `modelAlias`. `ui/ModelPicker.kt` draws both.
- **Take over:** for a read-only session, `checkTakeOver` loads `takeOverAdvice`: what would be lost, or why it can't be done. `SessionRow.takeOver` then says `Waiting`, `Running` or `Failed`. A failed one can leave the session suspended, so show its message beside Resume too. `ui/TakeOver.kt` draws the footer and the sheet. Samples: `chatReadOnly...` and `chatTakeOver...`.
- **Chat:** `Loading`, `Empty`, `Showing`, `SessionGone`, `Unavailable(failure)`. Once loaded, the chat stays and `connectionFailure` reports a drop.
- **Chat items:** `FromUser`, `FromAi` (Markdown), `Notice`, `ToolUse`. Use `key` as the list key.
- **Outgoing prompts:** draw `outgoing` below the chat as `Sending`, `Sent` or `Failed`. A sent prompt with `isQueued` says **Queued** until the AI reads it. With `needsTerminal`, the session asks something first, so the chat shows its screen.

### Groups

On Home, tap a group name to collapse or expand it. Tap **New group** at the end of the list to make one. The button beside a group opens **New session here**, **Rename**, **Move up**, **Move down** and **Delete group**. Moving leaves the sheet open. Empty groups delete immediately. Otherwise, the phone asks first and counts sessions under **Needs you** too. Deleting moves the sessions to Ungrouped and keeps them running.

Long press a session, use its **Move to group** TalkBack action, or open **Session actions** in chat. Choose a group, **Ungrouped** or **New group**. This works for read-only and suspended sessions too.

Home, chat and the new session form share one `GroupsViewModel`. Edits are available when the PC is online and knows its groups. The name form keeps the text after a failed edit. **Done** on the keyboard saves it.

### New session

Tap **Group** to choose a group or create one. **New session here** selects the group once. A later choice survives rotation and trips to the folder picker.

With Claude chosen, **Model** picks what the session starts on. **Default** is the user's own default on the PC. An older host offers no models, and the choice is hidden.

Tap **Folder** to search recent folders and projects by name or path. Projects appear under their parent folders. On the PC, add those folders in **Overseer Settings → Mobile → Project folders**.

Tap **New folder** to name a folder and choose where it goes. Check the path before you tap **Start session**. The PC creates the folder then. If the PC refuses the name, edit it and try again. Your prompt stays in the form.

### Sign in to Claude

Tap **Sign in to Claude** in **Settings** or below the latest Claude reply if your sign-in expired. Check the PC name. The account you choose in the browser signs in that whole PC.

Open the browser, copy the full code including the `#` and the part after it, then return to the app. Tap **Paste** and **Sign in**. Back in chat, send your last prompt again.

The link survives rotation and a trip to the browser. Rotation clears the code field. Leaving the page and opening it again gets a new link.

### Asks: permission requests and questions

`ChatState.asks` has a card for each thing Claude waits for in this session (`connection/AskDesk.kt`). `AskCard.ask` is a `PhoneAsk.Permission`, `PhoneAsk.Question` or `PhoneAsk.Unknown`. Codex has one only for trusting a folder, and Antigravity never does.

| Mock state | `AskCard.status` | Sample | Show |
| --- | --- | --- | --- |
| Permission | `Waiting` | `chatWithPermission`, `chatWithHostilePermission` | Tool, folder, `agentName` if any, every field, then Allow once and Deny |
| Too long to allow | `Waiting`, `needsTerminal` | `chatWithCutPermission` | That it is cut, Open terminal and Deny. `canAllow` is false. |
| Question | `Waiting` | `chatWithQuestion` | Every question. One option or text, or with `isMultiSelect` any mix. Enable Answer when every question `accepts` its answer. |
| Sending | `Sending` | `chatSendingAnswer` | All buttons off |
| Not sent | `Failed(failure)` | `chatWithFailedAnswer` | The reason. The same answer again keeps its retry id, so it counts once. |
| Answered here | `Closed(outcome, isByThisPhone = true)` | `chatWithAllowedAsk` | Allowed, denied or answered |
| Answered elsewhere | `Closed(Withdrawn)`, or another outcome without `isByThisPhone` | `chatWithAskAnsweredOnPc` | That it is done. `Unknown`: this phone missed how. |
| Asked in the terminal | `Closed(MovedToTerminal)`, `Closed(Expired)` | `chatWithAskInTerminal`, `chatWithExpiredAsk` | That the terminal asks now, with Open terminal |

Home groups sessions that need an answer under **Needs you**. The helmet faces forward and holds still. Chat shows the oldest open request first. Previous and Next switch requests. Each keeps its own choices, free text and optional denial message in memory across rotation. Leaving the session clears those drafts.

- **Review.** `ui/AskPaper.kt` shows the agent, tool, folder and all fields. Commands and changes wrap in monospace. Underlined codes such as `⟨U+202E⟩` mark hidden characters. Lookalike letters may still look identical. Only an `ExitPlanMode` plan gets a Markdown preview with links disabled. Marked plans and the final confirmation show the original text.
- **Allow once.** `ui/AskActions.kt` replaces the composer with the available actions. Allow… opens a sheet that repeats the full input and folder. Only Allow once sends approval. Each step ignores taps for 500 ms. A changed or closed request invalidates the sheet. A cut request or field leaves only Deny and Open terminal. Opening the terminal moves the request there.
- **Deny.** Optionally add a message of up to 4,000 characters, then tap Deny. This sends immediately.
- **Answer.** `ui/AskQuestions.kt` shows the descriptions and previews. Typing replaces a single selection. Multiple selections can include a note. After a failure, retry the same action with the same answer to reuse its request ID.
- **Offline.** The last requests stay visible. Answering is disabled during an outage or while sending. A closed card leaves after 15 seconds or when dismissed with Back to chat.

`AskUiTest` exercises the safety gates and draft handling with a recording screen model. `PhoneTest` captures the Comic states and six-theme reviews in portrait, landscape and at 200% text. On a phone, check TalkBack announcements and reading order, rotation with the keyboard open, insets, and the live helmet transition.

### Session screen

Some questions show only in a session's terminal, such as the sandbox setup of Codex. The host sends that screen as text and takes keys for it, so `ui/SessionScreenPanel.kt` can answer them without a web view.

It shows in two places:

- **Chat:** below the messages, while the session `needsScreen` or a prompt failed because the session asks something (`ChatState.offersScreen`). Only `needsScreen` gets the heading **Needs an answer**, because a failed prompt stays after its question is answered. **Open terminal** stays below it. An open ask hides the panel, because the host types nothing until the ask is answered.
- **Terminal:** in place of a terminal view that closed or didn't load, with **Retry** above it.

| State | Sample | Show |
| --- | --- | --- |
| Loading | `screenLoading` | That it loads |
| Showing | `screen` | `text` in monospace, never wrapped, as plain text. The keys, and a field with **Type**, which doesn't press Enter. |
| Sending | `screenSending` | Keys and **Type** off, until the PC answers |
| Changed | `screenChanged` | That nothing was typed. The new screen shows already. |
| Not confirmed | `screenInputUnconfirmed` | That the input may have arrived |
| Refused | `screenInputRefused` | The PC's reason |
| Unreachable | `screenUnreachable` | The reason and Retry |
| Older PC | `screenHostTooOld` | To update Overseer on the PC. The terminal is still offered. |

- The panel calls `show` and `hide` itself. The screen is read every 1.5 seconds between them, only while the PC is online.
- An input carries the id of the screen that the user saw. It goes out once and is never kept for later. `press` and `type` return false when it went nowhere.
- For 500 ms after a read brought another screen, an input is not sent and the notice says that the screen changed. After the user's own Enter, Esc, Space or text brought it, the same holds for those inputs, so a double tap can't answer the next question. Arrows and Tab stay quick.
- The text stays at its end when the user was there. TalkBack hears of a new screen once it has stood still for 3 seconds.
- The text and the input can hold secrets. Never log or save them, and never use `rememberSaveable` for the field. Its `ScreenDraft` lives above the chat's list, and its keyboard neither corrects nor learns.

The terminal opens its page again once by itself when it gets stuck for 8 seconds. Each time it tells the PC's log which step never came: `page`, `size` or `draw`.

`SessionScreenTest` and `SessionScreenUiTest` cover the rules. `PhoneTest` records `*-screen-*.png`. On a phone, answer a real question, and check the keyboard, TalkBack and both scroll directions.

### Files for a prompt

`ChatState.attachments` go with the next prompt. `attach` uploads them at once, through `FileTray`, which outlives the chat screen.

| State | `status` | Samples, and what to show |
| --- | --- | --- |
| Arrived | `Ready` | `chatWithFile`, `chatWithManyFiles`: the name, the size and Remove |
| On its way | `Uploading(sentBytes)` | `chatWithUploads`: how far it is. `sizeBytes` can be null or wrong. Remove ends it. |
| Failed | `Failed(failure)` | `chatWithFailedUploads`: the reason, Retry and Remove |

- Tap **Attach files** (+) beside Quick commands. **Photos** opens Android's photo picker for images and videos. **Files** opens the document picker for any file type. Select one or more files, up to 50 MB each. Neither picker needs a storage permission. Cancel to keep the draft and list unchanged.
- `ui/AttachmentPicker.kt` registers both launchers in the chat, outside the sheet. The PC and session own the saved launcher keys across app lock and rotation. It reads metadata with `ContentFile.of` on an I/O thread and sends the batch to the original model's `attach`.
- `ui/AttachedFiles.kt` shows a scrollable list above the field. Uploads show a percentage and a bar for positive sizes, or bytes sent otherwise. Retry a failure or remove the file. Files over 50 MB can only be removed.
- Text or attachments show **Send**, even while the AI works. Send follows `canSend(text)`. Files alone are enough once all uploads finish. `sendPrompt` adds the paths on the computer to the text and clears the list.
- An empty composer shows **Stop** while the AI works. It ignores taps for the first 500 ms so a second tap on **Send** cannot stop the session.
- Leaving and reopening the session keeps its files in memory. An ask, a read-only session or a suspended session hides the composer. Drafts and the tray do not survive process death. A prompt on its way does (`OutboxFile`): it comes back as failed, and only the user sends it again.

`AttachmentUiTest` exercises the controls and picker results with sample models. `PhoneTest` records the sheet, uploads and failures across six themes, plus single and multiple ready files in Comic. On a phone, check both system pickers, multi-select, URI access after unlocking and rotating, upload and retry against a paired PC, TalkBack, and the keyboard in both orientations at 200% text.

### Files on the PC

Read only. An AI message or tool call can carry `files` (`FileReference`: path on the PC, name, `kind`, size, and `modifiedAtMs` when the PC says). `ui/FileChips.kt` shows them as chips below it: a small thumbnail for an image, a glyph for the rest. **Files** (the folder button in the chat header) browses the session's folder.

| Page | Samples, and what to show |
| --- | --- |
| Viewer (`Page.File`) | `viewerMarkdown`, `viewerLog`, `viewerOther`, `viewerLoading`, `viewerUnreachable`: an image with pinch zoom, pan and double tap; Markdown (over 50k characters it shows as plain text, with a note); other text in a code pane that scrolls both ways, with a note past 1 MB; HTML (`viewerHtml`) as a page, with its code one tap away; for any other file its name, size and Share. A failure shows `Problem` with Retry. |
| Browser (`Page.Files`) | `filesFolder`, `filesFolderCut`, `filesFolderLoading`, `filesFolderUnreachable`: folders first, a name filter, size and age per row, and a note when the PC cut the list at 2,000 |

- `FileCache` keeps downloads in `cacheDir/files`, named by a hash of session and path, at most 100 MB, the least recently used dropped first. A version is size plus `modifiedAtMs` (the PC answers the real one in `X-File-Modified-Ms`). Each copy keeps the set of versions known to give it, in `<hash>.versions`, so a file changed after its message downloads once, not on every show. An unknown time matches any, so an older PC goes by size alone.
- Downloads land in a uniquely named `.part` file. Startup removes leftovers and shared copies over 24 hours old (another app may still read a newer one), and unpairing a PC, or a PC that removed this phone, empties the cache. A download that still runs, or sharing an open file, then fails with `FileCleared`. File downloads have their own OkHttp dispatcher, so they never hold up a prompt, an answer or Stop. A failed write shows `PhoneStorageFull` and is not tried again.
- Thumbnails: a chip loads its image only when it is at most 5 MB and already cached or the phone's own network (under the VPN) is unmetered, at most 2 at once, the network checked again after the wait. Carrier-only networks such as IMS don't count. Otherwise it shows the image glyph. The viewer always loads.
- The viewer decodes images off the main thread in tiles of at most 2,048 px, at full size up to 16 million pixels (64 MB): a 1080 x 12000 screenshot takes 52 MB. Bigger pictures halve until they fit. The chip decodes at its own size. Both turn a photo upright by its EXIF orientation.
- Text and its display lines are prepared off the main thread.
- Share copies the file under its own name, cut to 255 bytes with the extension kept, to `cacheDir/shared` and offers it through the `FileProvider` (`res/xml/shared_files.xml`), which serves nothing else. A copy that fails says so.
- `ui/HtmlPage.kt` shows an HTML file in a WebView. `PageAddresses` gives the file a made-up web address, so its relative links lead to its neighbors, and the client fetches those from the PC, each once per load of the page, and slower after the first 30 so that Stop and Deny still get through. A page gets styles, images, fonts and media from wherever the host allows, and scripts only from its own folder and those inside it. It can't fetch any other file.
- A page opens without scripts and without the web. **Load everything** turns on both, after a warning, until any file is opened (`FileViewerState.isPageTrusted`). Scripts can't run with the web merely blocked: WebRTC gets around that. The button shows when the page has scripts or wants more from the web than fonts. A static page can still make the phone look up a web name, never load from it.
- A tapped link leads to a file on the PC in the viewer, or to the web in the browser after showing the whole address.
- A PC without these routes answers the first listing with an unknown-request 404, which the browser shows as the PC's Overseer being too old.
- The viewer and browser keep the chat's view models, as the terminal does. Back in the browser goes up a folder, then back to the chat. Back in the viewer returns to where it was opened.

`FilesUiTest` covers chips, the viewer and the browser with sample models. `PhoneTest` records `*-file-*.png` and `*-files*.png` in Comic and Parchment, portrait, landscape and at 200% text. On a phone, check pinch zoom, the share sheet with a few target apps, a large image over Tailscale, and TalkBack on the chips.

### Usage limits

Each `UsageCard` is one AI, with a `UsageRow` per window. All times are on the phone's clock already, and `ageMs` updates every 30 seconds.

| State | Sample | Show |
| --- | --- | --- |
| Numbers | `usage` | `usedPercent`, `resetsAtMs` and the age of each row. Antigravity has two rows per `group`. |
| The window has reset since | `usageMissing` (GPT's short window) | `usedPercent` is null: say that it has reset. Never 0%. |
| No numbers for an AI | `usageMissing` (Claude, Antigravity) | `gap`: `NoData`, `NotInstalled`, `TooOld` (update the Antigravity CLI), `Failed`, `Unknown` |
| Refreshing | `usageRefreshing`, `usageLoading` | `isRefreshing` |
| A refresh failed | `usageOffline` | The cards stay. `refreshFailure` has the reason. |
| Nothing to show | `usageUnavailable`, `usageHostTooOld` | `status` is `Unavailable(failure)` |

Open **Usage** from the meters below the Home header or from **Settings → Usage**. Home shows only measured short windows. For several model groups it shows the highest short-window percentage. The row waits for a tap to finish before changing. The full screen names each group and shows all windows, including windows that have reset.

- `PhoneNavigation` keeps a separate view model store for usage. Home and Usage share one `UsageViewModel` for the selected PC. It refreshes on creation and follows live reports. Rotation and back navigation reuse it. Switching PCs or losing pairing clears it.
- A shared timestamp appears once per AI. Different timestamps appear beside their windows. Readings at least an hour old say **Old**. Reset times follow the phone’s time zone and clock format. A reset removes the meter until another measurement arrives.
- Claude and GPT change only while a session runs on the PC. Claude reports only from sessions run through Overseer Mobile. **Refresh usage** requests the latest report. While it runs the button is disabled. A failed refresh keeps the previous numbers and shows why it failed.

`UsageUiTest` covers navigation, spoken summaries, missing and reset readings, refresh and retry. `PhoneTest` records `*-usage*.png` and `*-home-usage*.png` in `screenshots/` for all six themes in portrait, landscape and at 200% text. Comic also covers the sample states, mixed ages, nonstandard durations and every gap. On a paired phone, check TalkBack, clock settings, targets during a live update, reconnection, rotation, system insets and helmet motion.

## Rules for screens

- Open one chat at a time. The live connection streams a single chat.
- Saved commands: call `loadCommands()`, ask for each of `parameters`, then send `filledPrompt(command, values)`.
- Terminal: the screen owns its xterm.js view. Call `attach` for each new view, and the whole screen comes again as `TerminalOutput.Replace`. Call `detach` when the view goes away. `type` returns false when the text went nowhere. `controlSequenceOf('c')` gives Ctrl+C.
- Camera: ask for the `CAMERA` permission, then show `QrCameraPreview` (`pairing/QrCameraPreview.kt`) and pass each code to `scanned`. It calls `onCameraFailed` when the phone has no usable camera, which leaves `enterByHand`.
- App lock: show nothing unless `gate` is `Open`. Unlock with `appLock.unlock(BiometricOwnerCheck(activity, title))`. `canAsk` is false when the phone has no screen lock.
- Updates: show the offer while `isOffered`. On `InstallStep.NeedsPermission`, start `installPermissionSettings(context)`. The install goes on when the user returns.
- Unpairing forgets the computer on this phone only, and tells it, if it answers, that it can't notify this phone any more. The computer lists the phone until it is removed there.
- Colors, text styles, spacing and motion are in `theme/DesignTokens.kt`. A test keeps them equal to `../mobile-design/tokens.json`. The Comic theme uses Anton, Barlow Condensed and Comic Neue.

## Why it works this way

- **QR scanner:** CameraX and ZXing read the code on the phone. Google's scanner needs Play services and a download, and shows its own screen.
- **Bare Tailscale address:** Android allows plain HTTP by name only, never by address range. `HostRouter` therefore dials an address under a made-up `ts.net` name, and only an address in Tailscale's own ranges. Plain HTTP to any other host stays blocked.
- **Only inside the VPN:** every connection to a computer goes through `VpnSocketFactory`, bound to the VPN network that carries this app. Names are looked up on that network too, but when it has no DNS servers, such as with MagicDNS off, Android can ask the phone's other network. Any answer still has to be a Tailscale address with a route into the VPN. Android sends even a bound socket over Wi-Fi or mobile data when the VPN has no route, so the app checks the VPN's routes first and the phone's own address after connecting, before it sends anything. No route means `Unreachable`. When the VPN is replaced, open connections end and new ones start on the new VPN.
- **Repeats:** a prompt, a new session, a take over or an answer to an ask keeps its request id until the host answers, so it runs once. Stop, suspend and resume are never repeated by themselves.
