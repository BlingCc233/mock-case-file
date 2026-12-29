import { cnDate, cnDateOnly, esc, money, parseLocation, previewTimeline, toChineseCurrency } from "./format.js";
import { assetGlyph, brandMark, icon, seal, shield } from "./art.js";

/** The twelve documents of the pre-signature run, with the progress step that produces each. */
export const MANIFEST = [
  { title: "询问笔录", seals: "记录人 · 双询问人", chops: 3, party: true, step: 3 },
  { title: "勘验检查笔录", seals: "双勘验人 · 记录人", chops: 3, party: true, step: 4 },
  { title: "行驶证附件", seals: "双执法章", chops: 2, party: true, step: 5 },
  { title: "现场照片", seals: "双执法章", chops: 2, party: true, step: 6 },
  { title: "现场勘验示意图", seals: "双勘验人 · 记录人", chops: 3, party: true, step: 7 },
  { title: "案件调查报告", seals: "审批 · 大队公章", chops: 1, official: true, party: false, step: 8 },
  { title: "赔（补）偿通知书", seals: "大队公章", official: true, party: false, step: 9 },
  { title: "通知书存根", seals: "双执行人 · 公章", chops: 2, official: true, party: false, step: 10 },
  { title: "路产损坏清单", seals: "大队公章", official: true, party: true, step: 11 },
  { title: "送达回证 · 通知书", seals: "双送达人 · 公章", chops: 2, official: true, party: true, step: 12 },
  { title: "送达回证 · 清单", seals: "双送达人 · 公章", chops: 2, official: true, party: true, step: 12 },
  { title: "放弃权利承诺书", seals: "不盖执法章", party: true, unsealed: true, step: 13 }
];

export const STEPS = [
  { id: "crew", name: "编组", title: "本案由谁承办", sub: "两名执法人员。证件号与手写名章随人自动对应。", tab: "notice" },
  { id: "scene", name: "现场", title: "时间与案发地点", sub: "案发（当事人出事）、受案（我们到现场）、办案（来大队办案）三段时间自动推算全卷文书。", tab: "notice" },
  { id: "party", name: "当事人", title: "当事人与车辆", sub: "录入一次，全部文书同步。也可以直接拖入身份证照片。", tab: "inquiry" },
  { id: "loss", name: "路产", title: "损坏了哪些路产", sub: "按青海省公路路产赔（补）偿标准自动计价。", tab: "list" },
  { id: "proof", name: "证据", title: "留下证据", sub: "照片按大队归档规制自动排版配文。", tab: "notice" },
  { id: "seal", name: "签章", title: "核对无误，落章", sub: "开始后会在系统正式立案，请逐项确认。", tab: "notice" }
];

const WEATHER = [["晴", "sun"], ["多云", "cloudsun"], ["阴", "cloud"], ["雨雪", "rain"]];
const PLATE_COLORS = [["蓝色", "blue"], ["黄色", "yellow"], ["绿色", "green"], ["黄绿双拼", "duo"], ["白色", "white"]];
const VEHICLE_TYPES = ["小型轿车", "小型普通客车", "小型越野客车", "重型半挂牵引车", "重型仓栅式货车", "重型自卸货车", "轻型厢式货车"];
const PARTY_REQUIRED = ["party", "partyIdNo", "partyTel", "partyAddress", "vehicleShipId"];

/* ------------------------------------------------------------------ derived */

export function derive(state) {
  const { form, boot } = state;
  const sim = state.mode === "simulation";
  const brigade = sim ? boot.simBrigade : boot.realBrigade;
  const meta = (name) =>
    brigade.officers.find((o) => o.name === name)
    || (name ? { name, cardNo: "-", rank: "执法人员" } : brigade.officers[0]);
  const offMain = meta(form.mainOfficer);
  const offSub = meta(form.subOfficer);
  const mainSigner = sim ? form.mainSignerOverride : offMain.name;
  const subSigner = sim ? form.subSignerOverride : offSub.name;
  const recorder = form.recorderRole === "sub" ? offSub.name : offMain.name;
  const signing = boot.credentialsStatus?.signing || {};
  const verified = [
    ...(signing.verified || []),
    ...(signing.customOfficers || [])
      .filter((name) => !(signing.verified || []).some((v) => v.officer === name))
      .map((name) => ({ officer: name, account: "本机已绑定" }))
  ];
  const hasCa = (n) => verified.some((v) => v.officer === n);
  const total = Math.round(form.roadDamageList.reduce((s, r) => s + Number(r.roadLcPrice || 0) * Number(r.quantity || 0), 0) * 100) / 100;
  const sessions = boot.sessionStatuses || {};
  const loginAccount = sim ? "韵家口高大" : form.mainOfficer;
  const photos = form.evidence.driverLicensePhotos.length + form.evidence.vehicleLicensePhotos.length;
  const scene = form.evidence.scenePhotos.length;
  const sketch = form.evidence.sketchPhoto ? 1 : 0;
  const mainCa = hasCa(mainSigner);
  const subCa = hasCa(subSigner);
  const crewOk = mainCa && subCa && (sim || form.mainOfficer !== form.subOfficer);
  const timeline = previewTimeline(form);
  const sceneOk = Boolean(form.afdd && form.afsj && form.acceptTime && form.handleTime && !timeline.error);
  const missingParty = PARTY_REQUIRED.filter((k) => !String(form[k] || "").trim());
  const done = {
    crew: crewOk,
    scene: sceneOk,
    party: missingParty.length === 0,
    loss: form.roadDamageList.length > 0,
    proof: photos + scene + sketch > 0
  };
  return {
    sim, brigade, offMain, offSub, mainSigner, subSigner, recorder, verified, hasCa, mainCa, subCa,
    total, upper: toChineseCurrency(total), loginAccount, photos, scene, sketch, missingParty, timeline, done,
    online: Boolean(sessions[loginAccount]?.hasCachedToken),
    leaderOnline: Boolean(sessions["史正健"]?.hasCachedToken),
    recorderSeal: form.recorderRole === "sub" ? subSigner : mainSigner,
    ready: crewOk && sceneOk && missingParty.length === 0 && form.roadDamageList.length > 0,
    phase: state.running && state.runKind === "prepare" ? "running" : state.runError ? "error" : state.result ? "done" : "idle"
  };
}

/* ------------------------------------------------------------------ pieces */

