import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, errMsg, uploadFile, patch } from '../lib/api';
import { useAuth, useTheme, useToast } from '../lib/store';
import { Icon, Logo, Modal, RomiFlag, RomiWheel, Spinner } from '../components/ui';
import { on } from '../lib/bus';

/* ---------------------------------------------------------------- Intro */
function Intro({ onDone }: { onDone: () => void }) {
  useEffect(() => {
    const t = setTimeout(onDone, 2900);
    const skip = () => onDone();
    window.addEventListener('pointerdown', skip);
    window.addEventListener('keydown', skip);
    return () => {
      clearTimeout(t);
      window.removeEventListener('pointerdown', skip);
      window.removeEventListener('keydown', skip);
    };
  }, [onDone]);
  return (
    <div className="intro fixed inset-0 z-[200] flex flex-col items-center justify-center gap-5" onClick={onDone}>
      <div className="intro-flag">
        <RomiFlag className="h-full w-full" wheelSize={62} />
      </div>
      <div className="intro-logo grad-text">ROMAONE</div>
      <div className="intro-slogan text-center">ONE PEOPLE · ONE WORLD · ONE NETWORK</div>
      <div className="intro-bar-wrap">
        <div className="intro-bar" />
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- Info pages */
const INFO: Record<string, { title: string; body: React.ReactNode }> = {
  about: {
    title: 'About ROMAONE',
    body: (
      <>
        <p>
          ROMAONE is one global social network built around unity: <b>One People. One World. One Network.</b> It brings
          together social posts, stories, short videos, messaging, audio and video calls, LIVE streaming, battles and a
          creator rewards economy in a single account.
        </p>
        <p className="muted">
          The identity is inspired by the Roma flag: neon blue above, neon green below and the red chakra wheel in the center —
          a symbol of togetherness and forward motion.
        </p>
      </>
    ),
  },
  features: {
    title: 'Features',
    body: (
      <ul className="list-disc space-y-1.5 pl-5">
        <li>Feed with photos, videos, music, hashtags, privacy controls and six reactions.</li>
        <li>Stories with music stickers, highlights and 24h expiry.</li>
        <li>Short vertical video platform with autoplay, likes and favourites.</li>
        <li>Messenger: private and group chats, voice messages, reactions, replies, pins.</li>
        <li>Audio calls, video calls, group calls and automatic call history.</li>
        <li>ROMAONE LIVE with guests, moderators and viewer interaction.</li>
        <li>LIVE Battle with split screen, countdown, live score and rankings.</li>
        <li>Virtual coins, gift shop, creator balance, creator &amp; gifter levels, badges and Play Buttons.</li>
      </ul>
    ),
  },
  community: {
    title: 'Community Guidelines',
    body: (
      <>
        <p>ROMAONE is a place of respect. Every person belongs here, regardless of origin, language, gender, faith or ability.</p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>No harassment, hate speech, threats or bullying.</li>
          <li>No impersonation and no fake accounts.</li>
          <li>No spam, scams, or fraudulent coin activity. Coins are free virtual tokens with no cash value.</li>
          <li>No illegal content and no content that exploits minors.</li>
          <li>Report harmful behaviour — blocked users cannot contact you again.</li>
        </ul>
      </>
    ),
  },
  privacy: {
    title: 'Privacy Policy',
    body: (
      <>
        <p>
          ROMAONE stores only what it needs to run your account: your profile details, the content you publish, your messages
          and your calls &amp; transactions history. Passwords are stored as secure hashes and never shown to anyone.
        </p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Your profile can be Public or Private. Private profiles require an accepted friend before posts are visible.</li>
          <li>Session cookies are HTTP-only and secure.</li>
          <li>You can change privacy settings, block users, deactivate or delete your account at any time.</li>
          <li>We do not sell your data.</li>
        </ul>
      </>
    ),
  },
  terms: {
    title: 'Terms of Service',
    body: (
      <>
        <p>
          By creating an account you agree that you are responsible for what you publish and for keeping your password
          secure. You keep ownership of your own content and grant ROMAONE the right to display it inside the network.
        </p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>One person — one account. Accounts violating the guidelines may be suspended or banned.</li>
          <li>Coins and creator balances are virtual tokens with no automatic right to real money payout.</li>
          <li>Do not attempt to manipulate coins, gifts, levels or rankings. All rewards are calculated on the server.</li>
          <li>Administrators may review reported content and remove what breaks the rules.</li>
        </ul>
      </>
    ),
  },
};

/* ---------------------------------------------------------------- Auth overlay */
type Mode = 'login' | 'register' | 'forgot' | 'reset';

function AuthOverlay({ mode, setMode, onClose, onNeedVerify }: { mode: Mode; setMode: (m: Mode) => void; onClose: () => void; onNeedVerify: (notice: string, code: string) => void }) {
  const { setUser, refresh } = useAuth();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [notice, setNotice] = useState('');
  const [google, setGoogle] = useState(false);

  // login
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);

  // register
  const [first, setFirst] = useState('');
  const [last, setLast] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password2, setPassword2] = useState('');
  const [dob, setDob] = useState('');
  const [accept, setAccept] = useState(false);
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [avatarPreview, setAvatarPreview] = useState('');

  // forgot / reset
  const [resetEmail, setResetEmail] = useState('');
  const [resetCode, setResetCode] = useState('');
  const [newPw, setNewPw] = useState('');

  useEffect(() => {
    api('/auth/me')
      .then((r) => setGoogle(!!r?.google_enabled))
      .catch(() => {});
  }, []);

  useEffect(() => {
    setErr('');
    setNotice('');
  }, [mode]);

  const uploadAvatarAndSave = async (file: File) => {
    try {
      const up = await uploadFile(file);
      const r = await patch('/users/me', { avatar: up.url });
      if (r?.user) setUser(r.user);
    } catch {
      /* avatar can be added later from profile */
    }
  };

  const submitLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    if (!identifier.trim() || !password) return setErr('Enter your email or username and your password.');
    setBusy(true);
    try {
      await api('/auth/login', { method: 'POST', body: { identifier: identifier.trim(), password, remember } });
      const u = await refresh();
      if (u) {
        toast(`Welcome back, ${u.first_name || u.username}!`);
        onClose();
      }
    } catch (ex: any) {
      setErr(errMsg(ex));
    } finally {
      setBusy(false);
    }
  };

  const submitRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    if (!first.trim() || !last.trim()) return setErr('First name and last name are required.');
    if (!/^[a-zA-Z0-9_.]{3,20}$/.test(username)) return setErr('Username must be 3–20 characters (letters, numbers, _ or .).');
    if (!/^\S+@\S+\.\S+$/.test(email)) return setErr('Enter a valid email address.');
    if (password.length < 8) return setErr('Password must be at least 8 characters.');
    if (password !== password2) return setErr('Passwords do not match.');
    if (!dob) return setErr('Please enter your date of birth.');
    if (!accept) return setErr('You must accept the Terms of Service and Privacy Policy.');
    setBusy(true);
    try {
      const res = await api('/auth/register', {
        method: 'POST',
        body: {
          first_name: first.trim(),
          last_name: last.trim(),
          username: username.toLowerCase(),
          email: email.trim(),
          password,
          confirm_password: password2,
          dob,
        },
      });
      const u = await refresh();
      if (avatarFile) await uploadAvatarAndSave(avatarFile);
      const ev = res?.email_verification;
      if (ev?.notice) onNeedVerify(ev.notice, '');
      toast(`Welcome to ROMAONE, ${u?.first_name || first}!`);
      onClose();
    } catch (ex: any) {
      setErr(errMsg(ex));
    } finally {
      setBusy(false);
    }
  };

  const submitForgot = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    if (!/^\S+@\S+\.\S+$/.test(resetEmail)) return setErr('Enter the email you registered with.');
    setBusy(true);
    try {
      const r = await api('/auth/forgot-password', { method: 'POST', body: { email: resetEmail.trim() } });
      setNotice(r?.notice || 'If the email exists, a reset code was sent.');
      setMode('reset');
    } catch (ex: any) {
      setErr(errMsg(ex));
    } finally {
      setBusy(false);
    }
  };

  const submitReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    if (!resetCode.trim()) return setErr('Enter the reset code from your email (or from the administrator outbox).');
    if (newPw.length < 8) return setErr('New password must be at least 8 characters.');
    setBusy(true);
    try {
      await api('/auth/reset-password', { method: 'POST', body: { email: resetEmail.trim(), code: resetCode.trim(), password: newPw } });
      toast('Password updated. You can log in now.');
      setMode('login');
      setPassword('');
    } catch (ex: any) {
      setErr(errMsg(ex));
    } finally {
      setBusy(false);
    }
  };

  const pickAvatar = (f: File | null) => {
    if (!f) return;
    if (!f.type.startsWith('image/')) return setErr('Profile picture must be an image.');
    setAvatarFile(f);
    setAvatarPreview(URL.createObjectURL(f));
  };

  const title = mode === 'login' ? 'Log In' : mode === 'register' ? 'Create Account' : mode === 'forgot' ? 'Forgot Password' : 'Reset Password';

  return (
    <Modal open onClose={onClose} title={<span className="grad-text">{title}</span>} maxWidth={480}>
      {err && (
        <div className="mb-3 rounded-xl border px-3 py-2 text-sm" style={{ borderColor: 'rgba(255,51,88,.55)', color: 'var(--red)', background: 'rgba(255,51,88,.08)' }}>
          {err}
        </div>
      )}
      {notice && (
        <div className="mb-3 rounded-xl border px-3 py-2 text-sm" style={{ borderColor: 'rgba(0,229,141,.5)', color: 'var(--green)', background: 'rgba(0,229,141,.07)' }}>
          {notice}
        </div>
      )}

      {mode === 'login' && (
        <form onSubmit={submitLogin} className="space-y-3">
          <div>
            <label className="field-label">Email or Username</label>
            <input className="input" value={identifier} onChange={(e) => setIdentifier(e.target.value)} autoComplete="username" placeholder="you@example.com or username" />
          </div>
          <div>
            <label className="field-label">Password</label>
            <div className="relative">
              <input className="input pr-12" type={showPw ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" placeholder="Your password" />
              <button type="button" className="absolute right-2 top-1/2 -translate-y-1/2 icon-btn" onClick={() => setShowPw((v) => !v)} title={showPw ? 'Hide password' : 'Show password'}>
                <Icon name={showPw ? 'eye-off' : 'eye'} size={18} />
              </button>
            </div>
          </div>
          <div className="flex items-center justify-between text-sm">
            <label className="flex cursor-pointer items-center gap-2">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Remember me
            </label>
            <button type="button" className="neon-link" onClick={() => setMode('forgot')}>
              Forgot password?
            </button>
          </div>
          <button className="btn btn-primary w-full btn-lg" disabled={busy} type="submit">
            {busy ? <Spinner size={18} /> : <Icon name="lock" size={18} />} Log In
          </button>
          {google && (
            <>
              <div className="divider" />
              <a className="btn w-full" href="/api/auth/google/start">
                <Icon name="globe" size={18} /> Continue with Google
              </a>
            </>
          )}
          <p className="muted text-center text-sm">
            New to ROMAONE?{' '}
            <button type="button" className="neon-link" onClick={() => setMode('register')}>
              Create Account
            </button>
          </p>
        </form>
      )}

      {mode === 'register' && (
        <form onSubmit={submitRegister} className="space-y-3">
          <div className="flex items-center gap-3">
            <label className="cursor-pointer">
              <span className="avatar-ring inline-flex">
                {avatarPreview ? (
                  <img src={avatarPreview} alt="" className="avatar" style={{ width: 64, height: 64, objectFit: 'cover' }} />
                ) : (
                  <span className="avatar flex items-center justify-center" style={{ width: 64, height: 64 }}>
                    <Icon name="image" size={22} />
                  </span>
                )}
              </span>
              <input type="file" accept="image/*" className="hidden" onChange={(e) => pickAvatar(e.target.files?.[0] || null)} />
            </label>
            <div>
              <div className="field-label">Profile Picture</div>
              <div className="muted text-xs">Click the circle to upload a photo. You can crop it later from your profile.</div>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="field-label">First Name</label>
              <input className="input" value={first} onChange={(e) => setFirst(e.target.value)} placeholder="First name" autoComplete="given-name" />
            </div>
            <div>
              <label className="field-label">Last Name</label>
              <input className="input" value={last} onChange={(e) => setLast(e.target.value)} placeholder="Last name" autoComplete="family-name" />
            </div>
          </div>
          <div>
            <label className="field-label">Username</label>
            <input className="input" value={username} onChange={(e) => setUsername(e.target.value.replace(/[^a-zA-Z0-9_.]/g, '').toLowerCase())} placeholder="yourname" autoComplete="username" />
          </div>
          <div>
            <label className="field-label">Email</label>
            <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="field-label">Password</label>
              <div className="relative">
                <input className="input pr-10" type={showPw ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Min 8 characters" autoComplete="new-password" />
                <button type="button" className="absolute right-2 top-1/2 -translate-y-1/2 icon-btn" onClick={() => setShowPw((v) => !v)} title={showPw ? 'Hide password' : 'Show password'}>
                  <Icon name={showPw ? 'eye-off' : 'eye'} size={18} />
                </button>
              </div>
            </div>
            <div>
              <label className="field-label">Confirm Password</label>
              <input className="input" type={showPw ? 'text' : 'password'} value={password2} onChange={(e) => setPassword2(e.target.value)} placeholder="Repeat password" autoComplete="new-password" />
            </div>
          </div>
          <div>
            <label className="field-label">Date of Birth</label>
            <input className="input" type="date" value={dob} onChange={(e) => setDob(e.target.value)} />
          </div>
          <label className="flex cursor-pointer items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={accept} onChange={(e) => setAccept(e.target.checked)} />
            <span>
              I accept the{' '}
              <button type="button" className="neon-link" onClick={() => setMode('login')}>
                Terms of Service
              </button>{' '}
              and Privacy Policy of ROMAONE.
            </span>
          </label>
          <button className="btn btn-primary w-full btn-lg" disabled={busy} type="submit">
            {busy ? <Spinner size={18} /> : <Icon name="user-plus" size={18} />} Create Account
          </button>
          <p className="muted text-center text-sm">
            Already have an account?{' '}
            <button type="button" className="neon-link" onClick={() => setMode('login')}>
              Log In
            </button>
          </p>
        </form>
      )}

      {mode === 'forgot' && (
        <form onSubmit={submitForgot} className="space-y-3">
          <p className="muted text-sm">Enter your account email and we will send you a reset code.</p>
          <div>
            <label className="field-label">Email</label>
            <input className="input" type="email" value={resetEmail} onChange={(e) => setResetEmail(e.target.value)} placeholder="you@example.com" />
          </div>
          <button className="btn btn-primary w-full" disabled={busy} type="submit">
            {busy ? <Spinner size={18} /> : <Icon name="send" size={18} />} Send Reset Code
          </button>
          <button type="button" className="btn btn-ghost w-full" onClick={() => setMode('login')}>
            Back to Log In
          </button>
        </form>
      )}

      {mode === 'reset' && (
        <form onSubmit={submitReset} className="space-y-3">
          <div>
            <label className="field-label">Email</label>
            <input className="input" type="email" value={resetEmail} onChange={(e) => setResetEmail(e.target.value)} />
          </div>
          <div>
            <label className="field-label">Reset Code</label>
            <input className="input" value={resetCode} onChange={(e) => setResetCode(e.target.value)} placeholder="6-digit code" />
          </div>
          <div>
            <label className="field-label">New Password</label>
            <input className="input" type="password" value={newPw} onChange={(e) => setNewPw(e.target.value)} placeholder="Min 8 characters" autoComplete="new-password" />
          </div>
          <button className="btn btn-primary w-full" disabled={busy} type="submit">
            {busy ? <Spinner size={18} /> : <Icon name="lock" size={18} />} Reset Password
          </button>
          <button type="button" className="btn btn-ghost w-full" onClick={() => setMode('login')}>
            Back to Log In
          </button>
        </form>
      )}
    </Modal>
  );
}

/* ---------------------------------------------------------------- Welcome page */
export default function Welcome({ onAuthed }: { onAuthed: () => void }) {
  const { user, loading, refresh } = useAuth();
  const { theme, toggle } = useTheme();
  const [intro, setIntro] = useState(() => !localStorage.getItem('roma_intro_seen'));
  const [mode, setMode] = useState<Mode | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [verifyBanner, setVerifyBanner] = useState('');
  const [verifyCode, setVerifyCode] = useState('');
  const [authError, setAuthError] = useState('');

  useEffect(() => {
    if (intro) return;
    const q = new URLSearchParams(window.location.search);
    const ae = q.get('auth_error');
    if (ae) {
      setAuthError(
        ae === 'invalid_state'
          ? 'Google login could not be verified (invalid state). Please try again.'
          : ae === 'google_unconfigured'
            ? 'Google login is not configured on this server.'
            : 'Google login failed. Please try again or use email and password.',
      );
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, [intro]);

  useEffect(() => {
    if (user) onAuthed();
  }, [user, onAuthed]);

  const finishIntro = () => {
    localStorage.setItem('roma_intro_seen', '1');
    setIntro(false);
  };

  const links = useMemo(() => Object.keys(INFO), []);

  if (intro) return <Intro onDone={finishIntro} />;
  if (loading) {
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <RomiWheel size={64} />
          <Spinner size={22} />
        </div>
      </div>
    );
  }

  return (
    <div className="relative min-h-dvh overflow-hidden">
      <div className="neon-bg" aria-hidden />
      <header className="relative z-10 mx-auto flex w-full max-w-6xl items-center justify-between px-4 py-4">
        <Logo size="sm" />
        <div className="flex items-center gap-2">
          <button className="icon-btn" onClick={toggle} title={theme === 'dark' ? 'Light mode' : 'Dark mode'}>
            <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={18} />
          </button>
          <button className="btn btn-sm btn-ghost" onClick={() => setMode('login')}>
            Log In
          </button>
          <button className="btn btn-sm btn-primary" onClick={() => setMode('register')}>
            Create Account
          </button>
        </div>
      </header>

      <main className="relative z-10 mx-auto w-full max-w-6xl px-4 pb-16">
        <section className="pt-6 text-center sm:pt-12">
          <div className="mx-auto mb-5 w-full max-w-md overflow-hidden rounded-2xl shadow-2xl anim-float" style={{ aspectRatio: '3 / 2' }}>
            <RomiFlag className="h-full w-full" wheelSize={120} />
          </div>
          <h1 className="h1 mb-2 text-3xl sm:text-5xl">
            Welcome to <span className="grad-text">ROMAONE</span>
          </h1>
          <p className="muted mx-auto max-w-xl text-sm sm:text-base">
            One People. One World. One Network. Social posts, stories, short videos, messenger, calls, LIVE, battles and creator
            rewards — all in one account.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <button className="btn btn-primary btn-lg" onClick={() => setMode('login')}>
              <Icon name="lock" size={18} /> Log In
            </button>
            <button className="btn btn-green btn-lg" onClick={() => setMode('register')}>
              <Icon name="user-plus" size={18} /> Create Account
            </button>
          </div>
        </section>

        <section className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[
            { icon: 'sparkles', title: 'Neon Social Feed', text: 'Posts, photos, videos, reactions, comments and stories with music stickers.' },
            { icon: 'video', title: 'ROMAONE Videos', text: 'Full screen vertical video with autoplay, swipe and infinite scroll.' },
            { icon: 'message', title: 'Messenger & Calls', text: 'Private and group chats, voice messages, audio and video calls over WebRTC.' },
            { icon: 'live', title: 'LIVE & Guests', text: 'Go LIVE, invite guests, moderate comments and receive gifts from viewers.' },
            { icon: 'swords', title: 'LIVE Battle', text: 'Challenge another streamer, split screen, live score, winner animation.' },
            { icon: 'gift', title: 'Coins & Creator Levels', text: 'Virtual coins, gift shop, automatic creator and gifter levels and badges.' },
          ].map((c) => (
            <div key={c.title} className="glass anim-rise p-4">
              <div className="mb-2 flex items-center gap-2">
                <span className="icon-dot">
                  <Icon name={c.icon} size={18} />
                </span>
                <b>{c.title}</b>
              </div>
              <p className="muted text-sm">{c.text}</p>
            </div>
          ))}
        </section>

        <nav className="mt-10 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-sm">
          {links.map((k) => (
            <button key={k} className="neon-link" onClick={() => setInfo(k)}>
              {INFO[k].title}
            </button>
          ))}
        </nav>
        <p className="faint mt-6 text-center text-xs">© {new Date().getFullYear()} ROMAONE — The future of social networking starts here.</p>
      </main>

      {mode && (
        <AuthOverlay
          mode={mode}
          setMode={(m) => setMode(m)}
          onClose={() => {
            setMode(null);
            refresh();
          }}
          onNeedVerify={(n) => {
            setVerifyBanner(n);
          }}
        />
      )}
      {info && (
        <Modal open onClose={() => setInfo(null)} title={INFO[info].title}>
          <div className="space-y-3 text-sm leading-relaxed">{INFO[info].body}</div>
        </Modal>
      )}
      {authError && (
        <div className="fixed bottom-4 left-1/2 z-[130] -translate-x-1/2 rounded-xl border px-4 py-2 text-sm" style={{ borderColor: 'rgba(255,51,88,.55)', background: 'rgba(255,51,88,.1)', color: 'var(--red)' }}>
          {authError}
        </div>
      )}
      {verifyBanner && (
        <div className="fixed bottom-4 left-1/2 z-[130] -translate-x-1/2 rounded-xl border px-4 py-2 text-xs glass-2" style={{ maxWidth: 420 }}>
          {verifyBanner} <button className="neon-link ml-2" onClick={() => setVerifyBanner('')}>Dismiss</button>
        </div>
      )}
    </div>
  );
}
