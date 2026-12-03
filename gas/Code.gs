/**
 * RepairDesk — ระบบแจ้งซ่อม โรงพยาบาลร้องกวาง
 * Backend: Google Apps Script (Web App API) + Google Sheet
 * Version: v0.14 (ทดลองใช้หน้างาน)
 *
 * ติดตั้ง: ดู README.md
 *  1) สร้าง Google Sheet ใหม่ → ส่วนขยาย → Apps Script → วางไฟล์นี้
 *  2) เรียกฟังก์ชัน setup() 1 ครั้ง
 *  3) Deploy เป็น Web app: Execute as = Me, Who has access = Anyone
 */

const VERSION = 'v0.14';

// ---------- โครงสร้างข้อมูล ----------
const SHEETS = {
  Config:   ['key', 'value', 'note'],
  // เข้าสู่ระบบด้วย Gmail + OTP — ไม่เก็บรหัสผ่าน
  Users:    ['email', 'name', 'role', 'unit', 'active', 'tgChatId'],
  Units:    ['code', 'unit'],
  Assets:   ['assetNo', 'name', 'unit', 'room'],
  Rooms:    ['code', 'unit', 'room'],
  Tickets:  ['id', 'createdAt', 'unit', 'room', 'assetNo', 'what', 'cat', 'detail', 'reporter', 'tel', 'urgent',
             'track', 'step', 'kind', 'techResult', 'total', 'stepAt', 'closedAt', 'photoUrl', 'budgetNote', 'pdfUrl', 'unitCode',
             'actCode', 'actName', 'actual', 'area', 'cancelled', 'cancelReason'],
  Items:    ['ticketId', 'name', 'qty', 'price'],
  History:  ['ticketId', 'at', 'step', 'stepName', 'by', 'action', 'note'],
  Spares:   ['name', 'qty', 'min', 'unit'],
  SpareUse: ['at', 'ticketId', 'name', 'qty', 'by', 'reportedAt'],
  // กิจกรรมจากไฟล์ PlanFinn2570 (ซิงก์อัตโนมัติ — ห้ามแก้มือ)
  PlanActs: ['planId', 'unitCode', 'actCode', 'actName', 'category', 'amount', 'usedPlan', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6',
             'm7', 'm8', 'm9', 'm10', 'm11', 'm12', 'syncedAt'],
  // สมุดคุมงบ: reserve = จองตอนยุทธศาสตร์อนุมัติ, actual = ตัดงบจริงตอนพัสดุจ่าย
  Ledger:   ['id', 'ticketId', 'unitCode', 'actCode', 'actName', 'status', 'estAmount', 'actualAmount',
             'fy', 'fyMonth', 'paidDate', 'at', 'by', 'note', 'confirmedAt'],
  MonthClose: ['fy', 'fyMonth', 'unitCode', 'actCode', 'actName', 'planId', 'amount', 'posted', 'tickets', 'confirmedBy', 'confirmedAt'],
  Log:      ['at', 'user', 'action', 'detail']
};

const STEPS = {
  B: ['แจ้งซ่อม', 'ช่างตรวจ', 'ยุทธศาสตร์ตรวจแผน', 'พัสดุพิมพ์ใบแจ้งซ่อม', 'หัวหน้าช่างลงนาม',
      'พ่อบ้านตรวจ', 'ผอ. อนุมัติ', 'พัสดุจัดซื้อ/จ้าง', 'ช่างซ่อม', 'เสร็จ'],
  A: ['แจ้งซ่อม', 'ช่างตรวจ', 'เสร็จ (ใช้อะไหล่สำรอง)'],
  D: ['แจ้งซ่อม', 'ช่างตรวจ', 'เสนอจำหน่าย/ขอทดแทน']
};
// บทบาทที่ทำขั้นนั้นได้ (dir และ sys ทำได้ทุกขั้น)
// ขั้น 4: ใบแจ้งซ่อมไปหัวหน้าช่าง (หัวหน้างานของหน่วยงานใช้กับใบขออนุญาตจัดซื้อ ไม่อยู่ในเส้นทางใบแจ้งซ่อม)
const STEP_ROLE = { 1: ['tech', 'techhead'], 2: ['plan'], 3: ['supply'], 4: ['techhead'], 5: ['admin', 'asec'], 6: ['sec'], 7: ['supply'], 8: ['tech', 'techhead'] };
const DOC_STEPS = [3, 4, 5, 6, 7];            // ขั้นที่กระดาษเดิน — โต๊ะถัดไปสแกนรับแทนได้
const DEFAULT_SLA = { 1: 1, 2: 2, 3: 2, 4: 1, 5: 1, 6: 1, 7: 7, 8: 3 };
// ชื่อผู้ลงนามบนใบแจ้งซ่อม (แก้ได้ที่ ตั้งค่าระบบ → ตั้งค่า)
const CFG_SIGN = [
  ['sign_techHead', 'นายอดิศร รัตนวรพันธุ์', 'ใบแจ้งซ่อม: ชื่อหัวหน้างานซ่อมบำรุง'],
  ['sign_adminHead', 'นายวิชาสรณ์ ปันนิตามัย', 'ใบแจ้งซ่อม: ชื่อหัวหน้าฝ่ายบริหารงานทั่วไป'],
  ['sign_director', 'นางสาวพิมพ์ชนก สุนทร', 'ใบแจ้งซ่อม: ชื่อผู้อำนวยการ'],
  ['sign_directorTitle', 'ผู้อำนวยการโรงพยาบาลร้องกวาง', 'ใบแจ้งซ่อม: ตำแหน่งใต้ชื่อผู้อำนวยการ']
];
function ensureCfg_() {
  const have = rows_('Config').map(r => r.key), add = CFG_SIGN.filter(r => !have.includes(r[0]));
  if (!add.length) return;
  const sh = sheet_('Config');
  sh.getRange(sh.getLastRow() + 1, 1, add.length, 3).setValues(add);
  invalidate_('Config');
}
const ROLE_NAME = { tech: 'ช่าง', techhead: 'หัวหน้าช่าง (หัวหน้างานซ่อมบำรุง)', plan: 'งานยุทธศาสตร์', supply: 'งานพัสดุ', head: 'หัวหน้างาน',
                    admin: 'พ่อบ้าน (หัวหน้าบริหาร)', asec: 'เลขาพ่อบ้าน', sec: 'เลขา ผอ.', dir: 'ผอ.', sys: 'ผู้ดูแลระบบ' };

// ---------- ติดตั้งครั้งแรก ----------
function setup() {
  const ss = SpreadsheetApp.getActive();
  Object.keys(SHEETS).forEach(name => {
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    if (sh.getLastRow() === 0) {
      sh.getRange(1, 1, 1, SHEETS[name].length).setValues([SHEETS[name]]).setFontWeight('bold');
      sh.setFrozenRows(1);
    }
  });
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('SECRET')) props.setProperty('SECRET', Utilities.getUuid() + Utilities.getUuid());

  const cfg = sheet_('Config');
  if (cfg.getLastRow() === 1) {
    const folder = DriveApp.createFolder('RepairDesk ไฟล์แนบ');
    const rowsCfg = [
      ['hospital', 'โรงพยาบาลร้องกวาง', 'ชื่อหน่วยงานบนเอกสาร'],
      ['seqYear', '', 'ระบบใช้เอง'],
      ['seq', '0', 'ระบบใช้เอง'],
      ['folderId', folder.getId(), 'โฟลเดอร์เก็บรูปและ PDF'],
      ['webUrl', '', 'URL หน้าเว็บ (GitHub Pages) ใช้ทำลิงก์ใน Telegram/QR'],
      ['tgExecChat', '', 'Telegram chat id กลุ่มผู้บริหาร (สรุปงานค้างรายวัน)'],
      ['sla_1', 1, 'วัน: ช่างตรวจ'], ['sla_2', 2, 'วัน: ยุทธศาสตร์'], ['sla_3', 2, 'วัน: พัสดุทำรายงาน'],
      ['sla_4', 1, 'วัน: หัวหน้าช่าง'], ['sla_5', 1, 'วัน: พ่อบ้าน'], ['sla_6', 1, 'วัน: ผอ.'],
      ['sla_7', 7, 'วัน: จัดซื้อ/จ้าง'], ['sla_8', 3, 'วัน: ช่างซ่อม'],
      ['planSheetId', '1KBW_BbVRJFjfTRrx8yjoCD2p_nVubE_zNiLOzp5nNm8', 'ID ไฟล์ PlanFinn2570 (ระบบติดตามแผนเงินบำรุง) — เปลี่ยนเมื่อขึ้นปีงบใหม่'],
      ['planUnitTab', 'Units', 'ชีตหน่วยงาน'],
      ['planActTab', 'Plan', 'ชีตกิจกรรมและแผนรายเดือน'],
      ['planActualTab', 'Actual', 'ชีตผลใช้จริงรายเดือน (เดือน 1 = ต.ค.)'],
      ['planOffTab', 'OffPlan', 'ชีตรายจ่ายนอกแผน'],
      ['planFY', 2570, 'ปีงบประมาณของไฟล์แผนที่เชื่อม'],
      ['planWriteBack', 'TRUE', 'TRUE = ยืนยันยอดแล้วเขียนลงชีต Actual / OffPlan ของไฟล์แผน · FALSE = อ่านอย่างเดียว']
    ];
    cfg.getRange(2, 1, rowsCfg.length, 3).setValues(rowsCfg);
  }
  const units = sheet_('Units');
  if (units.getLastRow() === 1) {
    ['หอผู้ป่วยใน', 'ผู้ป่วยนอก', 'อุบัติเหตุฉุกเฉิน', 'ห้องคลอด', 'เภสัชกรรม', 'ทันตกรรม', 'ชันสูตร',
     'ซักฟอก', 'โภชนาการ', 'บริหารทั่วไป'].forEach(u => units.appendRow(['', u]));  // ใส่รหัสหน่วยงานตามแผนเงินบำรุงในคอลัมน์ code
  }
  const sp = sheet_('Spares');
  if (sp.getLastRow() === 1) {
    [['หลอด LED T8 18W', 0, 10, 'หลอด'], ['สวิตช์ไฟ', 0, 5, 'ตัว'], ['ปลั๊กไฟ 3 ช่อง', 0, 4, 'อัน'],
     ['ก๊อกน้ำอ่างล้างมือ', 0, 4, 'ตัว'], ['สายน้ำดี 16 นิ้ว', 0, 5, 'เส้น'], ['ลูกบิดประตู', 0, 3, 'ชุด']]
      .forEach(r => sp.appendRow(r));
  }
  const users = sheet_('Users');
  if (users.getLastRow() === 1) {
    users.appendRow([myEmail_(), 'ผู้ดูแลระบบ', 'sys', '', 'TRUE', '']);
  }
  ensureCfg_();
  installTrigger_();
  try { syncPlan(); } catch (e) { Logger.log('ยังซิงก์แผนไม่ได้: ' + e.message); }
  SpreadsheetApp.getUi && safeAlert_('ติดตั้งเสร็จ\nผู้ดูแลระบบ: ' + myEmail_() + '\nเข้าสู่ระบบด้วย Gmail นี้ แล้วรับรหัส OTP ทางอีเมล');
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('RepairDesk')
    .addItem('ย้ายชีต Users เป็นแบบ Gmail + OTP (ทำครั้งเดียว)', 'migrateToOtp')
    .addItem('ทดสอบส่งอีเมล OTP', 'menuTestOtp')
    .addItem('ทดสอบส่ง Telegram', 'menuTestTelegram')
    .addItem('ซิงก์แผนเงินบำรุงตอนนี้', 'syncPlan')
    .addItem('ส่งสรุปงานค้างตอนนี้', 'checkOverdue')
    .addToUi();
}

