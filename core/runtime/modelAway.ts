/** The run ended because the local model could not be used, not because of the work: the reasons Core itself writes. */
export function modelWasUnavailable(reason: string | null | undefined): boolean {
  return /timed out loading|ECONNREFUSED|local engine .* is not answering|local model \([^)]*\) stopped responding before a reply|Lost the connection to the local model server|no healthy upstream|refused the model call before a reply was generated: [^\n]{0,80}\b50[234]\b/i.test(reason ?? '');
}

/** One model call failed because the server was gone, not because of what it was asked: a full context or an unknown model stays with the work. */
export function callFailedByOutage(error: string | null | undefined): boolean {
  const text = String(error ?? '');
  if (/exceed|context (?:size|length|window)|too long|not found|no such model|unauthori[sz]ed|forbidden/i.test(text)) return false;
  return /\b50[234]\b|no healthy upstream|ECONNREFUSED|ECONNRESET|EPIPE|ETIMEDOUT|fetch failed|other side closed|socket hang up|^terminated$|UND_ERR_(?:SOCKET|CONNECT)|connection (?:refused|reset|closed)|local engine .* is not answering/i.test(text);
}
