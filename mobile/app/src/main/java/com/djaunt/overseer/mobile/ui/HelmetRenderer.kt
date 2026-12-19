package com.djaunt.overseer.mobile.ui

import android.content.res.AssetManager
import android.opengl.GLES30 as GL
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin

private const val SCALE = 1.8f
private const val DISTANCE = 10f

private fun pitch(angle: Float): FloatArray {
    val c = cos(angle)
    val s = sin(angle)
    return floatArrayOf(1f, 0f, 0f, 0f, c, s, 0f, -s, c)
}

private fun yaw(angle: Float): FloatArray {
    val c = cos(angle)
    val s = sin(angle)
    return floatArrayOf(c, 0f, -s, 0f, 1f, 0f, s, 0f, c)
}

private operator fun FloatArray.times(other: FloatArray) = FloatArray(other.size) { index ->
    val row = index % 3
    val col = index - row
    this[row] * other[col] + this[row + 3] * other[col + 1] + this[row + 6] * other[col + 2]
}

private class Program(assets: AssetManager, name: String) {
    val id = GL.glCreateProgram()

    init {
        fun attach(type: Int, extension: String) {
            val shader = GL.glCreateShader(type)
            val source = assets.open("helmet/$name.$extension").bufferedReader().use { it.readText() }
            GL.glShaderSource(shader, source)
            GL.glCompileShader(shader)
            GL.glAttachShader(id, shader)
            GL.glDeleteShader(shader)
        }
        attach(GL.GL_VERTEX_SHADER, "vert")
        attach(GL.GL_FRAGMENT_SHADER, "frag")
        GL.glLinkProgram(id)
        val status = IntArray(1)
        GL.glGetProgramiv(id, GL.GL_LINK_STATUS, status, 0)
        check(status[0] == GL.GL_TRUE) { GL.glGetProgramInfoLog(id) }
    }

    operator fun get(name: String) = GL.glGetUniformLocation(id, name)
}

private data class Plate(val vao: Int, val material: Int, val count: Int)

// The bundled model uses packed float triples and unsigned short indices.
private class HelmetMesh(assets: AssetManager) {
    val skull: List<Plate>
    val jaw: List<Plate>
    val hinge: FloatArray

    init {
        val bytes = assets.open("helmet.glb").use { it.readBytes() }
        val jsonSize = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).getInt(12)
        val model = JSONObject(String(bytes, 20, jsonSize, Charsets.UTF_8))
        val accessors = model.getJSONArray("accessors")
        val views = model.getJSONArray("bufferViews")
        val nodes = model.getJSONArray("nodes")
        val raw = ByteBuffer.allocateDirect(bytes.size).put(bytes)
        val handle = IntArray(1)

        fun upload(index: Int): Int {
            val accessor = accessors.getJSONObject(index)
            val view = views.getJSONObject(accessor.getInt("bufferView"))
            val target = view.getInt("target")
            raw.position(28 + jsonSize + view.getInt("byteOffset"))
            GL.glGenBuffers(1, handle, 0)
            GL.glBindBuffer(target, handle[0])
            GL.glBufferData(target, view.getInt("byteLength"), raw, GL.GL_STATIC_DRAW)
            return accessor.getInt("count")
        }

        fun plates(node: Int): List<Plate> {
            val mesh = nodes.getJSONObject(node).getInt("mesh")
            val primitives = model.getJSONArray("meshes").getJSONObject(mesh).getJSONArray("primitives")
            return List(primitives.length()) { index ->
                val primitive = primitives.getJSONObject(index)
                val attributes = primitive.getJSONObject("attributes")
                GL.glGenVertexArrays(1, handle, 0)
                val vao = handle[0]
                GL.glBindVertexArray(vao)
                listOf("POSITION", "NORMAL", "COLOR_0").forEachIndexed { location, attribute ->
                    upload(attributes.getInt(attribute))
                    GL.glEnableVertexAttribArray(location)
                    GL.glVertexAttribPointer(location, 3, GL.GL_FLOAT, false, 0, 0)
                }
                Plate(vao, primitive.getInt("material"), upload(primitive.getInt("indices")))
            }
        }
        skull = plates(0)
        jaw = plates(1)
        val translation = nodes.getJSONObject(1).getJSONArray("translation")
        hinge = FloatArray(3) { translation.getDouble(it).toFloat() }
        GL.glBindVertexArray(0)
    }
}

