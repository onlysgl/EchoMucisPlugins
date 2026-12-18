/**
 * 酷狗概念版自动领 VIP 插件
 *
 * 听歌时自动调用酷狗概念版官方活动接口：
 *  1. 每日签到（领取一天畅听会员）  -> ctx.kugou.user.claimDayVip(receiveDay)
 *  2. 听歌升级奖励（升级概念会员）  -> ctx.kugou.user.upgradeDayVip()
 *
 * 分层说明：
 *  - 常量区：默认配置、错误码映射等静态数据。
 *  - 工具层：日期、登录态读取、响应解析等纯函数。
 *  - 存储层：插件私有 KV（设置、领取记录）读写。
 *  - 服务层：领取请求编排、当日去重与结果归类。
 *  - UI 层：设置面板组件，仅通过明确参数与服务层交互。
 * 鉴权、设备态与安全验证（ssaCode）由 EchoMusic 宿主请求链路统一处理。
 */

// ============================== 常量区 ==============================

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

/** 已知业务错误码映射（取自酷狗概念版客户端实测反编译逻辑与公开签到项目） */
const KNOWN_CODES = {
  20017: "登录信息已失效，请重新登录",
  20018: "登录信息已失效，请重新登录",
  20002: "未登录或登录态无效，请重新登录",
  // 每日签到终态：今日已领取（不同接口 / 版本返回 130012 或 131001）
  130012: "今日已领取",
  131001: "今日已领取",
  // 升级奖励终态：次数用光 / SVIP 在有效期内无需升级 / 已是 SVIP（今日升级奖励已领）
  30002: "今日领取次数已用光",
  297000: "SVIP 仍在有效期内，无需升级",
  297002: "已升级 SVIP",
  20028: "需要完成安全验证后再试",
  34139: "需要完成安全验证后再试",
};

/**
 * 视为“已完成”的终态错误码：今日已领取 / 次数用光 / 无需升级或已是 SVIP。
 * 说明：130012、131001、30002 有公开签到源码判定佐证；297000、297002 来自上游实测
 * 错误码表（标注“正常情况无需处理”，非客户端反编译主映射表），语义为升级奖励已
 * 处理、无需再领，按终态归为已完成，不弹失败提示。
 */
const CLAIMED_CODES = new Set([130012, 131001, 30002, 297000, 297002]);

// ============================== 工具层 ==============================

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

/** 读取当前 EchoMusic 登录态（经 pinia 读取 user store） */
function readLogin(ctx) {
  try {
    const state = ctx.pinia?.state?.value?.user;
    if (!state) return { isLoggedIn: false, nickname: "", userid: 0 };
    return {
      isLoggedIn: Boolean(state.isLoggedIn),
      nickname: state.info?.nickname || "",
      userid: Number(state.info?.userid) || 0,
    };
  } catch {
    return { isLoggedIn: false, nickname: "", userid: 0 };
  }
}

/**
 * 解析 busi_vip 列表，判定当前已开通的会员身份（口径对齐宿主 accountVip 工具）：
 *  - conceptVip：概念会员，busi_vip 中 product_type=svip 且 is_vip=1
 *  - musicVip：畅听会员，busi_vip 中 product_type=tvip 且 is_vip=1
 */
function readVipStatus(body) {
  const empty = { conceptVip: false, musicVip: false };
  if (!body || typeof body !== "object") return empty;
  const data = body.data && typeof body.data === "object" ? body.data : body;
  const list = Array.isArray(data.busi_vip) ? data.busi_vip : [];
  const active = (productType) =>
    list.some((item) => {
      const record = item && typeof item === "object" ? item : {};
      const type = String(record.product_type ?? record.product ?? "");
      return type === productType && Number(record.is_vip) === 1;
    });
  return { conceptVip: active("svip"), musicVip: active("tvip") };
}

/**
 * 查询当前账号已开通的 VIP 身份。
 * 查询不可用（异常 / 无有效数据）时 available=false：不阻断领取流程，按未拥有处理，照常发请求。
 */
async function readAccountVip(ctx) {
  const fallback = { available: false, conceptVip: false, musicVip: false };
  try {
    const body = await ctx.kugou.user.getUserVipDetail();
    if (Number(body?.status) !== 1) return fallback;
    return { available: true, ...readVipStatus(body) };
  } catch {
    return fallback;
  }
}

