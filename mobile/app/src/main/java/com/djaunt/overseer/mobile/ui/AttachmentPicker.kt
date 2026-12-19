package com.djaunt.overseer.mobile.ui

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts.OpenMultipleDocuments
import androidx.activity.result.contract.ActivityResultContracts.PickMultipleVisualMedia
import androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import com.djaunt.overseer.mobile.connection.ContentFile
import com.djaunt.overseer.mobile.screens.ChatScreenModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun AttachmentPicker(model: ChatScreenModel, scope: CoroutineScope, visible: Boolean, dismiss: () -> Unit) {
    val resolver = LocalContext.current.applicationContext.contentResolver
    val picked: (List<Uri>) -> Unit = { uris ->
        if (uris.isNotEmpty()) scope.launch {
            val files = withContext(Dispatchers.IO) { uris.map { ContentFile.of(resolver, it) } }
            model.attach(files)
        }
    }
    // The chat's saveable state restores both launcher keys after the lock screen closes.
    val photos = rememberLauncherForActivityResult(remember { PickMultipleVisualMedia() }, picked)
    val files = rememberLauncherForActivityResult(remember { OpenMultipleDocuments() }, picked)
    if (visible) {
        Sheet("Attach files", dismiss) {
            CommandRow("photo", "Photos") {
                dismiss()
                photos.launch(PickVisualMediaRequest(PickVisualMedia.ImageAndVideo))
            }
            CommandRow("file", "Files") {
                dismiss()
                files.launch(arrayOf("*/*"))
            }
        }
    }
}
