package com.djaunt.overseer.mobile.ui

import android.Manifest
import android.content.Intent
import android.os.Build
import android.provider.Settings
import android.text.format.Formatter
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.*
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.djaunt.overseer.mobile.connection.ConnectionStatus
import com.djaunt.overseer.mobile.lock.*
import com.djaunt.overseer.mobile.notices.*
import com.djaunt.overseer.mobile.screens.*
import com.djaunt.overseer.mobile.theme.OverseerTheme
import com.djaunt.overseer.mobile.update.*
import com.djaunt.overseer.mobile.update.CheckResult

@Composable
fun Option(
    label: String, icon: String? = null, note: String? = null, checked: Boolean? = null,
    swatch: OverseerTheme? = null, toggle: Boolean = false, announceNote: Boolean = false,
    noteIsError: Boolean = false, isEnabled: Boolean = true, onClick: () -> Unit,
) {
    val state = Modifier.semantics {
        if (checked != null) {
            if (toggle) toggleableState = androidx.compose.ui.state.ToggleableState(checked)
            else selected = checked
        }
        if (announceNote) liveRegion = LiveRegionMode.Polite
        if (noteIsError && note != null) error(note)
    }
    Row(Modifier.fillMaxWidth().heightIn(min = 60.dp).then(state)
        .clickable(isEnabled, role = if (toggle) Role.Switch else Role.Button, onClick = onClick).padding(vertical = 8.dp),
        Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        if (icon != null) Glyph(icon, size = 22)
        if (swatch != null) Row(Modifier.size(40.dp, 18.dp).clip(corner).border(1.dp, palette.muted, corner)) {
            for (color in listOf(swatch.colors.bg, swatch.colors.raised, swatch.colors.text, swatch.colors.accent)) {
                Spacer(Modifier.weight(1f).fillMaxHeight().background(color))
            }
        }
        Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) {
            Text(label, style = type.control, fontWeight = FontWeight.Bold)
            if (note != null) Text(note, style = type.label, color = if (noteIsError) palette.warn else palette.muted)
        }
        when {
            toggle -> {
                val on = checked == true
                Text(if (on) "On" else "Off", style = type.label, color = palette.muted)
                Box(Modifier.size(44.dp, 24.dp).background(if (on) palette.accent else palette.line, RoundedCornerShape(50)).padding(4.dp),
                    contentAlignment = if (on) Alignment.CenterEnd else Alignment.CenterStart) {
                    Spacer(Modifier.size(16.dp).background(if (on) palette.onAccent else palette.text, RoundedCornerShape(50)))
                }
            }
            checked == true -> Glyph("check")
            checked == null -> Glyph("right")
        }
    }
    RuleLine()
}

@Composable
fun PcSheet(model: PcListScreenModel, manage: Boolean, close: () -> Unit, pair: () -> Unit, forget: (String) -> Unit) {
    val list by model.state.collectAsStateWithLifecycle()
    var editing by rememberSaveable { mutableStateOf<String?>(null) }
    var confirm by rememberSaveable { mutableStateOf(false) }
    val pc = list.pcs.find { it.id == editing }
    val back = { if (confirm) confirm = false else if (pc != null) editing = null else close() }
    Sheet(if (pc == null) "Paired machines" else pc.name, back) {
        if (pc == null) {
            list.pcs.forEach { row ->
                val note = when {
                    row.needsPairing -> "Pair again"
                    manage -> row.address
                    !row.isSelected -> "Available"
                    row.connection == ConnectionStatus.Online -> "Connected"
                    row.connection is ConnectionStatus.Offline -> "Offline"
                    else -> "Connecting…"
                }
                Option(row.name, "monitor", note, if (manage) null else row.isSelected) {
                    when {
                        manage -> editing = row.id
                        row.needsPairing -> pair()
                        else -> { model.select(row.id); close() }
                    }
                }
            }
            Option("Pair another PC", "plus", onClick = pair)
        } else if (confirm) {
            Text("Forget this PC on your phone? Remove the phone in Overseer on the PC to revoke access.")
            Action("Unpair", Modifier.fillMaxWidth().padding(top = 16.dp), true) {
                model.unpair(pc.id)
                forget(pc.id)
                close()
            }
        } else {
            var name by rememberSaveable(pc.id) { mutableStateOf(pc.name) }
            Text("PC name", style = type.control)
            Field(name, { name = it }, pc.computerName, Modifier.padding(vertical = 12.dp))
            Action("Save name", Modifier.fillMaxWidth(), true) { model.rename(pc.id, name); editing = null }
            if (pc.needsPairing) Option("Pair again", "qr", onClick = pair)
            Option("Unpair", "x") { confirm = true }
        }
    }
}

