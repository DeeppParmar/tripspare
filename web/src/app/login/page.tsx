'use client';

import { ArrowRight, Building2, Compass, Headphones, ShieldCheck } from 'lucide-react';
import { useRouter } from 'next/navigation';
import React, { useState } from 'react';
import { ApiError } from '@/lib/api';
import { useAuth, type UserRole } from '@/lib/auth';

const DEMO_ACCOUNTS: Array<{
  email: string;
  role: UserRole;
  title: string;
  name: string;
  scope: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
}> = [
  {
    email: 'traveler@tripsphere.local',
    role: 'traveler',
    title: 'Traveler',
    name: 'Maya Lin',
    scope: 'Search destinations, hold rooms, pay in sandbox, view itineraries, and cancel own stays',
    icon: Compass,
  },
  {
    email: 'manager@tripsphere.local',
    role: 'property_manager',
    title: 'Property manager',
    name: 'Kenji Sato',
    scope: 'Manage Kyoto & Lisbon rooms, 14-day inventory, rate plans, check-ins, and PMS sync',
    icon: Building2,
  },
  {
    email: 'support@tripsphere.local',
    role: 'support_agent',
    title: 'Booking support agent',
    name: 'Priya Nair',
    scope: 'Lookup bookings, resolve failed payments, release stuck holds, and issue refunds',
    icon: Headphones,
  },
  {
    email: 'admin@tripsphere.local',
    role: 'platform_admin',
    title: 'Platform administrator',
    name: 'Daniel Vance',
    scope: 'View destination analytics, assign property staff, govern roles, and audit system health',
    icon: ShieldCheck,
  },
];

function homeForRole(role: UserRole): string {
  switch (role) {
    case 'property_manager':
      return '/host';
    case 'support_agent':
      return '/support';
    case 'platform_admin':
      return '/admin';
    default:
      return '/';
  }
}

export default function LoginPage() {
  const { login, register } = useAuth();
  const router = useRouter();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('traveler@tripsphere.local');
  const [password, setPassword] = useState('DemoPass123!');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const user =
        mode === 'login'
          ? await login(email, password)
          : await register({ email, password, fullName, phone });
      router.push(homeForRole(user.role));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to sign in');
    } finally {
      setBusy(false);
    }
  };

  const quickLogin = async (demoEmail: string) => {
    setBusy(true);
    setError(null);
    try {
      const user = await login(demoEmail, 'DemoPass123!');
      router.push(homeForRole(user.role));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Quick sign-in failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto grid max-w-5xl gap-8 lg:grid-cols-12">
      <section className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-6 lg:col-span-5">
        <div className="flex gap-2 rounded-xl bg-[#efe9df] p-1">
          <button
            type="button"
            onClick={() => setMode('login')}
            className={`flex-1 rounded-lg py-2 text-[13px] font-medium transition-colors ${
              mode === 'login' ? 'bg-[#fdfbf7] text-[#1f1b16] shadow-sm' : 'text-[#5e554a]'
            }`}
          >
            Sign in
          </button>
          <button
            type="button"
            onClick={() => setMode('register')}
            className={`flex-1 rounded-lg py-2 text-[13px] font-medium transition-colors ${
              mode === 'register' ? 'bg-[#fdfbf7] text-[#1f1b16] shadow-sm' : 'text-[#5e554a]'
            }`}
          >
            Create traveler account
          </button>
        </div>

        <h1 className="mt-6 text-[24px] font-medium tracking-tight text-[#1f1b16]">
          {mode === 'login' ? 'Sign in to TripSphere' : 'Create your traveler account'}
        </h1>
        <p className="mt-1.5 text-[14px] text-[#5e554a]">
          {mode === 'login'
            ? 'Access your bookings, property calendar, or support queue.'
            : 'Book stays, hold rooms for 15 minutes, and manage itineraries.'}
        </p>

        {error && (
          <div className="mt-4 rounded-xl border border-[#b91c1c]/20 bg-[#b91c1c]/10 px-4 py-3 text-[13px] text-[#b91c1c]">
            {error}
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-4">
          {mode === 'register' && (
            <>
              <div>
                <label className="block text-[13px] font-medium text-[#1f1b16]">Full name</label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Alex Rivera"
                  className="mt-1.5 h-10 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-3 text-[14px] text-[#1f1b16] focus:border-[#0f5c6e] focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-[#1f1b16]">Phone (optional)</label>
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+1-415-555-0180"
                  className="mt-1.5 h-10 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-3 text-[14px] text-[#1f1b16] focus:border-[#0f5c6e] focus:outline-none"
                />
              </div>
            </>
          )}

          <div>
            <label className="block text-[13px] font-medium text-[#1f1b16]">Email address</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1.5 h-10 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-3 text-[14px] text-[#1f1b16] focus:border-[#0f5c6e] focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-[13px] font-medium text-[#1f1b16]">Password</label>
            <input
              type="password"
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1.5 h-10 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-3 text-[14px] text-[#1f1b16] focus:border-[#0f5c6e] focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={busy}
            className="flex h-10 w-full items-center justify-center rounded-lg bg-[#0f5c6e] px-4 text-[14px] font-medium text-white transition-colors hover:bg-[#0c4a59] disabled:opacity-60"
          >
            {busy ? 'Signing in...' : mode === 'login' ? 'Sign in' : 'Create account'}
          </button>
        </form>
      </section>

      <section className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-6 lg:col-span-7">
        <h2 className="text-[18px] font-medium text-[#1f1b16]">Role-scoped demo accounts</h2>
        <p className="mt-1 text-[14px] text-[#5e554a]">
          Each role opens its own tailored workspace with server-enforced permissions. All demo accounts use password{' '}
          <span className="font-mono text-[13px] text-[#1f1b16]">DemoPass123!</span>
        </p>

        <div className="mt-5 grid gap-3 sm:grid-cols-2">
          {DEMO_ACCOUNTS.map((acct) => {
            const Icon = acct.icon;
            return (
              <button
                key={acct.email}
                type="button"
                disabled={busy}
                onClick={() => void quickLogin(acct.email)}
                className="flex flex-col justify-between rounded-xl border border-[#1f1b16]/[0.1] bg-[#f7f4ee] p-4 text-left transition-colors hover:border-[#0f5c6e] hover:bg-[#efe9df]"
              >
                <div>
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-2 text-[14px] font-medium text-[#1f1b16]">
                      <Icon className="h-4 w-4 text-[#0f5c6e]" strokeWidth={1.5} />
                      {acct.title}
                    </span>
                    <ArrowRight className="h-4 w-4 text-[#7b7266]" strokeWidth={1.5} />
                  </div>
                  <div className="mt-1 font-mono text-[12px] text-[#7b7266]">{acct.name}</div>
                  <p className="mt-2 text-[13px] leading-snug text-[#5e554a]">{acct.scope}</p>
                </div>
                <div className="mt-3 font-mono text-[11px] text-[#0f5c6e]">{acct.email}</div>
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
}
