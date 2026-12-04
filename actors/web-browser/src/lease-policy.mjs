export const idle = 180_000;
export const maxAge = 900_000;
export const guardGrace = 20_000;
export const unknownRetention = 600_000;

// Forgetting an unidentifiable allocation is not confirmation of browser release.
export function guardAction(record, now) {
  if (!record.worker)
    return now - record.start >= unknownRetention ? "forget-unknown" : "wait";
  if (
    record.closing ||
    now - record.start >= maxAge ||
    now - record.last >= idle + guardGrace
  )
    return "release";
  return "wait";
}

// Never leave a paid worker hidden behind an admission placeholder, even when release fails.
export async function recoverKnown(sessions, session, release) {
  session.rec.closing = true;
  sessions.set(session.id, session);
  await release(session);
}

export async function initialView(session, url, navigate, view, explain) {
  const prefix = `Session: ${session.id}`;
  try {
    if (url) await navigate(session, url);
    return await view(session, prefix);
  } catch (error) {
    return `${prefix}\n${explain(error)}`;
  }
}
