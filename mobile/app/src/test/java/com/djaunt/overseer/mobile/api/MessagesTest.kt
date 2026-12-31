package com.djaunt.overseer.mobile.api

import com.djaunt.overseer.mobile.repoDir
import java.io.File
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.serializer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

private val FIXTURES = File(repoDir, "host/test/fixtures/phone")

/** The host's tests compare the same samples with what it really sends. */
class MessagesTest {
    private val api = readFixture("api.json")

    private fun readFixture(name: String) = HostJson.parseToJsonElement(FIXTURES.resolve(name).readText()).jsonObject

    /** Reading and writing a sample back must lose nothing. */
    private fun <T> assertReads(serializer: KSerializer<T>, sample: JsonElement): T {
        val value = HostJson.decodeFromJsonElement(serializer, sample)
        assertEquals(sample, HostJson.encodeToJsonElement(serializer, value))
        return value
    }

    @Test
    fun everyAnswerIsRead() {
        val readers = mapOf<String, KSerializer<*>>(
            "POST /v1/pair" to serializer<PairAnswer>(),
            "GET /v1/status" to serializer<StatusAnswer>(),
            "GET /v1/sessions" to serializer<SessionsAnswer>(),
            "GET /v1/asks" to serializer<AsksAnswer>(),
            "POST /v1/sessions/:id/asks/:askId/answer" to serializer<NoContent>(),
            "GET /v1/usage" to serializer<UsageAnswer>(),
            "POST /v1/sign-in" to serializer<SignInLink>(),
            "POST /v1/sign-in/code" to serializer<NoContent>(),
            "GET /v1/start-options" to serializer<StartOptions>(),
            "GET /v1/sessions/:id/messages" to serializer<ChatPage>(),
            "POST /v1/sessions" to serializer<StartAnswer>(),
            "POST /v1/groups" to serializer<GroupAnswer>(),
            "POST /v1/sessions/:id/stop" to serializer<NoContent>(),
            "GET /v1/sessions/:id/take-over" to serializer<TakeOverCheck>(),
            "POST /v1/sessions/:id/take-over" to serializer<NoContent>(),
            "POST /v1/sessions/:id/take-over/cancel" to serializer<NoContent>(),
            "GET /v1/app" to serializer<AppReleaseAnswer>(),
        )
        val samples = api.getValue("responses").jsonObject
        assertEquals(samples.keys, readers.keys)
        samples.forEach { (request, sample) -> assertReads(readers.getValue(request), sample) }
    }

    @Test
    fun everyErrorLiveMessageAndChatIsRead() {
        val errors = api.getValue("errors").jsonObject.values.map { assertReads(ErrorAnswer.serializer(), it.jsonObject.getValue("body")) }
        assertFalse(errors.any { it.error == HostErrorCode.Unknown })
        api.getValue("liveRequests").jsonArray.forEach { assertReads(LiveRequest.serializer(), it) }
        val events = api.getValue("liveEvents").jsonArray.map { assertReads(LiveEvent.serializer(), it) }
        assertEquals(11, events.map { it.javaClass }.toSet().size)
        for (ai in listOf("claude", "codex", "agy")) {
            readFixture("chat-$ai.json").getValue("messages").jsonArray.forEach { assertReads(ChatMessage.serializer(), it) }
        }
    }

