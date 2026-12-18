/**
 * 酷狗风格桌面歌词 · EchoMusic 插件主入口
 *
 * 职责分层（解耦：新增能力不改动既有链路）：
 *  - 常量层：默认设置、色板、通道名等静态数据。
 *  - 工具层：clamp、设置归一化等纯函数。
 *  - 存储层：插件私有 KV 读写。
 *  - 原生桌面歌词接管器：插件启用时关闭宿主原生桌面歌词，停用/卸载时按记录还原。
 *  - 浮窗控制器：管理独立浮窗的显隐、尺寸与设置广播同步。
 *  - UI 层：设置面板组件，仅通过明确参数与上述控制器交互。
 *  - 装配入口：activate / deactivate 串联各层生命周期。
 *
 * 注意：浮窗入口 overlay.js 运行在独立窗口上下文，无法共享本文件模块，
 *      因此 DEFAULT_SETTINGS 与 normalizeSettings 在两边各保留一份内联副本，修改时两边同步。
 */

// ============================== 常量层 ==============================

const STORAGE_KEY = "settings";
const CHANNEL_NAME = "echo-plugin:kugou-portrait-lyrics:settings";
const WINDOW_ID = "overlay";

const DEFAULT_SETTINGS = {
  // 总开关：关闭后隐藏浮窗、不再接管原生桌面歌词
  enabled: true,

  // 歌词外观
  fontSize: 30, // 字号 px
  lineSpacing: 1.7, // 行距倍数
  inactiveOpacity: 38, // 非当前行透明度 %
  accentColor: "#ff5b3a", // 强调色（当前行 / 已播放）
  unplayedColor: "#9aa3af", // 未播放颜色
  bold: true, // 当前行加粗
  textShadow: true, // 文字阴影（深色画面下更清晰）

  // 歌词内容
  showTranslation: true, // 显示翻译
  showControls: true, // 悬停显示控制栏
  showVolume: true, // 控制栏显示音量条
  orientation: "horizontal", // 排列方向：horizontal 横排 / vertical 竖排
  strokeColor: "#000000", // 文字描边颜色
  strokeWidth: 0.5, // 描边粗细 px（0 为不描边，范围 0~0.5）

  // 窗口
  windowWidth: 420,
  windowHeight: 640,
  lockPosition: false, // 锁定后鼠标穿透到下层窗口
  offsetMs: 0, // 歌词时间偏移 ms
};

/** 强调色预设（当前行 / 已播放） */
const ACCENT_COLORS = ["#ff5b3a", "#ff7838", "#ff9d42", "#ffbf4a", "#0071e3"];

/** 未播放字色预设 */
const UNPLAYED_COLORS = ["#9aa3af", "#ffffff"];

