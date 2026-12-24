package dev.dynacom.t3infinity

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NotificationRoutingTest {
    @Test
    fun threadOverrideTakesPrecedenceOverGroupAndDefault() {
        val mutedByThread = NotificationRouting.resolveDecision(
            kind = NotificationKind.NEEDS_INPUT,
            threadKey = "hq0:t1",
            groupId = "games",
            threadMode = NotificationMode.MUTED,
            groupMode = NotificationMode.ALL,
        )
        assertFalse(mutedByThread.shouldNotify)
        assertEquals(NotificationMode.MUTED, mutedByThread.effectiveMode)

        val enabledByThread = NotificationRouting.resolveDecision(
            kind = NotificationKind.ACTIVITY,
            threadKey = "hq0:t1",
            groupId = "games",
            threadMode = NotificationMode.ALL,
            groupMode = NotificationMode.MUTED,
            hasDedicatedThreadChannel = true,
            hasDedicatedGroupChannel = true,
        )
        assertTrue(enabledByThread.shouldNotify)
        assertEquals(NotificationRouting.threadChannelId("hq0:t1"), enabledByThread.channelId)
    }

    @Test
    fun groupNeedsInputOnlyFiltersActivityAndUsesGroupChannel() {
        val activity = NotificationRouting.resolveDecision(
            kind = NotificationKind.ACTIVITY,
            threadKey = "hq0:t2",
            groupId = "orchestrators",
            threadMode = NotificationMode.INHERIT,
            groupMode = NotificationMode.NEEDS_INPUT_ONLY,
            hasDedicatedGroupChannel = true,
        )
        assertFalse(activity.shouldNotify)

        val needsInput = NotificationRouting.resolveDecision(
            kind = NotificationKind.NEEDS_INPUT,
            threadKey = "hq0:t2",
            groupId = "orchestrators",
            threadMode = NotificationMode.INHERIT,
            groupMode = NotificationMode.NEEDS_INPUT_ONLY,
            hasDedicatedGroupChannel = true,
        )
        assertTrue(needsInput.shouldNotify)
        assertEquals(NotificationRouting.groupChannelId("orchestrators"), needsInput.channelId)
    }

    @Test
    fun channelIdsAreSafeAndCollisionResistantForComplexT3Ids() {
        val a = NotificationRouting.threadChannelId("hq0:thread:delegated-task:command%3Amcp%3A1")
        val b = NotificationRouting.threadChannelId("hq0:thread:delegated-task:command%3Amcp%3A2")
        assertNotEquals(a, b)
        assertTrue(a.startsWith("t3_thread_"))
        assertTrue(a.matches(Regex("^[a-zA-Z0-9._-]+$")))
    }

    @Test
    fun serverUrlValidationAllowsHttpsAndLocalDevOnly() {
        assertEquals("https://code.dynacom.dev", NotificationRouting.normaliseServerUrl("https://code.dynacom.dev/"))
        assertEquals("http://10.0.2.2:3773", NotificationRouting.normaliseServerUrl("http://10.0.2.2:3773/"))
        assertNull(NotificationRouting.normaliseServerUrl("http://example.com"))
        assertNull(NotificationRouting.normaliseServerUrl("javascript:alert(1)"))
    }

    @Test
    fun originRuleExtractsExactSchemeHostAndPort() {
        assertEquals("https://code.dynacom.dev", NotificationRouting.originRule("https://code.dynacom.dev/some/path"))
        assertEquals("http://10.0.2.2:3773", NotificationRouting.originRule("http://10.0.2.2:3773/app"))
        assertNull(NotificationRouting.originRule("http://example.com"))
    }

    @Test
    fun originComparisonChecksSchemeHostAndEffectivePort() {
        assertTrue(NotificationRouting.isSameOrigin("https://code.dynacom.dev/foo", "https://code.dynacom.dev:443"))
        assertFalse(NotificationRouting.isSameOrigin("https://evil.example/foo", "https://code.dynacom.dev"))
        assertFalse(NotificationRouting.isSameOrigin("http://code.dynacom.dev/foo", "https://code.dynacom.dev"))
    }

    @Test
    fun deepLinkRoundTripHandlesEnvironmentThreadIdAndEncodedSlashes() {
        val uri = NotificationRouting.buildDeepLinkUri("hq0", "mcp:launch:abc123")
        val parsed = NotificationRouting.parseDeepLink(uri)
        assertEquals("hq0", parsed?.environmentId)
        assertEquals("mcp:launch:abc123", parsed?.threadId)
        assertEquals("hq0:mcp:launch:abc123", parsed?.threadKey)

        val slashUri = NotificationRouting.buildDeepLinkUri("hq0", "thread/with/slashes")
        val parsedSlash = NotificationRouting.parseDeepLink(slashUri)
        assertEquals("hq0", parsedSlash?.environmentId)
        assertEquals("thread/with/slashes", parsedSlash?.threadId)
        assertEquals("hq0:thread/with/slashes", parsedSlash?.threadKey)

        assertNull(NotificationRouting.parseDeepLink("https://evil.example/thread/a/b"))
        assertNull(NotificationRouting.parseDeepLink("t3infinity://other/a/b"))
    }

    @Test
    fun explicitJsonNullsDoNotBecomeLiteralNullStrings() {
        val raw = JSONObject(
            """
            {
              "type": "notify",
              "threadId": "t-123",
              "threadKey": "t-123",
              "environmentId": null,
              "groupId": null,
              "groupName": null,
              "title": "Build failed",
              "body": "Needs review",
              "kind": "approval"
            }
            """.trimIndent(),
        )
        val parsed = parseNotifyPayload(raw)
        assertNotNull(parsed)
        assertNull(parsed?.environmentId)
        assertNull(parsed?.groupId)
        assertNull(parsed?.groupName)
        assertEquals("t-123", parsed?.threadKey)
        assertEquals(NotificationKind.NEEDS_INPUT, parsed?.kind)
    }
}
