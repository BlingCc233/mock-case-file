export function formatDateObj(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function nowFormatted(offsetMinutes = 0) {
  return formatDateObj(new Date(Date.now() + offsetMinutes * 60_000));
}

export function parseDateTime(dtStr, { requireTime = false } = {}) {
  const m = String(dtStr || "").trim().match(
    /^(\d{4})\s*[-年/.]\s*(\d{1,2})\s*[-月/.]\s*(\d{1,2})(?:日)?(?:[\sT]+(\d{1,2})\s*[:时点]\s*(\d{1,2})(?:分)?)?\s*$/
  );
  if (!m) return null;
  if (requireTime && m[4] === undefined) return null;
  const Y = Number(m[1]);
  const M = Number(m[2]);
  const D = Number(m[3]);
  const H = m[4] !== undefined ? Number(m[4]) : 9;
  const I = m[5] !== undefined ? Number(m[5]) : 0;
  if (M < 1 || M > 12 || D < 1 || D > 31 || H < 0 || H > 23 || I < 0 || I > 59) return null;
  const dt = new Date(Y, M - 1, D, H, I, 0, 0);
  if (dt.getFullYear() !== Y || dt.getMonth() !== M - 1 || dt.getDate() !== D) return null;
  return dt;
}

export function addMinutesFormatted(dtStr, deltaMinutes) {
  const base = parseDateTime(dtStr) || new Date();
  return formatDateObj(new Date(base.getTime() + Math.round(Number(deltaMinutes || 0) * 60_000)));
}

export function cnDate(text) {
  const dt = parseDateTime(text, { requireTime: true });
  if (dt) {
    const p = (n) => String(n).padStart(2, "0");
    return `${dt.getFullYear()}年${dt.getMonth() + 1}月${dt.getDate()}日${dt.getHours()}时${p(dt.getMinutes())}分`;
  }
  return cnDateOnly(text);
}

export function cnDateOnly(text) {
  const dt = parseDateTime(text);
  if (!dt) return "";
  return `${dt.getFullYear()}年${dt.getMonth() + 1}月${dt.getDate()}日`;
}

const cnDatePadded = (dt) => {
  const p = (n) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}年${p(dt.getMonth() + 1)}月${p(dt.getDate())}日`;
};

/** Mirror of electron/compensation-templates.cjs inferCaseTimeline for live UI validation & preview. */
export function previewTimeline(form = {}) {
  const rawAfsj = String(form.afsj || "").trim();
  const rawAccept = String(form.acceptTime || "").trim();
  const rawHandle = String(form.handleTime || "").trim();

  if (!rawAfsj || !rawAccept || !rawHandle) {
    const missing = ["afsj", "acceptTime", "handleTime"].filter((k) => !String(form[k] || "").trim());
    return { error: "", incomplete: true, badFields: missing };
  }

  const afDt = parseDateTime(rawAfsj, { requireTime: true });
  const acDt = parseDateTime(rawAccept, { requireTime: true });
  const hdDt = parseDateTime(rawHandle, { requireTime: true });
  if (!afDt || !acDt || !hdDt) {
    const bad = [];
    if (!afDt) bad.push("afsj");
    if (!acDt) bad.push("acceptTime");
    if (!hdDt) bad.push("handleTime");
    return { error: "时间格式请填 YYYY-MM-DD HH:mm（如 2026-12-29 14:30）。", badFields: bad };
  }

  if (acDt.getTime() < afDt.getTime()) {
    return { error: "受案时间（我们到现场）不能早于案发时间（当事人出事）。", badFields: ["afsj", "acceptTime"] };
  }
  if (hdDt.getTime() < acDt.getTime()) {
    return { error: "办案时间（当事人来大队办案）不能早于受案时间（我们到现场）。", badFields: ["acceptTime", "handleTime"] };
  }

  const afsj = formatDateObj(afDt);
  const acceptTime = formatDateObj(acDt);
  const handleTime = formatDateObj(hdDt);
  const sceneGap = Math.max(0, Math.round((hdDt.getTime() - acDt.getTime()) / 60_000));

  let inquestStart;
  let inquestEnd;
  let photoTime;
  if (sceneGap >= 15) {
    inquestStart = addMinutesFormatted(acceptTime, 5);
    photoTime = addMinutesFormatted(acceptTime, 10);
    inquestEnd = addMinutesFormatted(acceptTime, 15);
  } else if (sceneGap > 0) {
    const sStart = Math.floor(sceneGap * 0.2);
    const sEnd = sceneGap;
    const sPhoto = Math.floor((sStart + sEnd) / 2);
    inquestStart = addMinutesFormatted(acceptTime, sStart);
    photoTime = addMinutesFormatted(acceptTime, sPhoto);
    inquestEnd = addMinutesFormatted(acceptTime, sEnd);
  } else {
    inquestStart = acceptTime;
    photoTime = acceptTime;
    inquestEnd = acceptTime;
  }

  const inquiryStart = handleTime;
  const inquiryEnd = addMinutesFormatted(inquiryStart, 10);

  return {
    error: "",
    badFields: [],
    afsj,
    acceptTime,
    handleTime,
    inquestStart,
    inquestEnd,
    photoTime,
    acceptDateCn: cnDatePadded(acDt),
    inquiryStart,
    inquiryEnd,
    handleDateCn: cnDatePadded(hdDt)
  };
}

export function toChineseCurrency(amount) {
  const num = Math.round(Number(amount || 0) * 100);
  if (num === 0) return "零元整";
  const digits = ["零", "壹", "贰", "叁", "肆", "伍", "陆", "柒", "捌", "玖"];
  const units = ["", "拾", "佰", "仟"];
  const big = ["", "万", "亿"];
  const intPart = Math.floor(num / 100);
  const jiao = Math.floor((num % 100) / 10);
  const fen = num % 10;
  let out = "";
  if (intPart > 0) {
    const groups = [];
    let rem = intPart;
    while (rem > 0) { groups.push(rem % 10000); rem = Math.floor(rem / 10000); }
    let needZero = false;
    for (let g = groups.length - 1; g >= 0; g -= 1) {
      const v = groups[g];
      if (v === 0) { needZero = out.length > 0; continue; }
      if (needZero || (g < groups.length - 1 && v < 1000)) out += "零";
      const arr = [Math.floor(v / 1000), Math.floor((v % 1000) / 100), Math.floor((v % 100) / 10), v % 10];
      let gs = "", pz = false, st = false;
      for (let i = 0; i < 4; i += 1) {
        if (arr[i] === 0) { if (st) pz = true; }
        else { if (pz) gs += "零"; gs += digits[arr[i]] + units[3 - i]; st = true; pz = false; }
      }
      out += gs + big[g];
      needZero = false;
    }
    out += "元";
  }
  if (jiao === 0 && fen === 0) return `${out}整`;
  if (jiao > 0) out += `${digits[jiao]}角`;
  else if (intPart > 0 && fen > 0) out += "零";
  if (fen > 0) out += `${digits[fen]}分`;
  return out;
}

export function esc(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export const money = (n) =>
  Number(n || 0).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({
      fileName: file.name,
      mimeType: file.type || "image/jpeg",
      base64: String(reader.result)
    });
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

/** Split a free-text road location into the parts a highway kilometre sign shows. */
export function parseLocation(text) {
  const s = String(text || "");
  const route = s.match(/([GS]\d{1,4})/i)?.[1]?.toUpperCase() || "";
  const name = s.match(/[GS]\d{1,4}([^（(K]+?高速)/i)?.[1] || "";
  const stake = s.match(/K\s*(\d+)\s*\+\s*(\d+)/i);
  const direction = s.match(/往\s*([^\s，。往]{1,8}?)\s*方向/)?.[1] || "";
  return { route, name, km: stake?.[1] || "", m: stake?.[2] || "", direction };
}
