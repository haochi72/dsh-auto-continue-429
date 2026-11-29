/**
 * dsh-auto-continue-429 — 零依赖冒烟测试
 *
 * 运行：node test/smoke.mjs
 *
 * 用 fake cordis ctx 直接驱动宿主端 apply()，验证：
 *   1. 默认重试间隔落在 ±25% 抖动区间 [1125, 1875]ms
 *   2. providerRetryAfterMs（服务端 Retry-After）存在时被原样采用
 *   3. POST /set-retry-delay 的校验、持久化与 /state 回显
 *   4. 自动 continue 消息带 plugin source 标记（防自激）
 *   5. 抖动开关：POST /toggle-jitter 关闭后严格按配置值等待，/state 回显
 *
 * 通过把 HOME / USERPROFILE 指向临时目录隔离 ~/.dsh/auto-continue-429.json，
 * 不污染真实设置（Windows 上 os.homedir() 读的是 USERPROFILE，两个都要设）。
 */
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tmpHome = mkdtempSync(join(tmpdir(), "ac429-test-"));
process.env.HOME = tmpHome;
process.env.USERPROFILE = tmpHome;

let failures = 0;
function assert(cond, label) {
  if (cond) console.log(`  ✓ ${label}`);
  else { failures++; console.error(`  ✗ ${label}`); }
}

const captured = { timeouts: [], followups: [] };
const origSetTimeout = globalThis.setTimeout;
// 捕获调度延迟，并立即触发回调以观察 followup
globalThis.setTimeout = (fn, delay, ...rest) => {
  captured.timeouts.push(delay);
  return origSetTimeout(fn, 0, ...rest);
};
const flush = () => new Promise((r) => origSetTimeout(r, 5));

const routes = {};
const listeners = {};
const fakeCtx = {
  inject(names, cb) {
    if (!names.includes("webServer")) return;
    cb({
      effect(fn) { fn(); return () => {}; },
      webServer: { register(r) { routes[r.path] = r; return () => {}; } },
    });
  },
  on(evt, cb) { (listeners[evt] ??= []).push(cb); },
  effect(fn) { fn(); return () => {}; },
  agents: { get(id) { return { id, followup(msg) { captured.followups.push({ id, msg }); } }; } },
};

