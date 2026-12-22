// The editor signs in with one password. The cookie holds an expiry time and a signature.
import { createHmac, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const WEEK = 7 * 24 * 3600 * 1000;
const same = (a, b) => timingSafeEqual(createHash('sha256').update(String(a)).digest(), createHash('sha256').update(String(b)).digest());

export const readCookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(c => {
  const i = c.indexOf('=');
  return i < 0 ? ['', ''] : [c.slice(0, i).trim(), c.slice(i + 1).trim()];
}));

export function createAuth({ password, secret, cronSecret, secure }) {
  const key = secret || randomBytes(32).toString('hex');
  // Changing the password signs everyone out.
  const sign = exp => createHmac('sha256', key).update(`${exp}.${password}`).digest('hex');
  const options = { httpOnly: true, sameSite: 'strict', secure, path: '/' };

  return {
    enabled: !!password,
    login(res, attempt) {
      if (!password || !same(attempt ?? '', password)) return false;
      const exp = Date.now() + WEEK;
      res.cookie('steel_editor', `${exp}.${sign(exp)}`, { ...options, maxAge: WEEK });
      return true;
    },
    logout: res => res.clearCookie('steel_editor', options),
    isEditor(req) {
      if (!password) return false;
      const [exp, mark] = (readCookies(req).steel_editor || '').split('.');
      return !!mark && Number(exp) > Date.now() && same(mark, sign(exp));
    },
    isCron: req => !!cronSecret && same(req.headers.authorization || '', `Bearer ${cronSecret}`),
  };
}
