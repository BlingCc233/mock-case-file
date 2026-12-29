"use strict";

const { existsSync } = require("node:fs");
const { readFile } = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { Worker, isMainThread, parentPort, workerData } = require("node:worker_threads");
const jpeg = require("jpeg-js");
const { PNG } = require("pngjs");
const yaml = require("js-yaml");
const { SEALS } = require("./signing-accounts.cjs");

const PDF_PT_WIDTH = 595.3;
const PDF_PT_HEIGHT = 841.9;
const DET_MAX_SIDE = 1280;
const REC_H = 48;
const REC_W = 480;

/**
 * Per-document vertical ROI bands [minYRatio, maxYRatio] (wider than every findAnchor window
 * in resolveDocumentPlacements) so DBNet detection & CRNN recognition skip irrelevant body text,
 * dense sketch grids, and embedded photo interiors.
 */
const DOC_OCR_ROI = Object.freeze({
  "询问笔录": { minYRatio: 0.68, maxYRatio: 0.99 },
  "公路赔（补）偿案件勘验检查笔录": { minYRatio: 0.54, maxYRatio: 0.90 },
  "证据材料附件": { minYRatio: 0.21, maxYRatio: 0.98 },
  "行驶证": { minYRatio: 0.21, maxYRatio: 0.98 },
  "现场照片": { minYRatio: 0.73, maxYRatio: 0.98 },
  "现场勘验示意图": { minYRatio: 0.52, maxYRatio: 0.88 },
  "案件调查报告": { minYRatio: 0.47, maxYRatio: 0.79 },
  "公路赔（补）偿通知书": { minYRatio: 0.54, maxYRatio: 0.88 },
  "公路赔（补）偿通知书（存根）": { minYRatio: 0.47, maxYRatio: 0.78 },
  "公路路产损坏赔（补）偿清单（新DT）": { minYRatio: 0.43, maxYRatio: 0.82 },
  "送达回证": { minYRatio: 0.29, maxYRatio: 0.68 },
  "公路赔（补）偿案件结案报告": { minYRatio: 0.52, maxYRatio: 0.85 },
  "赔补偿备考表": { minYRatio: 0.33, maxYRatio: 0.75 }
});

let runtimePromise = null;
let localRunChain = Promise.resolve();

function decodeImageBuffer(buffer, mimeType = "image/jpeg") {
  const isPng = mimeType === "image/png" || (buffer[0] === 0x89 && buffer[1] === 0x50);
  if (isPng) {
    const img = PNG.sync.read(buffer);
    return { width: img.width, height: img.height, data: img.data };
  }
  const img = jpeg.decode(buffer, { formatAsRGBA: true, tolerantDecoding: true, useTArray: true });
  return { width: img.width, height: img.height, data: img.data };
}

function bilinearPixel(image, x, y, ch) {
  const l = Math.max(0, Math.min(image.width - 1, Math.floor(x)));
  const t = Math.max(0, Math.min(image.height - 1, Math.floor(y)));
  const r = Math.min(image.width - 1, l + 1);
  const b = Math.min(image.height - 1, t + 1);
  const xw = x - l;
  const yw = y - t;
  const off = (px, py) => (py * image.width + px) * 4 + ch;
  const topVal = image.data[off(l, t)] * (1 - xw) + image.data[off(r, t)] * xw;
  const botVal = image.data[off(l, b)] * (1 - xw) + image.data[off(r, b)] * xw;
  return topVal * (1 - yw) + botVal * yw;
}

function buildDetTensor(ort, image, refMaxSide = Math.max(image.width, image.height)) {
  const scale = Math.min(1, DET_MAX_SIDE / Math.max(32, refMaxSide));
  const width = Math.max(32, Math.round((image.width * scale) / 32) * 32);
  const height = Math.max(32, Math.round((image.height * scale) / 32) * 32);
  const data = new Float32Array(3 * width * height);
  const means = [0.485, 0.456, 0.406];
  const stds = [0.229, 0.224, 0.225];
  const chs = [2, 1, 0];
  for (let y = 0; y < height; y += 1) {
    const sy = ((y + 0.5) * image.height) / height - 0.5;
    for (let x = 0; x < width; x += 1) {
      const sx = ((x + 0.5) * image.width) / width - 0.5;
      const idx = y * width + x;
      for (let c = 0; c < 3; c += 1) {
        data[c * width * height + idx] = (bilinearPixel(image, sx, sy, chs[c]) / 255 - means[c]) / stds[c];
      }
    }
  }
  return { tensor: new ort.Tensor("float32", data, [1, 3, height, width]), width, height };
}

