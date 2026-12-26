import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { Btn, Field, Modal, ModeBadge, Note, Option, Row, Table } from '@ui';
import { DEMO, api, type User } from './api';
import { clock, dayMonth, money, sim, useSim } from './sim';
import brands from './brands.json';

const pick = new URLSearchParams(location.search).get('brand');
export const brand = brands.find(b => b.id === pick && (DEMO || import.meta.env.DEV)) ?? brands.find(b => b.hosts.includes(location.hostname as never)) ?? brands[0];
export const DEMO_USER: User = { id: 'demo', email: 'rohan.mehta@example.com', name: 'Rohan Mehta', country: 'India', kyc: 'verified' };
interface Ctx { user: User | null; setUser: (u: User | null) => void; toast: (m: string) => void; stop: () => void; stepUp: (action: string, run: (proof?: string) => void) => void }
export const App = createContext<Ctx>(null!); export const useApp = () => useContext(App);
export const Money = ({ v, dec }: { v: number; dec?: number }) => <span className={v > 0.5 ? 'up' : v < -0.5 ? 'dn' : ''}>{money(v, true, dec)}</span>;
export function applyTheme(dark: boolean) { const r = document.documentElement; r.classList.toggle('dark', dark); r.style.setProperty('--ac', dark ? brand.accentDark : brand.accent); r.style.setProperty('--ac2', dark ? brand.accentDarkLight : brand.accentLight); r.style.setProperty('--c1', dark ? brand.accentDark : brand.accent); }
export const isDark = () => sim.prefs.theme === 'dark' || (sim.prefs.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
export function exportCsv(name: string, rows: (string | number)[][], toast: (m: string) => void) {
  // A leading = + - @ could run as a formula in a spreadsheet, so text cells are made safe.
  const csv = rows.map(r => r.map(c => { let s = String(c); if (typeof c === 'string' && /^[=+\-@\t]/.test(s)) s = `'${s}`; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(',')).join('\n');
  if (DEMO) { navigator.clipboard?.writeText(csv).then(() => toast('Copied as CSV. The full app downloads a file.'), () => toast('Copying was blocked by the browser.')); return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv' })); a.download = `${name}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); toast(`${name}.csv downloaded`);
}
const NAV: [string, string][] = [['/', 'Dashboard'], ['/markets', 'Markets'], ['/options', 'Options'], ['/strategies', 'Strategies'], ['/backtest', 'Backtest'], ['/paper', 'Paper trading'], ['/live', 'Live trading'], ['/orders', 'Orders'], ['/portfolio', 'Portfolio'], ['/risk', 'Risk centre'], ['/ai', 'AI models'], ['/performance', 'Performance'], ['/notifications', 'Notifications'], ['/reports', 'Reports'], ['/accounts', 'Accounts'], ['/settings', 'Settings'], ['/simulator', 'Simulator']];
export const Logo = ({ sub }: { sub?: string }) => <div className="logo"><span className="mk" /><span>{brand.name}{sub && <small>{sub}</small>}</span></div>;
export function Page({ title, mode, children }: { title: string; mode?: 'live' | 'paper' | 'back'; children: ReactNode }) {
  const e = useSim(), { user, stop } = useApp(), [nav, setNav] = useState(false), unread = e.events.filter(x => !x.read && x.level !== 'Information').length, off = e.control.level > 0 || e.books.live.halted || e.books.paper.halted, anyLive = Object.values(e.strategies).some(s => s.mode === 'live');
  useEffect(() => { document.title = `${title} | ${brand.name}`; }, [title]);
  useEffect(() => { if (!nav) return; const f = (k: KeyboardEvent) => k.key === 'Escape' && setNav(false); addEventListener('keydown', f); return () => removeEventListener('keydown', f); }, [nav]);
  return <div className={`app ${sim.prefs.compact ? 'compact' : ''}`}><a className="skip" href="#main" onClick={ev => { ev.preventDefault(); document.getElementById('main')?.focus(); }}>Skip to content</a>
    <nav className={`nav ${nav ? 'open' : ''}`} aria-label="Main"><Logo sub="Trading" />{NAV.filter(([to]) => to !== '/backtest' || sim.can('backtest')).map(([to, t]) => <NavLink key={to} to={to} end={to === '/'} onClick={() => setNav(false)}>{t}{to === '/notifications' && unread > 0 && <span className="chip r1">{unread}</span>}</NavLink>)}<div className="ft">{user?.name}<br />{user?.email}</div></nav>
    <div onClick={() => nav && setNav(false)}><header className="top"><button className="btn sm menu" aria-expanded={nav} onClick={ev => { ev.stopPropagation(); setNav(!nav); }}>Menu</button><h1>{title}</h1>{off && <span title={e.blocked('live') || e.blocked('paper')}><ModeBadge mode="stopped" /></span>}{mode && <ModeBadge mode={mode} />}<span className="m s clock">{dayMonth(e.md.now())}, {clock(e.md.now())} IST, simulated</span>{off && <Resume />}{!e.control.level && <Btn k="o sm" onClick={stop}>Stop trading</Btn>}</header>
      <div className="ribbon"><span><b>Simulated market and broker.</b> Prices are invented and no real order is sent.</span><Link to="/simulator">Simulator controls</Link>{anyLive && <span className="wide">"Live" here means orders go to the mock broker.</span>}</div>
      <main className="main" id="main" tabIndex={-1}>{!DEMO && sim.link === 'lost' && <Note k="r">Connection lost. These numbers are old. Reconnecting. Stops held at the broker stay active.</Note>}{sim.saveError && <Note k="r">{sim.saveError}</Note>}{sim.meta?.viewOnly.web && <Note>{sim.meta.viewOnly.web}. You can still stop trading and close positions.</Note>}<Disclosure />{children}</main></div></div>;
}
export interface FirmInfo { name: string; accent: string; set: boolean; tagline: string; support: string; theme: string; risk: { version: number; text: string } }
export const firmInfo: { v: FirmInfo | null } = { v: null };
/** Shown when the firm has published a newer risk text. New live strategies wait until it is accepted. */
function Disclosure() { const { user, setUser, toast } = useApp(), r = firmInfo.v?.risk; if (DEMO || !user || !r || (user.accepted ?? 0) >= r.version) return null; return <div className="card"><header><h2>New risk disclosure</h2></header><p>{r.text}</p><br /><Btn k="p" onClick={() => api('POST', '/disclosure', { version: r.version }).then(x => { setUser(x.user); toast('Accepted.'); }, e => toast(e.message))}>I have read and accept this</Btn></div>; }
function Resume() { const { stepUp, toast } = useApp(); return <Btn k="p sm" onClick={() => stepUp('resume trading', proof => sim.act(e => e.resume(), () => toast('Trading resumed. New entries are allowed.'), proof))}>Resume</Btn>; }
export function StopDialog({ onClose }: { onClose: () => void }) {
  const e = useSim(), [lv, set] = useState<1 | 2 | 3>(2), { toast } = useApp(), open = e.positions.length, wait = e.orders.filter(o => o.purpose === 'entry' && o.mode === 'live' && ['Sent', 'Waiting', 'Partial', 'Unknown'].includes(o.state)).length;
  const names = { 1: 'Pause new entries', 2: 'Pause and cancel waiting orders', 3: 'Pause, cancel and close positions' };
  return <Modal title="Stop trading?" onClose={onClose}><p className="m">Choose how far to go. This applies to every running strategy, live and paper.</p>
    <Option title={names[1]} text="No new positions. Waiting entry orders stay at the broker." on={lv === 1} onClick={() => set(1)} /><Option title={names[2]} text={`No new positions. ${wait} waiting entry ${wait === 1 ? 'order is' : 'orders are'} cancelled. Protective stops stay active.`} on={lv === 2} onClick={() => set(2)} /><Option title={names[3]} text={`Also sends exit orders for ${open} open ${open === 1 ? 'position' : 'positions'}. Prices are not guaranteed.`} on={lv === 3} onClick={() => set(3)} />
    <Table head={['After you confirm', '']} rows={[['New entries', 'Blocked at once'], ['Protective stops', 'Stay active'], ['Your exits', 'Still allowed'], ['If a broker is offline', 'Requests go out when it reconnects'], ['To resume', 'A code sent to your email']]} />
    <Row><Btn onClick={onClose}>Keep trading</Btn><span className="sp" /><Btn k="d" onClick={() => { sim.act(x => x.stop(lv, names[lv]), () => { toast('Trading stopped.'); onClose(); }); }}>{names[lv]}</Btn></Row></Modal>;
}
export function StepUp({ action, run, onClose }: { action: string; run: (proof?: string) => void; onClose: () => void }) {
  const { user } = useApp(), [ch, setCh] = useState(''), [code, setCode] = useState(''), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const send = async () => { setErr(''); try { setCh((await api('POST', '/stepup')).challenge); } catch (e: any) { setErr(e.message); } }; useEffect(() => { if (!DEMO) void send(); }, []);
  const go = async () => { setBusy(true); setErr(''); try { const proof = DEMO ? undefined : (await api('POST', '/stepup/verify', { challenge: ch, code, action })).proof; onClose(); run(proof); } catch (e: any) { setErr(e.message); setBusy(false); } };
  return <Modal title={`Confirm: ${action}`} onClose={onClose}><form onSubmit={e => { e.preventDefault(); void go(); }}>{DEMO ? <Note k="i">In the full app, a 6-digit code is emailed to you here. This preview has no server, so the step is skipped.</Note> : <><p className="m" style={{ marginBottom: 12 }}>{ch ? `We sent a 6-digit code to ${user?.email}.` : 'Sending a code to your email.'}</p><div className="otp"><Field label="Code" value={code} onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" autoFocus /></div></>}{err && <Note k="r">{err}</Note>}<div style={{ height: 14 }} /><Row><Btn onClick={onClose}>Cancel</Btn>{!DEMO && <Btn onClick={send}>Send a new code</Btn>}<span className="sp" /><Btn k="p" type="submit" disabled={busy || (!DEMO && code.length !== 6)}>Confirm</Btn></Row></form></Modal>;
}
export const useGo = () => useNavigate();
