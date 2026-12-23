import http from 'node:http';
import https from 'node:https';

// node:https instead of fetch because homelab boxes usually have self-signed certs and
// fetch has no per-request opt-out. `insecure` is opt-in per connector.
export function httpJson(url, { method = 'GET', headers = {}, body, insecure = false, timeout = 10_000 } = {}) {
  const u = new URL(url);
  const tls = u.protocol === 'https:';
  return new Promise((resolve, reject) => {
    const req = (tls ? https : http).request(u, { method, headers, timeout, ...(tls && { rejectUnauthorized: !insecure }) }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (d) => (data += d));
      res.on('end', () => {
        if (res.statusCode >= 400) return reject(new Error(`${method} ${u.pathname} failed: ${res.statusCode} ${res.statusMessage}`));
        try { resolve(JSON.parse(data)); } catch { reject(new Error(`${method} ${u.pathname} returned non-JSON`)); }
      });
    });
    req.on('timeout', () => req.destroy(new Error(`${u.host} timed out`)));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}
