package dev.dynacom.t3infinity

import java.net.URI
import java.net.URLDecoder
import java.security.MessageDigest

enum class NotificationMode(val wireValue: String, val label: String) {
    INHERIT("inherit", "Inherit"),
    ALL("all", "All updates"),
    NEEDS_INPUT_ONLY("needs_input", "Needs input only"),
    MUTED("muted", "Muted");

    companion object {
        fun fromWire(value: String?): NotificationMode =
            entries.firstOrNull { it.wireValue == value } ?: INHERIT
    }
}

enum class NotificationKind(val wireValue: String) {
    NEEDS_INPUT("needs_input"),
    ACTIVITY("activity");

    companion object {
        fun fromWire(value: String?): NotificationKind =
            when (value?.trim()?.lowercase()) {
                "needs_input", "question", "approval", "input", "error" -> NEEDS_INPUT
                else -> ACTIVITY
            }
    }
}

data class NotificationDecision(
    val shouldNotify: Boolean,
    val channelId: String,
    val effectiveMode: NotificationMode,
)

data class DeepLinkTarget(
    val environmentId: String?,
    val threadId: String,
    val threadKey: String?,
)

object NotificationRouting {
    const val CHANNEL_GROUP_GROUPS = "t3_groups"
    const val CHANNEL_GROUP_THREADS = "t3_threads"
    const val CHANNEL_ALERTS = "t3_alerts"
    const val CHANNEL_ACTIVITY = "t3_activity"

    private val SAFE_ID_CHARS = Regex("[^a-zA-Z0-9._-]")
    private val LOCAL_HTTP_HOSTS = setOf("localhost", "127.0.0.1", "10.0.2.2")

    fun sanitizeKeyForChannel(prefix: String, rawId: String): String {
        val trimmed = rawId.trim()
        val slug = SAFE_ID_CHARS.replace(trimmed, "_").trim('_').take(28)
        val digest = sha256Hex(trimmed).take(12)
        return if (slug.isEmpty()) "${prefix}_$digest" else "${prefix}_${slug}_$digest"
    }

    fun groupChannelId(groupId: String): String = sanitizeKeyForChannel("t3_group", groupId)

    fun threadChannelId(threadKey: String): String = sanitizeKeyForChannel("t3_thread", threadKey)

    fun stableNotificationId(threadKey: String): Int {
        val bytes = MessageDigest.getInstance("SHA-256").digest(threadKey.toByteArray(Charsets.UTF_8))
        val value = ((bytes[0].toInt() and 0x7F) shl 24) or
            ((bytes[1].toInt() and 0xFF) shl 16) or
            ((bytes[2].toInt() and 0xFF) shl 8) or
            (bytes[3].toInt() and 0xFF)
        return if (value == 0 || value == 1001) 1002 else value
    }

    fun resolveDecision(
        kind: NotificationKind,
        threadKey: String?,
        groupId: String?,
        threadMode: NotificationMode,
        groupMode: NotificationMode,
        defaultMode: NotificationMode = NotificationMode.ALL,
        hasDedicatedThreadChannel: Boolean = false,
        hasDedicatedGroupChannel: Boolean = false,
    ): NotificationDecision {
        val effectiveMode = when {
            threadMode != NotificationMode.INHERIT -> threadMode
            groupMode != NotificationMode.INHERIT -> groupMode
            defaultMode != NotificationMode.INHERIT -> defaultMode
            else -> NotificationMode.ALL
        }

        val shouldNotify = when (effectiveMode) {
            NotificationMode.MUTED -> false
            NotificationMode.NEEDS_INPUT_ONLY -> kind == NotificationKind.NEEDS_INPUT
            NotificationMode.ALL, NotificationMode.INHERIT -> true
        }

        val channelId = when {
            hasDedicatedThreadChannel && !threadKey.isNullOrBlank() -> threadChannelId(threadKey)
            hasDedicatedGroupChannel && !groupId.isNullOrBlank() -> groupChannelId(groupId)
            kind == NotificationKind.NEEDS_INPUT -> CHANNEL_ALERTS
            else -> CHANNEL_ACTIVITY
        }

        return NotificationDecision(
            shouldNotify = shouldNotify,
            channelId = channelId,
            effectiveMode = effectiveMode,
        )
    }