// ใช้กับชีตที่ติดตั้งก่อน v0.9 (username/รหัสผ่าน/PIN) → เปลี่ยนเป็น email และลบคอลัมน์รหัสผ่าน
function migrateToOtp() {
  const sh = sheet_('Users'), v = sh.getDataRange().getValues(), h = v[0].map(String);
  if (h.indexOf('email') >= 0 && h.indexOf('passHash') < 0) { safeAlert_('ชีต Users เป็นแบบ Gmail + OTP อยู่แล้ว'); return; }
  const col = k => h.indexOf(k);
  const out = [SHEETS.Users].concat(v.slice(1).filter(r => r.some(String)).map(r => {
    let em = String(r[col('email') >= 0 ? col('email') : col('username')] || '').trim();
    if (em === 'admin') em = myEmail_();
    return [em, r[col('name')], r[col('role')], r[col('unit')], r[col('active')], r[col('tgChatId')]];
  }));
  sh.clear();
  sh.getRange(1, 1, out.length, SHEETS.Users.length).setValues(out);
  sh.getRange(1, 1, 1, SHEETS.Users.length).setFontWeight('bold');
  invalidate_('Users');
  safeAlert_('ย้ายแล้ว ' + (out.length - 1) + ' ผู้ใช้\nตรวจคอลัมน์ email ให้เป็น Gmail จริงของแต่ละคน (ผู้ใช้ admin เดิมถูกเปลี่ยนเป็น ' + myEmail_() + ')');
}
function menuTestOtp() {
  const em = myEmail_();
  sendOtpMail_(em, '000000');
  safeAlert_('ส่งอีเมลทดสอบไปที่ ' + em + ' แล้ว (โควตาอีเมลวันนี้เหลือ ' + MailApp.getRemainingDailyQuota() + ')');
}

function menuTestTelegram() {
  const ui = SpreadsheetApp.getUi();
  const id = ui.prompt('Telegram chat id ที่จะทดสอบ').getResponseText().trim();
  ui.alert(sendTelegram_(id, 'RepairDesk ทดสอบการแจ้งเตือน ' + VERSION) ? 'ส่งแล้ว' : 'ส่งไม่ได้ — ตรวจ TG_TOKEN ใน Script Properties');
}

// ---------- Web API ----------
function doGet() {
  return json_({ ok: true, app: 'RepairDesk API', version: VERSION });
}

function doPost(e) {
  let req = {};
  try {
    req = JSON.parse(e.postData.contents || '{}');
    const fn = PUBLIC[req.action] || PRIVATE[req.action];
    if (!fn) throw new Error('ไม่รู้จักคำสั่ง ' + req.action);
    let user = null;
    if (PRIVATE[req.action]) {
      user = auth_(req.token);
      if (!user) return json_({ ok: false, error: 'กรุณาเข้าสู่ระบบใหม่', auth: false });
    }
    return json_({ ok: true, data: fn(req, user), version: VERSION });
  } catch (err) {
    return json_({ ok: false, error: String(err.message || err) });
  }
}

const PUBLIC = {
  meta: () => ({
    hospital: cfg_('hospital'),
    units: rows_('Units').map(r => r.unit).filter(String),
    // พื้นที่ย่อยของแต่ละหน่วยงาน (จากชีต Rooms) — หลายพื้นที่ใช้งบหน่วยงานเดียวกันได้
    areas: rows_('Rooms').filter(r => r.room).map(r => ({ unit: unitName_(r.unit), area: String(r.room).trim(), code: r.code })),
    unitInfo: rows_('Units').filter(r => r.unit).map(r => ({ code: String(r.code || ''), unit: r.unit })),
    fy: fyOf_(new Date()), planFY: Number(cfg_('planFY')) || 0, fyMonths: FY_MONTHS,
    steps: STEPS, stepRole: STEP_ROLE, docSteps: DOC_STEPS, sla: sla_(), roleName: ROLE_NAME,
    sign: CFG_SIGN.reduce((o, r) => { o[r[0].slice(5)] = cfg_(r[0]) || r[1]; return o; }, {})
  }),
  lookup: (req) => {
    const code = String(req.code || '').trim();
    const a = rows_('Assets').find(r => norm_(r.assetNo) === norm_(code));
    if (a) return { type: 'asset', assetNo: a.assetNo, what: a.name, unit: unitName_(a.unit), room: a.room };
    const r = rows_('Rooms').find(x => norm_(x.code) === norm_(code));
    if (r) return { type: 'room', code: r.code, unit: unitName_(r.unit), room: r.room };
    return null;
  },
  submit: (req) => submit_(req),
  unitList: (req) => rows_('Tickets')
    .filter(t => t.unit === req.unit)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .slice(0, 60).map(publicTicket_),
  ticketPublic: (req) => {
    const t = findTicket_(req.id);
    return t ? publicTicket_(t) : null;
  },
  otpRequest: (req) => otpRequest_(req),
  otpVerify: (req) => otpVerify_(req),
  // โหลดครั้งเดียวตอนเปิดหน้าเว็บ: meta + ผู้ใช้ + งานของฉัน (ลดจำนวนรอบเรียก)
  boot: (req) => {
    const meta = PUBLIC.meta(req), user = req.token ? auth_(req.token) : null;
    return { meta, user, queue: user ? queue_(user) : null, authFailed: !!req.token && !user };
  }
};

const PRIVATE = {
  me: (req, u) => u,
  queue: (req, u) => queue_(u),
  openAll: (req, u) => rows_('Tickets').filter(t => !isDone_(t)).map(publicTicket_),
  ticket: (req, u) => {
    const t = findTicket_(req.id);
    if (!t) throw new Error('ไม่พบเลขงาน ' + req.id);
    const f = fullTicket_(t);
    f.can = canAct_(u, t);
    f.canCancel = canCancel_(u, t);
    if (Number(t.step) === 2) f.acts = actStats_(codeOf_(t));
    return f;
  },
  techResult: (req, u) => techResult_(req, u),
  acts: (req, u) => { need_(u, ['plan']); return actStats_(req.all ? '' : String(req.unitCode || '')); },
  monthView: (req, u) => { need_(u, ['plan', 'admin', 'asec', 'sec']); return monthView_(Number(req.fy), Number(req.m)); },
  monthConfirm: (req, u) => { need_(u, ['plan']); return monthConfirm_(Number(req.fy), Number(req.m), u); },
  syncPlan: (req, u) => { need_(u, ['plan']); return syncPlan(); },
  adminList: (req, u) => { need_(u, []); return adminList_(req.sheet); },
  adminSave: (req, u) => { need_(u, []); return adminSave_(req.sheet, req.orig, req.row || {}, u); },
  adminDelete: (req, u) => { need_(u, []); return adminDelete_(req.sheet, req.key, u); },
  adminImport: (req, u) => { need_(u, []); return adminImport_(req.sheet, req.rows || [], u); },
  advance: (req, u) => advance_(req, u),
  cancel: (req, u) => cancel_(req, u),
  spares: () => ({ list: rows_('Spares'), use: rows_('SpareUse').filter(r => !r.reportedAt).reverse() }),
  spareReceive: (req, u) => {
    need_(u, ['tech', 'supply']);
    const sh = sheet_('Spares'), data = rows_('Spares');
    const i = data.findIndex(r => r.name === req.name);
    const q = Math.max(0, Number(req.qty) || 0);
    if (i < 0) {
      if (!req.name) throw new Error('ใส่ชื่อรายการ');
      sh.appendRow([req.name, q, Number(req.min) || 0, req.unit || '']);
    } else {
      sh.getRange(i + 2, 2).setValue(Number(data[i].qty) + q);
      invalidate_('Spares');
      if (req.min !== undefined && req.min !== '') sh.getRange(i + 2, 3).setValue(Number(req.min));
    }
    invalidate_('Spares');
    log_(u.username, 'spareReceive', req.name + ' +' + q);
    return true;
  },
  useReported: (req, u) => {
    need_(u, ['tech', 'supply']);
    const sh = sheet_('SpareUse'), data = rows_('SpareUse'), now = new Date();
    data.forEach((r, i) => { if (!r.reportedAt) sh.getRange(i + 2, 6).setValue(now); });
    log_(u.username, 'useReported', '');
    return true;
  },
  dash: (req, u) => {
    need_(u, ['admin', 'asec', 'sec', 'plan']);
    const c = CacheService.getScriptCache(), hit = c.get('dash:' + dataVer_());
    if (hit) return JSON.parse(hit);
    const d = dash_();
    try { c.put('dash:' + dataVer_(), JSON.stringify(d), 120); } catch (e) {}
    return d;
  },
  qrList: (req, u) => { need_(u, []); return { assets: rows_('Assets'), rooms: rows_('Rooms') }; },
  attachPdf: (req, u) => {
    need_(u, ['supply']);
    const t = findTicket_(req.id);
    if (!t) throw new Error('ไม่พบเลขงาน');
    const url = saveFile_(req.file, req.id + '-เอกสาร.pdf', 'application/pdf');
    setTicket_(req.id, { pdfUrl: url });
    log_(u.username, 'attachPdf', req.id);
    return url;
  }
};

