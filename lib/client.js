/**
 * dsh-auto-continue-429 — 客户端
 *
 * 右侧悬浮按钮：点击开启/关闭 429 自动 continue，
 * 可隐藏，可在设置页重新打开。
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
      enabled: true,
      buttonHidden: false,
      retryCount: 0,
      maxRetries: 20,
    };
    var buttonEl = null;
    var badgeEl = null;
    var pollTimer = null;
    var settingsObserver = null;
    var restoreBtnEl = null;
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

    // ── 创建悬浮按钮 ──────────────────────────────────────
    function createButton() {
      if (buttonEl) return;

      // 外层容器
      buttonEl = el("div", {
        position: "fixed",
        right: "20px",
        top: "50%",
        transform: "translateY(-50%)",
        zIndex: "99999",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: "6px",
        userSelect: "none",
        fontFamily: "system-ui, -apple-system, sans-serif",
      });

      // 主按钮（圆形）
      var circle = el("div", {
        width: "52px",
        height: "52px",
        borderRadius: "50%",
        background: state.enabled ? "#4CAF50" : "#9E9E9E",
        color: "#fff",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        fontSize: "14px",
        fontWeight: "700",
        cursor: "pointer",
        boxShadow: "0 2px 12px rgba(0,0,0,0.25)",
        transition: "all 0.2s ease",
        position: "relative",
      });
      circle.textContent = "429";

      // 隐藏按钮（右上角小×）
      var closeBtn = el("div", {
        position: "absolute",
        top: "-6px",
        right: "-6px",
        width: "20px",
        height: "20px",
        borderRadius: "50%",
        background: "#f44336",
        color: "#fff",
        fontSize: "12px",
        lineHeight: "20px",
        textAlign: "center",
        cursor: "pointer",
        border: "2px solid #fff",
        boxShadow: "0 1px 4px rgba(0,0,0,0.3)",
      });
      closeBtn.textContent = "\u00d7";
      closeBtn.title = "\u9690\u85cf\u60ac\u6d6e\u6309\u94ae";
      closeBtn.addEventListener("click", function (e) {
        e.stopPropagation();
        hideButton();
      });
      circle.appendChild(closeBtn);

      // hover 效果
      circle.addEventListener("mouseenter", function () {
        circle.style.transform = "scale(1.08)";
      });
      circle.addEventListener("mouseleave", function () {
        circle.style.transform = "scale(1)";
      });

      // 点击切换开关
      circle.addEventListener("click", function () {
        toggleEnabled();
      });

      // tooltip
      circle.title = state.enabled
        ? "\u5df2\u5f00\u542f 429 \u81ea\u52a8 Continue\uff08\u70b9\u51fb\u5173\u95ed\uff09"
        : "\u5df2\u5173\u95ed 429 \u81ea\u52a8 Continue\uff08\u70b9\u51fb\u5f00\u542f\uff09";

      buttonEl.appendChild(circle);

      // 重试计数徽章
      badgeEl = el("div", {
        background: "rgba(0,0,0,0.6)",
        color: "#fff",
        fontSize: "11px",
        fontWeight: "500",
        padding: "2px 8px",
        borderRadius: "10px",
        whiteSpace: "nowrap",
      });
      badgeEl.textContent = state.retryCount + "/" + state.maxRetries;
      buttonEl.appendChild(badgeEl);

      document.body.appendChild(buttonEl);
      updateButtonUI();
    }

    // ── 更新按钮 UI ───────────────────────────────────────
    function updateButtonUI() {
      if (!buttonEl) return;
      var circle = buttonEl.firstChild;
      if (!circle) return;
      circle.style.background = state.enabled ? "#4CAF50" : "#9E9E9E";
      circle.title = state.enabled
        ? "\u5df2\u5f00\u542f 429 \u81ea\u52a8 Continue\uff08\u70b9\u51fb\u5173\u95ed\uff09"
        : "\u5df2\u5173\u95ed 429 \u81ea\u52a8 Continue\uff08\u70b9\u51fb\u5f00\u542f\uff09";
      if (badgeEl) {
        badgeEl.textContent = state.retryCount + "/" + state.maxRetries;
        badgeEl.style.background =
          state.retryCount > 0 ? "#ff9800" : "rgba(0,0,0,0.6)";
      }
      // 显示/隐藏按钮
      buttonEl.style.display = state.buttonHidden ? "none" : "flex";
      // 恢复按钮
      if (state.buttonHidden) showRestoreBtn();
      else hideRestoreBtn();
    }

    // ── 隐藏按钮 ──────────────────────────────────────────
    function hideButton() {
      fetch("/api/auto-continue-429/hide-button", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ hidden: true }),
      }).then(function () {
        state.buttonHidden = true;
        updateButtonUI();
      });
    }

    // ── 切换开关 ──────────────────────────────────────────
    function toggleEnabled() {
      fetch("/api/auto-continue-429/toggle", { method: "POST" })
        .then(function (r) { return r.json(); })
        .then(function (data) {
          state.enabled = data.enabled;
          updateButtonUI();
        });
    }

    // ── 恢复按钮（隐藏后显示的小图标）─────────────────────
    function showRestoreBtn() {
      if (restoreBtnEl) return;
      restoreBtnEl = el("div", {
        position: "fixed",
        right: "20px",
        top: "50%",
        transform: "translateY(-50%)",
        width: "36px",
        height: "36px",
        borderRadius: "50%",
        background: "#2196F3",
        color: "#fff",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        fontSize: "18px",
        cursor: "pointer",
        boxShadow: "0 2px 8px rgba(0,0,0,0.2)",
        zIndex: "99999",
        transition: "all 0.2s ease",
        userSelect: "none",
      });
      restoreBtnEl.textContent = "+";
      restoreBtnEl.title = "\u663e\u793a 429 \u60ac\u6d6e\u6309\u94ae";
      restoreBtnEl.addEventListener("click", function () {
        fetch("/api/auto-continue-429/hide-button", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ hidden: false }),
        }).then(function () {
          state.buttonHidden = false;
          updateButtonUI();
        });
      });
      restoreBtnEl.addEventListener("mouseenter", function () {
        restoreBtnEl.style.transform = "translateY(-50%) scale(1.1)";
      });
      restoreBtnEl.addEventListener("mouseleave", function () {
        restoreBtnEl.style.transform = "translateY(-50%) scale(1)";
      });
      document.body.appendChild(restoreBtnEl);
    }

    function hideRestoreBtn() {
      if (restoreBtnEl) {
        restoreBtnEl.remove();
        restoreBtnEl = null;
      }
    }

    // ── 轮询状态 ──────────────────────────────────────────
    function pollStatus() {
      fetch("/api/auto-continue-429/state")
        .then(function (r) { return r.json(); })
        .then(function (data) {
          state.enabled = data.enabled;
          state.buttonHidden = data.buttonHidden;
          state.retryCount = data.retryCount;
          state.maxRetries = data.maxRetries;
          updateButtonUI();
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
      desc.textContent = "\u9047\u5230 429 \u7387\u9650\u9519\u8bef\u65f6\uff0c\u81ea\u52a8\u53d1\u9001 continue \u6d88\u606f\u6062\u590d\u5bf9\u8bdd\uff0c\u8fde\u7eed\u5931\u8d25\u8fbe\u5230\u4e0a\u9650\u540e\u505c\u6b62\u3002";
      card.appendChild(desc);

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
        retriesMsg.textContent = "\u4fdd\u5b58\u4e2d…";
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
          updateButtonUI();
          setTimeout(function () { retriesMsg.textContent = ""; }, 2500);
        }).catch(function () {
          retriesMsg.textContent = "\u2717 \u7f51\u7edc\u9519\u8bef";
          retriesMsg.style.color = "#f44336";
          setTimeout(function () { retriesMsg.textContent = ""; }, 2500);
        });
      }
      retriesSaveBtn.addEventListener("click", saveMaxRetries);

      // 按钮组
      var btnRow = el("div", {
        display: "flex",
        gap: "8px",
        flexWrap: "wrap",
      });

      // 启用/禁用按钮
      var toggleBtn = el("button", {
        appearance: "none",
        border: "1px solid var(--dsw-alias-border-l2, #e0e0e0)",
        borderRadius: "8px",
        padding: "6px 14px",
        fontSize: "13px",
        cursor: "pointer",
        background: state.enabled ? "#4CAF50" : "transparent",
        color: state.enabled ? "#fff" : "var(--dsw-alias-label-secondary, #757575)",
      });
      toggleBtn.textContent = state.enabled ? "\u5df2\u5f00\u542f" : "\u5df2\u5173\u95ed";
      toggleBtn.addEventListener("click", function () {
        toggleEnabled();
        setTimeout(function () {
          toggleBtn.textContent = state.enabled ? "\u5df2\u5f00\u542f" : "\u5df2\u5173\u95ed";
          toggleBtn.style.background = state.enabled ? "#4CAF50" : "transparent";
          toggleBtn.style.color = state.enabled ? "#fff" : "var(--dsw-alias-label-secondary, #757575)";
          dot.style.background = state.enabled ? "#4CAF50" : "#9E9E9E";
        }, 200);
      });
      btnRow.appendChild(toggleBtn);

      // 显示悬浮按钮按钮
      var showBtn = el("button", {
        appearance: "none",
        border: "1px solid var(--dsw-alias-border-l2, #e0e0e0)",
        borderRadius: "8px",
        padding: "6px 14px",
        fontSize: "13px",
        cursor: "pointer",
        background: "transparent",
        color: "var(--dsw-alias-label-secondary, #757575)",
      });
      showBtn.textContent = state.buttonHidden ? "\u663e\u793a\u60ac\u6d6e\u6309\u94ae" : "\u9690\u85cf\u60ac\u6d6e\u6309\u94ae";
      showBtn.addEventListener("click", function () {
        var newHidden = !state.buttonHidden;
        fetch("/api/auto-continue-429/hide-button", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ hidden: newHidden }),
        }).then(function () {
          state.buttonHidden = newHidden;
          showBtn.textContent = newHidden ? "\u663e\u793a\u60ac\u6d6e\u6309\u94ae" : "\u9690\u85cf\u60ac\u6d6e\u6309\u94ae";
          updateButtonUI();
        });
      });
      btnRow.appendChild(showBtn);

      card.appendChild(btnRow);
      container.appendChild(card);
    }

    // ── 初始化 ────────────────────────────────────────────
    function init() {
      createButton();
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
              if (buttonEl) buttonEl.remove();
              if (restoreBtnEl) restoreBtnEl.remove();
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
