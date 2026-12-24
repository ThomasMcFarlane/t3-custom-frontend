import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_EXPANDED_PANE_HEIGHT_RATIO,
  MIN_WIDGET_HEIGHT,
  OVERLAY_TOP_CLEARANCE_PX,
  WIDGET_PROTOCOL,
  WarmComposerEmbedLayer,
  buildWidgetContextMessage,
  computeWarmOverlayMaxHeight,
  createEmbedWidgetStateCache,
  createWarmEmbedHostRegistry,
  handleEmbedWidgetMessage,
} from "../src/composer-widget-slot.mjs";
import {
  getHostRightPanelBridge,
} from "../src/t3-composer-bridge.mjs";
import {
  isRightPanelAvailableForOrigin,
  registerRightPanelOpener,
  resetRightPanelDeepLinksForTests,
  resetRightPanelsCacheForTests,
  subscribeRightPanelAvailability,
} from "../src/right-panel-slot.mjs";

test("mo-wim6wi: computeWarmOverlayMaxHeight bounds by both 80% paneHeight and available space above composer", () => {
  // Plenty of space above placeholder -> bounded by 80% of paneHeight.
  assert.equal(
    computeWarmOverlayMaxHeight({ paneHeight: 900, placeholderBottom: 820, hostTop: 20 }),
    Math.floor(900 * MAX_EXPANDED_PANE_HEIGHT_RATIO),
  );

  // Tall composer shrinks available space below 80% -> bounded by (placeholderBottom - hostTop - clearance).
  assert.equal(
    computeWarmOverlayMaxHeight({ paneHeight: 900, placeholderBottom: 540, hostTop: 40 }),
    500 - OVERLAY_TOP_CLEARANCE_PX,
  );

  // Very tight space still respects MIN_WIDGET_HEIGHT floor.
  assert.equal(
    computeWarmOverlayMaxHeight({ paneHeight: 900, placeholderBottom: 55, hostTop: 40 }),
    MIN_WIDGET_HEIGHT,
  );

  // Unlaid-out / synthetic rect where placeholderBottom <= hostTop falls back to ratioMax.
  assert.equal(
    computeWarmOverlayMaxHeight({ paneHeight: 800, placeholderBottom: 0, hostTop: 0 }),
    640,
  );
});

