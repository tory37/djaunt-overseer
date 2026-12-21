package com.djaunt.overseer.mobile.api

sealed interface HostFailure {
    /** No VPN carries this app, so nothing was sent. */
    data object TailscaleOff : HostFailure

    /** No answer: the computer is off or asleep, or Overseer Mobile is off. A request that changes something may still have run. */
    data object Unreachable : HostFailure

    /** The computer no longer knows this phone. Only pairing again helps. */
    data object Revoked : HostFailure

    data object AppTooOld : HostFailure

    data object HostTooOld : HostFailure

    /** The phone can't read the file any more, such as after it was moved. */
    data object FileUnreadable : HostFailure

    data object FileTooLarge : HostFailure

    /** The phone couldn't write a file from the computer, such as when its storage is full. */
    data object PhoneStorageFull : HostFailure

    /** This phone deleted its copies of the computer's files, such as after an unpairing, while this one was still wanted. */
    data object FileCleared : HostFailure

    /** [message] is written by the host, to be shown. */
    data class Refused(val code: HostErrorCode, val message: String) : HostFailure
}

val HostFailure.isAnswerFromHost: Boolean
    get() = this != HostFailure.Unreachable && this != HostFailure.TailscaleOff

/** For a request that came later than the first version: a host that doesn't know it answers "not found". */
val HostFailure.orHostTooOld: HostFailure
    get() = if (this is HostFailure.Refused && code == HostErrorCode.NotFound) HostFailure.HostTooOld else this

class HostException(val failure: HostFailure, cause: Throwable? = null) : Exception(failure.javaClass.simpleName, cause)