/** 设置面板样式（主窗口上下文，随插件注入） */
const PANEL_CSS = `
.kg-settings {
  display: grid;
  gap: 14px;
  color: var(--color-text-main, var(--text-main, #f8fafc));
}
.kg-setting-section {
  display: grid;
  gap: 12px;
  border: 1px solid color-mix(in srgb, var(--color-text-main, #f8fafc) 12%, transparent);
  border-radius: 10px;
  background: color-mix(in srgb, var(--surface-elevated-base, #111827) 72%, transparent);
  padding: 14px;
}
.kg-setting-section-title {
  margin: 0;
  font-size: 13px;
  font-weight: 760;
}
.kg-setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
}
.kg-setting-copy {
  display: grid;
  gap: 3px;
  min-width: 0;
}
.kg-setting-copy span,
.kg-setting-label {
  font-size: 13px;
  font-weight: 650;
}
.kg-setting-copy small {
  color: var(--color-text-secondary, rgba(148, 163, 184, 0.9));
  font-size: 12px;
  line-height: 1.45;
}
.kg-setting-field {
  display: grid;
  gap: 8px;
}
.kg-color-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.kg-color-swatch {
  width: 25px;
  height: 25px;
  padding: 0;
  border: 2px solid transparent;
  border-radius: 50%;
  cursor: pointer;
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.12);
  transition: transform 160ms ease, box-shadow 160ms ease;
}
.kg-color-swatch:hover { transform: scale(1.1); }
.kg-color-swatch.is-selected {
  box-shadow: 0 0 0 2px var(--color-bg, #181818), 0 0 0 4px currentColor;
}
.kg-color-picker {
  width: 40px;
  height: 32px;
  padding: 2px;
  border-radius: 8px;
  border: 1px solid color-mix(in srgb, var(--color-text-main, #f8fafc) 16%, transparent);
  background: transparent;
  cursor: pointer;
}
.kg-settings-footer {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.kg-settings-message {
  font-size: 12px;
  color: var(--color-text-secondary, rgba(148, 163, 184, 0.9));
}
.kg-settings-hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--color-text-secondary, rgba(148, 163, 184, 0.9));
}
.kg-segment {
  display: inline-flex;
  gap: 6px;
}
.kg-seg-btn {
  min-width: 64px;
}
.kg-seg-btn.is-active {
  background: var(--kg-accent, #0071e3);
  color: #fff;
  border-color: transparent;
}
.kg-slider-row {
  display: flex;
  align-items: center;
  gap: 10px;
}
.kg-num {
  width: 64px;
  padding: 4px 6px;
  border: 1px solid color-mix(in srgb, var(--color-text-main, #f8fafc) 16%, transparent);
  border-radius: 8px;
  background: transparent;
  color: inherit;
}
`;

// ============================== 工具层 ==============================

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
    accentColor: ACCENT_COLORS.includes(source.accentColor)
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

// ============================== 存储层 ==============================

const storage = {
  async getSettings(ctx) {
    return normalizeSettings(await ctx.storage.get(STORAGE_KEY));
  },
  async setSettings(ctx, settings) {
    await ctx.storage.set(STORAGE_KEY, settings);
  },
};

// ============================== 原生桌面歌词接管器 ==============================

/**
 * 接管宿主原生桌面歌词：
 *  - attach：记录原生桌面歌词原先是否开启，若处于开启状态则隐藏原生窗口；
 *  - restore：按记录把原生桌面歌词还原到启用前的状态。
 * 仅在插件生命周期内隐藏窗口，不持久化改写用户的原生开关偏好。
 */
const createNativeLyricController = (ctx) => {
  let previousEnabled = null; // 记录插件接管前原生桌面歌词是否开启
  let attached = false;

  const api = () => ctx.desktopLyric ?? null;

  const attach = async () => {
    const desktop = api();
    if (!desktop?.getSnapshot) return;
    try {
      const snapshot = await desktop.getSnapshot();
      previousEnabled = Boolean(snapshot?.settings?.enabled);
      attached = true;
      if (previousEnabled && typeof desktop.hide === "function") {
        await desktop.hide();
      }
    } catch {
      /* 原生桌面歌词不可用时不阻断插件浮窗 */
    }
  };

  const restore = async () => {
    const desktop = api();
    if (!desktop || !attached) return;
    attached = false;
    try {
      if (previousEnabled === null) return;
      if (typeof desktop.updateSettings === "function") {
        await desktop.updateSettings({ enabled: previousEnabled });
      } else if (previousEnabled && typeof desktop.show === "function") {
        await desktop.show();
      }
    } catch {
      /* 还原失败不抛出 */
    } finally {
      previousEnabled = null;
    }
  };

  return { attach, restore };
};

// ============================== 浮窗控制器 ==============================

/**
 * 管理独立浮窗：显隐、尺寸、设置广播同步。
 * 与原生桌面歌词接管、面板渲染互不依赖，可单独复用。
 */