@Composable
private fun Section(label: String, content: @Composable () -> Unit) {
    Column {
        Text(label.uppercase(), color = palette.muted, style = type.label, letterSpacing = 0.08.em, fontWeight = FontWeight.Bold)
        content()
    }
}

@Composable
fun Preferences(
    lock: AppLockScreenModel, updates: UpdateScreenModel, notifications: NotificationsScreenModel,
    pc: String, choose: (OverseerTheme) -> Unit, manage: () -> Unit, usage: () -> Unit, signIn: () -> Unit, back: () -> Unit,
) {
    val privacy by lock.state.collectAsStateWithLifecycle()
    val update by updates.state.collectAsStateWithLifecycle()
    var themes by rememberSaveable { mutableStateOf(false) }
    DisposableEffect(notifications) { onDispose(notifications::dismissTest) }
    Column {
        Header("Settings", back)
        Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp), Arrangement.spacedBy(16.dp)) {
            Section("Appearance") { Option("Theme", "palette", LocalDesign.current.name) { themes = true } }
            Section("Connection") {
                Option("Paired machines", "monitor", pc, onClick = manage)
                Option("Usage", "chart", onClick = usage)
                Option("Sign in to Claude", "lock", pc, onClick = signIn)
            }
            NotificationSettings(notifications, pc)
            Section("Privacy") {
                Option("App lock", "lock", checked = privacy.isEnabled, toggle = true) { lock.setEnabled(!privacy.isEnabled) }
                if (!privacy.canAsk) Text("Set a screen lock on your phone first.", color = palette.warn)
            }
            Section("Overseer Mobile · " + update.installedVersionName) {
                Option(if (update.isChecking) "Checking…" else "Check for updates", "download",
                    update.available?.let { "Version " + it.versionName }, onClick = updates::checkNow)
            }
        }
    }
    if (themes) Sheet("Theme", { themes = false }) {
        OverseerTheme.entries.forEach {
            Option(it.name, checked = LocalDesign.current == it, swatch = it) { choose(it); themes = false }
        }
    }
}

@Composable
private fun NotificationSettings(model: NotificationsScreenModel, pc: String) {
    val state by model.state.collectAsStateWithLifecycle()
    if (!state.isAvailable) return
    val context = LocalContext.current
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        model.checkAllowed()
    }
    Section("Notifications") {
        Option("Notifications", "ready", "When a session needs you or finishes", state.isEnabled, toggle = true) {
            val enable = !state.isEnabled
            model.setEnabled(enable)
            if (enable && !state.isAllowed && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                permission.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
        if (!state.isEnabled) return@Section
        if (!state.isAllowed) {
            Text("Android blocks notifications from Overseer.", color = palette.warn)
            Option("Open Android settings", "settings") {
                context.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName))
            }
            return@Section
        }
        when (val setup = state.setup) {
            NoticeSetup.NoKeyOnPc -> Text("$pc has no Firebase key, so it can't send notifications.", color = palette.warn)
            NoticeSetup.GoogleUnreachable -> Text(
                "Google did not answer. Check your connection, then turn notifications off and on.", color = palette.warn)
            is NoticeSetup.Failed -> Text(setup.failure.messageForUser(), color = palette.warn)
            NoticeSetup.Working -> Text("Setting up…", color = palette.muted)
            NoticeSetup.Ready -> TestNotification(state.test, model::sendTest)
            NoticeSetup.None -> Unit
        }
    }
}

