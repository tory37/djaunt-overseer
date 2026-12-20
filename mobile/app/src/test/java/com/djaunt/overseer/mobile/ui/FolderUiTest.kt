package com.djaunt.overseer.mobile.ui

import android.app.Application
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import com.djaunt.overseer.mobile.api.HostErrorCode
import com.djaunt.overseer.mobile.api.HostFailure
import com.djaunt.overseer.mobile.sample.SampleData
import com.djaunt.overseer.mobile.sample.SampleGroups
import com.djaunt.overseer.mobile.sample.SampleNewSession
import com.djaunt.overseer.mobile.screens.NewSessionState
import com.djaunt.overseer.mobile.screens.StartStatus
import com.djaunt.overseer.mobile.theme.OverseerTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, qualifiers = "w360dp-h800dp-port-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class FolderUiTest {
    @get:Rule val compose = createComposeRule()
    private val model = SampleNewSession()

    private fun show(form: NewSessionState = SampleData.newSession) {
        model.state.value = form
        compose.setContent {
            PhoneTheme(OverseerTheme.Parchment) {
                CreateSession(model, "Studio PC", {}, {}, {}, {}, SampleGroups())
            }
        }
    }

    private fun tap(label: String) = compose.onNodeWithText(label).performClick()

    @Test fun searchFiltersRecentAndFiveHundredProjectsByPath() {
        val projects = List(499) { "C:\\Tools\\project-$it" } + "D:\\Games\\project-499"
        show(SampleData.newSession.copy(projects = projects))
        tap("C:\\Code\\payments-api")
        val search = compose.onNodeWithContentDescription("Search folders")
        search.performTextInput("payments")
        compose.onNodeWithText("payments-api").assertIsDisplayed()
        search.performTextReplacement("nothing")
        compose.onNodeWithText("No matching folders.").assertIsDisplayed()
        search.performTextReplacement("499 GAMES")
        search.assertIsFocused()
        compose.onNodeWithText("Recent").assertDoesNotExist()
        tap("project-499")
        compose.onNodeWithText(projects.last()).assertIsDisplayed()
        assertEquals(projects.last(), model.state.value.folder)
    }

    @Test fun newFolderKeepsPromptAndNameWhileChangingPlaceOrCorrectingARefusal() {
        show()
        compose.onNodeWithContentDescription("What do you want to change?").performTextInput("Keep this prompt")
        tap("C:\\Code\\payments-api")
        tap("New folder")
        assertEquals("C:\\Code", model.state.value.newFolder?.place)
        compose.onNodeWithText("Invalid folder name.").assertDoesNotExist()
        val name = compose.onNodeWithContentDescription("Folder name")
        name.performTextInput("bad?")
        compose.onNodeWithText("Invalid folder name.").assertExists()
        compose.onNodeWithText("Start session").assertIsNotEnabled()
        name.performTextReplacement("my-game")
        tap("C:\\Code")
        tap("C:\\Code\\Games")
        compose.onNodeWithText("C:\\Code\\Games\\my-game").assertIsDisplayed()
        compose.onNodeWithText("Start session").assertIsEnabled()
        for (error in listOf(HostErrorCode.FolderExists, HostErrorCode.FolderNotMade, HostErrorCode.FolderNotOffered)) {
            compose.runOnIdle {
                val refusal = HostFailure.Refused(error, "Pick a different name.")
                model.state.value = model.state.value.copy(start = StartStatus.Failed(refusal))
            }
            compose.onNodeWithText("Pick a different name.").performScrollTo().assertIsDisplayed()
            name.performScrollTo().performTextReplacement("game-2")
            assertEquals("Keep this prompt", model.state.value.prompt)
        }
        compose.onNodeWithText("C:\\Code\\Games\\game-2").performScrollTo().performClick()
        compose.onAllNodesWithText("webhooks").onFirst().performClick()
        assertNull(model.state.value.newFolder)
        assertEquals("C:\\Code\\webhooks", model.state.value.folder)
    }

    @Test fun placesAloneAllowANewFolderAndNoPlacesHideTheAction() {
        val empty = SampleData.newSession.copy(folder = null, folders = emptyList(), projects = emptyList())
        show(empty)
        compose.onNodeWithText("Start a session on the PC first", substring = true).assertDoesNotExist()
        tap("Choose folder")
        compose.onNodeWithText("New folder").assertIsDisplayed()
        compose.onNodeWithText("On your PC", substring = true).assertExists()
        compose.runOnIdle { model.state.value = empty.copy(places = emptyList()) }
        compose.onNodeWithText("New folder").assertDoesNotExist()
        compose.onNodeWithContentDescription("Back").performClick()
        compose.onNodeWithText("Start a session on the PC first", substring = true).assertIsDisplayed()
    }
}
