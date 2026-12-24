package dev.dynacom.t3infinity

import android.content.Context
import android.content.Intent
import android.provider.Settings
import org.json.JSONArray
import org.json.JSONObject

internal fun JSONObject.optNonBlankString(name: String): String? {
    if (!has(name) || isNull(name)) return null
    val raw = opt(name) as? String ?: return null
    return raw.trim().ifEmpty { null }
}

internal data class ParsedNotifyPayload(
    val threadKey: String,
    val threadId: String,
    val environmentId: String?,
    val title: String,
    val body: String,
    val kind: NotificationKind,
    val groupId: String?,
    val groupName: String?,
)

internal fun parseNotifyPayload(obj: JSONObject): ParsedNotifyPayload? {
    val threadId = obj.optNonBlankString("threadId") ?: return null
    val environmentId = obj.optNonBlankString("environmentId")
    val threadKey = obj.optNonBlankString("threadKey")
        ?: if (environmentId != null) "$environmentId:$threadId" else threadId
    if (threadKey.isEmpty()) return null
    return ParsedNotifyPayload(
        threadKey = threadKey,
        threadId = threadId,
        environmentId = environmentId,
        title = obj.optNonBlankString("title").orEmpty(),
        body = obj.optNonBlankString("body").orEmpty(),
        kind = NotificationKind.fromWire(obj.optNonBlankString("kind")),
        groupId = obj.optNonBlankString("groupId"),
        groupName = obj.optNonBlankString("groupName"),
    )
}

class T3WebBridge(
    private val context: Context,
    private val prefs: T3Preferences,
    private val channels: NotificationChannelManager,
    private val onThemeColor: (hexColor: String, isDark: Boolean) -> Unit,
    private val onRequestNotificationPermission: () -> Unit,
    private val onBridgeReady: () -> Unit,
) {
    fun handleWebMessage(rawData: String?, sourceOrigin: String?, isMainFrame: Boolean): Boolean {
        if (!isMainFrame) return false
        if (!NotificationRouting.isSameOrigin(sourceOrigin, prefs.getServerUrl())) return false
        if (rawData.isNullOrBlank()) return false

        val obj = runCatching { JSONObject(rawData) }.getOrNull() ?: return false
        return when (obj.optNonBlankString("type")) {
            "bridge_ready" -> {
                onBridgeReady()
                true
            }
            "set_theme_color" -> {
                val hex = obj.optNonBlankString("hexColor") ?: return false
                if (!HEX_COLOR.matches(hex)) return false
                val isDark = obj.optBoolean("isDark", true)
                onThemeColor(hex, isDark)
                true
            }
            "sync_metadata" -> {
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
                true
            }
            "notify" -> {
                val payload = parseNotifyPayload(obj) ?: return false
                channels.postThreadNotification(
                    prefs = prefs,
                    threadKey = payload.threadKey,
                    threadId = payload.threadId,
                    environmentId = payload.environmentId,
                    title = payload.title,
                    body = payload.body,
                    kind = payload.kind,
                    groupId = payload.groupId,
                    groupName = payload.groupName,
                )
            }
            "clear_thread_notifications" -> {
                val threadKey = obj.optNonBlankString("threadKey") ?: return false
                channels.clearThreadNotification(threadKey)
                true
            }
            "request_notification_permission" -> {
                onRequestNotificationPermission()
                true
            }
            "open_notification_settings" -> {
                openNotificationSettings(
                    scopeType = obj.optNonBlankString("scopeType"),
                    scopeId = obj.optNonBlankString("scopeId"),
                    scopeName = obj.optNonBlankString("scopeName"),
                )
                true
            }
            else -> false
        }
    }

    private fun openNotificationSettings(scopeType: String?, scopeId: String?, scopeName: String?) {
        val type = scopeType?.lowercase().orEmpty()
        val id = scopeId.orEmpty()
        val name = scopeName.orEmpty()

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

    private fun parseNamedScopes(arr: JSONArray): List<NamedScope> = buildList {
        for (i in 0 until arr.length()) {
            val item = arr.optJSONObject(i) ?: continue
            val id = item.optNonBlankString("id") ?: continue
            val name = item.optNonBlankString("name") ?: continue
            add(NamedScope(id, name))
        }
    }

    companion object {
        private val HEX_COLOR = Regex("^#[0-9a-fA-F]{6}$")
    }
}
