package com.djaunt.overseer.mobile.screens

private const val CTRL_MASK = 0x1f

enum class TerminalKey(val sequence: String) {
    Escape("\u001b"),
    Tab("\t"),
    Enter("\r"),
    Backspace("\u007f"),
    Up("\u001b[A"),
    Down("\u001b[B"),
    Right("\u001b[C"),
    Left("\u001b[D"),
}

/** What Ctrl and a letter type, such as Ctrl+C. Null for a character that has no Ctrl form. */
fun controlSequenceOf(character: Char): String? =
    if (character.uppercaseChar() in '@'..'_') (character.uppercaseChar().code and CTRL_MASK).toChar().toString() else null
