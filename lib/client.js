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
      retryDelayMs: 1500,
      jitterEnabled: true,
    };
    var barEl = null;          // 对话框底部开关条
    var knobEl = null;         // 滑动开关的圆钮
    var switchTrackEl = null;  // 滑动开关的轨道
    var switchTextEl = null;   // 开/关 文字
    var pollTimer = null;
    var settingsObserver = null;
    var reattachTimer = null;
    var MIN_RETRIES = 1;
    var MAX_RETRIES = 100;
    var MIN_DELAY_MS = 500;
    var MAX_DELAY_MS = 18000000;
    // 设置页以分钟为单位编辑间隔；底层存储/接口仍为毫秒
    var MIN_DELAY_MIN = 0.01;   // 0.01 分钟 = 600ms（宿主下限 500ms）
    var MAX_DELAY_MIN = 300;    // 300 分钟 = 5 小时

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
        // 跳过设置面板内的按钮
        if (allBtns[i].closest(".VOzbGW_panel")) continue;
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
          state.retryDelayMs = data.retryDelayMs;
          state.jitterEnabled = data.jitterEnabled;
          updateBarUI();
          // 若输入区重渲染导致开关条丢失，重新挂载
          if (state.enabled && barEl && barEl.parentElement === null) {
            attachBar();
          }
        })
        .catch(function () { /* 网络错误，忽略 */ });
    }

    // ── 设置页注入 ────────────────────────────────────────
    // 在 DSH 设置面板左侧导航添加独立 tab，点击后右侧显示 429 配置
    function setupSettingsTab() {
      var tabInjected = false;

      function tryInjectTab() {
        var panel = document.querySelector(".VOzbGW_panel");
        if (!panel) return;

        var navList = panel.querySelector(".VOzbGW_navList");
        var content = panel.querySelector(".VOzbGW_content");
        if (!navList || !content) return;

        // 已注入且 DOM 中仍存在时跳过（React 重建后需重新注入）
        if (tabInjected && navList.querySelector("[data-ac429-tab]")) return;
        tabInjected = true;

        // ── 创建导航 tab ──
        var navCell = document.createElement("div");
        navCell.className = "VOzbGW_navCell";
        navCell.setAttribute("data-ac429-tab", "1");

        var icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        icon.setAttribute("width", "16");
        icon.setAttribute("height", "16");
        icon.setAttribute("viewBox", "0 0 16 16");
        icon.setAttribute("class", "VOzbGW_navIcon");
        icon.setAttribute("fill", "none");
        var t = document.createElementNS("http://www.w3.org/2000/svg", "text");
        t.setAttribute("x", "3");
        t.setAttribute("y", "12");
        t.setAttribute("font-size", "8");
        t.setAttribute("font-weight", "bold");
        t.setAttribute("fill", "currentColor");
        t.textContent = "429";
        icon.appendChild(t);
        navCell.appendChild(icon);

        var label = document.createElement("span");
        label.className = "VOzbGW_navLabel";
        label.textContent = "429 自动 Continue";
        navCell.appendChild(label);

        // ── 创建配置卡片 ──
        var card = createSettingsCard();
        card.id = "ac429-settings-card";
        card.style.display = "none";

        var header = content.querySelector(".VOzbGW_header");
        content.insertBefore(card, header ? header.nextSibling : null);

        // ── 统一处理 tab 切换 ──
        navList.addEventListener("click", function (e) {
          var target = e.target.closest(".VOzbGW_navCell");
          if (!target) return;

          var allCells = navList.querySelectorAll(".VOzbGW_navCell");
          for (var i = 0; i < allCells.length; i++) {
            allCells[i].classList.remove("VOzbGW_active");
          }
          target.classList.add("VOzbGW_active");

          var isOurTab = target.getAttribute("data-ac429-tab") === "1";
          var options = content.querySelector(".VOzbGW_options");

          if (isOurTab) {
            if (options) options.style.display = "none";
            card.style.display = "block";
          } else {
            card.style.display = "none";
            if (options) options.style.display = "";
          }
        }, true);

        navList.appendChild(navCell);
        tabInjected = true;
      }

      settingsObserver = new MutationObserver(function () {
        tryInjectTab();
        if (state.enabled && barEl && !document.body.contains(barEl)) {
          attachBar();
        } else if (state.enabled && barEl && barEl.parentElement) {
          if (reattachTimer) clearTimeout(reattachTimer);
          reattachTimer = setTimeout(function () { attachBar(); }, 300);
        }
      });
      settingsObserver.observe(document.body, { childList: true, subtree: true });

      window.addEventListener("hashchange", function () {
        setTimeout(tryInjectTab, 300);
      });

      setTimeout(tryInjectTab, 1000);
    }

    function createSettingsCard() {
      var card = el("div", {
        border: "1px solid var(--dsw-alias-border-l2, #e0e0e0)",
        background: "var(--dsw-alias-bg-layer-3, #fff)",
        borderRadius: "12px",
        padding: "16px",
        margin: "12px 0",
        fontFamily: "system-ui, -apple-system, sans-serif",
      });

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
      title.textContent = "429 自动 Continue";
      header.appendChild(dot);
      header.appendChild(title);
      card.appendChild(header);

      var desc = el("p", {
        fontSize: "13px",
        color: "var(--dsw-alias-label-tertiary, #757575)",
        margin: "0 0 12px",
        lineHeight: "1.5",
      });
      desc.textContent = "遇到 429 率限或配额耗尽错误时，自动发送 continue 消息恢复对话；连续失败达到上限后停止。";
      card.appendChild(desc);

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
      masterTitle.textContent = "启用插件";
      var masterHint = el("div", {
        fontSize: "11px",
        color: "var(--dsw-alias-label-tertiary, #757575)",
      });
      masterHint.textContent = "停用后插件整体失效，对话框底部不显示开关按钮";
      masterLabel.appendChild(masterTitle);
      masterLabel.appendChild(masterHint);

      var masterSwitch = makeSwitch(state.enabled, function (on) {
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
      retriesTitle.textContent = "连续失败上限";
      var retriesHint = el("div", {
        fontSize: "11px",
        color: "var(--dsw-alias-label-tertiary, #757575)",
      });
      retriesHint.textContent = "达到此次数后停止自动 continue（" + MIN_RETRIES + "-" + MAX_RETRIES + "，任何一次成功即清零）";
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
      retriesSaveBtn.textContent = "保存";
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
        retriesMsg.textContent = "保存中…";
        retriesMsg.style.color = "var(--dsw-alias-label-tertiary, #757575)";
        fetch("/api/auto-continue-429/set-max-retries", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ maxRetries: val }),
        }).then(function (r) { return r.json(); }).then(function (data) {
          if (data && data.ok) {
            state.maxRetries = data.maxRetries;
            retriesMsg.textContent = "\u2713 已保存";
            retriesMsg.style.color = "#4CAF50";
          } else {
            retriesMsg.textContent = "\u2717 " + (data.error || "保存失败");
            retriesMsg.style.color = "#f44336";
          }
          if (data && data.maxRetries) {
            state.maxRetries = data.maxRetries;
            retriesInput.value = String(data.maxRetries);
          }
          updateBarUI();
          setTimeout(function () { retriesMsg.textContent = ""; }, 2500);
        }).catch(function () {
          retriesMsg.textContent = "\u2717 网络错误";
          retriesMsg.style.color = "#f44336";
          setTimeout(function () { retriesMsg.textContent = ""; }, 2500);
        });
      }
      retriesSaveBtn.addEventListener("click", saveMaxRetries);

      // ── 重试间隔（毫秒）──
      var delayRow = el("div", {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        margin: "0 0 12px",
        padding: "10px 12px",
        background: "var(--dsw-alias-bg-layer-1, #f7f7f7)",
        borderRadius: "8px",
        gap: "12px",
      });
      var delayLabel = el("div", {
        display: "flex",
        flexDirection: "column",
        gap: "2px",
      });
      var delayTitle = el("div", {
        fontSize: "13px",
        fontWeight: "500",
        color: "var(--dsw-alias-label-primary, #1a1a1a)",
      });
      delayTitle.textContent = "重试间隔";
      var delayHint = el("div", {
        fontSize: "11px",
        color: "var(--dsw-alias-label-tertiary, #757575)",
      });
      delayHint.textContent = "两次自动 continue 的基础等待，单位分钟（" + MIN_DELAY_MIN + "–" + MAX_DELAY_MIN + " 分钟 ≈ 0.6 秒–5 小时）；服务端返回 Retry-After 时优先遵循";
      delayLabel.appendChild(delayTitle);
      delayLabel.appendChild(delayHint);

      var delayInputWrap = el("div", {
        display: "flex",
        alignItems: "center",
        gap: "6px",
        flexShrink: "0",
      });
      var delayInput = el("input", {
        type: "number",
        min: String(MIN_DELAY_MIN),
        max: String(MAX_DELAY_MIN),
        step: "0.01",
        value: msToMinInput(state.retryDelayMs),
        width: "84px",
        padding: "5px 8px",
        fontSize: "13px",
        border: "1px solid var(--dsw-alias-border-l2, #ccc)",
        borderRadius: "6px",
        background: "var(--dsw-alias-bg-layer-3, #fff)",
        color: "var(--dsw-alias-label-primary, #1a1a1a)",
        textAlign: "center",
      });
      var delayUnit = el("span", {
        fontSize: "12px",
        color: "var(--dsw-alias-label-tertiary, #757575)",
      });
      delayUnit.textContent = "分钟";
      var delaySaveBtn = el("button", {
        appearance: "none",
        border: "1px solid var(--dsw-alias-border-l2, #e0e0e0)",
        borderRadius: "6px",
        padding: "5px 10px",
        fontSize: "12px",
        cursor: "pointer",
        background: "var(--dsw-alias-bg-layer-3, #fff)",
        color: "var(--dsw-alias-label-secondary, #555)",
      });
      delaySaveBtn.textContent = "保存";
      var delayMsg = el("div", {
        fontSize: "11px",
        minHeight: "14px",
        marginTop: "4px",
        color: "var(--dsw-alias-label-tertiary, #757575)",
      });
      delayInputWrap.appendChild(delayInput);
      delayInputWrap.appendChild(delayUnit);
      delayInputWrap.appendChild(delaySaveBtn);
      delayRow.appendChild(delayLabel);
      delayRow.appendChild(delayInputWrap);
      card.appendChild(delayRow);
      card.appendChild(delayMsg);

      // 毫秒 ↔ 分钟输入值换算（展示层；提交时转回毫秒）
      function msToMinInput(ms) {
        return String(+(ms / 60000).toFixed(5));
      }
      function clampDelayMin(n) {
        n = parseFloat(n);
        if (!isFinite(n)) n = 0.025;
        if (n < MIN_DELAY_MIN) n = MIN_DELAY_MIN;
        if (n > MAX_DELAY_MIN) n = MAX_DELAY_MIN;
        return n;
      }
      function minToMs(n) {
        var ms = Math.round(n * 60000);
        if (ms < MIN_DELAY_MS) ms = MIN_DELAY_MS;
        if (ms > MAX_DELAY_MS) ms = MAX_DELAY_MS;
        return ms;
      }
      delayInput.addEventListener("change", function () {
        delayInput.value = String(clampDelayMin(delayInput.value));
      });
      delayInput.addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          delayInput.value = String(clampDelayMin(delayInput.value));
          saveRetryDelay();
        }
      });
      function saveRetryDelay() {
        var val = clampDelayMin(delayInput.value);
        delayInput.value = String(val);
        delayMsg.textContent = "保存中…";
        delayMsg.style.color = "var(--dsw-alias-label-tertiary, #757575)";
        fetch("/api/auto-continue-429/set-retry-delay", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ retryDelayMs: minToMs(val) }),
        }).then(function (r) { return r.json(); }).then(function (data) {
          if (data && data.ok) {
            state.retryDelayMs = data.retryDelayMs;
            delayMsg.textContent = "\u2713 已保存";
            delayMsg.style.color = "#4CAF50";
          } else {
            delayMsg.textContent = "\u2717 " + (data.error || "保存失败");
            delayMsg.style.color = "#f44336";
          }
          if (data && data.retryDelayMs) {
            state.retryDelayMs = data.retryDelayMs;
            delayInput.value = msToMinInput(data.retryDelayMs);
          }
          setTimeout(function () { delayMsg.textContent = ""; }, 2500);
        }).catch(function () {
          delayMsg.textContent = "\u2717 网络错误";
          delayMsg.style.color = "#f44336";
          setTimeout(function () { delayMsg.textContent = ""; }, 2500);
        });
      }
      delaySaveBtn.addEventListener("click", saveRetryDelay);

      // ── 随机抖动开关 ──
      var jitterRow = el("div", {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        margin: "0 0 12px",
        padding: "10px 12px",
        background: "var(--dsw-alias-bg-layer-1, #f7f7f7)",
        borderRadius: "8px",
        gap: "12px",
      });
      var jitterLabel = el("div", {
        display: "flex",
        flexDirection: "column",
        gap: "2px",
      });
      var jitterTitle = el("div", {
        fontSize: "13px",
        fontWeight: "500",
        color: "var(--dsw-alias-label-primary, #1a1a1a)",
      });
      jitterTitle.textContent = "随机抖动";
      var jitterHint = el("div", {
        fontSize: "11px",
        color: "var(--dsw-alias-label-tertiary, #757575)",
      });
      jitterHint.textContent = "开启后实际等待在配置值 ±25% 内随机，避免多个会话同步重试；关闭后严格按配置间隔等待";
      jitterLabel.appendChild(jitterTitle);
      jitterLabel.appendChild(jitterHint);
      var jitterSwitch = makeSwitch(state.jitterEnabled, function (on) {
        fetch("/api/auto-continue-429/toggle-jitter", { method: "POST" })
          .then(function (r) { return r.json(); })
          .then(function (data) {
            if (data && typeof data.jitterEnabled === "boolean") {
              state.jitterEnabled = data.jitterEnabled;
              setSwitchOn(jitterSwitch, state.jitterEnabled);
            }
          })
          .catch(function () {
            setSwitchOn(jitterSwitch, !on);
          });
      });
      jitterRow.appendChild(jitterLabel);
      jitterRow.appendChild(jitterSwitch);
      card.appendChild(jitterRow);

      return card;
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
      setupSettingsTab();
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