function extractConnectedBoxes(prob, width, height) {
  const visited = new Uint8Array(width * height);
  const boxes = [];
  const nbrs = [-1, 1, -width, width];
  for (let start = 0; start < prob.length; start += 1) {
    if (visited[start] || prob[start] < 0.22) continue;
    const queue = [start];
    visited[start] = 1;
    let cur = 0;
    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;
    let sum = 0;
    let count = 0;
    while (cur < queue.length) {
      const i = queue[cur++];
      const x = i % width;
      const y = Math.floor(i / width);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      sum += prob[i];
      count += 1;
      for (const off of nbrs) {
        const next = i + off;
        if (next < 0 || next >= prob.length || visited[next] || prob[next] < 0.22) continue;
        if ((off === -1 && x === 0) || (off === 1 && x === width - 1)) continue;
        visited[next] = 1;
        queue.push(next);
      }
    }
    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    if (count < 8 || bw < 3 || bh < 3 || sum / count < 0.35) continue;
    const padX = Math.max(2, Math.round(bw * 0.12));
    const padY = Math.max(2, Math.round(bh * 0.22));
    boxes.push({
      x1: Math.max(0, minX - padX),
      y1: Math.max(0, minY - padY),
      x2: Math.min(width - 1, maxX + padX),
      y2: Math.min(height - 1, maxY + padY)
    });
  }
  return boxes.sort((a, b) => a.y1 - b.y1 || a.x1 - b.x1);
}

function buildRecTensor(ort, image, x1, y1, x2, y2) {
  const sw = Math.max(1, x2 - x1);
  const sh = Math.max(1, y2 - y1);
  const cw = Math.max(1, Math.min(REC_W, Math.ceil((REC_H * sw) / sh)));
  const data = new Float32Array(3 * REC_H * REC_W);
  for (let y = 0; y < REC_H; y += 1) {
    const sy = y1 + ((y + 0.5) * sh) / REC_H - 0.5;
    for (let x = 0; x < cw; x += 1) {
      const sx = x1 + ((x + 0.5) * sw) / cw - 0.5;
      const idx = y * REC_W + x;
      for (let c = 0; c < 3; c += 1) {
        data[c * REC_H * REC_W + idx] = (bilinearPixel(image, sx, sy, 2 - c) / 255 - 0.5) / 0.5;
      }
    }
  }
  return new ort.Tensor("float32", data, [1, 3, REC_H, REC_W]);
}

function decodeCtc(output, dictionary) {
  const [, steps, classes] = output.dims;
  let prev = -1;
  let text = "";
  let score = 0;
  let cnt = 0;
  for (let s = 0; s < steps; s += 1) {
    const off = s * classes;
    let best = 0;
    let p = output.data[off];
    for (let i = 1; i < classes; i += 1) {
      if (output.data[off + i] > p) {
        best = i;
        p = output.data[off + i];
      }
    }
    if (best !== 0 && best !== prev && dictionary[best - 1]) {
      text += dictionary[best - 1];
      score += p;
      cnt += 1;
    }
    prev = best;
  }
  return { text: text.trim(), score: cnt ? score / cnt : 0 };
}

async function loadOcrRuntime(rootDir) {
  // Electron 22's ESM loader cannot load onnxruntime-web's .mjs/.wasm files from inside app.asar.
  // Check process.resourcesPath, workerData.resourcesPath, and the parent dir of app.asar (__dirname/../..)
  // so both main thread and worker_threads in packaged builds always resolve app.asar.unpacked on disk.
  const resourceRoots = [
    process.resourcesPath,
    workerData && workerData.resourcesPath,
    /app\.asar([\\/]|$)/i.test(__dirname) ? path.resolve(__dirname, "..", "..") : ""
  ].filter(Boolean);

  let ort = null;
  for (const resRoot of resourceRoots) {
    const unpackedOrt = path.join(resRoot, "app.asar.unpacked", "node_modules", "onnxruntime-web");
    if (existsSync(unpackedOrt)) {
      ort = require(unpackedOrt);
      break;
    }
  }
  if (!ort) {
    ort = require("onnxruntime-web");
  }

  const candidates = [
    rootDir ? path.join(rootDir, "resources", "ppocrv6") : "",
    ...resourceRoots.map((r) => path.join(r, "resources", "ppocrv6")),
    path.join(__dirname, "..", "resources", "ppocrv6")
  ].filter(Boolean);
  let modelBase = candidates[0];
  for (const cand of candidates) {
    try {
      await readFile(path.join(cand, "PP-OCRv6_tiny_det", "model.onnx"));
      modelBase = cand;
      break;
    } catch {}
  }
  const detModel = path.join(modelBase, "PP-OCRv6_tiny_det", "model.onnx");
  const recModel = path.join(modelBase, "PP-OCRv6_tiny_rec", "model.onnx");
  const recConfig = yaml.load(await readFile(path.join(modelBase, "PP-OCRv6_tiny_rec", "inference.yml"), "utf8"));
  const dictionary = recConfig?.PostProcess?.character_dict;
  if (!Array.isArray(dictionary) || !dictionary.length) {
    throw new Error("PP-OCRv6 字符字典无效");
  }
  const [detBytes, recBytes] = await Promise.all([
    readFile(detModel),
    readFile(recModel)
  ]);
  ort.env.wasm.numThreads = 1;
  const [det, rec] = await Promise.all([
    ort.InferenceSession.create(new Uint8Array(detBytes), { executionProviders: ["wasm"] }),
    ort.InferenceSession.create(new Uint8Array(recBytes), { executionProviders: ["wasm"] })
  ]);
  return { ort, det, rec, dictionary };
}