    @Test
    fun everyErrorCodeOfTheHostIsKnown() {
        val source = File(repoDir, "host/src/phoneProtocol.ts").readText()
        val hostCodes = Regex("""\| "(\w+)"""").findAll(source.substringAfter("type PhoneErrorCode =").substringBefore(";")).map { it.groupValues[1] }
        assertEquals(hostCodes.toSet() + "unknown", HostErrorCode.entries.map { it.wireName }.toSet())
    }

    @Test
    fun whatANewerHostAddsIsSkippedInsteadOfFailing() {
        val page = HostJson.decodeFromString<ChatPage>(
            """{"messages":[{"id":"1.0","atMs":null,"kind":"hologram","depth":3},{"id":"2.0","atMs":1,"kind":"user","text":"hi","mood":"good"}],"before":null,"after":"a"}""",
        )
        assertEquals(listOf(ChatMessage.Unknown("1.0"), ChatMessage.User("2.0", 1, "hi")), page.messages)
        assertEquals(LiveEvent.Unknown, HostJson.decodeFromString<LiveEvent>("""{"type":"approval","id":1}"""))
        assertEquals(listOf(Ai.Claude, Ai.Unknown), HostJson.decodeFromString<StartOptions>("""{"folders":[],"ais":["claude","next"],"commands":[]}""").ais)
    }

    @Test
    fun filesAMessageNamesAreReadAndAnOlderMessageHasNone() {
        val image = """{"path":"C:\\Code\\app\\shot.png","name":"shot.png","kind":"image","sizeBytes":12}"""
        val laterKind = """{"path":"/home/me/app/model.glb","name":"model.glb","kind":"model","sizeBytes":3}"""
        val messages = HostJson.decodeFromString<List<ChatMessage>>(
            """[{"id":"1.0","atMs":1,"kind":"assistant","text":"See shot.png","files":[$image]},""" +
                """{"id":"2.0","atMs":1,"kind":"toolCall","callId":"c","name":"Read","summary":"model","input":"{}","files":[$laterKind]},""" +
                """{"id":"3.0","atMs":1,"kind":"assistant","text":"Older"}]""",
        )
        assertEquals(listOf(FileReference("C:\\Code\\app\\shot.png", "shot.png", FileKind.Image, 12)), (messages[0] as ChatMessage.Assistant).files)
        assertEquals(FileKind.Other, (messages[1] as ChatMessage.ToolCall).files.single().kind)
        val older = messages[2] as ChatMessage.Assistant
        assertEquals(emptyList<FileReference>(), older.files)
        assertFalse(HostJson.encodeToString<ChatMessage>(older).contains("files"))
    }

    @Test
    fun aFolderListingIsRead() {
        val listing = HostJson.decodeFromString<FolderListing>(
            """{"folder":"C:\\app","dir":"C:\\app\\src","parent":"C:\\app","isCut":true,"entries":[""" +
                """{"name":"lib","path":"C:\\app\\src\\lib","isFolder":true,"sizeBytes":0,"modifiedAtMs":5,"kind":"other"},""" +
                """{"name":"a.ts","path":"C:\\app\\src\\a.ts","isFolder":false,"sizeBytes":9,"modifiedAtMs":6,"kind":"text"}]}""",
        )
        assertEquals("C:\\app", listing.parent)
        assertEquals(FileReference("C:\\app\\src\\a.ts", "a.ts", FileKind.Text, 9, modifiedAtMs = 6), listing.entries[1].asReference())
        assertEquals(true, listing.isCut && listing.entries[0].isFolder)
    }

    @Test
    fun anAskOrOutcomeOfANewerHostStaysUnanswerable() {
        val ask = """{"askId":"a","sessionId":"s","kind":"survey","askedAtMs":1,"folder":"f","agentName":null}"""
        assertEquals(PhoneAsk.Unknown("a", "s", 1, "f"), HostJson.decodeFromString<PhoneAsk>(ask))
        val closed = """{"type":"askClosed","askId":"a","sessionId":"s","outcome":"paused"}"""
        assertEquals(LiveEvent.AskClosed("a", "s", AskOutcome.Unknown), HostJson.decodeFromString<LiveEvent>(closed))
    }

    @Test
    fun aQuestionToTrustAFolderIsTold() {
        val ask = """{"askId":"a","sessionId":"s","kind":"permission","askedAtMs":1,"folder":"f","agentName":null,"toolName":"t","fields":[],"isCut":false"""
        assertEquals(listOf(true, false), listOf(",\"isFolderTrust\":true}", "}").map { (HostJson.decodeFromString<PhoneAsk>(ask + it) as PhoneAsk.Permission).isFolderTrust })
    }

    @Test
    fun aWindowOrReasonOfANewerHostStillReads() {
        val window = """{"kind":"monthly","windowMinutes":43200,"group":null,"usedPercent":5,"resetsAtMs":null,"measuredAtMs":1}"""
        val usage = HostJson.decodeFromString<UsageReport>("""{"readAtMs":1,"ais":[{"ai":"claude","windows":[$window],"unavailable":"resting"}]}""")
        assertEquals(AiUsage(Ai.Claude, listOf(UsageWindow(UsageWindowKind.Other, 43_200, null, 5.0, null, 1)), UsageGap.Unknown), usage.ais.single())
    }

    @Test
    fun aTakeOverIsAskedInTheHostsWords() {
        assertEquals("""{"requestId":"r","when":"now"}""", HostJson.encodeToString(TakeOverRequest("r", TakeOverTime.Now)))
        assertEquals("""{"requestId":"r","when":"idle"}""", HostJson.encodeToString(TakeOverRequest("r", TakeOverTime.WhenIdle)))
    }

    @Test
    fun screenInputIsAKeyOrATextInTheHostsWords() {
        assertEquals("""{"requestId":"r","screenId":"s","key":"escape"}""", HostJson.encodeToString(ScreenInputRequest("r", "s", key = ScreenKey.Escape)))
        assertEquals("""{"requestId":"r","screenId":"s","text":"y"}""", HostJson.encodeToString(ScreenInputRequest("r", "s", text = "y")))
        val hostKeys = Regex("""\["(\w+)",""").findAll(File(repoDir, "host/src/phoneScreen.ts").readText()).map { it.groupValues[1] }.toSet()
        assertEquals(hostKeys, ScreenKey.entries.map { HostJson.encodeToString(it).trim('"') }.toSet())
    }

    @Test
    fun secretsNeverShowInText() {
        val shown = listOf(PairAnswer("id", "secret-token", "PC", 1), PairRequest("secret-code", "Phone"), AccessToken("secret-token"),
            ShownScreen("id", "secret"), ScreenInputRequest("r", "s", text = "secret")).joinToString()
        assertFalse(shown.contains("secret"))
    }
}

@Serializable
private class NoContent