// ---------- แจ้งซ่อม ----------
function submit_(req) {
  const unit = unitName_(String(req.unit || '').trim());
  const what = String(req.what || '').trim();
  if (!unit) throw new Error('เลือกหน่วยงาน');
  if (!what) throw new Error('บอกว่าอะไรเสีย');
  if (!req.cat) throw new Error('เลือกอาการ');
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  let id;
  try {
    id = nextId_();
    const now = new Date();
    let photoUrl = '';
    if (req.photo) photoUrl = saveFile_(req.photo, id + '-รูปแจ้งซ่อม.jpg', 'image/jpeg');
    appendObj_('Tickets', {
      id, createdAt: now, unit, unitCode: unitCode_(unit), room: clip_(req.room, 200), area: clip_(req.area || req.room, 120), assetNo: clip_(req.assetNo, 60), what: clip_(what, 200),
      cat: clip_(req.cat, 60), detail: clip_(req.detail, 1000), reporter: clip_(req.reporter, 100),
      tel: clip_(req.tel, 30), urgent: !!req.urgent, track: '', step: 1, kind: '', techResult: '',
      total: 0, stepAt: now, closedAt: '', photoUrl, budgetNote: '', pdfUrl: ''
    });
    appendObj_('History', { ticketId: id, at: now, step: 0, stepName: 'แจ้งซ่อม', by: clip_(req.reporter || 'ผู้แจ้ง', 100), action: 'submit', note: '' });
  } finally { lock.releaseLock(); }
  if (req.urgent) notifyStep_(findTicket_(id), 1, '🔴 เร่งด่วน');
  return { id };
}

