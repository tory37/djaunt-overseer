package com.djaunt.overseer.mobile.api

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.EncodeDefault
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonClassDiscriminator
import kotlinx.serialization.modules.SerializersModule
import kotlinx.serialization.modules.polymorphic

// The messages of host/API.md. The tests compare them with the host's own samples.

const val PROTOCOL_VERSION = 1
const val DEFAULT_PORT = 47653

// Claude Code records a prompt of several lines inside these tags.
private val PASTED_CONTENT = Regex("""<pasted_content id="([^"]+)">\n([\s\S]*?)\n</pasted_content id="\1">""")

val HostJson = Json {
    ignoreUnknownKeys = true
    serializersModule = SerializersModule {
        polymorphic(ChatMessage::class) { defaultDeserializer { ChatMessage.Unknown.serializer() } }
        polymorphic(PhoneAsk::class) { defaultDeserializer { PhoneAsk.Unknown.serializer() } }
        polymorphic(LiveEvent::class) { defaultDeserializer { LiveEvent.Unknown.serializer() } }
    }
}

interface WireNamed {
    val wireName: String
}

abstract class WireNameSerializer<T : WireNamed>(name: String, private val values: () -> List<T>, private val unknown: () -> T) : KSerializer<T> {
    override val descriptor = PrimitiveSerialDescriptor(name, PrimitiveKind.STRING)

    override fun serialize(encoder: Encoder, value: T) = encoder.encodeString(value.wireName)

    override fun deserialize(decoder: Decoder): T {
        val wireName = decoder.decodeString()
        return values().find { it.wireName == wireName } ?: unknown()
    }
}

@Serializable(with = Ai.Serializer::class)
enum class Ai(override val wireName: String, val displayName: String) : WireNamed {
    Claude("claude", "Claude"),
    Gpt("codex", "GPT"),
    Antigravity("agy", "Antigravity"),
    Unknown("unknown", "AI");

    object Serializer : WireNameSerializer<Ai>("Ai", { entries }, { Unknown })
}

@Serializable(with = SessionState.Serializer::class)
enum class SessionState(override val wireName: String) : WireNamed {
    Working("working"),
    Ready("ready"),
    Idle("idle"),
    Suspended("suspended"),
    Unknown("unknown");

    object Serializer : WireNameSerializer<SessionState>("SessionState", { entries }, { Unknown })
}

@Serializable(with = HostErrorCode.Serializer::class)
enum class HostErrorCode(override val wireName: String) : WireNamed {
    AlreadyRunning("alreadyRunning"),
    AskGone("askGone"),
    AskTooLong("askTooLong"),
    BadRequest("badRequest"),
    BrowserBlocked("browserBlocked"),
    CantNotify("cantNotify"),
    GroupGone("groupGone"),
    GroupsUnknown("groupsUnknown"),
    CantEnd("cantEnd"),
    CantTakeOver("cantTakeOver"),
    ChatChanged("chatChanged"),
    CliNotInstalled("cliNotInstalled"),
    CodeIncomplete("codeIncomplete"),
    FolderExists("folderExists"),
    FolderMissing("folderMissing"),
    FolderNotMade("folderNotMade"),
    FolderNotOffered("folderNotOffered"),
    Internal("internal"),
    ModelNotSwitched("modelNotSwitched"),
    NotAtPrompt("notAtPrompt"),
    NotFound("notFound"),
    NotHosted("notHosted"),
    NotRunning("notRunning"),
    PairingRefused("pairingRefused"),
    ScreenChanged("screenChanged"),
    SignInFailed("signInFailed"),
    TakeOverStarted("takeOverStarted"),
    TooLarge("tooLarge"),
    TooManyRequests("tooManyRequests"),
    Unauthorized("unauthorized"),
    UpdateNeeded("updateNeeded"),
    WrongHost("wrongHost"),
    Unknown("unknown");

    object Serializer : WireNameSerializer<HostErrorCode>("HostErrorCode", { entries }, { Unknown })
}

@Serializable
data class ErrorAnswer(val error: HostErrorCode, val message: String, val update: String? = null, val protocol: Int? = null)