/** Digits that roll like a pump meter. Keys count from the right so places stay put as the sum grows. */
function odometer(value, id) {
  const text = money(value);
  return `<span class="odo" data-key="${id}" aria-label="¥${text}"><span class="odo-cur" data-key="${id}-cur">¥</span>${[...text].map((ch, i) => {
    const key = `${id}-${text.length - i}`;
    return /\d/.test(ch)
      ? `<span class="od" data-key="${key}" aria-hidden="true"><i style="--d:${ch}">0 1 2 3 4 5 6 7 8 9</i></span>`
      : `<span class="od-sep" data-key="${key}s${ch === "." ? "d" : "c"}" aria-hidden="true">${ch}</span>`;
  }).join("")}</span>`;
}

function field(state, { key, label, span = 4, required, placeholder = "", type = "text", cls = "", extra = "" }) {
  const bad = state.invalid.has(key);
  return `
    <label class="field span-${span} ${cls} ${bad ? "is-invalid" : ""}" data-key="f-${key}">
      <span class="field-label">${label}${required ? '<i class="req" aria-label="必填"></i>' : ""}</span>
      <input type="${type}" data-bind="${key}" value="${esc(state.form[key])}" placeholder="${esc(placeholder)}" aria-invalid="${bad}" ${extra} />
    </label>`;
}

const segmented = (attr, options, current, label) => `
  <div class="seg" style="--count:${options.length};--index:${Math.max(0, options.findIndex((o) => o[0] === current))}" role="group" aria-label="${label}">
    <span class="seg-thumb"></span>
    ${options.map(([value, text]) => `<button type="button" ${attr}="${value}" aria-pressed="${value === current}">${text}</button>`).join("")}
  </div>`;

/* ------------------------------------------------------------------ chrome */

function topbar(state, v) {
  const lock = state.running ? "disabled" : "";
  const session = (action, role, name, online) => `
    <button type="button" class="session ${online ? "is-online" : ""}" data-action="${action}"
      title="${role}会话：${esc(name)}，${online ? "已登录，点击刷新会话" : "未登录，点击输入帐密自动登录"}">
      <small>${role}${state.loggingIn === name ? " · 登录中" : online ? " · 已登录" : " · 未登录"}</small>
      <strong><i></i>${esc(name)}</strong>
    </button>`;
  return `
    <header class="topbar" data-key="topbar">
      <div class="brand">
        ${brandMark()}
        <h1 class="brand-title">赔补偿办案台<small>韵家口大队</small></h1>
      </div>
      <nav class="steps" aria-label="办案步骤">
        ${v.phase === "idle" ? STEPS.map((s, n) => `
          <button type="button" data-goto="${n}" class="${n === state.step ? "is-current" : ""} ${v.done[s.id] ? "is-done" : ""}" aria-current="${n === state.step ? "step" : "false"}">
            <span class="num">${String(n + 1).padStart(2, "0")}</span><b>${s.name}</b><i></i>
          </button>`).join("") : ""}
      </nav>
      <div class="top-actions">
        <div class="mode" role="group" aria-label="办案环境">
          <button type="button" data-action="mode-official" aria-pressed="${!v.sim}" ${lock}>正式</button>
          <button type="button" data-action="mode-sim" aria-pressed="${v.sim}" ${lock}>模拟</button>
        </div>
        ${session("login-main", "主办", v.loginAccount, v.online)}
        ${v.sim ? "" : session("login-leader", "审批", "史正健", v.leaderOnline)}
        <button type="button" class="session" data-action="open-signing-modal" title="CA 电子签章库">
          <small>签章库</small><strong class="num">${v.verified.length}</strong>
        </button>
      </div>
    </header>`;
}

/** Footer: back, the running total, and one unmistakable forward action under the document. */
function dock(state, v) {
  const i = state.step;
  const last = i === STEPS.length - 1;
  const f = state.form;
  return `
    <footer class="dock" data-key="dock">
      <button type="button" class="back" data-action="prev" ${i === 0 ? "disabled" : ""} aria-label="上一步">${icon("arrow", 28)}</button>
      <div class="sum">
        <div>
          <span>赔（补）偿合计${v.sim ? " · 模拟沙箱" : ""}</span>
          <p>${f.party ? `${esc(f.party)}损坏公路路产案` : "当事人待录入"}</p>
        </div>
        <strong>${odometer(v.total, "sum")}</strong>
      </div>
      ${last
        ? `<button type="button" class="next is-seal ${v.ready ? "is-ready" : ""}" data-key="go-seal" data-action="run-prepare">
             <span>制卷并电签</span>${icon("stamp", 34)}
           </button>`
        : `<button type="button" class="next" data-key="go-next" data-action="next">
             <span><small>下一步</small>${STEPS[i + 1].name}</span>${icon("arrow", 40)}
           </button>`}
    </footer>`;
}

/* ------------------------------------------------------------------ 1 crew */

function officer(state, v, slot) {
  const isMain = slot === "main";
  const off = isMain ? v.offMain : v.offSub;
  const bind = isMain ? "mainOfficer" : "subOfficer";
  const ok = isMain ? v.mainCa : v.subCa;
  const signer = isMain ? v.mainSigner : v.subSigner;
  const rec = state.form.recorderRole === slot;
  return `
    <article class="officer" data-key="officer-${slot}">
      <p class="officer-role">${isMain ? "主办人" : "协办人"}</p>
      <label class="officer-pick">
        <span class="sr-only">选择${isMain ? "主办人" : "协办人"}</span>
        <select class="officer-select" data-bind="${bind}">
          ${v.brigade.officers.some((o) => o.name === state.form[bind]) ? "" : `<option value="${esc(state.form[bind])}" selected>${esc(state.form[bind])}${ok ? "" : "（待绑 CA）"}</option>`}
          ${v.brigade.officers.map((o) => `<option value="${esc(o.name)}" ${state.form[bind] === o.name ? "selected" : ""}>${esc(o.name)}${v.hasCa(o.name) || o.hasCaSeal ? "" : "（待绑 CA）"}</option>`).join("")}
        </select>
      </label>
      <p class="officer-meta">${esc(off.rank || "执法人员")}<span class="num">${esc(off.cardNo)}</span></p>
      <div class="signature">
        <span class="hand" data-key="sig-${slot}-${esc(signer)}">${esc(signer)}</span>
        <small class="${ok ? "ok" : "warn"}">${icon(ok ? "check" : "alert", 12)}${ok ? "名章可用" : "待绑定签章"}</small>
      </div>
      <button type="button" class="recorder" data-recorder="${slot}" aria-pressed="${rec}">${icon("pen", 14)}${rec ? "由此人记录笔录" : "设为记录人"}</button>
    </article>`;
}