console.log("1) 默认间隔 + 抖动区间");
{
  const mod = await import("../lib/index.js");
  await mod.apply(fakeCtx, {});
  const emit = (session, event) => listeners["session/event"][0](session, event);
  emit({ id: "s1" }, { type: "turn/end", data: { reason: { kind: "error", error: { code: "RATE_LIMIT" } } } });
  const d = captured.timeouts.at(-1);
  assert(d >= 1125 && d <= 1875, `基础间隔 1500ms ±25% → 实际 ${Math.round(d)}ms`);
  await flush();
  assert(captured.followups.length === 1, "已调度并发送 continue");
  const { msg } = captured.followups[0];
  assert(msg.source?.kind === "plugin" && msg.source?.plugin === "auto-continue-429", "continue 消息带 plugin source 标记");

  console.log("2) Retry-After 优先");
  emit({ id: "s2" }, { type: "turn/end", data: { reason: { kind: "error", error: { code: "RATE_LIMIT", providerRetryAfterMs: 1234 } } } });
  assert(captured.timeouts.at(-1) === 1234, "providerRetryAfterMs=1234 被原样采用");
  emit({ id: "s2b" }, { type: "turn/end", data: { reason: { kind: "error", error: { code: "QUOTA", providerRetryAfterMs: 0 } } } });
  const dj = captured.timeouts.at(-1);
  assert(dj >= 1125 && dj <= 1875, `非法 Retry-After(0) 回退到配置间隔 → ${Math.round(dj)}ms`);

  console.log("3) set-retry-delay 端点");
  const handler = routes["/api/auto-continue-429/set-retry-delay"].handler;
  const call = async (method, body) => {
    const req = {
      method,
      async *[Symbol.asyncIterator]() { if (body !== undefined) yield Buffer.from(JSON.stringify(body)); },
    };
    const res = { code: 0, payload: "", writeHead(c) { this.code = c; }, end(p) { this.payload = String(p ?? ""); } };
    await handler(req, res);
    return { code: res.code, body: res.payload ? JSON.parse(res.payload) : null };
  };
  let r = await call("GET");
  assert(r.code === 405, "GET → 405");
  r = await call("POST", { retryDelayMs: 100 });
  assert(r.code === 400 && r.body.ok === false, "低于下限 500 → 400");
  r = await call("POST", { retryDelayMs: 18000001 });
  assert(r.code === 400, "高于上限 18000000 → 400");
  r = await call("POST", { retryDelayMs: 30000 });
  assert(r.code === 200 && r.body.retryDelayMs === 30000, "30000ms → 200 保存成功");
  const saved = JSON.parse(readFileSync(join(tmpHome, ".dsh", "auto-continue-429.json"), "utf8"));
  assert(saved.retryDelayMs === 30000, "已持久化到设置文件");

  console.log("4) /state 回显");
  const stateRes = { code: 0, payload: "", writeHead(c) { this.code = c; }, end(p) { this.payload = String(p ?? ""); } };
  await routes["/api/auto-continue-429/state"].handler({ method: "GET" }, stateRes);
  const state = JSON.parse(stateRes.payload);
  assert(state.retryDelayMs === 30000, `/state 返回 retryDelayMs=${state.retryDelayMs}`);

  console.log("5) 新间隔生效");
  emit({ id: "s1" }, { type: "turn/end", data: { reason: { kind: "error", error: { code: "RATE_LIMIT" } } } });
  const d3 = captured.timeouts.at(-1);
  assert(d3 >= 22500 && d3 <= 37500, `30000ms ±25% → 实际 ${Math.round(d3)}ms`);

  console.log("6) 抖动开关");
  const tjRes = { code: 0, payload: "", writeHead(c) { this.code = c; }, end(p) { this.payload = String(p ?? ""); } };
  await routes["/api/auto-continue-429/toggle-jitter"].handler({ method: "POST" }, tjRes);
  assert(tjRes.code === 200 && JSON.parse(tjRes.payload).jitterEnabled === false, "POST /toggle-jitter → 关闭");
  emit({ id: "s1" }, { type: "turn/end", data: { reason: { kind: "error", error: { code: "RATE_LIMIT" } } } });
  assert(captured.timeouts.at(-1) === 30000, "抖动关闭 → 严格按配置 30000ms");
  const stRes2 = { code: 0, payload: "", writeHead(c) { this.code = c; }, end(p) { this.payload = String(p ?? ""); } };
  await routes["/api/auto-continue-429/state"].handler({ method: "GET" }, stRes2);
  assert(JSON.parse(stRes2.payload).jitterEnabled === false, "/state 回显 jitterEnabled=false");

  console.log("7) 生效范围过滤");
  const routeCall = async (path, method, body) => {
    const req = {
      method,
      async *[Symbol.asyncIterator]() { if (body !== undefined) yield Buffer.from(JSON.stringify(body)); },
    };
    const res = { code: 0, payload: "", writeHead(c) { this.code = c; }, end(p) { this.payload = String(p ?? ""); } };
    await routes[path].handler(req, res);
    return { code: res.code, body: res.payload ? JSON.parse(res.payload) : null };
  };

  let sc = await routeCall("/api/auto-continue-429/set-scope", "POST", {
    mode: "only",
    rules: [{ provider: "wan", model: "wan-pro" }],
  });
  assert(sc.code === 200 && sc.body.scope.mode === "only", "设为「仅指定」并写入一条规则");

  const before = captured.timeouts.length;
  emit({ id: "s3" }, { type: "model/selection", data: { provider: "wan", model: "wan-pro" } });
  emit({ id: "s3" }, { type: "turn/end", data: { reason: { kind: "error", error: { code: "RATE_LIMIT" } } } });
  assert(captured.timeouts.length === before + 1, "命中规则 → 调度 continue");

  const before2 = captured.timeouts.length;
  emit({ id: "s4" }, { type: "model/selection", data: { provider: "wan", model: "wan-lite" } });
  emit({ id: "s4" }, { type: "turn/end", data: { reason: { kind: "error", error: { code: "RATE_LIMIT" } } } });
  assert(captured.timeouts.length === before2, "未命中规则 → 不调度");

  await routeCall("/api/auto-continue-429/set-scope", "POST", {
    mode: "only",
    rules: [{ provider: "wan", model: "" }],
  });
  const before3 = captured.timeouts.length;
  emit({ id: "s5" }, { type: "model/selection", data: { provider: "wan", model: "wan-lite" } });
  emit({ id: "s5" }, { type: "turn/end", data: { reason: { kind: "error", error: { code: "RATE_LIMIT" } } } });
  assert(captured.timeouts.length === before3 + 1, "model 为空的规则 → 该服务商全部模型命中");

  const stRes3 = { code: 0, payload: "", writeHead(c) { this.code = c; }, end(p) { this.payload = String(p ?? ""); } };
  await routes["/api/auto-continue-429/state"].handler({ method: "GET" }, stRes3);
  const scopeEcho = JSON.parse(stRes3.payload).scope;
  assert(scopeEcho && scopeEcho.mode === "only" && scopeEcho.rules.length === 1, "/state 回显 scope");

  sc = await routeCall("/api/auto-continue-429/set-scope", "POST", { mode: "all", rules: [] });
  assert(sc.body.scope.mode === "all" && sc.body.scope.rules.length === 0, "切回全部模型");

  console.log("8) 开关条跟随当前模型");
  let st4 = await routeCall("/api/auto-continue-429/state", "GET");
  assert(st4.body.selection && st4.body.selection.provider === "wan", "/state 回显最近活跃会话的路由");
  assert(st4.body.inScope === true, "全部模型 → inScope=true");

  await routeCall("/api/auto-continue-429/set-scope", "POST", {
    mode: "only",
    rules: [{ provider: "sensenova", model: "" }],
  });
  st4 = await routeCall("/api/auto-continue-429/state", "GET");
  assert(st4.body.inScope === false, "当前是 wan，不在 sensenova 规则里 → inScope=false（开关条隐藏）");

  await routeCall("/api/auto-continue-429/set-scope", "POST", { mode: "all", rules: [] });
}

globalThis.setTimeout = origSetTimeout;
rmSync(tmpHome, { recursive: true, force: true });
console.log(failures === 0 ? "\n全部通过 ✅" : `\n${failures} 项失败 ❌`);
process.exitCode = failures === 0 ? 0 : 1;
