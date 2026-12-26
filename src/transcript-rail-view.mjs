// Layer 2: Portable DOM renderer for the Ergon v6 left scroll-rail and project-icon timeline.
// Zero T3, React, or Momento dependencies.

import {
  MIN_RAIL_PANE_WIDTH,
  SRC_STATE_LABELS,
  SRC_STEP,
  clampIndex,
  compactText,
  computeIconPositions,
  generateMonogramSvg,
  isSafeIconUrl,
} from "./transcript-rail-core.mjs";

const TOUCH_DRAG_THRESHOLD_PX = 3;

function railModelsEqual(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  if (
    a.intervals !== b.intervals
    || a.naturalHeight !== b.naturalHeight
    || a.turns.length !== b.turns.length
    || a.srcTurns.length !== b.srcTurns.length
  ) {
    return false;
  }
  for (let i = 0; i < a.turns.length; i++) {
    const ta = a.turns[i];
    const tb = b.turns[i];
    if (
      ta.id !== tb.id
      || ta.rowIndex !== tb.rowIndex
      || ta.user !== tb.user
      || ta.projectAnchor !== tb.projectAnchor
      || ta.title !== tb.title
      || ta.reply !== tb.reply
      || Boolean(ta.source) !== Boolean(tb.source)
    ) {
      return false;
    }
    if (ta.source && tb.source) {
      if (
        ta.source.sourceId !== tb.source.sourceId
        || ta.source.label !== tb.source.label
        || ta.source.state !== tb.source.state
        || ta.source.summary !== tb.source.summary
        || ta.source.timestamp !== tb.source.timestamp
        || Boolean(ta.source.isLatest) !== Boolean(tb.source.isLatest)
        || (ta.source.iconUrl ?? null) !== (tb.source.iconUrl ?? null)
      ) {
        return false;
      }
    }
  }
  return true;
}

function buildTickAriaLabel(turn) {
  const excerpt = compactText(turn.source?.summary || turn.title, 140);
  let prefix;
  if (turn.source) {
    const stateText = (SRC_STATE_LABELS[turn.source.state] ?? SRC_STATE_LABELS.seen).toLowerCase();
    prefix = `${turn.source.label || turn.source.sourceId}, ${stateText}: `;
  } else if (turn.projectAnchor) {
    prefix = "Jump to conversation: ";
  } else {
    prefix = "Jump to message: ";
  }
  return `${prefix}${excerpt || "User message"}`;
}

function defaultRenderIcon(turn, documentImpl) {
  const src = turn.source;
  if (src?.iconUrl && isSafeIconUrl(src.iconUrl)) {
    const img = documentImpl.createElement("img");
    img.src = src.iconUrl;
    img.alt = "";
    img.width = 16;
    img.height = 16;
    img.decoding = "async";
    img.addEventListener(
      "error",
      () => {
        const wrapper = img.parentElement;
        if (!wrapper) return;
        const fallback = documentImpl.createElement("span");
        fallback.innerHTML = generateMonogramSvg(src.label, 16);
        const svg = fallback.firstElementChild;
        if (svg) img.replaceWith(svg);
      },
      { once: true },
    );
    return img;
  }
  const holder = documentImpl.createElement("span");
  holder.innerHTML = generateMonogramSvg(src?.label ?? "", 16);
  return holder.firstElementChild;
}

/**
 * Create a portable Ergon v6 scroll-rail controller mounted inside `container`.
 *
 * @param {{
 *   container: HTMLElement,
 *   documentImpl?: Document,
 *   windowImpl?: Window,
 *   minPaneWidth?: number,
 *   onJump?: (turnIndex: number, turn: object) => void,
 *   onWheel?: (event: WheelEvent) => void,
 *   onUserMove?: () => void,
 *   renderIcon?: (turn: object, documentImpl: Document) => HTMLElement | null,
 * }} options
 */