    fun normaliseServerUrl(raw: String?): String? {
        val trimmed = raw?.trim().orEmpty()
        if (trimmed.isEmpty()) return null
        val uri = runCatching { URI(trimmed) }.getOrNull() ?: return null
        val scheme = uri.scheme?.lowercase() ?: return null
        val host = uri.host?.lowercase()?.takeIf { it.isNotBlank() } ?: return null
        if (scheme != "https" && !(scheme == "http" && host in LOCAL_HTTP_HOSTS)) {
            return null
        }
        val portPart = if (uri.port != -1) ":${uri.port}" else ""
        val path = uri.rawPath?.trimEnd('/').orEmpty()
        return "$scheme://$host$portPart$path"
    }

    fun originRule(serverUrl: String?): String? {
        val normalised = normaliseServerUrl(serverUrl) ?: return null
        val uri = runCatching { URI(normalised) }.getOrNull() ?: return null
        val scheme = uri.scheme?.lowercase() ?: return null
        val host = uri.host?.lowercase()?.takeIf { it.isNotBlank() } ?: return null
        val portPart = if (uri.port != -1) ":${uri.port}" else ""
        return "$scheme://$host$portPart"
    }

    fun isSameOrigin(candidateUrl: String?, serverUrl: String?): Boolean {
        val a = runCatching { URI(candidateUrl?.trim().orEmpty()) }.getOrNull() ?: return false
        val b = runCatching { URI(serverUrl?.trim().orEmpty()) }.getOrNull() ?: return false
        val aScheme = a.scheme?.lowercase() ?: return false
        val bScheme = b.scheme?.lowercase() ?: return false
        val aHost = a.host?.lowercase() ?: return false
        val bHost = b.host?.lowercase() ?: return false
        return aScheme == bScheme && aHost == bHost && effectivePort(a) == effectivePort(b)
    }

    fun parseDeepLink(rawUri: String?): DeepLinkTarget? {
        val trimmed = rawUri?.trim().orEmpty()
        if (trimmed.isEmpty()) return null
        val uri = runCatching { URI(trimmed) }.getOrNull() ?: return null
        if (uri.scheme?.lowercase() != "t3infinity") return null
        if (uri.host?.lowercase() != "thread") return null
        val rawSegments = uri.rawPath
            ?.split('/')
            ?.filter { it.isNotBlank() }
            .orEmpty()
        val segments = rawSegments.mapNotNull { seg ->
            runCatching { URLDecoder.decode(seg, "UTF-8") }.getOrNull()?.takeIf { it.isNotBlank() }
        }
        if (segments.size != rawSegments.size) return null
        return when (segments.size) {
            1 -> {
                val threadId = segments[0]
                DeepLinkTarget(environmentId = null, threadId = threadId, threadKey = threadId)
            }
            2 -> {
                val envId = segments[0]
                val threadId = segments[1]
                DeepLinkTarget(
                    environmentId = envId,
                    threadId = threadId,
                    threadKey = "$envId:$threadId",
                )
            }
            else -> null
        }
    }

    fun buildDeepLinkUri(environmentId: String?, threadId: String): String {
        val encodedThread = encodeSegment(threadId)
        return if (!environmentId.isNullOrBlank()) {
            "t3infinity://thread/${encodeSegment(environmentId)}/$encodedThread"
        } else {
            "t3infinity://thread/$encodedThread"
        }
    }

    private fun effectivePort(uri: URI): Int = when {
        uri.port != -1 -> uri.port
        uri.scheme.equals("https", ignoreCase = true) -> 443
        uri.scheme.equals("http", ignoreCase = true) -> 80
        else -> -1
    }

    private fun encodeSegment(value: String): String =
        java.net.URLEncoder.encode(value, "UTF-8").replace("+", "%20")

    private fun sha256Hex(value: String): String {
        val bytes = MessageDigest.getInstance("SHA-256").digest(value.toByteArray(Charsets.UTF_8))
        val sb = StringBuilder(bytes.size * 2)
        for (b in bytes) {
            sb.append(String.format("%02x", b))
        }
        return sb.toString()
    }
}
