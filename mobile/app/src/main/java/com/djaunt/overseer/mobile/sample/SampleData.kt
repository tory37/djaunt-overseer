package com.djaunt.overseer.mobile.sample

import com.djaunt.overseer.mobile.api.Ai
import com.djaunt.overseer.mobile.api.AskField
import com.djaunt.overseer.mobile.api.AskOption
import com.djaunt.overseer.mobile.api.AskOutcome
import com.djaunt.overseer.mobile.api.AskQuestion
import com.djaunt.overseer.mobile.api.BackgroundWork
import com.djaunt.overseer.mobile.api.ClaudeModel
import com.djaunt.overseer.mobile.api.ContextUse
import com.djaunt.overseer.mobile.api.FileKind
import com.djaunt.overseer.mobile.api.FileReference
import com.djaunt.overseer.mobile.api.FolderEntry
import com.djaunt.overseer.mobile.api.FolderListing
import com.djaunt.overseer.mobile.api.HostErrorCode
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.PhoneAsk
import com.djaunt.overseer.mobile.api.PhoneGroup
import com.djaunt.overseer.mobile.api.PhoneSession
import com.djaunt.overseer.mobile.api.PhoneTakeOver
import com.djaunt.overseer.mobile.api.ReleaseNote
import com.djaunt.overseer.mobile.api.SavedCommand
import com.djaunt.overseer.mobile.api.SessionState
import com.djaunt.overseer.mobile.api.TakeOverActivity
import com.djaunt.overseer.mobile.api.TakeOverCheck
import com.djaunt.overseer.mobile.api.TakeOverStage
import com.djaunt.overseer.mobile.api.UsageGap
import com.djaunt.overseer.mobile.api.UsageWindowKind
import com.djaunt.overseer.mobile.connection.AskCard
import com.djaunt.overseer.mobile.connection.AskStatus
import com.djaunt.overseer.mobile.connection.Attachment
import com.djaunt.overseer.mobile.connection.AttachmentStatus
import com.djaunt.overseer.mobile.connection.ConnectionStatus
import com.djaunt.overseer.mobile.connection.OutgoingPrompt
import com.djaunt.overseer.mobile.connection.SendStatus
import com.djaunt.overseer.mobile.screens.ChatItem
import com.djaunt.overseer.mobile.screens.ChatState
import com.djaunt.overseer.mobile.screens.ChatStatus
import com.djaunt.overseer.mobile.screens.ChoicesStatus
import com.djaunt.overseer.mobile.screens.FileContent
import com.djaunt.overseer.mobile.screens.FileViewerState
import com.djaunt.overseer.mobile.screens.FolderDraft
import com.djaunt.overseer.mobile.screens.FolderState
import com.djaunt.overseer.mobile.screens.NewSessionState
import com.djaunt.overseer.mobile.screens.OptionsStatus
import com.djaunt.overseer.mobile.screens.PcListState
import com.djaunt.overseer.mobile.screens.PcRow
import com.djaunt.overseer.mobile.screens.ScreenContent
import com.djaunt.overseer.mobile.screens.ScreenNotice
import com.djaunt.overseer.mobile.screens.SessionListState
import com.djaunt.overseer.mobile.screens.SessionListStatus
import com.djaunt.overseer.mobile.screens.SessionScreenState
import com.djaunt.overseer.mobile.screens.SignInState
import com.djaunt.overseer.mobile.screens.TextLook
import com.djaunt.overseer.mobile.screens.displayLinesOf
import com.djaunt.overseer.mobile.screens.TakeOverAdvice
import com.djaunt.overseer.mobile.screens.ToolStatus
import com.djaunt.overseer.mobile.screens.UsageCard
import com.djaunt.overseer.mobile.screens.UsageRow
import com.djaunt.overseer.mobile.screens.UsageState
import com.djaunt.overseer.mobile.screens.UsageStatus
import com.djaunt.overseer.mobile.screens.GroupsState
import com.djaunt.overseer.mobile.screens.ownGroupsOf
import com.djaunt.overseer.mobile.screens.sessionGroupsOf
import com.djaunt.overseer.mobile.screens.sessionRowOf
import com.djaunt.overseer.mobile.update.AvailableUpdate
import com.djaunt.overseer.mobile.update.UpdateState
import java.io.File

