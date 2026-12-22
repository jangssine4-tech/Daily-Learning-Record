/* 학부모 앱 로그인 (게이트 G)
   학부모 링크의 토큰(32자리 16진수)이 parentDigest 에 살아 있으면, 그 토큰과 형제 토큰만 담긴 학부모 전용 로그인을 줍니다.
   토큰·개인정보는 로그에 남기지 않습니다. */
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onDocumentWritten } = require('firebase-functions/v2/firestore');
const admin = require('firebase-admin');
const crypto = require('crypto');

admin.initializeApp();
const db = admin.firestore();
const HEX = /^[0-9a-f]{32}$/;

async function alive(tok) {
  const d = await db.collection('parentDigest').doc(tok).get();
  return d.exists && d.get('on') !== false ? d : null;
}

exports.parentLogin = onCall({ region: 'asia-northeast3', maxInstances: 10, cors: true }, async (req) => {
  const tok = req.data && req.data.t;
  if (typeof tok !== 'string' || !HEX.test(tok)) throw new HttpsError('invalid-argument', 'invalid');
  const me = await alive(tok);
  if (!me) throw new HttpsError('permission-denied', 'denied');

  const pt = [tok];
  const sibs = me.get('sibs');
  if (Array.isArray(sibs)) {
    for (const s of sibs.slice(0, 8)) {
      const t = s && s.t;
      if (typeof t === 'string' && HEX.test(t) && !pt.includes(t) && (await alive(t))) pt.push(t);
    }
  }
  // 같은 학부모(본인 토큰)는 늘 같은 uid — 토큰 자체는 uid 에 넣지 않습니다
  const uid = 'p_' + crypto.createHash('sha256').update(tok).digest('hex').slice(0, 40);
  const token = await admin.auth().createCustomToken(uid, { parent: true, pt });
  return { token };
});

/* 숙제 체크 상태를 학부모 앱으로 자동 전달
   학생 폰이 homeLogs/{학생__단계__레슨} 를 저장하면, 일지 앱이 꺼져 있어도 서버가 그 체크 상태를
   parentDigest/{토큰}.hw.{숙제가 나온 날}.c 에 옮겨요. (일지 앱의 _pdHwRelay 와 같은 일을 해요 — 둘이 겹쳐도 같은 값이에요)
   학부모 토큰은 학생 정보(students/{학생}.parentToken)에서 서버가 직접 읽어요. 토큰·개인정보는 로그에 남기지 않아요. */
const DB_REGION = 'asia-northeast3';   // Firestore 데이터베이스와 같은 위치여야 해요

const hcSafe = (x) => String(x || '').replace(/[^\w가-힣]/g, '_');

function checksOf(log) {
  const c = {};
  const e = (log && log.e) || {};
  Object.keys(e).forEach((id) => { if (e[id]) c[id] = +e[id] || 1; });
  if (log && log.sp && log.sp.at) c._sp = log.sp.at;
  return c;
}

exports.relayHomeLog = onDocumentWritten({ document: 'homeLogs/{id}', region: DB_REGION, maxInstances: 10 }, async (event) => {
  const after = event.data && event.data.after;
  if (!after || !after.exists) return;
  const log = after.data() || {};
  const sid = String(log.sid || '');
  if (!sid) return;

  // 지금 학생 홈체크 화면의 숙제(단계·레슨·날짜)와 같은 기록만 전달해요 (예전 숙제 기록은 건드리지 않아요)
  const ro = await db.collection('homeRoster').doc(sid).get();
  if (!ro.exists) return;
  const key = ro.get('key'), les = ro.get('les'), rdate = ro.get('rdate');
  if (!les || !rdate || !/^\d{4}-\d{2}-\d{2}$/.test(String(rdate))) return;
  const k = hcSafe(key) + '__' + hcSafe(les);
  if (sid + '__' + k !== event.params.id) return;

  const st = await db.collection('students').doc(sid).get();
  const tok = st.exists ? st.get('parentToken') : '';
  if (typeof tok !== 'string' || !HEX.test(tok)) return;

  const u = { upd: Date.now() };
  u['hw.' + rdate + '.c'] = checksOf(log);
  u['hw.' + rdate + '.ck'] = k;
  try {
    await db.collection('parentDigest').doc(tok).update(u);   // update 라서 중지된 링크의 문서는 다시 생기지 않아요
  } catch (e) {
    if (!(e && (e.code === 5 || e.code === 'not-found'))) throw e;
  }
});