function nextId_() {
  const beYY = String(new Date().getFullYear() + 543).slice(-2);
  const sh = sheet_('Config'), data = sh.getDataRange().getValues();
  let rY = -1, rS = -1;
  data.forEach((r, i) => { if (r[0] === 'seqYear') rY = i + 1; if (r[0] === 'seq') rS = i + 1; });
  let seq = Number(sh.getRange(rS, 2).getValue()) || 0;
  if (Number(String(sh.getRange(rY, 2).getValue()).replace(/^'/, '')) !== Number(beYY)) { seq = 0; sh.getRange(rY, 2).setValue(Number(beYY)); }
  seq++;
  sh.getRange(rS, 2).setValue(seq);
  invalidate_('Config');
  return 'RQ' + beYY + '-' + ('000' + seq).slice(-4);
}

// ---------- ช่างลงผลตรวจ ----------
function techResult_(req, u) {
  const t = findTicket_(req.id);
  if (!t) throw new Error('ไม่พบเลขงาน');
  if (Number(t.step) !== 1 || t.track) throw new Error('ใบนี้ลงผลตรวจไปแล้ว');
  if (!canAct_(u, t).includes('act')) throw new Error('บทบาทของคุณลงผลตรวจไม่ได้');
  const now = new Date(), mode = req.mode;
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    if (mode === 'A') {
      const sh = sheet_('Spares'), sp = rows_('Spares');
      (req.spares || []).forEach(x => {
        const i = sp.findIndex(r => r.name === x.name), q = Number(x.qty) || 0;
        if (i < 0 || q <= 0) return;
        if (Number(sp[i].qty) < q) throw new Error(x.name + ' เหลือไม่พอ');
        sh.getRange(i + 2, 2).setValue(Number(sp[i].qty) - q);
        sp[i].qty = Number(sp[i].qty) - q;
        invalidate_('Spares');
        appendObj_('SpareUse', { at: now, ticketId: t.id, name: x.name, qty: q, by: u.name, reportedAt: '' });
      });
      setTicket_(t.id, { track: 'A', step: 2, techResult: clip_(req.result, 500), stepAt: now, closedAt: now });
      hist_(t.id, 1, 'ช่างตรวจ', u.name, 'fixA', clip_(req.result, 500));
    } else if (mode === 'B') {
      const items = (req.items || []).filter(i => String(i.name || '').trim())
        .map(i => ({ name: clip_(i.name, 200), qty: Number(i.qty) || 1, price: Number(i.price) || 0 }));
      if (!items.length) throw new Error('ใส่รายการอย่างน้อย 1 รายการ');
      items.forEach(i => appendObj_('Items', { ticketId: t.id, name: i.name, qty: i.qty, price: i.price }));
      const total = items.reduce((a, i) => a + i.qty * i.price, 0);
      setTicket_(t.id, { track: 'B', step: 2, kind: req.kind === 'จ้าง' ? 'จ้าง' : 'ซื้อ', techResult: clip_(req.result, 500),
                         total, urgent: !!req.urgent || t.urgent === true || t.urgent === 'TRUE', stepAt: now });
      hist_(t.id, 1, 'ช่างตรวจ', u.name, 'needBuy', clip_(req.result, 500));
    } else if (mode === 'D') {
      setTicket_(t.id, { track: 'D', step: 2, techResult: clip_(req.result, 500), stepAt: now, closedAt: now });
      hist_(t.id, 1, 'ช่างตรวจ', u.name, 'writeOff', clip_(req.result, 500));
    } else throw new Error('ไม่รู้จักผลตรวจ');
  } finally { lock.releaseLock(); }
  log_(u.username, 'techResult', t.id + ' ' + mode);
  const nt = findTicket_(t.id);
  if (mode === 'B') notifyStep_(nt, 2);
  if (mode === 'D') notifyRoles_(['admin', 'dir'], nt, 'ช่างเสนอจำหน่าย/ขอทดแทน');
  return publicTicket_(nt);
}

// ---------- เลื่อนขั้น (ยุทธ / พัสดุ / หัวหน้าช่าง / พ่อบ้าน / ผอ. / จัดซื้อ / ช่างซ่อม) ----------
function advance_(req, u) {
  const t = findTicket_(req.id);
  if (!t) throw new Error('ไม่พบเลขงาน');
  if (t.track !== 'B') throw new Error('ใบนี้ไม่ได้อยู่ในขั้นตอนจัดซื้อ');
  const s = Number(t.step);
  if (s < 2 || s > 8) throw new Error('ใบนี้เสร็จแล้ว');
  const can = canAct_(u, t);
  if (!can.length) throw new Error('ขั้นนี้ (' + STEPS.B[s] + ') ไม่ใช่หน้าที่ของคุณ');
  let note = clip_(req.note, 500);
  const patch = {};
  let ledger = null;
  if (s === 2 && can.includes('act')) {
    if (req.decision === 'out') {
      if (!note) throw new Error('ระบุแหล่งเงิน/เหตุผล กรณีนอกแผน');
      patch.budgetNote = 'นอกแผน: ' + note;
      patch.actCode = ''; patch.actName = '';
    } else {
      const act = rows_('PlanActs').find(a => String(a.actCode) === String(req.actCode || ''));
      if (!act) throw new Error('เลือกกิจกรรมในแผนเงินบำรุงก่อน');
      patch.actCode = act.actCode; patch.actName = act.actName;
      patch.budgetNote = 'อยู่ในแผน กิจกรรม ' + act.actCode + ' ' + act.actName;
      ledger = { kind: 'reserve', act };
    }
    note = patch.budgetNote;
  }
  if (s === 7 && can.includes('act')) {
    const amt = Number(req.actual);
    if (!(amt > 0)) throw new Error('ใส่ยอดจ่ายจริงตามใบเสร็จ/ใบส่งของ');
    const paid = req.paidDate ? new Date(req.paidDate) : new Date();
    if (isNaN(paid)) throw new Error('วันที่จ่ายไม่ถูกต้อง');
    patch.actual = amt;
    ledger = { kind: 'actual', amt, paid };
    note = 'จ่ายจริง ' + amt.toLocaleString() + ' บาท' + (note ? ' · ' + note : '');
  }
  const action = can.includes('act') ? 'advance' : 'receive';
  if (action === 'receive') note = 'โต๊ะก่อนหน้าไม่ได้กด — สแกนรับโดย ' + u.name + (note ? ' · ' + note : '');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const cur = findTicket_(t.id);
    if (Number(cur.step) !== s) throw new Error('ใบนี้มีคนกดไปแล้ว รีเฟรชหน้าจอ');
    const now = new Date();
    patch.step = s + 1; patch.stepAt = now;
    if (s + 1 === 9) patch.closedAt = now;
    if (ledger && ledger.kind === 'reserve') {
      appendObj_('Ledger', { id: Utilities.getUuid(), ticketId: t.id, unitCode: ledger.act.unitCode, actCode: ledger.act.actCode,
        actName: ledger.act.actName, status: 'reserve', estAmount: Number(t.total) || 0, actualAmount: '', fy: '', fyMonth: '',
        paidDate: '', at: now, by: u.name, note: '', confirmedAt: '' });
    }
    if (ledger && ledger.kind === 'actual') postActual_(t, ledger.amt, ledger.paid, u);
    setTicket_(t.id, patch);
    hist_(t.id, s, STEPS.B[s], u.name, action, note);
  } finally { lock.releaseLock(); }
  log_(u.username, action, t.id + ' step ' + s);
  const nt = findTicket_(t.id);
  if (s + 1 <= 8) notifyStep_(nt, s + 1);
  return publicTicket_(nt);
}

// ---------- ไม่อนุมัติ / ยกเลิกใบ (ผอ., sys · เลขา ผอ. เฉพาะขั้น ผอ. อนุมัติ) ----------
function canCancel_(u, t) {
  if (isDone_(t)) return false;
  if (rows_('Ledger').some(l => l.ticketId === t.id && l.status === 'actual')) return false;   // จ่ายจริงแล้ว
  if (u.role === 'dir' || u.role === 'sys') return true;
  return u.role === 'sec' && t.track === 'B' && Number(t.step) === 6;
}
function cancel_(req, u) {
  const t = findTicket_(req.id);
  if (!t) throw new Error('ไม่พบเลขงาน');
  if (isDone_(t)) throw new Error('ใบนี้ปิดไปแล้ว');
  if (!canCancel_(u, t)) throw new Error(rows_('Ledger').some(l => l.ticketId === t.id && l.status === 'actual') ? 'จ่ายเงินจริงแล้ว ยกเลิกไม่ได้' : 'คุณยกเลิกใบนี้ไม่ได้');
  const reason = clip_(req.reason, 500);
  if (!reason) throw new Error('ใส่เหตุผล');
  const label = req.kind === 'reject' ? 'ไม่อนุมัติ' : 'ยกเลิก';
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  let freed = 0;
  try {
    const now = new Date(), s = Number(t.step);
    // คืนงบที่จองไว้
    const sh = sheet_('Ledger'), L = rows_('Ledger'), c = SHEETS.Ledger;
    L.forEach((l, i) => { if (l.ticketId === t.id && l.status === 'reserve') {
      sh.getRange(i + 2, c.indexOf('status') + 1).setValue('cancel');
      sh.getRange(i + 2, c.indexOf('note') + 1).setValue(label + ': ' + reason);
      freed += num_(l.estAmount); } });
    invalidate_('Ledger');
    setTicket_(t.id, { cancelled: label, cancelReason: reason, closedAt: now, stepAt: now });
    hist_(t.id, s, label, u.name, req.kind === 'reject' ? 'reject' : 'cancel', reason + (freed ? ' · คืนงบที่จอง ' + freed.toLocaleString() + ' บาท' : ''));
  } finally { lock.releaseLock(); }
  log_(u.username, 'cancel', t.id + ' ' + label);
  const nt = findTicket_(t.id);
  rows_('Users').filter(x => truthy_(x.active) && x.tgChatId && (x.role === 'admin' ||
    (x.role === 'head' && unitCodeAny_(x.unit) === codeOf_(nt))))
    .forEach(x => sendTelegram_(x.tgChatId, `RepairDesk ${nt.id}\n${nt.what} (${nt.unit})\n${label}: ${reason}` + link_(nt.id)));
  return Object.assign(publicTicket_(nt), { freed });
}

// u ทำอะไรกับใบนี้ได้บ้าง: 'act' = ทำขั้นปัจจุบัน, 'receive' = โต๊ะถัดไปสแกนรับแทน
function canAct_(u, t) {
  if (isDone_(t)) return [];
  const s = Number(t.step);
  if (s === 1 && t.track) return [];
  if (s >= 2 && t.track !== 'B') return [];
  const out = [];
  if (roleFits_(u, s, t)) out.push('act');
  else if (DOC_STEPS.includes(s) && s + 1 <= 8 && roleFits_(u, s + 1, t)) out.push('receive');
  return out;
}
function roleFits_(u, s, t) {
  if (u.role === 'sys' || u.role === 'dir') return true;
  const roles = STEP_ROLE[s] || [];
  if (!roles.includes(u.role)) return false;
  if (u.role === 'head') return unitCodeAny_(u.unit) ? unitCodeAny_(u.unit) === codeOf_(t) : unitName_(u.unit) === t.unit;
  return true;
}
function isDone_(t) {
  if (t.cancelled) return true;
  const tr = t.track;
  if (!tr) return false;
  return Number(t.step) >= STEPS[tr].length - 1;
}

// ---------- หน่วยงาน (ใช้ได้ทั้งรหัสหรือชื่อ) ----------
function unitRec_(v) {
  const x = String(v || '').trim();
  if (!x) return null;
  return rows_('Units').find(r => String(r.code).trim() === x) || rows_('Units').find(r => r.unit === x) || null;
}
function unitName_(v) { const r = unitRec_(v); return r ? r.unit : String(v || '').trim(); }
function unitCodeAny_(v) { const r = unitRec_(v); return r ? String(r.code || '').trim() : ''; }
function unitCode_(unit) { return unitCodeAny_(unit); }
function areaOf_(t) { return String(t.area || t.room || '').trim() || 'ไม่ระบุพื้นที่'; }
function codeOf_(t) { return String(t.unitCode || '').trim() || unitCode_(t.unit); }

// ---------- ปีงบ / เดือนงบ (m1 = ต.ค.) ----------
const FY_MONTHS = ['', 'ต.ค.', 'พ.ย.', 'ธ.ค.', 'ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.'];
function fyOf_(d) { d = new Date(d); return d.getFullYear() + 543 + (d.getMonth() >= 9 ? 1 : 0); }
function fyMonthOf_(d) { d = new Date(d); return (d.getMonth() + 3) % 12 + 1; }

// ---------- เชื่อมไฟล์ PlanFinn2570 (ระบบติดตามแผนเงินบำรุง) ----------
// หัวคอลัมน์ในไฟล์แผน — ถ้าไฟล์แผนเปลี่ยนชื่อหัวคอลัมน์ ให้แก้ตรงนี้ที่เดียว
const PLAN_COL = {
  unitCode: 'รหัสหน่วยงาน', unitName: 'ชื่อหน่วยงาน',                               // ชีต Units
  planId: 'plan_id', unit: 'หน่วยงาน', actCode: 'รหัสกิจกรรม', actName: 'กิจกรรม',   // ชีต Plan
  category: 'ประเภท', amount: 'งบทั้งปี', monthPrefix: 'แผน ',                        // แผน ต.ค. … แผน ก.ย.
  aMonth: 'เดือน(1-12)', aUsed: 'ใช้จริง', aStatus: 'สถานะ', aNote: 'หมายเหตุ', aBy: 'ผู้บันทึก', aAt: 'แก้ไขล่าสุด',  // ชีต Actual
  oId: 'id', oMonth: 'เดือน(1-12)', oUnit: 'หน่วยงาน', oItem: 'รายการ', oAmt: 'จำนวนเงิน', oWhy: 'เหตุผล',
  oBy: 'ผู้บันทึก', oAt: 'บันทึกเมื่อ', oStatus: 'สถานะ'                                 // ชีต OffPlan
};
const RD_MARK = /\s*\[RepairDesk[^\]]*\]/g;
function num_(v) { return Number(String(v === undefined ? '' : v).replace(/,/g, '')) || 0; }
function planBook_() {
  const id = String(cfg_('planSheetId') || '').trim();
  if (!id) throw new Error('ยังไม่ได้ใส่ planSheetId ในชีต Config');
  return SpreadsheetApp.openById(id);
}
function planTab_(book, key, def) {
  const name = cfg_(key) || def, sh = book.getSheetByName(name);
  if (!sh) throw new Error('ไม่พบชีต ' + name + ' ในไฟล์แผน');
  return sh;
}
function readTab_(sh) {
  const v = sh.getDataRange().getValues(), h = v.shift().map(x => String(x).trim());
  return { head: h, rows: v.map(r => { const o = {}; h.forEach((k, i) => o[k] = r[i]); return o; }) };
}

// ซิงก์ (อ่านอย่างเดียว): หน่วยงาน, กิจกรรม + แผนรายเดือน, และยอดใช้จริงสะสมจากชีต Actual
function syncPlan() {
  const book = planBook_(), C = PLAN_COL;
  const units = readTab_(planTab_(book, 'planUnitTab', 'Units')).rows.filter(r => String(r[C.unitCode]).trim());
  const plan = readTab_(planTab_(book, 'planActTab', 'Plan')).rows.filter(r => String(r[C.planId]).trim());
  const actual = readTab_(planTab_(book, 'planActualTab', 'Actual')).rows;
  const used = {};
  actual.forEach(a => { const k = String(a[C.planId]).trim(); used[k] = (used[k] || 0) + num_(a[C.aUsed]); });
  const now = new Date();
  const us = sheet_('Units');
  if (us.getLastRow() > 1) us.getRange(2, 1, us.getLastRow() - 1, us.getLastColumn()).clearContent();
  if (units.length) us.getRange(2, 1, units.length, 2).setValues(units.map(r => [String(r[C.unitCode]).trim(), String(r[C.unitName]).trim()]));
  invalidate_('Units');
  const ps = sheet_('PlanActs'), cols = SHEETS.PlanActs;
  if (ps.getLastRow() > 1) ps.getRange(2, 1, ps.getLastRow() - 1, cols.length).clearContent();
  const out = plan.map(r => {
    const pid = String(r[C.planId]).trim();
    const o = { planId: pid, unitCode: String(r[C.unit]).trim(), actCode: String(r[C.actCode]).trim(), actName: String(r[C.actName]).trim(),
                category: String(r[C.category] || '').trim(), amount: num_(r[C.amount]), usedPlan: used[pid] || 0, syncedAt: now };
    for (let m = 1; m <= 12; m++) o['m' + m] = num_(r[C.monthPrefix + FY_MONTHS[m]] !== undefined ? r[C.monthPrefix + FY_MONTHS[m]] : r[C.monthPrefix + FY_MONTHS[m].replace(/\.$/, '')]);
    return cols.map(k => o[k] === undefined ? '' : o[k]);
  });
  if (out.length) ps.getRange(2, 1, out.length, cols.length).setValues(out);
  invalidate_('PlanActs');
  log_('system', 'syncPlan', units.length + ' หน่วยงาน ' + plan.length + ' กิจกรรม');
  return { units: units.length, acts: plan.length, at: now.toISOString() };
}