const createOverlayController = (ctx, deps) => {
  let channel = null;
  let lastHeartbeatAt = 0;
  let missCount = 0;
  let watchdogTimer = null;

  const { getSettings, applySettings } = deps;

  const broadcast = () => {
    if (!channel) return;
    try {
      channel.postMessage({
        type: "settings",
        settings: normalizeSettings({ ...getSettings() }),
      });
    } catch {
      /* 广播失败不影响本地渲染 */
    }
  };

  const show = () => {
    const settings = getSettings();
    ctx.windows.show(WINDOW_ID, {
      width: settings.windowWidth,
      height: settings.windowHeight,
      alwaysOnTop: true,
    });
  };

  const hide = () => {
    try {
      ctx.windows.hide(WINDOW_ID);
    } catch {
      /* 窗口可能尚未创建 */
    }
  };

  const close = () => {
    hide();
    try {
      ctx.windows.close(WINDOW_ID);
    } catch {
      /* ignore */
    }
  };

  const setupChannel = () => {
    if (typeof BroadcastChannel !== "function") return;
    channel = new BroadcastChannel(CHANNEL_NAME);
    channel.onmessage = (event) => {
      const payload = event.data;
      if (!payload) return;
      if (payload.type === "heartbeat") {
        lastHeartbeatAt = Date.now();
        missCount = 0;
        return;
      }
      if (payload.type === "settings-request") broadcast();
    };
  };

  /** 看门狗：浮窗心跳长时间丢失则重新拉起，避免窗口意外消失后无法恢复。 */
  const startWatchdog = () => {
    if (watchdogTimer) return;
    watchdogTimer = setInterval(() => {
      if (!getSettings().enabled) return;
      if (Date.now() - lastHeartbeatAt > 6000) {
        missCount += 1;
        if (missCount >= 3) {
          missCount = 0;
          show();
        }
      }
    }, 2000);
  };

  const apply = async (next) => {
    await applySettings(next, { broadcast: true });
  };

  const dispose = () => {
    if (watchdogTimer) {
      clearInterval(watchdogTimer);
      watchdogTimer = null;
    }
    channel?.close();
    channel = null;
  };

  return { show, hide, close, broadcast, setupChannel, startWatchdog, apply, dispose };
};

// ============================== UI 层：设置面板 ==============================