private const val SAMPLE_TIME_MS = 1_767_323_041_000
private const val MINUTE_MS = 60_000L

/** Ready-made states for previews and screenshots. Copy one and change a field for the state you need. */
object SampleData {
    /** As the computer sends them. Backlog is empty. */
    val sidebarGroups = listOf(PhoneGroup("g1", "Checkout"), PhoneGroup("g2", "Backlog"), PhoneGroup(null, "Ungrouped"))
    val groups = GroupsState(ownGroupsOf(sidebarGroups), canEdit = true)

    val sessions = listOf(
        session("1", "Fix the refund retry loop", "Ungrouped", "In Progress", Ai.Claude, "payments-api", SessionState.Working),
        session("2", "Add webhook signatures", "Checkout", "AI Review", Ai.Gpt, "webhooks", SessionState.Ready),
        session("3", "Split the ledger module", "Ungrouped", "In Progress", Ai.Antigravity, "ledger", SessionState.Working),
        session("4", "Clean up flaky tests", "Ungrouped", "Triage", Ai.Claude, "storefront", SessionState.Idle),
        session("5", "Reconcile partial captures", "Checkout", "Blocked", Ai.Gpt, "payments-api", SessionState.Suspended, isHosted = false),
        session("6", "Trace duplicate events", "Checkout", "Human Review", Ai.Claude, "webhooks", SessionState.Idle, isHosted = false),
        session("7", "New session", null, null, Ai.Claude, "storefront", SessionState.Idle),
    )

    val sessionList = SessionListState(
        status = SessionListStatus.Showing,
        pcName = "Studio PC",
        groups = sessionGroupsOf(sessions, collapsed = emptySet(), groups = sidebarGroups),
        matches = sessions.map(::sessionRowOf),
        isAnyWorking = true,
    )
    val sessionListLoading = SessionListState(SessionListStatus.Loading, pcName = "Studio PC")
    val sessionListEmpty = SessionListState(SessionListStatus.Empty, pcName = "Studio PC")
    val sessionListWithoutPc = SessionListState(SessionListStatus.NoPc)
    val sessionListUnreachable = unavailable(HostFailure.Unreachable)
    val sessionListTailscaleOff = unavailable(HostFailure.TailscaleOff)
    val sessionListAppTooOld = unavailable(HostFailure.AppTooOld)
    val sessionListHostTooOld = unavailable(HostFailure.HostTooOld)
    val sessionListRevoked = SessionListState(SessionListStatus.Unavailable(HostFailure.Revoked, isRetrying = false), pcName = "Studio PC")

    val pcList = PcListState(
        listOf(
            PcRow("pc-1", "Studio PC", "STUDIO", "studio.example.ts.net", isSelected = true, needsPairing = false, ConnectionStatus.Online),
            PcRow("pc-2", "Laptop", "LAPTOP", "laptop.example.ts.net", isSelected = false, needsPairing = false, connection = null),
            PcRow("pc-3", "Old desktop", "DESKTOP", "100.101.102.103", isSelected = false, needsPairing = true, connection = null),
        ),
    )

    private val refundChat = listOf(
        ChatItem.FromUser("1.0", SAMPLE_TIME_MS, "Check why refunds keep retrying. Match the webhook limit and show me the change.", false),
        ChatItem.FromAi(
            "2.0",
            SAMPLE_TIME_MS + 4_000,
            """
            The worker retries past the fifth attempt. The missing guard is in `refundRetry.ts`.

            ### Refund retry policy

            | Response | Before | After |
            |---|---|---|
            | Timeout | Unlimited | 5 tries |
            | Declined | Retry | Stop |

            ```typescript
            const retryDelays = [1, 4, 16, 64, 256];
            ```

            - Stopped retries for declined refunds.
            - Added a test for the **last attempt**.
            """.trimIndent(),
            false,
        ),
        toolUse("3.0", "Read", "src/refunds/refundRetry.ts", "86 lines", ToolStatus.Done),
        toolUse("4.0", "Bash", "Run the refund tests", "PASS refundRetry.test.ts\n12 tests passed", ToolStatus.Done),
        toolUse("5.0", "Bash", "Run the whole suite", "1 failed", ToolStatus.Failed),
        ChatItem.Notice("6.0", SAMPLE_TIME_MS + 9_000, "Conversation compacted", false),
        toolUse("7.0", "Edit", "src/refunds/refundRetry.ts", null, ToolStatus.Unfinished),
    )

