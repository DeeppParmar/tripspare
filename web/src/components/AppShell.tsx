'use client';

import {
  Bell,
  Building2,
  Compass,
  Headphones,
  LogOut,
  Luggage,
  Search,
  ShieldCheck,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api';
import { useAuth, type UserRole } from '@/lib/auth';
import { formatRoleLabel } from '@/lib/format';

interface NavItem {
  href: string;
  label: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
}

function getNavItems(role?: UserRole): NavItem[] {
  if (role === 'property_manager') {
    return [
      { href: '/host', label: 'Property operations', icon: Building2 },
      { href: '/lookup', label: 'Find booking', icon: Search },
    ];
  }
  if (role === 'support_agent') {
    return [
      { href: '/support', label: 'Support desk', icon: Headphones },
      { href: '/lookup', label: 'Find booking', icon: Search },
    ];
  }
  if (role === 'platform_admin') {
    return [
      { href: '/admin', label: 'Platform governance', icon: ShieldCheck },
      { href: '/host', label: 'Properties', icon: Building2 },
      { href: '/support', label: 'Support', icon: Headphones },
      { href: '/lookup', label: 'Find booking', icon: Search },
    ];
  }
  return [
    { href: '/', label: 'Explore stays', icon: Compass },
    { href: '/trips', label: 'My trips', icon: Luggage },
    { href: '/lookup', label: 'Find booking', icon: Search },
  ];
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const { user, logout } = useAuth();
  const pathname = usePathname();
  const router = useRouter();
  const navItems = getNavItems(user?.role);

  const { data: notifData } = useQuery({
    queryKey: ['my-notifications', user?.id],
    queryFn: () => apiFetch<{ items: Array<{ id: string; is_read: boolean }> }>('/notifications/mine'),
    enabled: Boolean(user),
  });

  const unreadCount = notifData?.items.filter((n) => !n.is_read).length ?? 0;

  const handleLogout = async () => {
    await logout();
    router.push('/login');
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#f7f4ee] text-[#1f1b16]">
      <header className="no-print sticky top-0 z-30 h-16 border-b border-[#1f1b16]/[0.09] bg-[#fdfbf7]/95 backdrop-blur-sm">
        <div className="mx-auto flex h-full max-w-[1440px] items-center justify-between px-6">
          <div className="flex items-center gap-8">
            <Link
              href={
                user?.role === 'property_manager'
                  ? '/host'
                  : user?.role === 'support_agent'
                    ? '/support'
                    : user?.role === 'platform_admin'
                      ? '/admin'
                      : '/'
              }
              className="flex items-center gap-2.5 text-[17px] font-medium tracking-tight text-[#1f1b16]"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#0f5c6e] text-white">
                <Compass className="h-4 w-4" strokeWidth={1.75} />
              </span>
              <span>TripSphere</span>
            </Link>

            <nav aria-label="Main navigation" className="hidden md:flex items-center gap-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active =
                  item.href === '/'
                    ? pathname === '/' || pathname.startsWith('/properties')
                    : pathname.startsWith(item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={`flex items-center gap-2 rounded-lg px-3 py-2 text-[14px] transition-colors duration-150 ${
                      active
                        ? 'bg-[#efe9df] font-medium text-[#1f1b16]'
                        : 'text-[#5e554a] hover:bg-[#efe9df]/60 hover:text-[#1f1b16]'
                    }`}
                  >
                    <Icon className="h-4 w-4 text-[#7b7266]" strokeWidth={1.5} />
                    <span>{item.label}</span>
                  </Link>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-3">
            {user ? (
              <>
                {user.role === 'traveler' && (
                  <Link
                    href="/trips"
                    aria-label="Notifications"
                    className="relative flex h-9 w-9 items-center justify-center rounded-lg border border-[#1f1b16]/[0.09] bg-[#fdfbf7] text-[#5e554a] transition-colors hover:bg-[#efe9df]"
                  >
                    <Bell className="h-4 w-4" strokeWidth={1.5} />
                    {unreadCount > 0 && (
                      <span className="absolute right-2 top-2 h-2 w-2 rounded-full bg-[#0f5c6e]" />
                    )}
                  </Link>
                )}

                <div className="hidden sm:flex items-center gap-2.5 rounded-lg border border-[#1f1b16]/[0.09] bg-[#fdfbf7] px-3 py-1.5">
                  <div className="text-right">
                    <div className="text-[13px] font-medium leading-tight text-[#1f1b16]">{user.fullName}</div>
                    <div className="text-[11px] leading-tight text-[#7b7266]">{formatRoleLabel(user.role)}</div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  className="flex h-9 items-center gap-1.5 rounded-lg border border-[#1f1b16]/[0.09] bg-[#fdfbf7] px-3 text-[13px] text-[#5e554a] transition-colors hover:bg-[#efe9df] hover:text-[#1f1b16]"
                >
                  <LogOut className="h-4 w-4" strokeWidth={1.5} />
                  <span className="hidden sm:inline">Sign out</span>
                </button>
              </>
            ) : (
              <div className="flex items-center gap-3">
                <Link
                  href="/login"
                  className="text-[14px] text-[#5e554a] transition-colors hover:text-[#1f1b16]"
                >
                  Sign in
                </Link>
                <Link
                  href="/login?mode=register"
                  className="flex h-9 items-center rounded-lg bg-[#0f5c6e] px-4 text-[14px] font-medium text-white transition-colors hover:bg-[#0c4a59]"
                >
                  Create account
                </Link>
              </div>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1440px] flex-1 px-6 py-8">{children}</main>

      <footer className="no-print border-t border-[#1f1b16]/[0.08] bg-[#fdfbf7]">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-4 px-6 py-5 text-[12px] text-[#7b7266]">
          <span>TripSphere Travel &amp; Hotel Reservation Platform — Sandbox Payments Only</span>
          <div className="flex items-center gap-5">
            <Link href="/lookup" className="hover:text-[#1f1b16]">
              Booking lookup
            </Link>
            <a href="/api/v1/docs" target="_blank" rel="noreferrer" className="hover:text-[#1f1b16]">
              API documentation
            </a>
            <Link href="/login" className="hover:text-[#1f1b16]">
              Switch role
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