const createSettingsPanel = (ctx, state, overlay) => {
  const { h, reactive, ref, watch, onMounted, defineAsyncComponent } = ctx.vue;
  const Button = defineAsyncComponent(ctx.ui.components.Button);
  const Switch = defineAsyncComponent(ctx.ui.components.Switch);
  const Slider = defineAsyncComponent(ctx.ui.components.Slider);

  return ctx.vue.defineComponent({
    name: "KugouPortraitLyricsSettings",
    setup() {
      const draft = reactive(normalizeSettings(state.settings));
      const saving = ref(false);
      const message = ref("");

      watch(
        () => state.settings,
        (settings) => {
          if (settings && !saving.value) Object.assign(draft, normalizeSettings(settings));
        },
        { deep: true },
      );

      onMounted(async () => {
        try {
          const saved = await storage.getSettings(ctx);
          Object.assign(draft, normalizeSettings(saved));
        } catch {
          /* ignore */
        }
      });

      const persist = async ({ silent = true } = {}) => {
        saving.value = true;
        try {
          const next = normalizeSettings({ ...draft });
          await storage.setSettings(ctx, next);
          state.settings = next;
          await overlay.apply(next);
          message.value = silent ? "已自动保存" : "设置已保存";
          if (!silent) ctx.toast.success("桌面歌词设置已保存");
        } catch (error) {
          const text = error instanceof Error ? error.message : "设置保存失败";
          message.value = text;
          ctx.toast.warning(text);
        } finally {
          saving.value = false;
        }
      };

      let liveTimer = null;
      const scheduleLive = () => {
        message.value = "同步中…";
        if (liveTimer) clearTimeout(liveTimer);
        liveTimer = setTimeout(() => void persist({ silent: true }), 260);
      };

      const setValue = (key, value) => {
        draft[key] = value;
        scheduleLive();
      };

      const reset = () => {
        Object.assign(draft, normalizeSettings(DEFAULT_SETTINGS));
        message.value = "已恢复默认";
        void persist({ silent: true });
      };

      const section = (title, children) =>
        h("section", { class: "kg-setting-section" }, [
          h("h3", { class: "kg-setting-section-title" }, title),
          ...children.filter(Boolean),
        ]);

      const switchRow = (key, label, hint) =>
        h("div", { class: "kg-setting-row" }, [
          h("div", { class: "kg-setting-copy" }, [
            h("span", label),
            hint ? h("small", hint) : null,
          ]),
          h(Switch, {
            modelValue: Boolean(draft[key]),
            "onUpdate:modelValue": (v) => setValue(key, Boolean(v)),
          }),
        ]);

      const sliderField = (key, label, options) =>
        h("label", { class: "kg-setting-field" }, [
          h("span", { class: "kg-setting-label" }, label),
          h("div", { class: "kg-slider-row" }, [
            h(Slider, {
              modelValue: Number(draft[key]),
              min: options.min,
              max: options.max,
              step: options.step ?? 1,
              showValue: true,
              valueSuffix: options.suffix ?? "",
              "onUpdate:modelValue": (v) => setValue(key, Number(v)),
            }),
            options.withInput
              ? h("input", {
                  type: "number",
                  class: "kg-num",
                  min: options.min,
                  max: options.max,
                  step: options.step ?? 1,
                  value: Number(draft[key]),
                  onInput: (e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) {
                      setValue(key, clamp(v, options.min, options.max));
                    }
                  },
                })
              : null,
          ]),
        ]);

      const colorSwatches = (key, label, palette = ACCENT_COLORS) =>
        h("div", { class: "kg-setting-field" }, [
          h("span", { class: "kg-setting-label" }, label),
          h("div", { class: "kg-color-row" }, [
            ...palette.map((color) =>
              h("button", {
                key: color,
                type: "button",
                class: ["kg-color-swatch", draft[key] === color ? "is-selected" : ""],
                style: { background: color },
                title: color,
                "aria-label": `选择颜色 ${color}`,
                onClick: () => setValue(key, color),
              }),
            ),
            h("input", {
              type: "color",
              value: draft[key],
              class: "kg-color-picker",
              onInput: (e) => setValue(key, e.target.value),
            }),
          ]),
        ]);

      const orientationField = () =>
        h("div", { class: "kg-setting-field" }, [
          h("span", { class: "kg-setting-label" }, "歌词排列方向"),
          h("div", { class: "kg-segment" }, [
            h(
              Button,
              {
                class: ["kg-seg-btn", draft.orientation === "horizontal" ? "is-active" : ""],
                onClick: () => setValue("orientation", "horizontal"),
              },
              { default: () => "横排" },
            ),
            h(
              Button,
              {
                class: ["kg-seg-btn", draft.orientation === "vertical" ? "is-active" : ""],
                onClick: () => setValue("orientation", "vertical"),
              },
              { default: () => "竖排" },
            ),
          ]),
        ]);

      return () =>
        h("div", { class: "kg-settings" }, [
          section("启用", [
            switchRow("enabled", "启用桌面歌词", "关闭后隐藏浮窗，并不再接管原生桌面歌词"),
          ]),
          section("外观", [
            orientationField(),
            sliderField("fontSize", "字号", { min: 20, max: 46, suffix: "px" }),
            sliderField("lineSpacing", "行距", { min: 1, max: 3, step: 0.05, suffix: "×" }),
            sliderField("inactiveOpacity", "非当前行透明度", { min: 15, max: 70, suffix: "%" }),
            colorSwatches("accentColor", "强调色（当前行）"),
            colorSwatches("unplayedColor", "未播放颜色", UNPLAYED_COLORS),
            h("label", { class: "kg-setting-field" }, [
              h("span", { class: "kg-setting-label" }, "描边颜色"),
              h("input", {
                type: "color",
                value: draft.strokeColor,
                class: "kg-color-picker",
                onInput: (e) => setValue("strokeColor", e.target.value),
              }),
            ]),
            sliderField("strokeWidth", "描边粗细", {
              min: 0,
              max: 0.5,
              step: 0.01,
              suffix: "px",
              withInput: true,
            }),
            switchRow("bold", "当前行加粗"),
            switchRow("textShadow", "文字描边", "按描边颜色在文字边缘加轮廓"),
          ]),
          section("内容与控制栏", [
            switchRow("showTranslation", "显示翻译", "歌词含翻译时在原文下方显示"),
            switchRow("showControls", "悬停显示控制栏"),
            switchRow("showVolume", "控制栏显示音量条"),
          ]),
          section("窗口", [
            sliderField("windowWidth", "宽度", { min: 320, max: 1200, step: 10, suffix: "px" }),
            sliderField("windowHeight", "高度", { min: 120, max: 1200, step: 10, suffix: "px" }),
            switchRow("lockPosition", "锁定窗口（鼠标穿透）", "锁定后点击穿透到下层窗口，可在控制栏解锁"),
            sliderField("offsetMs", "歌词时间偏移", {
              min: -10000,
              max: 10000,
              step: 50,
              suffix: "ms",
            }),
          ]),
          h("div", { class: "kg-settings-footer" }, [
            h(
              Button,
              { variant: "ghost", size: "xs", onClick: reset },
              { default: () => "恢复默认" },
            ),
            h(
              Button,
              {
                variant: "primary",
                size: "xs",
                onClick: () => void persist({ silent: false }),
              },
              { default: () => "重新同步到浮窗" },
            ),
            h("span", { class: "kg-settings-message" }, message.value || "改动即时生效"),
          ]),
          h(
            "p",
            { class: "kg-settings-hint" },
            "说明：启用插件后会自动关闭 EchoMusic 原生桌面歌词；停用或卸载本插件时会自动恢复原生桌面歌词。",
          ),
        ]);
    },
  });
};