/* 학부모 응원 보내기 (학부모 앱 → 학생 홈체크)
   학부모 로그인(parent 클레임)이 본인 토큰(pt)에 든 아이에게만, 하루 1번(한국 시간), 60자 이내로 보낼 수 있어요.
   응원은 homeCheers/{학생} 에 두어요 — 학생 폰은 학부모 토큰을 모르고, 이 문서에도 토큰은 넣지 않아요.
   학부모 앱에 보여 줄 '보낸 응원'은 parentDigest/{토큰}.cheer 에 같이 남겨요. 토큰·개인정보는 로그에 남기지 않아요. */
const kstDay = (ms) => new Date(ms + 9 * 3600 * 1000).toISOString().slice(0, 10);

exports.sendCheer = onCall({ region: 'asia-northeast3', maxInstances: 10, cors: true }, async (req) => {
  const tk = req.auth && req.auth.token;
  if (!tk || tk.parent !== true) throw new HttpsError('permission-denied', 'denied');
  const tok = req.data && req.data.t;
  let msg = req.data && req.data.m;
  if (typeof tok !== 'string' || !HEX.test(tok) || typeof msg !== 'string') throw new HttpsError('invalid-argument', 'invalid');
  if (!Array.isArray(tk.pt) || !tk.pt.includes(tok)) throw new HttpsError('permission-denied', 'denied');
  msg = msg.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!msg || Array.from(msg).length > 60) throw new HttpsError('invalid-argument', 'msg');
  if (!(await alive(tok))) throw new HttpsError('permission-denied', 'denied');

  const q = await db.collection('students').where('parentToken', '==', tok).limit(1).get();
  if (q.empty) throw new HttpsError('failed-precondition', 'nostudent');
  const sid = q.docs[0].id;
  const now = Date.now(), day = kstDay(now);
  const ref = db.collection('homeCheers').doc(sid);
  await db.runTransaction(async (tx) => {
    const cur = await tx.get(ref);
    if (cur.exists && cur.get('d') === day) throw new HttpsError('resource-exhausted', 'limit');   // 하루 1번
    tx.set(ref, { t: msg, at: now, d: day, seen: 0 });
  });
  try {
    await db.collection('parentDigest').doc(tok).update({ cheer: { t: msg, at: now, d: day }, cheerSeen: 0 });
  } catch (e) {
    if (!(e && (e.code === 5 || e.code === 'not-found'))) throw e;
  }
  return { at: now, d: day };
});

/* 학생이 '고마워요'를 누르면(homeCheers.seen) 학부모 앱에 '아이가 확인했어요'가 보이게 옮겨요 */
exports.relayCheerSeen = onDocumentWritten({ document: 'homeCheers/{sid}', region: DB_REGION, maxInstances: 10 }, async (event) => {
  const after = event.data && event.data.after;
  if (!after || !after.exists) return;
  const a = after.data() || {};
  const before = event.data.before && event.data.before.exists ? event.data.before.data() : {};
  if (!a.seen || a.seen !== a.at || before.seen === a.seen) return;
  const st = await db.collection('students').doc(event.params.sid).get();
  const tok = st.exists ? st.get('parentToken') : '';
  if (typeof tok !== 'string' || !HEX.test(tok)) return;
  try {
    await db.collection('parentDigest').doc(tok).update({ cheerSeen: a.seen });
  } catch (e) {
    if (!(e && (e.code === 5 || e.code === 'not-found'))) throw e;
  }
});