function crewStage(state, v) {
  const signerSelect = (bind) => `
    <select data-bind="${bind}">
      ${v.verified.map((s) => `<option value="${esc(s.officer)}" ${state.form[bind] === s.officer ? "selected" : ""}>${esc(s.officer)}</option>`).join("")}
    </select>`;
  return `
    <div class="crew">
      ${officer(state, v, "main")}
      <button type="button" class="swap ${state.swapTurns % 2 ? "is-turned" : ""}" data-action="swap-officers" title="互换主办与协办" aria-label="互换主办与协办">${icon("swap", 17)}</button>
      ${officer(state, v, "sub")}
    </div>
    <div class="approver">
      ${seal(72)}
      <div class="approver-text">
        <span>大队长 史正健 · 审批评语</span>
        ${state.opinionEditOpen
          ? `<input type="text" data-bind="leaderOpinion" value="${esc(state.form.leaderOpinion)}" aria-label="调查报告审批评语" />`
          : `<q>${esc(state.form.leaderOpinion)}</q>`}
      </div>
      <button type="button" class="link" data-action="toggle-opinion">${state.opinionEditOpen ? "完成" : "修改"}</button>
    </div>
    ${v.sim ? `
      <div class="sim-note">
        <p><strong>模拟沙箱</strong>数据只写入测试机构“韵家口高大”，电签可指定任意已绑定名章。</p>
        <label>主办印章 ${signerSelect("mainSignerOverride")}</label>
        <label>协办印章 ${signerSelect("subSignerOverride")}</label>
      </div>` : ""}`;
}

/* ------------------------------------------------------------------ 2 scene */

function sceneStage(state, v) {
  const f = state.form;
  const loc = parseLocation(f.afdd);
  const tl = v.timeline;
  return `
    <div class="sign" aria-hidden="true">
      <div class="sign-stake" data-key="stake-${esc(loc.km)}-${esc(loc.m)}"><b>K${esc(loc.km || "—")}</b><span>+${esc(loc.m || "—")}</span></div>
      <div class="sign-route">
        ${loc.route ? shield(loc.route, 56) : icon("map", 40)}
        <strong>${esc(loc.name || "案发路段")}</strong>
        <span data-key="dir-${esc(loc.direction)}">${loc.direction ? `往 ${esc(loc.direction)}` : "方向待定"}</span>
      </div>
    </div>
    <div class="routes">
      ${state.boot.routePresets.map((r) => {
        const code = r.label.split(" ")[0];
        return `<button type="button" class="route" data-route="${esc(r.template)}" aria-pressed="${f.afdd === r.template}">${shield(code, 24)}<span>${esc(r.label.slice(code.length + 1))}</span></button>`;
      }).join("")}
    </div>
    <div class="grid">
      ${field(state, { key: "afdd", label: "路线、桩号与方向", required: true, span: 8, placeholder: "例：G6京藏高速公路（北京至西藏）K1781+200m 往平安方向" })}
      <div class="field span-4">
        <span class="field-label">现场天气</span>
        ${segmented("data-weather", WEATHER.map(([w, ic]) => [w, `${icon(ic, 15)}<span>${w}</span>`]), f.weather, "现场天气")}
      </div>
      ${field(state, { key: "afsj", label: '案发时间<small class="field-hint">当事人出事</small>', required: true, span: 4, cls: "digits", placeholder: "YYYY-MM-DD HH:mm" })}
      ${field(state, { key: "acceptTime", label: '受案时间<small class="field-hint">我们到现场</small>', required: true, span: 4, cls: "digits", placeholder: "YYYY-MM-DD HH:mm" })}
      ${field(state, { key: "handleTime", label: '办案时间<small class="field-hint">来大队办案</small>', required: true, span: 4, cls: "digits", placeholder: "YYYY-MM-DD HH:mm" })}
    </div>
    ${tl && !tl.incomplete ? `
      <div class="timeline-preview" data-key="timeline-preview">
        ${tl.error
          ? `<p class="timeline-warn" role="alert">${icon("alert", 15)}<span>${esc(tl.error)}</span></p>`
          : `<p><b>现场取证</b><span>勘验笔录 <em class="num">${esc(tl.inquestStart)}–${esc(tl.inquestEnd.slice(11))}</em> · 现场照片 <em class="num">${esc(tl.photoTime)}</em> · 行驶证收集 <em class="num">${esc(tl.acceptDateCn)}</em></span></p>
             <p><b>大队办案</b><span>询问笔录 <em class="num">${esc(tl.inquiryStart)}–${esc(tl.inquiryEnd.slice(11))}</em> · 勘验图 / 调查报告 / 通知书 / 存根 / 损坏清单 / 送达回证 / 承诺书 <em class="num">${esc(tl.handleDateCn)}</em></span></p>`}
      </div>` : ""}`;
}

/* ------------------------------------------------------------------ 3 party */

function partyStage(state) {
  const f = state.form;
  const color = PLATE_COLORS.find(([n]) => n === f.vehicleIdColor)?.[1] || "blue";
  return `
    <div class="scanner ${state.ocrScanning ? "is-scanning" : ""}" data-drop-idcard="1">
      <div class="idcard" aria-hidden="true"><i class="idcard-photo"></i><i></i><i></i><i></i><span class="scanline"></span></div>
      <p><strong>${state.ocrScanning ? "正在本机识别…" : "拖入身份证，自动填好下面的信息"}</strong><span>离线识别，照片只用于填表，不生成附件页</span></p>
      <label class="ghost-btn">
        ${icon(state.ocrScanning ? "spinner" : "scan", 16, state.ocrScanning ? "spin" : "")}选择照片
        <input type="file" accept="image/*" data-action="ocr-id-input" class="sr-only" ${state.ocrScanning ? "disabled" : ""} />
      </label>
    </div>

    <div class="grid">
      ${field(state, { key: "party", label: "姓名", span: 4, required: true, cls: "hero", placeholder: "当事人" })}
      <div class="field span-3">
        <span class="field-label">性别</span>
        ${segmented("data-sex", [["男", "男"], ["女", "女"]], f.partySex, "性别")}
      </div>
      ${field(state, { key: "partyAge", label: "年龄", span: 2, type: "number", cls: "digits", placeholder: "36" })}
      ${field(state, { key: "partyTel", label: "联系电话", span: 3, required: true, cls: "digits", placeholder: "138…" })}
      ${field(state, { key: "partyIdNo", label: "身份证号码", span: 6, required: true, cls: "digits", placeholder: "18 位公民身份号码" })}
      ${field(state, { key: "partyUnitPosition", label: "工作单位", span: 3, placeholder: "个体" })}
      ${field(state, { key: "occupation", label: "职业 / 职务", span: 3, placeholder: "驾驶员" })}
      ${field(state, { key: "partyAddress", label: "身份证住址 / 送达地址", span: 12, required: true, placeholder: "例：青海省西宁市城西区海晏路36号" })}
    </div>

    <div class="vehicle">
      <div class="plate-block ${state.invalid.has("vehicleShipId") ? "is-invalid" : ""}" data-key="f-vehicleShipId">
        <label class="plate plate-${color}">
          <span class="sr-only">肇事车牌号（必填）</span>
          <input type="text" data-bind="vehicleShipId" value="${esc(f.vehicleShipId)}" placeholder="青A·00000" maxlength="10" aria-invalid="${state.invalid.has("vehicleShipId")}" spellcheck="false" />
        </label>
        <div class="swatches" role="group" aria-label="车牌颜色">
          ${PLATE_COLORS.map(([name, c]) => `<button type="button" class="swatch plate-${c}" data-plate="${name}" title="${name}" aria-label="${name}车牌" aria-pressed="${f.vehicleIdColor === name}"></button>`).join("")}
        </div>
      </div>
      <div class="grid">
        ${field(state, { key: "vehicleShipType", label: "车辆类型", span: 12, required: true, extra: 'list="vehicle-types"' })}
        <div class="field span-12">
          <span class="field-label">车辆所有人</span>
          ${segmented("data-owner", [["self", "当事人本人"], ["other", "非本人"]], f.vehicleOwnerIsSelf ? "self" : "other", "车辆所有人")}
        </div>
        <datalist id="vehicle-types">${VEHICLE_TYPES.map((t) => `<option value="${t}"></option>`).join("")}</datalist>
      </div>
    </div>
    ${f.vehicleOwnerIsSelf ? "" : `
      <div class="grid owner" data-key="owner">
        ${field(state, { key: "vehicleOwnerName", label: "车主姓名 / 企业", span: 4, placeholder: "车主或运输公司" })}
        ${field(state, { key: "vehicleOwnerTel", label: "车主电话", span: 3, cls: "digits" })}
        ${field(state, { key: "vehicleOwnerAddress", label: "车主地址", span: 5 })}
      </div>`}`;
}

