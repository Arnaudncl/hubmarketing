// Connexion par empreinte / visage (clés d'accès WebAuthn, « passkeys »).
//
// Un utilisateur déjà connecté (mot de passe) enregistre une clé sur son téléphone ; le téléphone garde la
// clé privée, débloquée par l'empreinte ou le visage. Ensuite, la connexion se fait sans identifiant ni
// mot de passe : le téléphone propose ses clés pour ce site, le serveur vérifie la signature et ouvre la
// même session qu'une connexion par mot de passe (issueSession, fourni par index.js).
//
// Les clés d'accès exigent un NOM DE DOMAINE (jamais une adresse IP) : le site doit être ouvert par
// https://outils.house-store.com:4443/ (ou localhost en développement). Liste : PASSKEY_RP_IDS.
//
// Stockage : <cache>/passkeys.json, uniquement des clés PUBLIQUES (rien de secret).

import fs from 'node:fs';
import path from 'node:path';
import { Buffer } from 'node:buffer';
import express from 'express';
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from '@simplewebauthn/server';

const CHALLENGE_TTL_MS = 5 * 60_000;
const b64url = {
  encode: (bytes) => Buffer.from(bytes).toString('base64url'),
  decode: (text) => new Uint8Array(Buffer.from(String(text || ''), 'base64url')),
};

