package com.djaunt.overseer.mobile

import android.app.Application

class OverseerMobileApp : Application() {
    lateinit var container: AppContainer
        private set

    override fun onCreate() {
        super.onCreate()
        container = AppContainer(this)
        container.followAppLifecycle()
    }
}