@Serializable
data class UploadAnswer(val path: String)

@Serializable
data class PushTokenRequest(val token: String?) {
    override fun toString() = "PushTokenRequest"
}

@Serializable
data class PushTokenAnswer(val canNotify: Boolean)

@Serializable
data class PairRequest(val secret: String, val phoneName: String) {
    override fun toString() = "PairRequest"
}

@Serializable
data class PairAnswer(val phoneId: String, val token: String, val computerName: String, val protocol: Int) {
    override fun toString() = "PairAnswer"
}

@Serializable
data class StatusAnswer(val phoneId: String, val computerName: String, val protocol: Int)

/** One of the sidebar's groups. Ungrouped has no [groupId]. */
@Serializable
data class PhoneGroup(val groupId: String?, val title: String)

@Serializable
data class GroupNameRequest(val requestId: String, val name: String)

@Serializable
data class GroupAnswer(val groupId: String)

@Serializable
data class GroupRequest(val requestId: String)

/** A null is Ungrouped. */
@Serializable
data class GroupOrderRequest(val requestId: String, val groupIds: List<String?>)

/** Without a [groupId] the session goes to Ungrouped. */
@Serializable
data class MoveRequest(val requestId: String, val groupId: String?)

/** [groupId] is null in Ungrouped, and while the computer doesn't know its groups. */
@OptIn(ExperimentalSerializationApi::class)
@Serializable
data class PhoneSession(
    val sessionId: String,
    val launchId: String? = null,
    val title: String,
    val group: String?,
    val status: String?,
    val ai: Ai,
    val folder: String?,
    val state: SessionState,
    val isHosted: Boolean,
    val needsAnswer: Boolean = false,
    val needsScreen: Boolean = false,
    val isCompacting: Boolean = false,
    val context: ContextUse? = null,
    val model: String? = null,
    val takeOver: PhoneTakeOver? = null,
    @EncodeDefault val groupId: String? = null,
    val parentSessionId: String? = null,
) {
    fun hasId(id: String) = sessionId == id || launchId == id
}

/** How full a chat's context is. For Claude, 100 [usedPercent] is where it compacts by itself. */
@Serializable
data class ContextUse(val usedPercent: Double, val tokens: Long)

@Serializable(with = TakeOverStage.Serializer::class)
enum class TakeOverStage(override val wireName: String) : WireNamed {
    Waiting("waiting"),
    Running("running"),
    Failed("failed"),
    Unknown("unknown");

    object Serializer : WireNameSerializer<TakeOverStage>("TakeOverStage", { entries }, { Unknown })
}

/** Only a wait has [endsAtMs], and only a failure has a [message]. */
@Serializable
data class PhoneTakeOver(val stage: TakeOverStage, val endsAtMs: Long? = null, val message: String? = null)

/** [Unknown]: the computer can't tell whether something runs in the background. */
@Serializable(with = TakeOverActivity.Serializer::class)
enum class TakeOverActivity(override val wireName: String) : WireNamed {
    Idle("idle"),
    Busy("busy"),
    Background("background"),
    Unknown("unknown");

    object Serializer : WireNameSerializer<TakeOverActivity>("TakeOverActivity", { entries }, { Unknown })
}

@Serializable
data class BackgroundWork(val subagents: Int, val shells: Int, val monitors: Int, val wakeups: Int)

/** [reason] says why the computer can't take the session over. */
@Serializable
data class TakeOverCheck(val canTakeOver: Boolean, val reason: String?, val activity: TakeOverActivity, val backgroundWork: BackgroundWork?)

@Serializable
enum class TakeOverTime {
    @SerialName("now")
    Now,

    @SerialName("idle")
    WhenIdle,
}

@Serializable
data class TakeOverRequest(val requestId: String, @SerialName("when") val time: TakeOverTime)

@Serializable
data class CancelTakeOverRequest(val requestId: String)

@Serializable
data class SessionsAnswer(val sessions: List<PhoneSession>, val groups: List<PhoneGroup>? = null)

@Serializable
data class SavedCommand(val name: String, val prompt: String, val parameters: List<String>)

