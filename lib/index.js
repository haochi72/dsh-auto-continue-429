/**
 * dsh-auto-continue-429 — 单文件双端入口（宿主端 Node + 客户端浏览器打包期通过）
 *
 * ⚠️ 不要在本文件的 ESM 顶层（模块级）写任何 `import "node:..."`。
 *    DSH 的客户端 bundler 会把本模块也打到浏览器侧的 cordis loader 里，
 *    顶层出现 node builtins 会导致 bundler 打包失败、最终 export 出来的
 *    plugin 对象变成 undefined，触发"invalid plugin…received undefined"错误。
 *
 * 正确策略：
 *   - Node builtins（fs/path/os/crypto）统一通过「lazy dynamic import」在
 *     `apply(ctx, config)` 第一次被调用后再获取（apply 是 async，返回 Promise
 *     对 cordis 是合法的）。
 *   - 模块顶层只有 createUserMessage、name、inject、CONFIG_DEFAULTS 等纯数据，
 *     确保：
 *       1) 客户端 bundler 能顺利 parse + bundle
 *       2) cordis loader 永远能拿到 `typeof apply === "function"`
 *           （不再 received undefined）
 *       3) Node.js 宿主端执行时，apply 里会再懒加载 Node 内置模块。
 */

// ── createUserMessage 内联实现（浏览器/Node 双端都可运行）─────────────
// 不再依赖 @deepseek-ai/dsh-llm，也不依赖顶层 import。
// Node 22+ 和所有现代浏览器都自带 globalThis.crypto.randomUUID()。
function _deepFreeze(obj) {
  if (obj === null || obj === undefined) return obj;
  const t = typeof obj;
  if (t !== "object" && t !== "function") return obj;
  if (Object.isFrozen(obj)) return obj;
  const propNames = Object.getOwnPropertyNames(obj);
  for (const k of propNames) _deepFreeze(obj[k]);
  return Object.freeze(obj);
}

export function createUserMessage(input) {
  const clone = (typeof structuredClone === "function")
    ? structuredClone(input)
    : JSON.parse(JSON.stringify(input));
  const msg = {
    ...clone,
    role: "user",
    id: globalThis.crypto.randomUUID(),
  };
  return _deepFreeze(msg);
}

const name = "auto-continue-429";
const inject = ["agents"];

const CONFIG_DEFAULTS = {
  maxRetries: 20,
  initialDelayMs: 2000,
  maxDelayMs: 60000,
  jitterRatio: 0.15,
  continueMessage: "continue",
};

const DEFAULT_MAX_RETRIES = 20;
const MIN_MAX_RETRIES = 1;
const MAX_MAX_RETRIES = 100;
// DSH 适配器把 provider 错误归为稳定 code：
//   - "RATE_LIMIT"  429 请求频率受限（dsh-llm 的 LlmError.failure.code）
//   - "QUOTA"       配额/余额耗尽（OpenAI 系 "insufficient_quota" 等被
//                   isQuotaExceededError 归一化为 QUOTA_EXCEEDED_CODE）
// 两类都属于"临时无法完成、可稍后继续"的失败，插件都应自动 continue。
const RETRYABLE_ERROR_CODES = new Set(["RATE_LIMIT", "QUOTA"]);
// 两个独立的开关：
//   - `enabled`  设置页主开关（停用后插件整体失效，对话框里的开关按钮也会隐藏）
//   - `quickOn`  对话框底部的快捷开关（与设置页主开关「不联动」，各自独立）
// 自动 continue 仅在 `enabled && quickOn` 同时为真时才会触发。
let settings = { enabled: true, quickOn: true, buttonHidden: false, maxRetries: DEFAULT_MAX_RETRIES };
let settingsFile = null;
let settingsLoaded = false;

// ── Node.js builtins 的 lazy loader（只在宿主端 apply 被调用时触发）─────
/**
 * @type {Promise<{
 *   isNode: true,
 *   fs: typeof import("node:fs"),
 *   path: typeof import("node:path"),
 *   os: typeof import("node:os"),
 * }> | Promise<{isNode:false}>}
 */
let _builtinsPromise = null;
function getBuiltins() {
  if (_builtinsPromise) return _builtinsPromise;
  _builtinsPromise = (async () => {
    try {
      const [fs, path, os] = await Promise.all([
        import("node:fs"),
        import("node:path"),
        import("node:os"),
      ]);
      return { isNode: true, fs, path, os };
    } catch {
      return { isNode: false };
    }
  })();
  return _builtinsPromise;
}

