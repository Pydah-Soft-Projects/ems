'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import {
  LayoutDashboard,
  ScrollText,
  Sliders,
  BookOpen,
  Building2,
  ClipboardList,
  GraduationCap,
  Calendar,
  CalendarDays,
  ClipboardCheck,
  RefreshCw,
  Award,
  Upload,
  FileCheck2,
  Copy,
  BarChart3,
  FileStack,
  Receipt,
  CreditCard,
  Layers,
  ArrowLeftRight,
  Briefcase,
  Settings,
  Clock,
  PieChart,
  Users,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ShieldCheck,
  Wallet,
  Trophy,
  FileSpreadsheet,
  LayoutGrid,
  ListOrdered,
  LogOut,
  type LucideIcon,
} from 'lucide-react';
import { AuthUser } from '@/lib/auth';
import { can } from '@/lib/permissions';
import { findNavItem, navigation } from '@/config/navigation';
import { LogoutConfirmModal } from '@/components/auth/LogoutConfirmModal';

const iconMap: Record<string, LucideIcon> = {
  dashboard: LayoutDashboard,
  regulations: ScrollText,
  'regulation-internals': Sliders,
  subjects: BookOpen,
  organization: Building2,
  'internal-exams': ClipboardList,
  exams: GraduationCap,
  'exam-calendar': Calendar,
  revaluations: RefreshCw,
  'internal-marks': Award,
  'marks-upload': Upload,
  'total-marks': FileCheck2,
  results: Award,
  'student-results': Award,
  'duplicate-hall-tickets': Copy,
  'subject-reports': BarChart3,
  'application-reports': FileStack,
  remuneration: Receipt,
  fees: CreditCard,
  'fee-heads': Layers,
  reconcile: ArrowLeftRight,
  professionals: Briefcase,
  settings: Settings,
  'due-management': Clock,
  reports: PieChart,
  'payment-reports': PieChart,
  'seating-rooms': LayoutGrid,
  'seating-mapping': ListOrdered,
  'seating-saved': CalendarDays,
  'seating-d-form': ClipboardCheck,
  users: Users,
};

const groupIconMap: Record<string, LucideIcon> = {
  overview: LayoutDashboard,
  academic: BookOpen,
  internals: ClipboardList,
  externals: GraduationCap,
  examinations: FileSpreadsheet,
  'seating-plan': LayoutGrid,
  results: Trophy,
  finance: Wallet,
  'due-management': Clock,
  administration: ShieldCheck,
};