// สถานะงบรายกิจกรรม: คงเหลือ = งบทั้งปี − ใช้จริงในไฟล์แผน − ยอดซ่อมที่จ่ายแล้วแต่ยังไม่ยืนยัน − ยอดจอง
function actStats_(unitCode) {
  const fy = Number(cfg_('planFY')) || fyOf_(new Date()), mNow = fyMonthOf_(new Date());
  const L = rows_('Ledger');
  return rows_('PlanActs').filter(a => !unitCode || String(a.unitCode) === unitCode).map(a => {
    const mine = L.filter(l => String(l.actCode) === String(a.actCode));
    const rdActual = mine.filter(l => l.status === 'actual' && Number(l.fy) === fy);
    const pending = rdActual.filter(l => !l.confirmedAt).reduce((s, l) => s + num_(l.actualAmount), 0);
    const reserved = mine.filter(l => l.status === 'reserve').reduce((s, l) => s + num_(l.estAmount), 0);
    const usedPlan = num_(a.usedPlan);
    let planToDate = 0; for (let m = 1; m <= mNow; m++) planToDate += num_(a['m' + m]);
    return { planId: a.planId, unitCode: a.unitCode, actCode: a.actCode, actName: a.actName, category: a.category,
             amount: num_(a.amount), planThisMonth: num_(a['m' + mNow]), planToDate,
             actual: usedPlan + pending, usedPlan, pending, reserved,
             remaining: num_(a.amount) - usedPlan - pending - reserved };
  });
}

// ตัดงบจริง: เปลี่ยนรายการจองของใบนี้เป็นยอดจริง (นอกแผน = สร้างรายการใหม่ไม่มีรหัสกิจกรรม)
function postActual_(t, amt, paid, u) {
  const sh = sheet_('Ledger'), L = rows_('Ledger'), c = SHEETS.Ledger;
  const fy = fyOf_(paid), m = fyMonthOf_(paid);
  const closed = rows_('MonthClose').some(r => Number(r.fy) === fy && Number(r.fyMonth) === m);
  const note = closed ? 'เดือนนี้ยืนยันยอดไปแล้ว — รอยืนยันซ้ำ' : '';
  const i = L.findIndex(l => l.ticketId === t.id && l.status === 'reserve');
  if (i >= 0) {
    const set = (k, v) => sh.getRange(i + 2, c.indexOf(k) + 1).setValue(v);
    set('status', 'actual'); set('actualAmount', amt); set('fy', fy); set('fyMonth', m);
    set('paidDate', paid); set('by', u.name); set('note', note);
    invalidate_('Ledger');
  } else {
    appendObj_('Ledger', { id: Utilities.getUuid(), ticketId: t.id, unitCode: codeOf_(t), actCode: '', actName: 'นอกแผน',
      status: 'actual', estAmount: Number(t.total) || 0, actualAmount: amt, fy, fyMonth: m, paidDate: paid,
      at: new Date(), by: u.name, note: [t.budgetNote, note].filter(String).join(' · '), confirmedAt: '' });
  }
}

// ---------- ยืนยันยอดรายเดือน ----------
function monthView_(fy, m) {
  if (!fy || !(m >= 1 && m <= 12)) throw new Error('เลือกปีงบและเดือน');
  const L = rows_('Ledger').filter(l => l.status === 'actual' && Number(l.fy) === fy && Number(l.fyMonth) === m);
  const acts = {}; rows_('PlanActs').forEach(a => acts[a.actCode] = a);
  const T = {}; rows_('Tickets').forEach(t => T[t.id] = t);
  const g = {};
  L.forEach(l => {
    const off = !l.actCode;
    const k = off ? 'OFF|' + l.ticketId : l.actCode;
    const a = acts[l.actCode];
    g[k] = g[k] || { unitCode: l.unitCode, actCode: l.actCode, actName: off ? 'นอกแผน: ' + ((T[l.ticketId] || {}).what || '') : l.actName,
                     planId: a ? a.planId : '', planMonth: a ? num_(a['m' + m]) : 0, amount: 0, tickets: [], note: off ? l.note : '' };
    g[k].amount += num_(l.actualAmount);
    g[k].tickets.push({ id: l.ticketId, amount: num_(l.actualAmount), paidDate: iso_(l.paidDate), late: /ยืนยันยอดไปแล้ว/.test(l.note) });
  });
  const close = rows_('MonthClose').filter(r => Number(r.fy) === fy && Number(r.fyMonth) === m);
  return { fy, m, monthName: FY_MONTHS[m], rows: Object.values(g).sort((a, b) => String(a.actCode || 'zz').localeCompare(String(b.actCode || 'zz'))),
           total: L.reduce((s, l) => s + num_(l.actualAmount), 0),
           confirmed: close.length ? { by: close[0].confirmedBy, at: iso_(close[0].confirmedAt), total: close.reduce((s, r) => s + num_(r.amount), 0) } : null,
           reservedOpen: rows_('Ledger').filter(l => l.status === 'reserve').length,
           writeBack: truthy_(cfg_('planWriteBack')) && !!cfg_('planSheetId') };
}
function monthConfirm_(fy, m, u) {
  const v = monthView_(fy, m), now = new Date();
  const planFY = Number(cfg_('planFY')) || 0;
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  let wrote = null;
  try {
    // ยอดที่เคยเขียนลงไฟล์แผนของเดือนนี้ (ใช้คำนวณส่วนต่างตอนยืนยันซ้ำ)
    const prev = {};
    rows_('MonthClose').filter(r => Number(r.fy) === fy && Number(r.fyMonth) === m && r.planId)
      .forEach(r => prev[r.planId] = (prev[r.planId] || 0) + num_(r.posted));
    if (v.writeBack) {
      if (planFY && fy !== planFY) throw new Error('ไฟล์แผนที่เชื่อมเป็นปีงบ ' + planFY + ' — ยืนยันปีงบ ' + fy + ' ไม่ได้');
      wrote = writeBack_(fy, m, v, u, now, prev);
    }
    const mc = sheet_('MonthClose'), old = mc.getDataRange().getValues();
    for (let i = old.length - 1; i >= 1; i--) if (Number(old[i][0]) === fy && Number(old[i][1]) === m) mc.deleteRow(i + 1);
    invalidate_('MonthClose');
    v.rows.forEach(r => appendObj_('MonthClose', { fy, fyMonth: m, unitCode: r.unitCode, actCode: r.actCode, actName: r.actName,
      planId: r.planId, amount: r.amount, posted: v.writeBack && r.planId ? r.amount : 0,
      tickets: r.tickets.map(x => x.id).join(', '), confirmedBy: u.name, confirmedAt: now }));
    if (!v.rows.length) appendObj_('MonthClose', { fy, fyMonth: m, unitCode: '', actCode: '', actName: 'ไม่มีรายจ่ายซ่อม', planId: '', amount: 0, posted: 0, tickets: '', confirmedBy: u.name, confirmedAt: now });
    const sh = sheet_('Ledger'), L = rows_('Ledger'), c = SHEETS.Ledger;
    L.forEach((l, i) => {
      if (l.status === 'actual' && Number(l.fy) === fy && Number(l.fyMonth) === m) {
        sh.getRange(i + 2, c.indexOf('confirmedAt') + 1).setValue(now);
        if (/ยืนยันยอดไปแล้ว/.test(l.note)) sh.getRange(i + 2, c.indexOf('note') + 1).setValue('');
      }
    });
    invalidate_('Ledger');
  } finally { lock.releaseLock(); }
  if (v.writeBack) { try { syncPlan(); } catch (e) { Logger.log(e); } }
  log_(u.username, 'monthConfirm', fy + '/' + m + ' ' + v.total);
  return { total: v.total, rows: v.rows.length, wroteBack: !!wrote, actual: wrote ? wrote.actual : 0, offPlan: wrote ? wrote.off : 0 };
}