    val commands = listOf(
        SavedCommand("Review the diff", "Review the diff.", emptyList()),
        SavedCommand("Triage", "Start triage for: {ticket link}", listOf("ticket link")),
    )

    val claudeModels = listOf(
        ClaudeModel("opus", "Opus", "Complex and everyday work"),
        ClaudeModel("fable", "Fable", "The toughest challenges"),
        ClaudeModel("sonnet", "Sonnet", "Simpler tasks"),
        ClaudeModel("haiku", "Haiku", "Quick answers"),
    )

    val chat = ChatState(ChatStatus.Showing, sessionRowOf(sessions[0]), refundChat, hasOlder = true, commands = commands, claudeModels = claudeModels, choices = ChoicesStatus.Ready)
    val chatWithContext = chat.copy(session = chat.session!!.copy(context = ContextUse(62.0, 248_300)))
    val chatNearlyFull = chat.copy(session = chat.session!!.copy(context = ContextUse(93.0, 372_100)))
    val chatCompacting = chatNearlyFull.copy(session = chatNearlyFull.session!!.copy(isCompacting = true))
    val chatAtRest = chatWithContext.copy(session = chatWithContext.session!!.copy(state = SessionState.Idle))
    val chatWithModel = chatAtRest.copy(session = chatAtRest.session!!.copy(model = "Opus 5.6"))
    val chatNeedsSignIn = chat.copy(
        session = chat.session!!.copy(state = SessionState.Ready), hasOlder = false,
        items = listOf(
            ChatItem.FromUser("1", SAMPLE_TIME_MS, "Check why refunds keep retrying.", false),
            ChatItem.FromAi("2", SAMPLE_TIME_MS, "Your Claude sign-in expired.", false, needsSignIn = true),
        ),
    )
    val signInLink = SignInState.NeedsCode("https://claude.ai/oauth/authorize")
    val incompleteCode = signInLink.copy(problem = HostFailure.Refused(HostErrorCode.CodeIncomplete, "The code is incomplete."))
    val signInFailed = SignInState.Failed(HostFailure.Refused(HostErrorCode.SignInFailed, "The sign-in link expired."))
    val chatLoading = ChatState(session = sessionRowOf(sessions[0]))
    val chatEmpty = ChatState(ChatStatus.Empty, sessionRowOf(sessions[6]))
    val chatGone = ChatState(ChatStatus.SessionGone)
    val chatSuspended = chat.copy(session = sessionRowOf(sessions[4]))
    val chatReadOnly = chat.copy(session = sessionRowOf(sessions[5]), takeOverAdvice = checked(TakeOverActivity.Idle))
    val chatReadOnlyBusy = chatReadOnly.copy(takeOverAdvice = checked(TakeOverActivity.Busy))
    val chatReadOnlyBackground =
        chatReadOnly.copy(takeOverAdvice = checked(TakeOverActivity.Background, BackgroundWork(subagents = 2, shells = 1, monitors = 0, wakeups = 0)))
    val chatReadOnlyUnknown = chatReadOnly.copy(takeOverAdvice = checked(TakeOverActivity.Unknown, work = null))
    val chatReadOnlyUnprovable = chatReadOnly.copy(
        takeOverAdvice = TakeOverAdvice.Checked(
            TakeOverCheck(false, "Antigravity doesn't record which program runs a session, so Overseer can't tell which one to end. Reply on the computer.", TakeOverActivity.Unknown, null),
        ),
    )
    val takeOverWait = PhoneTakeOver(TakeOverStage.Waiting, endsAtMs = SAMPLE_TIME_MS + 14_400_000)
    val chatTakeOverWaiting = takingOver(takeOverWait)
    val chatTakeOverRunning = takingOver(PhoneTakeOver(TakeOverStage.Running))
    val chatTakeOverRefused =
        takingOver(PhoneTakeOver(TakeOverStage.Failed, message = "The session didn't finish in time, so the wait ended. Nothing was changed."))
    val chatTakeOverResumeFailed = chat.copy(
        session = sessionRowOf(sessions[5].copy(
            state = SessionState.Suspended,
            takeOver = PhoneTakeOver(
                TakeOverStage.Failed,
                message = "The session ended, but it couldn't be resumed. The session is suspended. Resume it here or on the computer.",
            ),
        )),
    )
    val chatOffline = chat.copy(connectionFailure = HostFailure.Unreachable)
    val chatWithSendingPrompt = chat.copy(outgoing = listOf(outgoing(SendStatus.Sending)))
    val chatWithFailedPrompt = chat.copy(outgoing = listOf(outgoing(SendStatus.Failed(HostFailure.Unreachable))))
    val chatWithBlockedPrompt = chat.copy(
        outgoing = listOf(outgoing(SendStatus.Failed(HostFailure.Refused(HostErrorCode.NotAtPrompt, "The session isn't waiting for a prompt.")))),
    )