/* ------------------------------------------------------------------ 4 loss */

function catalog(state) {
  const q = state.searchQuery.trim().toLowerCase();
  if (!q) return "";
  const hits = state.boot.roadDamageCatalog
    .filter((r) => r.roadLcName.toLowerCase().includes(q) || r.roadLcType.toLowerCase().includes(q))
    .slice(0, 28);
  const mark = (text) => {
    const i = text.toLowerCase().indexOf(q);
    return i < 0 ? esc(text) : `${esc(text.slice(0, i))}<mark>${esc(text.slice(i, i + q.length))}</mark>${esc(text.slice(i + q.length))}`;
  };
  return `
    <div class="results" data-key="results">
      ${hits.length ? hits.map((r) => {
        const sel = state.form.roadDamageList.find((x) => x.id === r.id);
        return `
          <button type="button" class="result" data-add-lc="${esc(r.id)}" data-key="r-${esc(r.id)}">
            <span class="result-name">${mark(r.roadLcName)}<small>${esc(r.roadLcType)}</small></span>
            <span class="result-price num">¥${esc(r.roadLcPrice)}<small> / ${esc(r.roadLcUnit)}</small></span>
            <span class="result-add">${sel ? `已选 ${esc(sel.quantity)}` : icon("plus", 16)}</span>
          </button>`;
      }).join("") : `<p class="empty">没有匹配“${esc(state.searchQuery)}”的路产，换个关键字试试。</p>`}
    </div>`;
}

/** Amount laid out in the digit boxes used on Chinese payment slips. */
function amountBoxes(total) {
  const units = ["拾万", "万", "仟", "佰", "拾", "元", "角", "分"];
  const caps = "零壹贰叁肆伍陆柒捌玖";
  const cents = String(Math.round(total * 100));
  const width = Math.max(units.length, cents.length);
  const padded = cents.padStart(width, " ");
  const heads = [...Array(width - units.length).fill("百万"), ...units];
  return `
    <div class="boxes" aria-label="金额大写 ${esc(toChineseCurrency(total))}">
      ${heads.map((u, i) => {
        const d = total > 0 ? padded[i] : " ";
        return `<span class="box ${d === " " ? "is-blank" : ""}" data-key="box-${width - i}"><b data-key="cap-${width - i}-${d}">${d === " " ? "·" : caps[Number(d)]}</b><small>${u}</small></span>`;
      }).join("")}
    </div>`;
}

function lossStage(state, v) {
  const list = state.form.roadDamageList;
  return `
    <div class="search">
      ${icon("search", 18)}
      <input type="search" id="lcSearchBox" value="${esc(state.searchQuery)}" placeholder="搜索全部 ${state.boot.roadDamageCatalog.length} 项标准：波形梁、标志牌、轮廓标、路缘石…" aria-label="搜索路产标准" autocomplete="off" />
      ${state.searchQuery ? `<button type="button" data-action="clear-search" aria-label="清除搜索">${icon("x", 15)}</button>` : ""}
    </div>
    ${catalog(state)}

    <div class="assets ${state.invalid.has("roadDamageList") ? "is-invalid" : ""}">
      ${state.boot.commonRoadDamages.slice(0, 8).map((item) => {
        const sel = list.find((r) => r.id === item.id);
        return `
          <button type="button" class="asset asset-tile ${sel ? "is-selected" : ""}" data-add-lc="${esc(item.id)}" title="${esc(item.roadLcName)}" data-key="a-${esc(item.id)}">
            ${assetGlyph(item.roadLcName)}
            <span class="asset-name">${esc(item.roadLcName)}</span>
            <span class="asset-price num">¥${esc(item.roadLcPrice)}<small> /${esc(item.roadLcUnit)}</small></span>
            ${sel ? `<span class="asset-badge num" data-key="q-${esc(item.id)}-${esc(sel.quantity)}">${esc(sel.quantity)}</span>` : ""}
          </button>`;
      }).join("")}
    </div>

    <ul class="ledger">
      ${list.map((item, i) => `
        <li data-key="row-${esc(item.id)}">
          <span class="ledger-name">${esc(item.roadLcName)}<small class="num">¥${money(item.roadLcPrice)} / ${esc(item.roadLcUnit)}</small></span>
          <span class="stepper">
            <button type="button" data-step-lc="${i}:-1" aria-label="减少">${icon("minus", 14)}</button>
            <input type="number" class="num" min="0.1" step="any" data-lc-qty="${i}" value="${esc(item.quantity)}" aria-label="${esc(item.roadLcName)}数量" />
            <button type="button" data-step-lc="${i}:1" aria-label="增加">${icon("plus", 14)}</button>
          </span>
          <span class="ledger-sum num">¥${money(Number(item.roadLcPrice) * Number(item.quantity))}</span>
          <button type="button" class="icon-btn" data-lc-del="${i}" aria-label="移除 ${esc(item.roadLcName)}">${icon("trash", 15)}</button>
        </li>`).join("")}
    </ul>
    ${list.length ? `
      <div class="total">
        ${amountBoxes(v.total)}
        <p><span>大写 <b>${esc(v.upper)}</b></span><span>缴至 青海省财政厅非税收入待解缴科目</span></p>
      </div>` : `<p class="empty">点选上面的常用路产，或搜索全部标准。金额自动累计。</p>`}`;
}