// เขียนลงไฟล์แผน:
//  - ในแผน → ชีต Actual (plan_id + เดือน) บวกเฉพาะส่วนต่างจากที่ RepairDesk เคยเขียน ไม่ทับยอดที่งานยุทธศาสตร์ลงเอง
//  - นอกแผน → ชีต OffPlan (id ขึ้นต้น RD-) ลบของเดือนนี้แล้วเขียนใหม่
function writeBack_(fy, m, v, u, now, prev) {
  const book = planBook_(), C = PLAN_COL;
  const ash = planTab_(book, 'planActualTab', 'Actual'), A = readTab_(ash), ai = k => A.head.indexOf(C[k]);
  ['planId', 'aMonth', 'aUsed', 'aStatus', 'aNote', 'aBy', 'aAt'].forEach(k => { if (ai(k) < 0) throw new Error('ชีต Actual ไม่มีคอลัมน์ ' + C[k]); });
  const want = {};
  v.rows.filter(r => r.planId).forEach(r => want[r.planId] = { amt: (want[r.planId] ? want[r.planId].amt : 0) + r.amount, ids: r.tickets.map(x => x.id) });
  const keys = Array.from(new Set(Object.keys(want).concat(Object.keys(prev))));
  let nA = 0;
  keys.forEach(pid => {
    const newAmt = want[pid] ? want[pid].amt : 0, delta = newAmt - (prev[pid] || 0);
    const mark = newAmt ? ' [RepairDesk ' + newAmt.toLocaleString() + ' บ.: ' + want[pid].ids.join(', ') + ']' : '';
    const idx = A.rows.findIndex(r => String(r[C.planId]).trim() === pid && Number(r[C.aMonth]) === m);
    if (idx >= 0) {
      const row = idx + 2, cur = num_(A.rows[idx][C.aUsed]);
      ash.getRange(row, ai('aUsed') + 1).setValue(cur + delta);
      ash.getRange(row, ai('aNote') + 1).setValue(String(A.rows[idx][C.aNote] || '').replace(RD_MARK, '') + mark);
      ash.getRange(row, ai('aAt') + 1).setValue(now);
      nA++;
    } else if (newAmt) {
      const r = new Array(A.head.length).fill('');
      r[ai('planId')] = pid; r[ai('aMonth')] = m; r[ai('aUsed')] = newAmt; r[ai('aStatus')] = 'ดำเนินการแล้ว';
      r[ai('aNote')] = mark.trim(); r[ai('aBy')] = 'RepairDesk/' + u.name; r[ai('aAt')] = now;
      ash.appendRow(r); nA++;
    }
  });
  const osh = planTab_(book, 'planOffTab', 'OffPlan'), O = readTab_(osh), oi = k => O.head.indexOf(C[k]);
  const pre = 'RD-' + fy + '-' + m + '-';
  for (let i = O.rows.length - 1; i >= 0; i--) if (String(O.rows[i][C.oId]).indexOf(pre) === 0) osh.deleteRow(i + 2);
  let nO = 0;
  v.rows.filter(r => !r.actCode).forEach(r => r.tickets.forEach(x => {
    const row = new Array(O.head.length).fill('');
    const put = (k, val) => { if (oi(k) >= 0) row[oi(k)] = val; };
    put('oId', pre + x.id); put('oMonth', m); put('oUnit', r.unitCode); put('oItem', 'งานซ่อม ' + x.id + ' ' + r.actName.replace(/^นอกแผน: /, ''));
    put('oAmt', x.amount); put('oWhy', r.note || 'นอกแผน (RepairDesk)'); put('oBy', 'RepairDesk/' + u.name); put('oAt', now); put('oStatus', 'ยืนยันแล้ว');
    osh.appendRow(row); nO++;
  }));
  return { actual: nA, off: nO };
}

// ---------- ผู้ดูแลระบบ: แก้ข้อมูลหลักผ่านหน้าเว็บ (เฉพาะ sys / ผอ.) ----------
const ADMIN = {
  Users:  { key: 'email', fields: ['email', 'name', 'role', 'unit', 'active', 'tgChatId'] },
  Assets: { key: 'assetNo', fields: ['assetNo', 'name', 'unit', 'room'] },
  Rooms:  { key: 'code', fields: ['code', 'unit', 'room'] },
  Spares: { key: 'name', fields: ['name', 'qty', 'min', 'unit'] },
  Config: { key: 'key', fields: ['value'], noAdd: true, noDelete: true, hide: ['seq', 'seqYear', 'folderId'] }
};
function adminDef_(sheet) { const d = ADMIN[sheet]; if (!d) throw new Error('แก้ชีตนี้ผ่านเว็บไม่ได้'); return d; }
function adminTable_(sheet) {
  const sh = sheet_(sheet), v = sh.getDataRange().getValues(), head = v.shift().map(String);
  return { sh, head, rows: v.map((r, i) => ({ r, i: i + 2 })).filter(x => x.r.some(c => c !== '')) };
}
function adminList_(sheet) {
  if (sheet === 'Config') ensureCfg_();
  const d = adminDef_(sheet), t = adminTable_(sheet), ki = t.head.indexOf(d.key);
  const rows = t.rows.filter(x => !(d.hide || []).includes(String(x.r[ki])))
    .map(x => { const o = {}; t.head.forEach((h, j) => { if (!/Hash$|^salt$/.test(h)) o[h] = x.r[j] instanceof Date ? x.r[j].toISOString() : x.r[j]; }); return o; });
  return { sheet, key: d.key, fields: d.fields, noAdd: !!d.noAdd, noDelete: !!d.noDelete, rows, me: myEmail_() };
}
function adminClean_(sheet, row) {
  const d = ADMIN[sheet], o = {};
  d.fields.forEach(f => { if (row[f] !== undefined) o[f] = typeof row[f] === 'string' ? row[f].trim() : row[f]; });
  if (sheet === 'Users') {
    o.email = String(o.email || '').toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(o.email)) throw new Error('อีเมลไม่ถูกต้อง: ' + (row.email || ''));
    if (!ROLE_NAME[o.role]) throw new Error('บทบาทไม่ถูกต้อง: ' + (row.role || ''));
    if (!o.name) throw new Error('ใส่ชื่อ');
    if (o.role === 'head' && !unitRec_(o.unit)) throw new Error('หัวหน้างานต้องเลือกหน่วยงาน');
    if (o.unit) o.unit = unitCodeAny_(o.unit) || o.unit;
    o.active = o.active === undefined ? true : truthy_(o.active);
  }
  if (sheet === 'Assets' || sheet === 'Rooms') {
    if (!o[d.key]) throw new Error('ใส่' + (sheet === 'Assets' ? 'เลขครุภัณฑ์' : 'รหัสจุด QR'));
    if (!unitRec_(o.unit)) throw new Error('ไม่พบหน่วยงาน ' + (o.unit || '') + ' (ใช้รหัสหรือชื่อตามไฟล์แผน)');
    o.unit = unitCodeAny_(o.unit) || o.unit;
    if (sheet === 'Rooms') { o.code = String(o.code).toUpperCase(); if (!o.room) throw new Error('ใส่ชื่อพื้นที่'); }
  }
  if (sheet === 'Spares') {
    if (!o.name) throw new Error('ใส่ชื่อรายการ');
    ['qty', 'min'].forEach(k => { if (o[k] !== undefined) { o[k] = Number(o[k]); if (!(o[k] >= 0)) throw new Error(k + ' ต้องเป็นตัวเลข'); } });
  }
  return o;
}
function adminSave_(sheet, orig, row, u) {
  const d = adminDef_(sheet), lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const o = adminClean_(sheet, row), t = adminTable_(sheet), ki = t.head.indexOf(d.key);
    const norm = v => String(v).trim().toLowerCase();
    const find = k => t.rows.find(x => norm(x.r[ki]) === norm(k));
    let target = null;
    if (orig !== undefined && orig !== null && orig !== '') { target = find(orig); if (!target) throw new Error('ไม่พบรายการเดิม (อาจถูกแก้ไปแล้ว) — รีเฟรช'); }
    else if (d.noAdd) throw new Error('เพิ่มรายการในชีตนี้ไม่ได้');
    if (o[d.key] !== undefined) { const dup = find(o[d.key]); if (dup && dup !== target) throw new Error('มี "' + o[d.key] + '" อยู่แล้ว'); }
    if (sheet === 'Users' && target && norm(target.r[ki]) === norm(u.email) && (!o.active || !['sys', 'dir'].includes(o.role)))
      throw new Error('แก้สิทธิ์ของตัวเองจนเข้าเมนูผู้ดูแลไม่ได้ — ให้ผู้ดูแลอีกคนแก้');
    if (sheet === 'Config' && target && /^sla_\d$/.test(String(target.r[ki])) && !(Number(o.value) > 0)) throw new Error('จำนวนวันต้องมากกว่า 0');
    if (target) {
      Object.keys(o).forEach(k => { const c = t.head.indexOf(k); if (c >= 0) t.sh.getRange(target.i, c + 1).setValue(o[k]); });
    } else {
      t.sh.appendRow(t.head.map(h => o[h] === undefined ? '' : o[h]));
    }
    invalidate_(sheet);
  } finally { lock.releaseLock(); }
  log_(u.username, 'admin:' + sheet, (orig ? 'แก้ ' + orig : 'เพิ่ม ') + ' ' + JSON.stringify(row).slice(0, 300));
  return true;
}
function adminDelete_(sheet, key, u) {
  const d = adminDef_(sheet);
  if (d.noDelete) throw new Error('ลบรายการในชีตนี้ไม่ได้');
  if (sheet === 'Users' && String(key).toLowerCase() === String(u.email).toLowerCase()) throw new Error('ลบตัวเองไม่ได้');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const t = adminTable_(sheet), ki = t.head.indexOf(d.key);
    const x = t.rows.find(r => String(r.r[ki]).trim().toLowerCase() === String(key).trim().toLowerCase());
    if (!x) throw new Error('ไม่พบรายการ');
    t.sh.deleteRow(x.i);
    invalidate_(sheet);
  } finally { lock.releaseLock(); }
  log_(u.username, 'admin:' + sheet, 'ลบ ' + key);
  return true;
}
// นำเข้าหลายแถว (วางจาก Excel) — มีอยู่แล้วแก้ทับ ไม่มีเพิ่มใหม่
function adminImport_(sheet, rows, u) {
  const d = adminDef_(sheet);
  if (d.noAdd) throw new Error('นำเข้าชีตนี้ไม่ได้');
  if (rows.length > 2000) throw new Error('นำเข้าได้ครั้งละไม่เกิน 2,000 แถว');
  const clean = rows.map((r, i) => { try { return adminClean_(sheet, r); } catch (e) { throw new Error('แถว ' + (i + 1) + ': ' + e.message); } });
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  let add = 0, upd = 0;
  try {
    const t = adminTable_(sheet), ki = t.head.indexOf(d.key), idx = {};
    t.rows.forEach(x => idx[String(x.r[ki]).trim().toLowerCase()] = x);
    const news = [];
    clean.forEach(o => {
      const x = idx[String(o[d.key]).trim().toLowerCase()];
      if (sheet === 'Users' && x && String(o.email) === String(u.email).toLowerCase() && (!o.active || !['sys', 'dir'].includes(o.role))) return;
      if (x) { const row = x.r.slice(); Object.keys(o).forEach(k => { const c = t.head.indexOf(k); if (c >= 0) row[c] = o[k]; });
               t.sh.getRange(x.i, 1, 1, row.length).setValues([row]); upd++; }
      else { const row = t.head.map(h => o[h] === undefined ? '' : o[h]); news.push(row); idx[String(o[d.key]).trim().toLowerCase()] = { r: row }; }
    });
    if (news.length) t.sh.getRange(t.sh.getLastRow() + 1, 1, news.length, t.head.length).setValues(news);
    add = news.length;
    invalidate_(sheet);
  } finally { lock.releaseLock(); }
  log_(u.username, 'admin:import:' + sheet, 'เพิ่ม ' + add + ' แก้ ' + upd);
  return { add, upd };
}