export function createPasskeys({
  storePath,
  rpName = 'House Insight',
  allowedRpIds = ['outils.house-store.com', 'localhost'],
  currentUser,          // (req) => { username, mode } | null  (session ouverte)
  canUsePasskey,        // (username, mode) => true | 'message d'erreur'
  issueSession,         // (req, res, { username, mode, via }) => envoie la réponse de connexion
  loginAllowed = () => true, // (req) => true | { status, body }
  log = () => {},
}) {
  const rpIds = allowedRpIds.map((h) => String(h || '').trim().toLowerCase()).filter(Boolean);

  // ---- Stockage ----
  const load = () => {
    try {
      const data = JSON.parse(fs.readFileSync(storePath, 'utf8'));
      return Array.isArray(data?.credentials) ? data.credentials : [];
    } catch { return []; }
  };
  const save = (credentials) => {
    fs.mkdirSync(path.dirname(storePath), { recursive: true });
    const tmp = `${storePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ credentials }, null, 2), 'utf8');
    fs.renameSync(tmp, storePath);
  };

  // ---- Défis (à usage unique, 5 min) ----
  const challenges = new Map(); // challenge -> { kind, username, mode, rpId, exp }
  const putChallenge = (challenge, data) => {
    const now = Date.now();
    for (const [k, v] of challenges) if (v.exp < now) challenges.delete(k);
    challenges.set(challenge, { ...data, exp: now + CHALLENGE_TTL_MS });
  };
  const takeChallenge = (response, kind) => {
    let challenge = '';
    try {
      challenge = JSON.parse(Buffer.from(String(response?.response?.clientDataJSON || ''), 'base64url').toString('utf8')).challenge;
    } catch { /* réponse illisible */ }
    const entry = challenge && challenges.get(challenge);
    if (!entry) return null;
    challenges.delete(challenge);
    if (entry.kind !== kind || entry.exp < Date.now()) return null;
    return { challenge, ...entry };
  };

  // ---- Site appelant : nom de domaine autorisé + origine exacte (protocole, nom, port) ----
  const siteOf = (req) => {
    const rpId = String(req.hostname || '').toLowerCase();
    if (!rpIds.includes(rpId)) {
      const isIp = /^[\d.]+$/.test(rpId) || rpId.includes(':');
      return {
        error: isIp
          ? 'La connexion par empreinte demande l’adresse https://outils.house-store.com:4443/app/ (pas une adresse IP).'
          : `Connexion par empreinte non disponible sur « ${rpId} ».`,
      };
    }
    const proto = req.secure || String(req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https' ? 'https' : 'http';
    if (proto !== 'https' && rpId !== 'localhost') return { error: 'La connexion par empreinte demande une adresse en https.' };
    return { rpId, origin: `${proto}://${req.headers.host}` };
  };
  const fail = (res, status, message, code = 'PASSKEY_ERROR') => res.status(status).json({ ok: false, code, message });

  const router = express.Router();

  // Enregistrement d'une clé pour l'utilisateur connecté.
  router.post('/register/options', async (req, res) => {
    const user = currentUser(req);
    if (!user) return fail(res, 401, 'Connectez-vous d’abord avec votre mot de passe.', 'AUTH_REQUIRED');
    const site = siteOf(req);
    if (site.error) return fail(res, 400, site.error, 'PASSKEY_HOST');
    const allowed = canUsePasskey(user.username, user.mode);
    if (allowed !== true) return fail(res, 403, allowed || 'Compte non autorisé.');
    const mine = load().filter((c) => c.username === user.username && c.rpId === site.rpId);
    const options = await generateRegistrationOptions({
      rpName,
      rpID: site.rpId,
      userName: user.username,
      userDisplayName: user.username,
      userID: new TextEncoder().encode(user.username),
      attestationType: 'none',
      excludeCredentials: mine.map((c) => ({ id: c.id, transports: c.transports })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required', authenticatorAttachment: 'platform' },
    });
    putChallenge(options.challenge, { kind: 'register', username: user.username, mode: user.mode, rpId: site.rpId });
    res.json({ ok: true, options });
  });

  router.post('/register/verify', async (req, res) => {
    const user = currentUser(req);
    if (!user) return fail(res, 401, 'Session expirée : reconnectez-vous.', 'AUTH_REQUIRED');
    const site = siteOf(req);
    if (site.error) return fail(res, 400, site.error, 'PASSKEY_HOST');
    const response = req.body?.response;
    const pending = takeChallenge(response, 'register');
    if (!pending || pending.username !== user.username || pending.rpId !== site.rpId) {
      return fail(res, 400, 'Demande expirée : recommencez.');
    }
    let verification;
    try {
      verification = await verifyRegistrationResponse({
        response,
        expectedChallenge: pending.challenge,
        expectedOrigin: site.origin,
        expectedRPID: site.rpId,
        requireUserVerification: true,
      });
    } catch (e) {
      return fail(res, 400, `Clé refusée : ${e.message}`);
    }
    if (!verification.verified || !verification.registrationInfo) return fail(res, 400, 'Clé refusée.');
    const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
    const label = String(req.body?.label || '').trim().slice(0, 60) || 'Téléphone';
    const credentials = load().filter((c) => c.id !== credential.id);
    credentials.push({
      id: credential.id,
      publicKey: b64url.encode(credential.publicKey),
      counter: credential.counter,
      transports: credential.transports || response?.response?.transports || [],
      username: user.username,
      mode: user.mode,
      rpId: site.rpId,
      label,
      deviceType: credentialDeviceType,
      backedUp: !!credentialBackedUp,
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
    });
    save(credentials);
    log({ user: user.username, action: `Connexion par empreinte activée (${label})` });
    res.json({ ok: true, message: 'Connexion par empreinte activée sur cet appareil.' });
  });

  // Connexion : le téléphone propose ses clés pour ce site (aucun identifiant à saisir).
  router.post('/login/options', async (req, res) => {
    const gate = loginAllowed(req);
    if (gate !== true) return res.status(gate.status).json(gate.body);
    const site = siteOf(req);
    if (site.error) return fail(res, 400, site.error, 'PASSKEY_HOST');
    const options = await generateAuthenticationOptions({ rpID: site.rpId, userVerification: 'required', allowCredentials: [] });
    putChallenge(options.challenge, { kind: 'login', rpId: site.rpId });
    res.json({ ok: true, options });
  });

  router.post('/login/verify', async (req, res) => {
    const gate = loginAllowed(req);
    if (gate !== true) return res.status(gate.status).json(gate.body);
    const site = siteOf(req);
    if (site.error) return fail(res, 400, site.error, 'PASSKEY_HOST');
    const response = req.body?.response;
    const pending = takeChallenge(response, 'login');
    if (!pending || pending.rpId !== site.rpId) return fail(res, 400, 'Demande expirée : recommencez.');
    const credentials = load();
    const stored = credentials.find((c) => c.id === String(response?.id || '') && c.rpId === site.rpId);
    if (!stored) return fail(res, 401, 'Clé inconnue : elle a peut-être été supprimée. Connectez-vous avec le mot de passe puis réactivez l’empreinte.', 'PASSKEY_UNKNOWN');
    let verification;
    try {
      verification = await verifyAuthenticationResponse({
        response,
        expectedChallenge: pending.challenge,
        expectedOrigin: site.origin,
        expectedRPID: site.rpId,
        credential: { id: stored.id, publicKey: b64url.decode(stored.publicKey), counter: stored.counter, transports: stored.transports },
        requireUserVerification: true,
      });
    } catch (e) {
      return fail(res, 401, `Empreinte refusée : ${e.message}`);
    }
    if (!verification.verified) return fail(res, 401, 'Empreinte refusée.');
    const allowed = canUsePasskey(stored.username, stored.mode);
    if (allowed !== true) return fail(res, 403, allowed || 'Compte désactivé.');
    stored.counter = verification.authenticationInfo.newCounter;
    stored.lastUsedAt = new Date().toISOString();
    save(credentials);
    return issueSession(req, res, { username: stored.username, mode: stored.mode, via: 'passkey' });
  });

  // Clés de l'utilisateur connecté (gestion depuis l'appli).
  router.get('/list', (req, res) => {
    const user = currentUser(req);
    if (!user) return fail(res, 401, 'Connexion requise.', 'AUTH_REQUIRED');
    const items = load().filter((c) => c.username === user.username)
      .map(({ id, label, rpId, createdAt, lastUsedAt }) => ({ id, label, rpId, createdAt, lastUsedAt }));
    res.json({ ok: true, items });
  });
  router.delete('/:id', (req, res) => {
    const user = currentUser(req);
    if (!user) return fail(res, 401, 'Connexion requise.', 'AUTH_REQUIRED');
    const credentials = load();
    const target = credentials.find((c) => c.id === req.params.id && c.username === user.username);
    if (!target) return fail(res, 404, 'Clé introuvable.');
    save(credentials.filter((c) => c !== target));
    log({ user: user.username, action: `Connexion par empreinte supprimée (${target.label})` });
    res.json({ ok: true });
  });

  return {
    router,
    // Suppression de toutes les clés d'un compte (compte supprimé, téléphone perdu).
    revokeUser(username) {
      const credentials = load();
      const kept = credentials.filter((c) => c.username !== username);
      if (kept.length !== credentials.length) save(kept);
      return credentials.length - kept.length;
    },
  };
}