/** 从上游响应体解析领取结果 */
function parseBody(body) {
  if (body == null || typeof body !== "object") {
    return { ok: false, claimed: false, message: "响应为空或格式异常", code: -1, at: Date.now() };
  }
  const code = Number(body.error_code ?? body.errcode ?? body.err_code ?? body.code ?? 0);
  const rawMsg = String(body.error_msg ?? body.msg ?? body.info ?? body.message ?? "");
  const innerErr =
    body.error && typeof body.error === "object" ? String(body.error.message ?? "") : "";
  const message = [rawMsg, innerErr].filter(Boolean).join("：");

  const status = Number(body.status);
  const failed = status === 0 || (code !== 0 && !Number.isNaN(code));

  if (!failed) {
    return { ok: true, claimed: false, message: message || "领取成功", code: 0, at: Date.now() };
  }

  const known = KNOWN_CODES[code];
  // 终态（今日已领取 / 次数用光）直接展示干净文案，不附带上游原始错误信息
  const finalMessage = CLAIMED_CODES.has(code)
    ? known || "今日已领取"
    : known
      ? message && message !== known
        ? `${known}（${message}）`
        : known
      : message || `错误码 ${code}`;
  return {
    ok: false,
    claimed: CLAIMED_CODES.has(code),
    message: finalMessage,
    code: Number.isNaN(code) ? -1 : code,
    at: Date.now(),
  };
}

/** 从请求异常中提取可读结果（宿主 502 会把上游业务错误包在 error.response.body） */
function resultFromError(error) {
  const body = error?.response?.body;
  if (body && typeof body === "object") return parseBody(body);
  return {
    ok: false,
    claimed: false,
    message: String(error?.message || "请求失败"),
    code: -1,
    at: Date.now(),
  };
}

// ============================== 存储层 ==============================

const storage = {
  async getSettings(ctx) {
    const saved = await ctx.storage.get(SETTINGS_KEY);
    return normalizeSettings(saved);
  },

  async setSettings(ctx, settings) {
    await ctx.storage.set(SETTINGS_KEY, settings);
  },

  async getRecord(ctx) {
    const record = await ctx.storage.get(RECORD_KEY);
    return record && typeof record === "object" ? record : null;
  },

  async setRecord(ctx, record) {
    await ctx.storage.set(RECORD_KEY, record);
  },
};

// ============================== 服务层 ==============================

/** 单步是否已完成：领取成功或处于终态（今日已领 / 次数用光） */
const isStepDone = (entry) => Boolean(entry && (entry.ok || entry.claimed));

/** 当日记录是否全部完成（未执行的步骤为 null，不参与判定） */
function isDone(record) {
  const steps = [record.checkin, record.upgrade].filter(Boolean);
  return steps.length > 0 && steps.every(isStepDone);
}

function emptyRecord(date, login) {
  return {
    date,
    account: login.nickname || String(login.userid || ""),
    requested: false,
    checkin: null,
    upgrade: null,
  };
}

/** 每日签到：领取一天畅听会员 */
async function claimCheckin(ctx) {
  const body = await ctx.kugou.user.claimDayVip(todayStr());
  return parseBody(body);
}

/** 听歌升级奖励：升级概念会员 */
async function claimUpgrade(ctx) {
  const body = await ctx.kugou.user.upgradeDayVip();
  return parseBody(body);
}

/** 包裹单次请求，异常归并为失败结果，不抛出 */
async function safeCall(task) {
  try {
    return await task();
  } catch (error) {
    return resultFromError(error);
  }
}

/** 账号已拥有对应会员：不发请求，按终态记录，归入已完成 */
function ownedResult(message) {
  return { ok: false, claimed: true, preOwned: true, message, code: 0, at: Date.now() };
}

/**
 * 执行领取流程。
 * @param {object} ctx 插件上下文
 * @param {object} settings 已归一化的插件设置
 * @param {object} options
 * @param {boolean} options.manual 手动补领：忽略当日去重限制
 * @returns {Promise<{skipped?: string}>} 跳过原因（未登录 / 已完成 / 已请求过）
 */
async function runClaim(ctx, settings, { manual = false } = {}) {
  const login = readLogin(ctx);
  // 未登录：不发请求，也不提示
  if (!login.isLoggedIn) return { skipped: "not-logged-in" };

  const today = todayStr();
  const previous = await storage.getRecord(ctx);
  const record = previous && previous.date === today ? previous : emptyRecord(today, login);

  if (!manual) {
    if (isDone(record)) return { skipped: "done" };
    // 当日已请求过：自动触发不再重复发起，失败留待手动补领
    if (record.requested) return { skipped: "already-requested" };
  }

  record.requested = true;
  record.account = login.nickname || String(login.userid || "");

  // 领取前预检：已是对应会员则跳过该步骤，不再发送请求；查询不可用则按未拥有处理，照常请求
  const vip = await readAccountVip(ctx);
  const ownedCheckin = vip.available && vip.musicVip;
  const ownedUpgrade = vip.available && vip.conceptVip;

  if (settings.autoCheckin || manual) {
    record.checkin = ownedCheckin
      ? ownedResult("已是畅听会员，无需领取")
      : await safeCall(() => claimCheckin(ctx));
  }
  if (settings.autoUpgrade || manual) {
    record.upgrade = ownedUpgrade
      ? ownedResult("已是概念会员，无需领取")
      : await safeCall(() => claimUpgrade(ctx));
  }

  await storage.setRecord(ctx, record);

  const checkin = record.checkin;
  const upgrade = record.upgrade;
  const executedSteps = [checkin, upgrade].filter(Boolean);
  const anyFailed = executedSteps.some((entry) => !entry.ok && !entry.claimed);
  // 全部领取成功，或处于“今日已领取 / 次数用光”终态，均视为已完成，不按错误处理
  const allDone = executedSteps.length > 0 && executedSteps.every(isStepDone);

  const stepText = (label, entry) => (entry ? `${label}：${entry.message}` : `${label}：未执行`);
  const detail = [stepText("签到", checkin), stepText("升级奖励", upgrade)].join("；");

  if (allDone) {
    ctx.toast.success(`酷狗概念版VIP领取已完成｜${detail}`);
  } else if (anyFailed) {
    ctx.toast.warning(`酷狗概念版VIP领取未完成｜${detail}`);
  }

  return { record };
}