export function createTranscriptRailView({
  container,
  documentImpl = container?.ownerDocument ?? globalThis.document ?? null,
  windowImpl = documentImpl?.defaultView ?? globalThis.window ?? null,
  minPaneWidth = MIN_RAIL_PANE_WIDTH,
  onJump = null,
  onWheel = null,
  onUserMove = null,
  renderIcon = null,
} = {}) {
  if (!container || !documentImpl) {
    throw new Error("createTranscriptRailView requires a mounted container element");
  }

  const rail = documentImpl.createElement("div");
  rail.className = "tl-rail";
  rail.setAttribute("role", "group");
  rail.setAttribute("aria-label", "Conversation timeline");
  rail.hidden = true;

  const marks = documentImpl.createElement("div");
  marks.className = "tl-marks";
  rail.append(marks);

  const preview = documentImpl.createElement("div");
  preview.className = "tl-pop";
  preview.hidden = true;
  preview.setAttribute("aria-hidden", "true");

  const previewTitle = documentImpl.createElement("div");
  previewTitle.className = "tl-pop-head";
  const previewMeta = documentImpl.createElement("div");
  previewMeta.className = "tl-pop-meta";
  previewMeta.hidden = true;
  const previewText = documentImpl.createElement("div");
  previewText.className = "tl-pop-text";
  previewText.hidden = true;
  preview.append(previewTitle, previewMeta, previewText);
  rail.append(preview);

  container.append(rail);

  let model = { turns: [], intervals: 0, srcTurns: [], naturalHeight: 0 };
  let ticks = [];
  let srcIcons = [];
  const srcIconEntries = new Map();
  let activeIndex = -1;
  let bandStart = 0;
  let bandEnd = -1;
  let previewIndex = -1;
  let drag = null;
  let isPointerHovered = false;
  let isFocusWithin = false;
  let paneWidth = container.getBoundingClientRect?.().width ?? 0;
  let destroyed = false;

  function isRevealed() {
    return isPointerHovered || isFocusWithin || Boolean(drag?.moved);
  }

  function isIconVisible(turn) {
    return turn?.source?.state === "needs" || isRevealed();
  }

  function syncHoverState() {
    const revealed = isRailVisible() && isRevealed();
    rail.classList.toggle("is-hovered", revealed);
    rail.dataset.hovered = revealed ? "true" : "false";
    container.dataset.t3RailHovered = revealed ? "true" : "false";
    for (let i = 0; i < model.srcTurns.length; i++) {
      const icon = srcIcons[i];
      if (icon) {
        icon.dataset.visible = isIconVisible(model.srcTurns[i]) ? "true" : "false";
      }
    }
  }

  function isRailVisible() {
    return !destroyed && paneWidth >= minPaneWidth && model.turns.length >= 2;
  }

  function updateVisibility() {
    const visible = isRailVisible();
    const hasNeeds = model.srcTurns.some((t) => t.source?.state === "needs");
    rail.hidden = !visible;
    rail.classList.toggle("has-icons", model.srcTurns.length > 0);
    rail.classList.toggle("has-needs-icons", hasNeeds);
    rail.dataset.hasNeedsIcons = hasNeeds ? "true" : "false";
    if (!visible) {
      isPointerHovered = false;
      isFocusWithin = false;
      showPreview(-1);
    }
    syncHoverState();
    container.dataset.t3RailVisible = visible ? "true" : "false";
    container.dataset.t3RailHasIcons = visible && model.srcTurns.length > 0 ? "true" : "false";
    if (visible && srcIcons.length > 0) {
      placeSrcIcons();
    }
  }

  function placeSrcIcons() {
    if (srcIcons.length === 0 || model.intervals <= 0) return;
    const h = marks.getBoundingClientRect().height;
    if (h <= 0) return;
    const positions = computeIconPositions(
      model.srcTurns.map((t) => t.index),
      model.intervals,
      h,
      SRC_STEP,
    );
    for (let i = 0; i < srcIcons.length; i++) {
      const nextTop = `${positions[i]}px`;
      if (srcIcons[i].style.top !== nextTop) {
        srcIcons[i].style.top = nextTop;
      }
    }
  }

  function showPreview(index, { force = false } = {}) {
    const intervals = model.intervals;
    if (!force && previewIndex === index) return;
    if (previewIndex >= 0) {
      for (
        let i = Math.max(0, previewIndex - 2);
        i <= Math.min(intervals, previewIndex + 2);
        i++
      ) {
        if (ticks[i]) delete ticks[i].dataset.previewDistance;
      }
    }
    previewIndex = index;
    preview.hidden = index < 0 || !model.turns[index];
    if (index < 0 || !model.turns[index]) {
      preview.dataset.state = "";
      return;
    }

    for (let i = Math.max(0, index - 2); i <= Math.min(intervals, index + 2); i++) {
      if (ticks[i]) ticks[i].dataset.previewDistance = String(Math.abs(i - index));
    }

    const turn = model.turns[index];
    const offset = intervals > 0 ? index / intervals - 0.5 : 0;
    preview.style.setProperty("--tl-preview-offset", String(offset));

    if (turn.source) {
      const state = turn.source.state || "seen";
      preview.dataset.state = state;
      previewTitle.textContent = turn.source.label || turn.source.sourceId;
      const stateLabel = SRC_STATE_LABELS[state] ?? SRC_STATE_LABELS.seen;
      previewMeta.textContent = turn.source.timestamp
        ? `${stateLabel} · ${turn.source.timestamp}`
        : stateLabel;
      previewMeta.hidden = false;
      previewText.textContent = turn.source.summary || "";
      previewText.hidden = !previewText.textContent;
      return;
    }

    preview.dataset.state = "";
    previewMeta.hidden = true;
    previewTitle.textContent = compactText(turn.title, 180) || "User message";
    previewText.textContent = compactText(turn.reply, 260);
    previewText.hidden = !previewText.textContent;
  }

  function triggerJump(index) {
    if (index < 0 || index >= model.turns.length) return;
    onUserMove?.();
    onJump?.(index, model.turns[index]);
  }

  function indexFromPointer(event) {
    const bounds = marks.getBoundingClientRect();
    if (bounds.height <= 0 || model.intervals <= 0) return 0;
    const ratio = (event.clientY - bounds.top) / bounds.height;
    return clampIndex(Math.round(ratio * model.intervals), model.intervals);
  }

  function handleMouseDown(event) {
    event.preventDefault();
  }

  function handlePointerEnter(event) {
    if (event.pointerType === "touch") return;
    isPointerHovered = true;
    syncHoverState();
  }

  function handleFocusIn() {
    isFocusWithin = true;
    syncHoverState();
  }

  function handleFocusOut(event) {
    if (!marks.contains(event.relatedTarget)) {
      isFocusWithin = false;
      syncHoverState();
      showPreview(-1);
    }
  }

  function handlePointerLeave() {
    isPointerHovered = false;
    syncHoverState();
    if (!drag?.moved) showPreview(-1);
  }

  function clearDrag() {
    if (!drag) return;
    drag = null;
    container.classList.remove("is-timeline-scrubbing");
  }

  function handlePointerDown(event) {
    if (event.pointerType !== "touch" || !event.isPrimary) return;
    const targetTick = event.target?.closest?.(".tl-tick");
    if (!targetTick) return;
    drag = {
      id: event.pointerId,
      y: event.clientY,
      moved: false,
      lastIndex: -1,
      target: targetTick,
    };
    targetTick.setPointerCapture?.(event.pointerId);
    container.classList.add("is-timeline-scrubbing");
  }

  function handlePointerMove(event) {
    if (event.pointerType !== "touch") {
      const icon = event.target?.closest?.(".tl-src");
      if (event.buttons === 0) {
        showPreview(icon ? Number(icon.dataset.index) : indexFromPointer(event));
      }
      return;
    }
    if (!drag || event.pointerId !== drag.id) return;
    if (!drag.moved && Math.abs(event.clientY - drag.y) < TOUCH_DRAG_THRESHOLD_PX) return;
    drag.moved = true;
    syncHoverState();
    const idx = indexFromPointer(event);
    if (drag.lastIndex !== idx) {
      drag.lastIndex = idx;
      triggerJump(idx);
    }
    showPreview(idx);
  }

  function finishDrag(event) {
    if (!drag || event.pointerId !== drag.id) return;
    if (drag.moved && event.type === "pointerup") {
      const suppress = (click) => {
        if (click.detail) {
          click.preventDefault();
          click.stopImmediatePropagation();
        }
      };
      marks.addEventListener("click", suppress, { capture: true, once: true });
      windowImpl?.setTimeout?.(() => marks.removeEventListener("click", suppress, true), 350);
    }
    clearDrag();
    syncHoverState();
    showPreview(-1);
  }

  function handleWheel(event) {
    if (event.ctrlKey || !event.deltaY) return;
    event.preventDefault();
    onUserMove?.();
    onWheel?.(event);
  }

  marks.addEventListener("mousedown", handleMouseDown);
  marks.addEventListener("focusin", handleFocusIn);
  marks.addEventListener("focusout", handleFocusOut);
  marks.addEventListener("pointerenter", handlePointerEnter);
  marks.addEventListener("pointerleave", handlePointerLeave);
  marks.addEventListener("pointerdown", handlePointerDown);
  marks.addEventListener("pointermove", handlePointerMove);
  marks.addEventListener("pointerup", finishDrag);
  marks.addEventListener("pointercancel", finishDrag);
  marks.addEventListener("lostpointercapture", finishDrag);
  marks.addEventListener("wheel", handleWheel, { passive: false });

  let resizeObserver = null;
  const ResizeObserverCtor = windowImpl?.ResizeObserver ?? globalThis.ResizeObserver;
  if (typeof ResizeObserverCtor === "function") {
    resizeObserver = new ResizeObserverCtor((entries) => {
      for (const entry of entries) {
        if (entry.target === container) {
          paneWidth = entry.contentRect?.width ?? container.getBoundingClientRect().width;
          updateVisibility();
        } else if (entry.target === marks) {
          placeSrcIcons();
        }
      }
    });
    resizeObserver.observe(container);
    resizeObserver.observe(marks);
  }

  function setModel(nextModel) {
    if (destroyed) return;
    const resolvedModel = nextModel ?? { turns: [], intervals: 0, srcTurns: [], naturalHeight: 0 };
    if (railModelsEqual(model, resolvedModel)) {
      model = resolvedModel;
      return;
    }
    const prevModel = model;
    const restoreFocusIndex = rail.contains(documentImpl.activeElement) ? activeIndex : -1;

    model = resolvedModel;
    const { turns, intervals, srcTurns, naturalHeight } = model;
    rail.style.setProperty("--tl-natural-height", `${naturalHeight}px`);
    marks.style.setProperty("--tl-intervals", String(Math.max(1, intervals)));

    if (turns.length < 2) {
      clearDrag();
      isFocusWithin = false;
      showPreview(-1);
      for (const tick of ticks) tick.remove();
      for (const entry of srcIconEntries.values()) entry.el.remove();
      srcIconEntries.clear();
      ticks = [];
      srcIcons = [];
      activeIndex = -1;
      bandStart = 0;
      bandEnd = -1;
      updateVisibility();
      return;
    }

    const sameTickStructure =
      ticks.length === turns.length
      && prevModel.turns.length === turns.length
      && turns.every((turn, idx) => prevModel.turns[idx]?.id === turn.id);

    if (sameTickStructure) {
      for (let index = 0; index < turns.length; index++) {
        const turn = turns[index];
        const button = ticks[index];
        const nextClass = "tl-tick" + (turn.user ? " is-user" : "") + (turn.source ? " has-src" : "") + (index === activeIndex ? " is-active" : "");
        if (button.className !== nextClass) button.className = nextClass;
        const nextLabel = buildTickAriaLabel(turn);
        if (button.getAttribute("aria-label") !== nextLabel) {
          button.setAttribute("aria-label", nextLabel);
        }
      }
      if (previewIndex >= turns.length) {
        showPreview(-1);
      } else if (previewIndex >= 0) {
        showPreview(previewIndex, { force: true });
      }
    } else {
      clearDrag();
      showPreview(-1);
      for (const tick of ticks) tick.remove();
      ticks = [];
      activeIndex = -1;
      bandStart = 0;
      bandEnd = -1;

      const firstIconEl = srcIconEntries.size > 0
        ? (marks.querySelector?.(".tl-src") ?? null)
        : null;
      ticks = turns.map((turn, index) => {
        const button = documentImpl.createElement("button");
        button.type = "button";
        button.className = "tl-tick" + (turn.user ? " is-user" : "") + (turn.source ? " has-src" : "");
        button.tabIndex = -1;
        button.dataset.inView = "false";
        button.style.setProperty("--tl-position", `${(100 * index) / intervals}%`);
        button.setAttribute("aria-label", buildTickAriaLabel(turn));

        const strip = documentImpl.createElement("span");
        strip.className = "tl-strip";
        strip.setAttribute("aria-hidden", "true");
        button.append(strip);

        button.addEventListener("click", () => triggerJump(index));
        button.addEventListener("focus", () => {
          if (button.matches?.(":focus-visible")) {
            showPreview(index);
          }
        });
        button.addEventListener("keydown", (event) => {
          let next;
          switch (event.key) {
            case "ArrowUp":
              next = clampIndex(index - 1, intervals);
              break;
            case "ArrowDown":
              next = clampIndex(index + 1, intervals);
              break;
            case "Home":
              next = 0;
              break;
            case "End":
              next = intervals;
              break;
            default:
              return;
          }
          event.preventDefault();
          triggerJump(next);
          ticks[next]?.focus?.({ preventScroll: true });
        });

        if (firstIconEl && typeof marks.insertBefore === "function") {
          marks.insertBefore(button, firstIconEl);
        } else {
          marks.append(button);
        }
        return button;
      });
    }

    // Reconcile project icon DOM nodes by turn.id so multiple `needs` items for the same
    // project and a separate latest-mention icon never collide or teardown/flicker.
    const nextTurnIds = new Set(srcTurns.map((t) => t.id));
    for (const [turnId, entry] of srcIconEntries.entries()) {
      if (!nextTurnIds.has(turnId)) {
        entry.el.remove();
        srcIconEntries.delete(turnId);
      }
    }

    const marksHeight = marks.getBoundingClientRect?.().height ?? 0;
    const precomputedPositions =
      marksHeight > 0 && intervals > 0 && srcTurns.length > 0
        ? computeIconPositions(
            srcTurns.map((t) => t.index),
            intervals,
            marksHeight,
            SRC_STEP,
          )
        : null;

    srcIcons = srcTurns.map((turn, idx) => {
      const turnId = turn.id;
      const sourceId = turn.source.sourceId;
      const nextIconUrl = turn.source.iconUrl ?? null;
      const nextLabel = turn.source.label ?? "";
      const nextTop = precomputedPositions
        ? `${precomputedPositions[idx]}px`
        : `${(100 * turn.index) / intervals}%`;

      const existing = srcIconEntries.get(turnId);
      if (existing) {
        const { el, dot } = existing;
        el.dataset.index = String(turn.index);
        el.dataset.sourceId = sourceId;
        el.dataset.turnId = turnId;
        el.dataset.state = turn.source.state;
        el.dataset.latest = turn.source.isLatest ? "true" : "false";
        el.dataset.visible = isIconVisible(turn) ? "true" : "false";
        if (existing.iconUrl !== nextIconUrl || existing.label !== nextLabel) {
          const graphic =
            (typeof renderIcon === "function" ? renderIcon(turn, documentImpl) : null) ??
            defaultRenderIcon(turn, documentImpl);
          for (const child of Array.from(el.childNodes ?? el.children ?? [])) {
            if (child !== dot) {
              if (typeof child.remove === "function") child.remove();
              else el.removeChild?.(child);
            }
          }
          if (graphic) {
            if (dot && dot.parentElement === el && typeof el.insertBefore === "function") {
              el.insertBefore(graphic, dot);
            } else {
              el.prepend?.(graphic) ?? el.append(graphic);
            }
          }
          existing.graphic = graphic;
          existing.iconUrl = nextIconUrl;
          existing.label = nextLabel;
        }
        if (precomputedPositions && el.style.top !== nextTop) {
          el.style.top = nextTop;
        }
        return el;
      }

      const icon = documentImpl.createElement("span");
      icon.className = "tl-src";
      icon.dataset.index = String(turn.index);
      icon.dataset.sourceId = sourceId;
      icon.dataset.turnId = turnId;
      icon.dataset.state = turn.source.state;
      icon.dataset.latest = turn.source.isLatest ? "true" : "false";
      icon.dataset.visible = isIconVisible(turn) ? "true" : "false";
      icon.style.top = nextTop;
      icon.setAttribute("aria-hidden", "true");

      const graphic =
        (typeof renderIcon === "function" ? renderIcon(turn, documentImpl) : null) ??
        defaultRenderIcon(turn, documentImpl);
      if (graphic) icon.append(graphic);

      const dot = documentImpl.createElement("i");
      icon.append(dot);
      icon.addEventListener("click", () => {
        const liveIdx = Number(icon.dataset.index);
        if (Number.isInteger(liveIdx)) triggerJump(liveIdx);
      });
      marks.append(icon);
      srcIconEntries.set(turnId, {
        el: icon,
        graphic,
        dot,
        iconUrl: nextIconUrl,
        label: nextLabel,
      });
      return icon;
    });

    updateVisibility();
    if (!sameTickStructure && restoreFocusIndex >= 0 && ticks[restoreFocusIndex]) {
      ticks[restoreFocusIndex].focus?.({ preventScroll: true });
    }
    const hasFocus = Boolean(
      documentImpl.activeElement && rail.contains(documentImpl.activeElement),
    );
    if (isFocusWithin !== hasFocus) {
      isFocusWithin = hasFocus;
      syncHoverState();
    }
  }

  function updateBand({ bandStart: nextStart, bandEnd: nextEnd, activeIndex: nextActive }) {
    if (destroyed || ticks.length === 0) return;
    for (let i = bandStart; i <= bandEnd; i++) {
      if ((i < nextStart || i > nextEnd) && ticks[i]) {
        ticks[i].dataset.inView = "false";
      }
    }
    for (let i = nextStart; i <= nextEnd; i++) {
      if ((i < bandStart || i > bandEnd) && ticks[i]) {
        ticks[i].dataset.inView = "true";
      }
    }
    bandStart = nextStart;
    bandEnd = nextEnd;

    if (nextActive === activeIndex) return;
    const prev = ticks[activeIndex];
    if (prev) {
      prev.classList.remove("is-active");
      prev.removeAttribute("aria-current");
      prev.tabIndex = -1;
    }
    const next = ticks[nextActive];
    if (next) {
      next.classList.add("is-active");
      next.setAttribute("aria-current", "true");
      next.tabIndex = 0;
    }
    activeIndex = nextActive;
  }

  function updateSourceState(sourceId, nextState, { fromState = null } = {}) {
    if (destroyed) return;
    for (let i = 0; i < model.srcTurns.length; i++) {
      const turn = model.srcTurns[i];
      if (turn.source?.sourceId !== sourceId) continue;
      if (fromState != null && turn.source.state !== fromState) continue;
      turn.source.state = nextState;
      if (srcIcons[i]) {
        srcIcons[i].dataset.state = nextState;
        srcIcons[i].dataset.visible = isIconVisible(turn) ? "true" : "false";
      }
      if (ticks[turn.index]) {
        const nextLabel = buildTickAriaLabel(turn);
        if (ticks[turn.index].getAttribute("aria-label") !== nextLabel) {
          ticks[turn.index].setAttribute("aria-label", nextLabel);
        }
      }
      if (previewIndex === turn.index && !preview.hidden) {
        const stateLabel = SRC_STATE_LABELS[nextState] ?? SRC_STATE_LABELS.seen;
        preview.dataset.state = nextState;
        previewMeta.textContent = turn.source.timestamp
          ? `${stateLabel} · ${turn.source.timestamp}`
          : stateLabel;
      }
    }
  }

  function setPaneWidth(width) {
    paneWidth = Number(width) || 0;
    updateVisibility();
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    resizeObserver?.disconnect?.();
    resizeObserver = null;
    marks.removeEventListener("mousedown", handleMouseDown);
    marks.removeEventListener("focusin", handleFocusIn);
    marks.removeEventListener("focusout", handleFocusOut);
    marks.removeEventListener("pointerenter", handlePointerEnter);
    marks.removeEventListener("pointerleave", handlePointerLeave);
    marks.removeEventListener("pointerdown", handlePointerDown);
    marks.removeEventListener("pointermove", handlePointerMove);
    marks.removeEventListener("pointerup", finishDrag);
    marks.removeEventListener("pointercancel", finishDrag);
    marks.removeEventListener("lostpointercapture", finishDrag);
    marks.removeEventListener("wheel", handleWheel);
    delete container.dataset.t3RailVisible;
    delete container.dataset.t3RailHasIcons;
    delete container.dataset.t3RailHovered;
    container.classList.remove("is-timeline-scrubbing");
    srcIconEntries.clear();
    rail.remove();
  }

  return {
    rail,
    marks,
    preview,
    setModel,
    updateBand,
    updateSourceState,
    placeSrcIcons,
    showPreview,
    setPaneWidth,
    getActiveIndex: () => activeIndex,
    getModel: () => model,
    destroy,
  };
}
