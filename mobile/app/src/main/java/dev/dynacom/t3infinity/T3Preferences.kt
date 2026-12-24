package dev.dynacom.t3infinity

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject

data class NamedScope(
    val id: String,
    val name: String,
)

class T3Preferences(context: Context) {
    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun getServerUrl(): String? {
        val saved = NotificationRouting.normaliseServerUrl(prefs.getString(KEY_SERVER_URL, null))
        if (saved != null) return saved
        return NotificationRouting.normaliseServerUrl(BuildConfig.DEFAULT_SERVER_URL)
    }

    fun setServerUrl(rawUrl: String): String? {
        val normalised = NotificationRouting.normaliseServerUrl(rawUrl) ?: return null
        prefs.edit().putString(KEY_SERVER_URL, normalised).apply()
        return normalised
    }

    fun isBackgroundSyncEnabled(): Boolean = prefs.getBoolean(KEY_BG_SYNC, false)

    fun setBackgroundSyncEnabled(enabled: Boolean) {
        prefs.edit().putBoolean(KEY_BG_SYNC, enabled).apply()
    }

    fun getGroupMode(groupId: String): NotificationMode =
        NotificationMode.fromWire(prefs.getString("$PREFIX_GROUP_MODE$groupId", null))

    fun setGroupMode(groupId: String, mode: NotificationMode) {
        val editor = prefs.edit()
        if (mode == NotificationMode.INHERIT) {
            editor.remove("$PREFIX_GROUP_MODE$groupId")
        } else {
            editor.putString("$PREFIX_GROUP_MODE$groupId", mode.wireValue)
        }
        editor.apply()
    }

    fun getThreadMode(threadKey: String): NotificationMode =
        NotificationMode.fromWire(prefs.getString("$PREFIX_THREAD_MODE$threadKey", null))

    fun setThreadMode(threadKey: String, mode: NotificationMode) {
        val editor = prefs.edit()
        if (mode == NotificationMode.INHERIT) {
            editor.remove("$PREFIX_THREAD_MODE$threadKey")
        } else {
            editor.putString("$PREFIX_THREAD_MODE$threadKey", mode.wireValue)
        }
        editor.apply()
    }

    fun getKnownGroups(): List<NamedScope> = decodeScopes(prefs.getString(KEY_KNOWN_GROUPS, null))

    fun saveKnownGroups(groups: List<NamedScope>) {
        prefs.edit().putString(KEY_KNOWN_GROUPS, encodeScopes(groups.take(MAX_SCOPES))).apply()
    }

    fun getKnownThreads(): List<NamedScope> = decodeScopes(prefs.getString(KEY_KNOWN_THREADS, null))

    fun saveKnownThreads(threads: List<NamedScope>) {
        prefs.edit().putString(KEY_KNOWN_THREADS, encodeScopes(threads.take(MAX_SCOPES))).apply()
    }

    fun upsertKnownGroup(id: String, name: String) {
        if (id.isBlank() || name.isBlank()) return
        val map = LinkedHashMap<String, String>()
        for (item in getKnownGroups()) map[item.id] = item.name
        map[id] = name
        saveKnownGroups(map.entries.map { NamedScope(it.key, it.value) })
    }

    fun upsertKnownThread(key: String, title: String) {
        if (key.isBlank() || title.isBlank()) return
        val map = LinkedHashMap<String, String>()
        for (item in getKnownThreads()) map[item.id] = item.name
        map[key] = title
        saveKnownThreads(map.entries.map { NamedScope(it.key, it.value) })
    }

    private fun encodeScopes(scopes: List<NamedScope>): String {
        val arr = JSONArray()
        for (scope in scopes) {
            arr.put(JSONObject().put("id", scope.id).put("name", scope.name))
        }
        return arr.toString()
    }

    private fun decodeScopes(raw: String?): List<NamedScope> {
        if (raw.isNullOrBlank()) return emptyList()
        return runCatching {
            val arr = JSONArray(raw)
            buildList {
                for (i in 0 until arr.length()) {
                    val obj = arr.optJSONObject(i) ?: continue
                    val id = obj.optString("id").trim()
                    val name = obj.optString("name").trim()
                    if (id.isNotEmpty() && name.isNotEmpty()) {
                        add(NamedScope(id, name))
                    }
                }
            }
        }.getOrDefault(emptyList())
    }

    companion object {
        private const val PREFS_NAME = "t3_infinity_prefs"
        private const val KEY_SERVER_URL = "server_url"
        private const val KEY_BG_SYNC = "bg_sync_enabled"
        private const val KEY_KNOWN_GROUPS = "known_groups"
        private const val KEY_KNOWN_THREADS = "known_threads"
        private const val PREFIX_GROUP_MODE = "group_mode:"
        private const val PREFIX_THREAD_MODE = "thread_mode:"
        private const val MAX_SCOPES = 150
    }
}
