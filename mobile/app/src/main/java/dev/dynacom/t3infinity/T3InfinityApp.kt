package dev.dynacom.t3infinity

import android.app.Application

class T3InfinityApp : Application() {
    override fun onCreate() {
        super.onCreate()
        NotificationChannelManager(this).ensureDefaultChannels()
    }
}
