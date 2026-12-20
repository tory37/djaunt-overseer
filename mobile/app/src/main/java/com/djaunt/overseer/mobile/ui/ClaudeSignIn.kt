package com.djaunt.overseer.mobile.ui

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.view.inputmethod.EditorInfo
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.InterceptPlatformTextInput
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.PlatformTextInputMethodRequest
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.djaunt.overseer.mobile.screens.ClaudeSignInScreenModel
import com.djaunt.overseer.mobile.screens.SignInState
import kotlinx.coroutines.launch

@Composable
internal fun ClaudeSignIn(model: ClaudeSignInScreenModel, pc: String, fromChat: Boolean, back: () -> Unit) {
    val state by model.state.collectAsStateWithLifecycle()
    Column(Modifier.fillMaxSize().imePadding()) {
        Header("Sign in to Claude", back, showHead = !largeText)
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Glyph("monitor", palette.muted)
                Text(pc, color = palette.muted, style = type.control)
            }
            val status = Modifier.semantics { liveRegion = LiveRegionMode.Polite }
            when (val step = state) {
                SignInState.GettingLink -> Text("The PC is getting a sign-in link…", status)
                is SignInState.NeedsCode -> CodeSteps(step, model::submit)
                SignInState.Checking -> Text("The PC is checking the code…", status)
                SignInState.Done -> {
                    Text("The PC is signed in to Claude.", status, color = palette.good, style = type.row)
                    if (fromChat) Text("Send your last prompt again.")
                }
                is SignInState.Failed -> Text(step.failure.messageForUser(), status, color = palette.warn)
            }
        }
        when (state) {
            SignInState.Done -> Dock {
                Action(if (fromChat) "Back to chat" else "Back to settings", Modifier.weight(1f), true, onClick = back)
            }
            is SignInState.Failed -> Dock {
                Action("Get a new link", Modifier.weight(1f), true, icon = "retry", onClick = model::start)
            }
            else -> Unit
        }
    }
}

@OptIn(ExperimentalComposeUiApi::class)
@Composable
private fun CodeSteps(step: SignInState.NeedsCode, submit: (String) -> Unit) {
    val context = LocalContext.current
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    var code by remember(step.url) { mutableStateOf("") }
    var browserError by remember(step.url) { mutableStateOf<String?>(null) }
    var emptyClipboard by remember { mutableStateOf(false) }

    Text("1. Choose an account", Modifier.semantics { heading() }, style = type.row)
    Text("This signs in the whole PC with the Claude account you choose in the browser.")
    Action("Open browser", Modifier.fillMaxWidth(), primary = code.isBlank()) {
        browserError = openBrowser(context, step.url)
    }
    browserError?.let { Text(it, color = palette.warn) }
    RuleLine()
    Text("2. Enter the code", Modifier.semantics { heading() }, style = type.row)
    Text("Copy the full code, including #.")
    InterceptPlatformTextInput(interceptor = { request, next ->
        next.startInputMethod(PlatformTextInputMethodRequest { info ->
            request.createInputConnection(info).also {
                info.imeOptions = info.imeOptions or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
            }
        })
    }) {
        Field(code, { code = it; emptyClipboard = false }, "Sign-in code", secret = true)
    }
    step.problem?.let { Text(it.messageForUser(), color = palette.warn) }
    if (emptyClipboard) Text("Copy the code in the browser first.", color = palette.warn)
    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Action("Paste", Modifier.weight(1f)) {
            scope.launch {
                val text = clipboard.getClipEntry()?.clipData?.getItemAt(0)?.text?.toString()
                emptyClipboard = text.isNullOrBlank()
                if (!text.isNullOrBlank()) code = text.trim()
            }
        }
        Action("Sign in", Modifier.weight(1f), primary = true, enabled = code.isNotBlank()) {
            val entered = code
            code = ""
            if (entered.isNotBlank()) submit(entered)
        }
    }
}

private val signInHosts = setOf("claude.ai", "claude.com", "platform.claude.com", "console.anthropic.com")

private fun openBrowser(context: Context, url: String): String? {
    val uri = Uri.parse(url)
    if (uri.scheme != "https" || uri.host !in signInHosts) return "This isn’t a Claude sign-in link, so it wasn’t opened."
    return try {
        context.startActivity(Intent(Intent.ACTION_VIEW, uri))
        null
    } catch (_: ActivityNotFoundException) {
        "No browser is available on this phone."
    } catch (_: SecurityException) {
        "This phone blocked the browser."
    }
}
