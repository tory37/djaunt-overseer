package com.djaunt.overseer.mobile.ui

import android.app.Application
import android.graphics.BitmapFactory
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.*
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.*
import com.djaunt.overseer.mobile.api.*
import com.djaunt.overseer.mobile.connection.AskCard
import com.djaunt.overseer.mobile.connection.AskStatus
import com.djaunt.overseer.mobile.connection.SendStatus
import com.djaunt.overseer.mobile.lock.*
import com.djaunt.overseer.mobile.notices.NoticeSetup
import com.djaunt.overseer.mobile.pairing.PairingProblem
import com.djaunt.overseer.mobile.repoDir
import com.djaunt.overseer.mobile.sample.*
import com.djaunt.overseer.mobile.screens.*
import com.djaunt.overseer.mobile.theme.OverseerTheme
import com.djaunt.overseer.mobile.update.*
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureScreenRoboImage
import java.io.File
import java.time.LocalDate
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, qualifiers = "w412dp-h915dp-port-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class PhoneTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val ready = SampleData.chat.copy(hasOlder = false, session = SampleData.chat.session!!.copy(state = SessionState.Ready))
    private val chat = SampleChat(ready)
    private val sessions = SampleSessionList(SampleData.sessionList.copy(
        groups = sessionGroupsOf(SampleData.sessions, emptySet(), setOf("1")), needsTerminal = setOf("1"),
    ))
    private val lock = SampleAppLock()
    private val update = SampleUpdates(SampleData.update.copy(isOffered = false, available = null))
    private val pairing = SamplePairing()
    private val nav = PhoneNavigation()
    private val usage = SampleUsage(SampleData.usageLoading)
    private val notifications = SampleNotifications()
    private val create = SampleNewSession()
    private val signIn = SampleClaudeSignIn()
    private val groups = SampleGroups()
    private val screen = SampleSessionScreen()
    private val shotImage = File.createTempFile("refund-flow", ".png").apply {
        deleteOnExit()
        PhoneTest::class.java.getResourceAsStream("/head.png")!!.use { input -> outputStream().use { input.copyTo(it) } }
    }
    private val files = SampleSessionFiles(
        contents = mapOf(
            SampleData.fileImage.path to FileContent.Image(shotImage),
            SampleData.fileMarkdown.path to SampleData.viewerMarkdown.content,
            SampleData.fileLog.path to SampleData.viewerLog.content,
            SampleData.fileOther.path to SampleData.viewerOther.content,
        ),
    )
    private val models = Models(SamplePcList(), sessions, groups, pairing, lock, update, notifications,
        { chat }, { SampleTerminal() }, { create }, { usage }, { signIn }, { files }, { screen })
    private var theme by mutableStateOf(OverseerTheme.Comic)
    private var scale by mutableFloatStateOf(1f)
    private var helmetPose: HelmetPose? = null

    @Composable
    private fun TerminalPreview(model: TerminalScreenModel, modifier: Modifier) {
        var text by remember(model) { mutableStateOf("") }
        LaunchedEffect(model) {
            model.output.collect {
                text = when (it) {
                    is TerminalOutput.Replace -> it.text
                    is TerminalOutput.Append -> text + it.text
                }.replace(Regex("\u001b\\[[0-9;]*m"), "")
            }
        }
        Text(text, modifier.verticalScroll(rememberScrollState()), style = type.code)
    }

    private fun show() {
        compose.setContent {
            val density = LocalDensity.current
            val head = remember {
                javaClass.getResourceAsStream("/head.png")!!.use { BitmapFactory.decodeStream(it).asImageBitmap() }
            }
            CompositionLocalProvider(LocalDensity provides Density(density.density, scale)) {
                PhoneTheme(theme) {
                    Phone(models, nav, { theme = it }, OwnerCheck { true },
                        terminalView = { model, modifier -> TerminalPreview(model, modifier) },
                        cameraView = { modifier ->
                            Box(modifier.background(palette.raised), contentAlignment = Alignment.Center) {
                                Glyph("qr", size = 140)
                                Spacer(Modifier.fillMaxWidth(0.85f).height(2.dp).background(palette.accent))
                            }
                        },
                    ) { rect, pose ->
                        SideEffect { helmetPose = pose }
                        if (rect != null) with(LocalDensity.current) {
                            Image(head, null, Modifier.offset(rect.left.toDp(), rect.top.toDp())
                                .size(rect.width.toDp(), rect.height.toDp()), contentScale = ContentScale.Fit,
                                alpha = if (pose == HelmetPose.Offline) 0.48f else 1f)
                        }
                    }
                }
            }
        }
    }

    @OptIn(ExperimentalRoborazziApi::class)
    private fun shot(name: String, change: () -> Unit = {}) {
        compose.runOnIdle(change)
        compose.waitForIdle()
        val path = repoDir.resolve("mobile/screenshots/${theme.name.lowercase()}-$name.png")
        path.parentFile?.mkdirs()
        captureScreenRoboImage(path)
    }

    private fun tap(label: String) = compose.onNodeWithText(label).performClick()
    private fun icon(label: String) = compose.onNodeWithContentDescription(label).performClick()
    private fun back() = compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }

    private fun homeAndChat(suffix: String = "") {
        shot("home$suffix") { nav.go(Page.Home) }
        compose.runOnIdle { nav.chat("1") }
        compose.onNodeWithTag("history").performScrollToIndex(0)
        shot("chat$suffix")
    }

    private fun mockUsage(): UsageState {
        Settings.System.putString(compose.activity.contentResolver, Settings.System.TIME_12_24, "24")
        val today = LocalDate.of(2026, 1, 1)
        fun time(day: Long, hour: Int, minute: Int) =
            today.plusDays(day).atTime(hour, minute).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
        fun card(ai: Ai, age: Int, short: Double, weekly: Double, next: Long, week: Long): UsageCard {
            val ageMs = age * 60_000L
            val measured = time(0, 13, 42) - ageMs
            return UsageCard(ai, listOf(
                UsageRow(UsageWindowKind.Short, 300, null, short, next, measured, ageMs),
                UsageRow(UsageWindowKind.Weekly, 10080, null, weekly, week, measured, ageMs),
            ))
        }
        return UsageState(UsageStatus.Showing, listOf(
            card(Ai.Claude, 2, 68.0, 42.0, time(0, 14, 20), time(1, 9, 0)),
            card(Ai.Gpt, 4, 36.0, 74.0, time(0, 16, 0), time(4, 12, 0)),
            card(Ai.Antigravity, 8, 21.0, 18.0, time(0, 15, 30), time(6, 9, 0)),
        ))
    }

    private fun usageThemes(suffix: String) {
        usage.state.value = mockUsage()
        show()
        OverseerTheme.entries.forEach {
            compose.runOnIdle { theme = it }
            shot("home-usage$suffix") { nav.go(Page.Home) }
            shot("usage$suffix") { nav.go(Page.Usage) }
        }
    }

    @Test fun usageThemes() = usageThemes("")

    private fun groupScreens(suffix: String) {
        val sidebar = listOf(PhoneGroup("g3", "Research")) + SampleData.sidebarGroups
        groups.state.value = GroupsState(ownGroupsOf(sidebar), canEdit = true)
        val sessionsInCheckout = SampleData.sessions.filter { it.groupId == "g1" }
        sessions.state.value = SampleData.sessionList.copy(
            groups = sessionGroupsOf(sessionsInCheckout, emptySet(), groups = sidebar),
        )
        create.state.value = SampleData.newSession.copy(groups = groups.state.value.groups)
        val working = SampleData.chatWithContext.copy(hasOlder = false)
        val queued = SampleData.chatWithSendingPrompt.outgoing.single().copy(status = SendStatus.Sent, isQueued = true)
        show()
        for (design in listOf(OverseerTheme.Comic, OverseerTheme.Parchment)) {
            compose.runOnIdle {
                theme = design
                nav.go(Page.Home)
            }
            val list = compose.onNode(hasScrollToIndexAction())
            list.performScrollToIndex(0)
            if (suffix == "-landscape") list.performScrollToNode(hasText("No sessions"))
            shot("groups-home$suffix")
            list.performScrollToNode(hasContentDescription("Actions for Checkout"))
            icon("Actions for Checkout")
            shot("groups-actions$suffix")
            tap("Delete group")
            shot("groups-delete$suffix")
            tap("Keep group")
            icon("Actions for Checkout")
            tap("Rename")
            shot("groups-name$suffix")
            icon("Close")
            icon("Actions for Checkout")
            tap("New session here")
            compose.onNodeWithText("Checkout").performScrollTo()
            shot("groups-session$suffix")
            compose.runOnIdle {
                chat.state.value = working
                nav.chat("1")
            }
            icon("Session actions")
            tap("Move to group")
            shot("groups-move$suffix")
            icon("Close")
            compose.mainClock.advanceTimeBy(600)
            shot("groups-stop$suffix")
            shot("groups-send$suffix") { nav.edit("pc-1", queued.text) }
            compose.runOnIdle {
                nav.edit("pc-1", "")
                chat.state.value = working.copy(outgoing = listOf(queued))
            }
            compose.onNodeWithTag("history").performScrollToIndex(working.items.size)
            shot("groups-queued$suffix")
        }
    }

    @Test fun groupScreens() = groupScreens("")

    @Test @Config(qualifiers = "w360dp-h800dp-port-mdpi")
    fun groupScreensDoubleText() {
        scale = 2f
        groupScreens("-large")
    }

    @Test @Config(qualifiers = "w915dp-h412dp-land-mdpi")
    fun groupScreensLandscape() = groupScreens("-landscape")

    @Test @Config(qualifiers = "w360dp-h800dp-port-mdpi")
    fun usageDoubleText() {
        scale = 2f
        usageThemes("-large")
    }

    @Test @Config(qualifiers = "w915dp-h412dp-land-mdpi")
    fun usageLandscape() = usageThemes("-landscape")

    @Test fun usageStates() {
        val mock = mockUsage()
        nav.go(Page.Usage)
        show()
        shot("usage-loading")
        shot("usage-missing") {
            usage.state.value = mock.copy(cards = mock.cards.take(2) + UsageCard(Ai.Antigravity, gap = UsageGap.NoData))
        }
        shot("usage-gaps") {
            usage.state.value = mock.copy(cards = listOf(
                UsageCard(Ai.Claude, gap = UsageGap.Failed), UsageCard(Ai.Gpt, gap = UsageGap.Unknown),
                UsageCard(Ai.Antigravity, gap = UsageGap.TooOld),
            ))
        }
        shot("usage-mixed") {
            val first = mock.cards.first().rows.first()
            val other = first.copy(kind = UsageWindowKind.Other, windowMinutes = 90, resetsAtMs = null,
                ageMs = 3_900_000, measuredAtMs = first.measuredAtMs - 3_780_000)
            usage.state.value = mock.copy(cards = listOf(UsageCard(Ai.Claude, listOf(first, other))))
        }
        shot("usage-reset") { usage.state.value = SampleData.usageMissing }
        shot("usage-refreshing") { usage.state.value = SampleData.usageRefreshing }
        shot("usage-failed") { usage.state.value = SampleData.usageOffline }
        shot("usage-offline") {
            sessions.state.value = SampleData.sessionListUnreachable
            usage.state.value = SampleData.usage
        }
        shot("usage-unavailable") { usage.state.value = SampleData.usageUnavailable }
        shot("usage-host-old") {
            sessions.state.value = SampleData.sessionListHostTooOld
            usage.state.value = SampleData.usageHostTooOld
        }
        shot("usage-groups") {
            sessions.state.value = SampleData.sessionList
            usage.state.value = SampleData.usage
        }
        compose.onNodeWithText("Claude and GPT update", substring = true).performScrollTo()
        shot("usage-groups-end")
        shot("home-usage-groups") { nav.go(Page.Home) }
    }

    @Test fun allThemes() {
        show()
        OverseerTheme.entries.forEach {
            compose.runOnIdle { theme = it }
            homeAndChat()
        }
    }

    @Test @Config(qualifiers = "w360dp-h800dp-port-mdpi")
    fun doubleText() {
        scale = 2f
        show()
        homeAndChat("-large")
        shot("settings-large") { nav.go(Page.Settings) }
    }

    @Test @Config(qualifiers = "w915dp-h412dp-land-mdpi")
    fun landscape() {
        show()
        homeAndChat("-landscape")
    }

    @Test fun chatActivity() {
        nav.chat("1")
        show()
        compose.mainClock.autoAdvance = false
        fun frame(name: String, sample: ChatState, advanceMs: Long) {
            compose.runOnIdle { chat.state.value = sample.copy(hasOlder = false) }
            compose.mainClock.advanceTimeBy(advanceMs)
            shot(name)
        }
        for (design in OverseerTheme.entries) {
            compose.runOnIdle { theme = design }
            frame("chat-working", SampleData.chat, 240)
            frame("chat-context", SampleData.chatWithContext, 480)
            frame("chat-nearly-full", SampleData.chatNearlyFull, 2800)
            frame("chat-compacting", SampleData.chatCompacting, 240)
            frame("chat-compressed", SampleData.chatCompacting, 5400)
            frame("chat-rest", SampleData.chatAtRest, 400)
        }
    }

    @Test @Config(qualifiers = "w360dp-h800dp-port-mdpi")
    fun chatContextDoubleText() {
        scale = 2f
        nav.chat("1")
        show()
        for (design in listOf(OverseerTheme.Comic, OverseerTheme.Parchment)) {
            shot("chat-context-large") {
                theme = design
                chat.state.value = SampleData.chatNearlyFull.copy(hasOlder = false)
            }
        }
    }

    @Test @Config(qualifiers = "w800dp-h320dp-land-mdpi")
    fun chatContextLandscape() {
        nav.chat("1")
        show()
        shot("chat-context-landscape") { chat.state.value = SampleData.chatWithContext.copy(hasOlder = false) }
    }

    private fun modelPicker(suffix: String) {
        nav.chat("1")
        show()
        for (design in OverseerTheme.entries) {
            shot("chat-model$suffix") {
                theme = design
                chat.state.value = SampleData.chatWithModel.copy(hasOlder = false)
            }
            compose.onNodeWithContentDescription("Model Opus 5.6").performClick()
            shot("model-picker$suffix")
            icon("Close")
        }
    }

    @Test fun modelPicker() = modelPicker("")

    @Test @Config(qualifiers = "w360dp-h800dp-port-mdpi")
    fun modelPickerDoubleText() {
        scale = 2f
        modelPicker("-large")
    }

    @Test @Config(qualifiers = "w800dp-h320dp-land-mdpi")
    fun modelPickerLandscape() = modelPicker("-landscape")

    @Test fun newSessionModel() {
        show()
        shot("new-session-model") { nav.go(Page.Create) }
        compose.onNodeWithText("Default").performScrollTo().performClick()
        shot("new-session-model-picker")
    }

    private fun removalThemes(suffix: String = "") {
        val running = SampleData.chat.copy(hasOlder = false)
        nav.chat("1")
        show()
        for (design in listOf(OverseerTheme.Comic, OverseerTheme.Parchment)) {
            compose.runOnIdle {
                theme = design
                chat.state.value = running
            }
            icon("Session actions")
            shot("remove-actions$suffix")
            tap("Kill and Remove")
            shot("remove-running$suffix")
            tap("Keep session")
            compose.runOnIdle { chat.state.value = SampleData.chatSuspended.copy(hasOlder = false) }
            icon("Session actions")
            tap("Kill and Remove")
            shot("remove-suspended$suffix")
            tap("Keep session")
            shot("remove-ending$suffix") { chat.state.value = running.copy(pendingAction = SessionAction.Remove) }
        }
    }

    @Test fun removalThemesPortrait() = removalThemes()

    @Test @Config(qualifiers = "w360dp-h800dp-port-mdpi")
    fun removalThemesDoubleText() {
        scale = 2f
        removalThemes("-large")
    }

    @Test @Config(qualifiers = "w915dp-h412dp-land-mdpi")
    fun removalThemesLandscape() = removalThemes("-landscape")

    private fun attachmentThemes(suffix: String = "") {
        nav.chat("1")
        show()
        OverseerTheme.entries.forEach { design ->
            compose.runOnIdle {
                theme = design
                chat.state.value = ready
            }
            icon("Attach files")
            shot("attach-sheet$suffix")
            icon("Close")
            shot("uploads$suffix") { chat.state.value = ready.copy(attachments = SampleData.chatWithUploads.attachments) }
            shot("failed-uploads$suffix") { chat.state.value = ready.copy(attachments = SampleData.chatWithFailedUploads.attachments) }
        }
    }

    @Test fun attachmentThemesPortrait() = attachmentThemes()

    @Test @Config(qualifiers = "w360dp-h800dp-port-mdpi")
    fun attachmentThemesDoubleText() {
        scale = 2f
        attachmentThemes("-large")
    }

    @Test @Config(qualifiers = "w915dp-h412dp-land-mdpi")
    fun attachmentThemesLandscape() = attachmentThemes("-landscape")

    // About what the keyboard leaves of a phone held upright.
    private fun typing(suffix: String) {
        nav.chat("1")
        show()
        compose.runOnIdle { chat.state.value = ready }
        compose.onNode(hasSetTextAction()).performTextInput("The box keeps its full width while I type, so I can read more than two words of it.")
        shot("typing$suffix")
        shot("typing-with-files$suffix") { chat.state.value = ready.copy(attachments = SampleData.chatWithUploads.attachments) }
    }

    @Test @Config(qualifiers = "w360dp-h430dp-port-mdpi")
    fun typingAboveTheKeyboard() = typing("")

    @Test @Config(qualifiers = "w360dp-h430dp-port-mdpi")
    fun typingAboveTheKeyboardAtDoubleText() {
        scale = 2f
        typing("-large")
    }

    @Test fun attachmentStates() {
        nav.chat("1")
        show()
        shot("file") { chat.state.value = ready.copy(attachments = SampleData.chatWithFile.attachments) }
        shot("many-files") { chat.state.value = ready.copy(attachments = SampleData.chatWithManyFiles.attachments) }
    }

    private fun askShot(name: String, state: ChatState) {
        compose.runOnIdle {
            if (nav.page != Page.Chat) nav.chat("1")
            chat.state.value = state.copy(hasOlder = false)
        }
        settleAsk()
        shot(name)
    }

    private fun settleAsk() {
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(600)
        compose.waitForIdle()
    }

    private fun confirmationShot(name: String, showEnd: Boolean = false) {
        compose.onNodeWithText("Allow…").assertIsEnabled().performClick()
        val allow = compose.onNode(hasAnyAncestor(isDialog()) and hasText("Allow once"))
        settleAsk()
        allow.assertIsEnabled()
        shot(name)
        if (showEnd) {
            compose.onNodeWithText("Cancel").performScrollTo()
            allow.assertIsDisplayed()
            shot("$name-end")
            tap("Cancel")
        } else icon("Close")
        allow.assertDoesNotExist()
    }

    private fun oneQuestion(index: Int): ChatState {
        val ask = SampleData.questionAsk
        return SampleData.chatWithQuestion.copy(asks = listOf(AskCard(ask.copy(
            askId = "question-$index", questions = listOf(ask.questions[index]),
        ))))
    }

    private fun askThemes(suffix: String = "") {
        show()
        OverseerTheme.entries.forEach {
            compose.runOnIdle { theme = it }
            askShot("approval$suffix", SampleData.chatWithPermission)
            assertEquals(HelmetPose.Waiting, helmetPose)
            confirmationShot("confirm$suffix", showEnd = suffix.isNotEmpty())
            askShot("question$suffix", oneQuestion(0))
            compose.onNodeWithText("Answer").assertIsNotEnabled()
        }
    }

    @Test fun askThemesPortrait() = askThemes()

    @Test @Config(qualifiers = "w360dp-h800dp-port-mdpi")
    fun askThemesDoubleText() {
        scale = 2f
        askThemes("-large")
    }

    @Test @Config(qualifiers = "w915dp-h412dp-land-mdpi")
    fun askThemesLandscape() = askThemes("-landscape")

    @Test fun askStates() {
        show()
        shot("ask-home") {
            val rows = SampleData.sessions.map { it.copy(needsAnswer = it.sessionId == "1") }
            sessions.state.value = SampleData.sessionList.copy(groups = sessionGroupsOf(rows, emptySet()))
        }
        compose.onNodeWithText("Needs answer").assertIsDisplayed()
        assertEquals(HelmetPose.Waiting, helmetPose)
        val permission = SampleData.permissionAsk
        val question = SampleData.questionAsk
        fun waiting(ask: PhoneAsk) = SampleData.chatWithPermission.copy(asks = listOf(AskCard(ask)))
        fun closed(ask: PhoneAsk, outcome: AskOutcome, here: Boolean) = SampleData.chatWithAllowedAsk.copy(
            asks = listOf(AskCard(ask, AskStatus.Closed(outcome, isByThisPhone = here))),
        )
        val plan = permission.copy(
            toolName = "ExitPlanMode",
            fields = listOf(AskField("plan", "### Retry policy\n\n- Stop at **five** attempts.\n- Test the last attempt.")),
        )
        val longCommand = "npm test -- " + "src/refunds/".repeat(140) + "last.test.ts"
        askShot("ask-long", waiting(permission.copy(fields = listOf(AskField("command", longCommand)))))
        compose.onNodeWithText(longCommand, substring = true).assertExists()
        confirmationShot("ask-long-confirm", showEnd = true)
        askShot("ask-marked", SampleData.chatWithHostilePermission)
        confirmationShot("ask-marked-confirm")
        val states = mapOf(
            "cut" to SampleData.chatWithCutPermission,
            "plan" to waiting(plan),
            "unknown" to waiting(PhoneAsk.Unknown("new", "1", permission.askedAtMs, permission.folder)),
            "queue" to SampleData.chatWithPermission.copy(asks = listOf(AskCard(permission), AskCard(question))),
            "sending" to SampleData.chatSendingAnswer,
            "failed" to SampleData.chatWithFailedAnswer,
            "offline" to SampleData.chatWithPermission.copy(connectionFailure = HostFailure.Unreachable),
            "allowed" to SampleData.chatWithAllowedAsk,
            "denied" to closed(permission, AskOutcome.Denied, true),
            "answered" to closed(question, AskOutcome.Answered, true),
            "elsewhere" to SampleData.chatWithAskAnsweredOnPc,
            "allowed-elsewhere" to closed(permission, AskOutcome.Allowed, false),
            "denied-elsewhere" to closed(permission, AskOutcome.Denied, false),
            "answered-elsewhere" to closed(question, AskOutcome.Answered, false),
            "terminal" to SampleData.chatWithAskInTerminal,
            "expired" to SampleData.chatWithExpiredAsk,
            "unknown-outcome" to closed(permission, AskOutcome.Unknown, false),
            "questions" to SampleData.chatWithQuestion,
        )
        states.forEach { (name, state) -> askShot("ask-$name", state) }
        askShot("ask-multiple", oneQuestion(1))
        tap("Last attempt")
        tap("Declined refund")
        compose.onNodeWithText("Answer").assertIsEnabled()
        shot("ask-multiple-selected")
        askShot("ask-single", oneQuestion(0))
        tap("5 times")
        compose.onNodeWithText("Answer").assertIsEnabled()
        shot("ask-single-selected")
        compose.onNode(hasSetTextAction()).performTextInput("Keep five tries for timeouts only.")
        compose.onNodeWithText("Answer").assertIsEnabled()
        shot("ask-free")
        askShot("ask-agent", waiting(permission.copy(agentName = "Explore")))
        tap("Add a denial message")
        compose.onNode(hasSetTextAction()).performTextInput("Run the tests only.")
        shot("ask-deny-message")
    }

    private fun sessionScreens(suffix: String) {
        show()
        for (design in listOf(OverseerTheme.Comic, OverseerTheme.Parchment)) {
            shot("screen-home$suffix") {
                theme = design
                nav.go(Page.Home)
                val rows = SampleData.sessions.map { it.copy(needsScreen = it.sessionId == "4") }
                sessions.state.value = SampleData.sessionList.copy(groups = sessionGroupsOf(rows, emptySet()))
            }
            compose.onNodeWithText("Needs answer").assertExists()
            assertEquals(HelmetPose.Waiting, helmetPose)
            compose.runOnIdle {
                chat.state.value = SampleData.chatWithScreen
                nav.chat("8")
            }
            val states = mapOf(
                "showing" to SampleData.screen, "loading" to SampleData.screenLoading, "sending" to SampleData.screenSending,
                "changed" to SampleData.screenChanged, "unconfirmed" to SampleData.screenInputUnconfirmed,
                "refused" to SampleData.screenInputRefused, "unreachable" to SampleData.screenUnreachable,
                "host-old" to SampleData.screenHostTooOld,
            )
            states.forEach { (name, state) ->
                shot("screen-$name$suffix") { screen.state.value = state }
                if (state.content is ScreenContent.Showing) {
                    val keys = listOf(hasContentDescription("Up"), hasContentDescription("Down"), hasText("Enter"), hasText("Esc"),
                        hasContentDescription("Left"), hasContentDescription("Right"), hasText("Tab"), hasText("Space"))
                    keys.forEach { key ->
                        val node = compose.onNode(key).assertIsDisplayed().assertHeightIsAtLeast(48.dp)
                            .assertWidthIsAtLeast(48.dp).fetchSemanticsNode()
                        assertEquals(node.size.width.toFloat(), node.boundsInRoot.width, 1f)
                        assertEquals(node.size.height.toFloat(), node.boundsInRoot.height, 1f)
                    }
                }
            }
            shot("screen-blocked$suffix") {
                chat.state.value = SampleData.chatWithBlockedPrompt
                screen.state.value = SampleData.screen
            }
            assertEquals(HelmetPose.Waiting, helmetPose)
        }
    }

    @Test fun sessionScreensPortrait() = sessionScreens("")

    @Test @Config(qualifiers = "w360dp-h800dp-port-mdpi")
    fun sessionScreensDoubleText() {
        scale = 2f
        sessionScreens("-large")
    }

    @Test @Config(qualifiers = "w915dp-h412dp-land-mdpi")
    fun sessionScreensLandscape() = sessionScreens("-landscape")

    @Test fun notificationSettings() {
        nav.go(Page.Settings)
        show()
        val ready = notifications.state.value
        for (design in listOf(OverseerTheme.Comic, OverseerTheme.Parchment)) {
            shot("notifications-ready") { theme = design; notifications.state.value = ready }
            shot("notifications-blocked") { notifications.state.value = ready.copy(isAllowed = false) }
            shot("notifications-no-key") { notifications.state.value = ready.copy(setup = NoticeSetup.NoKeyOnPc) }
        }
    }

    @Test fun listStatesAndSettings() {
        show()
        val states = mapOf(
            "loading" to SampleData.sessionListLoading, "offline" to SampleData.sessionListUnreachable,
            "vpn" to SampleData.sessionListTailscaleOff, "revoked" to SampleData.sessionListRevoked,
            "host-old" to SampleData.sessionListHostTooOld, "app-old" to SampleData.sessionListAppTooOld,
            "empty" to SampleData.sessionListEmpty,
        )
        states.forEach { (name, state) -> shot(name) { sessions.state.value = state } }
        compose.runOnIdle { sessions.state.value = SampleData.sessionList }
        tap("Studio PC")
        shot("machines")
        icon("Close")
        icon("Search sessions")
        shot("search") { sessions.state.value = SampleData.sessionList.copy(query = "refund", matches = SampleData.sessionList.matches.take(1)) }
        back()
        icon("Settings")
        shot("settings")
        tap("Theme")
        shot("theme")
        icon("Close")
        tap("Paired machines")
        shot("paired")
        tap("Laptop")
        shot("rename")
        tap("Unpair")
        shot("unpair")
    }

    @Test fun pairingAndUpdates() {
        show()
        shot("pair") { nav.go(Page.Pair) }
        tap("Scan QR code")
        shot("scan")
        tap("Enter address manually")
        shot("manual")
        shot("pairing") { pairing.state.value = PairingState.Pairing }
        shot("codeExpired") { pairing.state.value = PairingState.Failed(PairingProblem.CodeExpired) }
        shot("update") { nav.go(Page.Settings); update.state.value = SampleData.update }
        shot("downloading") { update.state.value = SampleData.update.copy(install = InstallStep.Downloading(11_200_000, 18_000_000)) }
        shot("updateFailed") {
            update.state.value = SampleData.update.copy(install = InstallStep.Failed(InstallProblem.DownloadFailed(HostFailure.Unreachable)))
        }
    }

    @Test
    @Config(qualifiers = "w360dp-h800dp-port-mdpi")
    fun projectAndSignInScreens() {
        show()
        for (design in listOf(OverseerTheme.Comic, OverseerTheme.Parchment)) {
            for (size in listOf(1f, 2f)) {
                val suffix = if (size == 1f) "" else "-large"
                compose.runOnIdle {
                    theme = design
                    scale = size
                    create.state.value = SampleData.newSession
                    nav.go(Page.Create)
                }
                tap("C:\\Code\\payments-api")
                shot("projects$suffix")
                compose.onNodeWithContentDescription("Search folders").performTextInput("games")
                shot("projects-search$suffix")
                tap("New folder")
                shot("new-folder$suffix") { create.state.value = SampleData.newFolder }
                shot("signin-settings$suffix") { nav.go(Page.Settings) }
                shot("signin-chat$suffix") {
                    chat.state.value = SampleData.chatNeedsSignIn
                    nav.chat("1")
                }
                tap("Sign in to Claude")
                shot("signin-link$suffix") { signIn.state.value = SignInState.GettingLink }
                shot("signin-code$suffix") { signIn.state.value = SampleData.signInLink }
                compose.onNodeWithText("Sign in").performScrollTo()
                shot("signin-incomplete$suffix") { signIn.state.value = SampleData.incompleteCode }
                shot("signin-checking$suffix") { signIn.state.value = SignInState.Checking }
                shot("signin-failed$suffix") { signIn.state.value = SampleData.signInFailed }
                shot("signin-done$suffix") { signIn.state.value = SignInState.Done }
            }
        }
    }

    @Test fun sessionsAndTerminal() {
        show()
        compose.onNodeWithTag("create-session").performClick()
        shot("create")
        tap("C:\\Code\\payments-api")
        shot("folders")
        icon("Back")
        tap("Claude")
        shot("ai")
        icon("Close")
        tap("Quick commands")
        shot("quick")
        tap("Triage")
        shot("parameters")
        icon("Close")
        icon("Close")
        compose.runOnIdle { nav.chat("1") }
        compose.onNodeWithText("Run the refund tests", substring = true).performClick()
        shot("tools")
        compose.onNodeWithText("Run the refund tests", substring = true).performClick()
        icon("Quick commands")
        shot("chat-commands")
        icon("Close")
        icon("Session actions")
        shot("menu")
        tap("Open terminal")
        shot("terminal")
        back()
        val states = mapOf(
            "stream" to SampleData.chat, "outside" to SampleData.chatReadOnly, "paused" to SampleData.chatSuspended,
            "failed" to SampleData.chatWithFailedPrompt, "blocked" to SampleData.chatWithBlockedPrompt,
            "sending" to SampleData.chatWithSendingPrompt,
            "sent" to ready.copy(outgoing = SampleData.chatWithSendingPrompt.outgoing.map { it.copy(status = SendStatus.Sent) }),
            "chat-offline" to SampleData.chatOffline, "chat-loading" to SampleData.chatLoading,
            "chat-empty" to SampleData.chatEmpty, "gone" to SampleData.chatGone,
        )
        states.forEach { (name, state) ->
            compose.runOnIdle { chat.state.value = state }
            if (state.outgoing.isNotEmpty()) {
                compose.onNodeWithTag("history").performScrollToIndex(state.items.size)
            }
            shot(name)
        }
    }

    @Test fun takeOver() {
        show()
        compose.runOnIdle { nav.chat("1") }
        val footers = mapOf(
            "takeover-waiting" to SampleData.chatTakeOverWaiting, "takeover-running" to SampleData.chatTakeOverRunning,
            "takeover-refused" to SampleData.chatTakeOverRefused, "takeover-suspended" to SampleData.chatTakeOverResumeFailed,
        )
        footers.forEach { (name, state) -> shot(name) { chat.state.value = state } }
        shot("takeover-footer") { chat.state.value = SampleData.chatReadOnly }
        tap("Take over")
        val sheets = mapOf(
            "takeover-idle" to SampleData.chatReadOnly, "takeover-busy" to SampleData.chatReadOnlyBusy,
            "takeover-background" to SampleData.chatReadOnlyBackground, "takeover-unknown" to SampleData.chatReadOnlyUnknown,
            "takeover-unprovable" to SampleData.chatReadOnlyUnprovable,
        )
        sheets.forEach { (name, state) ->
            shot(name) { chat.state.value = state }
            val canChoose = name != "takeover-unprovable"
            compose.onAllNodesWithText("Now").assertCountEquals(if (canChoose) 1 else 0)
        }
        compose.runOnIdle { chat.state.value = SampleData.chatReadOnlyBusy }
        tap("When it finishes")
        compose.onNodeWithText("Waiting to take over").assertIsDisplayed()
        tap("Cancel")
        tap("Take over")
        tap("Now")
        compose.onNodeWithText("Taking over…").assertIsDisplayed()
        compose.onNodeWithText("Cancel").assertDoesNotExist()
    }

    private fun openChip(file: FileReference) {
        compose.onNodeWithTag("history").performScrollToNode(hasText(file.name))
        compose.onNode(hasText(file.name) and hasClickAction()).performClick()
    }

    private fun fileScreens(suffix: String) {
        chat.state.value = SampleData.chatWithFiles
        show()
        for (design in listOf(OverseerTheme.Comic, OverseerTheme.Parchment)) {
            compose.runOnIdle {
                theme = design
                nav.chat("1")
            }
            compose.onNodeWithTag("history").performScrollToNode(hasText(SampleData.fileImage.name))
            shot("chat-files$suffix")
            openChip(SampleData.fileImage)
            compose.waitUntil(5_000) { compose.onAllNodesWithTag("file-image").fetchSemanticsNodes().isNotEmpty() }
            shot("file-image$suffix")
            back()
            for ((file, name) in listOf(SampleData.fileMarkdown to "markdown", SampleData.fileLog to "text", SampleData.fileOther to "other")) {
                openChip(file)
                shot("file-$name$suffix")
                back()
            }
            shot("file-html$suffix") {
                nav.go(Page.File)
                files.viewer.value = SampleData.viewerHtml
            }
            tap("Code")
            shot("file-html-code$suffix")
            back()
            shot("file-failed$suffix") {
                nav.go(Page.File)
                files.viewer.value = SampleData.viewerUnreachable
            }
            back()
            icon("Files")
            shot("files$suffix")
            tap("src")
            shot("files-folder$suffix")
            back()
            compose.onNode(hasSetTextAction()).performTextInput("re")
            shot("files-filter$suffix")
            compose.runOnIdle { files.filter("") }
            shot("files-cut$suffix") { files.folder.value = SampleData.filesFolderCut }
            compose.onNodeWithTag("files").performScrollToNode(hasText("over 2,000", substring = true))
            shot("files-cut-end$suffix")
            shot("files-failed$suffix") { files.folder.value = SampleData.filesFolderUnreachable }
            compose.runOnIdle { files.folder.value = SampleData.filesFolder }
            back()
            assertEquals(Page.Chat, nav.page)
        }
    }

    @Test fun fileScreensPortrait() = fileScreens("")

    @Test @Config(qualifiers = "w360dp-h800dp-port-mdpi")
    fun fileScreensDoubleText() {
        scale = 2f
        fileScreens("-large")
    }

    @Test @Config(qualifiers = "w915dp-h412dp-land-mdpi")
    fun fileScreensLandscape() = fileScreens("-landscape")

    @Test fun aFileOpenedFromTheBrowserGoesBackToIt() {
        chat.state.value = SampleData.chatWithFiles
        show()
        compose.runOnIdle { nav.chat("1") }
        icon("Files")
        tap("src")
        tap("refundRetry.ts")
        compose.onNodeWithText("Loading file…").assertIsDisplayed()
        assertEquals(Page.File, nav.page)
        back()
        assertEquals(Page.Files, nav.page)
        compose.onNodeWithText("refundRetry.test.ts").assertIsDisplayed()
        back()
        compose.onNodeWithText("README.md").assertIsDisplayed()
        back()
        assertEquals(Page.Chat, nav.page)
    }

    @Test fun backClosesTerminalThenChatAndKeepsDraft() {
        show()
        tap(ready.session!!.title)
        compose.onNode(hasSetTextAction()).performTextInput("Draft")
        icon("Session actions")
        tap("Open terminal")
        back()
        compose.onNodeWithText("Draft").assertIsDisplayed()
        back()
        compose.onNodeWithTag("create-session").assertIsDisplayed()
        tap(ready.session!!.title)
        compose.onNodeWithText("Draft").assertIsDisplayed()
        assertEquals("", nav.draft("another-pc"))
    }

    @Test fun draftAndScreenSurviveRecreation() {
        val restoration = StateRestorationTester(compose)
        nav.chat("1")
        restoration.setContent {
            PhoneTheme(OverseerTheme.Comic) {
                Phone(models, nav, {}, OwnerCheck { true }, layer = { _, _ -> })
            }
        }
        compose.onNode(hasSetTextAction()).performTextInput("Unsent")
        restoration.emulateSavedInstanceStateRestore()
        compose.onNodeWithText("Unsent").assertIsDisplayed()
        compose.onNodeWithTag("history").assertIsDisplayed()
    }

    @Test fun navigationScopesOneChatAndReleasesItOnBack() {
        class Subscription : androidx.lifecycle.ViewModel() {
            var closed = false
            override fun onCleared() { closed = true }
        }
        compose.runOnUiThread {
            nav.go(Page.Search)
            nav.chat("a")
            val first = requireNotNull(nav.model("a") { Subscription() })
            nav.go(Page.Terminal)
            nav.back()
            assertEquals(first, nav.model("a") { Subscription() })
            assertEquals(false, first.closed)
            nav.go(Page.Files)
            nav.go(Page.File)
            nav.back()
            assertEquals(Page.Files, nav.page)
            nav.back()
            nav.go(Page.File)
            nav.back()
            assertEquals(Page.Chat, nav.page)
            assertEquals(first, nav.model("a") { Subscription() })
            assertEquals(false, first.closed)
            nav.back()
            assertEquals(Page.Search, nav.page)
            assertEquals(true, first.closed)
            assertEquals(null, nav.model<Subscription>("lost") { null })
        }
    }

    @Test fun lockedAndAskingHideAllContentAndOffers() {
        show()
        tap(ready.session!!.title)
        icon("Session actions")
        shot("lock") {
            update.state.value = SampleData.update
            lock.state.value = AppLockState(true, LockGate.Locked, true)
        }
        for (gate in listOf(LockGate.Locked, LockGate.Asking)) {
            compose.runOnIdle { lock.state.value = AppLockState(true, gate, true) }
            compose.onNodeWithText("Unlock").assertIsDisplayed()
            compose.onNodeWithTag("history").assertDoesNotExist()
            compose.onNodeWithText("Open terminal").assertDoesNotExist()
            compose.onNodeWithText("Install").assertDoesNotExist()
            compose.onNodeWithText("Studio PC").assertDoesNotExist()
        }
    }
}
