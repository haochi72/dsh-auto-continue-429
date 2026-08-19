/**
 * dsh-auto-continue-429 — 客户端
 *
 * 对话框底部的「开/关」滑动开关：直接控制 429 自动 continue 的快捷开关
 * （quickOn），与设置页的主开关（enabled）不联动；
 * 在设置页停用插件（enabled=false）后，对话框底部不再显示该开关。
 *
 * 使用纯 DOM API（不依赖 React），通过 HTTP 轮询与宿主端通信。
 */

window.__ModuleLoader__.load({
  id: "dsh-auto-continue-429",
  factory: function (require) {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    // ── 状态 ──────────────────────────────────────────────
    var state = {
      enabled: true,     // 设置页主开关（停用后对话框开关隐藏）
      quickOn: true,     // 对话框底部快捷开关
      buttonHidden: false,
      retryCount: 0,
      maxRetries: 20,
    };
    var barEl = null;          // 对话框底部开关条
    var knobEl = null;         // 滑动开关的圆钮
    var switchTrackEl = null;  // 滑动开关的轨道
    var switchTextEl = null;   // 开/关 文字
    var badgeEl = null;        // 重试计数徽章
    var pollTimer = null;
    var settingsObserver = null;
    var reattachTimer = null;
    var MIN_RETRIES = 1;
    var MAX_RETRIES = 100;

    // ── 工具函数 ──────────────────────────────────────────
    function el(tag, style, children) {
      var e = document.createElement(tag);
      if (style) Object.assign(e.style, style);
      if (children) {
        if (!Array.isArray(children)) children = [children];
        children.forEach(function (c) {
          if (c == null) return;
          if (typeof c === "string") e.appendChild(document.createTextNode(c));
          else e.appendChild(c);
        });
      }
      return e;
    }

    // ── 定位对话框输入区（在 textarea 的卡片容器底部插入开关条）──
    function findComposerCard() {
      var tas = document.querySelectorAll("textarea");
      var ta = null;
      for (var i = 0; i < tas.length; i++) {
        var rect = tas[i].getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) ta = tas[i];
      }
      if (!ta) return null;
      // 向上找输入卡片/编辑器容器（CSS module 类名以 card/composer/editor 结尾）
      var n = ta;
      for (var d = 0; d < 6 && n; d++) {
        var cls = (n.className || "").toString();
        if (/card|composer|editor/i.test(cls)) return n;
        n = n.parentElement;
      }
      return ta.parentElement;
    }

    // ── 创建对话框底部开关条 ──────────────────────────────
    function createBar() {
      if (barEl) return;

      barEl = el("div", {
        display: "flex",
        alignItems: "center",
        gap: "6px",
        padding: "0 8px",
        margin: "0 2px",
        borderRadius: "6px",
        background: "transparent",
        border: "none",
        userSelect: "none",
        fontFamily: "inherit",
        cursor: "pointer",
        transition: "opacity 0.2s ease",
        flexShrink: "0",
      });
      barEl.title = "点击切换 429 自动 continue";

      // 左侧 429 徽标
      var logo = el("span", {
        fontSize: "11px",
        fontWeight: "700",
        color: "#fff",
        background: state.quickOn ? "#4CAF50" : "#9E9E9E",
        padding: "1px 7px",
        borderRadius: "999px",
        lineHeight: "16px",
      });
      logo.textContent = "429";
      barEl.appendChild(logo);

      // 滑动开关
      var switchWrap = el("div", {
        display: "flex",
        alignItems: "center",
        gap: "6px",
      });
      switchTrackEl = el("div", {
        width: "36px",
        height: "20px",
        borderRadius: "10px",
        background: state.quickOn ? "#4CAF50" : "#9E9E9E",
        position: "relative",
        flexShrink: "0",
        transition: "background 0.2s ease",
      });
      knobEl = el("div", {
        position: "absolute",
        top: "2px",
        left: state.quickOn ? "18px" : "2px",
        width: "16px",
        height: "16px",
        borderRadius: "50%",
        background: "#fff",
        boxShadow: "0 1px 3px rgba(0,0,0,0.35)",
        transition: "left 0.2s ease",
      });
      switchTrackEl.appendChild(knobEl);
      switchTextEl = el("span", {
        fontSize: "12px",
        fontWeight: "600",
        color: state.quickOn ? "#4CAF50" : "#9E9E9E",
        transition: "color 0.2s ease",
      });
      switchTextEl.textContent = state.quickOn ? "开" : "关";
      switchWrap.appendChild(switchTrackEl);
      switchWrap.appendChild(switchTextEl);
      barEl.appendChild(switchWrap);

      // 重试计数徽章
      badgeEl = el("span", {
        fontSize: "11px",
        fontWeight: "500",
        padding: "1px 7px",
        borderRadius: "999px",
        background: "rgba(0,0,0,0.55)",
        color: "#fff",
        display: state.retryCount > 0 ? "inline-block" : "none",
        lineHeight: "16px",
        whiteSpace: "nowrap",
      });
      badgeEl.textContent = state.retryCount + "/" + state.maxRetries;
      barEl.appendChild(badgeEl);

      barEl.addEventListener("click", function () {
        toggleQuick();
      });

      attachBar();
    }

    function attachBar() {
      // 优先挂载到工具栏：模型选择按钮左边、访问模式右边
      var allBtns = document.querySelectorAll("button");
      var modelBtn = null;
      for (var i = 0; i < allBtns.length; i++) {
        var al = (allBtns[i].getAttribute("aria-label") || "") +
          allBtns[i].textContent;
        if (al.indexOf("\u6a21\u578b") >= 0 || al.toLowerCase().indexOf("model") >= 0) {
          modelBtn = allBtns[i];
          break;
        }
      }
      if (modelBtn) {
        // modelBtn → DIV._7KE1Ra_root → DIV.(wrapper) → DIV.uV2eYG_modes(toolbar)
        var wrapper = modelBtn.parentElement;
        if (wrapper) wrapper = wrapper.parentElement;
        var toolbar = wrapper ? wrapper.parentElement : null;
        if (toolbar && wrapper) {
          if (barEl.parentElement === toolbar) return true;
          if (barEl.parentElement) barEl.remove();
          toolbar.insertBefore(barEl, wrapper);
          return true;
        }
      }
      // 降级：挂到输入区卡片底部
      var card = findComposerCard();
      if (!card) return false;
      if (barEl.parentElement === card) return true;
      if (barEl.parentElement) barEl.remove();
      card.appendChild(barEl);
      return true;
    }

    // ── 更新开关条 UI ─────────────────────────────────────
    function updateBarUI() {
      if (!barEl) return;
      var visible = state.enabled === true; // 设置页停用后隐藏
      barEl.style.display = visible ? "flex" : "none";
      if (!visible) return;
      if (knobEl) knobEl.style.left = state.quickOn ? "18px" : "2px";
      if (switchTrackEl) switchTrackEl.style.background = state.quickOn ? "#4CAF50" : "#9E9E9E";
      if (switchTextEl) {
        switchTextEl.textContent = state.quickOn ? "开" : "关";
        switchTextEl.style.color = state.quickOn ? "#4CAF50" : "#9E9E9E";
      }
      if (barEl.firstChild) {
        barEl.firstChild.style.background = state.quickOn ? "#4CAF50" : "#9E9E9E";
      }
      if (badgeEl) {
        badgeEl.textContent = state.retryCount + "/" + state.maxRetries;
        badgeEl.style.display = state.retryCount > 0 ? "inline-block" : "none";
        badgeEl.style.background = state.retryCount > 0 ? "#ff9800" : "rgba(0,0,0,0.55)";
      }
    }

    // ── 切换快捷开关（对话框底部，与设置页不联动）────────────
    function toggleQuick() {
      fetch("/api/auto-continue-429/toggle-quick", { method: "POST" })
        .then(function (r) { return r.json(); })
        .then(function (data) {
          if (data && typeof data.quickOn === "boolean") {
            state.quickOn = data.quickOn;
            updateBarUI();
          }
        })
        .catch(function () { /* 网络错误，忽略 */ });
    }

    // ── 轮询状态 ──────────────────────────────────────────
    function pollStatus() {
      fetch("/api/auto-continue-429/state")
        .then(function (r) { return r.json(); })
        .then(function (data) {
          state.enabled = data.enabled;
          state.quickOn = data.quickOn;
          state.buttonHidden = data.buttonHidden;
          state.retryCount = data.retryCount;
          state.maxRetries = data.maxRetries;
          updateBarUI();
          // 若输入区重渲染导致开关条丢失，重新挂载
          if (state.enabled && barEl && barEl.parentElement === null) {
            attachBar();
          }
        })
        .catch(function () { /* 网络错误，忽略 */ });
    }

    // ── 设置页注入 ────────────────────────────────────────
    // 监听 DOM 变化，当检测到设置页内容区时注入一个卡片
    function setupSettingsInjection() {
      function tryInject() {
        // 查找设置页容器（通用匹配）
        var settingsContainer =
          document.querySelector('[class*="settings"][class*="page"]') ||
          document.querySelector('[class*="settings"][class*="content"]') ||
          document.querySelector('[class*="settings"][class*="panel"]') ||
          document.querySelector('[data-page="settings"]') ||
          document.querySelector('[class*="plugin-setting"]') ||
          findSettingsContainer();

        // 如果已经注入过则跳过
        if (settingsContainer && !settingsContainer.querySelector("#ac429-settings-card")) {
          injectSettingsCard(settingsContainer);
        }
      }

      // 备用方法：查找包含 "设置" 或 "Settings" 文本的区域
      function findSettingsContainer() {
        var headings = document.querySelectorAll("h1, h2, h3, [class*='title']");
        for (var i = 0; i < headings.length; i++) {
          var text = headings[i].textContent || "";
          if (text.indexOf("\u8bbe\u7f6e") >= 0 || text.toLowerCase().indexOf("settings") >= 0) {
            // 返回父容器
            return headings[i].closest("[class*='content'], [class*='page'], [class*='panel'], main, section") || headings[i].parentElement;
          }
        }
        return null;
      }

      // 使用 MutationObserver 监听 DOM 变化
      settingsObserver = new MutationObserver(function () {
        tryInject();
        // 输入区可能被 SPA 重渲染，重新定位开关条
        if (state.enabled && barEl && !document.body.contains(barEl)) {
          attachBar();
        } else if (state.enabled && barEl && barEl.parentElement) {
          // 已挂载但挂载点可能已脱离输入区，尝试重新对位
          if (reattachTimer) clearTimeout(reattachTimer);
          reattachTimer = setTimeout(function () { attachBar(); }, 300);
        }
      });
      settingsObserver.observe(document.body, {
        childList: true,
        subtree: true,
      });

      // 也监听 URL hash 变化
      window.addEventListener("hashchange", function () {
        setTimeout(tryInject, 300);
      });

      // 初始尝试
      setTimeout(tryInject, 1000);
    }

    function injectSettingsCard(container) {
      var card = el("div", {
        border: "1px solid var(--dsw-alias-border-l2, #e0e0e0)",
        background: "var(--dsw-alias-bg-layer-3, #fff)",
        borderRadius: "12px",
        padding: "16px",
        margin: "12px 0",
        fontFamily: "system-ui, -apple-system, sans-serif",
      });
      card.id = "ac429-settings-card";

      // 标题行
      var header = el("div", {
        display: "flex",
        alignItems: "center",
        gap: "8px",
        marginBottom: "12px",
      });
      var dot = el("div", {
        width: "10px",
        height: "10px",
        borderRadius: "50%",
        background: state.enabled ? "#4CAF50" : "#9E9E9E",
        flexShrink: "0",
      });
      var title = el("span", {
        fontSize: "15px",
        fontWeight: "600",
        color: "var(--dsw-alias-label-primary, #1a1a1a)",
      });
      title.textContent = "429 \u81ea\u52a8 Continue";
      header.appendChild(dot);
      header.appendChild(title);
      card.appendChild(header);

      // 描述
      var desc = el("p", {
        fontSize: "13px",
        color: "var(--dsw-alias-label-tertiary, #757575)",
        margin: "0 0 12px",
        lineHeight: "1.5",
      });
      desc.textContent = "\u9047\u5230 429 \u7387\u9650\u6216\u914d\u989d\u8017\u5c3d\u9519\u8bef\u65f6\uff0c\u81ea\u52a8\u53d1\u9001 continue \u6d88\u606f\u6062\u590d\u5bf9\u8bdd\uff1b\u8fde\u7eed\u5931\u8d25\u8fbe\u5230\u4e0a\u9650\u540e\u505c\u6b62\u3002";
      card.appendChild(desc);

      // 主开关行（启用/停用插件；停用后对话框底部不显示开关）
      var masterRow = el("div", {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        margin: "0 0 12px",
        padding: "10px 12px",
        background: "var(--dsw-alias-bg-layer-1, #f7f7f7)",
        borderRadius: "8px",
        gap: "12px",
      });
      var masterLabel = el("div", {
        display: "flex",
        flexDirection: "column",
        gap: "2px",
      });
      var masterTitle = el("div", {
        fontSize: "13px",
        fontWeight: "500",
        color: "var(--dsw-alias-label-primary, #1a1a1a)",
      });
      masterTitle.textContent = "\u542f\u7528\u63d2\u4ef6";
      var masterHint = el("div", {
        fontSize: "11px",
        color: "var(--dsw-alias-label-tertiary, #757575)",
      });
      masterHint.textContent = "\u505c\u7528\u540e\u63d2\u4ef6\u6574\u4f53\u5931\u6548\uff0c\u5bf9\u8bdd\u6846\u5e95\u90e8\u4e0d\u663e\u793a\u5f00\u5173\u6309\u94ae";
      masterLabel.appendChild(masterTitle);
      masterLabel.appendChild(masterHint);

      var masterSwitch = makeSwitch(state.enabled, function (on) {
        // 主开关：与对话框快捷开关不联动
        fetch("/api/auto-continue-429/toggle", { method: "POST" })
          .then(function (r) { return r.json(); })
          .then(function (data) {
            if (data && typeof data.enabled === "boolean") {
              state.enabled = data.enabled;
              setSwitchOn(masterSwitch, state.enabled);
              dot.style.background = state.enabled ? "#4CAF50" : "#9E9E9E";
              updateBarUI();
            }
          })
          .catch(function () {
            setSwitchOn(masterSwitch, !on);
          });
      });
      masterRow.appendChild(masterLabel);
      masterRow.appendChild(masterSwitch);
      card.appendChild(masterRow);

      // 自定义：最大失败轮数
      var retriesRow = el("div", {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        margin: "0 0 12px",
        padding: "10px 12px",
        background: "var(--dsw-alias-bg-layer-1, #f7f7f7)",
        borderRadius: "8px",
        gap: "12px",
      });
      var retriesLabel = el("div", {
        display: "flex",
        flexDirection: "column",
        gap: "2px",
      });
      var retriesTitle = el("div", {
        fontSize: "13px",
        fontWeight: "500",
        color: "var(--dsw-alias-label-primary, #1a1a1a)",
      });
      retriesTitle.textContent = "\u8fde\u7eed\u5931\u8d25\u4e0a\u9650";
      var retriesHint = el("div", {
        fontSize: "11px",
        color: "var(--dsw-alias-label-tertiary, #757575)",
      });
      retriesHint.textContent = "\u8fbe\u5230\u6b64\u6b21\u6570\u540e\u505c\u6b62\u81ea\u52a8 continue\uff08" + MIN_RETRIES + "-" + MAX_RETRIES + "\uff0c\u4efb\u4f55\u4e00\u6b21\u6210\u529f\u5373\u6e05\u96f6\uff09";
      retriesLabel.appendChild(retriesTitle);
      retriesLabel.appendChild(retriesHint);

      var retriesInputWrap = el("div", {
        display: "flex",
        alignItems: "center",
        gap: "6px",
        flexShrink: "0",
      });
      var retriesInput = el("input", {
        type: "number",
        min: String(MIN_RETRIES),
        max: String(MAX_RETRIES),
        step: "1",
        value: String(state.maxRetries),
        width: "72px",
        padding: "5px 8px",
        fontSize: "13px",
        border: "1px solid var(--dsw-alias-border-l2, #ccc)",
        borderRadius: "6px",
        background: "var(--dsw-alias-bg-layer-3, #fff)",
        color: "var(--dsw-alias-label-primary, #1a1a1a)",
        textAlign: "center",
      });
      var retriesSaveBtn = el("button", {
        appearance: "none",
        border: "1px solid var(--dsw-alias-border-l2, #e0e0e0)",
        borderRadius: "6px",
        padding: "5px 10px",
        fontSize: "12px",
        cursor: "pointer",
        background: "var(--dsw-alias-bg-layer-3, #fff)",
        color: "var(--dsw-alias-label-secondary, #555)",
      });
      retriesSaveBtn.textContent = "\u4fdd\u5b58";
      var retriesMsg = el("div", {
        fontSize: "11px",
        minHeight: "14px",
        marginTop: "4px",
        color: "var(--dsw-alias-label-tertiary, #757575)",
      });
      retriesInputWrap.appendChild(retriesInput);
      retriesInputWrap.appendChild(retriesSaveBtn);
      retriesRow.appendChild(retriesLabel);
      retriesRow.appendChild(retriesInputWrap);
      card.appendChild(retriesRow);
      card.appendChild(retriesMsg);

      function clampRetries(n) {
        n = parseInt(n, 10);
        if (!isFinite(n)) n = 20;
        if (n < MIN_RETRIES) n = MIN_RETRIES;
        if (n > MAX_RETRIES) n = MAX_RETRIES;
        return n;
      }
      retriesInput.addEventListener("change", function () {
        retriesInput.value = String(clampRetries(retriesInput.value));
      });
      retriesInput.addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          retriesInput.value = String(clampRetries(retriesInput.value));
          saveMaxRetries();
        }
      });
      function saveMaxRetries() {
        var val = clampRetries(retriesInput.value);
        retriesInput.value = String(val);
        retriesMsg.textContent = "\u4fdd\u5b58\u4e2d\u2026";
        retriesMsg.style.color = "var(--dsw-alias-label-tertiary, #757575)";
        fetch("/api/auto-continue-429/set-max-retries", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ maxRetries: val }),
        }).then(function (r) { return r.json(); }).then(function (data) {
          if (data && data.ok) {
            state.maxRetries = data.maxRetries;
            retriesMsg.textContent = "\u2713 \u5df2\u4fdd\u5b58";
            retriesMsg.style.color = "#4CAF50";
          } else {
            retriesMsg.textContent = "\u2717 " + (data.error || "\u4fdd\u5b58\u5931\u8d25");
            retriesMsg.style.color = "#f44336";
          }
          if (data && data.maxRetries) {
            state.maxRetries = data.maxRetries;
            retriesInput.value = String(data.maxRetries);
          }
          updateBarUI();
          setTimeout(function () { retriesMsg.textContent = ""; }, 2500);
        }).catch(function () {
          retriesMsg.textContent = "\u2717 \u7f51\u7edc\u9519\u8bef";
          retriesMsg.style.color = "#f44336";
          setTimeout(function () { retriesMsg.textContent = ""; }, 2500);
        });
      }
      retriesSaveBtn.addEventListener("click", saveMaxRetries);

      container.appendChild(card);
    }

    // ── 滑动开关组件（通用）────────────────────────────────
    // 状态记录在 data-on 上，避免闭包捕获旧值导致连续点击计算错误
    function makeSwitch(on, onChange) {
      var track = el("div", {
        width: "36px",
        height: "20px",
        borderRadius: "10px",
        background: on ? "#4CAF50" : "#9E9E9E",
        position: "relative",
        flexShrink: "0",
        cursor: "pointer",
        transition: "background 0.2s ease",
      });
      track.setAttribute("data-on", on ? "1" : "0");
      var knob = el("div", {
        position: "absolute",
        top: "2px",
        left: on ? "18px" : "2px",
        width: "16px",
        height: "16px",
        borderRadius: "50%",
        background: "#fff",
        boxShadow: "0 1px 3px rgba(0,0,0,0.35)",
        transition: "left 0.2s ease",
      });
      track.appendChild(knob);
      track.addEventListener("click", function (e) {
        e.stopPropagation();
        var next = track.getAttribute("data-on") !== "1";
        setSwitchOn(track, next);
        if (onChange) onChange(next);
      });
      return track;
    }
    function setSwitchOn(track, on) {
      track.setAttribute("data-on", on ? "1" : "0");
      track.style.background = on ? "#4CAF50" : "#9E9E9E";
      var knob = track.firstChild;
      if (knob) knob.style.left = on ? "18px" : "2px";
    }

    // ── 初始化 ────────────────────────────────────────────
    function init() {
      createBar();
      pollStatus();
      pollTimer = setInterval(pollStatus, 2000);
      setupSettingsInjection();
    }

    // ── 导出 ──────────────────────────────────────────────
    var inject = [];

    function apply(ctx) {
      var start = function () {
        init();
        if (ctx && typeof ctx.effect === "function") {
          ctx.effect(function () {
            return function () {
              if (pollTimer) clearInterval(pollTimer);
              if (settingsObserver) settingsObserver.disconnect();
              if (barEl) barEl.remove();
            };
          });
        }
      };

      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", start);
      } else {
        start();
      }
    }

    exports.apply = apply;
    exports.inject = inject;
    return module.exports;
  },
});