// ---------- Dashboard ----------
function dash_() {
  const T = rows_('Tickets'), now = Date.now(), sla = sla_();
  const open = T.filter(t => !isDone_(t));
  const ageDays = t => Math.floor((now - new Date(t.stepAt).getTime()) / 864e5);
  const byStep = [];
  for (let s = 1; s <= 8; s++) {
    const l = open.filter(t => Number(t.step) === s && (s === 1 ? !t.track : t.track === 'B'));
    byStep.push({ step: s, name: STEPS.B[s], n: l.length, avg: l.length ? l.reduce((a, t) => a + ageDays(t), 0) / l.length : 0, sla: sla[s] });
  }
  const late = open.filter(t => ageDays(t) > (sla[Number(t.step)] || 99)).map(t => Object.assign(publicTicket_(t), { age: ageDays(t) }));
  const m0 = new Date(); m0.setDate(1); m0.setHours(0, 0, 0, 0);
  const doneMonth = T.filter(t => isDone_(t) && t.closedAt && new Date(t.closedAt) >= m0);
  const fast = doneMonth.filter(t => t.track === 'A');
  const avgA = fast.length ? fast.reduce((a, t) => a + (new Date(t.closedAt) - new Date(t.createdAt)) / 864e5, 0) / fast.length : null;
  // สรุปรายพื้นที่ (ปีงบปัจจุบัน)
  const fy = fyOf_(new Date()), A = {};
  T.filter(t => fyOf_(t.createdAt) === fy).forEach(t => {
    const k = codeOf_(t) + '|' + areaOf_(t);
    const a = A[k] = A[k] || { unitCode: codeOf_(t), unit: t.unit, area: areaOf_(t), total: 0, open: 0, late: 0, cats: {} };
    a.total++; if (!isDone_(t)) a.open++;
    if (!isDone_(t) && Math.floor((now - new Date(t.stepAt).getTime()) / 864e5) > (sla[Number(t.step)] || 99)) a.late++;
    a.cats[t.cat] = (a.cats[t.cat] || 0) + 1;
  });
  const byArea = Object.values(A).map(a => {
    const top = Object.keys(a.cats).sort((x, y) => a.cats[y] - a.cats[x])[0] || '';
    return { unitCode: a.unitCode, unit: a.unit, area: a.area, total: a.total, open: a.open, late: a.late, topCat: top, topCatN: a.cats[top] || 0 };
  }).sort((x, y) => y.total - x.total);
  const byUnit = {};
  open.forEach(t => { byUnit[t.unit] = (byUnit[t.unit] || 0) + 1; });
  const spares = rows_('Spares').filter(s => Number(s.qty) < Number(s.min));
  return { open: open.length, late, byStep, doneMonth: doneMonth.length, avgA, byUnit, byArea, fy, lowSpares: spares };
}

// แจ้งงานค้างรายวัน (ตั้ง trigger อัตโนมัติใน setup)
function checkOverdue() {
  const d = dash_(), chat = cfg_('tgExecChat');
  if (!chat) return;
  if (!d.late.length) { sendTelegram_(chat, 'RepairDesk: วันนี้ไม่มีงานค้างเกินกำหนด'); return; }
  const lines = d.late.slice(0, 20).map(t => `• ${t.id} ${t.what} — ค้างที่ ${t.stepName} ${t.age} วัน`);
  sendTelegram_(chat, `RepairDesk: งานค้างเกินกำหนด ${d.late.length} ใบ\n` + lines.join('\n') + link_(''));
}
function installTrigger_() {
  if (ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === 'checkOverdue')) return;
  ScriptApp.newTrigger('checkOverdue').timeBased().everyDays(1).atHour(8).create();
  ScriptApp.newTrigger('syncPlan').timeBased().everyDays(1).atHour(6).create();
}

// ---------- Telegram ----------
function notifyStep_(t, s, prefix) {
  const roles = (STEP_ROLE[s] || []);
  const users = rows_('Users').filter(u => truthy_(u.active) && u.tgChatId && roles.includes(u.role) &&
    (u.role !== 'head' || String(u.unit) === String(t.unit)));
  const msg = `${prefix ? prefix + ' ' : ''}RepairDesk ${t.id}\n${t.what} (${t.unit})\nรอ: ${STEPS.B[s]}` + link_(t.id);
  users.forEach(u => sendTelegram_(u.tgChatId, msg));
}
function notifyRoles_(roles, t, text) {
  rows_('Users').filter(u => truthy_(u.active) && u.tgChatId && roles.includes(u.role))
    .forEach(u => sendTelegram_(u.tgChatId, `RepairDesk ${t.id}\n${t.what} (${t.unit})\n${text}` + link_(t.id)));
}
function link_(id) {
  const w = cfg_('webUrl');
  return w ? '\n' + w + (id ? '?t=' + encodeURIComponent(id) : '#dash') : '';
}
function sendTelegram_(chatId, text) {
  const token = PropertiesService.getScriptProperties().getProperty('TG_TOKEN');
  if (!token || !chatId) return false;
  try {
    const r = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      payload: JSON.stringify({ chat_id: String(chatId), text, disable_web_page_preview: true })
    });
    return r.getResponseCode() === 200;
  } catch (e) { return false; }
}

// ---------- ล็อกอิน: Gmail + OTP ----------
const OTP_TTL = 600, OTP_COOLDOWN = 60, OTP_TRIES = 5, LOGIN_DAYS = 30;
function myEmail_() { try { return Session.getEffectiveUser().getEmail() || ''; } catch (e) { return ''; } }
function emailOf_(r) { return String(r.email || r.username || '').trim().toLowerCase(); }
function findUser_(email) { return rows_('Users').find(r => emailOf_(r) === email && truthy_(r.active)); }
function otpRequest_(req) {
  const email = String(req.email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('ใส่อีเมลให้ถูกต้อง');
  const u = findUser_(email);
  if (!u) throw new Error('อีเมลนี้ยังไม่มีสิทธิ์ใช้งาน — แจ้งผู้ดูแลระบบให้เพิ่มในชีต Users');
  const c = CacheService.getScriptCache();
  if (c.get('otpcd:' + email)) throw new Error('เพิ่งส่งรหัสไป รอ 1 นาทีแล้วกดส่งใหม่');
  const code = String(Math.floor(100000 + Math.random() * 900000));
  const salt = Utilities.getUuid();
  c.put('otp:' + email, JSON.stringify({ h: hash_(code, salt), salt, tries: 0 }), OTP_TTL);
  c.put('otpcd:' + email, '1', OTP_COOLDOWN);
  sendOtpMail_(email, code);
  log_(email, 'otpRequest', '');
  return { sent: true, ttlMin: OTP_TTL / 60 };
}
function sendOtpMail_(email, code) {
  const h = cfg_('hospital') || 'โรงพยาบาล';
  MailApp.sendEmail({
    to: email, name: 'RepairDesk ' + h, subject: 'รหัสเข้าสู่ระบบแจ้งซ่อม: ' + code,
    body: 'รหัส OTP ของคุณคือ ' + code + '\nใช้ได้ภายใน ' + (OTP_TTL / 60) + ' นาที\nถ้าไม่ได้ขอรหัสนี้ ไม่ต้องทำอะไร',
    htmlBody: '<div style="font-family:Sarabun,Tahoma,sans-serif;font-size:16px">รหัสเข้าสู่ระบบแจ้งซ่อม ' + h +
      '<div style="font-size:36px;font-weight:700;letter-spacing:8px;margin:12px 0">' + code + '</div>ใช้ได้ภายใน ' + (OTP_TTL / 60) +
      ' นาที · ถ้าไม่ได้ขอรหัสนี้ ไม่ต้องทำอะไร</div>'
  });
}
function otpVerify_(req) {
  const email = String(req.email || '').trim().toLowerCase(), code = String(req.code || '').replace(/\D/g, '');
  const c = CacheService.getScriptCache(), raw = c.get('otp:' + email);
  if (!raw) throw new Error('รหัสหมดอายุ หรือยังไม่ได้ขอรหัส — กดส่งรหัสใหม่');
  const o = JSON.parse(raw);
  if (hash_(code, o.salt) !== o.h) {
    o.tries++;
    if (o.tries >= OTP_TRIES) { c.remove('otp:' + email); throw new Error('ใส่รหัสผิดหลายครั้ง — กดส่งรหัสใหม่'); }
    c.put('otp:' + email, JSON.stringify(o), OTP_TTL);
    throw new Error('รหัสไม่ถูกต้อง (เหลือ ' + (OTP_TRIES - o.tries) + ' ครั้ง)');
  }
  c.remove('otp:' + email);
  const u = findUser_(email);
  if (!u) throw new Error('อีเมลนี้ไม่มีสิทธิ์ใช้งาน');
  log_(email, 'login', 'OTP');
  const exp = Date.now() + LOGIN_DAYS * 864e5;
  return { token: sign_(email + '|' + exp), user: safeUser_(u) };
}
function auth_(token) {
  if (!token) return null;
  const [body, sig] = String(token).split('.');
  if (!body || sig !== hmac_(body)) return null;
  const [em, exp] = Utilities.newBlob(Utilities.base64DecodeWebSafe(body)).getDataAsString().split('|');
  if (Date.now() > Number(exp)) return null;
  const u = findUser_(String(em).toLowerCase());
  return u ? safeUser_(u) : null;
}
function sign_(s) { const b = Utilities.base64EncodeWebSafe(s); return b + '.' + hmac_(b); }
function hmac_(s) {
  const key = PropertiesService.getScriptProperties().getProperty('SECRET');
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(s, key));
}
function hash_(s, salt) {
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + '|' + s, Utilities.Charset.UTF_8));
}
function safeUser_(u) { return { username: emailOf_(u), email: emailOf_(u), name: u.name, role: u.role, unit: u.unit, roleName: ROLE_NAME[u.role] || u.role }; }
function need_(u, roles) {
  if (u.role === 'sys' || u.role === 'dir' || roles.includes(u.role)) return;
  throw new Error('บทบาทของคุณใช้เมนูนี้ไม่ได้');
}

