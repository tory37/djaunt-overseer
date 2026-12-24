package com.djaunt.overseer.mobile.screens

import com.djaunt.overseer.mobile.api.ChatMessage
import com.djaunt.overseer.mobile.api.ChatPage
import com.djaunt.overseer.mobile.api.FileReference

/** The loaded part of one chat. [after] is where the next live messages start, so a reconnect misses and repeats nothing. */
data class ChatFeed(val messages: List<ChatMessage>, val before: String?, val after: String) {
    constructor(newestPage: ChatPage) : this(newestPage.messages, newestPage.before, newestPage.after)

    val hasOlder: Boolean
        get() = before != null

    fun withOlder(page: ChatPage) = copy(messages = unseen(page.messages) + messages, before = page.before)

    fun withNew(newMessages: List<ChatMessage>, after: String) = copy(messages = messages + unseen(newMessages), after = after)

    private fun unseen(candidates: List<ChatMessage>): List<ChatMessage> {
        val knownIds = messages.mapTo(mutableSetOf()) { it.id }
        return candidates.filter { knownIds.add(it.id) }
    }
}

enum class ToolStatus {
    Done,
    Failed,

    /** Still running, or interrupted. The session's own state tells which. */
    Unfinished,
}

/** [key] is stable and unique in its chat, so a list can keep its place. */
sealed interface ChatItem {
    val key: String
    val atMs: Long?

    data class FromUser(override val key: String, override val atMs: Long?, val text: String, val isTruncated: Boolean) : ChatItem

    /** [markdown] as the AI wrote it. */
    data class FromAi(
        override val key: String, override val atMs: Long?, val markdown: String, val isTruncated: Boolean,
        val needsSignIn: Boolean = false,
        val files: List<FileReference> = emptyList(),
    ) : ChatItem

    data class Notice(override val key: String, override val atMs: Long?, val text: String, val isTruncated: Boolean) : ChatItem

    /** A call and its result as one row. [name] is null while the call itself is on an older page. */
    data class ToolUse(
        override val key: String,
        override val atMs: Long?,
        val name: String?,
        val summary: String,
        val input: String,
        val output: String?,
        val status: ToolStatus,
        val isTruncated: Boolean,
        val files: List<FileReference> = emptyList(),
    ) : ChatItem
}

fun chatItemsOf(messages: List<ChatMessage>): List<ChatItem> {
    val resultByCallId = messages.filterIsInstance<ChatMessage.ToolResult>().associateBy { it.callId }
    val callIds = messages.filterIsInstance<ChatMessage.ToolCall>().mapTo(mutableSetOf()) { it.callId }
    val rowIdByCallId = buildMap {
        for (message in messages) {
            if (message is ChatMessage.ToolCall) put(message.callId, message.id)
            if (message is ChatMessage.ToolResult && message.callId !in callIds) put(message.callId, message.id)
        }
    }
    // A result's row turns into its call's row when an older page brings the call, so both go by the call.
    fun toolKey(callId: String, id: String) = if (callId.isNotEmpty() && rowIdByCallId[callId] == id) "call-$callId" else id
    return messages.mapNotNull { message ->
        when (message) {
            is ChatMessage.User -> ChatItem.FromUser(message.id, message.atMs, message.textWithoutPasteTags, message.isTruncated)
            is ChatMessage.Assistant -> ChatItem.FromAi(message.id, message.atMs, message.text, message.isTruncated, message.needsSignIn, message.files)
            is ChatMessage.Notice -> ChatItem.Notice(message.id, message.atMs, message.text, message.isTruncated)
            is ChatMessage.ToolCall -> toolUseOf(toolKey(message.callId, message.id), message, resultByCallId[message.callId])
            is ChatMessage.ToolResult -> if (message.callId in callIds) null else toolUseOf(toolKey(message.callId, message.id), message)
            is ChatMessage.Unknown -> null
        }
    }
}

private fun toolUseOf(key: String, call: ChatMessage.ToolCall, result: ChatMessage.ToolResult?) = ChatItem.ToolUse(
    key = key,
    atMs = call.atMs,
    name = call.name,
    summary = call.summary,
    input = call.input,
    output = result?.text,
    status = result?.let(::statusOf) ?: ToolStatus.Unfinished,
    isTruncated = call.isTruncated || result?.isTruncated == true,
    files = call.files,
)

private fun toolUseOf(key: String, result: ChatMessage.ToolResult) = ChatItem.ToolUse(
    key = key,
    atMs = result.atMs,
    name = null,
    summary = "",
    input = "",
    output = result.text,
    status = statusOf(result),
    isTruncated = result.isTruncated,
)

private fun statusOf(result: ChatMessage.ToolResult) = if (result.isError) ToolStatus.Failed else ToolStatus.Done