// settingsFile / loadSettings / saveSettings 在拿到 builtins 后才能使用
function ensureNodeRuntimeOrThrow(b) {
  if (!b.isNode) throw new Error("not running on Node.js host runtime");
}
function ensureSettingsReady(b) {
  ensureNodeRuntimeOrThrow(b);
  if (!settingsFile) {
    // 注意：第一次调用时 settingsFile、settingsLoaded 都在同一个微任务里初始化
    settingsFile = b.path.join(b.os.homedir(), ".dsh", "auto-continue-429.json");
  }
  if (!settingsLoaded) {
    try {
      if (b.fs.existsSync(settingsFile)) {
        const data = JSON.parse(b.fs.readFileSync(settingsFile, "utf8"));
        settings = { ...settings, ...data };
        const n = Number(settings.maxRetries);
        if (!Number.isFinite(n) || n < MIN_MAX_RETRIES || n > MAX_MAX_RETRIES) {
          settings.maxRetries = DEFAULT_MAX_RETRIES;
        } else {
          settings.maxRetries = Math.floor(n);
        }
      }
    } catch {
      // 读取失败，使用默认值
    }
    settingsLoaded = true;
  }
}
function saveSettingsNow(b) {
  ensureNodeRuntimeOrThrow(b);
  ensureSettingsReady(b);
  try {
    const dir = b.path.join(b.os.homedir(), ".dsh");
    if (!b.fs.existsSync(dir)) b.fs.mkdirSync(dir, { recursive: true });
    b.fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
  } catch {
    // 写入失败，忽略
  }
}

// ── 退避算法 ───────────────────────────────────────────────────────────
function calculateBackoff(retryCount, initialDelayMs, maxDelayMs, jitterRatio) {
  const exponent = Math.min(retryCount - 1, 10);
  const exponential = Math.min(initialDelayMs * 2 ** exponent, maxDelayMs);
  const jitter = 1 - jitterRatio + 2 * jitterRatio * Math.random();
  return Math.min(exponential * jitter, maxDelayMs);
}

