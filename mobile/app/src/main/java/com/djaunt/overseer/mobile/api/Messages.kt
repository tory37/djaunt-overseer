package com.djaunt.overseer.mobile.api

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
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

val HostJson = Json {
    ignoreUnknownKeys = true
    serializersModule = SerializersModule {
        polymorphic(ChatMessage::class) { defaultDeserializer { ChatMessage.Unknown.serializer() } }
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
    BadRequest("badRequest"),
    BrowserBlocked("browserBlocked"),
    ChatChanged("chatChanged"),
    CliNotInstalled("cliNotInstalled"),
    FolderMissing("folderMissing"),
    FolderNotOffered("folderNotOffered"),
    Internal("internal"),
    NotAtPrompt("notAtPrompt"),
    NotFound("notFound"),
    NotHosted("notHosted"),
    NotRunning("notRunning"),
    PairingRefused("pairingRefused"),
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
data class PairRequest(val secret: String, val phoneName: String) {
    override fun toString() = "PairRequest"
}

@Serializable
data class PairAnswer(val phoneId: String, val token: String, val computerName: String, val protocol: Int) {
    override fun toString() = "PairAnswer"
}

@Serializable
data class StatusAnswer(val phoneId: String, val computerName: String, val protocol: Int)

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
) {
    fun hasId(id: String) = sessionId == id || launchId == id
}

@Serializable
data class SessionsAnswer(val sessions: List<PhoneSession>)

@Serializable
data class SavedCommand(val name: String, val prompt: String, val parameters: List<String>)

@Serializable
data class StartOptions(val folders: List<String>, val ais: List<Ai>, val commands: List<SavedCommand>)

@Serializable
data class StartRequest(val requestId: String, val folder: String, val cli: Ai, val name: String? = null, val prompt: String? = null)

@Serializable
data class StartAnswer(val sessionId: String)

@Serializable
data class PromptRequest(val requestId: String, val text: String)

@Serializable
@JsonClassDiscriminator("kind")
sealed interface ChatMessage {
    val id: String
    val atMs: Long?

    @Serializable
    @SerialName("user")
    data class User(override val id: String, override val atMs: Long?, val text: String, val isTruncated: Boolean = false) : ChatMessage

    @Serializable
    @SerialName("assistant")
    data class Assistant(override val id: String, override val atMs: Long?, val text: String, val isTruncated: Boolean = false) : ChatMessage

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
    data class Sessions(val sessions: List<PhoneSession>) : LiveEvent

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
