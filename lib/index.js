/**
 * dsh-auto-continue-429 — 宿主端
 *
 * 当 dsh-llm-retry 在 step 级别的重试耗尽后（默认 2 次），
 * turn 以 RATE_LIMIT 错误结束。本插件监听 session/event 的
 * turn/end 事件，在退避后自动发送 continue 消息恢复对话，
 * 每轮最多重试 20 次（可配置）。
 */

import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import z from "schemastery";

const name = "auto-continue-429";
const inject = ["agents"];

// ── 配置 Schema ──────────────────────────────────────────────
const Config = z.object({
  maxRetries: z.number().step(1).min(1).max(100).default(20)
    .description("每个对话中 429 自动 continue 的最大次数"),
  initialDelayMs: z.number().min(100).default(2000)
    .description("首次退避延迟（毫秒）"),
  maxDelayMs: z.number().min(1000).default(60000)
    .description("最大退避延迟（毫秒）"),
  jitterRatio: z.number().min(0).max(0.5).default(0.15)
    .description("抖动比例（0=无抖动，0.5=±50%）"),
  continueMessage: z.string().default("continue")
    .description("发送给 agent 的 continue 消息内容"),
});

// ── 持久化设置 ───────────────────────────────────────────────
const settingsFile = join(homedir(), ".dsh", "auto-continue-429.json");
const DEFAULT_MAX_RETRIES = 20;
const MIN_MAX_RETRIES = 1;
const MAX_MAX_RETRIES = 100;
let settings = { enabled: true, buttonHidden: false, maxRetries: DEFAULT_MAX_RETRIES };

function loadSettings() {
  try {
    if (existsSync(settingsFile)) {
      const data = JSON.parse(readFileSync(settingsFile, "utf8"));
      settings = { ...settings, ...data };
      // 校验 maxRetries 范围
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
}

function saveSettings() {
  try {
    const dir = join(homedir(), ".dsh");
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
  } catch {
    // 写入失败，忽略
  }
}

loadSettings();

// ── 退避算法 ─────────────────────────────────────────────────
function calculateBackoff(retryCount, initialDelayMs, maxDelayMs, jitterRatio) {
  const exponent = Math.min(retryCount - 1, 10);
  const exponential = Math.min(initialDelayMs * 2 ** exponent, maxDelayMs);
  const jitter = 1 - jitterRatio + 2 * jitterRatio * Math.random();
  return Math.min(exponential * jitter, maxDelayMs);
}

// ── apply ────────────────────────────────────────────────────
function apply(ctx, config = {}) {
  const initialDelayMs = config.initialDelayMs ?? 2000;
  const maxDelayMs = config.maxDelayMs ?? 60000;
  const jitterRatio = config.jitterRatio ?? 0.15;
  const continueMessage = config.continueMessage ?? "continue";

  // 兼容 schema 级别的 maxRetries 初始值（若配置了且合法）
  const schemaMax = Number(config.maxRetries);
  if (
    Number.isFinite(schemaMax) &&
    schemaMax >= MIN_MAX_RETRIES &&
    schemaMax <= MAX_MAX_RETRIES &&
    settings.maxRetries === DEFAULT_MAX_RETRIES
  ) {
    settings.maxRetries = Math.floor(schemaMax);
    saveSettings();
  }
  // 实时读取当前 maxRetries 的函数（因为客户端可能动态改 settings）
  function getMaxRetries() {
    return settings.maxRetries;
  }

  // 每个会话的运行时状态
  // Map<sessionId, { retryCount: number, pendingTimer: NodeJS.Timeout | null }>
  const sessionState = new Map();

  // ── HTTP 路由（供客户端读取/切换状态）──────────────────────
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
            saveSettings();
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ enabled: settings.enabled, maxRetries: getMaxRetries() }));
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
              saveSettings();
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
              saveSettings();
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

  // ── 会话事件监听 ──────────────────────────────────────────
  ctx.on("session/event", (session, event) => {
    const sessionId = session.id;

    // turn 正常结束（不是 error、不是 aborted）→ 说明成功了，连续失败计数清零
    if (event.type === "turn/end") {
      const reason = event.data?.reason;
      if (reason && reason.kind !== "error" && reason.kind !== "aborted") {
        const s = sessionState.get(sessionId);
        if (s) s.retryCount = 0;
        return;
      }
    }

    // 只处理 turn/end 且错误码为 RATE_LIMIT
    if (event.type !== "turn/end") return;
    const reason = event.data?.reason;
    if (!reason || reason.kind !== "error") return;
    if (!reason.error || reason.error.code !== "RATE_LIMIT") return;

    // 检查是否已启用
    if (!settings.enabled) {
      console.info("[auto-continue-429] 已禁用，跳过");
      return;
    }

    let s = sessionState.get(sessionId);
    if (!s) {
      s = { retryCount: 0, pendingTimer: null };
      sessionState.set(sessionId, s);
    }

    // 检查连续失败最大次数
    if (s.retryCount >= getMaxRetries()) {
      console.warn(
        `[auto-continue-429] 已达连续失败上限 ${getMaxRetries()} 次，停止自动 continue`
      );
      return;
    }

    // 连续失败计数 +1
    s.retryCount++;
    const current = s.retryCount;

    // 固定 2 秒延迟（不再指数退避），如果 API 返回了 Retry-After 且更短则优先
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

    // 调度自动 continue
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

  // ── 清理 ──────────────────────────────────────────────────
  ctx.effect(() => () => {
    for (const s of sessionState.values()) {
      if (s.pendingTimer) clearTimeout(s.pendingTimer);
    }
    sessionState.clear();
  });
}

export { Config, apply, inject, name };