/* ------------------------------------------------------------------ 5 proof */

function uploadSlot(state, key, title, hint, list, multiple, iconName) {
  return `
    <div class="slot ${list.length ? "has-files" : ""}" data-drop-key="${key}" data-key="slot-${key}">
      <div class="slot-head"><strong>${title}</strong>${list.length ? `<span class="num">${list.length}</span>` : ""}<small>${hint}</small></div>
      <div class="slot-body">
        ${list.map((item, i) => `
          <figure class="thumb" data-key="t-${key}-${i}-${esc(item.fileName || "")}" title="${esc(item.fileName || "")}" style="--i:${i}">
            <img src="${item.base64}" alt="${esc(item.fileName || title)}" />
            <button type="button" data-del-upload="${key}:${i}" aria-label="删除照片">${icon("x", 13)}</button>
          </figure>`).join("")}
        <label class="drop" data-key="drop-${key}">
          ${icon(list.length ? "addimg" : iconName, list.length ? 20 : 30)}
          <span>${list.length ? (multiple ? "添加" : "更换") : "拖入或点击选择"}</span>
          <input type="file" accept="image/*" ${multiple ? "multiple" : ""} data-upload-key="${key}" class="sr-only" />
        </label>
      </div>
    </div>`;
}

function proofStage(state) {
  const ev = state.form.evidence;
  return `
    <p class="bracket"><span>合并为一份《行驶证》附件</span></p>
    <div class="slots">
      ${uploadSlot(state, "driverLicensePhotos", "驾驶证", "排在上半页", ev.driverLicensePhotos, true, "idcard")}
      ${uploadSlot(state, "vehicleLicensePhotos", "行驶证", "排在下半页", ev.vehicleLicensePhotos, true, "idcard")}
    </div>
    <p class="bracket is-plain"><span>现场材料</span></p>
    <div class="slots">
      ${uploadSlot(state, "scenePhotos", "现场照片", "车辆照与路损照", ev.scenePhotos, true, "camera")}
      ${uploadSlot(state, "sketchPhoto", "勘验示意图", "草图一张", ev.sketchPhoto ? [ev.sketchPhoto] : [], false, "map")}
    </div>`;
}

/* ------------------------------------------------------------------ 6 review */

function sealStage(state, v) {
  const f = state.form;
  const loc = parseLocation(f.afdd);
  const gap = (text, value) => `<em class="${value ? "" : "is-missing"}">${esc(value || text)}</em>`;
  const rows = [
    [0, "编组", v.done.crew, `${v.offMain.name}、${v.offSub.name}，记录人 ${v.recorder}`, "需两名已绑定签章的执法人员"],
    [1, "现场", v.done.scene, `案发 ${f.afsj} · 受案 ${f.acceptTime} · 办案 ${f.handleTime} · ${f.afdd}`, v.timeline?.error || "时间、地点待填写"],
    [2, "当事人", v.done.party, `${f.party} · ${f.partyTel} · ${f.vehicleShipId}`, `还有 ${v.missingParty.length} 项必填内容`],
    [3, "路产", v.done.loss, `${f.roadDamageList.length} 项，${v.upper}`, "至少选择一项"],
    [4, "证据", v.done.proof, `证照 ${v.photos} · 现场 ${v.scene} · 示意图 ${v.sketch}`, "暂无照片（可选）"]
  ];
  return `
    <p class="sentence">
      ${gap("当事人", f.party)}驾驶${gap("车牌号", f.vehicleShipId)}<br/>在${gap("桩号", loc.km ? `${loc.route} K${loc.km}+${loc.m}` : "")}造成路产损坏，<br/>应赔（补）偿${gap("金额", v.total ? `¥${money(v.total)}` : "")}
    </p>
    <ul class="review">
      ${rows.map(([step, name, ok, yes, no], i) => `
        <li style="--i:${i}"><button type="button" data-goto="${step}" class="${ok ? "is-ok" : step === 4 ? "is-optional" : "is-bad"}">
          <i>${ok ? icon("check", 13) : ""}</i><strong>${name}</strong><span>${esc(ok ? yes : no)}</span>${icon("chevron", 16)}
        </button></li>`).join("")}
    </ul>
    <p class="review-note">${v.sim ? "模拟沙箱：沿用主办会话审批。" : v.leaderOnline ? "审批会话已就绪。" : "办案过程中会弹出史正健登录窗口，请留意。"} 当事人手写签字区一律留空。</p>`;
}

/* ------------------------------------------------------------------ folio */

const blank = (value, placeholder) => `<span class="blank ${value ? "is-filled" : ""}">${esc(value || placeholder)}</span>`;
const hand = (name) => `<span class="hand">${esc(name)}</span>`;

function sheetNotice(state, v) {
  const f = state.form;
  const tl = v.timeline;
  const handleRef = (!tl?.error && tl?.handleTime) || f.handleTime || f.acceptTime;
  const caseYear = String(handleRef || "").trim().slice(0, 4) || new Date().getFullYear();
  return `
    <h3 class="sheet-title"><small>青海省交通运输综合行政执法</small>公路赔（补）偿通知书</h3>
    <p class="sheet-no">青韵高路赔（补）〔${esc(caseYear)}〕<span class="blank">　　</span>号</p>
    <p>${blank(f.party, "当事人姓名")}：</p>
    <p class="indent">${blank(cnDate(f.afsj), "案发时间")}，你驾驶车牌号为${blank(f.vehicleShipId, "车牌号")}的${blank(f.vehicleShipType, "车辆类型")}，在${blank(f.afdd, "案发地点")}造成公路路产损坏。</p>
    <p class="indent">依据《中华人民共和国公路法》第八十五条，应缴纳赔（补）偿费人民币${blank(v.total ? v.upper : "", "金额大写")}（¥${blank(v.total ? money(v.total) : "", "0.00")}）。</p>
    <p class="indent">请缴至青海省财政厅非税收入待解缴科目。</p>
    <div class="sheet-sign">
      <p>青海省交通运输综合行政执法<br/>西宁高速支队韵家口大队</p>
      <p>${esc(cnDateOnly(handleRef))}</p>
      <span class="sheet-seal">${seal(100)}</span>
    </div>`;
}