function getInitials(name: string) {
  return name
    .split(' ')
    .filter(Boolean)
    .map((n) => n[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
}

interface SidebarProps {
  user: AuthUser;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  onNavigate?: () => void;
  onLogout?: () => void;
}

export function Sidebar({
  user,
  collapsed = false,
  onToggleCollapse,
  onNavigate,
  onLogout,
}: SidebarProps) {
  const pathname = usePathname();
  const [isModalOpen, setIsModalOpen] = useState(false);
  const activeItem = findNavItem(pathname);

  const visibleGroups = navigation
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => can(user, item.privilege)),
    }))
    .filter((group) => group.items.length > 0);

  const activeGroupTitle = visibleGroups.find((group) =>
    group.items.some((item) => item.href === activeItem?.href),
  )?.title;

  const [userSelection, setUserSelection] = useState<{
    group: string | null;
    forActive: string | undefined;
  }>({
    group: activeGroupTitle ?? null,
    forActive: activeGroupTitle,
  });

  const openGroup =
    userSelection.forActive === activeGroupTitle
      ? userSelection.group
      : (activeGroupTitle ?? null);

  function toggleGroup(title: string) {
    setUserSelection({
      group: openGroup === title ? null : title,
      forActive: activeGroupTitle,
    });
  }

  useEffect(() => {
    const fontId = 'campo-plus-jakarta-font';
    if (!document.getElementById(fontId)) {
      const link = document.createElement('link');
      link.id = fontId;
      link.rel = 'stylesheet';
      link.href =
        'https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap';
      document.head.appendChild(link);
    }
  }, []);

  function handleSignOutClick() {
    if (onLogout) {
      onLogout();
    } else {
      setIsModalOpen(true);
    }
  }

  return (
    <aside
      className={`relative flex h-full shrink-0 flex-col border-r transition-all duration-200 ${
        collapsed ? 'w-20' : 'w-64'
      }`}
      style={{
        backgroundColor: 'var(--sidebar)',
        color: 'var(--sidebar-text)',
        borderColor: 'var(--border)',
        fontFamily: "'Plus Jakarta Sans', system-ui, -apple-system, sans-serif",
      }}
    >
      {/* Floating circular collapse button */}
      {onToggleCollapse ? (
        <button
          type="button"
          onClick={onToggleCollapse}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          className="hidden lg:flex items-center justify-center absolute -right-3 top-[106px] z-50 w-6 h-6 rounded-full shadow-md border transition-transform hover:scale-105 cursor-pointer focus:outline-none"
          style={{
            backgroundColor: 'var(--surface)',
            borderColor: 'var(--border)',
            color: 'var(--text-primary)',
          }}
        >
          {collapsed ? (
            <ChevronRight size={14} className="stroke-[2.5]" />
          ) : (
            <ChevronLeft size={14} className="stroke-[2.5]" />
          )}
        </button>
      ) : null}

      {/* Top Header */}
      <div
        className={`relative flex shrink-0 flex-col items-center justify-center text-center pt-6 pb-4 border-b px-3 ${
          collapsed ? 'min-h-[91px] px-2' : ''
        }`}
        style={{ borderColor: 'var(--border)' }}
      >
        <Link
          href="/dashboard"
          onClick={onNavigate}
          className="flex flex-col items-center justify-center focus:outline-none"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={
              collapsed
                ? '/campo-logos/icon-192.png'
                : '/campo-logos/campo_logo_transparent_hq.png'
            }
            alt="Campo Examination Management"
            style={collapsed ? undefined : { maxWidth: '120px' }}
            className={`mx-auto object-contain transition-all duration-200 ${
              collapsed ? 'h-8 w-8 rounded-lg' : 'h-7'
            }`}
          />
          {!collapsed ? (
            <span
              className="mt-1.5 text-xs font-medium tracking-wide"
              style={{ color: 'var(--sidebar-muted)' }}
            >
              Examination Management
            </span>
          ) : null}
        </Link>
      </div>

      {/* Navigation Groups */}
      <nav className="sidebar-scroll min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-3 py-4 space-y-1.5">
        {visibleGroups.map((group, groupIndex) => {
          const isCollapsible = group.collapsible !== false;
          const hasActiveItem = group.items.some(
            (item) => item.href === activeItem?.href,
          );
          const isOpen = !isCollapsible || openGroup === group.title;
          const GroupIcon =
            (group.icon && groupIconMap[group.icon]) || LayoutDashboard;

          if (collapsed) {
            return (
              <div key={group.title} className="mb-3 last:mb-0">
                {groupIndex > 0 ? (
                  <div
                    className="my-2 mx-auto w-6 h-px"
                    style={{ backgroundColor: 'var(--border)' }}
                  />
                ) : null}
                <ul className="space-y-1">
                  {group.items.map((item) => {
                    const active = activeItem?.href === item.href;
                    const IconComponent = iconMap[item.icon] || LayoutDashboard;
                    return (
                      <li key={item.href}>
                        <Link
                          href={item.href}
                          onClick={onNavigate}
                          title={`${group.title} • ${item.label}`}
                          className={`group mx-auto flex h-10 w-10 items-center justify-center rounded-[10px] transition-colors ${
                            active
                              ? 'font-semibold shadow-sm'
                              : 'font-medium hover:bg-white/10'
                          }`}
                          style={
                            active
                              ? {
                                  backgroundColor: 'var(--primary)',
                                  color: 'var(--sidebar-text)',
                                }
                              : {
                                  color: 'var(--sidebar-text)',
                                }
                          }
                        >
                          <IconComponent
                            className={`h-[18px] w-[18px] shrink-0 transition-colors stroke-[1.85] ${
                              active
                                ? ''
                                : 'opacity-75 group-hover:opacity-100'
                            }`}
                            style={
                              active
                                ? { color: 'var(--sidebar-text)' }
                                : { color: 'var(--sidebar-muted)' }
                            }
                          />
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          }

          if (!isCollapsible) {
            return (
              <div key={group.title} className="mb-2">
                <ul className="space-y-1">
                  {group.items.map((item) => {
                    const active = activeItem?.href === item.href;
                    const IconComponent = iconMap[item.icon] || LayoutDashboard;
                    return (
                      <li key={item.href}>
                        <Link
                          href={item.href}
                          onClick={onNavigate}
                          className={`group flex items-center gap-3 rounded-[10px] px-3.5 py-2.5 text-[13.5px] transition-colors ${
                            active
                              ? 'font-semibold shadow-sm'
                              : 'font-medium hover:bg-white/10'
                          }`}
                          style={
                            active
                              ? {
                                  backgroundColor: 'var(--primary)',
                                  color: 'var(--sidebar-text)',
                                }
                              : {
                                  color: 'var(--sidebar-text)',
                                }
                          }
                        >
                          <IconComponent
                            className={`h-[18px] w-[18px] shrink-0 transition-colors stroke-[1.85] ${
                              active
                                ? ''
                                : 'opacity-75 group-hover:opacity-100'
                            }`}
                            style={
                              active
                                ? { color: 'var(--sidebar-text)' }
                                : { color: 'var(--sidebar-muted)' }
                            }
                          />
                          <span className="truncate">{item.label}</span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          }

          return (
            <div key={group.title} className="rounded-xl">
              <button
                type="button"
                onClick={() => toggleGroup(group.title)}
                aria-expanded={isOpen}
                className={`group flex w-full items-center justify-between gap-2.5 rounded-[10px] px-3 py-2.5 text-left text-[13.5px] font-semibold transition-colors cursor-pointer hover:bg-white/10 focus:outline-none ${
                  hasActiveItem ? 'bg-white/5' : ''
                }`}
                style={{ color: 'var(--sidebar-text)' }}
              >
                <span className="flex min-w-0 items-center gap-3">
                  <GroupIcon
                    className={`h-[18px] w-[18px] shrink-0 stroke-[1.85] transition-colors ${
                      hasActiveItem
                        ? 'opacity-100'
                        : 'opacity-75 group-hover:opacity-100'
                    }`}
                    style={{
                      color: hasActiveItem
                        ? 'var(--primary)'
                        : 'var(--sidebar-muted)',
                    }}
                  />
                  <span className="truncate">{group.title}</span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  {hasActiveItem && !isOpen ? (
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: 'var(--primary)' }}
                    />
                  ) : null}
                  <ChevronDown
                    className={`h-4 w-4 transition-transform duration-200 ${
                      isOpen ? 'rotate-0' : '-rotate-90'
                    }`}
                    style={{ color: 'var(--sidebar-muted)' }}
                  />
                </span>
              </button>

              {isOpen ? (
                <ul
                  className="mt-1 ml-4 space-y-0.5 border-l pl-2.5"
                  style={{
                    borderColor:
                      'color-mix(in srgb, var(--border) 45%, transparent)',
                  }}
                >
                  {group.items.map((item) => {
                    const active = activeItem?.href === item.href;
                    const IconComponent = iconMap[item.icon] || LayoutDashboard;
                    return (
                      <li key={item.href}>
                        <Link
                          href={item.href}
                          onClick={onNavigate}
                          className={`group flex items-center gap-2.5 rounded-[9px] px-3 py-2 text-[13px] transition-colors ${
                            active
                              ? 'font-semibold shadow-sm'
                              : 'font-medium hover:bg-white/10'
                          }`}
                          style={
                            active
                              ? {
                                  backgroundColor: 'var(--primary)',
                                  color: 'var(--sidebar-text)',
                                }
                              : {
                                  color: 'var(--sidebar-text)',
                                }
                          }
                        >
                          <IconComponent
                            className={`h-[16px] w-[16px] shrink-0 transition-colors stroke-[1.85] ${
                              active
                                ? ''
                                : 'opacity-75 group-hover:opacity-100'
                            }`}
                            style={
                              active
                                ? { color: 'var(--sidebar-text)' }
                                : { color: 'var(--sidebar-muted)' }
                            }
                          />
                          <span className="truncate">{item.label}</span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </div>
          );
        })}
      </nav>

      {/* User Profile Card */}
      <div
        className={`shrink-0 pt-2 pb-3 ${
          collapsed ? 'px-2' : 'px-3'
        }`}
      >
        {collapsed ? (
          <div className="flex flex-col items-center gap-2">
            <div
              className="flex h-8 w-8 items-center justify-center rounded-full text-xs font-bold shadow-xs"
              style={{
                backgroundColor: 'var(--surface, #FFFFFF)',
                color: 'var(--text-primary, #0D1B3D)',
              }}
              title={user.fullName}
            >
              {user.fullName?.trim().charAt(0).toUpperCase() || 'U'}
            </div>
            <button
              type="button"
              onClick={handleSignOutClick}
              title="Sign out"
              aria-label="Sign out"
              className="flex h-8 w-8 items-center justify-center rounded-lg cursor-pointer transition hover:bg-white/10"
              style={{ color: 'var(--sidebar-muted)' }}
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        ) : (
          <div
            className="flex items-center gap-2.5 rounded-[14px] border px-3 py-2.5 shadow-sm"
            style={{
              backgroundColor:
                'color-mix(in srgb, var(--primary-light) 8%, var(--sidebar))',
              borderColor:
                'color-mix(in srgb, var(--border) 35%, transparent)',
            }}
          >
            <div
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold shadow-xs"
              style={{
                backgroundColor: 'var(--surface, #FFFFFF)',
                color: 'var(--text-primary, #0D1B3D)',
              }}
            >
              {user.fullName?.trim().charAt(0).toUpperCase() || 'U'}
            </div>
            <div className="min-w-0 flex-1">
              <p
                className="truncate text-xs font-bold uppercase tracking-wide leading-tight"
                style={{ color: 'var(--sidebar-text)' }}
              >
                {user.fullName}
              </p>
              <p
                className="truncate text-[11px] font-medium mt-0.5"
                style={{ color: 'var(--sidebar-muted)' }}
              >
                {user.emsRoleName || (user.isSuperAdmin ? 'Super Admin' : user.role)}
              </p>
            </div>
            <button
              type="button"
              onClick={handleSignOutClick}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition hover:bg-white/10 cursor-pointer"
              style={{ color: 'var(--sidebar-muted)' }}
              title="Sign out"
              aria-label="Sign out"
            >
              <LogOut className="h-4 w-4 shrink-0" />
            </button>
          </div>
        )}
      </div>

      <LogoutConfirmModal
        open={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        fallbackUrl="/login"
      />
    </aside>
  );
}
