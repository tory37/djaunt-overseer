package com.djaunt.overseer.mobile.ui

import android.content.Context
import android.content.res.AssetManager
import android.graphics.SurfaceTexture
import android.opengl.EGL14 as EGL
import android.os.Handler
import android.os.HandlerThread
import android.view.MotionEvent
import android.view.TextureView

internal data class HelmetFrame(val head: Head, val aspect: Float)

// Keep the buffer at the largest mock slot at 2x so glides never reallocate textures.
internal const val BUFFER_WIDTH = 456
internal const val BUFFER_HEIGHT = 400

internal class HelmetSurface @JvmOverloads constructor(context: Context, private val fallback: () -> Unit = {}) :
    TextureView(context), TextureView.SurfaceTextureListener {

    private var worker: DrawThread? = null
    private var latest: HelmetFrame? = null

    init {
        isOpaque = false
        isClickable = false
        isFocusable = false
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
        surfaceTextureListener = this
    }

    fun show(frame: HelmetFrame?) {
        if (frame == latest) return
        latest = frame
        worker?.submit(frame)
    }

    override fun dispatchTouchEvent(event: MotionEvent) = false

    override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) {
        worker = DrawThread(context.assets, surface) {
            post { if (surface === surfaceTexture) fallback() }
        }.also { it.submit(latest) }
    }

    override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean {
        worker?.close()
        worker = null
        return false
    }

    override fun onSurfaceTextureSizeChanged(surface: SurfaceTexture, width: Int, height: Int) = Unit
    override fun onSurfaceTextureUpdated(surface: SurfaceTexture) = Unit
}

private class DrawThread(
    private val assets: AssetManager,
    private val surface: SurfaceTexture,
    private val failed: () -> Unit,
) {
    private val thread = HandlerThread("Helmet").apply { start() }
    private val handler = Handler(thread.looper)
    private var session: EglSession? = null
    private var broken = false

    fun submit(frame: HelmetFrame?) {
        handler.removeCallbacksAndMessages(null)
        if (frame != null) handler.post {
            if (broken) return@post
            try {
                if (!draw(frame)) {
                    // A lost context invalidates every GL name, including the two shader programs.
                    session?.close()
                    session = null
                    check(draw(frame))
                }
            } catch (_: Exception) {
                broken = true
                failed()
            }
        }
    }

    private fun draw(frame: HelmetFrame): Boolean {
        val current = session ?: EglSession().also {
            session = it
            it.open(assets, surface)
        }
        return current.draw(frame)
    }

    fun close() {
        handler.removeCallbacksAndMessages(null)
        handler.post {
            session?.close()
            surface.release()
            thread.quitSafely()
        }
    }
}

private class EglSession {
    private val display = EGL.eglGetDisplay(EGL.EGL_DEFAULT_DISPLAY)
    private var context = EGL.EGL_NO_CONTEXT
    private var window = EGL.EGL_NO_SURFACE
    private lateinit var renderer: HelmetRenderer

    fun open(assets: AssetManager, texture: SurfaceTexture) {
        check(EGL.eglInitialize(display, null, 0, null, 0))
        val attributes = intArrayOf(
            EGL.EGL_RENDERABLE_TYPE, 0x0040, // EGL_OPENGL_ES3_BIT_KHR
            EGL.EGL_SURFACE_TYPE, EGL.EGL_WINDOW_BIT,
            EGL.EGL_RED_SIZE, 8, EGL.EGL_GREEN_SIZE, 8, EGL.EGL_BLUE_SIZE, 8, EGL.EGL_ALPHA_SIZE, 8,
            EGL.EGL_NONE,
        )
        val configs = arrayOfNulls<android.opengl.EGLConfig>(1)
        val count = IntArray(1)
        check(EGL.eglChooseConfig(display, attributes, 0, configs, 0, 1, count, 0) && count[0] == 1)
        val version = intArrayOf(EGL.EGL_CONTEXT_CLIENT_VERSION, 3, EGL.EGL_NONE)
        context = EGL.eglCreateContext(display, configs[0], EGL.EGL_NO_CONTEXT, version, 0)
        check(context != EGL.EGL_NO_CONTEXT)
        window = EGL.eglCreateWindowSurface(display, configs[0], texture, intArrayOf(EGL.EGL_NONE), 0)
        check(window != EGL.EGL_NO_SURFACE)
        check(EGL.eglMakeCurrent(display, window, window, context))
        renderer = HelmetRenderer(assets, BUFFER_WIDTH, BUFFER_HEIGHT)
    }

    fun draw(frame: HelmetFrame): Boolean {
        renderer.draw(frame.head, frame.aspect)
        return EGL.eglSwapBuffers(display, window)
    }

    fun close() {
        EGL.eglMakeCurrent(display, EGL.EGL_NO_SURFACE, EGL.EGL_NO_SURFACE, EGL.EGL_NO_CONTEXT)
        if (window != EGL.EGL_NO_SURFACE) EGL.eglDestroySurface(display, window)
        if (context != EGL.EGL_NO_CONTEXT) EGL.eglDestroyContext(display, context)
        EGL.eglReleaseThread()
        EGL.eglTerminate(display)
    }
}
