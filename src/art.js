import {
  ArrowLeftRight, ArrowRight, Camera, Check, ChevronRight, CircleAlert, Cloud, CloudRain, CloudSun,
  Download, Eye, FilePlus2, FolderCheck, IdCard, ImagePlus, KeyRound, LoaderCircle, Map as MapIcon,
  Minus, PenLine, Plus, ScanLine, Search, Stamp, Sun, Trash2, Upload, UserCheck, X
} from "lucide";
import { esc } from "./format.js";

const ICONS = {
  swap: ArrowLeftRight, arrow: ArrowRight, camera: Camera, check: Check, chevron: ChevronRight,
  alert: CircleAlert, cloud: Cloud, rain: CloudRain, cloudsun: CloudSun, download: Download, eye: Eye,
  newfile: FilePlus2, archive: FolderCheck, idcard: IdCard, addimg: ImagePlus, key: KeyRound,
  spinner: LoaderCircle, map: MapIcon, minus: Minus, pen: PenLine, plus: Plus, scan: ScanLine,
  search: Search, stamp: Stamp, sun: Sun, trash: Trash2, upload: Upload, user: UserCheck, x: X
};

const attrs = (o) => Object.entries(o).map(([k, v]) => `${k}="${v}"`).join(" ");

export function icon(name, size = 16, extra = "") {
  const node = ICONS[name];
  if (!node) return "";
  const children = node[2].map(([tag, a]) => `<${tag} ${attrs(a)}/>`).join("");
  return `<svg class="ico ${extra}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${children}</svg>`;
}

export const brandMark = () => `
  <svg class="brand-mark" width="36" height="36" viewBox="0 0 36 36" aria-hidden="true">
    <rect width="36" height="36" fill="#2e6355"/>
    <path d="M7 31 15 5M29 31 21 5" stroke="#fff" stroke-width="2.6"/>
    <path d="M18 6v5M18 15v6M18 25v6" stroke="#bfe0d5" stroke-width="2.6"/>
  </svg>`;

/** National (G) expressway shields carry a red crown, provincial (S) ones a yellow crown. */
export function shield(code, size = 26) {
  const national = code.startsWith("G");
  return `
    <svg class="shield" width="${size}" height="${Math.round(size * 1.08)}" viewBox="0 0 40 43" aria-hidden="true">
      <path d="M3 3Q20-1 37 3V27Q35 37 20 42 5 37 3 27Z" fill="#0b7a4f"/>
      <path d="M3 3Q20-1 37 3V12H3Z" fill="${national ? "#c4301f" : "#f2b705"}"/>
      <path d="M3 3Q20-1 37 3V27Q35 37 20 42 5 37 3 27Z" fill="none" stroke="#fff" stroke-width="1.6"/>
      <text x="20" y="28.500" text-anchor="middle" fill="#fff" font-family="Barlow Condensed, sans-serif" font-weight="700" font-size="${code.length > 3 ? 14 : 18}">${esc(code)}</text>
    </svg>`;
}

/** Deliberately a schematic marker, not a replica of the brigade's real seal. */
export function seal(size = 88, label = "韵家口大队 · 电子公章", extra = "") {
  return `
    <svg class="seal ${extra}" width="${size}" height="${size}" viewBox="0 0 120 120" aria-hidden="true">
      <defs><path id="seal-arc" d="M60 60m-41 0a41 41 0 1 1 82 0"/></defs>
      <g fill="none" stroke="currentColor"><circle cx="60" cy="60" r="54" stroke-width="4"/></g>
      <g fill="currentColor">
        <text font-size="11.500" font-weight="700" letter-spacing="1.500"><textPath href="#seal-arc" startOffset="50%" text-anchor="middle">${esc(label)}</textPath></text>
        <path d="M60 40 65 55.500 81 55.500 68 65 73 80.500 60 71 47 80.500 52 65 39 55.500 55 55.500Z"/>
        <text x="60" y="99" font-size="11" text-anchor="middle" letter-spacing="3">示意</text>
      </g>
    </svg>`;
}

const glyph = (body) => `<svg class="glyph" viewBox="0 0 64 40" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}<path d="M4 36h56" stroke-width="1" opacity=".35"/></svg>`;

/** Hand-drawn line art for the road assets officers pick most often. */
export function assetGlyph(name) {
  if (name.includes("立柱帽") || name.includes("柱帽")) return glyph('<path d="M22 22q10-14 20 0Z"/><path d="M25 22v4h14v-4M28 26v10M36 26v10"/>');
  if (name.includes("防眩")) return glyph('<path d="M12 36V12M52 36V12M12 26h40"/><path d="M22 9v17M32 9v17M42 9v17" stroke-width="4"/>');
  if (name.includes("立柱")) return glyph('<ellipse cx="32" cy="8" rx="6" ry="2.500"/><path d="M26 8v28M38 8v28"/><path d="M26 17h12M26 23h12" opacity=".5"/>');
  if (name.includes("防阻块")) return glyph('<path d="M22 12h16v20H22ZM38 12l6-4v20l-6 4M22 12l6-4h16"/><circle cx="30" cy="22" r="2"/>');
  if (name.includes("防撞桶")) return glyph('<ellipse cx="32" cy="9" rx="11" ry="3"/><path d="M21 9q-4 13 0 27h22q4-14 0-27"/><path d="M19 18h26M19 27h26" stroke-width="3"/>');
  if (name.includes("刺") || name.includes("隔离栅")) return glyph('<path d="M10 36V8M54 36V8M10 13h44M10 22h44M10 31h44"/><path d="m19 10 4 6m0-6-4 6m19 3 4 6m0-6-4 6m-15 3 4 6m0-6-4 6" stroke-width="1.500"/>');
  if (name.includes("三波")) return glyph('<path d="M6 9h52M6 14q4 3 0 4M6 25q4 1 0 4" opacity="0"/><path d="M6 8h52M6 14h52M6 20h52M6 26h52"/><path d="M14 8v28M50 8v28"/>');
  if (!name.includes("双")) return glyph('<path d="M6 13q6 0 8 3t8 3h20q6 0 8-3t8-3M6 21q6 0 8 3t8 3h20q6 0 8-3t8-3"/><path d="M18 9v27M46 9v27"/>');
  return glyph('<path d="M6 12h52M6 18h52M6 24h52"/><path d="M15 12v24M49 12v24"/><circle cx="15" cy="18" r="1.500"/><circle cx="49" cy="18" r="1.500"/>');
}
