// Opens HQ's sign-in link the way a browser does and returns the cookies to send (st: the access
// token, ss: the browser session that approving and changing settings need). Memoized per link.
const jars = new Map();
export async function signIn(url) {
  if (!jars.has(url)) { const r = await fetch(url, { redirect: 'manual' }); jars.set(url, r.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')); }
  return jars.get(url);
}
