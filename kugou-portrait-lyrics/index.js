const DEFAULT_SETTINGS = {
  fontSize: 30,
  lineGap: 22,
  inactiveOpacity: 38,
  accentColor: "#ff5b3a",
};

const ACCENT_COLORS = ["#ff5b3a", "#ff7838", "#ff9d42", "#ffbf4a"];

const clamp = (value, min, max) =>
  Math.max(min, Math.min(max, Number(value) || 0));

const normalizeSettings = (value) => {
  const source = value && typeof value === "object" ? value : {};
  return {
    fontSize: clamp(source.fontSize ?? DEFAULT_SETTINGS.fontSize, 20, 46),
    lineGap: clamp(source.lineGap ?? DEFAULT_SETTINGS.lineGap, 8, 44),
    inactiveOpacity: clamp(
      source.inactiveOpacity ?? DEFAULT_SETTINGS.inactiveOpacity,
      15,
      70,
    ),
    accentColor: ACCENT_COLORS.includes(source.accentColor)
      ? source.accentColor
      : DEFAULT_SETTINGS.accentColor,
  };
};

const createPreview = () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#242126"/><stop offset="1" stop-color="#09090c"/>
    </linearGradient>
    <radialGradient id="glow"><stop offset="0" stop-color="#ff6038" stop-opacity=".28"/><stop offset="1" stop-color="#ff6038" stop-opacity="0"/></radialGradient>
  </defs>
  <rect width="320" height="180" rx="12" fill="url(#bg)"/>
  <ellipse cx="160" cy="90" rx="150" ry="100" fill="url(#glow)"/>
  <text x="160" y="30" text-anchor="middle" fill="#9a9698" font-size="8" letter-spacing="3" font-family="Arial">LYRIC MODE</text>
  <text x="160" y="52" text-anchor="middle" fill="#fff" font-size="13" font-weight="700" font-family="Arial">夜曲 · 周杰伦</text>
  <g text-anchor="middle" font-family="Arial,sans-serif">
    <text x="160" y="83" fill="#777277" font-size="11">窗外的麻雀 在电线杆上多嘴</text>
    <text x="160" y="111" fill="#ff7046" font-size="17" font-weight="700">你说这一句 很有夏天的感觉</text>
    <text x="160" y="138" fill="#8a8589" font-size="11">手中的铅笔 在纸上来来回回</text>
  </g>
  <rect x="140" y="158" width="40" height="2" rx="1" fill="#ff7046"/>
  </svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
};

const formatArtist = (track) => {
  const raw = track?.artist ?? track?.singer ?? track?.artists;
  if (Array.isArray(raw)) {
    const names = raw
      .map((item) => typeof item === "string" ? item : item?.name)
      .filter(Boolean);
    return names.join(" / ") || "未知歌手";
  }
  if (typeof raw === "string" && raw.trim()) return raw;
  if (raw && typeof raw.name === "string") return raw.name;
  return "未知歌手";
};

const createLyricSkin = (ctx) => {
  const { defineComponent, h, computed } = ctx.vue;
  const LyricPlayerControls = ctx.vue.defineAsyncComponent(
    ctx.ui.components.LyricPlayerControls,
  );

  return defineComponent({
    name: "KugouPortraitLyricSkin",
    props: {
      page: { type: Object, required: true },
    },
    setup(props) {
      const skin = ctx.ui.lyricsPage.useSkin();
      const settings = computed(() => normalizeSettings(skin.settings.value));
      const pageState = computed(() => props.page.state.value || {});
      const track = computed(() => pageState.value.track || {});
      const lyrics = computed(() => pageState.value.lyrics || {});
      const currentIndex = computed(() => {
        const value = Number(lyrics.value.currentIndex);
        return Number.isInteger(value) && value >= 0 ? value : 0;
      });
      const songTitle = computed(
        () => track.value.name || track.value.title || "正在播放",
      );
      const artistName = computed(() => formatArtist(track.value));

      const visibleLines = computed(() => {
        const lines = Array.isArray(lyrics.value.lines) ? lyrics.value.lines : [];
        if (!lines.length) return [];
        const current = Math.min(currentIndex.value, lines.length - 1);
        const range = 3;
        const start = Math.max(0, current - range);
        const end = Math.min(lines.length, current + range + 1);
        return lines.slice(start, end).map((line, offset) => {
          const index = start + offset;
          return {
            key: index,
            text: String(line?.text ?? line?.content ?? ""),
            distance: index - current,
            current: index === current,
          };
        });
      });

      const openQueue = () => props.page.panels.open("queue");
      const openComment = () => props.page.panels.open("comments");
      const openAddToPlaylist = () => props.page.panels.open("add-to-playlist");
      const openSkins = () => ctx.ui.lyricsPage.openSkins();

      return () => {
        const s = settings.value;
        const style = {
          "--kg-accent": s.accentColor,
          "--kg-font-size": `${s.fontSize}px`,
          "--kg-line-gap": `${s.lineGap}px`,
          "--kg-inactive-opacity": String(s.inactiveOpacity / 100),
        };

        const lyricContent = visibleLines.value.length
          ? h(
              "div",
              { class: "kg-portrait-lyric-list" },
              visibleLines.value.map((line) => {
                const opacity = line.current
                  ? 1
                  : Math.max(
                      s.inactiveOpacity / 100,
                      1 - Math.abs(line.distance) * 0.17,
                    );
                return h(
                  "div",
                  {
                    key: line.key,
                    class: ["kg-portrait-lyric-row", line.current ? "is-current" : ""],
                    style: {
                      opacity,
                      transform: line.current ? "scale(1.025)" : "scale(0.97)",
                    },
                  },
                  [
                    line.current
                      ? h("span", { class: "kg-portrait-current-dot" })
                      : null,
                    h("span", { class: "kg-portrait-lyric-text" }, line.text || " "),
                  ],
                );
              }),
            )
          : h("div", { class: "kg-portrait-empty" }, [
              h("span", { class: "kg-portrait-empty-icon" }, "♪"),
              h("span", { class: "kg-portrait-empty-title" }, "暂无歌词"),
              h("span", { class: "kg-portrait-empty-hint" }, "可以尝试切换歌词来源"),
            ]);

        return h("div", { class: "kg-portrait-skin", style }, [
          h("div", { class: "kg-portrait-glow kg-portrait-glow-top" }),
          h("div", { class: "kg-portrait-glow kg-portrait-glow-bottom" }),
          h("header", { class: "kg-portrait-header" }, [
            h("div", { class: "kg-portrait-eyebrow" }, [
              h("span", { class: "kg-portrait-live-dot" }),
              h("span", "LYRIC MODE"),
            ]),
            h("div", { class: "kg-portrait-song-title", title: songTitle.value }, songTitle.value),
            h("div", { class: "kg-portrait-artist", title: artistName.value }, artistName.value),
          ]),
          h("main", { class: "kg-portrait-stage" }, [lyricContent]),
          h("div", { class: "kg-portrait-bottom-mark" }),
          h(
            LyricPlayerControls,
            {
              class: "kg-portrait-player-controls",
              onOpenQueue: openQueue,
              onOpenComment: openComment,
              onOpenAddToPlaylist: openAddToPlaylist,
              onOpenSkins: openSkins,
            },
          ),
        ]);
      };
    },
  });
};