@Composable
private fun TestNotification(test: NoticeTest, send: () -> Unit) {
    val note = when (test) {
        NoticeTest.NotSent -> null
        NoticeTest.Sending -> "Sending…"
        NoticeTest.Sent -> "Sent. It should arrive in a few seconds."
        is NoticeTest.Failed -> test.failure.messageForUser()
    }
    Option("Send a test", "send", note, announceNote = true, noteIsError = test is NoticeTest.Failed, onClick = send)
}

fun CheckResult.label() = when (this) {
    CheckResult.UpToDate -> "Overseer is up to date."
    CheckResult.NoPc -> "Pair a PC to check for updates."
    CheckResult.NothingPublished -> "No update published on this PC."
    is CheckResult.Failed -> failure.messageForUser()
}

private fun InstallProblem.label() = when (this) {
    is InstallProblem.DownloadFailed -> failure.messageForUser()
    is InstallProblem.Refused -> "The update did not pass verification."
    is InstallProblem.RefusedByAndroid -> detail ?: "Android refused the installation."
    InstallProblem.NoSpace -> "Free up space on your phone and retry."
}

@Composable
fun UpdateOffer(model: UpdateScreenModel, back: () -> Unit) {
    val state by model.state.collectAsStateWithLifecycle()
    val available = state.available ?: return
    val step = state.install
    val context = LocalContext.current
    fun size(bytes: Long) = Formatter.formatShortFileSize(context, bytes)
    val permission = { context.startActivity(installPermissionSettings(context)) }
    var asked by rememberSaveable(step == InstallStep.NeedsPermission) { mutableStateOf(false) }
    if (step == InstallStep.NeedsPermission && !asked) LaunchedEffect(Unit) {
        asked = true
        permission()
    }
    Column {
        Header("App update", back, showHead = false)
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
            Illustration()
            Column(Modifier.padding(16.dp), Arrangement.spacedBy(16.dp)) {
                Text("VERSION ${available.versionName} · ${size(available.sizeBytes)}", color = palette.accent, style = type.control)
                val heading = when (step) {
                    is InstallStep.Downloading -> "Downloading update…"
                    is InstallStep.Failed -> "Update failed"
                    InstallStep.Installing -> "Installing…"
                    InstallStep.NeedsPermission -> "Allow installs from Overseer in Android settings."
                    InstallStep.NotStarted -> "New version! Install it now?"
                }
                Text(heading, style = type.row, fontSize = 22.sp, lineHeight = 28.sp)
                if (step is InstallStep.Downloading) {
                    val fraction = (step.receivedBytes.toFloat() / step.totalBytes.coerceAtLeast(1)).coerceIn(0f, 1f)
                    Box(Modifier.fillMaxWidth().height(6.dp).background(palette.line).progressSemantics(fraction)) {
                        Spacer(Modifier.fillMaxHeight().fillMaxWidth(fraction).background(palette.accent))
                    }
                    Text("${(fraction * 100).toInt()}% · ${size(step.receivedBytes)} of ${size(step.totalBytes)}")
                }
                if (step == InstallStep.Installing) Text("Waiting for Android")
                if (step is InstallStep.Failed) Text(step.problem.label(), color = palette.bad)
                if (available.notes.isNotEmpty()) Text("What’s new", style = type.row)
                available.notes.forEach { Text("• " + it.text) }
            }
        }
        Dock {
            when (step) {
                is InstallStep.Downloading -> Action("Cancel download", Modifier.weight(1f), onClick = model::cancelDownload)
                else -> {
                    Action("Not now", Modifier.weight(1f), onClick = back)
                    val label = when (step) {
                        is InstallStep.Failed, InstallStep.Installing -> "Retry"
                        InstallStep.NeedsPermission -> "Settings"
                        else -> "Install"
                    }
                    Action(label, Modifier.weight(1f), true, icon = "download") {
                        if (step == InstallStep.NeedsPermission) permission() else model.install()
                    }
                }
            }
        }
    }
}
