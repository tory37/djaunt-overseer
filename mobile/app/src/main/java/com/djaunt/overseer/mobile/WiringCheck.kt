package com.djaunt.overseer.mobile

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.djaunt.overseer.mobile.lock.AppLockScreenModel
import com.djaunt.overseer.mobile.lock.BiometricOwnerCheck
import com.djaunt.overseer.mobile.lock.LockGate
import com.djaunt.overseer.mobile.screens.PairingScreenModel
import com.djaunt.overseer.mobile.screens.SessionListScreenModel
import com.djaunt.overseer.mobile.update.UpdateScreenModel
import kotlinx.coroutines.launch

/** Stands in for the real screens, and proves that the app's parts are connected. Replace it. */
@Composable
fun WiringCheck(container: AppContainer, activity: MainActivity) {
    val lock by container.appLock.state.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    if (lock.gate == LockGate.Open) {
        val pairing = viewModel { container.pairing() }
        val sessions = viewModel { container.sessionList() }
        WiringCheckContent(pairing, sessions, container.updater, container.appLock)
    } else {
        Button(onClick = { scope.launch { container.appLock.unlock(BiometricOwnerCheck(activity, "Unlock Overseer")) } }) { Text("Unlock") }
    }
}

@Composable
fun WiringCheckContent(
    pairing: PairingScreenModel,
    sessionList: SessionListScreenModel,
    updates: UpdateScreenModel,
    appLock: AppLockScreenModel,
) {
    val pairingState by pairing.state.collectAsStateWithLifecycle()
    val sessions by sessionList.state.collectAsStateWithLifecycle()
    val update by updates.state.collectAsStateWithLifecycle()
    val lock by appLock.state.collectAsStateWithLifecycle()
    var pairingLink by remember { mutableStateOf("") }
    Surface {
        Column(Modifier.safeDrawingPadding().verticalScroll(rememberScrollState())) {
            Text("Pairing: $pairingState")
            TextField(pairingLink, { pairingLink = it }, label = { Text("Pairing link") })
            Button(onClick = { pairing.startOver(); pairing.scanned(pairingLink) }) { Text("Pair") }
            Text("${sessions.pcName}: ${sessions.status}")
            Button(onClick = sessionList::retry) { Text("Retry") }
            sessions.groups.flatMap { it.rows }.forEach { Text("${it.title} (${it.state})") }
            Text("App ${update.installedVersionName}, newer: ${update.available?.versionName}, ${update.checkResult}, ${update.install}")
            Button(onClick = updates::checkNow) { Text("Check for updates") }
            if (update.isOffered) Button(onClick = updates::install) { Text("Install") }
            Button(onClick = { appLock.setEnabled(!lock.isEnabled) }) { Text("App lock: ${lock.isEnabled}") }
        }
    }
}