async function getOcrRuntime(rootDir = path.resolve(__dirname, "..")) {
  if (!runtimePromise) {
    runtimePromise = loadOcrRuntime(rootDir).catch((err) => {
      runtimePromise = null;
      throw err;
    });
  }
  return runtimePromise;
}

function resolveOcrBand({ docKey = "", minYRatio, maxYRatio } = {}) {
  const preset = docKey ? DOC_OCR_ROI[docKey] : null;
  const minR = minYRatio !== undefined ? Number(minYRatio) : (preset ? preset.minYRatio : 0.22);
  const maxR = maxYRatio !== undefined ? Number(maxYRatio) : (preset ? preset.maxYRatio : 1);
  return {
    minYRatio: Math.max(0, Math.min(0.95, Number.isFinite(minR) ? minR : 0.22)),
    maxYRatio: Math.max(0.05, Math.min(1, Number.isFinite(maxR) ? maxR : 1))
  };
}

async function recognizeDocumentPageLocal(buffer, mimeType = "image/jpeg", options = {}) {
  const { minYRatio, maxYRatio } = resolveOcrBand(options);
  const rootDir = options.rootDir;
  const runTask = async () => {
    const runtime = await getOcrRuntime(rootDir);
    const image = decodeImageBuffer(buffer, mimeType);
    const prep = buildDetTensor(runtime.ort, image);
    const detOut = await runtime.det.run({ x: prep.tensor });
    const prob = detOut[runtime.det.outputNames[0]];
    const boxes = extractConnectedBoxes(prob.data, prob.dims[3], prob.dims[2]);
    const lines = [];
    const minAbsY = image.height * minYRatio;
    const maxAbsY = image.height * maxYRatio;
    for (const box of boxes.slice(0, 180)) {
      const y1 = Math.max(0, Math.floor((box.y1 * image.height) / prep.height));
      const y2 = Math.min(image.height, Math.ceil(((box.y2 + 1) * image.height) / prep.height));
      if (y1 < minAbsY || y1 > maxAbsY) continue;
      const x1 = Math.max(0, Math.floor((box.x1 * image.width) / prep.width));
      const x2 = Math.min(image.width, Math.ceil(((box.x2 + 1) * image.width) / prep.width));
      const recOut = await runtime.rec.run({ x: buildRecTensor(runtime.ort, image, x1, y1, x2, y2) });
      const decoded = decodeCtc(recOut[runtime.rec.outputNames[0]], runtime.dictionary);
      if (!decoded.text || decoded.score < 0.25) continue;
      const pt = [
        Number(((x1 * PDF_PT_WIDTH) / image.width).toFixed(2)),
        Number(((y1 * PDF_PT_HEIGHT) / image.height).toFixed(2)),
        Number(((x2 * PDF_PT_WIDTH) / image.width).toFixed(2)),
        Number(((y2 * PDF_PT_HEIGHT) / image.height).toFixed(2))
      ];
      lines.push({ text: decoded.text, score: Number(decoded.score.toFixed(3)), x1, y1, x2, y2, pt });
    }
    return { width: image.width, height: image.height, lines };
  };

  // Serialize InferenceSession.run calls within a single thread so WASM sessions never overlap.
  const next = localRunChain.then(runTask, runTask);
  localRunChain = next.catch(() => {});
  return next;
}

if (!isMainThread && parentPort) {
  parentPort.on("message", async (msg) => {
    try {
      const buf = Buffer.isBuffer(msg.buffer) ? msg.buffer : Buffer.from(msg.buffer);
      const result = await recognizeDocumentPageLocal(buf, msg.mimeType, msg.options || {});
      parentPort.postMessage({ id: msg.id, ok: true, result });
    } catch (error) {
      parentPort.postMessage({ id: msg.id, ok: false, error: String(error?.message || error) });
    }
  });
}

