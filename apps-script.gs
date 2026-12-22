/**
 * YOUNG CAR — 차량 픽업 신청 텔레그램 봇 + 미니앱 서버 (구글 Apps Script)
 *
 * 하는 일
 *  - 미니앱(index.html)이 보내는 요청을 처리하고 구글 시트에 저장합니다.
 *  - 고른 운전자에게 텔레그램 알림(✅ 수락 / ❌ 거절 버튼)을 보냅니다.
 *  - 운전자가 수락하면 신청자에게 텔레그램으로 알려 주고, 미니앱 화면도 바로 바뀝니다.
 *
 * 설치 방법은 README.md 를 보세요.
 * ⚠️ 봇 토큰을 넣은 이 파일은 GitHub 에 올리지 마세요. (Apps Script 편집기 안에만 두세요)
 */

// ----- 1. 기본 설정 (여기만 바꾸면 됩니다) -----------------------------

// @BotFather 에게 받은 봇 토큰
const BOT_TOKEN = '여기에_봇_토큰을_붙여넣으세요';

// 배포 후 받은 웹 앱 URL (https://script.google.com/macros/s/.../exec)
const WEB_APP_URL = '여기에_웹앱_URL을_붙여넣으세요';

// 미니앱 주소 (GitHub Pages)
const MINI_APP_URL = 'https://young-car.beommy.com/';

// 텔레그램만 알림을 보낼 수 있도록 하는 비밀값. 영문·숫자로 아무렇게나 길게 바꿔 주세요.
const HOOK_SECRET = 'change-me-to-a-long-random-string';

// 탑승 시간이 이만큼(분) 지나도 아무도 수락하지 않으면 요청이 마감됩니다. (180 = 3시간)
// (탑승 시간이 없는 예전 요청은 신청 후 이 시간이 지나면 마감)
const EXPIRE_MINUTES = 180;

// 신청할 수 있는 탑승 시간: 지금부터 며칠 뒤까지
const MAX_DAYS_AHEAD = 14;

// (선택) 모든 요청 사본을 받을 관리자 채팅 ID. 봇에게 /id 를 보내면 알려줍니다. 비우면 보내지 않습니다.
const ADMIN_CHAT_ID = '';

// 최고 관리자 텔레그램 ID (여러 명 가능). 봇에게 /id 를 보내면 알려줍니다. 예: ['123456789', '987654321']
// 관리자는 봇에게 /code 새암호 를 보내 입장 암호를 바꿀 수 있고, 미니앱 ⚙️ → 관리 에서 픽업 장소를 고칠 수 있습니다.
// 최고 관리자는 미니앱 ⚙️ → 관리 에서 회원을 관리자로 추가할 수 있습니다 (추가한 관리자는 코드를 고치지 않아도 됩니다).
const ADMIN_IDS = [];

// 처음 입장 암호. 관리자가 /code 로 바꾸면 그 값이 우선합니다. 비워 두고 /code 로 정하지 않으면 암호 없이 누구나 씁니다.
const DEFAULT_ACCESS_CODE = '';

// 암호를 이 횟수만큼 연속으로 틀리면 30분 동안 입력을 막습니다.
const MAX_CODE_TRIES = 5;

// 마일리지: 운전자가 요청을 수락하면 탑승 인원 1명당 아래 점수를 받습니다.
const POINTS_ROUND_TRIP = 50; // 왕복
const POINTS_ONE_WAY = 30;    // 편도
const MAX_PASSENGERS = 6;     // 한 번에 신청할 수 있는 최대 인원

// ----- 2. 아래는 수정하지 않아도 됩니다 ---------------------------------

const TZ = 'Asia/Seoul';
const SHEETS = {
  drivers: { name: '운전자', headers: ['ID', '텔레그램ID', '이름', '차량번호', '연락처', '지역', '거주지', '등록일'] },
  requests: {
    name: '요청',
    headers: ['ID', '신청시각', '지역', '픽업위치', '신청자', '연락처', '이동목적', '신청자텔레그램ID',
      '보낸운전자', '거절한운전자', '상태', '수락운전자', '처리시각', '메시지', '탑승시간', '상세위치', '위치링크', '직접입력', '구분', '인원', '포인트'],
  },
  spots: { name: '픽업장소', headers: ['지역', '픽업위치', '동네', '지도링크'] },
  members: { name: '회원', headers: ['텔레그램ID', '이름', '통과일'] },
};
// 처음 실행할 때 '픽업장소' 탭에 들어가는 예시입니다. 시트에서 마음대로 고치세요.
const DEFAULT_SPOTS = [
  ['동해', '천곡시내 (맥도날드)', '천곡동', ''],
  ['동해', '동해역', '송정동', ''],
  ['동해', '묵호역', '묵호동', ''],
  ['삼척', '삼척종합버스터미널', '교동', ''],
  ['삼척', '삼척시청', '남양동', ''],
];
const STATUS = { wait: '대기', accepted: '수락', rejected: '거절', canceled: '취소', expired: '만료' };

// =====================================================================
//  진입점
// =====================================================================

function doPost(e) {
  let body;
  try {
    body = JSON.parse(e.postData.contents);
  } catch (_) {
    return json({ ok: false, error: 'bad request' });
  }

  // 텔레그램 알림(버튼 누름, /start 등)
  if (body.update_id !== undefined) {
    if ((e.parameter || {}).hook !== HOOK_SECRET) return hookOk();
    // 텔레그램은 응답이 늦으면 같은 이벤트를 다시 보내므로 한 번만 처리한다.
    if (!claimOnce('u:' + body.update_id)) return hookOk();
    try {
      handleUpdate(body);
    } catch (err) {
      console.error(err);
    }
    return hookOk();
  }

  // 미니앱 요청
  try {
    return json(handleApi(body));
  } catch (err) {
    console.error(err);
    return json({ ok: false, error: String(err.message || err) });
  }
}

/**
 * 텔레그램에 "잘 받았다"고 답한다.
 * ContentService 로 답하면 Apps Script 가 302(다른 주소로 이동)로 응답해서 텔레그램이 실패로 보고
 * 같은 메시지를 몇 시간 뒤까지 다시 보낸다. HtmlService 는 200 으로 바로 답한다.
 */