test("mo-wim6wi: WarmComposerEmbedLayer publishes exact maxHeight on initial 0px load and stays stable across expand/minimise/reopen", () => {
  const defaultDef = {
    widgetId: "momento-questions",
    title: "Questions",
    url: "https://momento.example.test/embed/pinned-feed",
    height: 38,
    scopes: ["thread"],
  };
  const runtimeConfigStore = {
    subscribe: () => () => {},
    getSnapshot: () => [defaultDef],
  };
  const themeStore = { subscribe: () => () => {}, getSnapshot: () => "dark" };
  const embedStateCache = createEmbedWidgetStateCache();
  const warmEmbedRegistry = createWarmEmbedHostRegistry();
  warmEmbedRegistry.syncPanes([{ paneId: "root", chatKeys: ["hq0:t-1"] }]);
  warmEmbedRegistry.flushPaneMapping();

  const stateSlots = [];
  let hookIdx = 0;
  let pendingLayoutEffects = [];
  const fakeReact = {
    useState(init) {
      const idx = hookIdx++;
      if (!(idx in stateSlots)) stateSlots[idx] = typeof init === "function" ? init() : init;
      return [stateSlots[idx], (v) => { stateSlots[idx] = typeof v === "function" ? v(stateSlots[idx]) : v; }];
    },
    useRef(init) {
      const idx = hookIdx++;
      if (!(idx in stateSlots)) stateSlots[idx] = { current: init };
      return stateSlots[idx];
    },
    useCallback(fn) { return fn; },
    useEffect() {},
    useLayoutEffect(fn) { pendingLayoutEffects.push(fn); },
    useSyncExternalStore(_sub, getSnap) { return getSnap(); },
  };
  const jsx = (type, props, key) => ({ type, props, key });

  const paneHostEl = {
    getBoundingClientRect: () => ({ left: 0, top: 40, right: 900, bottom: 840, width: 900, height: 800 }),
  };
  const layerEl = {
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 900, bottom: 840, width: 900, height: 840 }),
  };

  function renderWithPlaceholder(pRect) {
    const placeholderEl = {
      isConnected: true,
      getBoundingClientRect: () => pRect,
      closest: (sel) => (sel === "[data-t3-split-chat]" ? paneHostEl : null),
    };
    const placeholders = new Map([["momento-questions", placeholderEl]]);
    warmEmbedRegistry.registerSlot("root", {
      chatKey: "hq0:t-1",
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread", theme: "dark" },
      widgets: [{ ...defaultDef, kind: "url", isDefault: true, origin: "https://momento.example.test" }],
      placeholders,
    });
    let itemTree;
    for (let pass = 0; pass < 3; pass++) {
      hookIdx = 0;
      pendingLayoutEffects = [];
      const paneTree = WarmComposerEmbedLayer({
        React: fakeReact,
        jsx,
        paneId: "root",
        chatKey: "hq0:t-1",
        paneVisible: true,
        modalOpen: false,
        box: { x: 0, y: 0, width: 100, height: 100 },
        warmEmbedRegistry,
        runtimeConfigStore,
        themeStore,
        embedStateCache,
      });
      if (paneTree.props.ref) paneTree.props.ref.current = layerEl;
      const child = paneTree.props.children[0];
      itemTree = child.type(child.props);
      for (const eff of pendingLayoutEffects) eff();
    }
    return itemTree;
  }

  // 1. Initial load: placeholder is 0px tall right above a tall composer (pBottom = 560, hTop = 40 -> 520 - 12 = 508px available, < 80% of 800 = 640px).
  const initial = renderWithPlaceholder({ left: 20, top: 560, right: 880, bottom: 560, width: 860, height: 0 });
  assert.equal(initial.props["data-visible"], "false");
  assert.equal(initial.props.children.props.maxHeight, 508);

  // 2. Question with images opens and requests 620px -> clamped to 508px with zero top clipPath.
  embedStateCache.set("hq0:t-1", "momento-questions", { visible: true, expanded: true, height: 620, collapsedHeight: 38 });
  const expanded = renderWithPlaceholder({ left: 20, top: 522, right: 880, bottom: 560, width: 860, height: 38 });
  assert.equal(expanded.props["data-visible"], "true");
  assert.equal(expanded.props.style.height, "508px");
  assert.equal(expanded.props.style.clipPath, undefined);
  assert.equal(expanded.props.children.props.maxHeight, 508);

  // 3. Minimise -> collapsed 38px, maxHeight remains 508.
  embedStateCache.set("hq0:t-1", "momento-questions", { visible: true, expanded: false, height: 38, collapsedHeight: 38 });
  const collapsed = renderWithPlaceholder({ left: 20, top: 522, right: 880, bottom: 560, width: 860, height: 38 });
  assert.equal(collapsed.props.style.height, "38px");
  assert.equal(collapsed.props.children.props.maxHeight, 508);

  // 4. Reopen -> exact same 508px height, zero jump or clip.
  embedStateCache.set("hq0:t-1", "momento-questions", { visible: true, expanded: true, height: 620, collapsedHeight: 38 });
  const reopened = renderWithPlaceholder({ left: 20, top: 522, right: 880, bottom: 560, width: 860, height: 38 });
  assert.equal(reopened.props.style.height, "508px");
  assert.equal(reopened.props.style.clipPath, undefined);
});

test("mo-wim6wi: buildWidgetContextMessage and handleEmbedWidgetMessage support rightPanelAvailable and t3:open_right_panel with strict origin/route checks", () => {
  const ctx = buildWidgetContextMessage({
    chatKey: "hq0:t-1",
    threadId: "t-1",
    rightPanelAvailable: true,
  });
  assert.equal(ctx.rightPanelAvailable, true);
  assert.equal(ctx.capabilities.rightPanel, true);

  const posted = [];
  const iframeWindow = {
    postMessage(payload, targetOrigin) {
      posted.push({ payload, targetOrigin });
    },
  };
  const openedCalls = [];
  const openRightPanel = ({ chatKey, href }) => {
    openedCalls.push({ chatKey, href });
    return true;
  };

  // Valid relative path opens right panel and posts ok ack.
  assert.equal(
    handleEmbedWidgetMessage(
      {
        source: iframeWindow,
        origin: "https://momento.example.test",
        data: {
          protocol: WIDGET_PROTOCOL,
          type: "t3:open_right_panel",
          requestId: "req-1",
          path: "/questions/moq-abc123",
        },
      },
      {
        iframeWindow,
        widgetOrigin: "https://momento.example.test",
        chatKey: "hq0:t-1",
        allowRightPanel: true,
        openRightPanel,
      },
    ),
    true,
  );
  assert.deepEqual(openedCalls, [{ chatKey: "hq0:t-1", href: "https://momento.example.test/questions/moq-abc123" }]);
  assert.deepEqual(posted.at(-1).payload, {
    protocol: WIDGET_PROTOCOL,
    type: "t3:open_right_panel_result",
    requestId: "req-1",
    ok: true,
  });

  // Cross-origin URL is rejected without calling opener.
  handleEmbedWidgetMessage(
    {
      source: iframeWindow,
      origin: "https://momento.example.test",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:open_right_panel",
        requestId: "req-2",
        url: "https://evil.example.test/questions/moq-abc123",
      },
    },
    {
      iframeWindow,
      widgetOrigin: "https://momento.example.test",
      chatKey: "hq0:t-1",
      allowRightPanel: true,
      openRightPanel,
    },
  );
  assert.equal(openedCalls.length, 1);
  assert.equal(posted.at(-1).payload.ok, false);
  assert.equal(posted.at(-1).payload.requestId, "req-2");

  // Protocol-relative //evil path is rejected.
  handleEmbedWidgetMessage(
    {
      source: iframeWindow,
      origin: "https://momento.example.test",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:open_right_panel",
        requestId: "req-3",
        path: "//evil.example.test/questions/moq-abc123",
      },
    },
    {
      iframeWindow,
      widgetOrigin: "https://momento.example.test",
      chatKey: "hq0:t-1",
      allowRightPanel: true,
      openRightPanel,
    },
  );
  assert.equal(openedCalls.length, 1);
  assert.equal(posted.at(-1).payload.ok, false);

  // Disallowed widget (allowRightPanel: false) is rejected.
  handleEmbedWidgetMessage(
    {
      source: iframeWindow,
      origin: "https://momento.example.test",
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:open_right_panel",
        requestId: "req-4",
        path: "/questions/moq-abc123",
      },
    },
    {
      iframeWindow,
      widgetOrigin: "https://momento.example.test",
      chatKey: "hq0:t-1",
      allowRightPanel: false,
      openRightPanel,
    },
  );
  assert.equal(openedCalls.length, 1);
  assert.equal(posted.at(-1).payload.ok, false);
});

