/* 학부모 앱 로그인 (게이트 G)
   학부모 링크의 토큰(32자리 16진수)이 parentDigest 에 살아 있으면, 그 토큰과 형제 토큰만 담긴 학부모 전용 로그인을 줍니다.
   토큰·개인정보는 로그에 남기지 않습니다. */
const { onCall, HttpsError } = require('firebase-functions/v2/https');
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
