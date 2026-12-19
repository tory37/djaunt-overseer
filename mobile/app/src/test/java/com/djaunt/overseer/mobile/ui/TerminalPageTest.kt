package com.djaunt.overseer.mobile.ui

import com.djaunt.overseer.mobile.screens.TerminalOutput
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TerminalPageTest {
    @Test
    fun onlyTheTerminalDocumentCanBeTheMainFrame() {
        val origin = "https://terminal.invalid"
        assertEquals("index.html", terminalAsset("$origin/index.html", mainFrame = true))
        assertNull(terminalAsset("$origin/index.html", mainFrame = false))
        assertNull(terminalAsset("$origin/xterm.js", mainFrame = true))
        assertEquals("xterm.js", terminalAsset("$origin/xterm.js", mainFrame = false))
    }

    @Test
    fun resourcesHaveAnExactOriginAndPath() {
        listOf(
            "http://terminal.invalid/xterm.js",
            "https://terminal.invalid.example/xterm.js",
            "file:///android_asset/terminal/xterm.js",
            "https://terminal.invalid/../xterm.js",
            "https://terminal.invalid/xterm.js?other",
            "https://terminal.invalid/unknown.js",
        ).forEach { assertNull(terminalAsset(it, mainFrame = false)) }
    }

    @Test
    fun outputPreservesTerminalBytesAndOnlySnapshotsResetTheScreen() {
        val content = "a\n</script>\u001b[31m\"quote'\""
        assertEquals("\u001bc$content", TerminalOutput.Replace(content).terminalData())
        assertEquals(content, TerminalOutput.Append(content).terminalData())
    }

    @Test
    fun controlModifiesSingleKeysAndPreservesPastedText() {
        assertEquals("\u0003", controlInput("c"))
        assertEquals("\u0000", controlInput(" "))
        assertEquals("copy", controlInput("copy"))
    }
}
