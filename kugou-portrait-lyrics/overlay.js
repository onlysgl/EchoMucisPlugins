/**
 * 酷狗风格桌面歌词 · 独立悬浮窗入口
 *
 * 运行在独立窗口上下文，无法共享主入口 index.js 的模块，因此
 * DEFAULT_SETTINGS / normalizeSettings 在此内联一份副本，与 index.js 保持同步。
 *
 * 职责：快照订阅、本地时钟推算、当前行定位、逐字填色、居中滚动、
 *      悬停控制栏、鼠标穿透 / 拖拽、设置同步与心跳上报。
 */

// ============================== 常量 ==============================

const CHANNEL_NAME = "echo-plugin:kugou-portrait-lyrics:settings";
const STORAGE_KEY = "settings";

const CLOCK_INTERVAL_MS = 33; // 歌词时钟刷新间隔
const LOOKAHEAD_MS = 120; // 切换行的提前量
const HEARTBEAT_MS = 2000; // 心跳间隔

const ACCENT_PALETTE = ["#ff5b3a", "#ff7838", "#ff9d42", "#ffbf4a", "#0071e3"];
const UNPLAYED_PALETTE = ["#9aa3af", "#ffffff"];

const DEFAULT_SETTINGS = {
  enabled: true,

  fontSize: 30,
  lineSpacing: 1.7,
  inactiveOpacity: 38,
  accentColor: "#ff5b3a",
  unplayedColor: "#9aa3af",
  bold: true,
  textShadow: true,

  showTranslation: true,
  showControls: true,
  showVolume: true,
  orientation: "horizontal",
  strokeColor: "#000000",
  strokeWidth: 0.5,

  windowWidth: 420,
  windowHeight: 640,
  lockPosition: false,
  offsetMs: 0,
};

const clamp = (value, min, max) => Math.max(min, Math.min(max, Number(value) || 0));

const normalizeSettings = (value) => {
  const source = value && typeof value === "object" ? value : {};
  return {
    ...DEFAULT_SETTINGS,
    enabled: source.enabled ?? DEFAULT_SETTINGS.enabled,

    fontSize: clamp(source.fontSize ?? DEFAULT_SETTINGS.fontSize, 20, 46),
    lineSpacing: clamp(source.lineSpacing ?? DEFAULT_SETTINGS.lineSpacing, 1, 3),
    inactiveOpacity: clamp(
      source.inactiveOpacity ?? DEFAULT_SETTINGS.inactiveOpacity,
      15,
      70,
    ),
    accentColor: ACCENT_PALETTE.includes(source.accentColor)
      ? source.accentColor
      : DEFAULT_SETTINGS.accentColor,
    unplayedColor:
      typeof source.unplayedColor === "string" && source.unplayedColor
        ? source.unplayedColor
        : DEFAULT_SETTINGS.unplayedColor,
    bold: source.bold ?? DEFAULT_SETTINGS.bold,
    textShadow: source.textShadow ?? DEFAULT_SETTINGS.textShadow,

    showTranslation: source.showTranslation ?? DEFAULT_SETTINGS.showTranslation,
    showControls: source.showControls ?? DEFAULT_SETTINGS.showControls,
    showVolume: source.showVolume ?? DEFAULT_SETTINGS.showVolume,
    orientation: ["horizontal", "vertical"].includes(source.orientation)
      ? source.orientation
      : DEFAULT_SETTINGS.orientation,
    strokeColor:
      typeof source.strokeColor === "string" && source.strokeColor
        ? source.strokeColor
        : DEFAULT_SETTINGS.strokeColor,
    strokeWidth: clamp(source.strokeWidth ?? DEFAULT_SETTINGS.strokeWidth, 0, 0.5),

    windowWidth: clamp(source.windowWidth ?? DEFAULT_SETTINGS.windowWidth, 320, 3200),
    windowHeight: clamp(source.windowHeight ?? DEFAULT_SETTINGS.windowHeight, 120, 1200),
    lockPosition: source.lockPosition ?? DEFAULT_SETTINGS.lockPosition,
    offsetMs: clamp(source.offsetMs ?? DEFAULT_SETTINGS.offsetMs, -10000, 10000),
  };
};

