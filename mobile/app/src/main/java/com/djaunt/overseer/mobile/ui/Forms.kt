package com.djaunt.overseer.mobile.ui

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.*
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.djaunt.overseer.mobile.pairing.*
import com.djaunt.overseer.mobile.screens.*

class PairFields {
    var address by mutableStateOf("")
    var code by mutableStateOf("")
    fun clear() {
        address = ""
        code = ""
    }
}

private enum class PairStep { Intro, Camera, Manual }

@Composable
fun PairPhone(
    model: PairingScreenModel, cancel: (() -> Unit)?, done: () -> Unit,
    cameraView: (@Composable (Modifier) -> Unit)?, fields: PairFields,
) {
    val state by model.state.collectAsStateWithLifecycle()
    var step by rememberSaveable { mutableStateOf(PairStep.Intro) }
    var address by fields::address
    var code by fields::code
    var unavailable by rememberSaveable { mutableStateOf(false) }
    val context = LocalContext.current
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        unavailable = !it
        step = if (it) PairStep.Camera else PairStep.Manual
    }
    fun scan() {
        unavailable = false
        if (cameraView != null || context.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            step = PairStep.Camera
        } else permission.launch(Manifest.permission.CAMERA)
    }
    fun reset() {
        model.startOver()
        step = PairStep.Intro
        code = ""
    }
    BackHandler(step != PairStep.Intro || state != PairingState.Waiting) { reset() }
    Column(Modifier.fillMaxSize()) {
        when (val result = state) {
            PairingState.Pairing, is PairingState.Paired -> {
                if (result is PairingState.Paired) LaunchedEffect(result) { reset(); done() }
                Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
                    Illustration()
                    Blank("monitor", if (result is PairingState.Paired) "PC paired" else "Pairing with PC…")
                }
                Dock { Action("Cancel", Modifier.weight(1f), onClick = ::reset) }
            }
            is PairingState.Failed -> {
                Header("Pair phone", ::reset)
                Box(Modifier.weight(1f).verticalScroll(rememberScrollState()), contentAlignment = Alignment.Center) {
                    val expired = result.problem == PairingProblem.CodeExpired
                    Blank("alert", if (expired) "Code expired" else "Pairing failed", when (val problem = result.problem) {
                        PairingProblem.CodeExpired -> "Generate a new code in Overseer on your PC."
                        PairingProblem.NotOnTailscale -> "Enter the PC’s Tailscale address."
                        PairingProblem.NotAPairingCode -> "Use the QR code or link from Overseer's settings."
                        is PairingProblem.Failed -> problem.failure.messageForUser()
                    })
                }
                Dock {
                    if (step == PairStep.Camera) Action("Scan again", Modifier.weight(1f), true, icon = "qr") { model.startOver() }
                    else Action("Try again", Modifier.weight(1f), true) { model.startOver(); code = "" }
                }
            }
            PairingState.Waiting -> when (step) {
                PairStep.Intro -> {
                    Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
                        Box {
                            Illustration()
                            if (cancel != null) Box(Modifier.padding(8.dp).background(palette.surface, corner)) {
                                Tool("back", "Back", cancel)
                            }
                        }
                        Column(Modifier.padding(horizontal = 16.dp, vertical = 28.dp), Arrangement.spacedBy(16.dp)) {
                            Title("Pair your PC", type.title)
                            Text(buildAnnotatedString {
                                append("Open Overseer in VS Code. Choose ")
                                withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append("Pair a phone") }
                                append(" to show a QR code.")
                            })
                            Text("Keep Tailscale on and signed in to the same account on both devices.", color = palette.muted)
                        }
                    }
                    Dock {
                        Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                            Action("Scan QR code", Modifier.fillMaxWidth(), true, icon = "qr", onClick = ::scan)
                            Action("Enter address manually", Modifier.fillMaxWidth()) { unavailable = false; step = PairStep.Manual }
                        }
                    }
                }
                PairStep.Camera -> {
                    Header("Scan QR code", ::reset)
                    Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(16.dp), Arrangement.spacedBy(16.dp)) {
                        Text("Point your camera at the code on your PC.")
                        val view = Modifier.fillMaxWidth().aspectRatio(1f)
                        if (cameraView != null) cameraView(view)
                        else QrCameraPreview(model::scanned, { unavailable = true; step = PairStep.Manual }, view)
                    }
                    Dock { Action("Enter address manually", Modifier.weight(1f)) { step = PairStep.Manual } }
                }
                PairStep.Manual -> {
                    Header("Enter address", ::reset)
                    Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(16.dp), Arrangement.spacedBy(12.dp)) {
                        if (unavailable) Text("Camera unavailable. Enter the code by hand.", color = palette.warn)
                        Text("In Overseer's settings, choose Pair a phone, then Copy link. Paste the link as the pairing code.")
                        Text("PC address", style = type.control)
                        Field(address, { address = it }, "Tailscale address")
                        Text("Pairing code", style = type.control)
                        Field(code, { code = it }, "Pairing code or link")
                    }
                    Dock {
                        Action("Pair phone", Modifier.weight(1f), true, address.isNotBlank() || code.isNotBlank()) {
                            model.enterByHand(address, code)
                            code = ""
                        }
                    }
                }
            }
        }
    }
}

private enum class Picker { Folder, Place, Group, NewGroup, Ai, Model, Commands }