// Each EGL context owns its own buffers, programs and framebuffers.
internal class HelmetRenderer(assets: AssetManager, private val width: Int, private val height: Int) {
    private val paint = Program(assets, "paint")
    private val ink = Program(assets, "ink")
    private val mesh = HelmetMesh(assets)
    private val framebuffer = IntArray(1)
    private val origin = paint["origin"]
    private val model = paint["model"]
    private val material = paint["material"]
    private val focal = paint["focal"]
    private val samples = if (width * height <= 410_000) 2 else 1

    init {
        GL.glGenFramebuffers(1, framebuffer, 0)
        GL.glBindFramebuffer(GL.GL_FRAMEBUFFER, framebuffer[0])
        attach(GL.GL_TEXTURE0, GL.GL_COLOR_ATTACHMENT0, GL.GL_RGBA8)
        attach(GL.GL_TEXTURE1, GL.GL_DEPTH_ATTACHMENT, GL.GL_DEPTH_COMPONENT24)
        check(GL.glCheckFramebufferStatus(GL.GL_FRAMEBUFFER) == GL.GL_FRAMEBUFFER_COMPLETE)
        GL.glUseProgram(paint.id)
        GL.glUniform1f(paint["size"], SCALE)
        GL.glUseProgram(ink.id)
        GL.glUniform1i(ink["paint"], 0)
        GL.glUniform1i(ink["depth"], 1)
        GL.glUniform2f(ink["pixel"], 1f / width, 1f / height)
        GL.glUniform1f(ink["width"], maxOf(1.05f, min(width, height) * .0038f))
        GL.glUniform1f(ink["threshold"], .079f * SCALE)
    }

    private fun attach(unit: Int, attachment: Int, format: Int) {
        val texture = IntArray(1)
        GL.glGenTextures(1, texture, 0)
        GL.glActiveTexture(unit)
        GL.glBindTexture(GL.GL_TEXTURE_2D, texture[0])
        GL.glTexStorage2D(GL.GL_TEXTURE_2D, 1, format, width * samples, height * samples)
        GL.glTexParameteri(GL.GL_TEXTURE_2D, GL.GL_TEXTURE_MIN_FILTER, GL.GL_NEAREST)
        GL.glTexParameteri(GL.GL_TEXTURE_2D, GL.GL_TEXTURE_MAG_FILTER, GL.GL_NEAREST)
        GL.glTexParameteri(GL.GL_TEXTURE_2D, GL.GL_TEXTURE_WRAP_S, GL.GL_CLAMP_TO_EDGE)
        GL.glTexParameteri(GL.GL_TEXTURE_2D, GL.GL_TEXTURE_WRAP_T, GL.GL_CLAMP_TO_EDGE)
        GL.glFramebufferTexture2D(GL.GL_FRAMEBUFFER, attachment, GL.GL_TEXTURE_2D, texture[0], 0)
    }

    fun draw(head: Head, aspect: Float) {
        GL.glBindFramebuffer(GL.GL_FRAMEBUFFER, framebuffer[0])
        GL.glViewport(0, 0, width * samples, height * samples)
        GL.glEnable(GL.GL_DEPTH_TEST)
        GL.glClear(GL.GL_COLOR_BUFFER_BIT or GL.GL_DEPTH_BUFFER_BIT)
        GL.glUseProgram(paint.id)
        val lens = 4.4f * min(1f, aspect)
        GL.glUniform2f(focal, lens / aspect, lens)
        val rotation = pitch(head.pitch) * yaw(head.yaw)
        GL.glUniform3f(origin, head.x, head.y, -DISTANCE)
        drawPlates(mesh.skull, rotation)
        val hinge = rotation * mesh.hinge
        GL.glUniform3f(origin, head.x + SCALE * hinge[0], head.y + SCALE * hinge[1], SCALE * hinge[2] - DISTANCE)
        drawPlates(mesh.jaw, rotation * pitch(.47f * head.jaw.coerceIn(0f, 1f)))

        GL.glBindVertexArray(0)
        GL.glDisable(GL.GL_DEPTH_TEST)
        GL.glBindFramebuffer(GL.GL_FRAMEBUFFER, 0)
        GL.glViewport(0, 0, width, height)
        GL.glUseProgram(ink.id)
        GL.glDrawArrays(GL.GL_TRIANGLES, 0, 3)
    }

    private fun drawPlates(plates: List<Plate>, rotation: FloatArray) {
        GL.glUniformMatrix3fv(model, 1, false, rotation, 0)
        for (plate in plates) {
            GL.glBindVertexArray(plate.vao)
            GL.glUniform1i(material, plate.material)
            GL.glDrawElements(GL.GL_TRIANGLES, plate.count, GL.GL_UNSIGNED_SHORT, 0)
        }
    }
}