function sheetInquiry(state, v) {
  const f = state.form;
  const loc = parseLocation(f.afdd);
  const tl = v.timeline;
  const inquiryTimeText = tl && !tl.error && !tl.incomplete
    ? `${cnDate(tl.inquiryStart)}至${Number(tl.inquiryEnd.slice(11, 13))}时${tl.inquiryEnd.slice(14, 16)}分`
    : cnDate(f.handleTime);
  const inquiryPlace = v.brigade?.servedAddress || f.afdd;
  return `
    <h3 class="sheet-title">询问笔录</h3>
    <p>时间：${blank(inquiryTimeText, "办案时间")}</p>
    <p>地点：${blank(inquiryPlace, "大队案件处理大厅")}</p>
    <p>询问人：${esc(v.offMain.name)}、${esc(v.offSub.name)}　记录人：${esc(v.recorder)}</p>
    <p>被询问人：${blank(f.party, "姓名")}　性别：${esc(f.partySex)}　年龄：${blank(f.partyAge, "—")}</p>
    <p>身份证号：${blank(f.partyIdNo, "身份证号码")}</p>
    <p>电话：${blank(f.partyTel, "联系电话")}　职业：${blank(f.occupation, "职业")}</p>
    <hr/>
    <p><b>问：</b>肇事车辆是否为你本人所有？</p>
    <p><b>答：</b>${f.vehicleOwnerIsSelf ? "是我本人的。" : `不是，车辆所有人是${blank(f.vehicleOwnerName, "车主名称")}。`}</p>
    <p><b>问：</b>请讲一下事情经过。</p>
    <p><b>答：</b>${blank(cnDate(f.afsj), "案发时间")}，我驾驶${blank(f.vehicleShipId, "车牌号")}行驶至${blank(loc.km ? `K${loc.km}+${loc.m}` : "", "桩号")}处，造成路产损坏。</p>
    <div class="sheet-foot">
      <p>被询问人签名：<span class="await">当事人手签</span></p>
      <p>记录人签名：${hand(v.recorderSeal)}</p>
      <p>询问人签名：${hand(v.mainSigner)} ${hand(v.subSigner)}</p>
    </div>`;
}

function sheetList(state, v) {
  const f = state.form;
  const tl = v.timeline;
  const handleRef = (!tl?.error && tl?.handleTime) || f.handleTime || f.acceptTime;
  const list = f.roadDamageList;
  const rows = list.length ? list : [null, null, null, null];
  return `
    <h3 class="sheet-title">公路路产损坏赔（补）偿清单</h3>
    <p>当事人：${blank(f.party, "姓名")}　车牌：${blank(f.vehicleShipId, "车牌号")}</p>
    <p>案发时间：${blank(cnDate(f.afsj), "案发时间")}</p>
    <table>
      <thead><tr><th>项目</th><th>单价</th><th>数量</th><th>金额</th></tr></thead>
      <tbody>
        ${rows.map((r) => r
          ? `<tr data-key="s-${esc(r.id)}"><td>${esc(r.roadLcName)}</td><td>${money(r.roadLcPrice)}</td><td>${esc(r.quantity)}${esc(r.roadLcUnit)}</td><td>${money(r.roadLcPrice * r.quantity)}</td></tr>`
          : `<tr><td>　</td><td></td><td></td><td></td></tr>`).join("")}
      </tbody>
      <tfoot><tr><td colspan="3">合计</td><td>${money(v.total)}</td></tr></tfoot>
    </table>
    <p>大写：${blank(v.total ? v.upper : "", "金额大写")}</p>
    <div class="sheet-sign">
      <p>当事人（代理人）：<span class="await">当事人手签</span></p>
      <p>韵家口大队 · ${esc(cnDateOnly(handleRef))}</p>
      <span class="sheet-seal">${seal(100)}</span>
    </div>`;
}

function folio(state, v) {
  const tabs = [["notice", "通知书"], ["inquiry", "询问笔录"], ["list", "损坏清单"]];
  const sheets = { notice: sheetNotice, inquiry: sheetInquiry, list: sheetList };
  return `
    <aside class="folio" data-key="folio" aria-label="案卷预览">
      <div class="tabs" role="tablist">
        ${tabs.map(([id, text]) => `<button type="button" role="tab" data-tab="${id}" aria-selected="${state.tab === id}">${text}</button>`).join("")}
      </div>
      <div class="desk">
        <div class="paper" data-key="paper-${state.tab}">
          <div class="page sheet-${state.tab}">${sheets[state.tab](state, v)}</div>
        </div>
      </div>
      <p class="folio-note">版式示意，以系统生成文书为准</p>
    </aside>`;
}

/* ------------------------------------------------------------------ signing theatre */

/** Square name chops for officers, the round unit seal only on the documents that really carry it. */
function marks(m, v) {
  const names = m.official && m.chops === 1 ? ["史正健"] : m.chops === 3 ? [v.recorderSeal, v.mainSigner, v.subSigner] : [v.mainSigner, v.subSigner];
  const chops = m.chops
    ? `<span class="chops">${names.slice(0, m.chops).map((n, i) => `<em style="--i:${i}">${esc(n.length > 4 ? n.slice(0, 4) : n)}</em>`).join("")}</span>`
    : "";
  return `<span class="marks">${chops}${m.official ? `<span class="mini-seal">${seal(100)}</span>` : ""}</span>`;
}

function sheetsGrid(state, v) {
  const docs = state.result?.completedDocs;
  const anyExplicitFail = Object.values(state.docStates || {}).includes("failed");
  return `
    <ol class="sheets" data-key="sheets">
      ${MANIFEST.map((m, i) => {
        const doc = docs?.[i];
        const docState = state.runKind === "prepare" ? state.docStates[i] : "";
        const done = Boolean(doc) || docState === "done";
        const active = !done && state.running && docState === "active";
        const failed = !done && state.runError && (docState === "failed" || (!anyExplicitFail && docState === "active"));
        const party = doc ? doc.partyHandSignRequired : m.party;
        const seals = doc
          ? (doc.placements?.length ? doc.placements.map((p) => `${p.role}：${p.sealName.replace("青海省交通运输综合行政执法西宁高速支队韵家口大队", "大队")}`).join("；") : "不盖执法章")
          : m.seals;
        const tag = doc?.storageId ? "button" : "div";
        return `
          <li data-key="m-${i}" style="--i:${i}">
            <${tag} ${tag === "button" ? `type="button" data-preview-idx="${i}"` : ""} class="entry ${done ? "is-done" : ""} ${active ? "is-active" : ""} ${failed ? "is-failed" : ""}" title="${esc(seals)}">
              <span class="mini">
                <b>${esc(doc?.title || m.title)}</b>
                <i></i><i></i><i></i><i></i><i></i><i></i>
                ${done ? (m.unsealed ? '<span class="mini-hold">留签</span>' : marks(m, v)) : ""}
                ${active ? '<span class="mini-scan"></span>' : ""}
                ${failed ? `<span class="mini-fail">${icon("alert", 26)}</span>` : ""}
                ${tag === "button" ? `<span class="mini-view">${icon("eye", 18)}查看</span>` : ""}
              </span>
              <span class="entry-text">
                <strong><span class="num">${String(i + 1).padStart(2, "0")}</span>${esc(m.title)}</strong>
                <small>${esc(m.seals)}${party ? "<em>待手签</em>" : ""}</small>
              </span>
            </${tag}>
          </li>`;
      }).join("")}
    </ol>`;
}