// ── apply ──────────────────────────────────────────────────────────────
// Cordis 接受 async apply；我们用它做 Node builtins 的延迟加载。
async function apply(ctx, config = {}) {
  const b = await getBuiltins();

  // 在浏览器侧（/ 或任何非 Node 运行时）：只是一个合法的空 cordis 插件，
  // 不做任何事（真正的客户端 UI 由 dsh.client.inject 通过 client.js 注入）。
  if (!b.isNode) return;

  // ===== 宿主端（Node）真实业务逻辑 =====
  ensureSettingsReady(b);

  const initialDelayMs = config.initialDelayMs ?? CONFIG_DEFAULTS.initialDelayMs;
  const maxDelayMs = config.maxDelayMs ?? CONFIG_DEFAULTS.maxDelayMs;
  const jitterRatio = config.jitterRatio ?? CONFIG_DEFAULTS.jitterRatio;
  const continueMessage = config.continueMessage ?? CONFIG_DEFAULTS.continueMessage;

  // 兼容 schema 级别的 maxRetries 初始值（若配置了且合法）
  const schemaMax = Number(config.maxRetries);
  if (
    Number.isFinite(schemaMax) &&
    schemaMax >= MIN_MAX_RETRIES &&
    schemaMax <= MAX_MAX_RETRIES &&
    settings.maxRetries === DEFAULT_MAX_RETRIES
  ) {
    settings.maxRetries = Math.floor(schemaMax);
    saveSettingsNow(b);
  }
  function getMaxRetries() { return settings.maxRetries; }

  const sessionState = new Map();

  // ── HTTP 路由（供客户端读取/切换状态）────────────────────────────────
  ctx.inject(["webServer"], (wctx) => {
    wctx.effect(() => {
      const routes = [
        {
          kind: "exact",
          path: "/api/auto-continue-429/state",
          handler: async (req, res) => {
            if (req.method !== "GET" && req.method !== "HEAD") {
              res.writeHead(405); res.end();
              return;
            }
            let retryCount = 0;
            for (const s of sessionState.values()) {
              retryCount = Math.max(retryCount, s.retryCount);
            }
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({
              enabled: settings.enabled,
              quickOn: settings.quickOn,
              buttonHidden: settings.buttonHidden,
              retryCount,
              maxRetries: getMaxRetries(),
            }));
          },
        },
        {
          kind: "exact",
          path: "/api/auto-continue-429/toggle",
          handler: async (req, res) => {
            if (req.method !== "POST") { res.writeHead(405); res.end(); return; }
            settings.enabled = !settings.enabled;
            saveSettingsNow(b);
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ enabled: settings.enabled, maxRetries: getMaxRetries() }));
          },
        },
        {
          kind: "exact",
          path: "/api/auto-continue-429/toggle-quick",
          handler: async (req, res) => {
            if (req.method !== "POST") { res.writeHead(405); res.end(); return; }
            settings.quickOn = !settings.quickOn;
            saveSettingsNow(b);
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ quickOn: settings.quickOn, enabled: settings.enabled }));
          },
        },
        {
          kind: "exact",
          path: "/api/auto-continue-429/hide-button",
          handler: async (req, res) => {
            if (req.method !== "POST") { res.writeHead(405); res.end(); return; }
            try {
              const chunks = [];
              for await (const chunk of req) chunks.push(chunk);
              const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
              settings.buttonHidden = body.hidden === true;
              saveSettingsNow(b);
              res.writeHead(200, { "content-type": "application/json" });
              res.end(JSON.stringify({ buttonHidden: settings.buttonHidden, maxRetries: getMaxRetries() }));
            } catch {
              res.writeHead(400); res.end("invalid json");
            }
          },
        },
        {
          kind: "exact",
          path: "/api/auto-continue-429/set-max-retries",
          handler: async (req, res) => {
            if (req.method !== "POST") { res.writeHead(405); res.end(); return; }
            try {
              const chunks = [];
              for await (const chunk of req) chunks.push(chunk);
              const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
              const n = Number(body.maxRetries);
              if (
                !Number.isFinite(n) ||
                n < MIN_MAX_RETRIES ||
                n > MAX_MAX_RETRIES
              ) {
                res.writeHead(400, { "content-type": "application/json" });
                res.end(JSON.stringify({
                  ok: false,
                  error: `maxRetries 必须是 ${MIN_MAX_RETRIES}-${MAX_MAX_RETRIES} 之间的整数`,
                  maxRetries: getMaxRetries(),
                }));
                return;
              }
              settings.maxRetries = Math.floor(n);
              saveSettingsNow(b);
              res.writeHead(200, { "content-type": "application/json" });
              res.end(JSON.stringify({ ok: true, maxRetries: settings.maxRetries }));
            } catch {
              res.writeHead(400, { "content-type": "application/json" });
              res.end(JSON.stringify({ ok: false, error: "invalid json", maxRetries: getMaxRetries() }));
            }
          },
        },
      ];
      const disposers = routes.map((r) => wctx.webServer.register(r));
      return () => disposers.forEach((d) => d());
    });
  });

  // ── 会话事件监听 ──────────────────────────────────────────────────
  ctx.on("session/event", (session, event) => {
    const sessionId = session.id;

    if (event.type === "turn/end") {
      const reason = event.data?.reason;
      // 正常完成（reason 为空）或非错误/中止的 turn：重置连续失败计数
      if (!reason || (reason.kind !== "error" && reason.kind !== "aborted")) {
        const s = sessionState.get(sessionId);
        if (s) s.retryCount = 0;
        return;
      }
    }

    if (event.type !== "turn/end") return;
    const reason = event.data?.reason;
    if (!reason || reason.kind !== "error") return;
    if (!reason.error || !RETRYABLE_ERROR_CODES.has(reason.error.code)) return;

    if (!settings.enabled || !settings.quickOn) {
      console.info("[auto-continue-429] 已禁用（主开关或快捷开关关闭），跳过");
      return;
    }

    let s = sessionState.get(sessionId);
    if (!s) {
      s = { retryCount: 0, pendingTimer: null };
      sessionState.set(sessionId, s);
    }

    if (s.retryCount >= getMaxRetries()) {
      console.warn(
        `[auto-continue-429] 已达连续失败上限 ${getMaxRetries()} 次，停止自动 continue`
      );
      return;
    }

    s.retryCount++;
    const current = s.retryCount;

    let delay = initialDelayMs;
    const retryAfter = reason.error.providerRetryAfterMs;
    if (
      retryAfter && Number.isFinite(retryAfter) && retryAfter > 0 &&
      retryAfter < initialDelayMs
    ) {
      delay = retryAfter;
    }

    console.info(
      `[auto-continue-429] 会话 ${sessionId} 连续失败第 ${current}/${getMaxRetries()} 次，${Math.round(delay)}ms 后自动 continue`
    );

    s.pendingTimer = setTimeout(() => {
      s.pendingTimer = null;
      try {
        const agent = ctx.agents.get(sessionId);
        if (!agent) {
          console.warn(`[auto-continue-429] 未找到会话 ${sessionId} 的 agent`);
          return;
        }
        agent.followup(
          createUserMessage({
            content: [{ type: "text", text: continueMessage }],
            source: { kind: "plugin", plugin: "auto-continue-429" },
          })
        );
        console.info(`[auto-continue-429] 已发送 continue 到会话 ${sessionId}`);
      } catch (e) {
        console.error(`[auto-continue-429] 发送 continue 失败: ${e.message}`);
      }
    }, delay);
  });

  // ── 清理 ──────────────────────────────────────────────────────────
  ctx.effect(() => () => {
    for (const s of sessionState.values()) {
      if (s.pendingTimer) clearTimeout(s.pendingTimer);
    }
    sessionState.clear();
  });
}

// 保证 module.exports/apply/name/inject 都真实存在，
// 任何端（Node 或浏览器）的 cordis loader 都不会再报"received undefined"。
// 注意：必须既有 named exports 又有 default export，
// 因为不同的 DSH loader 路径（Cordis 原生 vs ESM import vs bundler）
// 对两种形式的接受度不同。
export { apply, inject, name };
export default { apply, inject, name };