/** [alias] is what the computer takes, and [name] the family, such as "Opus". */
@Serializable
data class ClaudeModel(val alias: String, val name: String, val description: String) {
    fun isFamilyOf(model: String?) = model != null && model.substringBefore(' ') == name
}

/** [folders] were used lately. [projects] are all in the user's main folders, and [places] are where a new folder can go. */
@Serializable
data class StartOptions(
    val folders: List<String>,
    val ais: List<Ai>,
    val commands: List<SavedCommand>,
    val projects: List<String> = emptyList(),
    val places: List<String> = emptyList(),
    val claudeModels: List<ClaudeModel> = emptyList(),
)

@Serializable
data class NewFolder(val place: String, val name: String)

/** Has either a [folder] or a [newFolder]. */
@Serializable
data class StartRequest(
    val requestId: String,
    val cli: Ai,
    val folder: String? = null,
    val newFolder: NewFolder? = null,
    val name: String? = null,
    val prompt: String? = null,
    val groupId: String? = null,
    val model: String? = null,
)

@Serializable
data class SwitchModelRequest(val requestId: String, val model: String)

@Serializable
data class SignInLink(val signInId: String, val url: String) {
    override fun toString() = "SignInLink"
}

@Serializable
data class SignInCodeRequest(val requestId: String, val signInId: String, val code: String) {
    override fun toString() = "SignInCodeRequest"
}

@Serializable
data class StartAnswer(val sessionId: String)

@Serializable
data class PromptRequest(val requestId: String, val text: String)

/** What a hosted session's terminal shows. Both input and the screen can hold secrets, so neither shows in a log. */
@Serializable
data class ShownScreen(val screenId: String, val text: String) {
    override fun toString() = "ShownScreen"
}

@Serializable
enum class ScreenKey {
    @SerialName("up")
    Up,

    @SerialName("down")
    Down,

    @SerialName("left")
    Left,

    @SerialName("right")
    Right,

    @SerialName("enter")
    Enter,

    @SerialName("escape")
    Escape,

    @SerialName("tab")
    Tab,

    @SerialName("space")
    Space,
}

/** Has either a [key] or a [text]. The computer types it only while the screen of [screenId] still shows. */
@Serializable
data class ScreenInputRequest(val requestId: String, val screenId: String, val key: ScreenKey? = null, val text: String? = null) {
    override fun toString() = "ScreenInputRequest"
}

/** What the terminal view never got to: loading its page, reporting its size, or drawing its first output. */
@Serializable
enum class TerminalStallStage {
    @SerialName("page")
    Page,

    @SerialName("size")
    Size,

    @SerialName("draw")
    Draw,
}

@Serializable
data class TerminalStallRequest(val stage: TerminalStallStage)

@Serializable
data class AskField(val name: String, val text: String, val isCut: Boolean = false)

@Serializable
data class AskOption(val label: String, val description: String, val preview: String? = null)

@Serializable
data class AskQuestion(val header: String, val question: String, val options: List<AskOption>, val isMultiSelect: Boolean)

/** What a Claude session waits for. Its texts can be hostile: show them whole and as plain text. */
@Serializable
@JsonClassDiscriminator("kind")
sealed interface PhoneAsk {
    val askId: String
    val sessionId: String
    val askedAtMs: Long
    val folder: String
    val agentName: String?

    /** With [isCut] the phone doesn't have all of it, so it can be denied but not allowed here. */
    @Serializable
    @SerialName("permission")
    data class Permission(
        override val askId: String,
        override val sessionId: String,
        override val askedAtMs: Long,
        override val folder: String,
        override val agentName: String?,
        val toolName: String,
        val fields: List<AskField>,
        val isCut: Boolean,
        /** Allowing it trusts [folder] for good, not once. */
        val isFolderTrust: Boolean = false,
    ) : PhoneAsk

    @Serializable
    @SerialName("question")
    data class Question(
        override val askId: String,
        override val sessionId: String,
        override val askedAtMs: Long,
        override val folder: String,
        override val agentName: String?,
        val questions: List<AskQuestion>,
    ) : PhoneAsk