    /** GPT asks something before its chat has started. Pass a `screen...` state to the panel. */
    val chatWithScreen = ChatState(
        ChatStatus.Empty, sessionRowOf(session("8", "GPT", null, null, Ai.Gpt, "webhooks", SessionState.Idle).copy(needsScreen = true)),
    )

    private const val SCREEN_TEXT = "> You are in C:\\Code\\webhooks\n\n" +
        "  Set up the sandbox before the first command runs? Commands can then change files in this folder only.\n\n" +
        "  1. Yes, set it up\n> 2. Not now\n  3. Quit\n\n  Press enter to continue"
    val screen = SessionScreenState(ScreenContent.Showing(SCREEN_TEXT))
    val screenLoading = SessionScreenState()
    val screenSending = screen.copy(isSending = true)
    val screenChanged = screen.copy(notice = ScreenNotice.ScreenChanged)
    val screenInputUnconfirmed = screen.copy(notice = ScreenNotice.InputFailed(HostFailure.Unreachable))
    val screenInputRefused = screen.copy(
        notice = ScreenNotice.InputFailed(HostFailure.Refused(HostErrorCode.NotAtPrompt, "Codex is waiting for an answer. Answer it first.")),
    )
    val screenUnreachable = SessionScreenState(ScreenContent.Failed(HostFailure.Unreachable))
    val screenHostTooOld = SessionScreenState(ScreenContent.Failed(HostFailure.HostTooOld))

    val permissionAsk = PhoneAsk.Permission(
        askId = "ask-1",
        sessionId = "1",
        askedAtMs = SAMPLE_TIME_MS,
        folder = "/code/payments-api",
        agentName = null,
        toolName = "Bash",
        fields = listOf(AskField("command", "npm test -- refunds && git push origin refund-retries"), AskField("description", "Run the tests and push")),
        isCut = false,
    )
    val questionAsk = PhoneAsk.Question(
        askId = "ask-2",
        sessionId = "1",
        askedAtMs = SAMPLE_TIME_MS,
        folder = "/code/payments-api",
        agentName = "Explore",
        questions = listOf(
            AskQuestion(
                "Retries",
                "How many times should a refund retry?",
                listOf(AskOption("5 times", "Matches the webhook limit."), AskOption("3 times", "Fails sooner.", preview = "1, 4, 16")),
                isMultiSelect = false,
            ),
            AskQuestion("Tests", "Which tests should I add?", listOf(AskOption("Last attempt", ""), AskOption("Declined refund", "")), isMultiSelect = true),
        ),
    )
    private fun attachment(name: String, sizeBytes: Long?, status: AttachmentStatus) = Attachment(name, "pc", "session", name, sizeBytes, status)

    private val readyFile = attachment("google-services.json", 712, AttachmentStatus.Ready("C:\\uploads\\1\\google-services.json"))
    private val readyPhoto = attachment("IMG_20260102_094210.jpg", 3_412_000, AttachmentStatus.Ready("C:\\uploads\\2\\IMG_20260102_094210.jpg"))
    private val uploadingPhoto = attachment("Screenshot of the checkout page after the refund.png", 2_400_000, AttachmentStatus.Uploading(1_000_000))

