// ==UserScript==
// @name         青海交通执法滑块自动验证助手
// @namespace    cn.qh.yunjiaokou.slider
// @version      2.1.0
// @description  点击登录后自动识别滑块缺口并完成拖拽，验证通过后立即自动提交登录
// @match        http://110.167.233.70:8084/*
// @grant        none
// @run-at       document-start
// ==/UserScript==

(() => {
  "use strict";

  const VERIFY_URL = /captcha\/(check|verify)/i;
  const WAIT_TIMEOUT_MS = 120000;
  const MAX_ATTEMPTS = 4;
  const GAP_MIN_SCORE = 0.35;
  const SLIDER_SELECTORS = [
    ".verify-slider", ".captcha-slider", ".slider-container",
    ".slide-verify", ".slider-verify"
  ];
  const HANDLE_SELECTORS = [
    ".handler", ".handler_bg", ".slider-btn", ".slider-thumb",
    ".slider-handle", ".verify-btn", "[class*='handle']"
  ];

  const state = { sequence: 0, accepted: false, lastUrl: "" };
  let activeWait = false;
  let ignoreNextLoginClick = false;

  const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

  // ─── 监听 captcha/check 的返回结果 ────────────────────────────────
  function observeResponse(url, status, text) {
    if (!VERIFY_URL.test(String(url || ""))) return;
    state.sequence += 1;
    state.lastUrl = String(url || "");
    state.accepted = false;
    if (status < 200 || status >= 300) return;
    try {
      const result = JSON.parse(text);
      state.accepted = result?.repData?.result === true
        || (result?.success === true && result?.repData?.result !== false)
        || result?.repCode === "0000";
    } catch {}
  }

  function installObserver() {
    if (window.__qhSliderHelperInstalled) return;
    window.__qhSliderHelperInstalled = true;

    const originalOpen = XMLHttpRequest.prototype.open;
    const originalSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function patchedOpen(method, url) {
      this.__qhSliderUrl = String(url || "");
      return originalOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function patchedSend() {
      if (VERIFY_URL.test(this.__qhSliderUrl || "")) {
        this.addEventListener("load", () => {
          observeResponse(this.__qhSliderUrl, this.status, this.responseText);
        });
      }
      return originalSend.apply(this, arguments);
    };
  }

  // ─── 页面组件状态（Vue 2）───────────────────────────────────────
  function verifySlideVm() {
    const slider = document.querySelector(".verify-slider");
    return slider?.__vue__ || null;
  }

  // 登录组件收到滑块结果后会写入 loginForm.captchaVerification，
  // 这是最能保证“可以提交登录”的信号，比固定等待 180ms 更快也更稳。
  function captchaReady() {
    const vm = verifySlideVm();
    if (!vm) return false;
    let current = vm.$parent || null;
    for (let depth = 0; depth < 8 && current; depth += 1) {
      if (
        current.loginForm
        && typeof current.loginForm === "object"
        && String(current.loginForm.captchaVerification || "").trim()
      ) return true;
      if (current.$data && current.$data.captchaVerified === true) return true;
      current = current.$parent;
    }
    return false;
  }

  function captchaSignature() {
    const vm = verifySlideVm();
    if (vm && typeof vm.backToken === "string" && vm.backToken) {
      return `tok:${vm.backToken}`;
    }
    const slider = document.querySelector(".verify-slider");
    if (!slider) return "";
    const parts = [];
    for (const image of slider.querySelectorAll("img.verify-image")) {
      parts.push(`${image.src.length}:${image.src.slice(-20)}`);
    }
    return parts.join("|");
  }

  async function waitForSignatureChange(previous, timeoutMs) {
    if (!previous) return true;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const current = captchaSignature();
      if (current && current !== previous) return true;
      await sleep(35);
    }
    return false;
  }

  // ─── DOM 工具 ────────────────────────────────────────────────────
  function visible(element) {
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return false;
    const style = getComputedStyle(element);
    return style.display !== "none"
      && style.visibility !== "hidden"
      && Number(style.opacity || 1) > 0.01;
  }

  function findVisible(root, selectors) {
    if (!root) return null;
    for (const selector of selectors) {
      const list = root.querySelectorAll(selector);
      for (const element of list) {
        if (visible(element)) return element;
      }
    }
    return null;
  }

  function findSliderControl() {
    const build = (slider, handle) => ({
      slider,
      handle,
      track: slider.querySelector(".drag")
        || slider.querySelector(".verify-bar-area")
        || slider,
      panel: slider.querySelector(".verify-img-out")
        || slider.querySelector(".verify-image-panel")
        || slider
    });
    for (const selector of SLIDER_SELECTORS) {
      const sliders = document.querySelectorAll(selector);
      for (const slider of sliders) {
        if (!visible(slider)) continue;
        const handle = findVisible(slider, HANDLE_SELECTORS);
        if (handle) return build(slider, handle);
      }
    }
    const fallback = document.querySelectorAll("[class*='slider'], [class*='slide']");
    for (const slider of fallback) {
      if (!visible(slider)) continue;
      const handle = findVisible(slider, HANDLE_SELECTORS);
      if (handle) return build(slider, handle);
    }
    return null;
  }

  function loginButton() {
    const elements = document.querySelectorAll("button,[role=button],input[type=submit]");
    for (const element of elements) {
      if (!visible(element)) continue;
      if (/登\s*录/.test(element.textContent || element.value || "")) return element;
    }
    return null;
  }

  function refreshCaptcha() {
    const refresh = document.querySelector(".verify-refresh");
    if (refresh && typeof refresh.click === "function") {
      try { refresh.click(); return true; } catch {}
    }
    return false;
  }

  // ─── 缺口识别（Canvas + 归一化互相关）────────────────────────────
  function captchaImages(slider) {
    const images = [];
    const selectors = ["img.verify-image", "img[class*='verify-img']"];
    for (const selector of selectors) {
      const nodes = slider.querySelectorAll(selector);
      for (const image of nodes) {
        if (images.includes(image)) continue;
        if (image.complete === false) continue;
        if (!(image.naturalWidth > 0 && image.naturalHeight > 0)) continue;
        if (!visible(image)) continue;
        images.push(image);
      }
    }
    return images;
  }

  async function waitForImages(slider, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    do {
      if (captchaImages(slider).length >= 2) return true;
      await sleep(25);
    } while (Date.now() < deadline);
    return false;
  }

  function readImage(image) {
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(image, 0, 0, width, height);
    const data = context.getImageData(0, 0, width, height).data;
    let alphaTotal = 0;
    for (let index = 3; index < data.length; index += 4) alphaTotal += data[index];
    return {
      width,
      height,
      data,
      alpha: alphaTotal / (width * height),
      displayWidth: image.getBoundingClientRect().width
    };
  }

  function gray(data, offset) {
    return data[offset] * 0.299
      + data[offset + 1] * 0.587
      + data[offset + 2] * 0.114;
  }

  function collectSamples(piece, step) {
    const samples = [];
    for (let y = 0; y < piece.height; y += step) {
      for (let x = 0; x < piece.width; x += step) {
        const offset = (y * piece.width + x) * 4;
        if (piece.data[offset + 3] > 80) {
          samples.push({ x, y, value: gray(piece.data, offset) });
        }
      }
    }
    return samples;
  }

  function nccScore(samples, pieceMean, background, candidateX) {
    let backgroundMean = 0;
    for (const sample of samples) {
      backgroundMean += gray(
        background.data,
        ((sample.y * background.width) + candidateX + sample.x) * 4
      );
    }
    backgroundMean /= samples.length;

    let covariance = 0;
    let pieceVariance = 0;
    let backgroundVariance = 0;
    for (const sample of samples) {
      const pieceDelta = sample.value - pieceMean;
      const backgroundValue = gray(
        background.data,
        ((sample.y * background.width) + candidateX + sample.x) * 4
      );
      const backgroundDelta = backgroundValue - backgroundMean;
      covariance += pieceDelta * backgroundDelta;
      pieceVariance += pieceDelta * pieceDelta;
      backgroundVariance += backgroundDelta * backgroundDelta;
    }
    return covariance / Math.sqrt((pieceVariance * backgroundVariance) || 1);
  }

  function locateGap(slider) {
    const images = captchaImages(slider);
    if (images.length < 2) return null;

    let decoded;
    try {
      decoded = images.map(readImage);
    } catch {
      return null;
    }

    let piece = decoded[0];
    let background = decoded[1];
    if (piece.width > background.width) {
      piece = decoded[1];
      background = decoded[0];
    }
    if (piece.width === background.width && piece.alpha > background.alpha) {
      piece = decoded[1];
      background = decoded[0];
    }
    if (!(piece.width < background.width && piece.height <= background.height)) {
      return null;
    }

    const maxX = background.width - piece.width;
    // 第一遍：稀疏采样快速扫描
    let samples = collectSamples(piece, 2);
    if (samples.length < 24) return null;
    let pieceMean = samples.reduce((sum, sample) => sum + sample.value, 0) / samples.length;
    let best = { x: 0, score: -Infinity };
    for (let candidateX = 0; candidateX <= maxX; candidateX += 1) {
      const score = nccScore(samples, pieceMean, background, candidateX);
      if (score > best.score) best = { x: candidateX, score };
    }
    if (best.score < GAP_MIN_SCORE) return null;

    // 第二遍：全像素在最优位置附近细化，提高精度
    const dense = collectSamples(piece, 1);
    if (dense.length > 0) {
      const denseMean = dense.reduce((sum, sample) => sum + sample.value, 0) / dense.length;
      const from = Math.max(0, best.x - 3);
      const to = Math.min(maxX, best.x + 3);
      let refined = best;
      for (let candidateX = from; candidateX <= to; candidateX += 1) {
        const score = nccScore(dense, denseMean, background, candidateX);
        if (score > refined.score) refined = { x: candidateX, score };
      }
      best = refined;
    }
    if (best.score < GAP_MIN_SCORE) return null;

    const panelRect = (slider.querySelector(".verify-img-out")
      || slider.querySelector(".verify-image-panel")
      || slider).getBoundingClientRect();
    const displayWidth = background.displayWidth > 0
      ? background.displayWidth
      : panelRect.width;
    return {
      score: best.score,
      imageX: best.x,
      gapCss: Math.round(best.x * displayWidth / background.width)
    };
  }

  // ─── 合成鼠标事件完成拖拽 ────────────────────────────────────────
  function mouseEvent(type, x, y, buttons) {
    return new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      view: window,
      button: 0,
      buttons,
      clientX: x,
      clientY: y
    });
  }

  async function solveSliderOnce(control) {
    const signature = captchaSignature();
    const handleRect = control.handle.getBoundingClientRect();
    const startX = Math.round(handleRect.x + handleRect.width / 2);
    const startY = Math.round(handleRect.y + handleRect.height / 2);

    // 组件在 mousedown 后显示图片区域，同时记录拖动起点
    control.handle.dispatchEvent(mouseEvent("mousedown", startX, startY, 1));
    const shown = await waitForImages(control.slider, 1800);
    if (!shown) {
      window.dispatchEvent(mouseEvent("mouseup", startX, startY, 0));
      return { ok: false, signature };
    }

    let gap = null;
    const gapDeadline = Date.now() + 900;
    while (Date.now() < gapDeadline) {
      gap = locateGap(control.slider);
      if (gap) break;
      await sleep(25);
    }
    if (!gap) {
      window.dispatchEvent(mouseEvent("mouseup", startX, startY, 0));
      return { ok: false, signature };
    }

    // 组件校验的是鼠标位移；按其内部边界夹取
    const barArea = control.slider.querySelector(".verify-bar-area") || control.track;
    const barRect = barArea.getBoundingClientRect();
    const barLeft = Number.isFinite(barRect.left) ? barRect.left : barRect.x;
    const startLeft = Math.floor(startX - barLeft);
    const maxDistance = Math.max(0, Math.round(barRect.width - 25 - 2 - startLeft));
    const distance = Math.max(0, Math.min(gap.gapCss, maxDistance));

    const sequenceBefore = state.sequence;
    const steps = 10;
    for (let index = 1; index <= steps; index += 1) {
      const progress = index / steps;
      const eased = progress < 0.5
        ? 2 * progress * progress
        : 1 - Math.pow(-2 * progress + 2, 2) / 2;
      const x = index === steps
        ? Math.round(startX + distance)
        : Math.round(startX + distance * eased);
      const y = Math.round(startY + (index === steps ? 0 : Math.sin(index * 0.9) * 1.4));
      window.dispatchEvent(mouseEvent("mousemove", x, y, 1));
      await sleep(progress > 0.7 ? 5 : 3);
    }

    await sleep(8);
    window.dispatchEvent(mouseEvent(
      "mouseup",
      Math.round(startX + distance),
      startY,
      0
    ));
    return { ok: true, signature, sequenceBefore, gapCss: gap.gapCss };
  }

  // ─── 等待验证结果并提交登录 ──────────────────────────────────────
  async function waitForCaptchaReady(sequenceBefore, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (captchaReady()) return true;
      if (state.sequence > sequenceBefore && !state.accepted) return false;
      await sleep(10);
    }
    return captchaReady();
  }

  function submitLogin() {
    const button = loginButton();
    if (!button) return;
    ignoreNextLoginClick = true;
    button.click();
    setTimeout(() => { ignoreNextLoginClick = false; }, 1200);
  }

  async function waitForVerification(afterSequence) {
    activeWait = true;
    let attempts = 0;
    let lastFailureAt = 0;
    const deadline = Date.now() + WAIT_TIMEOUT_MS;

    try {
      while (Date.now() < deadline) {
        if (captchaReady()) {
          submitLogin();
          return;
        }

        const control = findSliderControl();
        if (!control) {
          await sleep(30);
          continue;
        }
        if (attempts >= MAX_ATTEMPTS) {
          // 自动次数用完，等待手动完成后再自动提交
          await sleep(70);
          continue;
        }
        if (lastFailureAt && Date.now() - lastFailureAt < 50) {
          await sleep(15);
          continue;
        }

        attempts += 1;
        console.info(`[slider-helper] 自动完成滑块 ${attempts}/${MAX_ATTEMPTS}`);
        const outcome = await solveSliderOnce(control);

        if (outcome.ok) {
          const ready = await waitForCaptchaReady(outcome.sequenceBefore, 1500);
          if (ready) {
            submitLogin();
            return;
          }
        }

        lastFailureAt = Date.now();
        if (attempts >= MAX_ATTEMPTS) continue;

        // 失败后组件会自动换图；等新图就绪再重试，避免用旧图算缺口
        const changed = await waitForSignatureChange(outcome.signature, 1400);
        if (!changed) {
          refreshCaptcha();
          await sleep(120);
        }
        await sleep(20);
      }
    } finally {
      activeWait = false;
    }
  }

  // ─── 启动 ────────────────────────────────────────────────────────
  installObserver();

  document.addEventListener("click", (event) => {
    const button = event.target?.closest?.("button,[role=button],input[type=submit]");
    if (!button || !/登\s*录/.test(button.textContent || button.value || "")) return;
    if (ignoreNextLoginClick || activeWait) return;
    if (captchaReady()) return; // 已通过验证，交给页面自己的点击处理
    const sequence = state.sequence;
    setTimeout(() => {
      if (!activeWait && !captchaReady()) void waitForVerification(sequence);
    }, 0);
  }, true);
})();
