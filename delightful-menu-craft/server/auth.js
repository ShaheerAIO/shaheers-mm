/**
 * auth.js — who is calling. Verifies the Cognito ID token the browser sends as
 * `Authorization: Bearer <token>` and returns { sub, email }, or null.
 *
 * Only identities that came through the Microsoft Entra identity provider
 * (COGNITO_IDP_NAME) count. There is no break-glass account: a Cognito-native
 * user is refused even with a valid token. The aioapp.com domain rule is
 * enforced by sign_in() in the database, not here.
 *
 * AUTH_MODE=dev accepts unsigned "dev:<base64url JSON {email}>" tokens for local
 * development and tests. It refuses to start when NODE_ENV=production.
 * AUTH_MODE=off refuses everyone — for a deployment whose Cognito pool isn't ready.
 */
function createAuth(env = process.env) {
  const mode = ['dev', 'off'].includes(env.AUTH_MODE) ? env.AUTH_MODE : 'cognito';
  if (mode === 'dev' && env.NODE_ENV === 'production') {
    throw new Error('AUTH_MODE=dev is not allowed with NODE_ENV=production');
  }

  let verifier = null;
  if (mode === 'cognito') {
    for (const k of ['COGNITO_USER_POOL_ID', 'COGNITO_CLIENT_ID', 'COGNITO_IDP_NAME']) {
      if (!env[k]) throw new Error(`${k} is not set`);
    }
    const { CognitoJwtVerifier } = require('aws-jwt-verify');
    verifier = CognitoJwtVerifier.create({
      userPoolId: env.COGNITO_USER_POOL_ID,
      tokenUse: 'id',
      clientId: env.COGNITO_CLIENT_ID,
    });
  }

  async function verify(token) {
    if (!token || mode === 'off') return null;
    if (mode === 'dev') {
      if (!token.startsWith('dev:')) return null;
      try {
        const { email } = JSON.parse(Buffer.from(token.slice(4), 'base64url').toString());
        if (!email || typeof email !== 'string') return null;
        return { sub: 'dev-' + email.toLowerCase(), email };
      } catch {
        return null;
      }
    }
    let claims;
    try {
      claims = await verifier.verify(token);
    } catch {
      return null;
    }
    let ids = claims.identities || [];
    if (typeof ids === 'string') {
      try { ids = JSON.parse(ids); } catch { ids = []; }
    }
    const viaEntra = Array.isArray(ids) && ids.some((i) => i && i.providerName === env.COGNITO_IDP_NAME);
    if (!viaEntra || !claims.sub || !claims.email) return null;
    return { sub: String(claims.sub), email: String(claims.email) };
  }

  async function fromRequest(req) {
    const m = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
    return m ? verify(m[1]) : null;
  }

  return { mode, verify, fromRequest };
}

module.exports = { createAuth };