// ============================== 时间 / 歌词工具 ==============================

const getEstimatedPlaybackMs = (playback) => {
  if (!playback) return 0;
  const baseMs = Math.max(0, Number(playback.currentTime || 0) * 1000);
  if (!playback.isPlaying) return baseMs;
  const updatedAt = Number(playback.updatedAt || Date.now());
  const playbackRate = Math.max(0.1, Number(playback.playbackRate || 1));
  const elapsedMs = Math.max(0, Date.now() - updatedAt) * playbackRate;
  const durationMs = Math.max(0, Number(playback.duration || 0) * 1000);
  const seekMs = baseMs + elapsedMs;
  return durationMs > 0 ? Math.min(seekMs, durationMs) : seekMs;
};

const getLyricSeekMs = (snapshot) =>
  getEstimatedPlaybackMs(snapshot?.playback) + Number(snapshot?.lyric?.timeOffset || 0);

const getLineStartMs = (line) => {
  const charStart = line?.characters?.[0]?.startTime;
  if (Number.isFinite(charStart)) return charStart;
  return Math.round((Number(line?.time) || 0) * 1000);
};

const getLineProgress = (line, lineIndex, allLines, seekMs) => {
  if (!line || !allLines?.length) return 0;
  const lineStart = getLineStartMs(line);
  const chars = line.characters || [];
  let lineEnd = chars.length > 0 ? chars[chars.length - 1]?.endTime ?? 0 : 0;
  if (!lineEnd || lineEnd <= lineStart) {
    const nextIdx = lineIndex + 1;
    lineEnd = nextIdx < allLines.length ? getLineStartMs(allLines[nextIdx]) : lineStart + 5000;
  }
  const duration = Math.max(lineEnd - lineStart, 1);
  return Math.max(0, Math.min(1, (seekMs - lineStart) / duration));
};

