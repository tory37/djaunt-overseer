package com.djaunt.overseer.mobile.api

import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.Proxy
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.buffer
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.SerializationException
import kotlinx.serialization.encodeToString
import okhttp3.Call
import okhttp3.Callback
import okhttp3.ConnectionPool
import okhttp3.Dispatcher
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.BufferedSink

private val JSON_TYPE = "application/json".toMediaType()
private val FILE_TYPE = "application/octet-stream".toMediaType()
private const val CONNECT_TIMEOUT_SECONDS = 10L
private const val READ_TIMEOUT_SECONDS = 20L
// Typing a long prompt and waiting for a suspended session to end both take their time.
private const val ACTION_READ_TIMEOUT_SECONDS = 90L
private const val PING_SECONDS = 20L
private const val TRANSFER_BUFFER_BYTES = 64 * 1024
// A phone connection can stand still for a while in the middle of a file.
private const val UPLOAD_STALL_SECONDS = 60L
private const val MAX_UPLOAD_BYTES = 50L * 1024 * 1024
private const val FILE_MODIFIED_HEADER = "X-File-Modified-Ms"
private const val NORMAL_CLOSURE = 1000
private const val REVOKED_CLOSE_CODE = 4001

private val UNREADABLE_ANSWER = HostFailure.Refused(HostErrorCode.Unknown, "The computer sent an answer this app can't read.")