const createSettingsComponent = (ctx) => {
  const { defineComponent, h } = ctx.vue;
  const Slider = ctx.vue.defineAsyncComponent(ctx.ui.components.Slider);
  const Button = ctx.vue.defineAsyncComponent(ctx.ui.components.Button);

  return defineComponent({
    name: "KugouPortraitLyricSettings",
    setup() {
      const skin = ctx.ui.lyricsPage.useSkin();
      const slider = (label, key, min, max, hint) =>
        h("div", { class: "kg-portrait-setting-row" }, [
          h("div", { class: "kg-portrait-setting-heading" }, [
            h("span", label),
            h("span", { class: "kg-portrait-setting-value" }, String(skin.settings.value[key])),
          ]),
          h(Slider, {
            modelValue: skin.settings.value[key],
            min,
            max,
            step: 1,
            "onUpdate:modelValue": (value) => skin.patch({ [key]: Number(value) }),
          }),
          hint ? h("p", { class: "kg-portrait-setting-hint" }, hint) : null,
        ]);

      return () =>
        h("div", { class: "kg-portrait-settings" }, [
          slider("歌词字号", "fontSize", 20, 46, "调整当前行和上下歌词的整体字号。"),
          slider("歌词行距", "lineGap", 8, 44, "调整相邻歌词行之间的距离。"),
          slider("非当前行透明度", "inactiveOpacity", 15, 70, "数值越低，上下歌词越淡。"),
          h("div", { class: "kg-portrait-setting-row" }, [
            h("div", { class: "kg-portrait-setting-heading" }, [
              h("span", "歌词强调色"),
              h("span", { class: "kg-portrait-setting-value" }, skin.settings.value.accentColor),
            ]),
            h(
              "div",
              { class: "kg-portrait-color-options" },
              ACCENT_COLORS.map((color) =>
                h("button", {
                  key: color,
                  type: "button",
                  class: ["kg-portrait-color-swatch", skin.settings.value.accentColor === color ? "is-selected" : ""],
                  style: { background: color },
                  title: color,
                  "aria-label": `选择强调色 ${color}`,
                  onClick: () => skin.patch({ accentColor: color }),
                }),
              ),
            ),
          ]),
          h("div", { class: "kg-portrait-settings-actions" }, [
            h(
              Button,
              {
                variant: "outline",
                size: "xs",
                onClick: () => skin.patch(DEFAULT_SETTINGS),
              },
              { default: () => "恢复默认" },
            ),
          ]),
        ]);
    },
  });
};

const validateSettings = (values) => {
  const normalized = normalizeSettings(values);
  return JSON.stringify(normalized) === JSON.stringify(values)
    ? true
    : { errors: ["设置值超出范围"] };
};

export function activate(ctx) {
  if (!ctx.ui?.lyricsPage?.register) {
    ctx.toast.warning("当前 EchoMusic 版本暂不支持自定义歌词页皮肤");
    return;
  }

  ctx.ui.lyricsPage.register({
    id: "kugou-portrait",
    title: "酷狗橙红竖屏歌词",
    preview: createPreview(),
    component: createLyricSkin(ctx),
    titlebar: "host",
    tools: "host",
    settings: {
      defaults: DEFAULT_SETTINGS,
      validate: validateSettings,
      component: createSettingsComponent(ctx),
    },
  });
}
