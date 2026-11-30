const UNSAFE_TO_RETRY = new Set([
  "State persistence failed; do not treat this run as successful.",
  "Credential persistence failed.",
  "Wrong Waterloo account",
  "Unexpected password destination.",
]);

export function safeReason(error, secrets = []) {
  let text = String(error?.message ?? error ?? "unknown").split("\n")[0];
  for (const secret of secrets)
    if (typeof secret === "string" && secret.length >= 4)
      text = text.split(secret).join("<redacted>");
  return text
    .replace(/https?:\/\/\S+/g, "<url>")
    .replace(/[?&#][^\s]*=[^\s]*/g, "<query>")
    .slice(0, 300);
}

export async function renewWithFallback({ fresh, attempt, settle, report }) {
  try {
    return await attempt(fresh);
  } catch (error) {
    if (fresh || UNSAFE_TO_RETRY.has(error?.message)) throw error;
    await settle();
    report(error);
  }
  return attempt(true);
}

export function credentialLedger(saved) {
  const byId = new Map(saved.map((c) => [c.credentialId, { ...c }]));
  const current = () => [...byId.values()].map((c) => ({ ...c }));
  return {
    current,
    record(credential) {
      const previous = byId.get(credential.credentialId) ?? {};
      byId.set(credential.credentialId, {
        ...previous,
        ...credential,
        privateKey: credential.privateKey || previous.privateKey,
        rpId: credential.rpId || previous.rpId,
      });
      return current();
    },
  };
}