/** The HTTP and WebSocket side of every paired computer. */
class HostClient(private val router: HostRouter) {
    // A proxy or a redirect would hand the token to someone else. Repeating a request is RepeatableRequest's job, and a kept
    // connection can be dead already, which would fail a request that must not be repeated.
    private val http = OkHttpClient.Builder()
        .dns(router.dns)
        .socketFactory(router.socketFactory)
        .proxy(Proxy.NO_PROXY)
        .followRedirects(false)
        .retryOnConnectionFailure(false)
        .connectionPool(ConnectionPool(0, 1, TimeUnit.SECONDS))
        .connectTimeout(CONNECT_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .readTimeout(READ_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .build()
    private val actionHttp = http.newBuilder().readTimeout(ACTION_READ_TIMEOUT_SECONDS, TimeUnit.SECONDS).build()
    private val uploadHttp = http.newBuilder()
        .writeTimeout(UPLOAD_STALL_SECONDS, TimeUnit.SECONDS)
        .readTimeout(UPLOAD_STALL_SECONDS, TimeUnit.SECONDS)
        .build()
    private val liveHttp = http.newBuilder().pingInterval(PING_SECONDS, TimeUnit.SECONDS).build()
    // Its own dispatcher, so files that download slowly never hold up a prompt, an answer or Stop.
    private val fileHttp = http.newBuilder().dispatcher(Dispatcher()).build()

    suspend fun pair(host: HostAddress, secret: String, phoneName: String): PairAnswer {
        val request = request(host, token = null, "/v1/pair").post(bodyOf(PairRequest(secret, phoneName))).build()
        return http.exchange(request) { decode(it) }
    }

    fun apiOf(host: HostAddress, token: AccessToken): HostApi = PairedHostApi(host, token)

    private suspend fun request(
        host: HostAddress,
        token: AccessToken?,
        path: String,
        addPath: HttpUrl.Builder.() -> Unit = {},
    ): Request.Builder {
        val route = router.routeTo(host)
        val url = (route.baseUrl + path).toHttpUrl().newBuilder().apply(addPath).build()
        val request = Request.Builder().url(url).header("Host", route.hostHeader).header("X-Overseer-Protocol", "$PROTOCOL_VERSION")
        return if (token == null) request else request.header("Authorization", "Bearer ${token.value}")
    }

    private inner class PairedHostApi(private val host: HostAddress, private val token: AccessToken) : HostApi {
        override suspend fun startOptions(): StartOptions = get("/v1/start-options")

        override suspend fun start(request: StartRequest): String =
            actionHttp.exchange(request("/v1/sessions").post(bodyOf(request)).build()) { decode<StartAnswer>(it) }.sessionId

        override suspend fun startSignIn(): SignInLink =
            actionHttp.exchange(request("/v1/sign-in").post("{}".toRequestBody(JSON_TYPE)).build()) { decode(it) }

        override suspend fun finishSignIn(request: SignInCodeRequest) =
            actionHttp.exchange(request("/v1/sign-in/code").post(bodyOf(request)).build()) { }

        override suspend fun messages(sessionId: String, before: String?): ChatPage = get("/v1/sessions") {
            addPathSegment(sessionId).addPathSegment("messages")
            before?.let { addQueryParameter("before", it) }
        }

        override suspend fun prompt(sessionId: String, request: PromptRequest) = act(sessionId, "prompt", body = bodyOf(request))

        override suspend fun screen(sessionId: String): ShownScreen = get("/v1/sessions") {
            addPathSegment(sessionId).addPathSegment("screen")
        }

        override suspend fun sendScreenInput(sessionId: String, request: ScreenInputRequest): ShownScreen {
            val url = request("/v1/sessions") { addPathSegment(sessionId).addPathSegment("screen").addPathSegment("input") }
            return http.exchange(url.post(bodyOf(request)).build()) { decode(it) }
        }

        override suspend fun reportTerminalStall(stage: TerminalStallStage) =
            http.exchange(request("/v1/terminal-stall").post(bodyOf(TerminalStallRequest(stage))).build()) { }

        override suspend fun switchModel(sessionId: String, request: SwitchModelRequest) = act(sessionId, "model", body = bodyOf(request))

        override suspend fun uploadFile(name: String, open: () -> InputStream, onProgress: (Long) -> Unit): String {
            val request = request("/v1/files") { addQueryParameter("name", name) }.post(FileBody(open, onProgress)).build()
            return uploadHttp.exchange(request) { decode<UploadAnswer>(it) }.path
        }

        override suspend fun answer(ask: PhoneAsk, request: AnswerRequest) =
            act(ask.sessionId, "asks", ask.askId, "answer", body = bodyOf(request))

        override suspend fun stop(sessionId: String) = act(sessionId, "stop")

        override suspend fun suspendSession(sessionId: String) = act(sessionId, "suspend")

        override suspend fun resume(sessionId: String) = act(sessionId, "resume")

        override suspend fun removeSession(sessionId: String) = act(sessionId, "remove")

        override suspend fun createGroup(request: GroupNameRequest): String =
            actionHttp.exchange(request("/v1/groups").post(bodyOf(request)).build()) { decode<GroupAnswer>(it) }.groupId

        override suspend fun renameGroup(groupId: String, request: GroupNameRequest) = editGroup(groupId, "rename", bodyOf(request))

        override suspend fun deleteGroup(groupId: String, requestId: String) = editGroup(groupId, "delete", bodyOf(GroupRequest(requestId)))

        override suspend fun orderGroups(request: GroupOrderRequest) =
            actionHttp.exchange(request("/v1/groups/order").post(bodyOf(request)).build()) { }

        override suspend fun moveSession(sessionId: String, request: MoveRequest) = act(sessionId, "move", body = bodyOf(request))

        private suspend fun editGroup(groupId: String, action: String, body: RequestBody) {
            val request = request("/v1/groups") { addPathSegment(groupId).addPathSegment(action) }
            actionHttp.exchange(request.post(body).build()) { }
        }

        override suspend fun usage(): UsageReport = get<UsageAnswer>("/v1/usage").usage

        override suspend fun checkTakeOver(sessionId: String): TakeOverCheck = get("/v1/sessions") {
            addPathSegment(sessionId)
            addPathSegment("take-over")
        }

        override suspend fun takeOver(sessionId: String, request: TakeOverRequest) = act(sessionId, "take-over", body = bodyOf(request))

        override suspend fun cancelTakeOver(sessionId: String, request: CancelTakeOverRequest) =
            act(sessionId, "take-over", "cancel", body = bodyOf(request))

        override suspend fun setPushToken(token: String?): Boolean =
            http.exchange(request("/v1/notifications").post(bodyOf(PushTokenRequest(token))).build()) { decode<PushTokenAnswer>(it) }.canNotify

        override suspend fun testNotification() =
            actionHttp.exchange(request("/v1/notifications/test").post("{}".toRequestBody(JSON_TYPE)).build()) { }

        override suspend fun appRelease(): AppRelease? = get<AppReleaseAnswer>("/v1/app").release

        override suspend fun downloadApp(output: OutputStream, onProgress: (Long) -> Unit) =
            http.exchange(request("/v1/app/apk").build()) { it.copyTo(output, onProgress) }

        override suspend fun listFiles(sessionId: String, dir: String?): FolderListing = get("/v1/sessions") {
            addPathSegment(sessionId).addPathSegment("files")
            dir?.let { addQueryParameter("dir", it) }
        }

        override suspend fun downloadFile(sessionId: String, path: String, into: File): Long? = repeatWhileUnanswered(READ_ATTEMPTS) {
            val request = request("/v1/sessions") { addPathSegment(sessionId).addPathSegment("file").addQueryParameter("path", path) }
            fileHttp.exchange(request.build()) { response ->
                response.saveTo(into)
                response.header(FILE_MODIFIED_HEADER)?.toLongOrNull()
            }
        }

        override fun live(): Flow<LiveSignal> = callbackFlow {
            val socket = liveHttp.newWebSocket(request("/v1/live").build(), object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    trySend(LiveSignal.Opened { webSocket.send(HostJson.encodeToString<LiveRequest>(it)) })
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    try {
                        trySend(LiveSignal.Received(HostJson.decodeFromString<LiveEvent>(text)))
                    } catch (_: IllegalArgumentException) {
                        close(HostException(UNREADABLE_ANSWER))
                    }
                }

                // The host closes its port with its last phone, so a later try can't tell that this phone was revoked.
                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(NORMAL_CLOSURE, null)
                    close(HostException(if (code == REVOKED_CLOSE_CODE) HostFailure.Revoked else HostFailure.Unreachable))
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    close(HostException(response?.let(::failureOf) ?: HostFailure.Unreachable, t))
                }
            })
            awaitClose { socket.cancel() }
        }.buffer(Channel.UNLIMITED)