    val chatWithFile = chat.copy(attachments = listOf(readyFile))
    val chatWithUploads = chat.copy(
        attachments = listOf(readyFile, uploadingPhoto, attachment("Notes", sizeBytes = null, AttachmentStatus.Uploading(96_000))),
    )
    val chatWithFailedUploads = chat.copy(
        attachments = listOf(
            readyPhoto,
            attachment("recording.mp4", 91_000_000, AttachmentStatus.Failed(HostFailure.FileTooLarge)),
            attachment("report.pdf", 480_000, AttachmentStatus.Failed(HostFailure.Unreachable)),
            attachment("old.csv", 2_000, AttachmentStatus.Failed(HostFailure.HostTooOld)),
        ),
    )
    val chatWithManyFiles = chat.copy(attachments = (1..9).map { readyPhoto.copy(id = "photo-$it", name = "IMG_000$it.jpg") })

    val chatWithPermission = asking(AskCard(permissionAsk))
    val chatWithHostilePermission = asking(AskCard(permissionAsk.copy(fields = listOf(AskField("command", "echo done ⟨U+202E⟩ #⟨U+200B⟩; rm -rf build")))))
    val chatWithCutPermission = asking(
        AskCard(permissionAsk.copy(toolName = "Write", fields = listOf(AskField("content", "const rows = [ 1, 2,", isCut = true)), isCut = true)),
    )
    val chatWithQuestion = asking(AskCard(questionAsk))
    val chatSendingAnswer = asking(AskCard(permissionAsk, AskStatus.Sending))
    val chatWithFailedAnswer = asking(AskCard(permissionAsk, AskStatus.Failed(HostFailure.Unreachable)))
    val chatWithAllowedAsk = asking(AskCard(permissionAsk, AskStatus.Closed(AskOutcome.Allowed, isByThisPhone = true)))
    val chatWithAskAnsweredOnPc = asking(AskCard(permissionAsk, AskStatus.Closed(AskOutcome.Withdrawn)))
    val chatWithAskInTerminal = asking(AskCard(permissionAsk, AskStatus.Closed(AskOutcome.MovedToTerminal)))
    val chatWithExpiredAsk = asking(AskCard(permissionAsk, AskStatus.Closed(AskOutcome.Expired)))

    val newSession = NewSessionState(
        options = OptionsStatus.Ready,
        folders = listOf("C:\\Code\\payments-api", "C:\\Code\\webhooks", "C:\\Code\\ledger"),
        projects = listOf(
            "C:\\Code\\Games\\maze",
            "C:\\Code\\Games\\tiny-racer",
            "C:\\Code\\ledger",
            "C:\\Code\\payments-api",
            "C:\\Code\\webhooks",
            "C:\\Code\\Websites\\portfolio",
        ),
        places = listOf("C:\\Code", "C:\\Code\\Games", "C:\\Code\\Websites"),
        ais = listOf(Ai.Claude, Ai.Gpt, Ai.Antigravity),
        claudeModels = claudeModels,
        commands = commands,
        folder = "C:\\Code\\payments-api",
        ai = Ai.Claude,
        groups = groups.groups,
    )
    val newFolder = newSession.copy(newFolder = FolderDraft("C:\\Code\\Games", "my-game"))

    const val TERMINAL_SCREEN = "PS payments-api> npm test -- refunds\r\n\r\n\u001b[32mPASS\u001b[0m src/refunds/refundRetry.test.ts\r\nTests  \u001b[32m12 passed\u001b[0m\r\n> "

    val update = UpdateState(
        installedVersionName = "1.0.4",
        available = AvailableUpdate(
            versionCode = 5,
            versionName = "1.0.5",
            sizeBytes = 18_000_000,
            notes = listOf(ReleaseNote(5, "1.0.5", "Reconnects faster after the computer wakes.")),
        ),
        isOffered = true,
    )

    private val claudeUsage = UsageCard(Ai.Claude, listOf(shortWindow(42.0, ageMinutes = 2), weeklyWindow(61.5, ageMinutes = 2)))
    private val gptUsage = UsageCard(Ai.Gpt, listOf(shortWindow(18.0, ageMinutes = 190), weeklyWindow(33.0, ageMinutes = 190)))
    private val antigravityUsage = UsageCard(
        Ai.Antigravity,
        listOf("Gemini Models", "Claude and GPT models").flatMap { group ->
            listOf(shortWindow(0.0, ageMinutes = 0, group), weeklyWindow(28.2, ageMinutes = 0, group))
        },
    )

