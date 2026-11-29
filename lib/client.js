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
      scope: { mode: "all", rules: [] },
      inScope: true,
    };
    var barEl = null;          // 对话框底部开关条
    var knobEl = null;         // 滑动开关的圆钮
    var switchTrackEl = null;  // 滑动开关的轨道
    var switchTextEl = null;   // 开/关 文字
    var pollTimer = null;
    var settingsObserver = null;
    var reattachTimer = null;
    var routesCache = null;   // /routes 结果：provider → 模型清单
    var routesAt = 0;
    var MIN_RETRIES = 1;
    var MAX_RETRIES = 100;
    var MIN_DELAY_MS = 500;
    var MAX_DELAY_MS = 18000000;
    // 设置页以秒为单位编辑间隔；底层存储/接口仍为毫秒
    var MIN_DELAY_SEC = 0.5;    // 宿主下限 500ms
    var MAX_DELAY_SEC = 18000;  // 5 小时

    // ── 工具函数 ──────────────────────────────────────────
    // 这些 key 是元素属性而不是 CSS，交给 setAttribute；其余按内联样式处理
    var ATTR_KEYS = ["type", "value", "min", "max", "step", "placeholder", "id",
      "role", "title", "name", "aria-label", "autocomplete", "spellcheck",
      "disabled", "readonly"];
    function el(tag, style, children) {
      var e = document.createElement(tag);
      if (style) {
        for (var k in style) {
          if (!Object.prototype.hasOwnProperty.call(style, k)) continue;
          if (ATTR_KEYS.indexOf(k) >= 0) e.setAttribute(k, String(style[k]));
          else e.style[k] = style[k];
        }
      }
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

    // ── 定位对话框输入区 ──────────────────────────────────
    // 0.2.x 的输入区是 contenteditable 的富文本（没有 textarea），类名也是哈希的，
    // 所以从「可见的编辑区」往上找第一个带按钮的祖先当 composer 根节点。
    function findComposerCard() {
      var ta = null;
      var bestArea = 0;
      var editables = document.querySelectorAll('textarea, [contenteditable="true"]');
      for (var i = 0; i < editables.length; i++) {
        var rect = editables[i].getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        // 右侧栏/侧边对话也有编辑区，挑面积最大的那个（主输入区一定比它们宽）
        var area = rect.width * rect.height;
        if (area > bestArea) {
          bestArea = area;
          ta = editables[i];
        }
      }
      if (!ta) return null;
      var n = ta;
      for (var d = 0; d < 10 && n && n !== document.body; d++) {
        if (n.querySelector && n.querySelector("button")) return n;
        n = n.parentElement;
      }
      return null;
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
      barEl.setAttribute("data-ac429-bar", "1");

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
      var card = findComposerCard();
      // 已经待在输入区里就不动了：请求进行中输入区会重渲染，反复 re-attach 会让
      // 开关条在工具栏和状态行之间来回跳。
      if (card && card.contains(barEl)) return true;

      // 优先挂到工具栏：模型选择按钮左边
      var modelBtn = null;
      if (card) {
        var btns = card.querySelectorAll("button");
        for (var i = 0; i < btns.length; i++) {
          var al = (btns[i].getAttribute("aria-label") || "") + btns[i].textContent;
          if (al.indexOf("\u9009\u62e9\u6a21\u578b") >= 0 || al.toLowerCase().indexOf("model") >= 0) {
            modelBtn = btns[i];
            break;
          }
        }
      }
      if (modelBtn) {
        var wrapper = modelBtn.parentElement;
        if (wrapper) wrapper = wrapper.parentElement;
        var toolbar = wrapper ? wrapper.parentElement : null;
        if (toolbar && wrapper && toolbar.contains(modelBtn)) {
          if (barEl.parentElement === toolbar) return true;
          if (barEl.parentElement) barEl.remove();
          toolbar.insertBefore(barEl, wrapper);
          return true;
        }
      }
      if (!card) return false;
      if (barEl.parentElement) barEl.remove();
      card.appendChild(barEl);
      return true;
    }

    // ── 读取 provider / 模型清单（60 秒缓存，判断当前模型用）──
    function loadRoutes() {
      if (routesCache && Date.now() - routesAt < 60000) return;
      fetch("/api/auto-continue-429/routes")
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (d && d.ok) {
            routesCache = { providers: d.providers || [], models: d.models || {} };
            routesAt = Date.now();
            updateBarUI();
          }
        })
        .catch(function () { /* 拿不到就退回宿主判断 */ });
    }

    // ── 更新开关条 UI ─────────────────────────────────────
    // 当前模型名（模型选择按钮上的文案），用于在不依赖宿主会话状态的情况下
    // 判断「这个模型在不在生效范围里」
    function currentModelLabel() {
      var cardEl = findComposerCard();
      if (!cardEl) return "";
      var btns = cardEl.querySelectorAll("button");
      for (var i = 0; i < btns.length; i++) {
        var al = (btns[i].getAttribute("aria-label") || "") + " " + btns[i].textContent;
        if (al.indexOf("\u9009\u62e9\u6a21\u578b") >= 0 || al.toLowerCase().indexOf("model") >= 0) {
          return ((btns[i].textContent || "") + " " + (btns[i].getAttribute("aria-label") || "")).trim();
        }
      }
      return "";
    }

    // 返回 true / false / null(说不准，交给宿主判断)
    function labelInScope() {
      var scope = state.scope;
      if (!scope || scope.mode !== "only") return true;
      var rules = scope.rules || [];
      if (!rules.length) return true;
      if (!routesCache) return null;
      var label = currentModelLabel().toLowerCase();
      if (!label) return null;
      var models = routesCache.models || {};
      for (var p in models) {
        if (!Object.prototype.hasOwnProperty.call(models, p)) continue;
        var list = models[p] || [];
        for (var i = 0; i < list.length; i++) {
          var m = list[i];
          var hit = (m.id && label.indexOf(String(m.id).toLowerCase()) >= 0) ||
            (m.name && label.indexOf(String(m.name).toLowerCase()) >= 0);
          if (!hit) continue;
          return rules.some(function (r) {
            return r.provider === p && (!r.model || r.model === m.id);
          });
        }
      }
      return null;
    }

    function updateBarUI() {
      if (!barEl) return;
      // 设置页停用、或当前模型不在「生效范围」里 → 整条隐藏
      var byLabel = labelInScope();
      var inScope = byLabel === null ? state.inScope !== false : byLabel;
      var visible = state.enabled === true && inScope;
      barEl.style.display = visible ? "flex" : "none";
      barEl.title = inScope
        ? "点击切换 429 自动 continue"
        : "当前模型不在生效范围，429 不会自动继续";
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
          if (data.scope) state.scope = data.scope;
          state.inScope = data.inScope !== false;
          if (state.scope && state.scope.mode === "only") loadRoutes();
          updateBarUI();
          // 若输入区重渲染导致开关条丢失，重新挂载
          if (state.enabled && barEl && barEl.parentElement === null) {
            attachBar();
          }
        })
        .catch(function () { /* 网络错误，忽略 */ });
    }

    // ── 设置页注入 ────────────────────────────────────────
    // 在 DSH 设置面板左侧导航添加独立 tab，点击后右侧显示 429 配置。
    // 设置面板用的是 CSS module 类名（0.1.x 是 VOzbGW_*，0.2.x 换成 AnXs9G_*，
    // 每次构建都可能变），所以这里不写死类名：按 [role=dialog] / nav / section
    // 定位结构，并从原生 tab 克隆 class，避免每次 DSH 升级都要改一遍。
    function setupSettingsTab() {
      var parts = null;       // { navList, content }
      var ourCell = null;     // 我们插进左侧导航的 tab
      var ourCard = null;     // 右侧的配置卡片（浮在内容区上方的 overlay）
      var activeClass = null; // 原生 tab 的选中类（按交集推导）
      var onOurTab = false;

      function findSettingsParts() {
        var dialogs = document.querySelectorAll('[role="dialog"]');
        for (var i = 0; i < dialogs.length; i++) {
          var nav = dialogs[i].querySelector("nav");
          if (!nav) continue;
          var navList = nav.querySelector("div") || nav;
          if (!navList.querySelector("button")) continue;
          var section = dialogs[i].querySelector('section[role="region"]');
          // 内容区 = 装这个 section 的、对话框的直接子节点（中间可能有几层 wrapper）
          var content = section;
          while (content && content.parentElement && content.parentElement !== dialogs[i]) {
            content = content.parentElement;
          }
          if (!content || content === dialogs[i]) content = dialogs[i].lastElementChild;
          if (!content || content === navList) continue;
          return { panel: dialogs[i], navList: navList, content: content };
        }
        return null;
      }

      // 原生 tab 的 class 里，所有项共有的部分是基础样式，只挂在当前项上的那个是选中态
      function sharedClasses(cells) {
        var shared = null;
        for (var i = 0; i < cells.length; i++) {
          var own = [];
          for (var j = 0; j < cells[i].classList.length; j++) own.push(cells[i].classList[j]);
          if (shared === null) shared = own;
          else shared = shared.filter(function (c) { return own.indexOf(c) !== -1; });
        }
        return shared || [];
      }

      function activeClassOf(cells) {
        var shared = sharedClasses(cells);
        for (var i = 0; i < cells.length; i++) {
          for (var j = 0; j < cells[i].classList.length; j++) {
            if (shared.indexOf(cells[i].classList[j]) === -1) return cells[i].classList[j];
          }
        }
        return null;
      }

      // 卡片是浮在内容区上方的 fixed overlay：不往 React 管理的内容容器里插节点，
      // 也不去改那些节点的 display —— 那样切 tab 时 React 复用/重建子节点会错位，
      // 实测会把右侧整块变成空白。
      function placeOverlay() {
        if (!ourCard || !parts) return;
        var panel = parts.panel;
        if (getComputedStyle(panel).position === "static") panel.style.position = "relative";
        var pr = panel.getBoundingClientRect();
        var nr = parts.navList.getBoundingClientRect();
        var left = Math.max(0, Math.round(nr.right - pr.left) + 8);
        var width = Math.max(240, Math.round(pr.width) - left - 12);
        // 让出顶部那一条（设置标题 + 打开配置文件 / 关闭按钮），否则盖子把 ✕ 挡住
        var top = 66;
        var height = Math.max(240, Math.round(pr.height) - top - 12);
        ourCard.style.position = "absolute";
        ourCard.style.left = left + "px";
        ourCard.style.top = top + "px";
        ourCard.style.width = width + "px";
        ourCard.style.height = height + "px";
        ourCard.style.display = "block";
      }

      function hideOverlay() {
        if (ourCard) ourCard.style.display = "none";
      }

      // 克隆一个原生 tab，换掉图标与文案，样式（含选中态类）随之继承
      function buildCell(sample, active) {
        var cell = sample.cloneNode(true);
        if (active) cell.classList.remove(active);
        cell.setAttribute("data-ac429-tab", "1");
        var svg = cell.querySelector("svg");
        if (svg) {
          while (svg.firstChild) svg.removeChild(svg.firstChild);
          var txt = document.createElementNS("http://www.w3.org/2000/svg", "text");
          txt.setAttribute("x", "2");
          txt.setAttribute("y", "12");
          txt.setAttribute("font-size", "8");
          txt.setAttribute("font-weight", "bold");
          txt.setAttribute("fill", "currentColor");
          txt.textContent = "429";
          svg.appendChild(txt);
        }
        var spans = cell.querySelectorAll("span");
        for (var i = 0; i < spans.length; i++) {
          if (spans[i].children.length === 0 && spans[i].textContent.trim()) {
            spans[i].textContent = "429 自动继续";
            break;
          }
        }
        return cell;
      }

      function tryInjectTab() {
        var found = findSettingsParts();
        if (!found) {
          hideOverlay();
          onOurTab = false;
          return;
        }
        parts = found;
        if (onOurTab) placeOverlay();

        if (ourCell && ourCell.parentElement === parts.navList && ourCard) return;
        if (ourCell && ourCell.parentElement) ourCell.parentElement.removeChild(ourCell);
        onOurTab = false;
        hideOverlay();

        var cells = parts.navList.querySelectorAll("button");
        if (!cells.length) return;
        activeClass = activeClassOf(cells);

        ourCell = buildCell(cells[0], activeClass);

        if (!ourCard) {
          ourCard = el("div", {
            position: "absolute",
            zIndex: "5",
            display: "none",
            overflow: "auto",
            boxSizing: "border-box",
            padding: "8px 12px 12px",
            background: "rgba(252, 252, 252, 0.97)",
            backdropFilter: "blur(18px)",
            borderRadius: "10px",
          });
          ourCard.id = "ac429-settings-card";
          ourCard.appendChild(createSettingsCard());
        }
        // 挂进设置面板本身而不是 body：面板自己有很高的 z-index，挂在 body 的
        // fixed 元素会被压在面板下面（点了 tab 却什么都看不到）。
        if (!parts.panel.contains(ourCard)) parts.panel.appendChild(ourCard);

        if (!parts.navList.__ac429Bound) {
          parts.navList.__ac429Bound = true;
          parts.navList.addEventListener("click", function (e) {
            var cell = e.target && e.target.closest ? e.target.closest("button") : null;
            if (!cell) return;
            var all = parts.navList.querySelectorAll("button");
            if (cell.getAttribute("data-ac429-tab") === "1") {
              onOurTab = true;
              if (activeClass) {
                for (var i = 0; i < all.length; i++) all[i].classList.remove(activeClass);
                cell.classList.add(activeClass);
              }
              placeOverlay();
            } else {
              onOurTab = false;
              if (activeClass) {
                cell.classList.add(activeClass);
                if (ourCell) ourCell.classList.remove(activeClass);
              }
              hideOverlay();
            }
          }, true);
        }

        parts.navList.appendChild(ourCell);
      }

      var pendingRun = null;
      settingsObserver = new MutationObserver(function () {
        if (pendingRun) return;
        pendingRun = setTimeout(function () {
          pendingRun = null;
          tryInjectTab();
          if (state.enabled && barEl && !document.body.contains(barEl)) {
            attachBar();
          } else if (state.enabled && barEl && barEl.parentElement) {
            if (reattachTimer) clearTimeout(reattachTimer);
            reattachTimer = setTimeout(function () { attachBar(); }, 300);
          }
        }, 150);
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
      delayHint.textContent = "两次自动 continue 的基础等待，单位秒（" + MIN_DELAY_SEC + "–" + MAX_DELAY_SEC + " 秒 ≈ 5 小时）；服务端返回 Retry-After 时优先遵循";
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
        min: String(MIN_DELAY_SEC),
        max: String(MAX_DELAY_SEC),
        step: "any",
        value: msToSecInput(state.retryDelayMs),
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
      delayUnit.textContent = "秒";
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

      // 毫秒 ↔ 秒输入值换算（展示层；提交时转回毫秒）
      function msToSecInput(ms) {
        return String(+(Number(ms) / 1000).toFixed(3));
      }
      function clampDelaySec(n) {
        n = parseFloat(n);
        if (!isFinite(n)) n = 1.5;
        if (n < MIN_DELAY_SEC) n = MIN_DELAY_SEC;
        if (n > MAX_DELAY_SEC) n = MAX_DELAY_SEC;
        return n;
      }
      function secToMs(n) {
        var ms = Math.round(n * 1000);
        if (ms < MIN_DELAY_MS) ms = MIN_DELAY_MS;
        if (ms > MAX_DELAY_MS) ms = MAX_DELAY_MS;
        return ms;
      }
      delayInput.addEventListener("change", function () {
        delayInput.value = String(clampDelaySec(delayInput.value));
      });
      delayInput.addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          delayInput.value = String(clampDelaySec(delayInput.value));
          saveRetryDelay();
        }
      });
      function saveRetryDelay() {
        var val = clampDelaySec(delayInput.value);
        delayInput.value = String(val);
        delayMsg.textContent = "保存中…";
        delayMsg.style.color = "var(--dsw-alias-label-tertiary, #757575)";
        fetch("/api/auto-continue-429/set-retry-delay", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ retryDelayMs: secToMs(val) }),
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
            delayInput.value = msToSecInput(data.retryDelayMs);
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

      // ── 生效范围（按 provider / 模型过滤）──
      var option = function (value, text) {
        var o = el("option", { value: value });
        o.textContent = text;
        return o;
      };
      var selectStyle = {
        padding: "5px 8px",
        fontSize: "13px",
        border: "1px solid var(--dsw-alias-border-l2, #ccc)",
        borderRadius: "6px",
        background: "var(--dsw-alias-bg-layer-3, #fff)",
        color: "var(--dsw-alias-label-primary, #1a1a1a)",
        maxWidth: "260px",
      };

      var scopeRow = el("div", {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        margin: "0 0 12px",
        padding: "10px 12px",
        background: "var(--dsw-alias-bg-layer-1, #f7f7f7)",
        borderRadius: "8px",
        gap: "12px",
      });
      var scopeLabel = el("div", {
        display: "flex",
        flexDirection: "column",
        gap: "2px",
      });
      var scopeTitle = el("div", {
        fontSize: "13px",
        fontWeight: "500",
        color: "var(--dsw-alias-label-primary, #1a1a1a)",
      });
      scopeTitle.textContent = "生效范围";
      var scopeHint = el("div", {
        fontSize: "11px",
        color: "var(--dsw-alias-label-tertiary, #757575)",
      });
      scopeHint.textContent = "「仅指定」时只有命中的服务商/模型才会自动 continue，其它模型的 429 不处理";
      scopeLabel.appendChild(scopeTitle);
      scopeLabel.appendChild(scopeHint);
      var scopeSelect = el("select", Object.assign({ width: "128px" }, selectStyle));
      scopeSelect.appendChild(option("all", "全部模型"));
      scopeSelect.appendChild(option("only", "仅指定"));
      scopeRow.appendChild(scopeLabel);
      scopeRow.appendChild(scopeSelect);
      card.appendChild(scopeRow);

      var scopeEditor = el("div", {
        display: "none",
        flexDirection: "column",
        gap: "8px",
        margin: "0 0 12px",
        padding: "10px 12px",
        background: "var(--dsw-alias-bg-layer-1, #f7f7f7)",
        borderRadius: "8px",
      });
      var rulesBox = el("div", { display: "flex", flexWrap: "wrap", gap: "6px" });
      var addRow = el("div", { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" });
      var provSel = el("select", Object.assign({ flex: "1 1 140px" }, selectStyle));
      var modelSel = el("select", Object.assign({ flex: "1 1 160px" }, selectStyle));
      var addBtn = el("button", {
        appearance: "none",
        border: "1px solid var(--dsw-alias-border-l2, #e0e0e0)",
        borderRadius: "6px",
        padding: "5px 10px",
        fontSize: "12px",
        cursor: "pointer",
        background: "var(--dsw-alias-bg-layer-3, #fff)",
        color: "var(--dsw-alias-label-secondary, #555)",
      });
      addBtn.textContent = "添加";
      var scopeMsg = el("div", {
        fontSize: "11px",
        minHeight: "14px",
        color: "var(--dsw-alias-label-tertiary, #757575)",
      });
      addRow.appendChild(provSel);
      addRow.appendChild(modelSel);
      addRow.appendChild(addBtn);
      scopeEditor.appendChild(rulesBox);
      scopeEditor.appendChild(addRow);
      scopeEditor.appendChild(scopeMsg);
      card.appendChild(scopeEditor);

      var routes = { providers: [], models: {} };
      var scope = state.scope && state.scope.mode
        ? { mode: state.scope.mode, rules: (state.scope.rules || []).slice() }
        : { mode: "all", rules: [] };

      function scopeSaved(text, ok) {
        scopeMsg.textContent = text;
        scopeMsg.style.color = ok ? "#4CAF50" : "#f44336";
        setTimeout(function () { scopeMsg.textContent = ""; }, 2500);
      }

      function renderRules() {
        rulesBox.innerHTML = "";
        if (!scope.rules.length) {
          var empty = el("span", {
            fontSize: "11px",
            color: "var(--dsw-alias-label-tertiary, #757575)",
          });
          empty.textContent = "还没有规则（没有规则时不限制，下面选一个服务商/模型加进来）";
          rulesBox.appendChild(empty);
          return;
        }
        scope.rules.forEach(function (rule, idx) {
          var chip = el("span", {
            display: "inline-flex",
            alignItems: "center",
            gap: "4px",
            padding: "2px 8px",
            borderRadius: "999px",
            fontSize: "11px",
            background: "var(--dsw-alias-bg-layer-3, #fff)",
            border: "1px solid var(--dsw-alias-border-l2, #e0e0e0)",
            color: "var(--dsw-alias-label-secondary, #555)",
          });
          var text = el("span");
          text.textContent = rule.provider + " / " + (rule.model || "全部模型");
          var del = el("button", {
            appearance: "none",
            border: "none",
            background: "transparent",
            cursor: "pointer",
            fontSize: "12px",
            lineHeight: "12px",
            color: "var(--dsw-alias-label-tertiary, #757575)",
            padding: "0",
          });
          del.textContent = "\u00d7";
          del.addEventListener("click", function () {
            scope.rules.splice(idx, 1);
            saveScope(true);
          });
          chip.appendChild(text);
          chip.appendChild(del);
          rulesBox.appendChild(chip);
        });
      }

      function renderMode() {
        scopeSelect.value = scope.mode === "only" ? "only" : "all";
        scopeEditor.style.display = scope.mode === "only" ? "flex" : "none";
        renderRules();
      }

      function saveScope(silent) {
        var payload = { mode: scope.mode, rules: scope.rules };
        scopeMsg.textContent = "保存中…";
        scopeMsg.style.color = "var(--dsw-alias-label-tertiary, #757575)";
        fetch("/api/auto-continue-429/set-scope", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        }).then(function (r) { return r.json(); }).then(function (data) {
          if (data && data.ok) {
            scope = { mode: data.scope.mode, rules: data.scope.rules.slice() };
            state.scope = data.scope;
            renderMode();
            if (!silent) scopeSaved("\u2713 已保存", true);
            else scopeMsg.textContent = "";
          } else {
            scopeSaved("\u2717 " + ((data && data.error) || "保存失败"), false);
          }
        }).catch(function () {
          scopeSaved("\u2717 网络错误", false);
        });
      }

      scopeSelect.addEventListener("change", function () {
        scope.mode = scopeSelect.value === "only" ? "only" : "all";
        if (scope.mode === "all") scope.rules = [];
        renderMode();
        saveScope(false);
      });

      function fillModels() {
        modelSel.innerHTML = "";
        modelSel.appendChild(option("", "（该服务商全部模型）"));
        (routes.models[provSel.value] || []).forEach(function (m) {
          modelSel.appendChild(option(m.id, m.name && m.name !== m.id ? m.name : m.id));
        });
      }
      provSel.addEventListener("change", fillModels);
      addBtn.addEventListener("click", function () {
        var provider = provSel.value;
        if (!provider) return;
        var model = modelSel.value || "";
        var exists = scope.rules.some(function (r) {
          return r.provider === provider && r.model === model;
        });
        if (exists) { scopeSaved("这条规则已经有了", false); return; }
        scope.rules.push({ provider: provider, model: model });
        scope.mode = "only";
        saveScope(true);
      });

      renderMode();
      fetch("/api/auto-continue-429/routes")
        .then(function (r) { return r.json(); })
        .then(function (data) {
          if (!data || data.ok !== true) return;
          routes = { providers: data.providers || [], models: data.models || {} };
          provSel.innerHTML = "";
          routes.providers.forEach(function (p) {
            provSel.appendChild(option(p.id, p.displayName && p.displayName !== p.id
              ? p.displayName + "（" + p.id + "）"
              : p.id));
          });
          fillModels();
        })
        .catch(function () { /* 拿不到清单时保留空列表，用户仍可用配置文件 */ });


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
    function teardown() {
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      if (settingsObserver) { settingsObserver.disconnect(); settingsObserver = null; }
      if (reattachTimer) { clearTimeout(reattachTimer); reattachTimer = null; }
      if (barEl) { barEl.remove(); barEl = null; }
      var tabs = document.querySelectorAll('[data-ac429-tab="1"]');
      for (var i = 0; i < tabs.length; i++) tabs[i].remove();
      var card = document.getElementById("ac429-settings-card");
      if (card) card.remove();
    }

    function init() {
      // 客户端热更新 / 重复挂载时，上一份实例可能没走到 dispose，开关条和 2 秒
      // 轮询就会一层层叠加（web 端热更新后能看到好几条 429 开关条）。先收尾再挂。
      if (typeof window.__ac429Teardown === "function") {
        try { window.__ac429Teardown(); } catch (e) { /* 旧实例已失效，忽略 */ }
      }
      var staleBars = document.querySelectorAll('[data-ac429-bar="1"]');
      for (var i = 0; i < staleBars.length; i++) staleBars[i].remove();

      createBar();
      pollStatus();
      pollTimer = setInterval(pollStatus, 2000);
      setupSettingsTab();
      loadRoutes();
      window.__ac429Teardown = teardown;
    }

    // ── 导出 ──────────────────────────────────────────────
    var inject = [];

    function apply(ctx) {
      var start = function () {
        init();
        if (ctx && typeof ctx.effect === "function") {
          ctx.effect(function () {
            return teardown;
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
