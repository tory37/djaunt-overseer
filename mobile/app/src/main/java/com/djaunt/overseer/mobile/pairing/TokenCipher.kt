package com.djaunt.overseer.mobile.pairing

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import com.djaunt.overseer.mobile.api.AccessToken
import java.security.KeyStore
import java.util.Base64
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private const val KEYSTORE = "AndroidKeyStore"
private const val KEY_ALIAS = "phone-tokens"
private const val KEY_BITS = 256
private const val TAG_BITS = 128
private const val IV_BYTES = 12
private const val TRANSFORMATION = "AES/GCM/NoPadding"

/** Encrypts each token for one computer's record, so a token moved to another record can't be read. */
class TokenCipher(private val key: () -> SecretKey = ::keystoreKey) {
    fun encrypt(token: AccessToken, pcId: String): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key())
        cipher.updateAAD(pcId.toByteArray())
        return Base64.getEncoder().encodeToString(cipher.iv + cipher.doFinal(token.value.toByteArray()))
    }

    /** Null when the key is gone or the text was changed. The phone then has to pair again. Throws when Android's keystore fails. */
    fun decrypt(encrypted: String, pcId: String): AccessToken? = try {
        val bytes = Base64.getDecoder().decode(encrypted)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(TAG_BITS, bytes, 0, IV_BYTES))
        cipher.updateAAD(pcId.toByteArray())
        AccessToken(String(cipher.doFinal(bytes, IV_BYTES, bytes.size - IV_BYTES)))
    } catch (_: AEADBadTagException) {
        null
    } catch (_: KeyPermanentlyInvalidatedException) {
        null
    } catch (_: IllegalArgumentException) {
        null
    }
}

private fun keystoreKey(): SecretKey {
    val keyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }
    (keyStore.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
    val purposes = KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
    val spec = KeyGenParameterSpec.Builder(KEY_ALIAS, purposes)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(KEY_BITS)
        .build()
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE).apply { init(spec) }.generateKey()
}