function hookOk() {
  return HtmlService.createHtmlOutput('ok');
}

function doGet() {
  return ContentService.createTextOutput('YOUNG CAR 서버 작동 중');
}

// =====================================================================
//  미니앱 API
// =====================================================================

function handleApi(body) {
  const user = verifyInitData(body.initData);
  if (!user) return { ok: false, error: '텔레그램에서 열어 주세요.' };
  const uid = String(user.id);

  // 입장 암호: 통과한 사람(회원 탭)만 나머지 기능을 쓸 수 있다.
  if (body.action === 'join') return withLock(() => join(String(body.code || ''), user));
  if (!isMember(uid)) return { ok: false, locked: true, error: '입장 암호를 넣어 주세요.' };

  switch (body.action) {
    case 'config': {
      ensureWebhook();
      const me = findDriverByTg(uid);
      return { ok: true, regions: getRegions(), me: publicDriver(me, true), isAdmin: isAdmin(uid),
        myPoints: me ? driverPoints(me.ID) : null, pointRates: { round: POINTS_ROUND_TRIP, oneWay: POINTS_ONE_WAY, max: MAX_PASSENGERS } };
    }
    case 'drivers':
      return { ok: true, drivers: listDrivers(String(body.region || ''), uid) };
    case 'create':
      return withLock(() => createRequest(body, user));
    case 'status':
      return withLock(() => requestStatus(String(body.id || ''), uid));
    case 'cancel':
      return withLock(() => cancelRequest(String(body.id || ''), uid));
    case 'respond':
      return withLock(() => respond(String(body.id || ''), uid, !!body.accept));
    case 'saveDriver':
      return withLock(() => saveDriver(body.driver || {}, uid));
    case 'deleteDriver':
      return withLock(() => deleteDriver(uid));
    case 'myRequests':
      return withLock(() => {
        const me = findDriverByTg(uid);
        return { ok: true, requests: myRequests(uid), myPoints: me ? driverPoints(me.ID) : null };
      });
    case 'admin':
      if (!isAdmin(uid)) return { ok: false, error: '관리자만 할 수 있어요.' };
      return withLock(() => adminAction(body, uid));
    default:
      return { ok: false, error: 'unknown action' };
  }
}

// =====================================================================
//  입장 암호
// =====================================================================

function getAccessCode() {
  const saved = PropertiesService.getScriptProperties().getProperty('ACCESS_CODE');
  return saved !== null ? saved : DEFAULT_ACCESS_CODE;
}

function isMember(uid) {
  if (!getAccessCode()) return true; // 암호를 정하지 않으면 누구나
  if (isAdmin(uid)) return true;
  return readTable('members').some((m) => m['텔레그램ID'] === uid);
}

function join(code, user) {
  const uid = String(user.id);
  if (isMember(uid)) return { ok: true };
  const cache = CacheService.getScriptCache();
  const key = 'codefail:' + uid;
  const fails = Number(cache.get(key) || 0);
  if (fails >= MAX_CODE_TRIES) return { ok: false, error: '여러 번 틀려서 30분 동안 입력할 수 없어요.' };
  if (code.trim() !== getAccessCode()) {
    cache.put(key, String(fails + 1), 1800);
    const left = MAX_CODE_TRIES - fails - 1;
    return { ok: false, error: left > 0 ? '암호가 달라요. (' + left + '번 남음)' : '여러 번 틀려서 30분 동안 입력할 수 없어요.' };
  }
  cache.remove(key);
  const name = [user.first_name, user.last_name].filter(Boolean).join(' ') + (user.username ? ' (@' + user.username + ')' : '');
  appendRow('members', { '텔레그램ID': uid, '이름': clean(name, 60), '통과일': nowText() });
  return { ok: true };
}

/** 관리자 명령: /code, /code 새암호, /resetmembers */
function handleAdminCommand(msg) {
  const uid = String(msg.from.id);
  if (!isAdmin(uid)) return false;
  const text = msg.text.trim();
  const reply = (t) => tg('sendMessage', { chat_id: msg.chat.id, text: t });

  let m = /^\/code(?:@\w+)?(?:\s+(.+))?$/.exec(text);
  if (m) {
    const members = readTable('members');
    const count = members.length;
    const names = members.slice(-10).map((x) => '· ' + x['이름'] + ' (' + x['통과일'] + ')').join('\n');
    if (!m[1]) {
      const code = getAccessCode();
      reply(code ? '🔐 지금 입장 암호: ' + code + '\n통과한 회원: ' + count + '명' + (names ? '\n' + names : '') +
        '\n\n바꾸려면 /code 새암호\n(암호 없애기: /code off)\n모두 내보내기: /resetmembers'
        : '🔓 지금은 암호 없이 누구나 쓸 수 있어요.\n정하려면 /code 새암호');
      return true;
    }
    const next = m[1].trim();
    if (next === 'off') {
      PropertiesService.getScriptProperties().setProperty('ACCESS_CODE', '');
      reply('🔓 입장 암호를 없앴어요. 이제 누구나 쓸 수 있어요.');
      return true;
    }
    if (next.length < 4 || next.length > 30) {
      reply('암호는 4~30자로 정해 주세요.');
      return true;
    }
    PropertiesService.getScriptProperties().setProperty('ACCESS_CODE', next);
    reply('🔐 입장 암호를 바꿨어요: ' + next + '\n\n이미 통과한 ' + count + '명은 그대로 쓸 수 있어요.\n' +
      '모두 새 암호로 다시 들어오게 하려면 /resetmembers 를 보내 주세요.');
    return true;
  }

  if (/^\/resetmembers(?:@\w+)?$/.test(text)) {
    const sh = sheet('members');
    const n = sh.getLastRow() - 1;
    if (n > 0) sh.deleteRows(2, n);
    reply('🧹 회원 ' + Math.max(n, 0) + '명을 지웠어요. 이제 모두 새 암호를 넣어야 들어올 수 있어요.');
    return true;
  }
  return false;
}