const calculateLineIndex = (lines, seekMs) => {
  if (!Array.isArray(lines) || lines.length === 0) return -1;
  let index = -1;
  let low = 0;
  let high = lines.length - 1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (seekMs >= getLineStartMs(lines[mid])) {
      index = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return index;
};

const isYrcLine = (line) => (line?.characters?.length ?? 0) > 1;

const getSecondaryText = (lyric, line, settings) => {
  if (!line) return null;
  const translated = String(line.translated ?? "").trim();
  if (settings.showTranslation && lyric?.wantTranslation && lyric?.hasTranslation && translated) {
    return { text: translated, type: "translation" };
  }
  return null;
};

// ============================== 浮窗入口 ==============================

export function activateWindow(ctx) {
  const { h, createApp, ref, reactive, computed, watch, onMounted, onBeforeUnmount, nextTick } =
    ctx.vue;

  const App = {
    setup() {
      const settings = reactive({ ...DEFAULT_SETTINGS });
      const snapshot = ref(null);
      const indexRef = ref(-1);
      const hovered = ref(false);
      const volume = ref(100);

      let snapshotDispose = null;
      let clockTimer = null;
      let volumeTimer = null;
      let channel = null;
      let heartbeatTimer = null;
      let settingsSyncTimer = null;
      let lastSettingsHash = "";
      let receivedFromChannel = false;

      // ---------- 音量 ----------
      const readVolume = async () => {
        try {
          const state = await window.electron?.player?.getState?.();
          if (state && Number.isFinite(Number(state.volume))) {
            volume.value = Math.round(Number(state.volume));
          }
        } catch {
          /* ignore */
        }
      };

      const applyVolume = (next) => {
        const value = Math.round(clamp(next, 0, 100));
        volume.value = value;
        sendCommand({ type: "setVolume", value });
      };

      // ---------- 逐字填色 DOM ----------
      let activeLineIndex = -1;
      let activeCharEls = [];
      let activeWholeSpan = null;

      let viewportEl = null;
      let linesEl = null;

      // ---------- 悬停 / 穿透状态机 ----------
      let hoverTimer = null;
      let leaveDebounce = null;
      let hoverModeActive = false;

      // 锁定仅固定窗口位置，保留鼠标交互：悬浮时可唤出解锁按钮，不再做鼠标穿透
      const refreshIgnoreMouse = () => {};

      const enterHoverMode = () => {
        if (leaveDebounce) {
          clearTimeout(leaveDebounce);
          leaveDebounce = null;
        }
        hovered.value = true;
        if (hoverModeActive) return;
        hoverModeActive = true;
      };

      const leaveHoverMode = () => {
        if (leaveDebounce) return;
        leaveDebounce = setTimeout(() => {
          leaveDebounce = null;
          hovered.value = false;
          hoverModeActive = false;
        }, 160);
      };

      const onRootEnter = () => {
        if (hoverTimer) return;
        hoverTimer = setTimeout(() => {
          hoverTimer = null;
          enterHoverMode();
        }, 80);
      };

      const onRootLeave = () => {
        if (hoverTimer) {
          clearTimeout(hoverTimer);
          hoverTimer = null;
        }
        leaveHoverMode();
      };

      const onDocMouseLeave = () => {
        if (hoverTimer) {
          clearTimeout(hoverTimer);
          hoverTimer = null;
        }
        leaveHoverMode();
      };

      // ---------- 拖拽 ----------
      let dragState = null;

      const onRootPointerDown = (event) => {
        if (settings.lockPosition) return;
        if (event.button !== 0) return;
        if (event.target?.closest?.(".kg-btn, .kg-vol, .kg-vol-wrap")) return;
        dragState = {
          pointerId: event.pointerId,
          startX: event.screenX,
          startY: event.screenY,
          originX: Number(window.screenX) || 0,
          originY: Number(window.screenY) || 0,
          moved: false,
        };
        try {
          event.currentTarget.setPointerCapture?.(event.pointerId);
        } catch {
          /* ignore */
        }
      };

      const onRootPointerMove = (event) => {
        if (!dragState) return;
        if (event.pointerId !== undefined && dragState.pointerId !== event.pointerId) return;
        const dx = event.screenX - dragState.startX;
        const dy = event.screenY - dragState.startY;
        if (!dragState.moved) {
          if (Math.abs(dx) + Math.abs(dy) < 3) return;
          dragState.moved = true;
        }
        ctx.window.move?.({
          x: Math.round(dragState.originX + dx),
          y: Math.round(dragState.originY + dy),
        });
      };

      const endRootDrag = (event) => {
        if (!dragState) return;
        try {
          event.currentTarget.releasePointerCapture?.(dragState.pointerId);
        } catch {
          /* ignore */
        }
        dragState = null;
      };

      const onDocumentPointerUp = () => {
        dragState = null;
      };

      // ---------- 设置同步 ----------
      const setupChannel = () => {
        if (typeof BroadcastChannel !== "function") return;
        channel = new BroadcastChannel(CHANNEL_NAME);
        channel.onmessage = (event) => {
          const payload = event.data;
          if (!payload) return;
          if (payload.type === "settings") {
            receivedFromChannel = true;
            Object.assign(settings, normalizeSettings(payload.settings));
            if (settingsSyncTimer) {
              clearInterval(settingsSyncTimer);
              settingsSyncTimer = null;
            }
            nextTick(() => measureAndScroll(true));
          }
        };
        channel.postMessage({ type: "settings-request" });
      };

      // ---------- 逐字填色 ----------
      const updateFill = (seekMs) => {
        const lines = snapshot.value?.lyric?.lines ?? [];
        const line = lines[indexRef.value] ?? null;
        if (!line) return;

        const vertical = settings.orientation === "vertical";
        const applyPosition = (el, progress) => {
          const percent = `${100 - progress * 100}%`;
          if (vertical) el.style.backgroundPositionY = percent;
          else el.style.backgroundPositionX = percent;
        };

        if (isYrcLine(line)) {
          const chars = line.characters || [];
          for (let i = 0; i < activeCharEls.length; i += 1) {
            const el = activeCharEls[i];
            const char = chars[i];
            if (!el || !char) continue;
            const duration = Math.max((char.endTime || 0) - (char.startTime || 0), 0.001);
            const progress = Math.max(Math.min((seekMs - (char.startTime || 0)) / duration, 1), 0);
            applyPosition(el, progress);
          }
          return;
        }

        if (activeWholeSpan) {
          const progress = getLineProgress(line, indexRef.value, lines, seekMs);
          applyPosition(activeWholeSpan, progress);
        }
      };

      // 固定单行：歌词位置不随播放进度位移，颜色由逐字填色驱动（横排自左向右、竖排自上向下）
      const measureAndScroll = () => {
        if (!linesEl) return;
        linesEl.style.transition = "none";
        linesEl.style.transform = "none";
      };

      const tick = () => {
        const snap = snapshot.value;
        if (!snap) return;
        const lines = snap.lyric?.lines ?? [];
        const seekMs = getLyricSeekMs(snap) + Number(settings.offsetMs || 0);

        const raw = calculateLineIndex(lines, seekMs + LOOKAHEAD_MS);
        const nextIndex = raw >= 0 ? raw : -1;
        if (nextIndex !== indexRef.value) indexRef.value = nextIndex;

        updateFill(seekMs);
        measureAndScroll();
      };

      // ---------- 渲染 ----------
      const lines = computed(() => snapshot.value?.lyric?.lines ?? []);
      const currentIndex = computed(() => indexRef.value);

      const rootStyle = computed(() => ({
        "--kg-font-size": `${settings.fontSize}px`,
        "--kg-line-height": String(settings.lineSpacing),
        "--kg-played": settings.accentColor,
        "--kg-unplayed": settings.unplayedColor,
        "--kg-inactive": String(settings.inactiveOpacity / 100),
        "--kg-stroke": settings.strokeColor,
        fontWeight: settings.bold ? "700" : "500",
      }));

      /** 按配置的描边颜色与粗细在文字四周加轮廓，提升深浅背景下的可读性 */
      const shadowStyle = computed(() => {
        if (!settings.textShadow) return undefined;
        const w = Math.max(0, Number(settings.strokeWidth) || 0);
        if (w <= 0) return undefined;
        const c = settings.strokeColor;
        return [
          `${-w}px ${-w}px 0 ${c}`,
          `${w}px ${-w}px 0 ${c}`,
          `${-w}px ${w}px 0 ${c}`,
          `${w}px ${w}px 0 ${c}`,
          `0 2px 8px ${c}66`,
        ].join(", ");
      });

      const renderLine = (line, i) => {
        const secondary = getSecondaryText(snapshot.value?.lyric, line, settings);
        const text = String(line?.text ?? "").trim();
        const vertical = settings.orientation === "vertical";

        const bgImage = vertical
          ? `linear-gradient(to bottom, ${settings.accentColor} 50%, ${settings.unplayedColor} 50%)`
          : `linear-gradient(to right, ${settings.accentColor} 50%, ${settings.unplayedColor} 50%)`;

        let mainNode;
        if (isYrcLine(line)) {
          const chars = line.characters || [];
          if (activeLineIndex !== i) {
            activeLineIndex = i;
            activeCharEls = new Array(chars.length).fill(null);
            activeWholeSpan = null;
          }
          mainNode = chars.map((char, ci) => {
            const duration = Math.max((char.endTime || 0) - (char.startTime || 0), 0.001);
            const progress = Math.max(
              Math.min(
                (getLyricSeekMs(snapshot.value) +
                  Number(settings.offsetMs || 0) -
                  (char.startTime || 0)) /
                  duration,
                1,
              ),
              0,
            );
            const percent = `${100 - progress * 100}%`;
            return h(
              "span",
              {
                key: ci,
                class: "kg-char",
                style: {
                  backgroundImage: bgImage,
                  ...(vertical ? { backgroundPositionY: percent } : { backgroundPositionX: percent }),
                },
                ref: (el) => {
                  if (el) activeCharEls[ci] = el;
                },
              },
              char.text || "",
            );
          });
        } else {
          if (activeLineIndex !== i) {
            activeLineIndex = i;
            activeCharEls = [];
            activeWholeSpan = null;
          }
          mainNode = h(
            "span",
            {
              class: "kg-char",
              style: {
                backgroundImage: bgImage,
                ...(vertical ? { backgroundPositionY: "100%" } : { backgroundPositionX: "100%" }),
              },
              ref: (el) => {
                activeWholeSpan = el;
              },
            },
            text,
          );
        }

        return h(
          "div",
          {
            key: i,
            class: ["kg-line", "is-active", vertical ? "kg-vertical" : ""],
            style: { textShadow: shadowStyle.value },
          },
          [
            h(
              "div",
              { class: ["kg-main", vertical ? "kg-main-vertical" : ""] },
              Array.isArray(mainNode) ? mainNode : [mainNode],
            ),
            secondary ? h("div", { class: "kg-sub" }, secondary.text) : null,
          ],
        );
      };

      // ---------- 图标 ----------
      const iconSvg = (paths, filled = true) =>
        h(
          "svg",
          {
            width: 16,
            height: 16,
            viewBox: "0 0 24 24",
            fill: filled ? "currentColor" : "none",
            stroke: filled ? "none" : "currentColor",
            "stroke-width": 2,
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          },
          paths.map((d) => h("path", { d })),
        );

      const iconPrev = () => iconSvg(["M19 20 9 12l10-8v16z", "M5 4h2.5v16H5z"]);
      const iconNext = () => iconSvg(["M5 4l10 8-10 8V4z", "M16.5 4H19v16h-2.5z"]);
      const iconPlay = () => iconSvg(["M8 5v14l11-7z"]);
      const iconPause = () => iconSvg(["M7 4h4v16H7z", "M14 4h4v16h-4z"]);
      const iconHeart = (liked) =>
        h(
          "svg",
          {
            width: 16,
            height: 16,
            viewBox: "0 0 24 24",
            fill: liked ? "#ff2d55" : "none",
            stroke: liked ? "#ff2d55" : "currentColor",
            "stroke-width": 2,
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          },
          [
            h("path", {
              d: "M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z",
            }),
          ],
        );
      const iconLock = (open) =>
        h(
          "svg",
          {
            width: 15,
            height: 15,
            viewBox: "0 0 24 24",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": 2,
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          },
          [
            h("rect", { x: 5, y: 11, width: 14, height: 10, rx: 2 }),
            h("path", { d: open ? "M8 11V7a4 4 0 0 1 7.8-1" : "M8 11V7a4 4 0 0 1 8 0v4" }),
          ],
        );

      const iconVolume = (value) =>
        h(
          "svg",
          {
            width: 16,
            height: 16,
            viewBox: "0 0 24 24",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": 2,
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          },
          [
            h("path", { d: "M11 5 6 9H3v6h3l5 4V5z" }),
            Number(value) <= 0
              ? h("path", { d: "M17 9l4 6M21 9l-4 6" })
              : [
                  h("path", { d: "M15.5 8.5a5 5 0 0 1 0 7" }),
                  h("path", { d: "M18.5 5.5a9 9 0 0 1 0 13" }),
                ],
          ],
        );

      const toggleLock = async () => {
        const next = !settings.lockPosition;
        settings.lockPosition = next;
        refreshIgnoreMouse(next);
        try {
          const saved = await ctx.storage.get(STORAGE_KEY);
          await ctx.storage.set(STORAGE_KEY, { ...(saved || {}), lockPosition: next });
          channel?.postMessage({
            type: "settings",
            settings: normalizeSettings({ ...(saved || {}), ...settings, lockPosition: next }),
          });
        } catch {
          /* ignore */
        }
      };

      const isLiked = computed(() => snapshot.value?.playback?.isFavorite ?? false);
      const isPlaying = computed(() => snapshot.value?.playback?.isPlaying ?? false);

      const sendCommand = (command) => {
        const api = ctx.nowPlaying;
        if (!api) return;
        try {
          if (typeof api.invokeCommand === "function") {
            const r = api.invokeCommand(command);
            if (r && typeof r.catch === "function") r.catch(() => {});
            return;
          }
          api.command(command);
        } catch {
          /* ignore */
        }
      };

      // ---------- 生命周期 ----------
      onMounted(async () => {
        setupChannel();

        snapshot.value = await ctx.nowPlaying.getSnapshot();
        snapshotDispose = ctx.nowPlaying.onSnapshot((next) => {
          snapshot.value = next;
          nextTick(() => measureAndScroll(true));
        });

        clockTimer = setInterval(tick, CLOCK_INTERVAL_MS);
        void readVolume();
        volumeTimer = setInterval(readVolume, 1500);

        if (!receivedFromChannel) {
          try {
            const saved = await ctx.storage.get(STORAGE_KEY);
            if (saved && typeof saved === "object") Object.assign(settings, normalizeSettings(saved));
          } catch {
            /* ignore */
          }
        }

        // BroadcastChannel 不可用时兜底轮询 storage
        settingsSyncTimer = setInterval(async () => {
          if (receivedFromChannel) return;
          try {
            const saved = await ctx.storage.get(STORAGE_KEY);
            if (!saved || typeof saved !== "object") return;
            const hash = JSON.stringify(saved);
            if (hash === lastSettingsHash) return;
            lastSettingsHash = hash;
            Object.assign(settings, normalizeSettings(saved));
            nextTick(() => measureAndScroll(true));
          } catch {
            /* ignore */
          }
        }, 1000);

        heartbeatTimer = setInterval(() => {
          try {
            channel?.postMessage({ type: "heartbeat", ts: Date.now() });
          } catch {
            /* ignore */
          }
        }, HEARTBEAT_MS);

        document.addEventListener("mouseleave", onDocMouseLeave);
        document.addEventListener("pointerup", onDocumentPointerUp, true);

        ctx.window.setAlwaysOnTop(true, "screen-saver");
        refreshIgnoreMouse(settings.lockPosition);

        requestAnimationFrame(() => {
          document.documentElement.classList.add("kg-visible");
          nextTick(() => measureAndScroll(true));
        });
      });

      onBeforeUnmount(() => {
        snapshotDispose?.();
        if (clockTimer) clearInterval(clockTimer);
        if (volumeTimer) clearInterval(volumeTimer);
        if (settingsSyncTimer) clearInterval(settingsSyncTimer);
        if (heartbeatTimer) clearInterval(heartbeatTimer);
        if (hoverTimer) clearTimeout(hoverTimer);
        if (leaveDebounce) clearTimeout(leaveDebounce);
        document.removeEventListener("mouseleave", onDocMouseLeave);
        document.removeEventListener("pointerup", onDocumentPointerUp, true);
        channel?.close();
      });

      const stopWatchLock = watch(
        () => settings.lockPosition,
        (lock) => refreshIgnoreMouse(lock),
      );
      onBeforeUnmount(() => stopWatchLock());

      const stopWatchLayout = watch(
        () => [settings.fontSize, settings.lineSpacing],
        () => nextTick(() => measureAndScroll(true)),
      );
      onBeforeUnmount(() => stopWatchLayout());

      return () => {
        const snap = snapshot.value;
        const hasLines = lines.value.length > 0;
        const showEmpty = !hasLines;

        // 未锁定：悬浮显示完整控制栏；锁定：悬浮仅显示解锁按钮，点击恢复可拖动
        const fullControls =
          settings.showControls && hovered.value && !settings.lockPosition
            ? h("div", { class: "kg-controls" }, [
                h(
                  "button",
                  {
                    class: ["kg-btn", "kg-btn-icon"],
                    title: "上一首",
                    onClick: (e) => {
                      e.stopPropagation();
                      sendCommand("previousTrack");
                    },
                  },
                  iconPrev(),
                ),
                h(
                  "button",
                  {
                    class: ["kg-btn", "kg-btn-play"],
                    title: isPlaying.value ? "暂停" : "播放",
                    onClick: (e) => {
                      e.stopPropagation();
                      sendCommand("togglePlayback");
                    },
                  },
                  isPlaying.value ? iconPause() : iconPlay(),
                ),
                h(
                  "button",
                  {
                    class: ["kg-btn", "kg-btn-icon"],
                    title: "下一首",
                    onClick: (e) => {
                      e.stopPropagation();
                      sendCommand("nextTrack");
                    },
                  },
                  iconNext(),
                ),
                h(
                  "button",
                  {
                    class: ["kg-btn", "kg-btn-icon"],
                    title: isLiked.value ? "取消喜欢" : "喜欢",
                    onClick: (e) => {
                      e.stopPropagation();
                      sendCommand("toggleFavorite");
                    },
                  },
                  iconHeart(isLiked.value),
                ),
                h(
                  "button",
                  {
                    class: ["kg-btn", "kg-btn-icon"],
                    title: "锁定（固定窗口位置）",
                    onClick: (e) => {
                      e.stopPropagation();
                      toggleLock();
                    },
                  },
                  iconLock(false),
                ),
                settings.showVolume
                  ? h("div", { class: "kg-vol-wrap" }, [
                      h(
                        "button",
                        {
                          class: ["kg-btn", "kg-btn-icon"],
                          title: volume.value <= 0 ? "取消静音" : `音量 ${volume.value}%`,
                          onClick: (e) => {
                            e.stopPropagation();
                            applyVolume(volume.value <= 0 ? 60 : 0);
                          },
                        },
                        iconVolume(volume.value),
                      ),
                      h("input", {
                        class: "kg-vol",
                        type: "range",
                        min: 0,
                        max: 100,
                        step: 1,
                        value: String(volume.value),
                        title: `音量 ${volume.value}%`,
                        onInput: (e) => applyVolume(Number(e.target.value)),
                        onPointerdown: (e) => e.stopPropagation(),
                      }),
                    ])
                  : null,
              ])
            : null;

        // 锁定后：完整控制栏隐藏，悬浮仅出现一个锁定小图标，点击解锁恢复控制栏
        const unlockControl =
          settings.lockPosition && hovered.value
            ? h("div", { class: "kg-unlock" }, [
                h(
                  "button",
                  {
                    class: ["kg-btn", "kg-btn-lock"],
                    title: "解锁（恢复拖动与控制栏）",
                    onClick: (e) => {
                      e.stopPropagation();
                      toggleLock();
                    },
                  },
                  iconLock(false),
                ),
              ])
            : null;

        return h(
          "div",
          {
            class: [
              "kg-root",
              hovered.value ? "is-hover" : "",
              settings.orientation === "vertical" ? "is-vertical" : "",
            ],
            style: rootStyle.value,
            onMouseenter: onRootEnter,
            onMouseleave: onRootLeave,
            onPointerdown: onRootPointerDown,
            onPointermove: onRootPointerMove,
            onPointerup: endRootDrag,
            onPointercancel: endRootDrag,
          },
          [
            h(
              "div",
              {
                class: "kg-viewport",
                ref: (el) => {
                  viewportEl = el;
                },
              },
              [
                h(
                  "div",
                  {
                    class: ["kg-lines", settings.orientation === "vertical" ? "kg-vertical" : ""],
                    ref: (el) => {
                      linesEl = el;
                    },
                  },
                  showEmpty
                    ? [
                        h(
                          "div",
                          { class: "kg-empty" },
                          String(snap?.playback?.title || "暂无歌词"),
                        ),
                      ]
                    : indexRef.value >= 0 && lines.value[indexRef.value]
                      ? [renderLine(lines.value[indexRef.value], indexRef.value)]
                      : [],
                ),
              ],
            ),
            fullControls,
            unlockControl,
          ],
        );
      };
    },
  };

  const app = createApp(App);
  app.mount(ctx.container);
  ctx.dispose(() => app.unmount());
}