function logList(state) {
  return `
    <details class="log" data-key="log">
      <summary>${icon("chevron", 14)}执行日志 <span class="num">${state.logs.length}</span></summary>
      <div class="log-body" id="telemetryConsole">
        ${state.logs.map((l, i) => `<p data-key="l-${i}"><span class="num">${String(l.step).padStart(2, "0")}/${l.totalSteps}</span><span><b>${esc(l.title)}</b>${l.detail ? ` — ${esc(l.detail)}` : ""}</span></p>`).join("")}
      </div>
    </details>`;
}

function theatre(state, v) {
  const last = state.logs[state.logs.length - 1];
  const step = state.progressStep;
  let head = "";
  let foot = "";
  if (v.phase === "running") {
    head = `
      <div class="theatre-title" aria-live="polite">
        <p>正在制卷并电签，请勿关闭窗口</p>
        <h2 data-key="now-${step}">${esc(last?.title || "正在验证办案会话")}</h2>
        <span>${esc(last?.detail || (step ? "处理中…" : "如会话缺失会提示输入帐密"))}</span>
      </div>
      <div class="counter"><b class="num" data-key="c-${step}">${String(step).padStart(2, "0")}</b><span class="num">/${state.progressTotal}</span></div>
      <div class="meter"><i style="transform:scaleX(${step / (state.progressTotal || 1)})"></i></div>`;
    foot = logList(state);
  } else if (v.phase === "error") {
    const note = state.runCaseRef
      ? `案件已在系统立案（${esc(state.runCaseRef)}）。保持案情信息不变再次点击办案，会从中断处继续，不会重复立案。`
      : state.runErrorCode === "FILING_UNKNOWN" ? "是否已立案尚不确定，请先到办案系统核对。" : "尚未立案，可返回修改后重试。";
    head = `
      <div class="theatre-title is-error" role="alert">
        <p>办案在第 ${step} 步中断</p>
        <h2>${esc(state.runError)}</h2>
        <span>${note}</span>
      </div>`;
    foot = `${logList(state)}<div class="actions"><button type="button" class="go" data-action="dismiss-error">返回录入</button></div>`;
  } else {
    head = `
      <div class="theatre-title">
        <p>案号 <b>${esc(state.result.caseNumber)}</b></p>
        <h2>12 份文书，签章完毕</h2>
        <span>其中 ${state.result.partyChecklist.length} 份留有当事人签字区，请交平板手签。点击任一文书查看签章 PDF。</span>
      </div>
      <div class="sum"><span>赔（补）偿金额</span><strong>${odometer(v.total, "done-sum")}</strong></div>`;
    foot = `
      ${logList(state)}
      <div class="actions">
        <button type="button" class="ghost-btn" data-action="reset-case">${icon("newfile", 16)}下一案</button>
        <button type="button" class="ghost-btn" data-action="open-archive">${icon("archive", 16)}${state.archiveResult ? "已归档" : "缴款结案归档"}</button>
        <button type="button" class="go" data-action="export-pdfs">${icon("download", 18)}导出全套 PDF</button>
      </div>`;
  }
  return `
    <main class="theatre is-${v.phase}" data-key="theatre">
      <header class="theatre-head">${head}</header>
      ${sheetsGrid(state, v)}
      <footer class="theatre-foot">${foot}</footer>
    </main>`;
}

/* ------------------------------------------------------------------ overlays */

function modal(key, title, closeAction, content, cls = "") {
  return `
    <div class="scrim" data-scrim="${closeAction}" data-key="${key}">
      <div class="modal ${cls}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        <header><h2>${esc(title)}</h2><button type="button" class="icon-btn" data-action="${closeAction}" aria-label="关闭">${icon("x", 18)}</button></header>
        ${content}
      </div>
    </div>`;
}

function loginModal(state) {
  const m = state.loginModal;
  const history = state.boot?.credentialsStatus?.loginHistory || [];
  const savedUsers = state.boot?.credentialsStatus?.savedUsers || [];
  const savedSet = new Set(savedUsers);
  const allNames = [...new Set([...savedUsers, ...history.map((h) => h.username)])];
  const names = (m.target === "leader" ? allNames.filter((n) => n === "史正健") : allNames).slice(0, 10);
  const recent = names.map((name) => history.find((h) => h.username === name) || { username: name });
  return modal("m-login", m.role || "执法系统登录", "close-login-modal", `
    <div class="modal-body">
      <p class="lead">输入执法系统帐密后自动完成登录（含滑块验证）。成功登录后会记住帐密，下次可直接使用已保存凭据自动登录；输入新密码并登录成功会覆盖旧密码。</p>
      ${m.error ? `<div class="error" role="alert">${icon("alert", 16)}${esc(m.error)}</div>` : ""}
      <form id="login-form" autocomplete="off">
        <div class="grid">
          <label class="field span-12"><span class="field-label">执法系统账号</span><input type="text" id="loginUsername" name="username" data-login-bind="username" value="${esc(m.username || "")}" list="login-history-users" autocomplete="username" placeholder="请输入办案系统账号（如：段小燕）" ${m.busy ? "disabled" : ""} /></label>
          <label class="field span-12"><span class="field-label">执法系统密码 <small class="field-hint">已保存账号可留空</small></span><input type="password" id="loginPassword" name="password" autocomplete="current-password" placeholder="已保存凭据可留空直接登录；输入新密码将覆盖保存" ${m.busy ? "disabled" : ""} /></label>
        </div>
        <datalist id="login-history-users">${history.map((h) => `<option value="${esc(h.username)}"></option>`).join("")}</datalist>
        <div class="modal-actions">
          <button type="button" class="ghost-btn" data-action="close-login-modal" ${m.busy ? "disabled" : ""}>取消</button>
          <button type="submit" class="go small" ${m.busy ? "disabled" : ""}>${m.busy ? "正在自动登录…" : "自动登录"}</button>
        </div>
      </form>
      ${recent.length ? `<h3>历史登录 / 已保存账号 <small>点击填入账号</small></h3>
      <ul class="login-history">${recent.map((h) => `<li><button type="button" class="ghost-btn small" data-pick-user="${esc(h.username)}" ${m.busy ? "disabled" : ""}><b>${esc(h.username)}</b><small>${savedSet.has(h.username) ? "已保存凭据 · " : ""}${h.lastLoginAt ? esc(new Date(h.lastLoginAt).toLocaleString()) : ""}${h.organName ? ` · ${esc(h.organName)}` : ""}</small></button></li>`).join("")}</ul>` : `<p class="inline-note">暂无历史登录记录。</p>`}
    </div>`, "narrow");
}