test("mo-wim6wi: end-to-end right-panel bridge connects composer widget t3:open_right_panel to right-panel-slot opener", () => {
  const prevWindow = globalThis.window;
  resetRightPanelDeepLinksForTests();
  resetRightPanelsCacheForTests();
  try {
    globalThis.window = {
      __T3_INFINITY_CONFIG__: {
        rightPanels: [
          {
            id: "momento",
            title: "Momento",
            url: "https://momento.example.test/embed/panel",
          },
        ],
      },
    };

    const bridge = getHostRightPanelBridge();
    assert.ok(bridge, "right-panel-slot registers host right-panel bridge on import");
    assert.equal(
      isRightPanelAvailableForOrigin({ chatKey: "hq0:t-1", origin: "https://momento.example.test" }),
      false,
    );

    let availabilityNotifications = 0;
    const unsub = subscribeRightPanelAvailability(() => {
      availabilityNotifications += 1;
    });

    const openedPanels = [];
    const unregister = registerRightPanelOpener("hq0:t-1", (panel) => {
      openedPanels.push(panel.id);
      return true;
    }, { documentImpl: null });

    assert.equal(availabilityNotifications, 1);
    assert.equal(
      bridge.isAvailable({ chatKey: "hq0:t-1", origin: "https://momento.example.test" }),
      true,
    );
    assert.equal(
      bridge.isAvailable({ chatKey: "hq0:t-1", origin: "https://other.example.test" }),
      false,
    );

    const posted = [];
    const iframeWindow = {
      postMessage(payload, targetOrigin) {
        posted.push({ payload, targetOrigin });
      },
    };

    // Valid question deep-link opens the Momento right panel.
    handleEmbedWidgetMessage(
      {
        source: iframeWindow,
        origin: "https://momento.example.test",
        data: {
          protocol: WIDGET_PROTOCOL,
          type: "t3:open_right_panel",
          requestId: "rp-1",
          path: "/p/Org%2FRepo/questions/moq-xyz789",
        },
      },
      {
        iframeWindow,
        widgetOrigin: "https://momento.example.test",
        chatKey: "hq0:t-1",
        allowRightPanel: true,
      },
    );
    assert.deepEqual(openedPanels, ["momento"]);
    assert.equal(posted.at(-1).payload.ok, true);

    // Unsupported path (not a supported Momento deep link) is rejected.
    handleEmbedWidgetMessage(
      {
        source: iframeWindow,
        origin: "https://momento.example.test",
        data: {
          protocol: WIDGET_PROTOCOL,
          type: "t3:open_right_panel",
          requestId: "rp-2",
          path: "/admin/settings",
        },
      },
      {
        iframeWindow,
        widgetOrigin: "https://momento.example.test",
        chatKey: "hq0:t-1",
        allowRightPanel: true,
      },
    );
    assert.equal(openedPanels.length, 1);
    assert.equal(posted.at(-1).payload.ok, false);

    unregister();
    assert.equal(availabilityNotifications, 2);
    assert.equal(
      bridge.isAvailable({ chatKey: "hq0:t-1", origin: "https://momento.example.test" }),
      false,
    );
    unsub();
  } finally {
    resetRightPanelDeepLinksForTests();
    resetRightPanelsCacheForTests();
    globalThis.window = prevWindow;
  }
});
