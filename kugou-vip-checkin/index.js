/**
 * 酷狗概念版自动领 VIP 插件
 *
 * 听歌时自动调用酷狗概念版官方活动接口：
 *  1. 每日签到（领取一天畅听会员）  -> ctx.kugou.user.claimDayVip(receiveDay)
 *  2. 听歌升级奖励（升级概念会员）  -> ctx.kugou.user.upgradeDayVip()
 *
 * 鉴权、设备态与安全验证（ssaCode）由 EchoMusic 宿主请求链路统一处理，
 * 插件只发起业务请求并解析结果。
 */

const SETTINGS_KEY = "settings";
const RECORD_KEY = "lastClaim";

const DEFAULT_SETTINGS = {
  // 总开关：关闭后不自动领取，也不响应自动触发
  enabled: true,
  // 自动每日签到（领取一天畅听会员）
  autoCheckin: true,
  // 自动领取听歌升级奖励
  autoUpgrade: true,
  // 触发时机：dailyFirst = 每天首次播放；everyTrack = 每首歌开始播放
  trigger: "dailyFirst",
};

const TRIGGER_OPTIONS = [
  { label: "每天首次播放时", value: "dailyFirst" },
  { label: "每首歌开始播放时", value: "everyTrack" },
];

/** 北京时间日期字符串 YYYY-MM-DD */
function todayStr() {
  const now = new Date();
  const bj = new Date(now.getTime() + now.getTimezoneOffset() * 60000 + 8 * 3600000);
  const y = bj.getFullYear();
  const m = String(bj.getMonth() + 1).padStart(2, "0");
  const d = String(bj.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatTime(ts) {
  if (!ts) return "—";
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function normalizeSettings(value) {
  const source = value && typeof value === "object" ? value : {};
  const trigger = TRIGGER_OPTIONS.some((item) => item.value === source.trigger)
    ? source.trigger
    : DEFAULT_SETTINGS.trigger;
  return {
    enabled: source.enabled ?? DEFAULT_SETTINGS.enabled,
    autoCheckin: source.autoCheckin ?? DEFAULT_SETTINGS.autoCheckin,
    autoUpgrade: source.autoUpgrade ?? DEFAULT_SETTINGS.autoUpgrade,
    trigger,
  };
}

/** 宽容解析酷狗响应：成功 = status 非 0 且 error_code 为 0/缺失 */
function parseResult(body) {
  if (body == null || typeof body !== "object") {
    return { ok: false, message: "响应为空或格式异常" };
  }
  const status = Number(body.status);
  const errorCode = Number(
    body.error_code ?? body.errcode ?? body.err_code ?? 0,
  );
  const message = String(body.msg ?? body.info ?? body.message ?? "").trim();
  const failed = status === 0 || (errorCode !== 0 && !Number.isNaN(errorCode));
  if (failed) {
    return { ok: false, message: message || `服务端返回错误码 ${errorCode}` };
  }
  return { ok: true, message: message || "领取成功" };
}

/** 从异常中提取可读信息 */
function messageFromError(error) {
  const body = error?.response?.body;
  const msg = body && typeof body === "object" ? body.msg || body.info : "";
  return String(msg || error?.message || "请求失败");
}

/** 每日签到：领取一天畅听会员 */
async function runCheckin(ctx) {
  const receiveDay = todayStr();
  const body = await ctx.kugou.user.claimDayVip(receiveDay);
  return parseResult(body);
}

/** 听歌升级奖励：升级概念会员 */
async function runUpgrade(ctx) {
  const body = await ctx.kugou.user.upgradeDayVip();
  return parseResult(body);
}

/** 读取本地记录 */
async function readRecord(ctx) {
  const record = await ctx.storage.get(RECORD_KEY);
  return record && typeof record === "object" ? record : null;
}

/** 写入本地记录 */
async function writeRecord(ctx, record) {
  await ctx.storage.set(RECORD_KEY, record);
}

export function activate(ctx) {
  // activate 为同步入口，先用默认设置占位，已保存配置异步回填
  let settings = normalizeSettings(undefined);
  let running = false;

  ctx.storage
    .get(SETTINGS_KEY)
    .then((saved) => {
      settings = normalizeSettings(saved);
    })
    .catch(() => {});

  /**
   * 执行一次领取流程。
   * @param {object} opts
   * @param {boolean} opts.manual 手动补领：忽略“今天已领完”的跳过逻辑
   */
  async function ensureClaim(opts = {}) {
    const { manual = false } = opts;
    if (!settings.enabled && !manual) return;
    if (running) return;

    const record = await readRecord(ctx);
    const today = todayStr();
    const alreadyDone =
      settings.trigger === "dailyFirst" &&
      record?.date === today &&
      record.checkin?.ok &&
      record.upgrade?.ok;

    if (alreadyDone && !manual) return;

    running = true;
    const next = {
      date: today,
      checkin: record?.checkin ?? null,
      upgrade: record?.upgrade ?? null,
    };

    try {
      if (settings.autoCheckin || manual) {
        try {
          next.checkin = await runCheckin(ctx);
        } catch (error) {
          next.checkin = { ok: false, message: messageFromError(error), at: Date.now() };
        }
      }

      if (settings.autoUpgrade || manual) {
        try {
          next.upgrade = await runUpgrade(ctx);
        } catch (error) {
          next.upgrade = { ok: false, message: messageFromError(error), at: Date.now() };
        }
      }

      await writeRecord(ctx, next);

      const checkinText = next.checkin ? `签到：${next.checkin.message}` : "签到：未执行";
      const upgradeText = next.upgrade ? `升级奖励：${next.upgrade.message}` : "升级奖励：未执行";
      const allOk = next.checkin?.ok && next.upgrade?.ok;
      if (allOk) {
        ctx.toast.success(`酷狗 VIP 领取成功｜${checkinText}；${upgradeText}`);
      } else {
        ctx.toast.warning(`酷狗 VIP 领取未完成｜${checkinText}；${upgradeText}`);
      }
    } finally {
      running = false;
    }
  }

  // 开始 / 恢复播放时尝试领取；immediate 保证启动时若已在播放也会检查一次
  ctx.events.onPlay(() => {
    void ensureClaim();
  }, { immediate: true });

  // ---------- 设置面板 ----------
  const { defineComponent, h, ref, defineAsyncComponent } = ctx.vue;
  const Button = defineAsyncComponent(ctx.ui.components.Button);
  const Switch = defineAsyncComponent(ctx.ui.components.Switch);
  const Select = defineAsyncComponent(ctx.ui.components.Select);

  const SettingsPanel = defineComponent({
    name: "KugouVipCheckinSettings",
    setup() {
      const draft = ref(normalizeSettings(settings));
      const record = ref(null);
      const saving = ref(false);

      readRecord(ctx)
        .then((stored) => {
          record.value = stored;
        })
        .catch(() => {});

      const refreshRecord = async () => {
        record.value = await readRecord(ctx);
      };

      const save = async () => {
        saving.value = true;
        try {
          settings = normalizeSettings(draft.value);
          await ctx.storage.set(SETTINGS_KEY, settings);
          ctx.toast.success("设置已保存");
        } finally {
          saving.value = false;
        }
      };

      const manualClaim = async () => {
        saving.value = true;
        try {
          await ensureClaim({ manual: true });
          await refreshRecord();
        } finally {
          saving.value = false;
        }
      };

      const row = (label, control) =>
        h(
          "div",
          { style: "display:flex;justify-content:space-between;align-items:center;gap:12px;" },
          [h("span", { style: "flex:1;" }, label), control],
        );

      const statusText = (entry) => {
        if (!entry) return "未执行";
        return entry.ok ? `已领取（${entry.message}）` : `未成功（${entry.message}）`;
      };

      return () =>
        h("div", { style: "display:grid;gap:14px;" }, [
          row(
            "启用自动领取",
            h(Switch, {
              modelValue: draft.value.enabled,
              "onUpdate:modelValue": (v) => (draft.value.enabled = Boolean(v)),
            }),
          ),
          row(
            "自动每日签到（领一天畅听会员）",
            h(Switch, {
              modelValue: draft.value.autoCheckin,
              "onUpdate:modelValue": (v) => (draft.value.autoCheckin = Boolean(v)),
            }),
          ),
          row(
            "自动领取听歌升级奖励",
            h(Switch, {
              modelValue: draft.value.autoUpgrade,
              "onUpdate:modelValue": (v) => (draft.value.autoUpgrade = Boolean(v)),
            }),
          ),
          row(
            "触发时机",
            h(Select, {
              modelValue: draft.value.trigger,
              options: TRIGGER_OPTIONS,
              "onUpdate:modelValue": (v) => {
                draft.value.trigger = TRIGGER_OPTIONS.some((o) => o.value === v)
                  ? v
                  : "dailyFirst";
              },
            }),
          ),
          h(
            "div",
            {
              style:
                "display:grid;gap:6px;padding:10px 12px;border-radius:10px;background:rgba(127,127,127,0.08);font-size:12px;line-height:1.6;",
            },
            [
              h("div", null, `记录日期：${record.value?.date ?? "—"}`),
              h("div", null, `每日签到：${statusText(record.value?.checkin)}`),
              h("div", null, `升级奖励：${statusText(record.value?.upgrade)}`),
              record.value?.checkin?.at
                ? h("div", { style: "opacity:.7;" }, `最近执行时间：${formatTime(record.value.checkin.at)}`)
                : null,
            ],
          ),
          h(
            "div",
            { style: "display:flex;gap:8px;flex-wrap:wrap;" },
            [
              h(Button, { size: "xs", onClick: save, disabled: saving }, { default: () => "保存设置" }),
              h(Button, { variant: "outline", size: "xs", onClick: manualClaim, disabled: saving }, { default: () => "立即领取（补领）" }),
            ],
          ),
          h(
            "p",
            { style: "font-size:12px;opacity:.7;line-height:1.6;margin:0;" },
            "说明：本插件仅调用酷狗概念版官方活动接口领取本人账号权益，不破解、不绕过付费；需先在 EchoMusic 登录酷狗账号。活动规则与风控以酷狗官方为准，自动化领取可能受平台限制。",
          ),
        ]);
    },
  });

  ctx.ui.settings.define({
    title: "酷狗概念版自动领 VIP",
    component: SettingsPanel,
  });

  ctx.toast.success(`${ctx.manifest.name} 已启用`);
}