function signingModal(state, v) {
  const official = state.boot.credentialsStatus?.signing?.officialSeal;
  return modal("m-signing", "CA 电子签章库", "close-signing-modal", `
    <div class="modal-body">
      <div class="official">
        ${seal(70)}
        <div>
          <strong>大队行政公章</strong>
          <span>${esc(official?.name || "")}</span>
          <span>印章编码 <span class="num">${esc(official?.code || "000000101000000057")}</span> · 由史正健签章账号调用</span>
        </div>
      </div>
      <h3>已绑定个人名章 <span class="num">${v.verified.length}</span></h3>
      <ul class="signers">
        ${v.verified.map((s) => `<li><span class="hand">${esc(s.officer)}</span><small class="num">${esc(s.account)}</small></li>`).join("")}
      </ul>
      <h3>新增或更新绑定 <small>本机加密存储</small></h3>
      <div class="grid">
        <label class="field span-3"><span class="field-label">姓名</span><input type="text" id="newSignOfficer" placeholder="如：曹福泰" /></label>
        <label class="field span-5"><span class="field-label">签章登录身份证号</span><input type="text" id="newSignIdCard" placeholder="18 位身份证号码" /></label>
        <label class="field span-4"><span class="field-label">签章密码</span><input type="password" id="newSignPwd" placeholder="留空用后 6 位" /></label>
      </div>
      <button type="button" class="go small" data-action="save-signing-account">${icon("user", 16)}保存并启用</button>
    </div>`);
}

function archiveModal(state) {
  const p = state.form.payment;
  const busy = state.running && state.runKind === "archive";
  const last = state.logs[state.logs.length - 1];
  return modal("m-archive", "缴款结案归档", "close-archive", `
    <div class="modal-body">
      <p class="lead">当事人完成平板签字并缴款后执行：生成收费凭据表、结案报告与备考表电签，并归档案卷。</p>
      <div class="grid">
        <label class="field span-6 digits"><span class="field-label">非税缴款书票据号</span><input type="text" data-pay-bind="payNumber" value="${esc(p.payNumber)}" placeholder="001120xxxx" /></label>
        <label class="field span-6 digits"><span class="field-label">缴款时间</span><input type="text" data-pay-bind="payTime" value="${esc(p.payTime)}" /></label>
      </div>
      <label class="voucher ${p.voucherPhoto ? "has-file" : ""}">
        ${icon(p.voucherPhoto ? "check" : "upload", 22)}
        <span>${p.voucherPhoto ? esc(p.voucherPhoto.fileName) : "选择非税收入电子缴款书截图"}</span>
        <input type="file" accept="image/*" data-action="voucher-file" class="sr-only" />
      </label>
      ${state.archiveResult ? `<p class="success">${icon("check", 16)}已归档：${esc(state.archiveResult.caseNumber)}（状态：${esc(state.archiveResult.caseStatus)}）</p>` : ""}
      ${state.archiveError ? `<p class="error">${icon("alert", 16)}归档中断：${esc(state.archiveError)}</p>` : ""}
      <button type="button" class="go small block" data-action="run-archive" ${state.running || state.archiveResult ? "disabled" : ""}>
        ${icon(busy ? "spinner" : "archive", 16, busy ? "spin" : "")}${busy ? `${esc(last?.title || "归档中")}（${state.progressStep}/5）` : "生成结案文书并归档"}
      </button>
    </div>`, "narrow");
}

const pdfModal = (state) => modal("m-pdf", state.pdfModal.title, "close-pdf-modal",
  `<iframe src="${state.pdfModal.url}" title="${esc(state.pdfModal.title)}"></iframe>`, "tall");

function toasts(state) {
  return `
    <div class="toasts" data-key="toasts" aria-live="assertive">
      ${state.toasts.map((t) => `
        <div class="toast ${t.kind}" data-key="toast-${t.id}">
          ${icon(t.kind === "ok" ? "check" : "alert", 17)}<p>${esc(t.text)}</p>
          <button type="button" data-dismiss="${t.id}" aria-label="关闭提示">${icon("x", 14)}</button>
        </div>`).join("")}
    </div>`;
}

export function appView(state) {
  const v = derive(state);
  const s = STEPS[state.step];
  const stages = [crewStage, sceneStage, partyStage, lossStage, proofStage, sealStage];
  return `
    <div id="app" class="phase-${v.phase} step-${s.id} dir-${state.direction} ${v.sim ? "is-sim" : ""} ${state.intro ? "intro" : ""}">
      ${topbar(state, v)}
      ${v.phase === "idle" ? `
        <main class="deck" data-key="deck">
          <i class="wipe" data-key="wipe-${s.id}" aria-hidden="true"></i>
          <section class="stage" data-key="stage-${s.id}" aria-label="${s.name}">
            <header class="stage-head">
              <p><span class="num">${String(state.step + 1).padStart(2, "0")}</span>${s.name}</p>
              <h2>${s.title}</h2>
              <span>${s.sub}</span>
            </header>
            <div class="stage-body" data-key="body-${s.id}">${stages[state.step](state, v)}</div>
          </section>
          ${folio(state, v)}
        </main>
        ${dock(state, v)}` : theatre(state, v)}
      ${state.loginModal ? loginModal(state) : ""}
      ${state.signingModal ? signingModal(state, v) : ""}
      ${state.archiveOpen ? archiveModal(state) : ""}
      ${state.pdfModal ? pdfModal(state) : ""}
      ${toasts(state)}
    </div>`;
}

export function loadingView() {
  return `<div class="boot">${brandMark()}<div class="boot-road"><i></i></div><p>正在准备办案台</p></div>`;
}
