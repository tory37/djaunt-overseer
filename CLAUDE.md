# CLAUDE.md

VS Code extension that shows Claude CLI sessions as a sidebar tree in user groups, plus a Session sidebar for the focused session's work. Sessions run in real editor terminals, never in webviews or the Claude VS Code panel.

## Commands

```bash
npm test            # vitest unit tests (test/unit)
npm run typecheck   # tsc --noEmit
npm run build       # esbuild bundles to dist/extension.js
npm run package     # build + .vsix
npm run logos       # regenerate src/orbitLogos.ts from logos/*.svg and *.png
npm run theme-lab   # dev only: build theme-lab/lab-data.js, then open theme-lab/index.html
code --install-extension djaunt-overseer-<version>.vsix --force
```

F5 opens the Extension Development Host. Cmd+R reloads only there; in normal VS Code use **Developer: Reload Window**.

## Layout

| File | Job |
| --- | --- |
| `extension.ts` | Activate. Wires index, live monitor, registry, tree, commands. |
| `indexer.ts` | Streams `~/.claude/projects/*/*.jsonl` into `SessionMeta`: title, cwd, branch, repos touched, `/djt-close-out` runs (`closeOuts`). |
| `closeOut.ts` | Pure: the session a `/djt-close-out` run closes out (no args: its own; an id or path: that one; else none), and which close-outs to apply. Each applies once (`overseer.appliedCloseOuts`) and sets the Done status with "Closed out". The first run marks only sessions with no status. |
| `indexCache.ts` | Cache keyed by path + mtime + size. Bump `CACHE_SCHEMA_VERSION` when `SessionMeta` changes. |
| `sessionIndex.ts` | Holds the current index and refreshes it on file changes. |
| `gitRoots.ts` | Directory to git root, memoized. Worktrees map to the main repo. |
| `liveParse.ts` / `liveSessions.ts` | `claude agents --json` plus a watch on `~/.claude/sessions` for busy/idle status. Every session's `sessions/<pid>.json` is read: `shell` sets `hasBackgroundShell`, and on a busy session `isWaitingWithBackgroundShell` (it waits for input with a background shell). Only Where Are We reads the second. `turnStatus` counts that busy session idle; the tree and ready state use it. |
| `registry.ts` | globalState: pinned ids, user groups, assignments, labels, title locks, pending sessions, group and session order, pixel guy seeds, applied close-outs, ready sessions. One key per field so two windows don't clobber each other. |
| `grouping.ts` | Pure: builds the group list. User groups, then Ungrouped, then the saved order on top. |
| `sessionTitle.ts` | Pure: the shown session title (locked label, analyzer title, label, indexed title) and the label's ticket keys the title hides. Grouping still reads the label. |
| `reorder.ts` | Pure: drag reorder (`moveBeside`), saved-order sort, and `withUnorderedIdsFirst`, which gives every shown session a saved place on tree refresh so a finished turn doesn't move it. |
| `terminalTabOrder.ts` | Pure: each terminal tab's 1-based target position within its editor group, in tree order. Sort Terminal Tabs moves the tabs there. |
| `tree.ts` | TreeDataProvider and drag-and-drop. |
| `sessionStatuses.ts` / `sessionStatusView.ts` | User statuses and their label decoration. A row with no live session and no terminal here takes the `overseer.sessionInactive` gray over any status color. The first is pure. |
| `groupIcons.ts` | Pure: a group's folder icon color. User groups cycle `overseer.groupIcon1`-`6` by their saved order; Ungrouped uses `icon.foreground`. |
| `processAncestry.ts` | Pure: parses `<pid> <parent pid> <created ms> <name>` lines, walks a Claude pid's `bash.exe` parents (3 levels, stopping at a reused pid: a parent created after its child), and maps terminal pids to live sessions: Claude's own pid, then its parents while one session claims them. |
| `processTable.ts` | Windows only: reads the process table through `powershell.exe` (`execFile`, no shell) and keeps each Claude pid's launch shells until the process is gone (`isProcessAlive`); a pid the table lacks waits 30s before another read. Git Bash runs Claude as a child, so the terminal pid sits 2 levels up. Other platforms return none. |
| `terminalMatching.ts` | Pure: one terminal's session match per run. Adopts a revived terminal by its plain-shell pid or the Claude under it, with that Claude's pid. A live Claude pid never matches a saved shell pid, which the OS may have reused; `extension.ts` clears dead shell pids each pass. Follows a switch only when the same Claude pid reports a new session (`/clear`, `/resume`). Lets go of a Claude adoption only once that process is gone. |
| `processLocation.ts` | Where a live Claude runs, for play on a session with no terminal here: its parent pid chain (`ps`), the tmux pane running it (`tmux list-panes -a`), and its tty. Pure parsers plus `execFile` readers that return nothing on failure. tmux ids are kept only as `%N` and `$N`, so the attach command is safe. |
| `terminals.ts` | Launch, find (by session or by a pid in a Claude's parent chain), attach a tmux pane, suspend, slash commands. A slash command sends Enter in its own write 200ms after the text, because Claude takes one chunk as a paste. Terminals `exec claude`, so on macOS and Linux the terminal pid is Claude's pid; on Windows it is an ancestor (`processTable.ts`). Tab icons use `overseer.terminalIcon`. |
| `commands.ts` | Every command handler. |
| `linkCandidates.ts` | Pure: scans a transcript for PR, ticket, artifact, and commit candidates with signals, titles, and the nearest user prompt. Counts user prompts by offset. Resumes from a byte offset. |
| `candidateEnrichment.ts` | Pure: attaches cached PR and ticket status (title, branch, state, summary, parent) to scanned candidates. |
| `claudeRunner.ts` | Shared headless `claude -p` runner and its flags (`--json-schema` included). An optional timeout overrides the 120s default. |
| `linkCache.ts` | The scan cache in globalStorage, and the versioned cache file helpers. |
| `linkView.ts` | Pure: link URLs, display ids, a row link from an item key, concurrency limiter. |
| `transcriptLines.ts` | Reads complete transcript lines from a byte offset, and one line back from its end offset. |
| `backgroundWork.ts` | Pure: a session's in-flight background work from its transcript: subagents, background shells, monitors, wakeups. Opens on the tool use, closes on a final task notification, an error result, TaskStop, or (wakeups) a prompt. Resumable fold; drops tasks older than 2h. |
| `backgroundWorkText.ts` | Pure: a session row's background work in plain words for the description (`2 agents · watching · wakes in 4m`), and one hover line per task with codicons. `isRunningInBackground`: agents or watching, not a pending wakeup alone. |
| `sessionActivityDecoration.ts` | Pure: a session row's decoration: the user status badge, the ready color over the status color, and the joined tooltip (ready, background work, status). `SessionStatusDecorations` applies it. |
| `backgroundWorkMonitor.ts` | Folds the live sessions' transcripts into in-flight background work: on a live or index change and a debounced watch of each transcript, at most 2 reads at once, from the last byte offset. Drops a session when it leaves the live set. Fires only when the in-flight lists change, plus every 30s while a wakeup waits. |
| `analysisState.ts` | Pure: per-session analysis state (session title, workstreams, artifact titles, where lines, derived status, watermark) and its defensive reader. |
| `workstreamEdits.ts` | Pure: the user's workstream edits (`overseer.workstreamEdits.v2`): renames, pins (to a workstream or Unsorted), done, order. The merge applies them last. Removals come from link marks via `withLinkMarkRemovals`. |
| `workstreamDisplay.ts` | Pure: the Session sidebar's groups from analysis plus edits: saved order, then active newest, then done; Unsorted; Removed; empty state; drop targets. |
| `legacyDeclarations.ts` | Pure: readers for the old agent-written `declared/`, `work/`, and `where/` files. Only the seed uses them; the files stay on disk. |
| `analysisSeed.ts` | Pure: first analysis state from the old declared files and link marks. |
| `analysisStore.ts` | Reads and writes `~/.claude/overseer/analysis/<sid>.json` and the old declared files for the seed. |
| `analyzerDigest.ts` | Pure: the analyzer's model input. State, items oldest first with first-seen times and the prompt that began their stretch of work, transcript with timestamped prompts kept first, overlap prompt. 16 KB diff, 64 KB recheck. |
| `analyzerOps.ts` | Pure: the analyzer's op schema, system prompt, strict parser, and `applyOps`. `set_title` applies only on a recheck or when there is no title, and never when the user locked it. |
| `analyzerPass.ts` | One analyzer pass with an injected runner; a diff reply that fails the schema retries on the recheck model. `planAnalyzerPass` gives a first pass a recheck digest on the diff model. |
| `sessionAnalyzer.ts` | Runs analyzer passes (2 at once, 1 per session) under a cross-window lock, seeds on first read, copies state on `/clear` and fork. `autoAnalyze` checks the gates, then again under the lock. Keeps the last 20 gate and pass decisions per session in memory. Keeps each session's last analyzer title in memory for the sync `sessionTitle`. Logs with `[analyzer]`. |
| `analyzerUsage.ts` | Pure: one usage record per analyzer call, its `[analyzer] usage` log line, and the JSON Lines text appended to `~/.claude/overseer/analyzer-usage.jsonl`. |
| `analyzerEval.ts` | Pure: scores an analyzer grouping against a saved label: pair F1, coverage, workstream count delta. |
| `analyzerFlags.ts` | Pure: the decision ring, and one "this didn't update" snapshot (shown title and its source, Now lines, analysis, gate, settings, decisions, recent usage) as a JSON line for `~/.claude/overseer/analyzer-flags.jsonl`. |
| `analyzerGates.ts` | Pure: the `overseer.analyzer.*` gate settings and `shouldAutoAnalyze`: auto on, not in flight, new prompts (none needed by default), new KB or a new link, cooldown. |
| `analysisLock.ts` | `<sid>.lock` beside the analysis file: exclusive create with pid and time. Stale after 5 minutes or a dead pid. |
| `liveTransitions.ts` | Pure: busy-to-idle and left-idle sessions between two live status maps. |
| `readyState.ts` | Pure: the sessions ready to look at. A session that goes busy to idle while not focused and not on a background shell is ready until you focus it, it goes busy, or it ends. The tree shows it with the `ready` icon over running or elsewhere (and over the portrait), `READY` in the description, and the ready decoration; the Sessions view badge counts them. |
| `analyzerTrigger.ts` | Starts an `idleSeconds` timer on busy to idle, cancels it on busy or end, then calls `autoAnalyze`. |
| `sessionLinks.ts` | Scans a session's transcript for links when the analyzer, the Session sidebar, or the preview asks. Resumes from the cached offset, at most 2 scans at once. |
| `sessionSummary.ts` / `sessionSummaries.ts` | Summary for the sidebar and preview: newest of Claude Code's recap (`away_summary`) and an on-click Haiku summary of the transcript tail. |
| `linkStatus.ts` / `linkStatusService.ts` | PR state via `gh`, ticket status via the Jira MCP server. Five-minute cache, at most 4 calls at once, on-screen links only. |
| `jiraQueries.ts` | Pure: the `overseer.jira.queries` reader and its defaults, the `jira_issues search` args (a requested `sprint` sent as the Sprint custom field id) and page parser, the `jira_metadata` args and parsers for that id and your display name, a field's cell text (and one text per list item), and Jira timestamps. |
| `jiraFilter.ts` | Pure: the Jira Tickets filter. Parses free and `field:value` terms (quotes, aliases like `fix:` and `who:`), matches an issue on the query's fields with every term (`assignee:me`, `assignee:unassigned`), and builds the scoped term a chip click sets. |
| `jiraTicketsView.ts` | Pure: the Jira Tickets view's sections: stacked rows (key, status pill, and age; summary; other fields as details, the assignee first: "Me", someone else, or Unassigned, with a tone), status colors, relative ages, the JQL search URL, when a query is due, and which results survive a settings edit. Applies the filter: matched over total counts, sections hidden by it, and filter chips on the status pill, assignee, priority, sprint, and each fix version. Builds a ticket session's fields, name ("KEY summary"), and kickoff prompt. |
| `jiraPanel.ts` | Jira Tickets webview in its own activity bar container, shown only with `overseer.views.jira`. Runs the queries one at a time through `JiraService.search`, polls every 30s for due ones while visible, keeps the last good rows on an error. Holds the filter text the sticky filter bar posts (debounced; restored from the webview state on `ready`) and sends it with each state. While filtering, sections with matches expand without touching the saved collapse choices. Fetches your display name once through `JiraService.currentUserName` (cached; it and the Sprint field id retry after a failed lookup). A row's play button posts its key; the extension finds the issue and runs `overseer.jira.startSession`, which picks a folder and starts a pinned session labeled "KEY summary" with a kickoff prompt. Refresh Jira Tickets and Edit Jira Queries commands. |
| `repoSet.ts` | Pure: the repos of the pinned sessions and terminals, newest first. |
| `gitStatus.ts` | Pure: git arguments and parsers for status, log, and commit hashes in transcripts. |
| `repoService.ts` / `repoTree.ts` | Repos view. Runs git (at most 4 at once), watches each `.git` folder, and builds the rows. Repo rows carry an `overseer-repo:` URI; `RepoRowDecorations` tints the label. |
| `repoColors.ts` | Pure: a repo row's icon and label color. Clean is `overseer.repoClean`, dirty is the git modified color, failed is a warning. |
| `quickPick.ts` / `repoFilter.ts` | All Sessions picker and the `repo:` filter. |
| `claudeLaunch.ts` | Pure: the plain `exec claude` launch command, the new-session command with an optional first prompt, and `quoteForShell`. |
| `loginShell.ts` | Pure: the shell that runs launch commands (`$SHELL` on macOS and Linux, Git Bash on Windows, never the WSL launcher), and PATH lookup with PATHEXT on Windows. |
| `handoff.ts` | Pure: handoff draft and approved paths under `~/.claude/overseer/handoffs/`, the one-line write, revise, and seed prompts, and the order that puts the new session below the old one. |
| `whereAreWe.ts` | Pure: Where Are We run ids and paths under `~/.claude/overseer/briefs/`, the one-line question (the setting and the per-run prompt before its end sentinel), targets (idle now, busy when idle, skip the rest), skip reasons, the coordinator's first prompt (run prompt, run folder, roster, skipped, and the wait command) and system prompt, the bash wait command for reply files (`replyWaitCommand`; the coordinator's shell may be zsh), the ask channel's file names (`asks/<sid>-<n>.md`, `.reply.md`), follow-up prompt, and unreachable reply, the merge prompt, input, and args, the brief header, merge parse and fallback, the newest brief, and the Discuss prompt. |
| `whereAreWeCommands.ts` | Where Are We: asks for an optional per-run prompt, starts a coordinator session in the home folder (pinned, in the "Where Are We" group) that reads the replies with Tory, then types the question into each live session with a terminal here and watches the run folder for replies until all answer, the timeout, Merge Now, or Cancel. Only when the coordinator fails to start does it merge the replies with a headless run (300s) into one brief and open it. Discuss starts a new session in the home folder that reads the newest brief. Logs with `[whereAreWe]`. |
| `whereAreWeAsks.ts` | The coordinator's ask channel: watches `<run>/asks`, types each new question into its session once when idle (one open ask per session), and writes an unreachable reply when the session is gone. Stops when the coordinator's terminal closes. Logs with `[whereAreWe]`. |
| `handoffCommands.ts` | Handoff: asks the idle session for a draft, opens it when written, and the draft tab's Revise, Approve (Start below or Replace), and Cancel buttons. |
| `sessionFocus.ts` / `sessionFocusState.ts` | The focused session: the active Claude terminal or the preview tab. The state rules are pure. |
| `sessionPanel.ts` | Secondary Side Bar webview for the focused session: header with the title, a lock icon when locked, and the derived status; the Now lines; resume or suspend; workstreams with Unsorted and Removed. Session actions are on the tree row's right-click menu (`overseer.claude` and `overseer.pixelGuy` submenus), not here. Edits write `overseer.workstreamEdits.v2` and show at once. |
| `decorativeScene.ts` | The shared canvas shell for the decorative views: theme palette, resize, 3D helpers, and a loop that pauses while hidden. Plays scene events: recolors the palette red (ERROR), matrix green (HACK), or by DEFENSE beat (alert, amber, shield blue), shakes, draws matrix rain, big text, and glitch slices, then calls the scene's `drawEvent`. Holds the tint spectrum and the extension channel: posts `ready`, takes `tint` messages. |
| `sceneEventSchedule.ts` | Pure: the scene event kinds, their lengths and beats, their settings (`overseer.views.errorEvents`, `hackEvents`, `defenseEvents`), the HACK phrase pairs, the DEFENSE scripts, the ERROR ticker lines, the event variant (every list picks by it modulo its length), the pick, and the gap: a random 0.6x-1.6x of `overseer.views.eventMinutes`, plus its presets. |
| `sceneEvents.ts` | `SceneEventDirector`: posts one ERROR, HACK, or DEFENSE message to every decorative view at once (and `onDidPlay` for the Office), on the `overseer.views.eventMinutes` schedule, and reschedules when it changes. Relays Core's tint to the other views and answers `ready` with the current tint. The Play, Toggle, and Set Event Frequency commands. |
| `corePanel.ts` | Decorative webview at the bottom of the Overseer sidebar: a spinning lattice globe, solid logos orbiting it, and fake telemetry. Acts out the events: HACK spreads an infection over the globe; DEFENSE sends packets at it and raises a lattice shield. Every 20-40s a scan ring repaints the globe the next spectrum tint, then a burst recolors the logos and tells the Djaunt view. Reads nothing. |
| `orbitLogos.ts` | Generated from `logos/*.svg` and `logos/*.png` by `scripts/orbitLogos.mjs` (`npm run logos`): each logo as flattened polygons. SVG curves are flattened; PNG dark pixels are traced. The Core view extrudes each into a solid. SVGs must have no transforms. |
| `flyingCreatures.ts` | Scene script for the Core view: a purple western dragon (green belly and horns, fire breath), Moltres (fire trail), Zapdos (sawtooth wings, lightning), Articuno (long ribbon tail, falling frost), and the legendaries in `coreLegends.ts`. One random creature (never the same twice in a row) crosses at a time, every 15-40s, in front of or behind the globe, on its own path: glide, flit, drift, swim, or leap. |
| `coreLegends.ts` | Scene script joined into the Core's creatures: Celebi (buzzing wings, sparkles), Raikou, Entei, and Suicune galloping on air (storm cloud and lightning, smoke mane and embers, ribbons and mist), Jirachi (wish tags, star trail), Kyogre swimming with bubbles, Groudon leaping in an arc raining lava, and a drift of Unown that sometimes spell a word. |
| `dragonPanel.ts` | Decorative webview above Session: the djaunt dragon (`djauntMark.ts`, copied from djaunt-branding) as a 3D point cloud that assembles, spins, ripples, glitches, and scatters. The hacker ticker strip runs along its bottom (`hackerTicker.ts`); a setting change rebuilds the view. A burst from its center takes Core's tint. Reads nothing. |
| `portraitBadge.ts` | Pure: the portrait badge's hex color (per-theme customization, customization, the active Overseer theme, VS Code's default) and whether it pulses or dims. |
| `portraitIcons.ts` | The session rows' portraits as data URIs, drawn by the Office's API (`portraitSvg` of the custom look or the seed's look), the whole guy pulsing while working and a spinner while background work runs, cached by seed, look, state, and spinner, cleared on a theme, color, or connection change. Without the Office, or with `overseer.office.portraits` off, the rows use the codicons (`loading~spin` in the state's color while background work runs). |
| `portraitAnimation.ts` | Pure: string transforms on the Office's portrait SVG. `withSpinner` adds a rotating three-quarter arc in the top-left corner, opposite the state dot; `withBodyPulse` copies the dot's opacity pulse onto the guy's group; `withGrayscale` drops all color from a suspended guy. Unchanged when the SVG doesn't parse. |
| `officeBridge.ts` | Overseer as a host of the Office Simulation extension (`djaunt.office-simulation`, a soft dependency, hooked in whenever it shows up). Sends `officeAgents` through `setAgents`, takes over its events and plays the director's events and Core's tint there (an event picked in the Office's Trigger Event comes back through `onDidRequestEvent` and plays in every view), opens a session when its guy is clicked, opens the maker for a session's guy on the Office's Customize This Guy (`onDidRequestCustomize`), and draws the Office in the `overseer.office` view through `attachView` (an install note without the extension). Customize (the character maker through `editLook`, saved per session), re-roll and reset (both clear a custom look), and pick race. Copies the `overseer.office.*` settings you set to `officeSim.*` once (`overseer.officeSettingsMoved`). Sets `overseer.officeConnected`. |
| `officeCommands.ts` | The Office view's buttons (Trigger Event, Stop, Quiet on and off by `config.officeSim.quiet`, Day / Night, Change Weather, Switch Scene, Chatter, All DC on by `config.officeSim.allDC`, then Shuffle Heroes and All DC off, Customize Your Guy, Settings) run the Office's own commands under the old ids (Trigger Event falls back to Play Show on an older Office); the Pixel Guy menu's Customize, Re-roll, Pick Race, and Reset. |
| `officeAgents.ts` | Pure: the Office's workers from the pinned sessions: Claude sessions only, busy, idle, or asleep (or left out with sleepers off), seed, custom look, title, and the crown on the focused one. |
| `officeSettingsMigration.ts` | Pure: which `overseer.office.*` settings move to `officeSim.*`: ones you set whose new one you haven't. |
| `officeSimulationApi.ts` | The Office Simulation API's types, copied from that repo's `api/officeSimulationApi.d.ts`. Copy it again when the API grows; don't edit. |
| `hackerTicker.ts` | Scene fragment for the Djaunt view: one line of fake hacker status in a strip along the bottom that decrypts in, animates its dots, and scrambles out. During an ERROR, HACK, or DEFENSE event it shows that event's lines. `overseer.views.ticker` turns the strip off. |
| `sessionSidebarText.ts` | Pure: the Session sidebar's meta line, state sentence, short link status, and row hover text. |
| `resourceRows.ts` | Pure: sidebar link rows and stale-drag checks. |
| `sessionPreview.ts` / `sessionPreviewModel.ts` | One reused editor tab for sessions with no terminal here: summary, last turns, prompts, and the commits and PRs the transcript scan found. Resume replaces it with the terminal. The model is pure. |
| `scripts/themes.mjs` | Dev only: the Overseer theme palettes. Frame and floating layers use the `THEMES` surfaces; the editor body and tab bar use a tinted surface ladder. Second accent, syntax tiers, and bracket hues come from each theme's `roles`. `finish: "sleek"` (Obsidian) swaps accent tints for neutral ones and draws every section line in the accent through `sleekColors`. Also sets the extension's own ids (session states, group icons, repo clean, terminal icon) and checks them on the sidebar. Writes `themes/*.json`, the site's `docs/assets/overseer-themes.js`, and `src/themeTabSpotlight.ts`, and fails if text contrast is under 4.5:1. When a shipped spotlight value changes, add the old one to `SHIPPED_TAB_SPOTLIGHT_HISTORY`. Run `npm run themes` after a palette change. |
| `scripts/themeLab.mjs` / `theme-lab/` | Dev only: Theme Lab. Builds the shipped themes ("Current") plus each proposal layer, in order (`PROPOSAL_LAYERS` in `scripts/themeLabProposal.mjs`) into the git-ignored `theme-lab/lab-data.js`. `theme-lab/index.html` shows them in a mock workbench colored only by VS Code keys. The mock draws only what the extension draws, and tags "needs code" on any color id that `contributes.colors` lacks and no shipped theme sets. |
| `themes/` | Generated color themes: Obsidian (dark, the default through `configurationDefaults`), Hoard, Ember, Frost (dark), Parchment (light). Edit the script, not the JSON. |
| `themeTabSpotlight.ts` | Generated: each Overseer theme's four spotlight tab colors, and the values earlier releases shipped. Edit `scripts/themes.mjs`, not this file. |
| `activeTheme.ts` / `activeThemeName.ts` | The setting that names the active color theme: `workbench.colorTheme`, or a `preferred*` one while VS Code follows the OS. The first is pure. |
| `tabSpotlight.ts` | Pure: adds the spotlight tab colors to `workbench.colorCustomizations` per theme block, upgrades a value an earlier release shipped, never touches a user value, or removes only shipped ones. |
| `tabSpotlightSync.ts` | Applies `tabSpotlight` to the global `workbench.colorCustomizations` on activation and on a theme or `overseer.theme.tabSpotlight` change. Adds only the active Overseer theme's block. Logs with `[tabSpotlight]`. |

## Rules

- No runtime dependencies. Node built-ins and the `vscode` API only.
- Dev dependencies are pinned to exact versions released at least 7 days ago. Check with `npm view <pkg> time`.
- Claude's transcript and `~/.claude/sessions` formats are undocumented. Parse defensively, skip what doesn't parse, never throw.
- Send slash commands only when the session is idle. Typed input is lost while Claude is busy.
- Never resume a session that is live elsewhere. Two processes on one transcript corrupt it. Offer a fork.
- Session names reach the shell. Quote with `quoteForShell` and strip newlines.
- Keep logic that can be pure in pure modules (`grouping`, `reorder`, `terminalTabOrder`, `repoFilter`, `liveParse`, `processAncestry`, `terminalMatching`, `ticket`, `linkCandidates`, `backgroundWork`, `backgroundWorkText`, `sessionActivityDecoration`, `candidateEnrichment`, `linkView`, `linkStatus`, `jiraQueries`, `jiraFilter`, `jiraTicketsView`, `claudeLaunch`, `handoff`, `whereAreWe`, `analysisState`, `workstreamEdits`, `legacyDeclarations`, `analysisSeed`, `analyzerDigest`, `analyzerOps`, `analyzerUsage`, `analyzerEval`, `analyzerFlags`, `analyzerGates`, `workstreamDisplay`, `liveTransitions`, `readyState`, `resourceRows`, `sessionFocusState`, `sessionPreviewModel`, `sessionSidebarText`, `sessionTitle`, `activeTheme`, `tabSpotlight`, `groupIcons`, `repoColors`, `sceneEventSchedule`, `portraitBadge`, `portraitAnimation`, `officeAgents`, `officeSettingsMigration`, `closeOut`) and test it there. `vscode` can't be imported in unit tests.
- The agent is not told about Overseer. Sessions launch as plain `claude`. The extension derives tracking from transcripts.
- New commands need an entry in `contributes.commands`, a menu `when` clause, and `"when": "false"` under `commandPalette` if they need a tree node.

## Site

`docs/` is the GitHub Pages site (served from `main` `/docs`). React, Babel, and Tailwind come from pinned CDN versions; keep the 7-day rule there too. Brand rules are in `DESIGN.md`. When the version changes, update `VSIX_NAME` in `docs/index.html` and the README install commands.

## Release

1. `npm version <x.y.z> --no-git-tag-version`.
2. Update the version in `README.md` and `VSIX_NAME` in `docs/index.html`.
3. `npm run package`.
4. Commit, push, then `gh release create v<x.y.z> djaunt-overseer-<x.y.z>.vsix`.