    /** A fresh AI, one with old numbers, and one with two sets of limits. */
    val usage = UsageState(UsageStatus.Showing, listOf(claudeUsage, gptUsage, antigravityUsage))
    val usageLoading = UsageState(isRefreshing = true)
    val usageMissing = usage.copy(
        cards = listOf(
            UsageCard(Ai.Claude, gap = UsageGap.NoData),
            UsageCard(Ai.Gpt, listOf(shortWindow(null, ageMinutes = 400), weeklyWindow(33.0, ageMinutes = 400))),
            UsageCard(Ai.Antigravity, gap = UsageGap.NotInstalled),
        ),
    )
    val usageRefreshing = usage.copy(isRefreshing = true)
    val usageOffline = usage.copy(refreshFailure = HostFailure.Unreachable)
    val usageUnavailable = UsageState(UsageStatus.Unavailable(HostFailure.Unreachable))
    val usageHostTooOld = UsageState(UsageStatus.Unavailable(HostFailure.HostTooOld))

    private fun shortWindow(usedPercent: Double?, ageMinutes: Int, group: String? = null) =
        usageRow(UsageWindowKind.Short, 5 * 60, usedPercent, ageMinutes, group, resetsInMinutes = 135)

    private fun weeklyWindow(usedPercent: Double?, ageMinutes: Int, group: String? = null) =
        usageRow(UsageWindowKind.Weekly, 7 * 24 * 60, usedPercent, ageMinutes, group, resetsInMinutes = 3 * 24 * 60)

    private fun usageRow(kind: UsageWindowKind, windowMinutes: Int, usedPercent: Double?, ageMinutes: Int, group: String?, resetsInMinutes: Int) = UsageRow(
        kind,
        windowMinutes,
        group,
        usedPercent,
        resetsAtMs = if (usedPercent == null) null else SAMPLE_TIME_MS + resetsInMinutes * MINUTE_MS,
        measuredAtMs = SAMPLE_TIME_MS - ageMinutes * MINUTE_MS,
        ageMs = ageMinutes * MINUTE_MS,
    )

    private fun checked(activity: TakeOverActivity, work: BackgroundWork? = BackgroundWork(0, 0, 0, 0)) =
        TakeOverAdvice.Checked(TakeOverCheck(canTakeOver = true, reason = null, activity, work))

    private fun takingOver(takeOver: PhoneTakeOver) = chatReadOnly.copy(session = sessionRowOf(sessions[5].copy(takeOver = takeOver)))

    private fun asking(card: AskCard) = chat.copy(
        session = sessionRowOf(sessions[0].copy(needsAnswer = card.status !is AskStatus.Closed)),
        asks = listOf(card),
    )

    private fun unavailable(failure: HostFailure) = sessionList.copy(
        status = SessionListStatus.Unavailable(failure, isRetrying = false),
        lastOnlineAtMs = SAMPLE_TIME_MS,
    )

    private const val FILES_FOLDER = "C:\\Code\\payments-api"
    val fileImage = FileReference("$FILES_FOLDER\\.agents\\output\\refund-flow.png", "refund-flow.png", FileKind.Image, 1_404_823)
    val fileMarkdown = FileReference("$FILES_FOLDER\\docs\\retry-policy.md", "retry-policy.md", FileKind.Text, 2_310)
    val fileLog = FileReference("$FILES_FOLDER\\logs\\refund-tests.log", "refund-tests.log", FileKind.Text, 3_400_000)
    val fileHtml = FileReference("$FILES_FOLDER\\.agents\\output\\features\\refunds\\plan.html", "plan.html", FileKind.Text, 1_900)
    val fileOther = FileReference("$FILES_FOLDER\\exports\\ledger.sqlite", "ledger.sqlite", FileKind.Other, 8_912_896)

    val chatWithFiles = chat.copy(
        hasOlder = false,
        items = refundChat.map { item ->
            when (item.key) {
                "2.0" -> (item as ChatItem.FromAi).copy(files = listOf(fileImage, fileMarkdown, fileOther))
                "3.0" -> (item as ChatItem.ToolUse).copy(files = listOf(fileLog))
                else -> item
            }
        },
    )