let workerPool = null;
let workerPoolDisabled = false;

function getOcrWorkerPool() {
  if (workerPoolDisabled || !isMainThread || process.env.QH_OCR_NO_WORKERS === "1") return null;
  if (workerPool) return workerPool;

  const cpuCount = Math.max(1, (os.cpus?.() || []).length);
  // Keep 32-bit Win7 (ia32) to 2 WASM workers max to protect 2GB address space; up to 3 on 64-bit.
  const maxWorkers = process.arch === "ia32"
    ? Math.min(2, cpuCount)
    : Math.min(3, Math.max(2, cpuCount - 1));

  const slots = [];
  const queue = [];
  let seq = 0;

  const pump = () => {
    while (queue.length > 0) {
      const idle = slots.find((s) => !s.busy && !s.dead);
      if (!idle) break;
      const job = queue.shift();
      idle.busy = true;
      idle.currentJob = job;
      try { idle.worker.ref(); } catch {}
      const copy = Uint8Array.from(job.buffer);
      idle.worker.postMessage(
        { id: job.id, buffer: copy, mimeType: job.mimeType, options: job.options },
        [copy.buffer]
      );
    }
  };

  const spawnSlot = () => {
    const worker = new Worker(__filename, {
      workerData: { resourcesPath: process.resourcesPath || "" }
    });
    try { worker.unref(); } catch {}
    const slot = { worker, busy: false, dead: false, currentJob: null };

    worker.on("message", (msg) => {
      const job = slot.currentJob;
      slot.busy = false;
      slot.currentJob = null;
      if (!queue.length) {
        try { worker.unref(); } catch {}
      }
      if (job && msg && msg.id === job.id) {
        if (msg.ok) job.resolve(msg.result);
        else job.reject(new Error(msg.error || "OCR worker 识别失败"));
      }
      pump();
    });

    const handleCrash = (err) => {
      slot.dead = true;
      slot.busy = false;
      const job = slot.currentJob;
      slot.currentJob = null;
      const idx = slots.indexOf(slot);
      if (idx >= 0) slots.splice(idx, 1);
      if (!slots.length) {
        workerPoolDisabled = true;
        workerPool = null;
        while (queue.length) {
          const pending = queue.shift();
          recognizeDocumentPageLocal(pending.buffer, pending.mimeType, pending.options).then(pending.resolve, pending.reject);
        }
      }
      if (job) {
        // Transparently retry the interrupted job on local runtime so a worker glitch never fails a case
        recognizeDocumentPageLocal(job.buffer, job.mimeType, job.options).then(job.resolve, job.reject);
      } else if (err) {
        pump();
      }
    };

    worker.on("error", handleCrash);
    worker.on("exit", (code) => {
      if (code !== 0 && !slot.dead) handleCrash(new Error(`OCR worker exited with code ${code}`));
    });

    slots.push(slot);
    return slot;
  };

  try {
    spawnSlot();
  } catch {
    workerPoolDisabled = true;
    return null;
  }

  workerPool = {
    run(buffer, mimeType, options) {
      if (slots.every((s) => s.busy) && slots.length < maxWorkers) {
        try { spawnSlot(); } catch {}
      }
      return new Promise((resolve, reject) => {
        queue.push({
          id: ++seq,
          buffer,
          mimeType,
          options: {
            docKey: options?.docKey || "",
            minYRatio: options?.minYRatio,
            maxYRatio: options?.maxYRatio,
            rootDir: options?.rootDir || path.resolve(__dirname, "..")
          },
          resolve,
          reject
        });
        pump();
      });
    }
  };
  return workerPool;
}

async function recognizeDocumentPage(buffer, mimeType = "image/jpeg", options = {}) {
  const pool = getOcrWorkerPool();
  if (pool) {
    return pool.run(buffer, mimeType, options);
  }
  return recognizeDocumentPageLocal(buffer, mimeType, options);
}