// ============================== UI 层 ==============================

function createSettingsPanel(ctx, state) {
  const { defineComponent, h, ref, defineAsyncComponent } = ctx.vue;
  const Button = defineAsyncComponent(ctx.ui.components.Button);
  const Switch = defineAsyncComponent(ctx.ui.components.Switch);
  const Select = defineAsyncComponent(ctx.ui.components.Select);

  return defineComponent({
    name: "KugouVipCheckinSettings",
    setup() {
      const draft = ref(normalizeSettings(state.settings));
      const record = ref(null);
      const saving = ref(false);
      const login = ref(readLogin(ctx));

      const refreshRecord = async () => {
        record.value = await storage.getRecord(ctx);
        login.value = readLogin(ctx);
      };

      refreshRecord().catch(() => {});

      const save = async () => {
        saving.value = true;
        try {
          const next = normalizeSettings(draft.value);
          await storage.setSettings(ctx, next);
          state.settings = next;
          ctx.toast.success("设置已保存");
        } finally {
          saving.value = false;
        }
      };

      const manualClaim = async () => {
        saving.value = true;
        try {
          await runClaim(ctx, state.settings, { manual: true });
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
        if (entry.preOwned) return `已是会员（${entry.message}）`;
        if (entry.ok) return `已领取（${entry.message}）`;
        if (entry.claimed) return `已完成（${entry.message}）`;
        return `未成功（${entry.message}${entry.code ? `，码 ${entry.code}` : ""}）`;
      };

      const accountText = login.value.isLoggedIn
        ? `已登录：${login.value.nickname || login.value.userid}`
        : "未登录（插件不会自动发送请求）";

      return () =>
        h("div", { style: "display:grid;gap:14px;" }, [
          h(
            "div",
            {
              style:
                "display:grid;gap:6px;padding:10px 12px;border-radius:10px;background:rgba(127,127,127,0.08);font-size:12px;line-height:1.6;",
            },
            [
              h("div", null, accountText),
              h("div", null, `记录日期：${record.value?.date ?? "—"}`),
              h("div", null, `每日签到：${statusText(record.value?.checkin)}`),
              h("div", null, `升级奖励：${statusText(record.value?.upgrade)}`),
              record.value?.checkin?.at
                ? h("div", { style: "opacity:.7;" }, `最近执行时间：${formatTime(record.value.checkin.at)}`)
                : null,
            ],
          ),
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
            { style: "display:flex;gap:8px;flex-wrap:wrap;" },
            [
              h(
                Button,
                { size: "xs", onClick: save, disabled: saving.value, loading: saving.value },
                { default: () => "保存设置" },
              ),
              h(
                Button,
                { variant: "outline", size: "xs", onClick: manualClaim, disabled: saving.value, loading: saving.value },
                { default: () => "立即领取（补领）" },
              ),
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
}

// ============================== 装配入口 ==============================

export function activate(ctx) {
  // 可变状态容器：设置在异步回填与面板保存间共享引用，避免闭包快照不一致
  const state = { settings: normalizeSettings(undefined) };

  storage
    .getSettings(ctx)
    .then((saved) => {
      state.settings = saved;
    })
    .catch(() => {});

  // 开始 / 恢复播放时尝试领取；immediate 保证启动时若已在播放也会检查一次
  ctx.events.onPlay(() => {
    if (!state.settings.enabled) return;
    void runClaim(ctx, state.settings);
  }, { immediate: true });

  ctx.ui.settings.define({
    title: "酷狗概念版自动领 VIP",
    component: createSettingsPanel(ctx, state),
  });

  ctx.toast.success(`${ctx.manifest.name} 已启用`);
}
//（注：内容由AI生成）
