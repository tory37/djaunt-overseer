package com.djaunt.overseer.mobile.notices

private val SESSION_ID = Regex("[\\w-]{1,128}")

enum class NoticeKind(val wireName: String) {
    NeedsAnswer("needsAnswer"),
    Finished("finished"),
    Test("test"),
}

/** [phoneId] is the sending computer's name for this phone, as in PairedPc. Only a test has no session. */
data class Notice(val kind: NoticeKind, val phoneId: String, val sessionId: String?)

/** Null for what this version doesn't know. The fields are those of "Notifications" in host/API.md. */
fun noticeOf(fields: Map<String, String>): Notice? {
    val kind = NoticeKind.entries.find { it.wireName == fields["kind"] } ?: return null
    val phoneId = fields["phoneId"] ?: return null
    val sessionId = fields["sessionId"]?.takeIf(SESSION_ID::matches)
    return Notice(kind, phoneId, sessionId).takeIf { (sessionId == null) == (kind == NoticeKind.Test) }
}