    /** A newer computer asks something this app can't answer. The terminal can. */
    @Serializable
    data class Unknown(
        override val askId: String = "",
        override val sessionId: String = "",
        override val askedAtMs: Long = 0,
        override val folder: String = "",
        override val agentName: String? = null,
    ) : PhoneAsk
}

@Serializable
data class AsksAnswer(val asks: List<PhoneAsk>)

@Serializable(with = AskOutcome.Serializer::class)
enum class AskOutcome(override val wireName: String) : WireNamed {
    Allowed("allowed"),
    Denied("denied"),
    Answered("answered"),
    MovedToTerminal("movedToTerminal"),
    Expired("expired"),
    Withdrawn("withdrawn"),
    Unknown("unknown");

    object Serializer : WireNameSerializer<AskOutcome>("AskOutcome", { entries }, { Unknown })
}

@Serializable
enum class AskDecision {
    @SerialName("allow")
    Allow,

    @SerialName("deny")
    Deny,

    @SerialName("answer")
    Answer,
}

/** [selected] holds option indexes, and [text] is the user's own answer. */
@Serializable
data class QuestionAnswer(val selected: List<Int> = emptyList(), val text: String? = null)

@Serializable
data class AnswerRequest(
    val requestId: String,
    val decision: AskDecision,
    val message: String? = null,
    val answers: List<QuestionAnswer>? = null,
)

@Serializable(with = UsageWindowKind.Serializer::class)
enum class UsageWindowKind(override val wireName: String) : WireNamed {
    Short("short"),
    Weekly("weekly"),
    Other("other");

    object Serializer : WireNameSerializer<UsageWindowKind>("UsageWindowKind", { entries }, { Other })
}

/** Why an AI has no numbers at all. */
@Serializable(with = UsageGap.Serializer::class)
enum class UsageGap(override val wireName: String) : WireNamed {
    NoData("noData"),
    NotInstalled("notInstalled"),
    TooOld("tooOld"),
    Failed("failed"),
    Unknown("unknown");

    object Serializer : WireNameSerializer<UsageGap>("UsageGap", { entries }, { Unknown })
}

/** Times are the computer's. [usedPercent] is null when the window has reset since it was measured. */
@Serializable
data class UsageWindow(
    val kind: UsageWindowKind,
    val windowMinutes: Int,
    val group: String?,
    val usedPercent: Double?,
    val resetsAtMs: Long?,
    val measuredAtMs: Long,
)

@Serializable
data class AiUsage(val ai: Ai, val windows: List<UsageWindow>, val unavailable: UsageGap?)

@Serializable
data class UsageReport(val readAtMs: Long, val ais: List<AiUsage>)

@Serializable
data class UsageAnswer(val usage: UsageReport)

@Serializable(with = FileKind.Serializer::class)
enum class FileKind(override val wireName: String) : WireNamed {
    Image("image"),
    Text("text"),
    Other("other");

    object Serializer : WireNameSerializer<FileKind>("FileKind", { entries }, { Other })
}

/** A file on the computer that a message names. [path] is in the computer's own form: send it back as it is. [modifiedAtMs] can be unknown. */
@Serializable
data class FileReference(val path: String, val name: String, val kind: FileKind, val sizeBytes: Long, val modifiedAtMs: Long? = null) {
    val version: FileVersion
        get() = FileVersion(sizeBytes, modifiedAtMs)
}

/** What tells two states of a file apart. An older host doesn't say when it changed. */
data class FileVersion(val sizeBytes: Long, val modifiedAtMs: Long?)

/** One folder of a session, read only. [parent] is null at the session's own [folder]. */
@Serializable
data class FolderListing(val folder: String, val dir: String, val parent: String?, val entries: List<FolderEntry>, val isCut: Boolean)

/** A folder has 0 [sizeBytes] and the [kind] Other. */
@Serializable
data class FolderEntry(val name: String, val path: String, val isFolder: Boolean, val sizeBytes: Long, val modifiedAtMs: Long, val kind: FileKind) {
    fun asReference() = FileReference(path, name, kind, sizeBytes, modifiedAtMs)
}

