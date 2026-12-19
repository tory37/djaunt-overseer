package com.djaunt.overseer.mobile.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.djaunt.overseer.mobile.api.BackgroundWork
import com.djaunt.overseer.mobile.api.TakeOverActivity
import com.djaunt.overseer.mobile.api.TakeOverCheck
import com.djaunt.overseer.mobile.api.TakeOverStage
import com.djaunt.overseer.mobile.api.TakeOverTime
import com.djaunt.overseer.mobile.screens.ChatScreenModel
import com.djaunt.overseer.mobile.screens.ChatState
import com.djaunt.overseer.mobile.screens.SessionRow
import com.djaunt.overseer.mobile.screens.TakeOverAdvice
import java.text.DateFormat
import java.util.Date

@Composable
internal fun TakeOverFooter(model: ChatScreenModel, state: ChatState, session: SessionRow) {
    var isAsking by rememberSaveable { mutableStateOf(false) }
    val takeOver = session.takeOver
    val isFree = state.pendingAction == null
    Column(Modifier.fillMaxWidth().padding(16.dp, 12.dp), Arrangement.spacedBy(8.dp)) {
        when (takeOver?.stage) {
            TakeOverStage.Waiting -> {
                Text("Waiting to take over", style = type.row)
                Text(waitHint(takeOver.endsAtMs), style = type.control, color = palette.muted)
                Action("Cancel", Modifier.fillMaxWidth(), enabled = isFree, icon = "x", onClick = model::cancelTakeOver)
            }
            TakeOverStage.Running -> {
                Text("Taking over…", style = type.row)
                Text("The session ends on the PC and goes on here.", style = type.control, color = palette.muted)
            }
            else -> {
                Text("Read only. This session runs outside the host.", style = type.control, color = palette.muted)
                Action("Take over", Modifier.fillMaxWidth(), primary = true, enabled = isFree) { isAsking = true }
            }
        }
    }
    if (isAsking) {
        TakeOverSheet(model, state.takeOverAdvice, session) { isAsking = false }
    }
}

/** How the last take over failed. It stays until the session runs in the host. */
@Composable
internal fun TakeOverProblem(session: SessionRow) {
    val takeOver = session.takeOver
    if (!session.isHosted && takeOver?.stage == TakeOverStage.Failed) {
        Column(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 12.dp)) {
            Text("Couldn't take over", style = type.row, color = palette.warn)
            Text(takeOver.message ?: "Try again, or use the PC.", style = type.control)
        }
    }
}

@Composable
private fun TakeOverSheet(model: ChatScreenModel, advice: TakeOverAdvice, session: SessionRow, close: () -> Unit) {
    LaunchedEffect(session.state) { model.checkTakeOver() }
    Sheet("Take over", close) {
        Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp)) {
            when (advice) {
                TakeOverAdvice.Checking -> Text("Checking the session on the PC…", color = palette.muted)
                is TakeOverAdvice.Failed -> {
                    Text(advice.failure.messageForUser(), color = palette.warn)
                    Action("Retry", Modifier.fillMaxWidth(), icon = "retry", onClick = model::checkTakeOver)
                }
                is TakeOverAdvice.Checked -> if (advice.check.canTakeOver) {
                    TakeOverChoice(advice.check) { time ->
                        close()
                        model.takeOver(time)
                    }
                } else {
                    Text("This session stays read only", style = type.row, color = palette.warn)
                    Text(advice.check.reason.orEmpty())
                }
            }
        }
    }
}

@Composable
private fun TakeOverChoice(check: TakeOverCheck, choose: (TakeOverTime) -> Unit) {
    val isSafeNow = check.activity == TakeOverActivity.Idle
    Text(headlineOf(check.activity), style = type.row, color = if (isSafeNow) palette.text else palette.warn)
    Text(riskOf(check))
    Text(
        "The program on the PC ends, and the same chat goes on in the host. Text typed on the PC but not sent is lost.",
        style = type.control, color = palette.muted,
    )
    Action("When it finishes", Modifier.fillMaxWidth(), primary = !isSafeNow) { choose(TakeOverTime.WhenIdle) }
    Action("Now", Modifier.fillMaxWidth(), primary = isSafeNow) { choose(TakeOverTime.Now) }
}

private fun headlineOf(activity: TakeOverActivity) = when (activity) {
    TakeOverActivity.Idle -> "Idle. Safe to take over now."
    TakeOverActivity.Busy -> "Working now"
    TakeOverActivity.Background -> "Background work is running"
    TakeOverActivity.Unknown -> "Can't tell if it's safe"
}

private fun riskOf(check: TakeOverCheck): String {
    val work = check.backgroundWork?.let(::workText).orEmpty()
    return when (check.activity) {
        TakeOverActivity.Idle -> "Nothing is running that would be lost."
        TakeOverActivity.Busy -> "Taking over now stops the current turn" + (if (work.isEmpty()) "." else " and ends $work.") + " Waiting loses nothing."
        TakeOverActivity.Background -> "Taking over now ends ${work.ifEmpty { "it" }}. Waiting loses nothing."
        TakeOverActivity.Unknown ->
            "The PC can't see whether work runs in the background. Taking over now would end it. Waiting goes on until the PC can tell, or the wait runs out."
    }
}

private fun workText(work: BackgroundWork) = listOf(
    work.subagents to "subagent",
    work.shells to "background shell",
    work.monitors to "monitor",
    work.wakeups to "scheduled wakeup",
).filter { (count) -> count > 0 }.joinToString { (count, name) -> if (count == 1) "1 $name" else "$count ${name}s" }

private fun waitHint(endsAtMs: Long?): String {
    val limit = endsAtMs?.let { " Gives up at ${DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(it))}." }.orEmpty()
    return "Takes over when the session finishes.$limit You can close the app."
}
