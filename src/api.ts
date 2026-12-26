declare const __DEMO__: boolean;
/** The preview build has no server. It opens signed in, with sample activity. */
export const DEMO = __DEMO__;
export interface User { id: string; email: string; name: string; country: string; kyc: 'none' | 'review' | 'verified' | 'rejected'; accepted?: number }
export class ApiError extends Error { constructor(public status: number, m: string) { super(m); } }
export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  let r: Response; try { r = await fetch(`/api${path}`, { method, credentials: 'same-origin', headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) }); } catch { throw new ApiError(0, 'The server cannot be reached. Check your connection and try again.'); }
  const d = await r.json().catch(() => ({ error: 'The server gave an unexpected reply. Try again.' })); if (!r.ok) throw new ApiError(r.status, d.error); return d;
}
