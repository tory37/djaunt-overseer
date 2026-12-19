package com.djaunt.overseer.mobile

import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.core.view.WindowCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.djaunt.overseer.mobile.lock.BiometricOwnerCheck
import com.djaunt.overseer.mobile.theme.OverseerTheme
import com.djaunt.overseer.mobile.ui.*
import com.djaunt.overseer.mobile.screens.*

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val app = (application as OverseerMobileApp).container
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
            val models = Models(
                viewModel<PcListViewModel> { app.pcList() },
                viewModel<SessionListViewModel> { app.sessionList() },
                viewModel<PairingViewModel> { app.pairing() },
                app.appLock, app.updater,
                chat = { id -> nav.model("chat-$id") { app.chat(id) } },
                terminal = { id -> nav.model("terminal-$id") { app.terminal(id) } },
                create = { nav.model("create") { app.newSession() } },
                usage = { nav.usageOwner.model("usage") { app.usage() } },
            )
            PhoneTheme(theme) {
                Box(Modifier.background(palette.surface).safeDrawingPadding()) {
                    Phone(models, nav, app.theme::choose, BiometricOwnerCheck(this@MainActivity, "Unlock Overseer"))
                }
            }
        }
    }
}
