export function nowFormatted(offsetMinutes = 0) {
  const d = new Date(Date.now() + offsetMinutes * 60_000);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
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
