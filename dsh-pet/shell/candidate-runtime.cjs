'use strict';

const path = require('node:path');

const CANDIDATE_IDENTITY = Object.freeze({
  petShellCandidate: true,
  name: 'dsh-pet-shell-candidate',
  appId: 'icu.linhaoting.dsh-pet.shell.candidate',
  productName: 'dsh-pet-shell-candidate',
  executableName: 'dsh-pet-shell-candidate',
});

function assertCandidateMetadata(packageMetadata) {
  for (const [key, expected] of Object.entries(CANDIDATE_IDENTITY)) {
    if (packageMetadata?.[key] !== expected) {
      throw new Error(`candidate package metadata mismatch: ${key}`);
    }
  }
}

function isLoopbackHostname(hostname) {
  const normalized = hostname.toLowerCase();
  if (normalized === 'localhost' || normalized === '[::1]' || normalized === '::1') return true;
  const match = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(normalized);
  return !!match && Number(match[1]) === 127 && match.slice(2).every((part) => Number(part) <= 255);
}

const guardedSessions = new WeakSet();

function allowsCandidateRequest(raw) {
  try {
    const url = new URL(raw);
    if (['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) {
      return !url.username && !url.password && isLoopbackHostname(url.hostname);
    }
    // Windows app resources use absolute drive-letter URLs; an empty host alone also admits UNC forms.
    if (url.protocol === 'file:') {
      return !url.hostname && /^\/[a-z]:\//i.test(url.pathname) && !/%(?:2f|5c)/i.test(url.pathname);
    }
    return url.protocol === 'blob:' || url.protocol === 'data:';
  } catch {
    return false;
  }
}

function protectCandidateSession(session) {
  if (!session || typeof session.webRequest?.onBeforeRequest !== 'function') {
    throw new Error('候选会话缺少网络请求保护接口');
  }
  if (guardedSessions.has(session)) return;
  session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    callback({ cancel: !allowsCandidateRequest(details?.url) });
  });
  guardedSessions.add(session);
}

function createCandidatePolicy({ packageMetadata, execPath }) {
  assertCandidateMetadata(packageMetadata);
  const dataRoot = path.join(path.dirname(path.resolve(execPath)), 'candidate-data');
  return Object.freeze({
    dataRoot,
    configPath: path.join(dataRoot, 'config.json'),
    logPath: path.join(dataRoot, 'shell.log'),
    applyToApp(app) {
      app.setPath('userData', dataRoot);
    },
    protectSession: protectCandidateSession,
    allowsEndpoint(url) {
      return (
        (url.protocol === 'http:' || url.protocol === 'https:') &&
        !url.username &&
        !url.password &&
        isLoopbackHostname(url.hostname)
      );
    },
  });
}

module.exports = { CANDIDATE_IDENTITY, assertCandidateMetadata, createCandidatePolicy };
