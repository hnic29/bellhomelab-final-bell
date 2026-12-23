// Alerts: ntfy (self-hosted friendly) and/or a generic webhook (Discord, Slack, Gotify-style JSON).
export function makeNotifier({ ntfyUrl, webhookUrl }) {
  if (!ntfyUrl && !webhookUrl) return null;
  return async (r) => {
    const title = r.dryRun ? `Final Bell dry run: ${r.username}` : `Final Bell: ${r.username} offboarded (${r.status})`;
    const text = `${r.summary.done} done, ${r.summary.planned} planned, ${r.summary.failed} failed across ${r.systems.length} system(s). Run ${r.runId}.`;
    const sent = [];
    const post = async (label, url, init) => {
      const res = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(8000), ...init });
      if (!res.ok) throw new Error(`${label} responded ${res.status}`);
      sent.push(label);
    };
    if (ntfyUrl) await post('ntfy', ntfyUrl, { body: text, headers: { Title: title, Tags: r.status === 'partial' ? 'warning' : 'bell' } });
    if (webhookUrl) await post('webhook', webhookUrl, { body: JSON.stringify({ content: `**${title}**\n${text}`, text: `${title}\n${text}` }), headers: { 'content-type': 'application/json' } });
    return sent;
  };
}