// ---------- ข้อมูลใบงาน ----------
function queue_(u) {
  return rows_('Tickets').filter(t => canAct_(u, t).length).map(t => {
    const f = fullTicket_(t);
    f.can = canAct_(u, t);
    f.canCancel = canCancel_(u, t);
    if (Number(t.step) === 2 && t.track === 'B') f.acts = actStats_(codeOf_(t));
    return f;
  });
}
function stepsOf_(t) { return STEPS[t.track || 'B']; }
function stepName_(t) { return t.cancelled ? String(t.cancelled) : isDone_(t) ? 'เสร็จแล้ว' : stepsOf_(t)[Number(t.step)]; }
function publicTicket_(t) {
  return {
    id: t.id, createdAt: iso_(t.createdAt), unit: t.unit, unitCode: codeOf_(t), actCode: t.actCode || '', actName: t.actName || '', room: t.room, area: areaOf_(t), assetNo: t.assetNo, what: t.what, cat: t.cat,
    detail: t.detail, urgent: truthy_(t.urgent), track: t.track, step: Number(t.step), stepName: stepName_(t),
    stepAt: iso_(t.stepAt), done: isDone_(t), closedAt: iso_(t.closedAt), steps: stepsOf_(t).length,
    cancelled: t.cancelled || '', cancelReason: t.cancelReason || ''
  };
}
function fullTicket_(t) {
  const p = publicTicket_(t);
  Object.assign(p, { reporter: t.reporter, tel: t.tel, kind: t.kind, techResult: t.techResult, total: Number(t.total) || 0, actual: Number(t.actual) || 0,
    photoUrl: t.photoUrl, budgetNote: t.budgetNote, pdfUrl: t.pdfUrl,
    items: byTicket_('Items', t.id).map(i => ({ name: i.name, qty: Number(i.qty), price: Number(i.price) })),
    history: byTicket_('History', t.id).map(h => ({ at: iso_(h.at), step: h.step, stepName: h.stepName, by: h.by, action: h.action, note: h.note })) });
  return p;
}
const _idx = {};
function byTicket_(name, id) {
  if (!_idx[name] || _idx[name].src !== rows_(name)) {
    const m = {}; rows_(name).forEach(r => (m[r.ticketId] = m[r.ticketId] || []).push(r));
    _idx[name] = { src: rows_(name), m };
  }
  return _idx[name].m[id] || [];
}
function findTicket_(id) { return rows_('Tickets').find(t => t.id === String(id || '').trim().toUpperCase()); }
function setTicket_(id, patch) {
  const sh = sheet_('Tickets'), ids = sh.getRange(2, 1, Math.max(1, sh.getLastRow() - 1), 1).getValues();
  const i = ids.findIndex(r => r[0] === id);
  if (i < 0) throw new Error('ไม่พบเลขงาน');
  const cols = SHEETS.Tickets;
  Object.keys(patch).forEach(k => {
    const c = cols.indexOf(k);
    if (c >= 0) sh.getRange(i + 2, c + 1).setValue(patch[k]);
  });
  invalidate_('Tickets');
}
function hist_(id, step, name, by, action, note) {
  appendObj_('History', { ticketId: id, at: new Date(), step, stepName: name, by, action, note: note || '' });
}

// ---------- ไฟล์ ----------
function saveFile_(dataUrl, name, mime) {
  const m = String(dataUrl).match(/^data:([^;]+);base64,(.+)$/);
  if (!m) throw new Error('ไฟล์ไม่ถูกต้อง');
  const bytes = Utilities.base64Decode(m[2]);
  if (bytes.length > 5 * 1024 * 1024) throw new Error('ไฟล์ใหญ่เกิน 5 MB');
  const folder = DriveApp.getFolderById(cfg_('folderId'));
  const f = folder.createFile(Utilities.newBlob(bytes, m[1] || mime, name));
  f.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return f.getUrl();
}

// ---------- Sheet helpers ----------
const _cache = {};
// ชีตเล็กที่อ่านบ่อย เก็บใน CacheService 10 นาที (ล้างอัตโนมัติเมื่อระบบเขียน หรือมีคนแก้ชีตเอง — onEdit)
const CACHED_SHEETS = ['Config', 'Users', 'Units', 'Rooms', 'PlanActs', 'Spares', 'Assets'];
function sheet_(name) {
  const sh = SpreadsheetApp.getActive().getSheetByName(name);
  if (!sh) throw new Error('ไม่พบชีต ' + name + ' — เรียก setup() ก่อน');
  return sh;
}
function rows_(name) {
  if (_cache[name]) return _cache[name];
  const useC = CACHED_SHEETS.includes(name);
  if (useC) { const hit = bigGet_('rows:' + name); if (hit) return (_cache[name] = hit); }
  const sh = sheet_(name), v = sh.getDataRange().getValues(), h = v.shift();
  _cache[name] = v.filter(r => r.some(c => c !== '')).map(r => { const o = {}; h.forEach((k, i) => o[k] = r[i] instanceof Date ? r[i].toISOString() : r[i]); return o; });
  if (useC) bigPut_('rows:' + name, _cache[name], 600);
  return _cache[name];
}
function invalidate_(name) {
  delete _cache[name];
  if (CACHED_SHEETS.includes(name)) bigDel_('rows:' + name);
  if (name === 'Tickets' || name === 'Ledger' || name === 'Spares') bumpVer_();
}
// เวอร์ชันข้อมูล: เปลี่ยนทุกครั้งที่ใบงาน/งบเปลี่ยน ใช้ล้างแคช dashboard
function dataVer_() { return CacheService.getScriptCache().get('ver') || '0'; }
function bumpVer_() { CacheService.getScriptCache().put('ver', String(Date.now()), 21600); }
// CacheService จำกัด 100KB ต่อคีย์ — แบ่งเก็บเป็นชิ้น
function bigPut_(key, obj, ttl) {
  try {
    const s = JSON.stringify(obj), n = Math.ceil(s.length / 90000) || 1, m = { [key]: String(n) };
    for (let i = 0; i < n; i++) m[key + ':' + i] = s.slice(i * 90000, (i + 1) * 90000);
    if (n <= 20) CacheService.getScriptCache().putAll(m, ttl);
  } catch (e) {}
}
function bigGet_(key) {
  try {
    const c = CacheService.getScriptCache(), n = Number(c.get(key) || 0);
    if (!n) return null;
    const keys = []; for (let i = 0; i < n; i++) keys.push(key + ':' + i);
    const parts = c.getAll(keys);
    if (keys.some(k => parts[k] === undefined || parts[k] === null)) return null;
    return JSON.parse(keys.map(k => parts[k]).join(''));
  } catch (e) { return null; }
}
function bigDel_(key) { try { const c = CacheService.getScriptCache(); c.remove(key); } catch (e) {} }
// แก้ชีตเองใน Google Sheet → ล้างแคชของชีตนั้นทันที
function onEdit(e) { try { invalidate_(e.range.getSheet().getName()); } catch (x) {} }

function appendObj_(name, obj) {
  sheet_(name).appendRow(SHEETS[name].map(k => obj[k] === undefined ? '' : obj[k]));
  invalidate_(name);
}
function cfg_(key) { const r = rows_('Config').find(x => x.key === key); return r ? r.value : ''; }
function sla_() { const o = {}; for (let s = 1; s <= 8; s++) o[s] = Number(cfg_('sla_' + s)) || DEFAULT_SLA[s]; return o; }
function log_(user, action, detail) { appendObj_('Log', { at: new Date(), user, action, detail }); }
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function iso_(d) { return d instanceof Date ? d.toISOString() : (d || ''); }
function clip_(s, n) { return String(s || '').trim().slice(0, n); }
function norm_(s) { return String(s || '').replace(/[\s\/\-.]/g, '').toUpperCase(); }
function truthy_(v) { return v === true || String(v).toUpperCase() === 'TRUE' || v === 1; }
function safeAlert_(m) { try { SpreadsheetApp.getUi().alert(m); } catch (e) { Logger.log(m); } }
