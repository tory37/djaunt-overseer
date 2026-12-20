package com.djaunt.overseer.mobile.screens

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.djaunt.overseer.mobile.api.GroupNameRequest
import com.djaunt.overseer.mobile.api.GroupOrderRequest
import com.djaunt.overseer.mobile.api.HostApi
import com.djaunt.overseer.mobile.api.HostException
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.api.MoveRequest
import com.djaunt.overseer.mobile.api.PhoneGroup
import com.djaunt.overseer.mobile.api.RepeatableRequest
import com.djaunt.overseer.mobile.connection.ConnectionStatus
import com.djaunt.overseer.mobile.connection.HostConnection
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

const val MAX_GROUP_NAME_CHARS = 100

fun isGroupNameAllowed(name: String) = name.trim().let { it.isNotEmpty() && it.length <= MAX_GROUP_NAME_CHARS && it.none(Char::isISOControl) }

sealed interface GroupEditStatus {
    data object None : GroupEditStatus

    data object Saving : GroupEditStatus

    /** Close the form now, and call [GroupsScreenModel.dismissEdit]. [createdGroupId] is set after [GroupsScreenModel.create]. */
    data class Done(val createdGroupId: String? = null) : GroupEditStatus

    data class Failed(val failure: HostFailure) : GroupEditStatus
}

/**
 * [groups] are the user's own, in the sidebar's order, also the empty ones. Ungrouped isn't among them: its id is null everywhere.
 * [canEdit] is false while the computer is offline, or while it doesn't know its groups.
 */
data class GroupsState(
    val groups: List<PhoneGroup> = emptyList(),
    val canEdit: Boolean = false,
    val edit: GroupEditStatus = GroupEditStatus.None,
) {
    fun canMoveUp(groupId: String) = canEdit && groups.indexOfFirst { it.groupId == groupId } > 0

    fun canMoveDown(groupId: String) = canEdit && groups.indexOfFirst { it.groupId == groupId } in 0 until groups.lastIndex
}

/** Edits the computer's groups, which VS Code shows too. One edit runs at a time. [state] then shows how it goes. */
interface GroupsScreenModel {
    val state: StateFlow<GroupsState>

    /** The new group comes first. With [sessionId], that session goes into it. Check the name with [isGroupNameAllowed]. */
    fun create(name: String, sessionId: String? = null)

    fun rename(groupId: String, name: String)

    /** Its sessions go to Ungrouped. Ask the user first if it has any. */
    fun delete(groupId: String)

    fun moveUp(groupId: String)

    fun moveDown(groupId: String)

    /** null is Ungrouped. */
    fun moveSession(sessionId: String, groupId: String?)

    /** Call it when a form opens or closes. An edit that still runs goes on, but no longer shows in [state]. */
    fun dismissEdit()
}

class GroupsViewModel(private val connection: HostConnection, private val selectedApi: () -> HostApi?) : ViewModel(), GroupsScreenModel {
    private val edit = MutableStateFlow<GroupEditStatus>(GroupEditStatus.None)
    private var lastCreate: Pair<String, RepeatableRequest>? = null
    private var shownEdit = 0

    override val state: StateFlow<GroupsState> = combine(connection.groups, connection.status, edit) { groups, status, edit ->
        GroupsState(ownGroupsOf(groups), canEdit = groups != null && status == ConnectionStatus.Online, edit)
    }.stateIn(viewModelScope, SharingStarted.Eagerly, GroupsState())

    override fun create(name: String, sessionId: String?) = act { api ->
        // The group can be there already when only the move after it failed, so a second try must not make another one.
        val request = lastCreate?.takeIf { (triedName) -> triedName == name.trim() }?.second ?: RepeatableRequest()
        val thisCreate = name.trim() to request
        lastCreate = thisCreate
        val groupId = request.send { api.createGroup(GroupNameRequest(it, name.trim())) }
        sessionId?.let { moveTo(api, it, groupId) }
        if (lastCreate === thisCreate) lastCreate = null
        groupId
    }

    override fun rename(groupId: String, name: String) = act { api ->
        RepeatableRequest().send { api.renameGroup(groupId, GroupNameRequest(it, name.trim())) }
        null
    }

    override fun delete(groupId: String) = act { api ->
        RepeatableRequest().send { api.deleteGroup(groupId, it) }
        null
    }

    override fun moveUp(groupId: String) = moveBy(groupId, -1)

    override fun moveDown(groupId: String) = moveBy(groupId, 1)

    override fun moveSession(sessionId: String, groupId: String?) = act { api ->
        moveTo(api, sessionId, groupId)
        null
    }

    // The same name in another form means another group.
    override fun dismissEdit() {
        shownEdit++
        lastCreate = null
        edit.value = GroupEditStatus.None
    }

    private suspend fun moveTo(api: HostApi, sessionId: String, groupId: String?) =
        RepeatableRequest().send { api.moveSession(sessionId, MoveRequest(it, groupId)) }

    // Ungrouped keeps its place among the user's own groups.
    private fun moveBy(groupId: String, steps: Int) {
        val all = connection.groups.value.orEmpty().map { it.groupId }
        val own = all.filterNotNull()
        val from = own.indexOf(groupId)
        val other = own.getOrNull(from + steps)
        if (from < 0 || other == null) {
            return
        }
        val ordered = all.map { if (it == groupId) other else if (it == other) groupId else it }
        act { api ->
            RepeatableRequest().send { api.orderGroups(GroupOrderRequest(it, ordered)) }
            null
        }
    }

    private fun act(request: suspend (HostApi) -> String?) {
        if (edit.value == GroupEditStatus.Saving) {
            return
        }
        edit.value = GroupEditStatus.Saving
        val thisEdit = ++shownEdit
        viewModelScope.launch {
            val result = try {
                val api = selectedApi() ?: throw HostException(HostFailure.Revoked)
                GroupEditStatus.Done(request(api))
            } catch (error: HostException) {
                GroupEditStatus.Failed(error.failure)
            }
            if (thisEdit == shownEdit) edit.value = result
        }
    }
}

fun ownGroupsOf(groups: List<PhoneGroup>?): List<PhoneGroup> = groups.orEmpty().filter { it.groupId != null }
