import groovy.json.JsonSlurper
import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

// The publish script passes the version. Any other build gets 1, so it can never pass for an update.
val appVersionCode = providers.gradleProperty("overseerVersionCode").map(String::toInt).getOrElse(1)

// Made by scripts/create-signing-key.mjs, outside the repo. Without it, a release build is unsigned and a debug build still works.
val signingDir = file(System.getenv("OVERSEER_SIGNING_DIR") ?: "${System.getProperty("user.home")}/.overseer-mobile")
val savedSigning = Properties().apply {
    signingDir.resolve("signing.properties").takeIf { it.isFile }?.inputStream()?.use(::load)
}
val keystorePath: String? = System.getenv("OVERSEER_KEYSTORE") ?: savedSigning.getProperty("storeFile")?.let { signingDir.resolve(it).path }
val keystorePassword: String? = System.getenv("OVERSEER_KEYSTORE_PASSWORD") ?: savedSigning.getProperty("password")
val signingKeyAlias: String = System.getenv("OVERSEER_KEY_ALIAS") ?: savedSigning.getProperty("keyAlias") ?: "overseer-mobile"

// The Firebase project's app settings, downloaded from its console. They say where notifications come from. Without the file, the app has none.
fun firebaseSettings(appId: String): Map<String, String> {
    val file = signingDir.resolve("google-services.json").takeIf { it.isFile } ?: return emptyMap()
    val settings = JsonSlurper().parse(file) as Map<*, *>
    val project = settings["project_info"] as Map<*, *>
    val client = (settings["client"] as List<*>).map { it as Map<*, *> }.find {
        ((it["client_info"] as Map<*, *>)["android_client_info"] as Map<*, *>)["package_name"] == appId
    } ?: return emptyMap()
    return mapOf(
        "google_app_id" to (client["client_info"] as Map<*, *>)["mobilesdk_app_id"] as String,
        "google_api_key" to ((client["api_key"] as List<*>).first() as Map<*, *>)["current_key"] as String,
        "gcm_defaultSenderId" to project["project_number"] as String,
        "project_id" to project["project_id"] as String,
    )
}

android {
    namespace = "com.djaunt.overseer.mobile"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.djaunt.overseer.mobile"
        minSdk = 30
        targetSdk = 36
        versionCode = appVersionCode
        versionName = "1.0.$appVersionCode"
    }

    signingConfigs {
        if (keystorePath != null && keystorePassword != null) {
            create("release") {
                storeFile = file(keystorePath)
                storePassword = keystorePassword
                keyAlias = signingKeyAlias
                keyPassword = keystorePassword
            }
        }
    }

    buildTypes {
        debug {
            // Another app to Android, so a test build never replaces the real one or its pairings.
            applicationIdSuffix = ".debug"
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.findByName("release")
            firebaseSettings("com.djaunt.overseer.mobile").forEach { (name, value) -> resValue("string", name, value) }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
    }

    testOptions {
        unitTests {
            isIncludeAndroidResources = true
            all {
                val repoDir = rootProject.projectDir.parentFile
                it.systemProperty("overseer.repo", repoDir.path)
                it.systemProperty("roborazzi.test.record", "true")
                it.inputs.dir(repoDir.resolve("host/test/fixtures/phone")).withPropertyName("sharedFixtures").withPathSensitivity(PathSensitivity.RELATIVE)
                it.inputs.dir(repoDir.resolve("host/src")).withPropertyName("hostSource").withPathSensitivity(PathSensitivity.RELATIVE)
                it.inputs.file(repoDir.resolve("mobile-design/tokens.json")).withPropertyName("designTokens").withPathSensitivity(PathSensitivity.RELATIVE)
            }
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
        optIn.add("kotlinx.coroutines.ExperimentalCoroutinesApi")
        optIn.add("kotlinx.serialization.ExperimentalSerializationApi")
    }
}

val copyHelmet by tasks.registering(Sync::class) {
    from(rootProject.file("../media/helmet/helmet.glb"))
    into(layout.buildDirectory.dir("generated/helmet"))
}
android.sourceSets["main"].assets.srcDir(copyHelmet)
tasks.named("preBuild").configure { dependsOn(copyHelmet) }

dependencies {
    implementation(libs.commonmark.core)
    implementation(libs.commonmark.tables)
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.lifecycle.process)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.camera.camera2)
    implementation(libs.androidx.camera.lifecycle)
    implementation(libs.androidx.camera.view)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.okhttp)
    implementation(libs.zxing.core)
    implementation(libs.firebase.messaging)
    debugImplementation(libs.androidx.compose.ui.tooling)
    debugImplementation(libs.androidx.compose.ui.test.manifest)

    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation(libs.robolectric)
    testImplementation(libs.roborazzi)
    testImplementation(libs.roborazzi.compose)
    testImplementation(libs.androidx.test.core)
    testImplementation(platform(libs.androidx.compose.bom))
    testImplementation(libs.androidx.compose.ui.test.junit4)
    testImplementation(libs.okhttp.mockwebserver)
}
