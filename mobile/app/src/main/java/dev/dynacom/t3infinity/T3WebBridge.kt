package dev.dynacom.t3infinity

import android.content.Context
import android.content.Intent
import android.provider.Settings
import android.webkit.JavascriptInterface
import org.json.JSONArray
import org.json.JSONObject

class T3WebBridge(
    private val context: Context,
    private val prefs: T3Preferences,
    private val channels: NotificationChannelManager,
    private val getCurrentOriginUrl: () -> String?,
    private val onThemeColor: (hexColor: String, isDark: Boolean) -> Unit,
    private val onRequestNotificationPermission: () -> Unit,
) {
    private fun isOriginTrusted(): Boolean =
        NotificationRouting.isSameOrigin(getCurrentOriginUrl(), prefs.getServerUrl())

    @JavascriptInterface
    fun getPlatformInfo(): String {
        val obj = JSONObject()
            .put("platform", "android")
            .put("packageName", BuildConfig.APPLICATION_ID)
            .put("versionName", BuildConfig.VERSION_NAME)
            .put("versionCode", BuildConfig.VERSION_CODE)
            .put("backgroundSyncEnabled", prefs.isBackgroundSyncEnabled())
            .put("trustedOrigin", isOriginTrusted())
        return obj.toString()
    }

    @JavascriptInterface
    fun setThemeColor(hexColor: String?, isDark: Boolean) {
        if (!isOriginTrusted()) return
        val cleaned = hexColor?.trim().orEmpty()
        if (!HEX_COLOR.matches(cleaned)) return
        onThemeColor(cleaned, isDark)
    }

    @JavascriptInterface
    fun syncMetadata(payloadJson: String?) {
        if (!isOriginTrusted() || payloadJson.isNullOrBlank()) return
        runCatching {
            val obj = JSONObject(payloadJson)
            val groups = obj.optJSONArray("groups")
            if (groups != null) {
                val parsed = parseNamedScopes(groups)
                if (parsed.isNotEmpty()) prefs.saveKnownGroups(parsed)
            }
            val threads = obj.optJSONArray("threads")
            if (threads != null) {
                val parsed = parseNamedScopes(threads)
                if (parsed.isNotEmpty()) prefs.saveKnownThreads(parsed)
            }
        }
    }

    @JavascriptInterface
    fun notify(payloadJson: String?): Boolean {
        if (!isOriginTrusted() || payloadJson.isNullOrBlank()) return false
        return runCatching {
            val obj = JSONObject(payloadJson)
            val threadId = obj.optString("threadId").trim()
            val environmentId = obj.optString("environmentId").trim().ifEmpty { null }
            val threadKey = obj.optString("threadKey").trim().ifEmpty {
                if (environmentId != null && threadId.isNotEmpty()) "$environmentId:$threadId" else threadId
            }
            if (threadKey.isEmpty() || threadId.isEmpty()) return false

            val title = obj.optString("title").trim()
            val body = obj.optString("body").trim()
            val kind = NotificationKind.fromWire(obj.optString("kind"))
            val groupId = obj.optString("groupId").trim().ifEmpty { null }
            val groupName = obj.optString("groupName").trim().ifEmpty { null }

            channels.postThreadNotification(
                prefs = prefs,
                threadKey = threadKey,
                threadId = threadId,
                environmentId = environmentId,
                title = title,
                body = body,
                kind = kind,
                groupId = groupId,
                groupName = groupName,
            )
        }.getOrDefault(false)
    }

    @JavascriptInterface
    fun clearThreadNotifications(threadKey: String?) {
        if (!isOriginTrusted() || threadKey.isNullOrBlank()) return
        channels.clearThreadNotification(threadKey.trim())
    }

    @JavascriptInterface
    fun requestNotificationPermission() {
        if (!isOriginTrusted()) return
        onRequestNotificationPermission()
    }

    @JavascriptInterface
    fun openNotificationSettings(scopeType: String?, scopeId: String?, scopeName: String?) {
        if (!isOriginTrusted()) return
        val type = scopeType?.trim()?.lowercase().orEmpty()
        val id = scopeId?.trim().orEmpty()
        val name = scopeName?.trim().orEmpty()

        val intent = when {
            type == "group" && id.isNotEmpty() -> {
                val channelId = channels.ensureGroupChannel(id, name.ifEmpty { id })
                if (name.isNotEmpty()) prefs.upsertKnownGroup(id, name)
                Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).apply {
                    putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                    putExtra(Settings.EXTRA_CHANNEL_ID, channelId)
                }
            }
            type == "thread" && id.isNotEmpty() -> {
                val channelId = channels.ensureThreadChannel(id, name.ifEmpty { id })
                if (name.isNotEmpty()) prefs.upsertKnownThread(id, name)
                Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).apply {
                    putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                    putExtra(Settings.EXTRA_CHANNEL_ID, channelId)
                }
            }
            else -> Intent(context, NotificationSettingsActivity::class.java)
        }.apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
    }

    @JavascriptInterface
    fun setBackgroundSync(enabled: Boolean) {
        if (!isOriginTrusted()) return
        prefs.setBackgroundSyncEnabled(enabled)
        T3SyncForegroundService.syncState(context, enabled)
    }

    private fun parseNamedScopes(arr: JSONArray): List<NamedScope> = buildList {
        for (i in 0 until arr.length()) {
            val item = arr.optJSONObject(i) ?: continue
            val id = item.optString("id").trim()
            val name = item.optString("name").trim()
            if (id.isNotEmpty() && name.isNotEmpty()) {
                add(NamedScope(id, name))
            }
        }
    }

    companion object {
        private val HEX_COLOR = Regex("^#[0-9a-fA-F]{6}$")
    }
}