@Serializable
@JsonClassDiscriminator("kind")
sealed interface ChatMessage {
    val id: String
    val atMs: Long?

    @Serializable
    @SerialName("user")
    data class User(override val id: String, override val atMs: Long?, val text: String, val isTruncated: Boolean = false) : ChatMessage {
        val textWithoutPasteTags: String
            get() = text.replace(PASTED_CONTENT) { it.groupValues[2] }
    }

    @Serializable
    @SerialName("assistant")
    data class Assistant(
        override val id: String,
        override val atMs: Long?,
        val text: String,
        val isTruncated: Boolean = false,
        val needsSignIn: Boolean = false,
        val files: List<FileReference> = emptyList(),
    ) : ChatMessage

    @Serializable
    @SerialName("notice")
    data class Notice(override val id: String, override val atMs: Long?, val text: String, val isTruncated: Boolean = false) : ChatMessage

    @Serializable
    @SerialName("toolCall")
    data class ToolCall(
        override val id: String,
        override val atMs: Long?,
        val callId: String,
        val name: String,
        val summary: String,
        val input: String,
        val isTruncated: Boolean = false,
        val files: List<FileReference> = emptyList(),
    ) : ChatMessage

    @Serializable
    @SerialName("toolResult")
    data class ToolResult(
        override val id: String,
        override val atMs: Long?,
        val callId: String,
        val text: String,
        val isError: Boolean,
        val isTruncated: Boolean = false,
    ) : ChatMessage

    @Serializable
    data class Unknown(override val id: String = "", override val atMs: Long? = null) : ChatMessage
}

@Serializable
data class ChatPage(val messages: List<ChatMessage>, val before: String?, val after: String)

@Serializable
sealed interface LiveRequest {
    @Serializable
    @SerialName("watchChat")
    data class WatchChat(val sessionId: String, val after: String) : LiveRequest

    @Serializable
    @SerialName("unwatchChat")
    data object UnwatchChat : LiveRequest

    @Serializable
    @SerialName("attach")
    data class Attach(val sessionId: String, val cols: Int, val rows: Int) : LiveRequest

    @Serializable
    @SerialName("input")
    data class Input(val data: String) : LiveRequest

    @Serializable
    @SerialName("resize")
    data class Resize(val cols: Int, val rows: Int) : LiveRequest

    @Serializable
    @SerialName("detach")
    data object Detach : LiveRequest
}

@Serializable
sealed interface LiveEvent {
    @Serializable
    @SerialName("sessions")
    data class Sessions(val sessions: List<PhoneSession>, val groups: List<PhoneGroup>? = null) : LiveEvent

    @Serializable
    @SerialName("asks")
    data class Asks(val asks: List<PhoneAsk>) : LiveEvent

    @Serializable
    @SerialName("usage")
    data class Usage(val usage: UsageReport) : LiveEvent

    @Serializable
    @SerialName("askClosed")
    data class AskClosed(val askId: String, val sessionId: String, val outcome: AskOutcome) : LiveEvent

    @Serializable
    @SerialName("messages")
    data class Messages(val sessionId: String, val messages: List<ChatMessage>, val after: String) : LiveEvent

    @Serializable
    @SerialName("chatReset")
    data class ChatReset(val sessionId: String) : LiveEvent

    @Serializable
    @SerialName("attached")
    data class Attached(val sessionId: String) : LiveEvent

    @Serializable
    @SerialName("screen")
    data class Screen(val data: String) : LiveEvent

    @Serializable
    @SerialName("output")
    data class Output(val data: String) : LiveEvent

    @Serializable
    @SerialName("exit")
    data class Exit(val exitCode: Int) : LiveEvent

    @Serializable
    @SerialName("error")
    data class Error(val code: HostErrorCode, val message: String) : LiveEvent

    @Serializable
    data object Unknown : LiveEvent
}

@Serializable
data class ReleaseNote(val versionCode: Long, val versionName: String, val text: String)

@Serializable
data class AppRelease(val versionCode: Long, val versionName: String, val sizeBytes: Long, val sha256: String, val notes: List<ReleaseNote>)

@Serializable
data class AppReleaseAnswer(val release: AppRelease?)
