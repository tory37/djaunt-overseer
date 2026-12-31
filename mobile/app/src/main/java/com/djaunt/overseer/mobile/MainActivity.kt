package com.djaunt.overseer.mobile

import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.core.view.WindowCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.djaunt.overseer.mobile.lock.BiometricOwnerCheck
import com.djaunt.overseer.mobile.lock.LockGate
import com.djaunt.overseer.mobile.notices.tappedNoticeOf
import com.djaunt.overseer.mobile.theme.OverseerTheme
import com.djaunt.overseer.mobile.ui.*
import com.djaunt.overseer.mobile.screens.*

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        // Another app could otherwise cover what an Allow button approves.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            window.setHideOverlayWindows(true)
        }
        val app = (application as OverseerMobileApp).container
        if (savedInstanceState == null) {
            openTappedNotice(intent)
        }
        setContent {
            val nav = viewModel { PhoneNavigation() }
            val theme by app.theme.current.collectAsStateWithLifecycle()
            val lock by app.appLock.state.collectAsStateWithLifecycle()
            SideEffect {
                val secure = WindowManager.LayoutParams.FLAG_SECURE
                if (lock.isEnabled) window.addFlags(secure) else window.clearFlags(secure)
                WindowCompat.getInsetsController(window, window.decorView).apply {
                    isAppearanceLightStatusBars = theme == OverseerTheme.Parchment
                    isAppearanceLightNavigationBars = isAppearanceLightStatusBars
                }
            }
            val tapped by app.tappedSession.collectAsStateWithLifecycle()
            LaunchedEffect(tapped) {
                tapped?.let {
                    nav.openTapped(it)
                    app.onTappedSessionShown()
                }
            }
            LaunchedEffect(nav.page, nav.session, lock.gate) {
                if (nav.page == Page.Chat && lock.gate == LockGate.Open) {
                    // Also when the app comes back to a chat that had news meanwhile.
                    repeatOnLifecycle(Lifecycle.State.RESUMED) { app.onSessionSeen(nav.session) }
                }
            }
            val models = Models(
                viewModel<PcListViewModel> { app.pcList() },
                viewModel<SessionListViewModel> { app.sessionList() },
                viewModel<GroupsViewModel> { app.groups() },
                viewModel<PairingViewModel> { app.pairing() },
                app.appLock, app.updater, app.notifications,
                chat = { id -> nav.model("chat-${app.selectedPcId}-$id") { app.chat(id) } },
                terminal = { id -> nav.model("terminal-${app.selectedPcId}-$id") { app.terminal(id) } },
                create = { nav.model("create") { app.newSession() } },
                usage = { nav.usageOwner.model("usage") { app.usage() } },
                signIn = { nav.model("sign-in-${app.selectedPcId}") { app.claudeSignIn() } },
                files = { id -> nav.model("files-${app.selectedPcId}-$id") { app.sessionFiles(id) } },
                screen = { id -> nav.model("screen-${app.selectedPcId}-$id") { app.sessionScreen(id) } },
            )
            PhoneTheme(theme) {
                Box(Modifier.background(palette.surface).safeDrawingPadding()) {
                    Phone(models, nav, app.theme::choose, BiometricOwnerCheck(this@MainActivity, "Unlock Overseer"))
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        openTappedNotice(intent)
    }

    private fun openTappedNotice(intent: Intent) {
        tappedNoticeOf(intent)?.let((application as OverseerMobileApp).container::openNotice)
    }
}