@Composable
fun CreateSession(
    model: NewSessionScreenModel, pc: String, open: (String) -> Unit, back: () -> Unit,
    pair: () -> Unit, update: () -> Unit, groups: GroupsScreenModel,
) {
    val form by model.state.collectAsStateWithLifecycle()
    val groupState by groups.state.collectAsStateWithLifecycle()
    var picker by rememberSaveable { mutableStateOf<Picker?>(null) }
    val close = { picker = null }
    val start = form.start
    if (start is StartStatus.Started) LaunchedEffect(start) { open(start.sessionId) }
    if (picker == Picker.Folder) {
        BackHandler(onBack = close)
        FolderPicker(form, model, close)
        return
    }
    Column {
        Header("New session", back)
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(16.dp), Arrangement.spacedBy(12.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { Glyph("monitor", palette.muted); Text(pc, color = palette.muted) }
            when (val options = form.options) {
                OptionsStatus.Loading -> Text("Loading folders…")
                is OptionsStatus.Unavailable -> Problem(options.failure, model::loadOptions, pair, update)
                OptionsStatus.Ready -> {
                    if (form.folders.isEmpty() && form.projects.isEmpty() && form.places.isEmpty()) {
                        Text("Start a session on the PC first, then reload the options.")
                        Action("Reload", onClick = model::loadOptions)
                    }
                    val draft = form.newFolder
                    Text(if (draft == null) "Folder" else "Folder · New", style = type.control)
                    Choice(draft?.path ?: form.folder ?: "Choose folder") { picker = Picker.Folder }
                    if (draft != null) {
                        Text("Create in", style = type.control)
                        Choice(draft.place) { picker = Picker.Place }
                        Text("Folder name", style = type.control)
                        Field(draft.name, model::setFolderName, "Folder name")
                        if (draft.name.isNotEmpty() && !draft.isNameAllowed) {
                            Text("Invalid folder name.", color = palette.bad, style = type.label)
                        }
                        Text("Created when the session starts.", color = palette.muted, style = type.label)
                    }
                    if (groupState.canEdit || form.groups.isNotEmpty()) {
                        Text("Group", style = type.control)
                        val chosen = form.groups.find { it.groupId == form.groupId }
                            ?: groupState.groups.find { it.groupId == form.groupId }
                        Choice(if (form.groupId == null) "Ungrouped" else chosen?.title ?: "Loading group…") { picker = Picker.Group }
                    }
                    Text("AI", style = type.control)
                    Choice(form.ai?.displayName ?: "Choose AI") { picker = Picker.Ai }
                    if (form.canChooseModel) {
                        Text("Model", style = type.control)
                        Choice(form.claudeModels.find { it.alias == form.modelAlias }?.name ?: "Default") { picker = Picker.Model }
                    }
                    Text("Session name", style = type.control)
                    Field(form.name, model::setName, "Check refund totals")
                    if (!form.isNameAllowed) Text("Use up to $MAX_SESSION_NAME_CHARS characters. Don’t start with a dash.", color = palette.bad)
                    Text("First prompt", style = type.control)
                    Field(form.prompt, model::setPrompt, "What do you want to change?", Modifier.heightIn(min = 144.dp), lines = 5)
                    if (!form.isPromptAllowed) Text("Use up to $MAX_FIRST_PROMPT_CHARS characters.", color = palette.bad)
                    if (form.commands.isNotEmpty()) Action("Quick commands", icon = "bolt") { picker = Picker.Commands }
                    if (start is StartStatus.Failed) {
                        val problem = remember { BringIntoViewRequester() }
                        Box(Modifier.bringIntoViewRequester(problem)) {
                            Problem(start.failure, model::start, pair, update)
                        }
                        LaunchedEffect(start) { problem.bringIntoView() }
                    }
                }
            }
        }
        Dock {
            Action(if (start == StartStatus.Starting) "Starting…" else "Start session", Modifier.weight(1f), true, form.canStart, "play", onClick = model::start)
        }
    }
    when (picker) {
        Picker.Group -> Sheet("Group", close) {
            GroupChoices(form.groups, form.groupId, groupState.canEdit, create = {
                groups.dismissEdit()
                picker = Picker.NewGroup
            }) {
                model.chooseGroup(it)
                close()
            }
        }
        Picker.NewGroup -> GroupNameForm(groups, onCreated = model::chooseGroup, close = close)
        Picker.Place -> Sheet("Create in", close) {
            form.places.forEach { Option(it, "folder", checked = it == form.newFolder?.place) { model.makeFolderIn(it); close() } }
        }
        Picker.Ai -> Sheet("AI", close) {
            form.ais.forEach { Option(it.displayName, checked = it == form.ai) { model.chooseAi(it); close() } }
        }
        Picker.Model -> NewSessionModelSheet(form.claudeModels, form.modelAlias, close, model::chooseModel)
        Picker.Commands -> CommandSheet(form.commands, "Use prompt", close, model::setPrompt)
        Picker.Folder, null -> Unit
    }
}

@Composable
private fun Choice(value: String, select: () -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = 50.dp).background(palette.surface, corner)
        .border(1.dp, palette.line, corner).clickable(role = Role.DropdownList, onClick = select).padding(12.dp),
        verticalAlignment = Alignment.CenterVertically) {
        // Let Windows paths wrap at separators without changing the path TalkBack reads.
        Text(value.replace("\\", "\\\u200B"), Modifier.weight(1f).clearAndSetSemantics { text = AnnotatedString(value) })
        Glyph("down")
    }
}