async function recognizeIdCardImage(buffer, mimeType = "image/jpeg", { rootDir } = {}) {
  const res = await recognizeDocumentPage(buffer, mimeType, { minYRatio: 0, rootDir });
  const allText = res.lines.map((l) => l.text).join("\n");
  const idMatch = allText.replace(/\s+/g, "").match(/\d{17}[\dXx]/);
  const idNumber = idMatch ? idMatch[0].toUpperCase() : "";
  let sex = "";
  let age = "";
  if (idNumber.length === 18) {
    const birthYear = Number(idNumber.slice(6, 10));
    const genderDigit = Number(idNumber.slice(16, 17));
    sex = genderDigit % 2 === 1 ? "男" : "女";
    const nowYear = new Date().getFullYear();
    if (birthYear > 1920 && birthYear <= nowYear) age = String(nowYear - birthYear);
  }
  let name = "";
  let address = "";
  const addrParts = [];
  let inAddr = false;
  for (const line of res.lines) {
    const t = line.text.replace(/\s+/g, "");
    if (!name && /姓名/.test(t)) {
      name = t.replace(/.*姓名[:：]?/, "").trim();
    }
    if (/住址|地址/.test(t)) {
      inAddr = true;
      const tail = t.replace(/.*(?:住址|地址)[:：]?/, "").trim();
      if (tail) addrParts.push(tail);
      continue;
    }
    if (inAddr) {
      if (/公民身份|号码|\d{15,18}|出生|性别|民族/.test(t)) {
        inAddr = false;
      } else if (t.length >= 2) {
        addrParts.push(t);
      }
    }
  }
  address = addrParts.join("");
  return { name, sex, age, idNumber, address, lines: res.lines };
}

function findAnchor(lines, pattern, { minY = 180, maxY = 835, preferBottom = true, exclude = null } = {}) {
  const matches = (lines || []).filter((l) => {
    if (!pattern.test(l.text)) return false;
    if (exclude && exclude.test(l.text)) return false;
    return l.pt[1] >= minY && l.pt[1] <= maxY;
  });
  if (!matches.length) return null;
  return preferBottom
    ? matches.sort((a, b) => b.pt[1] - a.pt[1])[0]
    : matches.sort((a, b) => a.pt[1] - b.pt[1])[0];
}

function clampBox([x1, y1, x2, y2]) {
  const w = Math.max(24, x2 - x1);
  const h = Math.max(16, y2 - y1);
  const cx1 = Math.max(12, Math.min(PDF_PT_WIDTH - w - 12, x1));
  const cy1 = Math.max(12, Math.min(PDF_PT_HEIGHT - h - 8, y1));
  return [
    Number(cx1.toFixed(2)),
    Number(cy1.toFixed(2)),
    Number((cx1 + w).toFixed(2)),
    Number((cy1 + h).toFixed(2))
  ];
}

/**
 * Resolve exact top-left PDF-pt bounding boxes [x1, y1, x2, y2] (595.3 x 841.9)
 * for every officer signature, brigade leader signature, and brigade administrative seal,
 * modeled 1:1 on archived Case #60 (青韵高路赔（补）〔2026〕60号).
 * Strictly leaves all party manual tablet signature fields untouched.
 */