// ============================== 装配入口 ==============================

// 跨生命周期保留控制器实例：deactivate 时需要复用 activate 阶段记录的原生开关状态
let nativeLyricController = null;
let overlayController = null;

export async function activate(ctx) {
  // 可变状态容器：面板保存与控制器之间共享同一引用
  const state = { settings: normalizeSettings(await ctx.storage.get(STORAGE_KEY)) };

  nativeLyricController = createNativeLyricController(ctx);
  const nativeLyric = nativeLyricController;

  overlayController = createOverlayController(ctx, {
    getSettings: () => state.settings,
    applySettings: async (next, { broadcast = true } = {}) => {
      const previous = state.settings;
      const nextSettings = normalizeSettings(next);
      state.settings = nextSettings;
      if (broadcast) overlayController.broadcast();

      const sizeChanged =
        previous.windowWidth !== nextSettings.windowWidth ||
        previous.windowHeight !== nextSettings.windowHeight;

      if (nextSettings.enabled) {
        // 由关到开：重新接管原生桌面歌词并显示浮窗
        if (!previous.enabled) await nativeLyric.attach();
        overlayController.show();
        if (sizeChanged) overlayController.show();
      } else {
        overlayController.hide();
        // 由开到关：恢复原生桌面歌词
        if (previous.enabled) await nativeLyric.restore();
      }
    },
  });
  const overlay = overlayController;

  overlay.setupChannel();
  overlay.startWatchdog();

  ctx.css.inject(PANEL_CSS);

  ctx.ui.settings.define({
    title: "酷狗风格桌面歌词",
    description: "独立悬浮桌面歌词：橙红高亮、逐字填色、居中滚动；启用自动关闭原生桌面歌词，停用自动恢复。",
    component: createSettingsPanel(ctx, state, overlay),
  });

  // 启用：接管原生桌面歌词并按设置显示浮窗
  if (state.settings.enabled) {
    await nativeLyric.attach();
    overlay.show();
  }

  ctx.dispose(() => {
    overlay.dispose();
  });
}

export async function deactivate(ctx) {
  // 还原原生桌面歌词后关闭本插件浮窗
  try {
    await nativeLyricController?.restore();
  } catch {
    /* ignore */
  }
  nativeLyricController = null;

  try {
    ctx.windows.hide(WINDOW_ID);
    ctx.windows.close(WINDOW_ID);
  } catch {
    /* ignore */
  }

  overlayController?.dispose();
  overlayController = null;
}