    val folderListing = FolderListing(
        folder = FILES_FOLDER,
        dir = FILES_FOLDER,
        parent = null,
        entries = listOf(
            folderEntry(".agents", isFolder = true, ageMinutes = 12),
            folderEntry("docs", isFolder = true, ageMinutes = 95),
            folderEntry("src", isFolder = true, ageMinutes = 3),
            folderEntry("package.json", sizeBytes = 1_812, ageMinutes = 2_880),
            folderEntry("README.md", sizeBytes = 4_096, ageMinutes = 600),
            folderEntry("refund-flow.png", FileKind.Image, 1_404_823, ageMinutes = 12),
            folderEntry("ledger.sqlite", FileKind.Other, 8_912_896, ageMinutes = 45),
        ),
        isCut = false,
    )
    val folderListingNested = FolderListing(
        folder = FILES_FOLDER,
        dir = "$FILES_FOLDER\\src",
        parent = FILES_FOLDER,
        entries = listOf(
            folderEntry("refundRetry.ts", sizeBytes = 3_210, ageMinutes = 3, dir = "$FILES_FOLDER\\src"),
            folderEntry("refundRetry.test.ts", sizeBytes = 5_402, ageMinutes = 3, dir = "$FILES_FOLDER\\src"),
        ),
        isCut = false,
    )
    val filesFolder = FolderState(folderListing)
    val filesFolderCut = FolderState(folderListing.copy(isCut = true))
    val filesFolderLoading = FolderState(isLoading = true)
    val filesFolderUnreachable = FolderState(failure = HostFailure.Unreachable)

    val fileMarkdownText = """
        # Refund retry policy

        Declined refunds **stop** at once. Timeouts retry up to five times.

        | Try | Wait |
        |---|---|
        | 1 | 1 s |
        | 5 | 256 s |
    """.trimIndent()
    val fileLogText = (1..80).joinToString("\n") { "[refunds] attempt $it\tstatus=timeout\tnext=${it * 4}s\tid=rf_0${it}a9c2e7b41d" }
    val viewerLoading = FileViewerState(fileImage, FileContent.Loading)
    val viewerUnreachable = FileViewerState(fileImage, FileContent.Failed(HostFailure.Unreachable))
    val viewerMarkdown = FileViewerState(fileMarkdown, FileContent.Text(File(fileMarkdown.name), fileMarkdownText, emptyList(), fileMarkdown.sizeBytes, TextLook.Markdown))
    val viewerLog = FileViewerState(fileLog, FileContent.Text(File(fileLog.name), fileLogText, displayLinesOf(fileLogText), fileLog.sizeBytes, TextLook.Plain))
    private const val FILE_HTML_CODE = "<!doctype html>\n<title>Refund plan</title>\n<h1>Refund plan</h1>"
    val viewerHtml = FileViewerState(
        fileHtml,
        FileContent.Page(FileContent.Text(File(fileHtml.name), FILE_HTML_CODE, displayLinesOf(FILE_HTML_CODE), fileHtml.sizeBytes, TextLook.Plain)),
    )
    val viewerOther = FileViewerState(fileOther, FileContent.Other(File(fileOther.name), fileOther.sizeBytes))

    private fun folderEntry(
        name: String,
        kind: FileKind = FileKind.Text,
        sizeBytes: Long = 0,
        ageMinutes: Long,
        isFolder: Boolean = false,
        dir: String = FILES_FOLDER,
    ) = FolderEntry(
        name, "$dir\\$name", isFolder, if (isFolder) 0 else sizeBytes, SAMPLE_TIME_MS - ageMinutes * MINUTE_MS,
        if (isFolder) FileKind.Other else kind,
    )

    private fun session(
        id: String,
        title: String,
        group: String?,
        status: String?,
        ai: Ai,
        folder: String,
        state: SessionState,
        isHosted: Boolean = true,
    ) = PhoneSession(
        id, null, title, group, status, ai, "C:\\Code\\$folder", state, isHosted, groupId = sidebarGroups.find { it.title == group }?.groupId,
    )

    private fun toolUse(key: String, name: String, summary: String, output: String?, status: ToolStatus) =
        ChatItem.ToolUse(key, SAMPLE_TIME_MS + 5_000, name, summary, "{\n  \"path\": \"src/refunds\"\n}", output, status, isTruncated = false)

    private fun outgoing(status: SendStatus) = OutgoingPrompt("prompt-1", "pc-1", "1", "Run the whole suite, please.", status)
}