        private suspend fun request(path: String, addPath: HttpUrl.Builder.() -> Unit = {}) = request(host, token, path, addPath)

        private suspend inline fun <reified T> get(path: String, noinline addPath: HttpUrl.Builder.() -> Unit = {}): T =
            repeatWhileUnanswered(READ_ATTEMPTS) { http.exchange(request(path, addPath).build()) { decode<T>(it) } }

        private suspend fun act(sessionId: String, vararg action: String, body: RequestBody = "{}".toRequestBody(JSON_TYPE)) {
            val request = request("/v1/sessions") {
                addPathSegment(sessionId)
                action.forEach(::addPathSegment)
            }
            actionHttp.exchange(request.post(body).build()) { }
        }
    }
}

private inline fun <reified T> bodyOf(content: T): RequestBody = HostJson.encodeToString(content).toRequestBody(JSON_TYPE)

/** Why a file couldn't leave the phone, as an IOException because OkHttp ends the request cleanly only for those. */
private class TransferStopped(val failure: HostFailure, cause: Exception? = null) : IOException(cause)

/** Its length is never promised: the app that holds the file can be wrong about it. */
private class FileBody(private val open: () -> InputStream, private val onProgress: (Long) -> Unit) : RequestBody() {
    override fun contentType() = FILE_TYPE

    override fun writeTo(sink: BufferedSink) {
        val input = readingFile(open)
        input.use {
            val buffer = ByteArray(TRANSFER_BUFFER_BYTES)
            var sentBytes = 0L
            while (true) {
                val readBytes = readingFile { input.read(buffer) }
                if (readBytes < 0) {
                    return
                }
                sentBytes += readBytes
                if (sentBytes > MAX_UPLOAD_BYTES) {
                    throw TransferStopped(HostFailure.FileTooLarge)
                }
                sink.write(buffer, 0, readBytes)
                sink.flush()
                onProgress(sentBytes)
            }
        }
    }

    // The app that holds the file runs here, and can throw anything, such as a SecurityException.
    private fun <T> readingFile(read: () -> T): T = try {
        read()
    } catch (error: Exception) {
        throw TransferStopped(HostFailure.FileUnreadable, error)
    }
}

private inline fun <reified T> decode(response: Response): T = try {
    HostJson.decodeFromString(response.body!!.string())
} catch (error: SerializationException) {
    throw HostException(UNREADABLE_ANSWER, error)
}

private fun Response.copyTo(output: OutputStream, onProgress: (Long) -> Unit) {
    val input = body!!.byteStream()
    val buffer = ByteArray(TRANSFER_BUFFER_BYTES)
    var receivedBytes = 0L
    while (true) {
        val readBytes = input.read(buffer)
        if (readBytes < 0) {
            return
        }
        output.write(buffer, 0, readBytes)
        receivedBytes += readBytes
        onProgress(receivedBytes)
    }
}

/** A write that fails is the phone's own storage, not the connection, so it isn't tried again. */
private fun Response.saveTo(file: File) {
    val input = body!!.byteStream()
    val buffer = ByteArray(TRANSFER_BUFFER_BYTES)
    savingFile { file.outputStream() }.use { output ->
        while (true) {
            val readBytes = input.read(buffer)
            if (readBytes < 0) {
                return
            }
            savingFile { output.write(buffer, 0, readBytes) }
        }
    }
}

private fun <T> savingFile(save: () -> T): T = try {
    save()
} catch (error: IOException) {
    throw TransferStopped(HostFailure.PhoneStorageFull, error)
}

private fun failureOf(response: Response): HostFailure {
    val answer = runCatching { HostJson.decodeFromString<ErrorAnswer>(response.body!!.string()) }.getOrNull() ?: return UNREADABLE_ANSWER
    return when (answer.error) {
        HostErrorCode.Unauthorized -> HostFailure.Revoked
        HostErrorCode.UpdateNeeded -> if (answer.update == "computer") HostFailure.HostTooOld else HostFailure.AppTooOld
        else -> HostFailure.Refused(answer.error, answer.message)
    }
}

private suspend fun <T> OkHttpClient.exchange(request: Request, read: (Response) -> T): T = suspendCancellableCoroutine { continuation ->
    val call = newCall(request)
    continuation.invokeOnCancellation { call.cancel() }
    call.enqueue(object : Callback {
        override fun onFailure(call: Call, e: IOException) =
            continuation.resumeWithException(HostException((e as? TransferStopped)?.failure ?: HostFailure.Unreachable, e))

        override fun onResponse(call: Call, response: Response) {
            val result = runCatching {
                response.use { if (it.isSuccessful) read(it) else throw HostException(failureOf(it)) }
            }
            val failure = result.exceptionOrNull()
            if (failure is IOException) {
                continuation.resumeWithException(HostException((failure as? TransferStopped)?.failure ?: HostFailure.Unreachable, failure))
            } else {
                continuation.resumeWith(result)
            }
        }
    })
}
