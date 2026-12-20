package com.djaunt.overseer.mobile.screens

import com.djaunt.overseer.mobile.api.SavedCommand

private val PARAMETER_PATTERN = Regex("""\{([^{}]+)\}""")
private val LINE_BREAKS = Regex("[\\r\\n]+")

/** The command's prompt with the user's answers in place of its parameters, as Overseer fills it in VS Code. */
fun filledPrompt(command: SavedCommand, valuesByParameter: Map<String, String>): String =
    PARAMETER_PATTERN.replace(command.prompt) { match ->
        valuesByParameter[match.groupValues[1].trim()].orEmpty().replace(LINE_BREAKS, " ").trim()
    }