// =====================================================================
//  관리자 (미니앱 ⚙️ → 관리)
// =====================================================================

function ownerIds() { return ADMIN_IDS.map(String); }
function extraAdmins() {
  try {
    return JSON.parse(PropertiesService.getScriptProperties().getProperty('EXTRA_ADMINS') || '[]');
  } catch (_) {
    return [];
  }
}
function isOwner(uid) { return ownerIds().indexOf(uid) >= 0; }
function isAdmin(uid) { return isOwner(uid) || extraAdmins().indexOf(uid) >= 0; }

function adminAction(body, uid) {
  const op = String(body.op || '');
  const sp = body.spot || {};
  const fail = (error) => ({ ok: false, error: error });

  if (op === 'saveSpot' || op === 'deleteSpot' || op === 'moveSpot') {
    const rows = readTable('spots');
    let row = null;
    if (sp.row) {
      row = rows.filter((r) => r._row === Number(sp.row))[0];
      // 그사이 다른 관리자가 고쳤으면 엉뚱한 줄을 고치지 않도록 확인한다.
      if (!row || row['지역'] !== String(sp.origRegion || '') || row['픽업위치'] !== String(sp.origName || '')) {
        return Object.assign(adminLoad(uid), { ok: false, error: '다른 관리자가 먼저 고쳤어요. 목록을 새로 불러왔어요.' });
      }
    }
    if (op === 'saveSpot') {
      const v = { '지역': clean(sp.region, 20), '픽업위치': clean(sp.name, 50), '동네': clean(sp.area, 20), '지도링크': clean(sp.map, 500) };
      if (!v['지역'] || !v['픽업위치']) return fail('지역과 픽업 위치 이름을 적어 주세요.');
      if (v['지도링크'] && !/^https:\/\//.test(v['지도링크'])) return fail('지도 링크는 https:// 로 시작해야 해요.');
      const dup = rows.some((r) => r !== row && r['지역'] === v['지역'] && r['픽업위치'] === v['픽업위치']);
      if (dup) return fail('같은 지역에 같은 이름의 픽업 위치가 이미 있어요.');
      if (row) writeRow('spots', Object.assign(row, v));
      else appendRow('spots', v);
    } else if (op === 'deleteSpot') {
      if (!row) return fail('지울 픽업 위치를 찾을 수 없어요.');
      sheet('spots').deleteRow(row._row);
    } else {
      if (!row) return fail('옮길 픽업 위치를 찾을 수 없어요.');
      // 같은 지역 안에서 바로 위/아래 장소와 자리를 바꾼다.
      const same = rows.filter((r) => r['지역'] === row['지역']);
      const other = same[same.indexOf(row) + (Number(body.dir) < 0 ? -1 : 1)];
      if (other) {
        const a = Object.assign({}, row, { _row: other._row });
        const b = Object.assign({}, other, { _row: row._row });
        writeRow('spots', a);
        writeRow('spots', b);
      }
    }
    return adminLoad(uid);
  }

  if (op === 'setAdmin') {
    if (!isOwner(uid)) return fail('관리자 추가·해제는 최고 관리자만 할 수 있어요.');
    const target = String(body.target || '');
    if (!/^\d+$/.test(target) || isOwner(target)) return fail('바꿀 수 없는 사람이에요.');
    let list = extraAdmins().filter((x) => x !== target);
    if (body.on) list.push(target);
    PropertiesService.getScriptProperties().setProperty('EXTRA_ADMINS', JSON.stringify(list));
    if (body.on) tg('sendMessage', { chat_id: target, text: '🔑 YOUNG CAR 관리자가 되었어요. 미니앱 ⚙️ → 관리 에서 픽업 장소를 고칠 수 있어요.' });
    return adminLoad(uid);
  }

  return adminLoad(uid);
}

function adminLoad(uid) {
  const spots = readTable('spots').map((r) => ({
    row: r._row, region: r['지역'], name: r['픽업위치'], area: r['동네'], map: r['지도링크'],
  }));
  // 관리자로 고를 수 있는 사람: 입장한 회원 + 등록한 운전자
  const people = {};
  readTable('members').forEach((m) => { people[m['텔레그램ID']] = m['이름']; });
  readTable('drivers').forEach((d) => { if (d['텔레그램ID']) people[d['텔레그램ID']] = d['이름'] + ' · 운전자'; });
  const extras = extraAdmins();
  extras.forEach((id) => { if (!people[id]) people[id] = '(이름 모름) ' + id; });
  const list = Object.keys(people).filter((id) => !isOwner(id)).map((id) => ({
    id: id, name: people[id], admin: extras.indexOf(id) >= 0,
  })).sort((a, b) => (b.admin - a.admin) || a.name.localeCompare(b.name, 'ko'));
  const requests = readTable('requests');
  const ranking = readTable('drivers').map((d) => Object.assign({ name: d['이름'], car: d['차량번호'] }, driverPoints(d.ID, requests)))
    .sort((a, b) => (b.total - a.total) || a.name.localeCompare(b.name, 'ko'));
  return { ok: true, spots: spots, people: list, isOwner: isOwner(uid), ranking: ranking };
}

function createRequest(body, user) {
  const a = body.applicant || {};
  const name = clean(a.name, 20);
  const phone = cleanPhone(a.phone);
  const purpose = clean(a.purpose, 100);
  const rideTime = String(a.rideTime || '');
  const region = clean(body.region, 20);
  const memo = clean(body.memo, 60);
  const trip = a.trip === '편도' ? '편도' : '왕복';
  const people = Math.min(MAX_PASSENGERS, Math.max(1, Math.floor(Number(a.people) || 1)));
  const points = (trip === '왕복' ? POINTS_ROUND_TRIP : POINTS_ONE_WAY) * people;
  let spot;
  if (body.custom) {
    // 신청자가 목록에 없는 장소를 직접 적은 경우
    const spotName = clean(body.spot, 50);
    if (!spotName) return { ok: false, error: '장소 이름을 적어 주세요.' };
    if (!getRegions().some((r) => r.name === region)) return { ok: false, error: '지역을 다시 골라 주세요.' };
    const lat = body.custom.lat, lng = body.custom.lng;
    const hasLoc = typeof lat === 'number' && typeof lng === 'number' && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
    spot = { name: spotName, area: '', custom: true,
      map: hasLoc ? 'https://www.google.com/maps?q=' + lat.toFixed(6) + ',' + lng.toFixed(6) : mapLink(region, spotName) };
  } else {
    spot = getSpot(region, clean(body.spot, 50));
  }
  if (!name || !phone || !purpose) return { ok: false, error: '신청자 정보를 모두 적어 주세요.' };
  if (!spot) return { ok: false, error: '픽업 위치를 다시 골라 주세요.' };
  const rideErr = checkRideTime(rideTime);
  if (rideErr) return { ok: false, error: rideErr };

  const all = readTable('drivers');
  const ids = (body.driverIds || []).map(String);
  const targets = all.filter((d) => ids.indexOf(d.ID) >= 0 && d['텔레그램ID'] && d['텔레그램ID'] !== String(user.id));
  if (!targets.length) return { ok: false, error: '알림을 보낼 운전자를 골라 주세요.' };

  // 같은 사람이 이미 기다리는 요청이 있으면 취소하고 새로 보낸다.
  readTable('requests')
    .filter((r) => r['신청자텔레그램ID'] === String(user.id) && r['상태'] === STATUS.wait)
    .forEach((r) => closeRequest(r, STATUS.canceled));

  const id = Utilities.getUuid().slice(0, 8);
  const now = nowText();
  const req = {
    ID: id, '신청시각': now, '지역': region, '픽업위치': spot.name, '신청자': name, '연락처': phone,
    '이동목적': purpose, '탑승시간': rideTime, '상세위치': memo,
    '위치링크': spot.custom ? spot.map : '', '직접입력': spot.custom ? 'O' : '', '신청자텔레그램ID': String(user.id), '보낸운전자': targets.map((d) => d.ID).join(','),
    '거절한운전자': '', '상태': STATUS.wait, '수락운전자': '', '처리시각': '', '메시지': '{}',
    '구분': trip, '인원': String(people), '포인트': String(points),
  };

  const text = driverAlertText(req);
  const keyboard = { inline_keyboard: [[
    { text: '✅ 수락', callback_data: 'a:' + id },
    { text: '❌ 거절', callback_data: 'r:' + id },
  ]] };
  const messages = {};
  let sent = 0;
  targets.forEach((d) => {
    const res = tg('sendMessage', { chat_id: d['텔레그램ID'], text: text, parse_mode: 'HTML', reply_markup: keyboard });
    if (res.ok) {
      messages[d.ID] = [d['텔레그램ID'], res.result.message_id];
      sent++;
    }
  });
  if (!sent) return { ok: false, error: '운전자에게 알림을 보내지 못했어요. 운전자가 봇을 시작했는지 확인해 주세요.' };

  req['메시지'] = JSON.stringify(messages);
  // 알림이 가지 않은 운전자는 거절한 것으로 본다 (모두 응답하면 바로 결과가 나오도록).
  req['거절한운전자'] = targets.filter((d) => !messages[d.ID]).map((d) => d.ID).join(',');
  appendRow('requests', req);

  if (ADMIN_CHAT_ID) {
    tg('sendMessage', { chat_id: ADMIN_CHAT_ID, parse_mode: 'HTML',
      text: '📋 <b>픽업 요청 접수</b>\n' + esc(name) + ' · ' + esc(region) + ' · ' + esc(spot.name) + '\n보낸 운전자: ' +
        targets.map((d) => esc(d['이름'])).join(', ') });
  }
  return { ok: true, id: id, sent: sent };
}

function requestStatus(id, uid) {
  const req = findRequest(id);
  if (!req || req['신청자텔레그램ID'] !== uid) return { ok: false, error: '요청을 찾을 수 없어요.' };
  expireIfNeeded(req);
  return { ok: true, request: requestView(req, true) };
}

function cancelRequest(id, uid) {
  const req = findRequest(id);
  if (!req || req['신청자텔레그램ID'] !== uid) return { ok: false, error: '요청을 찾을 수 없어요.' };
  if (req['상태'] === STATUS.wait) closeRequest(req, STATUS.canceled);
  return { ok: true, request: requestView(req, true) };
}

/** 운전자가 수락/거절했을 때 (텔레그램 버튼, 미니앱 목록 둘 다 여기로 온다) */
function respond(id, uid, accept) {
  const req = findRequest(id);
  const driver = findDriverByTg(uid);
  if (!req || !driver || req['보낸운전자'].split(',').indexOf(driver.ID) < 0) {
    return { ok: false, error: '나에게 온 요청이 아니에요.' };
  }
  expireIfNeeded(req);
  if (req['상태'] !== STATUS.wait) {
    const mine = req['수락운전자'] === driver.ID;
    return { ok: false, error: mine ? '이미 수락한 요청이에요.' : '이미 마감된 요청이에요. (' + statusLabel(req) + ')' };
  }

  const msgs = JSON.parse(req['메시지'] || '{}');
  if (accept) {
    req['상태'] = STATUS.accepted;
    req['수락운전자'] = driver.ID;
    req['처리시각'] = nowText();
    writeRow('requests', req);

    const earned = Number(req['포인트']) || 0;
    const pointNote = earned ? '\n🎁 마일리지 <b>+' + earned + '점</b> (누적 ' + driverPoints(driver.ID).total + '점)' : '';
    Object.keys(msgs).forEach((driverId) => {
      const m = msgs[driverId];
      const text = driverId === driver.ID
        ? driverAlertText(req) + '\n\n✅ <b>수락했어요!</b> 신청자에게 연락해 시간을 맞춰 주세요.\n📞 ' + esc(req['신청자']) + ' · ' + esc(req['연락처']) + pointNote
        : driverAlertText(req) + '\n\n🙆 다른 운전자가 수락했어요. 신경 써 주셔서 고마워요!';
      tg('editMessageText', { chat_id: m[0], message_id: m[1], text: text, parse_mode: 'HTML' });
    });
    tg('sendMessage', {
      chat_id: req['신청자텔레그램ID'], parse_mode: 'HTML',
      text: '✅ <b>운전자가 수락했어요!</b>\n\n🚗 ' + esc(driver['이름']) + ' 님 · ' + esc(driver['차량번호']) +
        '\n📞 ' + esc(driver['연락처']) + '\n📍 ' + esc(req['지역']) + ' · ' + esc(req['픽업위치']) +
        (req['탑승시간'] ? '\n⏰ ' + rideLabel(req['탑승시간']) : '') +
        (req['구분'] ? '\n🔁 ' + req['구분'] + ' · ' + (req['인원'] || 1) + '명' : '') +
        '\n\n운전자에게 연락해 한 번 더 확인해 주세요.',
    });
  } else {
    const rejected = splitIds(req['거절한운전자']);
    if (rejected.indexOf(driver.ID) < 0) rejected.push(driver.ID);
    req['거절한운전자'] = rejected.join(',');
    const m = msgs[driver.ID];
    if (m) tg('editMessageText', { chat_id: m[0], message_id: m[1], parse_mode: 'HTML',
      text: driverAlertText(req) + '\n\n❌ 거절했어요.' });

    const everyone = splitIds(req['보낸운전자']).every((d) => rejected.indexOf(d) >= 0);
    if (everyone) {
      req['상태'] = STATUS.rejected;
      req['처리시각'] = nowText();
      tg('sendMessage', { chat_id: req['신청자텔레그램ID'],
        text: '😿 고른 운전자 모두 이번에는 어렵다고 했어요.\n미니앱에서 다른 운전자를 골라 다시 요청해 주세요.' });
    }
    writeRow('requests', req);
  }
  return { ok: true, request: requestView(req, false) };
}

function saveDriver(d, uid) {
  const v = {
    '이름': clean(d.name, 20), '차량번호': clean(d.car, 20), '연락처': cleanPhone(d.phone),
    '지역': clean(d.region, 20), '거주지': clean(d.home, 40),
  };
  if (!v['이름'] || !v['차량번호'] || !v['연락처'] || !v['지역'] || !v['거주지']) {
    return { ok: false, error: '모든 칸을 적어 주세요.' };
  }
  if (getRegions().map((r) => r.name).indexOf(v['지역']) < 0) return { ok: false, error: '지역을 다시 골라 주세요.' };

  let row = findDriverByTg(uid);
  const isNew = !row;
  if (isNew) {
    row = Object.assign({ ID: 'd' + uid, '텔레그램ID': uid, '등록일': nowText() }, v);
    appendRow('drivers', row);
  } else {
    Object.assign(row, v);
    writeRow('drivers', row);
  }
  // 봇이 메시지를 보낼 수 있는지 확인 (봇을 시작하지 않았으면 알림을 받을 수 없다).
  const res = tg('sendMessage', { chat_id: uid,
    text: isNew ? '🚗 차량이 등록됐어요! 이제 픽업 요청이 오면 여기로 알려 드릴게요.' : '🚗 운전자 정보가 저장됐어요.' });
  return { ok: true, me: publicDriver(row, true), canNotify: !!res.ok };
}

function deleteDriver(uid) {
  const row = findDriverByTg(uid);
  if (row) sheet('drivers').deleteRow(row._row);
  return { ok: true };
}

function myRequests(uid) {
  const me = findDriverByTg(uid);
  const drivers = readTable('drivers');
  const out = [];
  readTable('requests').reverse().forEach((r) => {
    if (out.length >= 30) return;
    expireIfNeeded(r);
    if (r['신청자텔레그램ID'] === uid) {
      out.push(Object.assign(requestView(r, true, drivers), { role: 'mine' }));
    } else if (me && splitIds(r['보낸운전자']).indexOf(me.ID) >= 0) {
      const v = requestView(r, false, drivers);
      v.myResponse = r['수락운전자'] === me.ID ? 'accepted' : splitIds(r['거절한운전자']).indexOf(me.ID) >= 0 ? 'rejected' : '';
      // 내가 수락한 요청이면 신청자 연락처를 보여 준다.
      if (v.myResponse === 'accepted') v.applicant.phone = r['연락처'];
      out.push(Object.assign(v, { role: 'incoming' }));
    }
  });
  return out;
}

// =====================================================================
//  텔레그램 봇
// =====================================================================

function handleUpdate(update) {
  if (update.callback_query) {
    const q = update.callback_query;
    const m = /^([ar]):(\w+)$/.exec(q.data || '');
    if (!m) return tg('answerCallbackQuery', { callback_query_id: q.id });
    let res;
    try {
      res = withLock(() => respond(m[2], String(q.from.id), m[1] === 'a'));
    } catch (err) {
      console.error('respond', err);
      res = { ok: false, error: '처리하지 못했어요. 잠시 후 다시 눌러 주세요. (' + String(err.message || err).slice(0, 80) + ')' };
    }
    return tg('answerCallbackQuery', {
      callback_query_id: q.id, show_alert: !res.ok,
      text: res.ok ? (m[1] === 'a' ? '수락했어요! 신청자에게 연락해 주세요.' : '거절했어요.') : res.error,
    });
  }

  const msg = update.message;
  if (!msg || !msg.text) return;
  // 늦게 다시 도착한 오래된 메시지(10분 넘음)에는 답하지 않는다.
  if (Date.now() / 1000 - Number(msg.date || 0) > 600) return;
  if (/^\/id\b/.test(msg.text)) return tg('sendMessage', { chat_id: msg.chat.id, text: '이 채팅의 ID: ' + msg.chat.id });
  if (msg.chat.type !== 'private') return;
  if (msg.text.charAt(0) === '/' && handleAdminCommand(msg)) return;
  tg('sendMessage', {
    chat_id: msg.chat.id, parse_mode: 'HTML',
    text: '🚗 <b>YOUNG CAR</b>\n\n차가 필요하면 아래 버튼을 눌러 픽업을 신청하세요.\n' +
      '운전자는 앱 오른쪽 위 ⚙️ 에서 차량을 등록하면 요청 알림을 받을 수 있어요.',
    reply_markup: { inline_keyboard: [[{ text: '🚗 픽업 신청하기', web_app: { url: MINI_APP_URL } }]] },
  });
}

function driverAlertText(r) {
  return '🚗 <b>새 픽업 요청</b>\n\n' +
    (r['탑승시간'] ? '⏰ <b>' + esc(rideLabel(r['탑승시간'])) + '</b>\n' : '') +
    '📍 ' + esc(r['지역']) + ' · ' + esc(r['픽업위치']) + (r['직접입력'] ? ' (직접 입력)' : '') +
    (r['상세위치'] ? '\n   ↳ ' + esc(r['상세위치']) : '') +
    '\n🗺 <a href="' + esc(spotOf(r).map).replace(/"/g, '&quot;') + '">지도 보기</a>' +
    (r['구분'] ? '\n🔁 ' + esc(r['구분']) + ' · ' + esc(r['인원'] || '1') + '명 · 🎁 ' + esc(r['포인트']) + '점' : '') +
    '\n👤 ' + esc(r['신청자']) +
    '\n📝 ' + esc(r['이동목적']) + '\n🕒 신청 ' + esc(r['신청시각']);
}

/** 탑승 시간 확인. 문제가 있으면 안내 문구를, 괜찮으면 '' 를 돌려준다. */
function checkRideTime(v) {
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(v)) return '탑승 시간을 골라 주세요.';
  let t;
  try { t = Utilities.parseDate(v, TZ, 'yyyy-MM-dd HH:mm').getTime(); } catch (_) { t = NaN; }
  if (isNaN(t)) return '탑승 시간을 다시 골라 주세요.';
  if (t < Date.now() - 10 * 60000) return '이미 지난 시간이에요. 탑승 시간을 다시 골라 주세요.';
  if (t > Date.now() + MAX_DAYS_AHEAD * 86400000) return MAX_DAYS_AHEAD + '일 안의 시간만 신청할 수 있어요.';
  return '';
}

/** '2026-12-11 09:30' → '내일 12월 11일 (목) 오전 9:30' */
function rideLabel(v) {
  let d;
  try { d = Utilities.parseDate(v, TZ, 'yyyy-MM-dd HH:mm'); } catch (_) { return v; }
  if (isNaN(d.getTime())) return v;
  const day = (x) => Utilities.formatDate(x, TZ, 'yyyy-MM-dd');
  const today = day(new Date());
  const tomorrow = day(new Date(Date.now() + 86400000));
  const prefix = day(d) === today ? '오늘 ' : day(d) === tomorrow ? '내일 ' : '';
  const wd = '일월화수목금토'.charAt(Number(Utilities.formatDate(d, TZ, 'u')) % 7);
  const h = Number(Utilities.formatDate(d, TZ, 'H'));
  const m = Utilities.formatDate(d, TZ, 'mm');
  return prefix + Utilities.formatDate(d, TZ, 'M월 d일') + ' (' + wd + ') ' + (h < 12 ? '오전 ' : '오후 ') + ((h % 12) || 12) + ':' + m;
}

/** 처음 한 번 실행: 시트 탭 만들기 + 텔레그램 연결 + 메뉴 버튼 등록 */
function setup() {
  Object.keys(SHEETS).forEach(sheet);
  const me = tg('getMe', {});
  console.log('봇:', me.ok ? '@' + me.result.username : JSON.stringify(me));
  console.log('웹훅:', JSON.stringify(tg('setWebhook', {
    url: expectedHookUrl(),
    allowed_updates: ['message', 'callback_query'],
    drop_pending_updates: true,
  })));
  console.log('메뉴 버튼:', JSON.stringify(tg('setChatMenuButton', {
    menu_button: { type: 'web_app', text: '픽업 신청', web_app: { url: MINI_APP_URL } },
  })));
  tg('setMyCommands', { commands: [{ command: 'start', description: '픽업 신청하기' }] });
}

/** 문제가 생기면 실행해서 로그를 확인하세요: 설정값, 시트 탭, 픽업 장소가 제대로 읽히는지 보여 줍니다. */
function checkSetup() {
  const ok = (b) => (b ? '✅' : '❌');
  console.log(ok(BOT_TOKEN.indexOf(':') > 0) + ' BOT_TOKEN');
  console.log(ok(/\/exec$/.test(WEB_APP_URL)) + ' WEB_APP_URL: ' + WEB_APP_URL);
  console.log(ok(/^https:\/\//.test(MINI_APP_URL)) + ' MINI_APP_URL: ' + MINI_APP_URL);
  console.log(ok(ADMIN_IDS.length > 0) + ' ADMIN_IDS: ' + JSON.stringify(ADMIN_IDS));
  Object.keys(SHEETS).forEach((k) => {
    const sh = sheet(k);
    const head = sh.getRange(1, 1, 1, SHEETS[k].headers.length).getValues()[0].map(String);
    const missing = SHEETS[k].headers.filter((h) => head.indexOf(h) < 0);
    console.log(ok(!missing.length) + ' 시트 "' + SHEETS[k].name + '": ' + (sh.getLastRow() - 1) + '줄' +
      (missing.length ? ' / 제목 줄에 없는 칸: ' + missing.join(', ') : ''));
  });
  const wh = tg('getWebhookInfo', {});
  if (!wh.ok) console.log('❌ 웹훅: 봇 토큰을 확인해 주세요. ' + JSON.stringify(wh));
  else {
    const same = wh.result.url === expectedHookUrl();
    console.log(ok(same) + ' 웹훅(✅수락 버튼): ' + (same ? '연결됨' : '주소가 달라요 → setup 을 다시 실행하세요') +
      (wh.result.pending_update_count ? ' / 밀린 알림 ' + wh.result.pending_update_count + '개' : '') +
      (wh.result.last_error_message ? ' / 마지막 오류: ' + wh.result.last_error_message + ' (' +
        Utilities.formatDate(new Date(wh.result.last_error_date * 1000), TZ, 'MM-dd HH:mm') + ')' : ''));
  }
  const regions = getRegions();
  console.log(ok(regions.length) + ' 픽업 장소: ' + (regions.length
    ? regions.map((r) => r.name + ' ' + r.spots.length + '곳').join(', ')
    : '없음 → 픽업장소 탭 1행이 "지역 | 픽업위치 | 동네 | 지도링크" 인지, 2행부터 지역·픽업위치가 채워져 있는지 확인'));
}

/** 봇이 반응하지 않을 때 실행해서 로그의 last_error_message 를 확인하세요. */
function checkWebhook() {
  console.log(JSON.stringify(tg('getWebhookInfo', {}), null, 2));
}

// =====================================================================
//  도우미
// =====================================================================

function requestView(r, withDriverPhone, drivers) {
  drivers = drivers || readTable('drivers');
  const byId = {};
  drivers.forEach((d) => { byId[d.ID] = d; });
  const spot = spotOf(r);
  const accepted = byId[r['수락운전자']];
  const view = {
    id: r.ID, time: r['신청시각'], status: statusKey(r['상태']), region: r['지역'], spot: spot,
    applicant: { name: r['신청자'], phone: withDriverPhone ? r['연락처'] : '', purpose: r['이동목적'] },
    rideTime: r['탑승시간'], rideLabel: r['탑승시간'] ? rideLabel(r['탑승시간']) : '',
    trip: r['구분'], people: Number(r['인원']) || (r['구분'] ? 1 : 0), points: Number(r['포인트']) || 0,
    sentCount: splitIds(r['보낸운전자']).length, rejectedCount: splitIds(r['거절한운전자']).length,
    driver: accepted ? publicDriver(accepted, withDriverPhone) : null,
  };
  // 수락 화면 아래에 보여 줄 "픽업 동네에 사는 차량소지자" 연락처
  if (withDriverPhone && view.status === 'accepted' && spot.area) {
    view.areaDrivers = drivers
      .filter((d) => d.ID !== r['수락운전자'] && d['거주지'].indexOf(spot.area) >= 0)
      .map((d) => publicDriver(d, true));
  }
  return view;
}

function publicDriver(d, withPhone) {
  if (!d) return null;
  return {
    id: d.ID, name: d['이름'], car: d['차량번호'], phone: withPhone ? d['연락처'] : '',
    region: d['지역'], home: d['거주지'], linked: !!d['텔레그램ID'],
  };
}

function listDrivers(region, uid) {
  return readTable('drivers')
    .filter((d) => d['지역'] === region && d['텔레그램ID'] !== uid)
    .map((d) => publicDriver(d, true))
    .sort((a, b) => (b.linked - a.linked) || a.name.localeCompare(b.name, 'ko'));
}

function getRegions() {
  const regions = [];
  const map = {};
  readTable('spots').forEach((s) => {
    const name = s['지역'];
    if (!name || !s['픽업위치']) return;
    if (!map[name]) regions.push(map[name] = { name: name, spots: [] });
    map[name].spots.push({ name: s['픽업위치'], area: s['동네'], map: s['지도링크'] || mapLink(name, s['픽업위치']) });
  });
  return regions;
}

function getSpot(region, name) {
  const r = getRegions().filter((x) => x.name === region)[0];
  return r ? r.spots.filter((s) => s.name === name)[0] || null : null;
}

function mapLink(region, spot) {
  return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(region + ' ' + spot.replace(/[()]/g, ' '));
}

/** 요청에 담긴 픽업 위치 (목록 장소 또는 직접 입력한 장소) */
function spotOf(r) {
  let spot;
  if (r['직접입력']) {
    spot = { name: r['픽업위치'], area: '', custom: true, map: r['위치링크'] || mapLink(r['지역'], r['픽업위치']) };
    const m = /[?&]q=(-?[\d.]+),(-?[\d.]+)/.exec(spot.map);
    if (m) { spot.lat = Number(m[1]); spot.lng = Number(m[2]); }
  } else {
    spot = getSpot(r['지역'], r['픽업위치']) || { name: r['픽업위치'], area: '', map: mapLink(r['지역'], r['픽업위치']) };
    spot = Object.assign({}, spot);
  }
  spot.memo = r['상세위치'] || '';
  return spot;
}

function expireIfNeeded(r) {
  if (r['상태'] !== STATUS.wait) return;
  let t;
  try { t = Utilities.parseDate(r['탑승시간'] || r['신청시각'], TZ, 'yyyy-MM-dd HH:mm').getTime(); } catch (_) { return; }
  if (Date.now() - t > EXPIRE_MINUTES * 60000) closeRequest(r, STATUS.expired);
}

/** 대기 중인 요청을 취소/만료로 닫고 운전자들에게 온 알림의 버튼을 없앤다. */
function closeRequest(r, status) {
  r['상태'] = status;
  r['처리시각'] = nowText();
  writeRow('requests', r);
  const note = status === STATUS.canceled ? '🚫 신청자가 요청을 취소했어요.' : '⏰ 시간이 지나 요청이 마감됐어요.';
  const msgs = JSON.parse(r['메시지'] || '{}');
  Object.keys(msgs).forEach((k) => {
    tg('editMessageText', { chat_id: msgs[k][0], message_id: msgs[k][1], parse_mode: 'HTML',
      text: driverAlertText(r) + '\n\n' + note });
  });
}

/** 운전자 마일리지: 수락한 요청의 포인트 합계 (전체 / 이번 달) */
function driverPoints(driverId, requests) {
  const month = Utilities.formatDate(new Date(), TZ, 'yyyy-MM');
  const out = { total: 0, month: 0, rides: 0 };
  (requests || readTable('requests')).forEach((r) => {
    if (r['상태'] !== STATUS.accepted || r['수락운전자'] !== driverId) return;
    const p = Number(r['포인트']) || 0;
    out.total += p;
    out.rides++;
    if ((r['탑승시간'] || r['신청시각']).slice(0, 7) === month) out.month += p;
  });
  return out;
}

function expectedHookUrl() { return WEB_APP_URL + '?hook=' + encodeURIComponent(HOOK_SECRET); }

/**
 * 텔레그램 버튼(✅ 수락)은 웹훅으로 들어온다. 코드를 새로 붙여넣으며 HOOK_SECRET 이나 WEB_APP_URL 이 바뀌면
 * 웹훅이 끊겨 수락 버튼이 먹지 않으므로, 미니앱이 열릴 때 (3시간에 한 번) 확인하고 저절로 다시 연결한다.
 */
function ensureWebhook() {
  if (!/\/exec$/.test(WEB_APP_URL) || BOT_TOKEN.indexOf(':') < 0) return;
  const cache = CacheService.getScriptCache();
  if (cache.get('webhook-ok')) return;
  const info = tg('getWebhookInfo', {});
  if (!info.ok) return;
  if (info.result.url !== expectedHookUrl()) {
    const res = tg('setWebhook', { url: expectedHookUrl(), allowed_updates: ['message', 'callback_query'] });
    console.log('웹훅 다시 연결:', JSON.stringify(res));
    if (!res.ok) return;
  }
  cache.put('webhook-ok', '1', 10800);
}

function statusKey(s) {
  return { '대기': 'waiting', '수락': 'accepted', '거절': 'rejected', '취소': 'canceled', '만료': 'expired' }[s] || 'waiting';
}
function statusLabel(r) { return r['상태']; }

function findRequest(id) {
  return id ? readTable('requests').filter((r) => r.ID === id)[0] || null : null;
}
function findDriverByTg(uid) {
  return readTable('drivers').filter((d) => d['텔레그램ID'] === uid)[0] || null;
}

/** 텔레그램 미니앱 initData 서명을 확인하고 사용자 정보를 돌려준다. */
function verifyInitData(initData) {
  if (!initData) return null;
  const params = {};
  String(initData).split('&').forEach((pair) => {
    const i = pair.indexOf('=');
    if (i < 0) return;
    const dec = (s) => decodeURIComponent(s.replace(/\+/g, '%20'));
    params[dec(pair.slice(0, i))] = dec(pair.slice(i + 1));
  });
  const hash = params.hash;
  if (!hash) return null;
  delete params.hash;
  const check = Object.keys(params).sort().map((k) => k + '=' + params[k]).join('\n');
  const secret = Utilities.computeHmacSha256Signature(Utilities.newBlob(BOT_TOKEN).getBytes(),
    Utilities.newBlob('WebAppData').getBytes());
  const sig = Utilities.computeHmacSha256Signature(Utilities.newBlob(check).getBytes(), secret);
  const hex = sig.map((b) => ('0' + (b & 0xff).toString(16)).slice(-2)).join('');
  if (hex !== hash) return null;
  if (Date.now() / 1000 - Number(params.auth_date || 0) > 7 * 86400) return null; // 일주일 지난 화면은 다시 열기
  try {
    return JSON.parse(params.user);
  } catch (_) {
    return null;
  }
}

function tg(method, payload) {
  try {
    const res = UrlFetchApp.fetch('https://api.telegram.org/bot' + BOT_TOKEN + '/' + method, {
      method: 'post', contentType: 'application/json', payload: JSON.stringify(payload), muteHttpExceptions: true,
    });
    return JSON.parse(res.getContentText());
  } catch (err) {
    console.error(method, err);
    return { ok: false };
  }
}

function sheet(key) {
  const def = SHEETS[key];
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(def.name);
  if (!sh) {
    sh = ss.insertSheet(def.name);
    sh.appendRow(def.headers);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, def.headers.length).setFontWeight('bold');
    // 전화번호·시각·ID 가 숫자/날짜로 바뀌지 않도록 모두 텍스트로
    sh.getRange(1, 1, sh.getMaxRows(), def.headers.length).setNumberFormat('@');
    if (key === 'spots') sh.getRange(2, 1, DEFAULT_SPOTS.length, 4).setValues(DEFAULT_SPOTS);
  } else if (!sheetChecked[key]) {
    // 새 버전에서 칸이 늘어났으면 (예: 탑승시간) 제목 줄에 이어 붙인다.
    const have = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0].map(String);
    def.headers.forEach((h, i) => {
      if (have.indexOf(h) < 0) {
        sh.getRange(1, i + 1).setValue(h).setFontWeight('bold');
        sh.getRange(2, i + 1, sh.getMaxRows() - 1, 1).setNumberFormat('@');
      }
    });
  }
  sheetChecked[key] = true;
  return sh;
}
const sheetChecked = {};

function readTable(key) {
  const sh = sheet(key);
  const values = sh.getDataRange().getValues();
  const headers = values.shift();
  return values.map((row, i) => {
    const o = { _row: i + 2 };
    headers.forEach((h, j) => {
      const v = row[j];
      // 칸 서식이 텍스트가 아니면 시트가 '2026-12-22 10:30' 같은 값을 날짜로 바꿔 버린다. 원래 글자로 되돌린다.
      o[h] = v instanceof Date ? Utilities.formatDate(v, TZ, 'yyyy-MM-dd HH:mm') : String(v === null || v === undefined ? '' : v).trim();
    });
    return o;
  }).filter((o) => o[headers[0]] !== '');
}

function appendRow(key, obj) {
  sheet(key).appendRow(SHEETS[key].headers.map((h) => obj[h] || ''));
}

function writeRow(key, obj) {
  const headers = SHEETS[key].headers;
  sheet(key).getRange(obj._row, 1, 1, headers.length).setValues([headers.map((h) => obj[h] || '')]);
}

function withLock(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

function claimOnce(key) {
  const cache = CacheService.getScriptCache();
  if (cache.get(key)) return false;
  cache.put(key, '1', 21600);
  return true;
}

function nowText() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm'); }
function splitIds(s) { return String(s || '').split(',').filter(Boolean); }
function clean(s, max) { return String(s || '').replace(/[\r\n\t]+/g, ' ').replace(/^[=+\-@]+/, '').trim().slice(0, max); }
function cleanPhone(s) {
  const d = String(s || '').replace(/\D/g, '').slice(0, 11);
  if (d.length < 9) return '';
  return d.length === 11 ? d.replace(/(\d{3})(\d{4})(\d{4})/, '$1-$2-$3') : d.replace(/(\d{2,3})(\d{3,4})(\d{4})/, '$1-$2-$3');
}
function esc(s) { return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function json(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