function resolveDocumentPlacements(docKey, pageOcrList = [], context = {}) {
  const mainOfficer = context.mainOfficer || context.staff1 || "";
  const subOfficer = context.subOfficer || context.staff2 || mainOfficer;
  const recorder = context.recorder || mainOfficer;
  const leader = context.leader || "史正健";
  const officialSeal = context.officialSeal || SEALS.YJK_OFFICIAL_SEAL;
  const placements = [];

  const pages = pageOcrList.length ? pageOcrList : [{ pageNum: 1, lines: [] }];

  if (docKey === "询问笔录") {
    // Sign EVERY page of 询问笔录: 记录人 (1 signature) + 询问人 (2 signatures side-by-side)
    // CRITICAL: exclude /被/ so /询问人签名/ NEVER matches left-side "被询问人签名："!
    pages.forEach((p, idx) => {
      const pageNum = p.pageNum || idx + 1;
      const recAnchor = findAnchor(p.lines, /记录人签名/);
      const inqAnchor = findAnchor(p.lines, /询问人签名/, { exclude: /被/ });
      const recBox = recAnchor
        ? clampBox([recAnchor.pt[0] + 14, recAnchor.pt[3] - 1, recAnchor.pt[0] + 70, recAnchor.pt[3] + 24])
        : [186.5, 783.0, 242.0, 808.5];
      const inqBaseX = inqAnchor ? Math.max(295, inqAnchor.pt[0] + 12) : 312.0;
      const inqBaseY = inqAnchor ? inqAnchor.pt[3] - 1 : 782.0;
      placements.push(
        { pageNum, role: "记录人", signer: recorder, targetBoxPt: recBox, source: recAnchor ? "ocr" : "calibrated" },
        { pageNum, role: "询问人1", signer: subOfficer, targetBoxPt: clampBox([inqBaseX, inqBaseY, inqBaseX + 56, inqBaseY + 25]), source: inqAnchor ? "ocr" : "calibrated" },
        { pageNum, role: "询问人2", signer: mainOfficer, targetBoxPt: clampBox([inqBaseX + 60, inqBaseY - 1, inqBaseX + 118, inqBaseY + 24]), source: inqAnchor ? "ocr" : "calibrated" }
      );
    });
    return placements;
  }

  const p1 = pages[0]?.lines || [];

  if (docKey === "公路赔（补）偿案件勘验检查笔录") {
    const inqAnchor = findAnchor(p1, /^勘验人/);
    const recAnchor = findAnchor(p1, /^记录人/, { minY: 480 });
    const inqY = inqAnchor ? inqAnchor.pt[1] - 3 : 552.5;
    const recX = recAnchor ? recAnchor.pt[2] + 4 : 330.0;
    const recY = recAnchor ? recAnchor.pt[1] - 6 : 553.0;
    placements.push(
      { pageNum: 1, role: "勘验人1", signer: subOfficer, targetBoxPt: clampBox([100.5, inqY, 162.0, inqY + 29]), source: inqAnchor ? "ocr" : "calibrated" },
      { pageNum: 1, role: "勘验人2", signer: mainOfficer, targetBoxPt: clampBox([171.0, inqY, 237.0, inqY + 28]), source: inqAnchor ? "ocr" : "calibrated" },
      { pageNum: 1, role: "记录人", signer: recorder, targetBoxPt: clampBox([recX, recY, recX + 60, recY + 29]), source: recAnchor ? "ocr" : "calibrated" }
    );
    return placements;
  }

  if (docKey === "证据材料附件" || docKey === "行驶证") {
    // Photo box height varies dynamically with 1 or 2 stacked photos (驾驶证 + 行驶证),
    // so scan from minY=180 and place 2 officer signatures immediately to the right of "执法人员签名："!
    const anchor = findAnchor(p1, /执法人员签[名字]/, { minY: 180, maxY: 810, exclude: /当事人/ });
    const rightDateAnchor = (p1 || []).filter((l) => /日期/.test(l.text) && l.pt[0] > 260).sort((a, b) => b.pt[1] - a.pt[1])[0] || null;
    const baseX = anchor ? anchor.pt[2] + 3 : 402.0;
    const baseY = anchor ? anchor.pt[1] - 8 : (rightDateAnchor ? rightDateAnchor.pt[1] - 31 : 676.0);
    placements.push(
      { pageNum: 1, role: "执法人员1", signer: mainOfficer, targetBoxPt: clampBox([baseX, baseY + 1, baseX + 52, baseY + 25]), source: anchor ? "ocr" : "calibrated" },
      { pageNum: 1, role: "执法人员2", signer: subOfficer, targetBoxPt: clampBox([baseX + 56, baseY, baseX + 110, baseY + 26]), source: anchor ? "ocr" : "calibrated" }
    );
    return placements;
  }

  if (docKey === "现场照片") {
    const anchor = findAnchor(p1, /执法人员签字/, { minY: 640 });
    const baseY = anchor ? anchor.pt[1] - 3 : 737.5;
    placements.push(
      { pageNum: 1, role: "执法人员1", signer: subOfficer, targetBoxPt: clampBox([138.0, baseY, 194.0, baseY + 26]), source: anchor ? "ocr" : "calibrated" },
      { pageNum: 1, role: "执法人员2", signer: mainOfficer, targetBoxPt: clampBox([201.0, baseY, 262.0, baseY + 26]), source: anchor ? "ocr" : "calibrated" }
    );
    return placements;
  }

  if (docKey === "现场勘验示意图") {
    const inqAnchor = findAnchor(p1, /勘验.*人签名/, { minY: 460 });
    const recAnchor = findAnchor(p1, /记录人签名/, { minY: 480 });
    const inqX = inqAnchor ? inqAnchor.pt[2] - 2 : 425.0;
    const inqY = inqAnchor ? inqAnchor.pt[1] - 9 : 552.0;
    const recX = recAnchor ? recAnchor.pt[2] + 3 : 380.0;
    const recY = recAnchor ? recAnchor.pt[1] - 8 : 577.0;
    placements.push(
      { pageNum: 1, role: "勘验人1", signer: subOfficer, targetBoxPt: clampBox([inqX, inqY, inqX + 44, inqY + 21]), source: inqAnchor ? "ocr" : "calibrated" },
      { pageNum: 1, role: "勘验人2", signer: mainOfficer, targetBoxPt: clampBox([inqX + 48, inqY + 1, inqX + 93, inqY + 20]), source: inqAnchor ? "ocr" : "calibrated" },
      { pageNum: 1, role: "记录人", signer: recorder, targetBoxPt: clampBox([recX, recY, recX + 42, recY + 19]), source: recAnchor ? "ocr" : "calibrated" }
    );
    return placements;
  }

  if (docKey === "案件调查报告") {
    const dateAnchor = findAnchor(p1, /202\d年\d{1,2}月\d{1,2}日/, { minY: 420, maxY: 650 });
    const opinionAnchor = findAnchor(p1, /领导|意见|事实清楚/, { minY: 420, maxY: 620 });
    const dateCenterY = dateAnchor ? (dateAnchor.pt[1] + dateAnchor.pt[3]) / 2 : (opinionAnchor ? opinionAnchor.pt[1] + 24 : 535.0);
    const dateCenterX = dateAnchor ? (dateAnchor.pt[0] + dateAnchor.pt[2]) / 2 : 422.0;
    const leaderRightX = dateAnchor ? dateAnchor.pt[0] - 14 : 368.0;
    placements.push(
      {
        pageNum: 1,
        role: "审批人",
        signer: leader,
        targetBoxPt: clampBox([leaderRightX - 56, dateCenterY - 17, leaderRightX, dateCenterY + 17]),
        source: (dateAnchor || opinionAnchor) ? "ocr" : "calibrated"
      },
      {
        pageNum: 1,
        role: "大队公章",
        isOfficialSeal: true,
        signer: officialSeal.holder || leader,
        sealCode: officialSeal.code,
        sealName: officialSeal.name,
        targetBoxPt: clampBox([dateCenterX - 59.5, dateCenterY - 59.5, dateCenterX + 59.5, dateCenterY + 59.5]),
        source: (dateAnchor || opinionAnchor) ? "ocr" : "calibrated"
      }
    );
    return placements;
  }

  if (docKey === "公路赔（补）偿通知书") {
    const dateAnchor = findAnchor(p1, /202\d年\d{1,2}月\d{1,2}日/, { minY: 480 });
    const unitAnchor = findAnchor(p1, /大队|支队|高支/, { minY: 515 });
    const cx = dateAnchor ? (dateAnchor.pt[0] + dateAnchor.pt[2]) / 2 : 487.8;
    const cy = dateAnchor ? (dateAnchor.pt[1] + dateAnchor.pt[3]) / 2 : (unitAnchor ? unitAnchor.pt[3] + 18 : 566.6);
    placements.push({
      pageNum: 1,
      role: "大队公章",
      isOfficialSeal: true,
      signer: officialSeal.holder || leader,
      sealCode: officialSeal.code,
      sealName: officialSeal.name,
      targetBoxPt: clampBox([cx - 59.5, cy - 59.5, cx + 59.5, cy + 59.5]),
      source: (dateAnchor || unitAnchor) ? "ocr" : "calibrated"
    });
    return placements;
  }

  if (docKey === "公路赔（补）偿通知书（存根）") {
    const execAnchor = findAnchor(p1, /执行人/, { minY: 420 });
    const dateAnchor = findAnchor(p1, /202\d年\d{1,2}月\d{1,2}日/, { minY: 430 });
    const execX = execAnchor ? execAnchor.pt[2] + 4 : 101.0;
    const execY = execAnchor ? execAnchor.pt[1] - 7 : 476.0;
    const cx = dateAnchor ? (dateAnchor.pt[0] + dateAnchor.pt[2]) / 2 : 483.3;
    const cy = dateAnchor ? (dateAnchor.pt[1] + dateAnchor.pt[3]) / 2 : 516.4;
    placements.push(
      { pageNum: 1, role: "执行人1", signer: mainOfficer, targetBoxPt: clampBox([execX, execY + 2, execX + 44, execY + 21]), source: execAnchor ? "ocr" : "calibrated" },
      { pageNum: 1, role: "执行人2", signer: subOfficer, targetBoxPt: clampBox([execX + 49, execY - 2, execX + 99, execY + 22]), source: execAnchor ? "ocr" : "calibrated" },
      {
        pageNum: 1,
        role: "大队公章",
        isOfficialSeal: true,
        signer: officialSeal.holder || leader,
        sealCode: officialSeal.code,
        sealName: officialSeal.name,
        targetBoxPt: clampBox([cx - 59.5, cy - 59.5, cx + 59.5, cy + 59.5]),
        source: dateAnchor ? "ocr" : "calibrated"
      }
    );
    return placements;
  }

  if (docKey === "公路路产损坏赔（补）偿清单（新DT）") {
    const dateAnchor = findAnchor(p1, /202\d年\d{1,2}月\d{1,2}日/, { minY: 430 });
    const unitAnchor = findAnchor(p1, /执法人员/, { minY: 380 });
    const cx = dateAnchor ? (dateAnchor.pt[0] + dateAnchor.pt[2]) / 2 : 485.6;
    const cy = dateAnchor ? (dateAnchor.pt[1] + dateAnchor.pt[3]) / 2 : (unitAnchor ? unitAnchor.pt[3] + 82 : 517.9);
    placements.push({
      pageNum: 1,
      role: "大队公章",
      isOfficialSeal: true,
      signer: officialSeal.holder || leader,
      sealCode: officialSeal.code,
      sealName: officialSeal.name,
      targetBoxPt: clampBox([cx - 59.5, cy - 59.5, cx + 59.5, cy + 59.5]),
      source: (dateAnchor || unitAnchor) ? "ocr" : "calibrated"
    });
    return placements;
  }

  if (docKey === "送达回证") {
    const senderHeader = findAnchor(p1, /^送达人$/, { minY: 260, maxY: 420, preferBottom: false });
    const bottomDate = findAnchor(p1, /202\d年\d{1,2}月\d{1,2}日/, { minY: 420, maxY: 560 });
    const cellCenterX = senderHeader ? (senderHeader.pt[0] + senderHeader.pt[2]) / 2 : 295.5;
    const rowTopY = senderHeader ? senderHeader.pt[3] + 15 : 328.5;
    const sealCx = bottomDate ? (bottomDate.pt[0] + bottomDate.pt[2]) / 2 - 20 : 455.0;
    const sealCy = bottomDate ? (bottomDate.pt[1] + bottomDate.pt[3]) / 2 - 38 : 460.0;
    placements.push(
      { pageNum: 1, role: "送达人1", signer: mainOfficer, targetBoxPt: clampBox([cellCenterX - 26, rowTopY, cellCenterX + 26, rowTopY + 23]), source: senderHeader ? "ocr" : "calibrated" },
      { pageNum: 1, role: "送达人2", signer: subOfficer, targetBoxPt: clampBox([cellCenterX - 26, rowTopY + 32, cellCenterX + 26, rowTopY + 56]), source: senderHeader ? "ocr" : "calibrated" },
      {
        pageNum: 1,
        role: "大队公章",
        isOfficialSeal: true,
        signer: officialSeal.holder || leader,
        sealCode: officialSeal.code,
        sealName: officialSeal.name,
        targetBoxPt: clampBox([sealCx - 59.5, sealCy - 59.5, sealCx + 59.5, sealCy + 59.5]),
        source: bottomDate ? "ocr" : "calibrated"
      }
    );
    return placements;
  }

  if (docKey === "公路赔（补）偿案件结案报告") {
    const anchor = findAnchor(p1, /承办人签字/, { minY: 460 });
    const dateAnchor = findAnchor(p1, /日期/, { minY: 500 });
    const baseY = anchor ? anchor.pt[1] : (dateAnchor ? dateAnchor.pt[1] - 30 : 530.0);
    placements.push(
      { pageNum: 1, role: "承办人1", signer: subOfficer, targetBoxPt: clampBox([433.0, baseY - 35, 493.0, baseY - 6]), source: anchor ? "ocr" : "calibrated" },
      { pageNum: 1, role: "承办人2", signer: mainOfficer, targetBoxPt: clampBox([434.0, baseY - 2, 488.0, baseY + 21]), source: anchor ? "ocr" : "calibrated" }
    );
    return placements;
  }

  if (docKey === "赔补偿备考表") {
    const ljAnchor = findAnchor(p1, /立卷人/, { minY: 300 });
    const zlAnchor = findAnchor(p1, /整理人/, { minY: 360 });
    const jcAnchor = findAnchor(p1, /检查人/, { minY: 420 });
    const ljY = ljAnchor ? ljAnchor.pt[1] - 3 : 360.0;
    const zlY = zlAnchor ? zlAnchor.pt[1] - 3 : 425.0;
    const jcY = jcAnchor ? jcAnchor.pt[1] - 4 : 480.0;
    placements.push(
      { pageNum: 1, role: "立卷人", signer: subOfficer, targetBoxPt: clampBox([321.0, ljY, 386.0, ljY + 30]), source: ljAnchor ? "ocr" : "calibrated" },
      { pageNum: 1, role: "整理人", signer: mainOfficer, targetBoxPt: clampBox([321.0, zlY, 386.0, zlY + 28]), source: zlAnchor ? "ocr" : "calibrated" },
      { pageNum: 1, role: "检查人", signer: leader, targetBoxPt: clampBox([318.0, jcY, 382.0, jcY + 38]), source: jcAnchor ? "ocr" : "calibrated" }
    );
    return placements;
  }

  // 放弃陈述、申辩、听证权利承诺书-公路赔补偿 & 收费凭据表 & 卷宗封面 & 卷内目录: 0 officer/unit stamps
  return [];
}

module.exports = {
  PDF_PT_WIDTH,
  PDF_PT_HEIGHT,
  DOC_OCR_ROI,
  decodeImageBuffer,
  recognizeDocumentPage,
  recognizeDocumentPageLocal,
  recognizeIdCardImage,
  resolveDocumentPlacements
};
